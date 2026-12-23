'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),tls=require('node:tls'),https=require('node:https'),{X509Certificate}=require('node:crypto'),{spawn,execFileSync}=require('node:child_process');
const application=path.join(__dirname,'application');
const component=fs.readFileSync(path.join(__dirname,'COMPONENT'),'utf8').trim();
const Name=component==='client'?'TD Client':'TD Server';
const root=component==='client'?path.join(os.homedir(),'.transportdesk-client'):path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs');
const file=path.join(root,'runtime.json');
const env={...process.env,TD_RUNTIME_DIR:root,TD_DESKTOP_LAUNCH:'1'};
const bundledPython=path.join(path.dirname(process.execPath),'python',process.platform==='win32'?'python.exe':'bin/python3');
if(component==='server'&&fs.existsSync(bundledPython))env.TD_PYTHON=bundledPython;
// The installed program file of this component: the identity checked before any process is stopped.
const expected=path.join(application,component,component+'.cjs');
// Connection errors that mean "this computer may not reach its own network address" (macOS Local Network privacy, firewalls).
const BLOCKED=new Set(['EHOSTUNREACH','ENETUNREACH','EPERM','EACCES']);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const mac=()=>process.platform==='darwin'||process.env.TD_TEST_MAC_WORDING==='1';

// A runtime.json without addresses (e.g. only the Mac certificate-trust flag) is not a configuration yet.
function config(){try{const c=JSON.parse(fs.readFileSync(file));return c&&c.publicOrigin?c:null}catch(e){if(e.code==='ENOENT')return null;throw e}}
function network(){return require('./application/shared/network-setup.cjs')}
/** Where this component listens, from a saved configuration. */
function listenOf(c){
 if(component==='server')return {bind:c.serverBind||'127.0.0.1',port:Number(c.serverPort||new URL(c.serverUrl).port||443)};
 return {bind:c.clientBind||'0.0.0.0',port:Number(c.clientPort||new URL(c.publicOrigin).port||443)};
}
const addressOf=c=>component==='server'?c.serverUrl:c.publicOrigin;
const ALL_NETWORKS={name:'All networks on this computer',address:'0.0.0.0'};
const LOOPBACK=new Set(['127.0.0.1','localhost','::1']);
const where=bind=>bind==='0.0.0.0'?'all networks (0.0.0.0)':bind;
/** Other devices (iPad, phone) can use it: the browser address is not this computer only, and TD Client listens beyond it. */
const reachable=(publicOrigin,bind)=>!LOOPBACK.has(new URL(publicOrigin).hostname)&&(component==='server'||!LOOPBACK.has(bind));
/**
 * The one choice "Use from other devices on my network": on = the LAN browser address (TD Client listening on all
 * networks), off = this computer only. Settings without the choice are kept as entered.
 */
async function applyOtherDevices(input){
 if(input.otherDevices===undefined)return {...input,networkMode:'manual'};
 const on=input.otherDevices===true||input.otherDevices==='on',{otherDevices,...rest}=input;
 let url;try{url=new URL(rest.publicOrigin)}catch{return rest}
 if(on){
  const current=await require('./application/shared/network-recovery.cjs').snapshot();
  if(!current.host)throw Error('No Wi-Fi or Ethernet network address was found. Connect this computer to your network first. Nothing was saved.');
  const local=network().localServer();
  // The verified local server is the authority for the shared browser origin.
  if(component==='client'&&local&&rest.serverCaCert===local.ca&&rest.serverUrl===local.url){
   url=new URL(local.publicOrigin);rest.localServerManaged=true;
  }else url.hostname=current.host;
 }else url.hostname='127.0.0.1';
 rest.publicOrigin=url.origin;rest.networkMode=on?'automatic':'loopback';
 if(component==='client')rest.bind=on?'0.0.0.0':'127.0.0.1';
 if(component==='server'&&on&&!LOOPBACK.has(rest.bind)){rest.bind='0.0.0.0';const a=new URL(rest.serverUrl);if(!LOOPBACK.has(a.hostname)){a.hostname=url.hostname;rest.serverUrl=a.origin;}}
 return rest;
}

function defaults(){
 const net_=network(),local=net_.localServer(),saved=config(),addresses=net_.choices();
 const lan=net_.lanAddress?net_.lanAddress(addresses):null;
 const publicOrigin=saved?.publicOrigin||(component==='client'&&local?.publicOrigin)||'https://127.0.0.1:8765';
 return {addresses:[...addresses,ALL_NETWORKS],saved:!!saved,bind:saved?.[component+'Bind']||'127.0.0.1',publicOrigin,
  serverUrl:saved?.serverUrl||local?.url||'https://127.0.0.1:8766',serverCaCert:saved?.serverCaCert||local?.ca||'',
  lan,networkFallback:saved?.networkFallback,networkMode:saved?.networkMode,otherDevices:!!saved&&reachable(publicOrigin,listenOf(saved).bind),
  rootCertificate:saved?.tlsSource==='company'?saved.caCert:path.join(root,'tls','root.crt'),localServer:component==='client'&&!!local};
}

