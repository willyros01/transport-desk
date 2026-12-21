'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),https=require('node:https');
const {execFileSync}=require('node:child_process'),{X509Certificate,createPrivateKey}=require('node:crypto');
const {origin,port,collect}=require('./shared/network-setup.cjs');
async function main(){
 const root=path.resolve(process.env.TD_RUNTIME_DIR||path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs'));
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 const options=process.argv.slice(2),option=name=>{const at=options.indexOf(name);return at>=0?options[at+1]:undefined;};
 const fixedComponent=fs.existsSync(path.join(__dirname,'COMPONENT'))?fs.readFileSync(path.join(__dirname,'COMPONENT'),'utf8').trim():null;
 const configFile=path.join(root,'runtime.json'),old=fs.existsSync(configFile)?JSON.parse(fs.readFileSync(configFile)):{};
 if(options.includes('--wizard')&&old.networkConfigured&&!options.includes('--reconfigure')&&!option('--host')&&!option('--component')){console.log('Using saved configuration: '+configFile);console.log('Client address: '+old.publicOrigin);return;}
 let input={...old};
 if(options.includes('--desktop-json')){
  const supplied=JSON.parse(fs.readFileSync(0,'utf8'));
  if(old.tlsSource==='company')throw Error('Existing company TLS settings are preserved. Use advanced configuration to update them.');
  const {choices,origin,port}=require('./shared/network-setup.cjs');
  const bind=supplied.bind;
  // 0.0.0.0 = all networks of this computer (other devices, and checks through 127.0.0.1 without a network round trip).
  if(bind!=='0.0.0.0'&&!choices().some(x=>x.address===bind))throw Error('Choose an available local listening address.');
  const publicOrigin=origin(supplied.publicOrigin),serverUrl=origin(supplied.serverUrl);
  const publicUrl=new URL(publicOrigin),serverAddress=new URL(serverUrl);
  input={...old,component:fixedComponent,hostname:publicUrl.hostname,publicOrigin,serverUrl,
    clientPort:port(publicUrl.port||443),serverPort:port(serverAddress.port||443),
    clientBind:bind,serverBind:bind,serverCaCert:supplied.serverCaCert||null,tlsSource:'local',networkConfigured:true,networkMode:supplied.networkMode||'manual',localServerManaged:!!supplied.localServerManaged};
 }

 if(options.includes('--wizard')&&process.stdin.isTTY){
  const readline=require('node:readline/promises'),rl=readline.createInterface({input:process.stdin,output:process.stdout});
  try{console.log('\nTRANSPORT DESK  |  INSTALLATION ASSISTANT  |  0.4.2-r4\n'+ '─'.repeat(62)+'\nPackage: '+(fixedComponent||'combined')+'\nRuntime directory: '+root+'\nPress Enter to confirm each suggested value. Change it only if needed.\n');input={...old,...await collect({ask:prompt=>rl.question(prompt),previous:old,fixedComponent})};}finally{rl.close();}
 }
 let hostname=option('--host')||input.hostname;
 if(!hostname){if(process.platform==='darwin'){try{hostname=execFileSync('/usr/sbin/scutil',['--get','LocalHostName'],{encoding:'utf8'}).trim()+'.local';}catch{hostname='localhost';}}else hostname='localhost';}
 if(!/^[a-z0-9][a-z0-9.-]{0,250}$/i.test(hostname))throw new Error('Use a valid internal DNS name or IPv4 address.');
 const component=fixedComponent||option('--component')||input.component||'both';if(!['server','client','both'].includes(component))throw new Error('Choose server, client or both.');
 const clientPort=port(process.env.TD_CLIENT_PORT||input.clientPort||8765),serverPort=port(process.env.TD_SERVER_PORT||input.serverPort||8766);
 if(component==='both'&&clientPort===serverPort)throw new Error('Choose different client and server ports.');
 const publicOrigin=origin(process.env.TD_PUBLIC_ORIGIN||(input.publicOrigin&&!option('--host')?input.publicOrigin:'https://'+hostname+':'+clientPort));
 const serverUrl=origin(option('--server-url')||process.env.TD_SERVER_URL||input.serverUrl||'https://127.0.0.1:'+serverPort);
 const directory=path.join(root,'tls');let certificates;
 if(input.tlsSource==='company'){
  certificates={key:input.key,cert:input.cert,caCert:input.caCert};
  const certificate=new X509Certificate(fs.readFileSync(certificates.cert)),privateKey=createPrivateKey(fs.readFileSync(certificates.key));
  const hosts=component==='both'?[new URL(publicOrigin).hostname,new URL(serverUrl).hostname]:component==='server'?[new URL(serverUrl).hostname]:[new URL(publicOrigin).hostname];
  if(!certificate.checkPrivateKey(privateKey)||Date.parse(certificate.validFrom)>Date.now()||Date.parse(certificate.validTo)<=Date.now()||hosts.some(host=>!certificate.checkHost(host)&&!certificate.checkIP(host)))throw new Error('The supplied certificate/key is expired, mismatched or does not cover the configured host addresses.');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  for(const [field,name]of [['key','company-server.key'],['cert','company-server.crt'],['caCert','company-ca.crt']]){const bytes=fs.readFileSync(certificates[field]);certificates[field]=path.join(directory,name);require('./shared/files.cjs').writeAtomic(certificates[field],bytes);}
 }else{
  let addresses=[];try{addresses=Object.values(os.networkInterfaces()).flat().filter(item=>item?.family==='IPv4').map(item=>item.address);}catch{}
  certificates=await require('./shared/certificates.cjs').ensureCertificates({directory,hostname,names:[hostname,new URL(publicOrigin).hostname,new URL(serverUrl).hostname,'localhost'],ips:[...new Set(['127.0.0.1',...addresses])]});
 }
 const serverCaCert=option('--server-ca')||input.serverCaCert||(component==='client'?null:certificates.caCert);
 if(serverCaCert)new X509Certificate(fs.readFileSync(serverCaCert));
 if(component==='client')await new Promise((resolve,reject)=>{
  const request=https.get(new URL('/api/health',serverUrl),{ca:serverCaCert?fs.readFileSync(serverCaCert):undefined,timeout:5000},response=>{
   const chunks=[];response.on('data',b=>chunks.push(b));response.on('end',()=>{try{const health=JSON.parse(Buffer.concat(chunks));if(response.statusCode!==200||health.service!=='td-server')throw new Error('This address is not a running TD server.');if(health.publicOrigin&&health.publicOrigin!==publicOrigin)throw new Error('The server expects client address '+health.publicOrigin+'. Match that address or reconfigure the server first.');resolve();}catch(error){reject(error);}});
  });request.once('error',()=>reject(new Error('Could not verify the TD server over HTTPS. Start the server first and check its address and CA certificate.')));request.once('timeout',()=>request.destroy());
 });
 const saved={...input,root,component,hostname,publicOrigin,clientPort,serverPort,serverUrl,serverCaCert,...certificates,
  clientBind:process.env.TD_CLIENT_BIND||input.clientBind||'0.0.0.0',serverBind:process.env.TD_SERVER_BIND||input.serverBind||'127.0.0.1',authMode:process.env.TD_AUTH_MODE||input.authMode||'local'};
 require('./shared/files.cjs').writeJSON(configFile,saved);fs.chmodSync(configFile,0o600);
 if(process.platform==='darwin'&&component!=='server'&&saved.tlsSource!=='company'&&!saved.macTrusted){
  try{execFileSync('/usr/bin/security',['add-trusted-cert','-r','trustRoot','-k',path.join(os.homedir(),'Library/Keychains/login.keychain-db'),saved.caCert],{stdio:['inherit','pipe','pipe']});saved.macTrusted=true;fs.writeFileSync(configFile,JSON.stringify(saved,null,2),{mode:0o600});}
  catch{console.log('Trust the local CA in Keychain Access before opening the client: '+saved.caCert);}
 }
 console.log('Setup complete. Components: '+component+'\nClient address: '+publicOrigin+'\nServer address: '+serverUrl+'\nPublic CA certificate: '+certificates.caCert+'\nRuntime configuration: '+configFile);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
