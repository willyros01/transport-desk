'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const root=path.join(os.homedir(),'.td-rfc-lab'),tokenFile=path.join(root,'desktop-control-token');
function token(){return fs.readFileSync(tokenFile,'utf8').trim()}
async function call(action,body){
 const r=await fetch('http://127.0.0.1:8781/'+action,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token(),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(3000)});
 if(!r.ok)throw Error('Simulator control rejected the operation.');
 return r.json();
}
async function status(){try{return await call('status')}catch{return {running:false}}}
async function startUnlocked(password){
 if(!password||password.length<8)throw Error('Enter a lab-only RFC password of at least 8 characters.');
 if((await status()).running)return {running:true};
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 const controlToken=fs.existsSync(tokenFile)?token():crypto.randomBytes(32).toString('hex');
 if(!fs.existsSync(tokenFile))fs.writeFileSync(tokenFile,controlToken,{mode:0o600,flag:'wx'});
 const python=process.env.TD_PYTHON||path.join(path.dirname(process.execPath),'python',process.platform==='win32'?'python.exe':'bin/python3');
 if(!fs.existsSync(python))throw Error('Bundled simulator Python runtime is missing.');
 const log=fs.openSync(path.join(root,'simulator.log'),'a',0o600);
 try{
  const child=spawn(python,[path.join(__dirname,'application','start_lab.py'),'--state-file',path.join(root,'state.json')],{detached:true,windowsHide:true,stdio:['ignore',log,log],env:{...process.env,TD_LAB_RFC_PASSWORD:password,TD_LAB_CONTROL_TOKEN:controlToken}});
  child.on('error',()=>{});child.unref();
 }finally{fs.closeSync(log)}
 for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,250));if((await status()).running)return {running:true}}
 throw Error('Simulator failed its startup check. Review the private simulator log.');
}
async function start(password){
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 const lock=path.join(root,'desktop-start.lock');
 try{fs.mkdirSync(lock,{mode:0o700})}catch{throw Error('A simulator startup is already in progress or needs recovery.')}
 try{return await startUnlocked(password)}finally{fs.rmdirSync(lock)}
}
module.exports={status,start,stop:()=>call('stop',{}),generate:count=>call('generate',{count})};