// ---- processes ---------------------------------------------------------------------------
function alive(pid){
 if(!Number.isInteger(pid)||pid<2)return false;
 try{process.kill(pid,0)}catch(e){return e.code==='EPERM'}
 if(process.platform==='linux'){try{if(/^\d+ \(.*\) [ZX] /s.test(fs.readFileSync('/proc/'+pid+'/stat','utf8')))return false}catch{return false}}
 return true;
}
function powershell(command){return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:15000})}
function commandLine(pid){
 try{
  if(process.platform==='linux')return fs.readFileSync('/proc/'+pid+'/cmdline','utf8').replaceAll('\0',' ');
  if(process.platform==='darwin')return execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],{encoding:'utf8'});
  return powershell('(Get-CimInstance Win32_Process -Filter "ProcessId = '+pid+'").CommandLine');
 }catch{return ''}
}
const normal=s=>s.replaceAll('\\','/');
/** Is this process this installation's own TD component? (Checked before anything is stopped.) */
function belongsHere(pid){const command=normal(commandLine(pid));return [expected,...(()=>{try{return [fs.realpathSync(expected)]}catch{return []}})()].some(f=>command.includes(normal(f)))}
/** All running processes of this installed component (started by this window or not). */
function ourProcesses(){
 if(process.platform==='win32'){
  // One PowerShell call: matching processes and their listening sockets ("pid address port").
  // The query's own PowerShell process carries the path in its command line too, so it is left out.
  const found=new Map();
  try{
   const out=powershell("foreach($x in (Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -notmatch '^(powershell|pwsh)' -and $_.CommandLine -like '*"+expected.replaceAll("'","''")+"*' })){ $l=@(Get-NetTCPConnection -OwningProcess $x.ProcessId -State Listen -ErrorAction SilentlyContinue); if($l.Count){ foreach($c in $l){ \"$($x.ProcessId) $($c.LocalAddress) $($c.LocalPort)\" } } else { \"$($x.ProcessId)\" } }");
   for(const line of out.split('\n')){const [pid,address,port]=line.trim().split(' ');if(!/^\d+$/.test(pid||'')||Number(pid)===process.pid)continue;if(!found.has(Number(pid)))found.set(Number(pid),[]);if(address&&port)found.get(Number(pid)).push({address:address==='::'?'0.0.0.0':address,port:Number(port)})}
  }catch{}
  const record=readRecord();
  if(record&&!found.has(record.pid)&&alive(record.pid)&&record.entry&&path.resolve(record.entry)===path.resolve(expected))found.set(record.pid,listeningOf(record.pid));
  return [...found].map(([pid,listening])=>({pid,listening}));
 }
 const found=new Set();
 try{
  if(process.platform==='linux'){for(const pid of fs.readdirSync('/proc'))if(/^\d+$/.test(pid)&&Number(pid)!==process.pid&&alive(Number(pid))&&belongsHere(Number(pid)))found.add(Number(pid))}
  else{for(const line of execFileSync('/bin/ps',['-axww','-o','pid=,command='],{encoding:'utf8'}).split('\n')){const m=line.trim().match(/^(\d+)\s+(.*)$/);if(m&&normal(m[2]).includes(normal(expected)))found.add(Number(m[1]))}}
 }catch{}
 const record=readRecord();if(record&&!found.has(record.pid)&&alive(record.pid)&&belongsHere(record.pid))found.add(record.pid);
 found.delete(process.pid);
 return [...found].map(pid=>({pid,listening:listeningOf(pid)}));
}
function readRecord(){try{return JSON.parse(fs.readFileSync(path.join(root,'processes',component+'.json')))}catch{return null}}
function hexAddress(hex){if(hex.length!==8)return hex==='00000000000000000000000000000000'?'0.0.0.0':'::';return [3,2,1,0].map(i=>parseInt(hex.slice(i*2,i*2+2),16)).join('.')}
function linuxListeners(){
 const rows=[];
 for(const table of ['/proc/net/tcp','/proc/net/tcp6']){
  let text='';try{text=fs.readFileSync(table,'utf8')}catch{continue}
  for(const line of text.split('\n').slice(1)){const f=line.trim().split(/\s+/);if(f.length>9&&f[3]==='0A'){const [a,p]=f[1].split(':');rows.push({address:hexAddress(a),port:parseInt(p,16),inode:'socket:['+f[9]+']'})}}
 }
 return rows;
}
function socketsOf(pid){const set=new Set();try{for(const fd of fs.readdirSync('/proc/'+pid+'/fd')){try{set.add(fs.readlinkSync('/proc/'+pid+'/fd/'+fd))}catch{}}}catch{}return set}
/** Addresses and ports a process is listening on. */
function listeningOf(pid){
 try{
  if(process.platform==='linux'){const s=socketsOf(pid);return linuxListeners().filter(r=>s.has(r.inode)).map(({address,port})=>({address,port}))}
  if(process.platform==='darwin')return execFileSync('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-iTCP','-sTCP:LISTEN','-Fn'],{encoding:'utf8',timeout:5000}).split('\n').filter(l=>l.startsWith('n')).map(l=>{const at=l.lastIndexOf(':'),a=l.slice(1,at);return {address:a==='*'?'0.0.0.0':a,port:Number(l.slice(at+1))}});
  return powershell('Get-NetTCPConnection -OwningProcess '+pid+' -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.LocalAddress + " " + $_.LocalPort }').split('\n').map(l=>l.trim().split(' ')).filter(x=>x.length===2).map(([address,port])=>({address,port:Number(port)}));
 }catch{return []}
}
/** Process listening on a local port, when the system tells us. */
function portHolder(port){
 try{
  if(process.platform==='linux'){
   const inodes=new Set(linuxListeners().filter(r=>r.port===port).map(r=>r.inode));if(!inodes.size)return null;
   for(const pid of fs.readdirSync('/proc'))if(/^\d+$/.test(pid)){const s=socketsOf(pid);for(const i of inodes)if(s.has(i))return Number(pid)}
   return null;
  }
  if(process.platform==='darwin'){const m=execFileSync('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-Fp'],{encoding:'utf8',timeout:5000}).match(/^p(\d+)/m);return m?Number(m[1]):null}
  const id=powershell('(Get-NetTCPConnection -LocalPort '+port+' -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess').trim();
  return /^\d+$/.test(id)?Number(id):null;
 }catch{return null}
}
function programName(pid){const c=commandLine(pid).trim();return c?path.basename(c.split(/\s+/)[0]):''}
/** Plain description of whoever holds a port that is not this installation's TD. */
function describeHolder(port){
 const pid=portHolder(port);
 if(!pid)return 'another program';
 const command=normal(commandLine(pid));
 if(/\/(client\/client|server\/server)\.cjs/.test(command))return 'another Transport Desk copy that was not installed here (process '+pid+')';
 return (programName(pid)||'another program')+' (process '+pid+')';
}
/** Can this component listen on bind:port now? 'free', 'busy' or 'unavailable' (address not on this computer). */
function portState(bind,port){
 return new Promise(resolve=>{const s=net.createServer();s.once('error',e=>resolve(e.code==='EADDRINUSE'?'busy':e.code==='EADDRNOTAVAIL'?'unavailable':'free'));s.listen({port,host:bind,exclusive:true},()=>s.close(()=>resolve('free')))});
}

