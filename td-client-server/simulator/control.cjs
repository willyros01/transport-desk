'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const {randomBytes,randomUUID,createHash}=require('node:crypto');
const {root,write,read,domain,rpc}=require('./common.cjs');
async function initialize(){
 fs.mkdirSync(root(),{recursive:true,mode:0o700});fs.chmodSync(root(),0o700);
 const file=path.join(root(),'domain.json');
 if(!fs.existsSync(file))write(file,{version:1,domain:'TD_SIMULATION',token:randomBytes(32).toString('base64url'),systems:{}});
 const cfg=require('./transport-area.cjs').initialize(domain());write(file,cfg);
 const tls=path.join(root(),'tls');fs.mkdirSync(tls,{recursive:true,mode:0o700});
 await require('../shared/certificates.cjs').ensureCertificates({directory:tls,caName:'Transport Desk Pseudo SAP CA'});
}
function normalize(value){const sid=String(value||'').toUpperCase();if(!/^[A-Z][A-Z0-9]{2}$/.test(sid))throw new Error('Use a three-character SID, for example DEV, QAS or PRD.');return sid;}
function alive(pid){
 try{process.kill(pid,0);if(process.platform==='linux'&&fs.readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1]?.startsWith('Z '))return false;return true;}
 catch(error){if(error.code==='ESRCH'||error.code==='ENOENT')return false;throw error;}
}
async function locked(action){
 fs.mkdirSync(root(),{recursive:true,mode:0o700});const lock=path.join(root(),'.controller.lock');let acquired=false;
 for(let i=0;i<100;i++){
  try{fs.mkdirSync(lock,{mode:0o700});write(path.join(lock,'owner.json'),{pid:process.pid});acquired=true;break;}
  catch(error){if(error.code!=='EEXIST')throw error;try{if(!alive(read(path.join(lock,'owner.json')).pid)){fs.rmSync(lock,{recursive:true});continue;}}catch(check){if(check.code!=='ENOENT')throw check;}}
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 if(!acquired)throw new Error('Another simulator control command is still running. Try again shortly.');
 try{return await action();}finally{fs.rmSync(lock,{recursive:true,force:true});}
}
async function status(sid){sid=normalize(sid);try{const answer=await rpc(sid,'PING',{},800);return {sid,running:true,...answer};}catch{return {sid,running:false};}}
async function startImpl(sid,role,{foreground=false}={}){
 sid=normalize(sid);role=String(role||sid).toUpperCase();if(!['DEV','QAS','PRD'].includes(role))throw new Error('Use startsap <SID> <DEV|QAS|PRD>. For the standard SIDs the role may be omitted.');
 await initialize();const running=await status(sid);if(running.running)return running;
 const processFile=path.join(root(),sid,'process.json');
 if(fs.existsSync(processFile)){
  const record=read(processFile);
  if(alive(record.pid))throw new Error('A process is still recorded for '+sid+' but its connection is unhealthy. Stop that instance before starting another.');
 }
 const cfg=domain(),existing=cfg.systems[sid];
 if(existing&&existing.role!==role)throw new Error('An existing SID cannot be reassigned to a different landscape role.');
 const used=new Set(Object.values(cfg.systems).map(s=>s.port));let port=existing?.port||40000+(createHash('sha256').update(root()+':'+sid).digest().readUInt16BE(0)%20000);
 if(!existing)while(used.has(port))port++;
 cfg.systems[sid]={sid,role,port,instance:randomUUID()};write(path.join(root(),'domain.json'),cfg);require('./transport-area.cjs').registerSystem(cfg.systems[sid],cfg);fs.mkdirSync(path.join(root(),sid),{recursive:true,mode:0o700});
 const log=path.join(root(),sid,'host.log'),fd=fs.openSync(log,'a',0o600);
 const processHandle=spawn(process.execPath,[path.join(__dirname,'host.cjs'),sid],{env:process.env,detached:!foreground,stdio:foreground?'inherit':['ignore',fd,fd]});fs.closeSync(fd);
 let spawnError;processHandle.on('error',e=>{spawnError=e});if(!foreground)processHandle.unref();
 for(let i=0;i<50;i++){
  if(spawnError)throw spawnError;const answer=await status(sid);if(answer.running&&answer.instance===cfg.systems[sid].instance)return {...answer,log,...(foreground?{processHandle}:{})};
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw new Error('Pseudo-SAP did not start. Check '+log+' for a port or certificate error.');
}
async function stopImpl(sid){
 sid=normalize(sid);const active=await status(sid);
 const file=path.join(root(),sid,'process.json');if(!fs.existsSync(file))throw new Error('The pseudo-SAP PID record is missing; no process was stopped.');
 const record=read(file);if(!Number.isInteger(record.pid)||record.pid<2)throw new Error('Invalid pseudo-SAP PID record.');
 if(!alive(record.pid))return {sid,running:false,alreadyStopped:true};
 if(!active.running)throw new Error('The pseudo-SAP process is alive but its identity cannot be verified over its TLS endpoint. It was not stopped. Check its host log and port.');
 if(record.instance!==active.instance)throw new Error('Pseudo-SAP instance identity mismatch; no process was stopped.');
 process.kill(record.pid,'SIGTERM');
 for(let i=0;i<50;i++){if(!alive(record.pid))return {sid,running:false};await new Promise(resolve=>setTimeout(resolve,100));}
 throw new Error('Pseudo-SAP did not stop. State was retained.');
}
const start=(...args)=>locked(()=>startImpl(...args));
const stop=(...args)=>locked(()=>stopImpl(...args));
async function main(){
 const action=process.argv[2],sid=process.argv[3];
 const role=process.argv[4]?.startsWith('--')?undefined:process.argv[4];
 const result=action==='start'?await start(sid,role,{foreground:process.argv.includes('--foreground')}):action==='stop'?await stop(sid):action==='status'?await status(sid):null;
 if(!result)throw new Error('Use startsap <SID> [ROLE], stopsap <SID>, or statussap <SID>.');
 console.log(result.sid+': '+(result.running?'RUNNING':'STOPPED')+(result.role?' ('+result.role+')':'')+(result.log?'\nLog: '+result.log:''));
 if(result.processHandle)await new Promise((resolve,reject)=>{result.processHandle.once('error',reject);result.processHandle.once('exit',code=>code===0?resolve():reject(new Error('Pseudo-SAP host exited with '+code)));});
}
module.exports={start,stop,status,initialize};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
