'use strict';
// F-004: only TD-managed, local-CA installations may change their own network settings.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const {execFileSync} = require('node:child_process');
const {X509Certificate} = require('node:crypto');
const {choices,lanAddress} = require('./network-setup.cjs');
const {writeJSON} = require('./files.cjs');
const loopback = h => ['127.0.0.1','localhost','::1'].includes(h);
const urlHost = (url, host) => { const u = new URL(url); u.hostname = host; return u.origin; };
const read = f => {try{return JSON.parse(fs.readFileSync(f,'utf8'))}catch{return null}};
const serverRoot=()=>process.env.TD_LOCAL_SERVER_RUNTIME||path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs');
const clientRoot=()=>path.join(os.homedir(),'.transportdesk-client');
function sameCA(a,b){try{return new X509Certificate(fs.readFileSync(a)).fingerprint256===new X509Certificate(fs.readFileSync(b)).fingerprint256}catch{return false}}
function localPair(server,client){return !!(server?.serverUrl&&client?.serverUrl&&sameCA(server.caCert,client.serverCaCert)&&(client.localServerManaged===true||client.serverUrl===server.serverUrl||loopback(new URL(client.serverUrl).hostname)))}
function hostname(){
 let value=os.hostname().trim();
 if(process.platform==='darwin')try{value=execFileSync('/usr/sbin/scutil',['--get','LocalHostName'],{encoding:'utf8',timeout:2000}).trim()+'.local'}catch{}
 if(!value.endsWith('.local')&&!value.includes('.'))value+='.local';
 return /^[a-z0-9][a-z0-9.-]{0,250}$/i.test(value)&&!loopback(value)?value.toLowerCase():null;
}
async function snapshot(){
 const lan=lanAddress(choices())?.address||null;
 const ips=[...new Set(['127.0.0.1',...Object.values(os.networkInterfaces()).flat().filter(Boolean).map(i=>i.address.split('%')[0]).filter(a=>net.isIP(a))])].sort();
 const name=hostname();let host=lan;
 if(lan&&name){
  // Only advertise a name that resolves to this machine; otherwise the current IP remains usable.
  // On a Mac .local is the Bonjour name; Windows and Linux can also use their registered DNS name.
  for(const candidate of [...new Set([name,os.hostname().toLowerCase()])]){
   try{const addresses=await Promise.race([require('node:dns').promises.lookup(candidate,{all:true,family:4}),new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('name lookup timed out')),1200);t.unref()})]);if(addresses.some(a=>a.address===lan)){host=candidate;break}}catch{}
  }
 }
 return {host,lan,ips,name};
}
function pairedConfig(component,c,root){
 return component==='server'?{server:c,client:read(path.join(clientRoot(),'runtime.json'))}:{server:read(path.join(serverRoot(),'runtime.json')),client:c};
}
function plan(c,component,n,peer){
 if(!c?.networkConfigured||c.tlsSource!=='local'||!['server','client'].includes(component))return null;
 const paired=localPair(peer.server,peer.client);
 const oldHost=new URL(c.publicOrigin).hostname;
 // Upgrade a legacy numeric address only with evidence this is a same-computer installation.
 // Never reinterpret a corporate DNS name or a manually configured remote TD endpoint.
 const legacy=c.networkMode===undefined&&paired&&net.isIP(oldHost)===4&&!loopback(oldHost)&&(peer.server.publicOrigin===peer.client.publicOrigin||peer.server.networkMode==='automatic');
 if(c.networkMode!=='automatic'&&!legacy)return null;
 if(!n.lan||!n.host)throw Error('No Wi-Fi or Ethernet address is available. Connect to the network; saved settings and certificate trust were preserved.');
 const next={...c,networkMode:'automatic'};
 if(component==='server'){
  next.publicOrigin=urlHost(c.publicOrigin,n.host);
  if(!loopback(new URL(c.serverUrl).hostname)){
   next.serverUrl=urlHost(c.serverUrl,n.host);next.serverBind='0.0.0.0';
  }
 }else{
  if(paired){next.publicOrigin=peer.server.publicOrigin;next.serverUrl=peer.server.serverUrl;next.localServerManaged=true;}
  else if(c.localServerManaged)throw Error('The configured local TD Server could not be verified. Start TD Server; its existing certificate must match.');
  // A remote server owns its advertised origin. Do not silently reconfigure it from the client.
  next.clientBind='0.0.0.0';
 }
 next.hostname=new URL(next.publicOrigin).hostname;
 next.networkAddresses=n.ips;next.networkName=n.name||null;next.networkFallback=n.lan;
 return next;
}
async function refreshConfiguration(root,component,{networkSnapshot=snapshot,peerConfig=pairedConfig}={}){
 const file=path.join(root,'runtime.json'),old=read(file);if(!old)return {configuration:old,changed:false};
 // No network changes for explicit manual settings or company certificates.
 if(old.tlsSource!=='local'||!old.networkConfigured||(![undefined,'automatic'].includes(old.networkMode)))return {configuration:old,changed:false};
 const next=plan(old,component,await networkSnapshot(),peerConfig(component,old,root));
 if(!next)return {configuration:old,changed:false};
 const same=JSON.stringify(old)===JSON.stringify(next);
 if(same)return {configuration:old,changed:false};
 const names=[next.hostname,new URL(next.serverUrl).hostname,'localhost',next.networkName].filter(Boolean);
 if(!fs.existsSync(old.caCert)||!fs.existsSync(path.join(path.dirname(old.cert),'root.key')))throw Error('The existing certificate authority is missing. Restore it before changing network settings.');
 const originalRoot=new X509Certificate(fs.readFileSync(old.caCert)).fingerprint256;
 const certs=await require('./certificates.cjs').ensureCertificates({directory:path.dirname(old.cert),hostname:next.hostname,names,ips:next.networkAddresses});
 const updated={...next,key:certs.key,cert:certs.cert,caCert:certs.caCert};
 // Never regenerate a missing authority during automatic recovery.
 if(originalRoot!==new X509Certificate(fs.readFileSync(certs.caCert)).fingerprint256)throw Error('The existing certificate authority could not be preserved.');
 if(!same||certs.renewed)writeJSON(file,updated);
 return {configuration:updated,changed:!same||certs.renewed};
}
module.exports={snapshot,plan,refreshConfiguration,localPair,serverRoot,clientRoot,urlHost};
