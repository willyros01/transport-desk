'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net'),{spawn,spawnSync,execFileSync}=require('node:child_process');
const root=path.join(os.homedir(),'.td-rfc-lab'),tokenFile=path.join(root,'desktop-control-token');
const passwordFile=path.join(root,'tdlab-password.json'),recordFile=path.join(root,'simulator-process.json'),exitFile=path.join(root,'simulator-exit.json'),logFile=path.join(root,'simulator.log');
const script=path.join(__dirname,'application','start_lab.py');
const SYSTEMS=[['DEV','100',3300],['QAS','200',3301],['PRD','300',3302]],CONTROL=8781,ORGANIZER=8780;
// Second lab landscape BW (BWD -> BWQ -> BWP, its own TMS domain). Switched on or off here; remembered in bw-landscape.json.
const BW_SYSTEMS=[['BWD','100',3303],['BWQ','200',3304],['BWP','300',3305]],bwFile=path.join(root,'bw-landscape.json');
const bwWanted=()=>readJSON(bwFile)?.enabled===true;
const ALL_PORTS=[...SYSTEMS.map(s=>s[2]),ORGANIZER,CONTROL,8791,8792,8793];   // 8791/8792: lab ticket simulator; 8793: lab SAP Cloud Transport Management (when switched on)
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function token(){return fs.readFileSync(tokenFile,'utf8').trim()}
async function call(action,body,timeout=3000){
 const r=await fetch('http://127.0.0.1:'+CONTROL+'/'+action,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token(),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(timeout)});
 if(!r.ok)throw Error('Simulator control rejected the operation.');
 return r.json();
}
function readJSON(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
function alive(pid){
 if(!Number.isInteger(pid)||pid<2)return false;
 try{process.kill(pid,0)}catch(e){return e.code==='EPERM'}
 if(process.platform==='linux'){try{if(/^\d+ \(.*\) [ZX] /s.test(fs.readFileSync('/proc/'+pid+'/stat','utf8')))return false}catch{return false}}
 return true;
}
function commandLine(pid){
 try{
  if(process.platform==='linux')return fs.readFileSync('/proc/'+pid+'/cmdline','utf8').replaceAll('\0',' ');
  if(process.platform==='darwin')return execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],{encoding:'utf8'});
  return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-CimInstance Win32_Process -Filter "ProcessId = '+pid+'").CommandLine'],{encoding:'utf8',windowsHide:true});
 }catch{return ''}
}
/** True when the process runs this installed application's start_lab.py. */
function isOurSimulator(pid){
 const command=commandLine(pid).replaceAll('\\','/');
 const forms=[script];try{forms.push(fs.realpathSync(script))}catch{}
 return forms.some(f=>command.includes(f.replaceAll('\\','/')));
}
/** PID of the process listening on a local TCP port, when the system will tell us. */
function portHolder(port){
 try{
  if(process.platform==='linux'){
   const inodes=new Set();
   for(const table of ['/proc/net/tcp','/proc/net/tcp6']){
    let text='';try{text=fs.readFileSync(table,'utf8')}catch{continue}
    for(const line of text.split('\n').slice(1)){const f=line.trim().split(/\s+/);if(f.length>9&&f[3]==='0A'&&parseInt(f[1].split(':').pop(),16)===port)inodes.add('socket:['+f[9]+']')}
   }
   if(!inodes.size)return null;
   for(const pid of fs.readdirSync('/proc')){
    if(!/^\d+$/.test(pid))continue;
    let fds;try{fds=fs.readdirSync('/proc/'+pid+'/fd')}catch{continue}
    for(const fd of fds){try{if(inodes.has(fs.readlinkSync('/proc/'+pid+'/fd/'+fd)))return Number(pid)}catch{}}
   }
   return null;
  }
  if(process.platform==='darwin'){const out=execFileSync('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-Fp'],{encoding:'utf8',timeout:5000});const m=out.match(/^p(\d+)/m);return m?Number(m[1]):null}
  const out=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-NetTCPConnection -LocalPort '+port+' -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess'],{encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  return /^\d+$/.test(out)?Number(out):null;
 }catch{return null}
}
function describeProcess(pid){
 const command=commandLine(pid).trim();const name=command?path.basename(command.split(' ')[0]):'';
 return (name||'a program')+' (process '+pid+')';
}
function describeHolder(port){const pid=portHolder(port);return pid?describeProcess(pid):'another program'}
/** Is anything accepting connections on 127.0.0.1:port? 'open' or 'closed'. */
function tcpOpen(port,timeout=1000){
 return new Promise(resolve=>{const s=net.connect({host:'127.0.0.1',port});const done=v=>{s.destroy();resolve(v)};s.setTimeout(timeout,()=>done('open'));s.once('connect',()=>done('open'));s.once('error',()=>done('closed'))});
}
/** RFC liveness: send the protocol's first frame; a working listener answers at once. */
function rfcCheck(port,timeout=1500){
 return new Promise(resolve=>{
  const s=net.connect({host:'127.0.0.1',port});let got=0;
  const done=v=>{s.destroy();resolve(v)};
  s.setTimeout(timeout,()=>done('silent'));
  s.once('connect',()=>{const frame=Buffer.alloc(68);frame.writeUInt32BE(64,0);frame[4]=2;frame[5]=3;s.write(frame)});
  s.on('data',b=>{got+=b.length;if(got>=4)done('answering')});
  s.once('end',()=>done(got>=4?'answering':'silent'));
  s.once('error',e=>done(e.code==='ECONNREFUSED'?'refused':'silent'));
 });
}
async function controlCheck(timeout=2000){
 let secret='none';try{secret=token()}catch{}
 try{
  const r=await fetch('http://127.0.0.1:'+CONTROL+'/status',{headers:{Authorization:'Bearer '+secret},signal:AbortSignal.timeout(timeout)});
  if(r.status===403)return 'rejected';
  return r.ok?'answering':'silent';
 }catch(e){return e.cause?.code==='ECONNREFUSED'?'refused':'silent'}
}
function record(){const r=readJSON(recordFile);return r&&Number.isInteger(r.pid)?r:null}
/** The simulator's true state from the control service and each RFC port. Never throws. */
async function status(){
 const current={...await check(),passwordSet:fs.existsSync(passwordFile)},enabled=bwWanted();
 const folder=transportNote();if(folder)current.note=[current.note,folder].filter(Boolean).join(' ');
 const ports=enabled?await Promise.all(BW_SYSTEMS.map(s=>rfcCheck(s[2]))):BW_SYSTEMS.map(()=>'off');
 current.bw={enabled,systems:BW_SYSTEMS.map(([sid,client,port],i)=>({sid,client,port,state:ports[i]}))};
 if(current.running&&enabled&&ports.some(p=>p!=='answering'))current.bw.message='BW landscape: '+BW_SYSTEMS.filter((s,i)=>ports[i]!=='answering').map(s=>s[0]+'/'+s[1]+' (port '+s[2]+')').join(', ')+' not answering.';
 return current;
}
/** Switch the BW landscape on or off (kept across restarts); a running simulator opens or closes its ports at once. */
async function setBw(enabled){
 if(typeof enabled!=='boolean')throw Error('Choose on or off.');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 fs.writeFileSync(bwFile,JSON.stringify({enabled}),{mode:0o600});
 const current=await check();
 if(current.running)await call('bw',{enabled},15000);
 return status();
}
async function check(){
 try{
  const rec=record(),running=rec&&alive(rec.pid);
  const [control,...ports]=await Promise.all([controlCheck(),...SYSTEMS.map(s=>rfcCheck(s[2]))]);
  const systems=SYSTEMS.map(([sid,client,port],i)=>({sid,client,port,state:ports[i]}));
  const pid=running?rec.pid:undefined;
  if(control==='answering'&&ports.every(p=>p==='answering'))return {running:true,state:'running',message:'DEV/100 · QAS/200 · PRD/300 — running',pid,systems};
  if(control==='refused'&&ports.every(p=>p==='refused')&&!running){
   let note='';
   if(rec)note='The simulator ended unexpectedly; no reason was recorded (it was ended from outside, for example by the system). Press Start to start it again.';
   else{const last=readJSON(exitFile);if(last&&last.expected===false)note='The simulator stopped unexpectedly: '+last.reason}
   return {running:false,state:'stopped',message:'Landscape stopped',note,systems};
  }
  if(control==='refused'&&!running){
   // Not our simulator: another program holds a lab port.
   for(const s of systems)if(s.state!=='refused'){const pid=portHolder(s.port);if(pid&&!isOurSimulator(pid))return {running:false,state:'port-busy',systems,
    message:'Landscape stopped. Port '+s.port+' ('+s.sid+'/'+s.client+') is in use by '+describeProcess(pid)+'. Close it, then press Start.'}}
  }
  if(control==='rejected'&&!running)return {running:false,state:'other',stoppable:true,systems,
   message:'Another TD Simulator, not started from this window, is using the lab ports. Stop it where it was started, or press Stop.'};
  const parts=[];
  if(control!=='answering')parts.push('the control service (port '+CONTROL+')');
  for(const s of systems)if(s.state!=='answering')parts.push(s.sid+'/'+s.client+' (port '+s.port+')');
  return {running:false,state:'not-responding',stoppable:true,pid,systems,
   message:'Not responding: '+parts.join(', ')+'. Press Stop, then Start.'};
 }catch(error){
  return {running:false,state:'unknown',stoppable:true,message:'Could not check the simulator: '+error.message+'. Press Stop, then Start.'};
 }
}
function signalSimulator(rec,signal){
 if(process.platform==='win32'){if(signal==='SIGKILL'||signal==='SIGTERM')spawnSync('taskkill',['/PID',String(rec.pid),'/T','/F'],{windowsHide:true});return}
 // Only a process that leads its own group (as started from this window) is signalled as a group.
 const target=rec.pgid===rec.pid?-rec.pid:rec.pid;
 try{process.kill(target,signal)}catch(e){if(e.code!=='ESRCH')throw e}
}
async function portsFree(deadline){
 for(;;){
  const open=[];for(const port of [...ALL_PORTS,...BW_SYSTEMS.map(s=>s[2])])if(await tcpOpen(port,500)==='open')open.push(port);
  if(!open.length)return [];
  if(Date.now()>deadline)return open;
  await sleep(200);
 }
}
async function waitGone(pid,ms){const end=Date.now()+ms;while(alive(pid)&&Date.now()<end)await sleep(100);return !alive(pid)}
/** Stop the landscape, also when its control service is hung or gone. */
async function stop(){
 let rec=record();
 // A record whose process number now belongs to another program is stale: never signal it.
 if(rec&&alive(rec.pid)&&!isOurSimulator(rec.pid)){fs.rmSync(recordFile,{force:true});rec=null}
 // A simulator started elsewhere: find it by its port, but only stop our own application's copy.
 if(!rec||!alive(rec.pid)){
  for(const port of [CONTROL,...SYSTEMS.map(s=>s[2])]){const pid=portHolder(port);if(pid&&alive(pid)){rec={pid,pgid:pid,found:true};break}}
 }
 let asked=false;
 try{await call('stop',{},2000);asked=true}catch{}
 if(rec&&alive(rec.pid)&&!(asked&&await waitGone(rec.pid,6000))){
  if(!isOurSimulator(rec.pid))throw Error('Another program, '+describeProcess(rec.pid)+', is using the lab ports. Nothing was stopped. Close it, then press Start.');
  if(rec.found)rec.pgid=undefined;
  try{signalSimulator(rec,'SIGUSR1');await sleep(300)}catch{}   // write a thread dump to simulator.log when it can
  signalSimulator(rec,'SIGTERM');try{signalSimulator(rec,'SIGCONT')}catch{}
  if(!await waitGone(rec.pid,3000)){signalSimulator(rec,'SIGKILL');await waitGone(rec.pid,3000)}
  if(alive(rec.pid))throw Error('The simulator (process '+rec.pid+') did not stop. Restart the computer if this continues.');
 }
 const open=await portsFree(Date.now()+5000);
 if(open.length)throw Error('Port '+open[0]+' is still in use by '+describeHolder(open[0])+'. Close it, then press Start.');
 const left=record();if(left&&!alive(left.pid))fs.rmSync(recordFile,{force:true});
 return {running:false,state:'stopped',message:'Landscape stopped'};
}
// 0.5.7.6: where the simulator keeps its pretend SAP transport directory, and why (shown in the window).
const transportNoteFile=path.join(root,'transport-directory.json');
const MARKER='TD simulator only\n';
// Python on Windows writes the mark with a Windows line ending; both forms are the same mark.
const marked=dir=>{try{const m=path.join(dir,'.td-simulator');return !fs.lstatSync(m).isSymbolicLink()&&fs.readFileSync(m,'utf8').replace(/\r\n/g,'\n')===MARKER}catch{return false}};
function remember(dir,note,extra={}){
 // Keeps the record of a one-time copy from an older folder (copiedFrom, copiedFiles, copiedAt) for the same folder.
 const prev=readJSON(transportNoteFile)||{},kept=prev.dir===dir?Object.fromEntries(Object.entries(prev).filter(([k])=>k.startsWith('copied'))):{};
 try{fs.writeFileSync(transportNoteFile,JSON.stringify({dir,note,...kept,...extra}),{mode:0o600})}catch{}return dir}