// ---- health check ------------------------------------------------------------------------
/**
 * HTTPS health check of a configuration. A service listening on all networks or on this computer
 * only is checked through 127.0.0.1 (no network round trip), presenting its public name.
 */
function probe(c,{url=addressOf(c),listen=listenOf(c),ca=c.caCert,timeout=2500}={}){
 const target=new URL(url),local=['0.0.0.0','127.0.0.1','::'].includes(listen.bind);
 const host=local?'127.0.0.1':listen.bind;
 return new Promise(resolve=>{
  let caBytes;try{caBytes=ca?fs.readFileSync(ca):undefined}catch(e){return resolve({ok:false,code:'NO_CA',error:e})}
  const request=https.get({host,port:listen.port,path:'/api/health',headers:{Host:target.host},ca:caBytes,agent:false,timeout,
   servername:net.isIP(target.hostname)?undefined:target.hostname,checkServerIdentity:(_,cert)=>tls.checkServerIdentity(target.hostname,cert)},response=>{
   let body='';response.setEncoding('utf8');response.on('data',b=>{if(body.length<65536)body+=b});
   response.on('end',()=>{let health=null;try{health=JSON.parse(body)}catch{}resolve(response.statusCode===200&&health?.service==='td-server'?{ok:true,health}:{ok:false,status:response.statusCode,body:body.trim().slice(0,200)})});
  });
  request.on('timeout',()=>request.destroy(Object.assign(Error('timeout'),{code:'ETIMEDOUT'})));
  request.on('error',error=>resolve({ok:false,code:error.code||'ERROR',error,host}));
 });
}
function blockedMessage(host){
 return mac()?'This computer could not reach its own network address '+host+': macOS may be blocking local network access. Open System Settings > Privacy & Security > Local Network and turn on '+Name+'.'
  :'This computer could not reach its own network address '+host+': a firewall or network setting may be blocking it.';
}
function reason(result){
 if(result.code==='ECONNREFUSED')return 'nothing is answering';
 if(result.code==='ETIMEDOUT')return 'no answer within a few seconds';
 if(/CERT|SELF_SIGNED|ERR_TLS/.test(result.code||''))return 'its certificate is not trusted or does not cover this address';
 if(result.status)return 'it answered with error '+result.status;
 return result.code||'unknown error';
}

