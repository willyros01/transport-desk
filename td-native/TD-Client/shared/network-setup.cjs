'use strict';
const fs=require('node:fs'),os=require('node:os'),net=require('node:net'),path=require('node:path'),https=require('node:https');
function privateAddress(value){
 const n=value.split('.').map(Number);return net.isIP(value)===4&&(n[0]===10||n[0]===127||n[0]===192&&n[1]===168||n[0]===172&&n[1]>=16&&n[1]<=31);
}
function choices(){
 const result=[{name:'This computer only',address:'127.0.0.1'}];
 let interfaces;try{interfaces=os.networkInterfaces();}catch{interfaces={};}
 // TD_TEST_LAN_ADDRESSES: test laboratories whose network card has a non-private address may list it (it must exist on this computer).
 const allowed=new Set(String(process.env.TD_TEST_LAN_ADDRESSES||'').split(',').map(s=>s.trim()).filter(Boolean));
 for(const [name,items]of Object.entries(interfaces))for(const item of items||[])if(item.family==='IPv4'&&!item.internal&&(privateAddress(item.address)||allowed.has(item.address)))result.push({name,address:item.address});
 return result;
}
/** The address other devices on the home or office network use to reach this computer (Wi-Fi or Ethernet first; never VPN or virtual adapters). */
function lanAddress(list=choices()){
 const candidates=list.filter(item=>item.address!=='127.0.0.1'&&!/^(utun|tun|tap|ppp|ipsec|wg|docker|br-|veth|virbr|vmnet|vboxnet|bridge|awdl|llw|zt|tailscale)/i.test(item.name));
 const rank=item=>/^(en0|eth0|wlan0|wi-?fi|wireless|wlp)/i.test(item.name)?0:/^(en\d|eth\d|eno|enp|ens|ethernet|wl)/i.test(item.name)?1:2;
 return candidates.sort((a,b)=>rank(a)-rank(b))[0]||null;
}
function origin(value){
 let url;try{url=new URL(value);}catch{throw new Error('Enter a full HTTPS address, for example https://td-worker.company.internal:8766.');}
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||!/^([a-z0-9][a-z0-9.-]{0,250})$/i.test(url.hostname))throw new Error('Use an HTTPS origin with a DNS name or IPv4 address and optional port.');
 return url.origin;
}
function port(value){const number=Number(value);if(!Number.isInteger(number)||number<1||number>65535)throw new Error('Choose a port from 1 to 65535.');return number;}
function localServer(){
 const root=process.env.TD_LOCAL_SERVER_RUNTIME||path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs');
 try{const config=JSON.parse(fs.readFileSync(path.join(root,'runtime.json')));if(!config.serverUrl||!config.caCert||!fs.existsSync(config.caCert))return null;return {url:origin(config.serverUrl),ca:config.caCert,publicOrigin:config.publicOrigin?origin(config.publicOrigin):undefined};}catch{return null;}
}
function inspectServer(url,ca){
 return new Promise((resolve,reject)=>{
 const request=https.get(new URL('/api/health',url),{ca:ca?fs.readFileSync(ca):undefined,timeout:5000},res=>{
 let body='';res.on('data',chunk=>{body+=chunk;if(body.length>65536)request.destroy(new Error('Response too large'));});
 res.on('end',()=>{try{const data=JSON.parse(body);if(res.statusCode!==200||data.service!=='td-server'||!data.publicOrigin)throw Error('Not a compatible TD server.');resolve({...data,publicOrigin:origin(data.publicOrigin)});}catch(e){reject(e);}});
 });request.on('error',reject);request.on('timeout',()=>request.destroy(Error('Server did not respond.')));
 });
}
async function collect({ask,previous={},interfaces=choices(),fixedComponent,discover=localServer,probe=inspectServer}){
 async function question(prompt,fallback,validate=value=>value){
  const heading=String(++step).padStart(2,'0')+'. '+prompt.replace(/^\d+\. /,'');
  for(;;){const value=String(await ask(heading+(fallback!==undefined?' ['+fallback+']':'')+': ')).trim()||fallback;try{return validate(value);}catch(error){console.log('Please correct this: '+error.message);}}
 }
 let step=0;
 const kind=fixedComponent?(fixedComponent==='server'?'2':'3'):await question('1. Components: 1 = server and client here, 2 = server only, 3 = client only',previous.component==='server'?'2':previous.component==='client'?'3':'1',value=>{if(!['1','2','3'].includes(value))throw new Error('Choose 1, 2 or 3.');return value;});
 const component=kind==='1'?'both':kind==='2'?'server':'client';
 const addresses=interfaces.map((item,index)=>(index+1)+': '+item.name+' '+item.address).join('; ');
 let serverUrl,serverCaCert,expected;
 if(component==='client'){
  const local=discover();
  for(;;){
   serverUrl=await question('TD Server address (automatically detected when installed here)',previous.serverUrl||local?.url||'https://127.0.0.1:8766',origin);
   const same=local?.url===serverUrl;
   serverCaCert=await question('Server public certificate (automatic for local server)',previous.serverUrl===serverUrl?previous.serverCaCert||'':same?local.ca:'',value=>{if(value&&!fs.statSync(value).isFile())throw Error('Certificate file not found. Use the server public CA file.');return value||null;});
   try{expected=await probe(serverUrl,serverCaCert);console.log('Server verified. Its required browser address is '+expected.publicOrigin);break;}catch(e){console.log('Cannot verify server: '+e.message+'. Check server address and CA; try again.');}
  }
 }
 let suggestedBind=component==='client'?previous.clientBind:previous.serverBind;
 if(expected){const host=new URL(expected.publicOrigin).hostname;try{const resolved=await require('node:dns').promises.lookup(host,{family:4});if(interfaces.some(i=>i.address===resolved.address))suggestedBind=resolved.address;}catch{}}
 const choice=await question('Where should this service be accessible? '+addresses,String(Math.max(0,interfaces.findIndex(item=>item.address===suggestedBind))+1),value=>{const number=Number(value);if(!Number.isInteger(number)||number<1||number>interfaces.length)throw new Error('Choose one of the displayed local addresses.');return number;});
 const bind=interfaces[choice-1].address;
 const expectedUrl=expected?new URL(expected.publicOrigin):null;
 const hostname=await question('Browser address (DNS name or IP)',expectedUrl?.hostname||previous.hostname||bind,value=>{if(!/^[a-z0-9][a-z0-9.-]{0,250}$/i.test(value))throw new Error('Use a DNS name or IPv4 address.');if(expectedUrl&&value!==expectedUrl.hostname)throw Error('Use the address required by the server: '+expectedUrl.hostname);return value;});
 const clientPort=await question('Browser HTTPS port',String(expectedUrl?Number(expectedUrl.port||443):previous.clientPort||8765),value=>{const n=port(value);if(expectedUrl&&n!==Number(expectedUrl.port||443))throw Error('Use the port required by the server.');return n;});
 const publicOrigin=origin('https://'+hostname+':'+clientPort);
 const serverPort=component==='client'?undefined:await question('Server HTTPS port',String(previous.serverPort||8766),value=>{const n=port(value);if(n===clientPort)throw Error('Server and browser need different ports.');return n;});
 if(component!=='client')serverUrl=origin('https://'+(component==='both'?'127.0.0.1':bind)+':'+serverPort);
 const mode=await question('7. HTTPS certificates: 1 = create a private local CA, 2 = use company certificates',previous.tlsSource==='company'?'2':'1',value=>{if(!['1','2'].includes(value))throw new Error('Choose 1 or 2.');return value;});
 const answer={component,hostname,publicOrigin,clientPort,serverPort:serverPort||Number(new URL(serverUrl).port||443),serverUrl,
  clientBind:bind,serverBind:component==='both'?'127.0.0.1':bind,serverCaCert,tlsSource:mode==='2'?'company':'local',networkConfigured:true};
 if(component==='server')answer.publicOrigin=await question('8. Public client HTTPS address — enter the separate client host address',publicOrigin,origin);
 if(mode==='2')for(const [key,label]of [['key','Company private-key PEM file'],['cert','Company certificate-chain PEM file'],['caCert','Company root/intermediate CA PEM file']])answer[key]=await question(label,previous[key],value=>{if(!value||!fs.statSync(value).isFile())throw new Error('Enter an existing certificate file path.');return value;});
 if(answer.component!=='client'&&answer.clientPort===answer.serverPort&&answer.component==='both')throw new Error('The server and client must have different ports when installed together.');
 return answer;
}
module.exports={localServer,inspectServer,choices,lanAddress,collect,origin,port,privateAddress};