function transportNote(){const r=readJSON(transportNoteFile);return r&&typeof r.note==='string'?r.note:''}
// Copy a simulator transport folder (no links followed), keeping each file's content and permission bits.
function copyTree(src,dst){
 fs.mkdirSync(dst,{recursive:true,mode:0o700});let files=0;
 for(const e of fs.readdirSync(src,{withFileTypes:true})){
  const a=path.join(src,e.name),b=path.join(dst,e.name);
  if(e.isSymbolicLink())continue;
  if(e.isDirectory())files+=copyTree(a,b);
  else if(e.isFile()){fs.copyFileSync(a,b);try{fs.chmodSync(b,fs.statSync(a).mode&0o777)}catch{}files++}
 }
 return files;
}
function countFiles(dir){let n=0;for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.isSymbolicLink())continue;if(e.isDirectory())n+=countFiles(path.join(dir,e.name));else if(e.isFile())n++}return n}
// 0.5.7.7: TD never needs the SAP folder /usr/sap/trans (on a real SAP system only <SID>adm uses it, and TD reaches SAP by RFC).
// TD Simulator stands in for the SAP system and always keeps its pretend transport folder in its own home folder,
// ~/.td-rfc-lab/trans, on Linux, Mac and Windows: no administrator rights, nothing created outside the home folder.
// Simulator data that 0.5.7.6 or older kept in a TD-marked SAP-path folder is copied over once; that old folder is
// left as it is (no administrator rights are needed). A real SAP folder (no TD mark) is never read or changed.
function prepareTransportDirectory(){
 if(process.env.TD_LAB_TRANS_DIR)return process.env.TD_LAB_TRANS_DIR;
 const own=path.join(root,'trans');
 if(marked(own))return remember(own,'');
 const legacy=process.env.TD_TEST_SAP_TRANS_TARGET||(process.platform==='win32'?'C:\\usr\\sap\\trans':process.platform==='darwin'?'/usr/local/sap/trans':'/usr/sap/trans');
 let empty=true;try{empty=fs.readdirSync(own).length===0}catch{}
 if(!empty)throw Error('The simulator folder '+own+' holds files without the TD Simulator mark. Move them elsewhere, then press Start.');
 if(marked(legacy)){
  const staged=own+'.copy-'+process.pid;fs.rmSync(staged,{recursive:true,force:true});
  try{
   const copied=copyTree(legacy,staged);
   if(countFiles(staged)!==countFiles(legacy))throw Error('not every file could be copied');
   fs.rmSync(own,{recursive:true,force:true});fs.renameSync(staged,own);
   return remember(own,'',{copiedFrom:legacy,copiedFiles:copied,copiedAt:new Date().toISOString()});
  }catch(e){fs.rmSync(staged,{recursive:true,force:true});throw Error('The simulator data in '+legacy+' could not be copied to '+own+': '+e.message+'. Nothing was changed.')}
 }
 fs.mkdirSync(own,{recursive:true,mode:0o700});
 return remember(own,'');
}
function logSince(offset){
 try{const fd=fs.openSync(logFile,'r');try{const size=fs.fstatSync(fd).size,length=Math.min(size-offset,65536),buffer=Buffer.alloc(Math.max(0,length));fs.readSync(fd,buffer,0,buffer.length,size-buffer.length);return buffer.toString('utf8')}finally{fs.closeSync(fd)}}catch{return ''}
}
function plainStartFailure(text){
 const line=text.split('\n').reverse().find(l=>l.includes('Simulator could not start: '));
 if(line)return line.slice(line.indexOf('Simulator could not start: '));
 const last=text.split('\n').map(l=>l.trim()).filter(Boolean).filter(l=>!/password|login/i.test(l)).slice(-1)[0];
 return 'Simulator could not start'+(last?': '+last:'.');
}
async function startUnlocked(){
 let current=await status();
 if(current.running)return current;
 if(!['stopped','port-busy'].includes(current.state)||(record()&&alive(record().pid)))await stop();   // clean up a hung or leftover simulator first
 for(const port of ALL_PORTS)if(await tcpOpen(port,500)==='open')throw Error('Port '+port+' is in use by '+describeHolder(port)+'. Close it, then press Start.');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 const transportDir=prepareTransportDirectory();
 const controlToken=fs.existsSync(tokenFile)?token():crypto.randomBytes(32).toString('hex');
 if(!fs.existsSync(tokenFile))fs.writeFileSync(tokenFile,controlToken,{mode:0o600,flag:'wx'});
 const python=process.env.TD_PYTHON||path.join(path.dirname(process.execPath),'python',process.platform==='win32'?'python.exe':'bin/python3');
 if(!fs.existsSync(python))throw Error('Bundled simulator Python runtime is missing.');
 let offset=0;try{offset=fs.statSync(logFile).size}catch{}
 const log=fs.openSync(logFile,'a',0o600);let child,exited=null;
 try{
  child=spawn(python,[script,'--state-file',path.join(root,'state.json')],{detached:true,windowsHide:true,stdio:['ignore',log,log],env:{...process.env,TD_LAB_TRANS_DIR:transportDir,TD_LAB_CONTROL_TOKEN:controlToken,TD_LAB_RECORD_DIR:root,TD_LAB_NODE:process.execPath}});
  child.on('error',e=>{exited=e.message});child.on('exit',code=>{exited=code});child.unref();
 }finally{fs.closeSync(log)}
 const deadline=Date.now()+30000;   // a first start also creates the sample transports
 while(Date.now()<deadline){
  await sleep(300);
  if(exited!==null)throw Error(plainStartFailure(logSince(offset))+' Details: '+logFile);
  current=await status();if(current.running)return current;
 }
 try{signalSimulator({pid:child.pid,pgid:child.pid},'SIGKILL')}catch{}
 throw Error('The simulator did not answer within 30 seconds and was stopped. Transport directory: '+transportDir+'. Details: '+logFile);
}
async function start(){
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 const lock=path.join(root,'desktop-start.lock'),owner=path.join(lock,'owner.json');
 try{fs.mkdirSync(lock,{mode:0o700})}
 catch{
  const previous=readJSON(owner);
  if(previous&&alive(previous.pid))throw Error('A simulator start is already in progress.');
  fs.rmSync(lock,{recursive:true,force:true});fs.mkdirSync(lock,{mode:0o700});   // left by an interrupted start
 }
 fs.writeFileSync(owner,JSON.stringify({pid:process.pid}),{mode:0o600});
 try{return await startUnlocked()}finally{fs.rmSync(lock,{recursive:true,force:true})}
}
/** Reset TDLAB password: forget the hash so TD's next logon sets the password again (as Basis would in SU01). */
function resetPassword(){fs.rmSync(passwordFile,{force:true});return {passwordSet:false}}
module.exports={prepareTransportDirectory,status,start,stop,resetPassword,setBw,generate:count=>call('generate',{count},60000)};