// ---- status -------------------------------------------------------------------------------
/** The data replaced by the last restore, kept for "Undo last restore" (read without loading the server). */
function restoreCheckpoint(){try{const c=JSON.parse(fs.readFileSync(path.join(root,'td-restore.checkpoint.json')));return c.root===path.join(root,'data')?{at:c.at,source:c.source||null}:null}catch{return null}}
async function status(){
 const initial=component==='server'?{firstInstall:!fs.existsSync(path.join(root,'data','activation.json')),restorePending:fs.existsSync(path.join(root,'td-restore.pending')),checkpoint:restoreCheckpoint()}:{};
 const c=config();
 const processes=ourProcesses();
 if(!c){
  if(processes.length)return {...initial,configured:false,running:false,state:'leftover',stoppable:true,processes,message:Name+' is running without a configuration (process '+processes[0].pid+'). Press Stop.'};
  return {...initial,configured:false,running:false,state:'unconfigured',message:'Configuration required'};
 }
 const listen=listenOf(c),url=addressOf(c);
 const base={...initial,configured:true,url,publicOrigin:c.publicOrigin,serverUrl:c.serverUrl,networkFallback:c.networkFallback,networkMode:c.networkMode,bind:listen.bind,port:listen.port,processes,stoppable:processes.length>0};
 const at=(p)=>{const l=p.listening[0];return l?' on '+l.address+' port '+l.port:''};
 const result=await probe(c,{listen});
 if(result.ok){
  const own=processes.find(p=>p.listening.some(l=>l.port===listen.port))||processes[0];
  if(!own){
   const pid=portHolder(listen.port);
   if(pid&&!belongsHere(pid))return {...base,running:false,state:'other-td',stoppable:false,message:'Another Transport Desk copy, not installed here, is answering at '+url+' (process '+pid+'). Stop it where it was started.'};
  }
  const pid=own?.pid||portHolder(listen.port)||undefined;
  const message='Running at '+url+' — listening on '+where(listen.bind)+' port '+listen.port+(pid?', process '+pid:'');
  // A LAN browser address with TD Client listening on this computer only: iPads and phones cannot reach it.
  if(component==='client'&&!LOOPBACK.has(new URL(c.publicOrigin).hostname)&&LOOPBACK.has(listen.bind))
   return {...base,running:true,state:'running',warning:true,pid,message:message+'. Other devices cannot reach it: tick “Use from other devices on my network (iPad, phone)”.'};
  return {...base,running:true,state:'running',operational:result.health.operational===true,pid,message};
 }
 if(processes.length){
  // A process whose sockets cannot be read is taken as the configured one.
  const own=processes.find(p=>p.listening.some(l=>l.port===listen.port&&l.address===listen.bind))||processes.find(p=>!p.listening.length)||null;
  if(!own){const p=processes[0];return {...base,running:false,state:'old-settings',pid:p.pid,message:Name+' is still running with older settings'+at(p)+' (process '+p.pid+'). Press Start to restart it with the new settings.'}}
  if(BLOCKED.has(result.code))return {...base,running:true,state:'running-unverified',pid:own.pid,warning:true,
   message:'Running'+at(own)+' (process '+own.pid+'), but it could not be checked. '+blockedMessage(result.host)};
  if(component==='client'&&result.status===502)return {...base,running:true,state:'server-unavailable',pid:own.pid,warning:true,
   message:'TD Client is running (process '+own.pid+'), but TD Server is not answering at '+c.serverUrl+'. Start TD Server.'};
  if(component==='client'&&result.status===400)return {...base,running:false,state:'old-settings',pid:own.pid,message:'TD Client is still running with an older browser address (process '+own.pid+'). Press Start to restart it with the new settings.'};
  return {...base,running:false,state:'not-answering',pid:own.pid,message:Name+' is running (process '+own.pid+') but not answering at '+url+': '+reason(result)+'. Press Stop, then Start.'};
 }
 const free=await portState(listen.bind,listen.port);
 if(free==='busy')return {...base,running:false,state:'port-busy',message:'Stopped. Port '+listen.port+' is in use by '+describeHolder(listen.port)+'.'};
 if(free==='unavailable')return {...base,running:false,state:'address-unavailable',message:'Stopped. This computer no longer has the address '+listen.bind+'. Choose the listening address again and press Confirm configuration.'};
 return {...base,running:false,state:'stopped',message:'Configured — stopped'};
}

