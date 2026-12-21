'use strict';
// F-004: real launcher/config/TLS/client proxy, with isolated OS observations and a fixture SAP worker.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),https=require('node:https'),tls=require('node:tls');
const {spawn}=require('node:child_process'),{X509Certificate}=require('node:crypto'),assert=require('node:assert/strict');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const port=()=>new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});
async function until(fn,desc){let last;const deadline=Date.now()+55000;while(Date.now()<deadline){try{last=await fn();if(last)return last}catch(error){last=error}await wait(500)}throw Error(desc+' did not succeed: '+last)}
(async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'td-network-'));const home=path.join(temp,'home');fs.mkdirSync(home);
 const rootS=path.join(home,process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs'),rootC=path.join(home,'.transportdesk-client');
 const fixture=path.join(temp,'network.json'),preload=path.join(temp,'observe.cjs');
 const change=(name,ip)=>fs.writeFileSync(fixture,JSON.stringify({name,ip}));
 change('td-lab','192.168.68.120');
 fs.writeFileSync(preload,`const fs=require('node:fs'),os=require('node:os'),dns=require('node:dns'),cp=require('node:child_process');
 const read=()=>JSON.parse(fs.readFileSync(process.env.TD_TEST_NETWORK_FIXTURE));
 os.hostname=()=>read().name;
 os.networkInterfaces=()=>({lo:[{family:'IPv4',internal:true,address:'127.0.0.1'}],eth0:[{family:'IPv4',internal:false,address:read().ip}]});
 const lookup=dns.promises.lookup;dns.promises.lookup=async function(name,options){return name===read().name+'.local'||name===read().name?[{address:read().ip,family:4}]:lookup.call(this,name,options)};
 const exec=cp.execFileSync;cp.execFileSync=function(file,args,...rest){return file==='/usr/sbin/scutil'&&args?.includes('LocalHostName')?read().name+'\\n':exec.call(this,file,args,...rest)};
 `);
 const env={...process.env,HOME:home,USERPROFILE:home,TD_LOCAL_SERVER_RUNTIME:rootS,TD_TEST_NETWORK_FIXTURE:fixture,TD_DESKTOP_LAUNCH:'1',NODE_OPTIONS:((process.env.NODE_OPTIONS||'')+' --require '+JSON.stringify(preload)).trim()};
 const p=await port(),q=await port();assert.notEqual(p,q);
 const packages={};
 for(const [name,root] of [['server',rootS],['client',rootC]]){
  const source='TD-'+name[0].toUpperCase()+name.slice(1),app=path.join(temp,name);packages[name]=app;fs.mkdirSync(app);
  fs.cpSync(path.join(source,'shared'),path.join(app,'shared'),{recursive:true});
  fs.copyFileSync(path.join(source,'run.cjs'),path.join(app,'run.cjs'));fs.writeFileSync(path.join(app,'COMPONENT'),name);
  if(name==='client')fs.cpSync(path.join(source,'client'),path.join(app,'client'),{recursive:true});
  else{
   const dir=path.join(app,'server');fs.mkdirSync(dir);
   fs.writeFileSync(path.join(dir,'vault.cjs'),'exports.open=()=>({})');fs.writeFileSync(path.join(dir,'bootstrap-rfc.cjs'),'exports.ensure=()=>process.execPath');
   fs.writeFileSync(path.join(dir,'server.cjs'),`const fs=require('fs'),https=require('https');
   const credentials=()=>({key:fs.readFileSync(process.env.TD_TLS_KEY),cert:fs.readFileSync(process.env.TD_TLS_CERT)});
   const web=https.createServer(credentials(),(q,r)=>{r.setHeader('Content-Type','application/json');r.end(JSON.stringify(q.url==='/api/session'?{user:{id:'CHECK'}}:{service:'td-server',publicOrigin:process.env.TD_PUBLIC_ORIGIN,operational:true}));});
   web.listen(Number(process.env.TD_SERVER_PORT),process.env.TD_SERVER_BIND);
   process.on('message',m=>{if(m.type==='network-refresh')web.setSecureContext(credentials());if(m.type==='network-restart')web.close(()=>process.exit(0))});process.on('SIGTERM',()=>web.close(()=>process.exit(0)));
   `);
  }
  fs.mkdirSync(root,{recursive:true});
  const cert=await require('./'+source+'/shared/certificates.cjs').ensureCertificates({directory:path.join(root,'tls'),hostname:'192.168.68.118',names:['192.168.68.118','localhost'],ips:['127.0.0.1']});
  fs.writeFileSync(path.join(root,'runtime.json'),JSON.stringify({component:name,root,networkConfigured:true,tlsSource:'local',hostname:'192.168.68.118',publicOrigin:'https://192.168.68.118:'+p,serverUrl:'https://127.0.0.1:'+q,serverPort:q,clientPort:p,serverBind:'127.0.0.1',clientBind:'0.0.0.0',serverCaCert:path.join(rootS,'tls','root.crt'),key:cert.key,cert:cert.cert,caCert:cert.caCert}));
 }
 const config=root=>JSON.parse(fs.readFileSync(path.join(root,'runtime.json'),'utf8'));
 // A 0.5.7.3 installation whose numeric LAN address is still valid must migrate on upgrade too.
 const old=config(rootS),oldClient=config(rootC);
 const host=new URL(old.publicOrigin).hostname;
 const planned=require('./TD-Server/shared/network-recovery.cjs').plan(old,'server',
  {host:'td-lab.local',name:'td-lab.local',lan:host,ips:['127.0.0.1',host]}, {server:old,client:oldClient});
 assert.equal(planned.publicOrigin,'https://td-lab.local:'+p);
 const roots=[rootS,rootC].map(r=>fs.readFileSync(config(r).caCert));
 const children=[];
 function launch(name,root){const child=spawn(process.execPath,[path.join(packages[name],'run.cjs')],{env:{...env,TD_RUNTIME_DIR:root},stdio:['ignore','pipe','pipe'],windowsHide:true});children.push(child);child.stdout.on('data',d=>process.stdout.write(d));child.stderr.on('data',d=>process.stderr.write(d));return child}
 // Route the synthetic name/IP to a real loopback socket while validating its Host and TLS SAN.
 const check=(host,expected,method='GET',origin)=>new Promise((resolve,reject)=>{
  const request=https.request({host:'127.0.0.1',port:p,path:'/api/health',method,agent:false,ca:roots[1],headers:{Host:host+':'+p,...(origin?{Origin:origin}:{})},servername:net.isIP(host)?undefined:host,checkServerIdentity:(_,cert)=>tls.checkServerIdentity(host,cert),timeout:2000},res=>{let body='';res.on('data',x=>body+=x);res.on('end',()=>{try{resolve(method==='POST'?res.statusCode:res.statusCode===200&&JSON.parse(body).publicOrigin===expected)}catch(e){reject(e)}})});request.on('error',reject);request.on('timeout',()=>request.destroy(Error('timeout')));request.end();
 });
 try{
  launch('server',rootS);
  await until(()=>config(rootS).publicOrigin==='https://td-lab.local:'+p,'server startup migration');
  launch('client',rootC);
  const initial='https://td-lab.local:'+p;
  await until(()=>check('td-lab.local',initial),'client startup migration and trusted name');
  assert(await check('192.168.68.120',initial));console.log('PASS stale address recovered without retyping, trusted name and IP fallback');
  const fingerprints=roots.map(b=>new X509Certificate(b).fingerprint256);
  change('td-lab','192.168.68.121');
  await until(async()=>config(rootS).networkFallback==='192.168.68.121'&&config(rootC).networkFallback==='192.168.68.121'&&await check('192.168.68.121',initial),'live address and TLS refresh');
  assert(await check('td-lab.local',initial));
  for(const [root,fp] of [[rootS,fingerprints[0]],[rootC,fingerprints[1]]]){
   assert.equal(new X509Certificate(fs.readFileSync(config(root).caCert)).fingerprint256,fp);
   assert(new X509Certificate(fs.readFileSync(config(root).cert)).checkIP('192.168.68.121'));
  }
  assert.equal(await check('192.168.68.121',initial,'POST','https://untrusted.example'),403);
  console.log('PASS live IP change on both services, same roots, updated SANs, forged origin rejected');
  change('td-renamed','192.168.68.122');const renamed='https://td-renamed.local:'+p;
  await until(async()=>config(rootS).publicOrigin===renamed&&config(rootC).publicOrigin===renamed&&await check('td-renamed.local',renamed),'live name change');
  assert(await check('192.168.68.122',renamed));
  const plan=require('./TD-Client/shared/network-recovery.cjs').plan;
  assert.equal(plan({...config(rootC),tlsSource:'company'},'client',{host:'x'},{}),null);
  assert.equal(plan({...config(rootC),networkMode:'manual'},'client',{host:'x'},{}),null);
  console.log('PASS both launchers follow a renamed computer; company/manual configurations preserved');
 }finally{
  for(const [name,root] of [['client',rootC],['server',rootS]]){try{const record=JSON.parse(fs.readFileSync(path.join(root,'processes',name+'.json')));process.kill(record.pid,'SIGTERM')}catch{}}
  for(const child of children){if(child.exitCode===null)child.kill();}await wait(1500);fs.rmSync(temp,{force:true,recursive:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1});
