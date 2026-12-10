'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{execFileSync}=require('node:child_process');
function alive(pid){
 if(!Number.isInteger(pid)||pid<2)return false;
 try{process.kill(pid,0);if(process.platform==='linux'&&fs.readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1]?.startsWith('Z '))return false;return true;}
 catch(error){if(['ESRCH','ENOENT'].includes(error.code))return false;throw error;}
}
/** False only when the process is known to run something else (its number was reused). */
function runs(pid,entry){
 if(!entry)return true;
 let command;
 try{command=process.platform==='linux'?fs.readFileSync('/proc/'+pid+'/cmdline','utf8').replaceAll('\0',' '):process.platform==='darwin'?execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],{encoding:'utf8'}):null;}catch{return true;}
 return command===null||command.replaceAll('\\','/').includes(String(entry).replaceAll('\\','/'));
}
function reserve(root,components){
 const directory=path.join(root,'processes');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const lock=path.join(directory,'launcher.lock'),owner=path.join(lock,'owner.json'),nonce=randomUUID();
 try{fs.mkdirSync(lock,{mode:0o700});}
 catch(error){
  if(error.code!=='EEXIST')throw error;
  let previous;try{previous=JSON.parse(fs.readFileSync(owner));}catch{throw new Error('Another launcher is initializing. Retry shortly; no process record was changed.');}
  if(alive(previous.pid))throw new Error('Another Transport Desk launcher is active. No duplicate component was started.');
  fs.rmSync(lock,{recursive:true});fs.mkdirSync(lock,{mode:0o700});
 }
 fs.writeFileSync(owner,JSON.stringify({pid:process.pid,nonce}),{mode:0o600,flag:'wx'});
 function release(){try{if(JSON.parse(fs.readFileSync(owner)).nonce===nonce)fs.rmSync(lock,{recursive:true,force:true});}catch(error){if(error.code!=='ENOENT')throw error;}}
 process.once('exit',release);
 try{
  for(const component of components){
   const record=path.join(directory,component+'.json');
   if(fs.existsSync(record)){
    const entry=JSON.parse(fs.readFileSync(record));
    if(alive(entry.pid)&&runs(entry.pid,entry.entry))throw new Error('The TD '+component+' is already running (PID '+entry.pid+(entry.port?', port '+entry.port:'')+'). Stop it in the TD '+component[0].toUpperCase()+component.slice(1)+' window before starting again.');
    fs.rmSync(record);
   }
   if(component==='server'){
    const serverOwner=path.join(root,'data/server.lock/owner.json');
    if(fs.existsSync(serverOwner)&&alive(JSON.parse(fs.readFileSync(serverOwner)).pid))throw new Error('The TD server is already using this runtime. Its process records were preserved.');
   }
  }
  return release;
 }catch(error){release();throw error;}
}
module.exports={reserve,alive};