// ---- stop ---------------------------------------------------------------------------------
async function stopProcesses(processes){
 const record=readRecord();
 if(record?.launcher&&record.entry&&path.resolve(record.entry)===path.resolve(expected)&&
    normal(commandLine(record.launcher)).includes(normal(path.join(application,'run.cjs')))){
  fs.writeFileSync(path.join(root,'processes','network-stop-'+record.launcher),String(record.launcher),{mode:0o600});
 }
 for(const {pid} of processes){
  if(!belongsHere(pid))throw Error('Process '+pid+' does not belong to this installed application. Nothing was stopped.');
  try{process.kill(pid,'SIGTERM')}catch(e){if(e.code!=='ESRCH')throw e}
 }
 const deadline=Date.now()+35000;
 while(processes.some(p=>alive(p.pid))){
  if(Date.now()>deadline)throw Error(Name+' is still shutting down. Wait a moment, then try again.');
  await sleep(200);
 }
 const recordPath=path.join(root,'processes',component+'.json');
 try{if(!alive(JSON.parse(fs.readFileSync(recordPath)).pid))fs.rmSync(recordPath)}catch{}
}
async function finishStop(s){
 if(component==='server'&&s.restorePending){
  process.env.TRANSPORT_DESK_REQUEST_DIR=path.join(root,'data');
  const c=config();if(c?.vaultBackend)process.env.TD_VAULT_BACKEND=c.vaultBackend;
  const result=await require(path.join(application,'server','backup.cjs')).applyPending();
  return {...await status(),restored:!!result,simulatorRestored:!!result?.simulator};
 }return s;
}
async function stop(){
 const restarting=readRecord();
 if(restarting?.launcher&&restarting.entry&&path.resolve(restarting.entry)===path.resolve(expected)&&
    normal(commandLine(restarting.launcher)).includes(normal(path.join(application,'run.cjs')))){
  fs.writeFileSync(path.join(root,'processes','network-stop-'+restarting.launcher),String(restarting.launcher),{mode:0o600});
 }
 const c=config();if(!c&&!ourProcesses().length)throw Error('No configuration exists.');
 const processes=ourProcesses();
 if(!processes.length){
  const s=await status();
  if(s.running||s.state==='other-td')throw Error(s.state==='other-td'?s.message:'The running service is not managed by this installation.');
  return finishStop(s);
 }
 await stopProcesses(processes);
 const s=await status();
 if(s.running||s.state==='other-td')throw Error('This installation stopped, but a different service is still responding at '+s.url+'.');
 return finishStop(s);
}

// ---- configure ----------------------------------------------------------------------------
function setupError(error){
 const text=String(error.stderr||error.message||error).split('\n').map(l=>l.trim()).filter(l=>l&&!/^at |^Command failed|^node:|^\^|^Node\.js v/.test(l));
 return Error((text.pop()||'Configuration failed.').replace(/^Error: /,''));
}
async function configure(input){
 const before=await status();
 const ours=before.processes||[],restart=before.running||ours.length>0;
 input=await applyOtherDevices(input);
 let bind=input.bind,port;
 try{port=Number(new URL(component==='server'?input.serverUrl:input.publicOrigin).port||443)}catch{port=null}
 if(port&&bind&&net.isIP(bind)&&!ours.some(p=>p.listening.some(l=>l.port===port))&&await portState(bind,port)==='busy')
  throw Error('Port '+port+' is in use by '+describeHolder(port)+'. Close that program or choose another port. Nothing was saved.');
 // Never leave an older copy running on the old address: stop it, save, then start again.
 if(ours.length)await stopProcesses(ours);
 try{execFileSync(process.execPath,[path.join(application,'setup.cjs'),'--desktop-json'],{input:JSON.stringify(input),env,stdio:['pipe','pipe','pipe'],timeout:60000})}
 catch(error){
  if(restart)await start().catch(()=>{});
  throw setupError(error);
 }
 const result=defaults();
 const signIn=syncLabSignIn(config());if(signIn)result.note=signIn;
 if(restart){result.restarted=true;result.status=await start()}
 return result;
}

