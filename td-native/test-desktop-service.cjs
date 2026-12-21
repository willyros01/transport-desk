const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),https=require('node:https'),net=require('node:net'),{execFileSync,spawn}=require('node:child_process');
(async()=>{
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'td-desktop-service-'));
const home=path.join(temp,'home'),payload=path.join(temp,'payload');fs.mkdirSync(home);fs.mkdirSync(payload);
fs.cpSync('TD-Server',path.join(payload,'application'),{recursive:true,filter:p=>!p.endsWith('.pdf')});
fs.copyFileSync('desktop/service.cjs',path.join(payload,'service.cjs'));fs.writeFileSync(path.join(payload,'COMPONENT'),'server');
const env={...process.env,HOME:home,TD_PYTHON:path.resolve('TD-Simulator/.venv/bin/python')};
const run=(code,input)=>JSON.parse(execFileSync(process.execPath,['-e',code],{cwd:payload,env,input,encoding:'utf8',timeout:45000}));
const invoke=(fn,arg)=>run('Promise.resolve(require("./service.cjs").'+fn+'('+JSON.stringify(arg)+')).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.message);process.exit(1)})');
try{
 // A runtime file holding only the Mac certificate-trust flag is not a configuration and must not break the window.
 {const r=path.join(home,process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs');fs.mkdirSync(r,{recursive:true});fs.writeFileSync(path.join(r,'runtime.json'),JSON.stringify({macTrusted:true}));
  assert(!invoke('status').configured);assert.equal(invoke('defaults').saved,false);console.log('PASS a runtime file with only the certificate-trust flag counts as not configured yet');}
 assert(!invoke('status').configured);
 invoke('configure',{bind:'127.0.0.1',publicOrigin:'https://127.0.0.1:18775',serverUrl:'https://127.0.0.1:18776'});
 assert(invoke('status').configured);
 assert(invoke('start').running);
 assert(!invoke('stop').running);
 console.log('PASS desktop server configuration, start, HTTPS health, stop');
}finally{try{invoke('stop')}catch{}fs.rmSync(temp,{recursive:true,force:true})}

// ---- S1-S6: TD Server and TD Client windows on one computer, as Willy set them up ----------------
// The computer's LAN address, chosen exactly as the windows choose it (Wi-Fi or Ethernet, never virtual adapters).
const cards=Object.values(os.networkInterfaces()).flat().filter(i=>i?.family==='IPv4'&&!i.internal).map(i=>i.address).join(',');
process.env.TD_TEST_LAN_ADDRESSES=cards;
const lan=require('./TD-Server/shared/network-setup.cjs').lanAddress()?.address;
assert(lan,'This test needs a network card with an IPv4 address (the computer\'s LAN address).');
const P=18865,Q=18866;
const lab=fs.mkdtempSync(path.join(os.tmpdir(),'td-desktop-network-'));
const labHome=path.join(lab,'home');fs.mkdirSync(labHome);
const stage=(component,source)=>{const p=path.join(lab,component);fs.mkdirSync(p);fs.cpSync(source,path.join(p,'application'),{recursive:true,filter:s=>!s.endsWith('.pdf')});for(const f of ['control.cjs','service.cjs'])fs.copyFileSync(path.join('desktop',f),path.join(p,f));fs.writeFileSync(path.join(p,'COMPONENT'),component);return p};
const S=stage('server','TD-Server'),C=stage('client','TD-Client');
// Like macOS Local Network privacy: this computer's own programs cannot connect to its LAN address.
const blocker=path.join(lab,'block-lan.cjs');
fs.writeFileSync(blocker,`const net=require('node:net'),blocked=new Set(String(process.env.TD_BLOCK_HOSTS||'').split(',').filter(Boolean)),connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){const o=Array.isArray(args[0])?args[0][0]:typeof args[0]==='object'&&args[0]?args[0]:{host:args[1]};
 if(o&&blocked.has(o.host)){process.nextTick(()=>this.destroy(Object.assign(new Error('connect EHOSTUNREACH '+o.host+':'+o.port),{code:'EHOSTUNREACH',syscall:'connect'})));return this}
 return connect.apply(this,args)};`);
const labEnv={...process.env,HOME:labHome,USERPROFILE:labHome,TD_PYTHON:path.resolve('TD-Simulator/.venv/bin/python'),TD_TEST_LAN_ADDRESSES:cards};
const blockedEnv={...labEnv,NODE_OPTIONS:((process.env.NODE_OPTIONS||'')+' --require '+blocker).trim(),TD_BLOCK_HOSTS:lan,TD_TEST_MAC_WORDING:'1'};
function service(p,fn,arg,environment=labEnv){
 try{return JSON.parse(execFileSync(process.execPath,['-e','Promise.resolve(require("./service.cjs").'+fn+'('+JSON.stringify(arg)+')).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.message);process.exit(1)})'],{cwd:p,env:environment,encoding:'utf8',timeout:90000,stdio:['ignore','pipe','pipe']}))}
 catch(error){const e=new Error(String(error.stderr||error.message).trim());e.plain=true;throw e}
}
const failure=(p,fn,arg,environment)=>{try{service(p,fn,arg,environment)}catch(e){if(e.plain)return e.message;throw e}assert.fail(fn+' was expected to fail')};
const alive=pid=>{try{process.kill(pid,0);return !/^\d+ \(.*\) [ZX] /s.test(fs.readFileSync('/proc/'+pid+'/stat','utf8'))}catch{return false}};
const clientRuntime=path.join(labHome,'.transportdesk-client','runtime.json');
const editClient=change=>{const c=JSON.parse(fs.readFileSync(clientRuntime));Object.assign(c,change);fs.writeFileSync(clientRuntime,JSON.stringify(c))};
const get=(url,ca,headers={})=>new Promise((resolve,reject)=>{https.get(url,{ca,agent:false,headers,timeout:5000},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>resolve({status:r.statusCode,body:b}))}).on('error',reject)});
const blockers=[];
try{
 // S1: Willy's exact steps.
 service(S,'configure',{bind:'127.0.0.1',publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q});
 assert(service(S,'start').running);
 const ca=service(C,'defaults').serverCaCert;assert(ca,'TD Client finds the TD Server certificate on this computer');
 assert.equal(service(C,'defaults').publicOrigin,'https://'+lan+':'+P,'TD Client suggests the browser address TD Server expects');
 service(C,'configure',{bind:lan,publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 let s=service(C,'start');
 assert.equal(s.state,'running');assert(s.message.includes('listening on '+lan+' port '+P),s.message);
 assert.deepEqual(s.processes[0].listening,[{address:lan,port:P}]);
 assert.equal(service(C,'operationsAddress').url,'https://'+lan+':'+P);
 const willyPid=s.pid;
 console.log('PASS Willy\'s setup: TD Server on this computer only, TD Client on the LAN address '+lan+', Start passes its HTTPS check');

 // The same setup when this computer may not reach its own LAN address (macOS Local Network privacy).
 assert(!service(C,'stop').running);assert(!alive(willyPid));
 s=service(C,'start',undefined,blockedEnv);
 assert.equal(s.running,true);assert.equal(s.state,'running-unverified');
 assert(s.message.includes('macOS may be blocking local network access')&&s.message.includes('System Settings > Privacy & Security > Local Network')&&s.message.includes('turn on TD Client'),s.message);
 assert.equal(service(C,'start',undefined,blockedEnv).pid,s.pid,'a second Start does not launch a second copy');
 assert(!service(C,'stop',undefined,blockedEnv).running);assert(!alive(s.pid));
 console.log('PASS blocked local network: Start keeps the running client and names System Settings > Privacy & Security > Local Network');

 // S6: one choice for other devices: all networks, checked through 127.0.0.1 without a network round trip.
 service(C,'configure',{bind:'0.0.0.0',publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 s=service(C,'start',undefined,blockedEnv);
 assert.equal(s.state,'running',s.message);
 const d=service(C,'defaults');
 assert.equal(d.lan.address,lan);assert.equal(d.otherDevices,true);
 assert.equal(d.rootCertificate,path.join(labHome,'.transportdesk-client','tls','root.crt'));
 const root=fs.readFileSync(d.rootCertificate);
 const page=await get('https://'+lan+':'+P+'/',root);
 assert.equal(page.status,200);assert(page.body.includes('<'),'interface page');
 const health=JSON.parse((await get('https://'+lan+':'+P+'/api/health',root)).body);
 assert.equal(health.service,'td-server');
 await assert.rejects(get('https://'+lan+':'+P+'/api/health',undefined),/self-signed|unable to verify|certificate/i,'without root.crt the device does not trust TD Client');
 console.log('PASS other devices: TD Client on all networks is reached at https://'+lan+':'+P+' by a second HTTPS client that trusts root.crt');
 assert(s.message.includes('listening on all networks (0.0.0.0) port '+P),'the status says where it really listens: '+s.message);
 // The one tick box, as the window sends it: a loopback address becomes the LAN address and TD Client listens on all networks.
 const ticked=service(C,'configure',{bind:'127.0.0.1',otherDevices:true,publicOrigin:'https://127.0.0.1:'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 assert.equal(ticked.publicOrigin,'https://'+lan+':'+P);assert.equal(ticked.bind,'0.0.0.0');assert.equal(ticked.otherDevices,true);assert.equal(ticked.restarted,true);
 assert.deepEqual(service(C,'status').processes.map(p=>p.listening),[[{address:'0.0.0.0',port:P}]]);
 assert.equal((await get('https://'+lan+':'+P+'/api/health',root)).status,200);
 console.log('PASS "Use from other devices" saves the LAN browser address with TD Client listening on 0.0.0.0, and the status says so');

 // S2/S5: an older TD Client left running on the old address while the saved settings changed.
 assert(!service(C,'stop').running);
 service(S,'stop');
 service(S,'configure',{bind:'127.0.0.1',publicOrigin:'https://127.0.0.1:'+P,serverUrl:'https://127.0.0.1:'+Q});service(S,'start');
 service(C,'configure',{bind:'127.0.0.1',publicOrigin:'https://127.0.0.1:'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 const old=service(C,'start');assert.equal(old.state,'running');
 service(S,'stop');
 service(S,'configure',{bind:'127.0.0.1',publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q});service(S,'start');
 editClient({clientBind:'0.0.0.0',publicOrigin:'https://'+lan+':'+P,hostname:lan});   // saved while the old copy kept running (0.5.5 allowed this)
 s=service(C,'status');
 assert.equal(s.state,'old-settings');assert.equal(s.pid,old.pid);
 assert(s.message.includes('older settings on 127.0.0.1 port '+P+' (process '+old.pid+')'),s.message);
 assert.equal(s.stoppable,true);
 s=service(C,'start');
 assert.equal(s.state,'running');assert(!alive(old.pid),'the old copy was stopped');assert.notEqual(s.pid,old.pid);
 assert.deepEqual(s.processes.map(p=>p.listening),[[{address:'0.0.0.0',port:P}]]);
 console.log('PASS leftover TD Client on the old address is shown with its port and process, and Start replaces it');

 // S2: saving new settings while running restarts cleanly and leaves no orphan.
 const before=s.pid;
 const saved=service(C,'configure',{bind:lan,publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 assert.equal(saved.restarted,true);assert.equal(saved.status.state,'running');assert(!alive(before));
 assert.deepEqual(service(C,'status').processes.map(p=>p.listening),[[{address:lan,port:P}]]);
 console.log('PASS Confirm configuration while running stops the old copy and starts the new one');

 // S3: TD Client while TD Server is stopped.
 service(S,'stop');
 s=service(C,'status');
 assert.equal(s.state,'server-unavailable');assert(s.message.includes('TD Server is not answering at https://127.0.0.1:'+Q),s.message);
 assert.match(failure(C,'operationsAddress'),/TD Server is not answering/);
 service(C,'stop');
 let message=failure(C,'start');
 assert(message.includes('TD Server is not running or not answering at https://127.0.0.1:'+Q)&&message.includes('Start TD Server first'),message);
 assert.deepEqual(service(C,'status').processes,[]);
 console.log('PASS client start while TD Server is stopped says to start TD Server first, at its address');

 // S3: TD Server expects a different browser address.
 service(S,'start');
 editClient({publicOrigin:'https://127.0.0.1:'+P,hostname:'127.0.0.1',clientBind:'127.0.0.1'});
 message=failure(C,'start');
 assert(message.includes('TD Server expects the browser address https://'+lan+':'+P),message);
 service(C,'configure',{bind:'0.0.0.0',publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 console.log('PASS client start names the browser address TD Server expects');

 // S2/S3: a program that is not Transport Desk holds the client port.
 const other=spawn(process.execPath,['-e','require("node:net").createServer().listen('+P+',"0.0.0.0",()=>console.log("ready"))'],{stdio:['ignore','pipe','inherit']});blockers.push(other);
 await new Promise(r=>other.stdout.once('data',r));
 s=service(C,'status');
 assert.equal(s.state,'port-busy');assert(s.message.includes('Port '+P+' is in use by node (process '+other.pid+')'),s.message);
 message=failure(C,'start');
 assert(message.includes('Port '+P+' is in use by node (process '+other.pid+')'),message);
 message=failure(C,'configure',{bind:'0.0.0.0',publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 assert(message.includes('Port '+P+' is in use by node (process '+other.pid+')')&&message.includes('Nothing was saved'),message);
 assert(alive(other.pid),'a program that is not Transport Desk is never stopped');
 other.kill();await new Promise(r=>other.once('exit',r));
 console.log('PASS start and configuration while another program holds port '+P+' name the port and the program');

 // S3: the child's own error output becomes the reason on screen.
 const key=JSON.parse(fs.readFileSync(clientRuntime)).key;fs.rmSync(key);
 message=failure(C,'start');
 assert(message.includes('TD Client did not start: A certificate file is missing or damaged. Press Confirm configuration to create it again.'),message);
 assert.deepEqual(service(C,'status').processes,[],'no copy is left running after a failed start');
 service(C,'configure',{bind:'0.0.0.0',publicOrigin:'https://'+lan+':'+P,serverUrl:'https://127.0.0.1:'+Q,serverCaCert:ca});
 assert.equal(service(C,'start').state,'running');
 console.log('PASS failed start shows the reason from the program\'s own output, and Confirm configuration repairs it');

 // S5: a TD Client of this installation that this window did not start (no process record) can be stopped.
 fs.rmSync(path.join(labHome,'.transportdesk-client','processes','client.json'));
 s=service(C,'status');assert.equal(s.state,'running');
 assert(!service(C,'stop').running);assert(!alive(s.pid));
 console.log('PASS Stop works for a running TD Client that the window did not start');
}finally{
 for(const b of blockers)try{b.kill()}catch{}
 try{service(C,'stop')}catch{}try{service(S,'stop')}catch{}
 fs.rmSync(lab,{recursive:true,force:true});
}
})().catch(e=>{console.error(e);process.exit(1)})