// ---- start --------------------------------------------------------------------------------
function logSizes(){const sizes={};for(const name of ['desktop-launch.log',component+'.log']){try{sizes[name]=fs.statSync(path.join(root,name)).size}catch{sizes[name]=0}}return sizes}
function logSince(sizes){
 let text='';
 for(const [name,offset] of Object.entries(sizes)){try{const all=fs.readFileSync(path.join(root,name));text+=all.subarray(Math.min(offset,all.length)).toString('utf8').slice(-20000)+'\n'}catch{}}
 return text;
}
/** Turn the component's own error output into a plain reason. */
function plainFailure(text,c){
 const listen=listenOf(c);let m;
 if((m=text.match(/EADDRINUSE[^\n]*?:(\d+)\b/)))return 'Port '+m[1]+' is already in use by '+describeHolder(Number(m[1]))+'. Close that program or choose another port.';
 if(/EADDRNOTAVAIL/.test(text))return 'This computer no longer has the address '+listen.bind+'. The network may have changed: choose the listening address again and press Confirm configuration.';
 if((m=text.match(/listen EACCES[^\n]*?:(\d+)/)))return 'This computer does not allow port '+m[1]+'. Choose a port above 1024.';
 if((m=text.match(/already running \(PID (\d+)/)))return 'An earlier '+Name+' is still running (process '+m[1]+'). Press Stop, then Start.';
 if(/Another Transport Desk launcher is active/.test(text))return 'Another start of '+Name+' is still in progress. Wait a moment, then try again.';
 if((m=text.match(/The server expects client address (\S+?)\.?\s/)))return 'TD Server expects the browser address '+m[1]+'. Use the same browser address in both windows.';
 if(/Cannot find module/.test(text))return 'Part of the installation is missing. Reinstall '+Name+'.';
 if(/PEM|no start line|ERR_OSSL|\.(?:crt|key)'/.test(text))return 'A certificate file is missing or damaged. Press Confirm configuration to create it again.';
 const lines=text.split('\n').map(l=>l.trim()).filter(l=>l&&!/^at |^\^|^node:|^Node\.js v|^Open https|^TD (client|server) 0\.|^Automatic scheduler|^\{|^\}|^code:|^errno:|^syscall:|^address:|^port:/.test(l));
 const last=lines.filter(l=>/error|fail|cannot|could not|denied|invalid|missing/i.test(l)).pop()||lines.pop();
 return last?last.replace(/^(?:Uncaught )?\w*Error: /,''):'It stopped without giving a reason.';
}
function certificateCovers(c){
 try{const cert=new X509Certificate(fs.readFileSync(c.cert)),host=new URL(addressOf(c)).hostname;return !!(cert.checkHost(host,{subject:'never'})||cert.checkIP(host))}catch{return true}
}
async function checkServerFirst(c){
 const url=new URL(c.serverUrl);
 const result=await probe(c,{url:c.serverUrl,listen:{bind:url.hostname,port:Number(url.port||443)},ca:c.serverCaCert||c.caCert,timeout:5000});
 if(BLOCKED.has(result.code))throw Error('TD Server could not be reached at '+c.serverUrl+'. '+blockedMessage(url.hostname));
 if(!result.ok)throw Error('TD Server is not running or not answering at '+c.serverUrl+' ('+reason(result)+'). Start TD Server first, then start TD Client.');
 if(result.health.publicOrigin&&result.health.publicOrigin!==c.publicOrigin)throw Error('TD Server expects the browser address '+result.health.publicOrigin+', but TD Client uses '+c.publicOrigin+'. Use the same browser address in both windows and press Confirm configuration.');
}
// 0.5.7.7: TD Simulator's lab company sign-in accepts exactly one TD return address. Whenever TD Server's browser
// address changes (Use from other devices, an address typed by hand, an automatic network change, a restore), the
// lab sign-in follows it, so company sign-in keeps working. The lab sign-in service notices the change by itself.
function syncLabSignIn(c){
 if(component!=='server'||!c?.publicOrigin)return '';
 const file=path.join(os.homedir(),'.td-rfc-lab','sso','config.json');
 let lab;try{lab=JSON.parse(fs.readFileSync(file,'utf8'))}catch{return ''}
 const callback=new URL('/auth/callback',c.publicOrigin).href;
 if(!lab||typeof lab!=='object'||lab.callback===callback)return '';
 lab.callback=callback;
 const temp=file+'.'+process.pid+'.tmp';
 try{fs.writeFileSync(temp,JSON.stringify(lab,null,2)+'\n',{mode:0o600});fs.renameSync(temp,file)}catch{try{fs.rmSync(temp,{force:true})}catch{}return ''}
 return 'The lab sign-in service now accepts TD at '+callback+'.';
}
async function start(){
 let c=config();if(!c)throw Error('Configure this installation first.');
 if(!ourProcesses().length){const r=await require('./application/shared/network-recovery.cjs').refreshConfiguration(root,component);c=r.configuration||c;}
 syncLabSignIn(c);
 if(!certificateCovers(c))throw Error('The certificate does not cover '+new URL(addressOf(c)).hostname+'. Press Confirm configuration to renew it.');
 let s=await status();
 if(s.running)return s;
 if(s.processes?.length)await stopProcesses(s.processes);   // an older copy on old settings, or one that stopped answering
 if(s.state==='other-td')throw Error(s.message);
 if(s.state==='port-busy')throw Error('Port '+s.port+' is in use by '+describeHolder(s.port)+'. Close that program or choose another port.');
 if(s.state==='address-unavailable')throw Error(s.message.replace(/^Stopped\. /,''));
 if(component==='client')await checkServerFirst(c);
 const sizes=logSizes();
 const log=fs.openSync(path.join(root,'desktop-launch.log'),'a',0o600);let ended=null,child;
 try{child=spawn(process.execPath,[path.join(application,'run.cjs'),'--component',component],{detached:true,stdio:['ignore',log,log],env,windowsHide:true});child.on('error',e=>{ended=e.message});child.on('exit',code=>{ended=code});child.unref()}finally{fs.closeSync(log)}
 const deadline=Date.now()+20000;
 while(Date.now()<deadline){
  await sleep(400);
  s=await status();
  if(s.running)return s;
  if(ended!==null&&!ourProcesses().length)throw Error(Name+' did not start: '+plainFailure(logSince(sizes),c));
 }
 // Never leave a copy running that did not pass its check.
 const left=ourProcesses();if(left.length)await stopProcesses(left).catch(()=>{});
 throw Error(Name+' did not answer at '+addressOf(c)+' within 20 seconds and was stopped. '+(s.message&&s.state!=='stopped'?s.message:plainFailure(logSince(sizes),c)));
}

/** Preflight the actual browser address using the configured CA. No TLS bypass or unrelated host. */
async function operationsAddress(){
 if(component!=='client')throw Error('Only TD Client opens Transport Desk.');
 const c=config();if(!c)throw Error('Configure and start TD Client first.');
 const current=await status();
 if(!current.running||current.state==='server-unavailable')throw Error(current.message||'Start TD Server, then TD Client.');
 const u=new URL(c.publicOrigin);
 const candidates=[u.origin];
 if(c.networkMode==='automatic'){
  for(const host of [c.networkFallback,'127.0.0.1'].filter(Boolean)){const a=new URL(u.origin);a.hostname=host;candidates.push(a.origin);}
 }
 let last;
 for(const candidate of [...new Set(candidates)]){
  const a=new URL(candidate);
  last=await probe(c,{url:candidate,listen:{bind:a.hostname,port:Number(a.port||443)},timeout:2500});
  if(last.ok&&last.health.publicOrigin===c.publicOrigin)return {url:candidate,publicOrigin:c.publicOrigin};
  if(last.status===502)throw Error('TD Client is running, but TD Server is not answering at '+c.serverUrl+'. Start TD Server.');
 }
 throw Error('Transport Desk cannot be reached at '+c.publicOrigin+' ('+reason(last||{})+'). '+(c.networkFallback?'Current network address: '+c.networkFallback+'. ':'')+'Check TD Client, TD Server and the trusted root certificate.');
}

async function recoverAdministrator(input) {
  if (component !== 'server') throw Error('Use TD Server on the server computer.');
  if (!config()) throw Error('Configure TD Server first.');
  const current = await status();
  if (current.running || current.processes?.length) throw Error('Stop TD Server before resetting an administrator password.');

  process.env.TRANSPORT_DESK_REQUEST_DIR = path.join(root, 'data');
  const server = path.join(application, 'server');
  require(path.join(server, 'licensing.cjs')).verifyAdmin(input.setupKey);
  const access = require(path.join(server, 'access.cjs'));
  const identity = access.accounts().find(user =>
    user.id === input.userId && user.enabled && user.admin && user.authType === 'local');
  if (!identity) throw Error('Enter the user ID of an enabled local administrator.');
  if (input.password !== input.confirmPassword) throw Error('Enter the same new password twice.');

  require(path.join(server, 'identities.cjs')).setPassword(identity.id, input.password);
  return {userId: identity.id};
}
// ---- 0.5.7.6 Full Restore (TD Server desktop window) ----------------------------------------
// Local disaster recovery: always offered, works with TD Server stopped, on a new, partly configured, activated or
// fully configured installation, also with missing or damaged administrator records. Authorized by the operating-system
// account that owns the TD data (only it can run this desktop control program on these files) plus the backup's own
// password. No administrator, setup key or new activation key. Never a network endpoint.
function serverModules(){
 process.env.TRANSPORT_DESK_REQUEST_DIR=path.join(root,'data');
 const c=config();if(c?.vaultBackend)process.env.TD_VAULT_BACKEND=c.vaultBackend;
 return {backup:require(path.join(application,'server','backup.cjs')),c};
}
/** What stays from this computer after a restore (never taken from the backup). */
function keptHere(c){
 const kept=[];
 if(c){kept.push('Browser address '+c.publicOrigin,'TD Server address '+c.serverUrl,'Listening address '+(c.serverBind||'127.0.0.1'));
  kept.push(c.tlsSource==='company'?'Company certificate files':'This computer’s own certificates (root.crt in '+path.join(root,'tls')+')');}
 else kept.push('No network settings yet: press Start after the restore and TD uses this computer’s own address');
 kept.push('This computer’s own key for saved passwords (the vault)');
 return kept;
}
async function fullRestore(input,action){
 if(component!=='server')throw Error('Use TD Server on the server computer.');
 const {backup,c}=serverModules();
 if(action==='list')return {folder:backup.backupsDir(),backups:backup.listBackups()};
 // An unfinished earlier restore (power cut, crash) is first rolled back to the data from before it.
 if(!backup.liveLock())backup.recover();
 if(action==='undo'){
  if(input.confirm!==true)throw Error('Confirm the undo first.');
  if(ourProcesses().length)await stopProcesses(ourProcesses());
  const r=await backup.undo();
  return {...r,status:await status()};
 }
 // 0.5.7.7: a backup from TD Server's own backups folder (listed in the window) or a file chosen anywhere.
 if(typeof input.file==='string'&&input.file&&!input.archive){
  if(!input.file.endsWith('.tdbak'))throw Error('Choose a TD backup file (.tdbak).');
  let st;try{st=fs.statSync(input.file)}catch{throw Error('The backup file '+input.file+' was not found.')}
  if(!st.isFile()||st.size>90*1024*1024)throw Error('Choose a TD backup file (.tdbak) smaller than 90 MB.');
  input={...input,archive:fs.readFileSync(input.file,'utf8')};
 }
 if(typeof input.archive!=='string'||!input.archive)throw Error('Choose a TD backup file (.tdbak).');
 const p=backup.decode(input.archive,input.password);
 const info={...backup.authorize(p,{local:true}),kept:keptHere(c),running:ourProcesses().length>0};
 if(action==='validate')return info;
 if(action!=='apply')throw Error('Unknown restore action.');
 if(input.confirm!==true)throw Error('Confirm the restore first.');
 // TD Server is stopped for the restore and is not started again by itself: the administrator checks first.
 const processes=ourProcesses();if(processes.length)await stopProcesses(processes);
 const result=await backup.applyLocal(p);
 const notes=[];
 if(c){
  const sso=path.join(os.homedir(),'.td-rfc-lab','sso','config.json');
  if(result.simulator&&fs.existsSync(sso)){
   try{const lab=JSON.parse(fs.readFileSync(sso));const changed=syncLabSignIn(c);if(changed)notes.push(changed);
    if(!['127.0.0.1','0.0.0.0'].includes(lab.bind)&&!Object.values(os.networkInterfaces()).flat().some(a=>a&&a.address===lab.bind))
     notes.push('The lab sign-in service listened on '+lab.bind+', which this computer does not have. In TD Simulator › Company sign-in, enter this computer’s address.');}
   catch{}
  }
  notes.push('Company sign-in (SSO): the return address to register with your sign-in service is '+new URL('/auth/callback',c.publicOrigin).href+'.');
 }
 return {...info,...result,restored:true,notes,status:await status()};
}
// First installation is a local TD Server action, never a remote unauthenticated restore endpoint.
async function firstInstall(input,action){
 if(component!=='server')throw Error('Use TD Server on the server computer.');
 // 0.5.7.6: a restore is the same local Full Restore on any installation (no administrator setup key needed).
 if(action==='validate'||action==='restore')return fullRestore(input,action==='validate'?'validate':'apply');
 if(ourProcesses().length)throw Error('Stop TD Server before initial installation or restore.');
 const c=config();
 process.env.TRANSPORT_DESK_REQUEST_DIR=path.join(root,'data');
 if(c?.vaultBackend)process.env.TD_VAULT_BACKEND=c.vaultBackend;
 const server=path.join(application,'server'), licensing=require(path.join(server,'licensing.cjs'));
 if(licensing.status().activated||fs.existsSync(path.join(root,'data','activation.json')))throw Error('Installation already has a license. Use Full Restore to bring back a backup.');
 const backup=require(path.join(server,'backup.cjs'));
 if(action!=='new')throw Error('Unknown installation action.');
 if(backup.isPending())throw Error('A restore is waiting. Apply it before a new installation.');
 const model=require(path.join(server,'model.cjs')),access=require(path.join(server,'access.cjs'));
 model.initialize();access.initializeAccess();
 const auth=await require(path.join(server,'auth.cjs')).createAuth(c?.publicOrigin||'https://127.0.0.1:8765',access.accounts);
 return auth.firstStart({headers:{},socket:{remoteAddress:'local-desktop'}},{appendHeader(){}},input);
}
module.exports={defaults,status,configure,start,stop,recoverAdministrator,operationsAddress,firstInstall,fullRestore};
