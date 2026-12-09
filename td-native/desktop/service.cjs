'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn,execFileSync}=require('node:child_process'),https=require('node:https');
const application=path.join(__dirname,'application');
const component=fs.readFileSync(path.join(__dirname,'COMPONENT'),'utf8').trim();
const root=component==='client'?path.join(os.homedir(),'.transportdesk-client'):path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs');
const file=path.join(root,'runtime.json');
const env={...process.env,TD_RUNTIME_DIR:root,TD_DESKTOP_LAUNCH:'1'};
const bundledPython=path.join(path.dirname(process.execPath),'python',process.platform==='win32'?'python.exe':'bin/python3');
if(component==='server'&&fs.existsSync(bundledPython))env.TD_PYTHON=bundledPython;
function config(){try{return JSON.parse(fs.readFileSync(file))}catch(e){if(e.code==='ENOENT')return null;throw e}}
function defaults(){const network=require('./application/shared/network-setup.cjs'),local=network.localServer(),saved=config();return {addresses:network.choices(),saved:!!saved,bind:saved?.[component+'Bind']||'127.0.0.1',publicOrigin:saved?.publicOrigin||'https://127.0.0.1:8765',serverUrl:saved?.serverUrl||local?.url||'https://127.0.0.1:8766',serverCaCert:saved?.serverCaCert||local?.ca||''}}
async function status(){let c=config();if(!c)return {configured:false,running:false};let url=component==='server'?c.serverUrl:c.publicOrigin;try{let result=await new Promise((resolve,reject)=>{const q=https.get(new URL('/api/health',url),{ca:fs.readFileSync(c.caCert),timeout:2000},r=>{let data='';r.on('data',b=>data+=b);r.on('end',()=>{try{resolve(r.statusCode===200?JSON.parse(data):null)}catch(e){reject(e)}})});q.on('error',reject);q.on('timeout',()=>q.destroy(Error('timeout')))});return {configured:true,running:result?.service==='td-server',operational:result?.operational===true,url,publicOrigin:c.publicOrigin}}catch{return {configured:true,running:false,url,publicOrigin:c.publicOrigin}}}
async function configure(input){if((await status()).running)throw Error('Stop the service before changing network settings.');execFileSync(process.execPath,[path.join(application,'setup.cjs'),'--desktop-json'],{input:JSON.stringify(input),env,stdio:['pipe','pipe','pipe'],timeout:60000});return defaults()}
async function start(){if(!config())throw Error('Configure this installation first.');if((await status()).running)return status();const log=fs.openSync(path.join(root,'desktop-launch.log'),'a',0o600);try{const child=spawn(process.execPath,[path.join(application,'run.cjs'),'--component',component],{detached:true,stdio:['ignore',log,log],env,windowsHide:true});child.on('error',()=>{});child.unref()}finally{fs.closeSync(log)}for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,500));let s=await status();if(s.running)return s}throw Error('Startup health check failed. See desktop-launch.log in '+root)}
async function stop(){
 const c=config();if(!c)throw Error('No configuration exists.');
 const recorded=path.join(root,'processes',component+'.json');
 if(!fs.existsSync(recorded)){if((await status()).running)throw Error('Running service is not managed by this launcher.');return status()}
 const entry=JSON.parse(fs.readFileSync(recorded)),pid=entry.pid;
 if(!Number.isInteger(pid)||pid<2||pid===process.pid)throw Error('Invalid process record.');
 const expected=path.join(application,component,component+'.cjs').replaceAll('\\','/');
 let command;
 try{command=process.platform==='linux'?fs.readFileSync('/proc/'+pid+'/cmdline','utf8').replaceAll('\0',' '):process.platform==='darwin'?execFileSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8'}):execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-CimInstance Win32_Process -Filter "ProcessId = '+pid+'").CommandLine'],{encoding:'utf8',windowsHide:true});}catch{throw Error('Unable to verify the recorded service process. Nothing was stopped.')}
 if(!command.replaceAll('\\','/').includes(expected)||path.resolve(entry.entry)!==path.resolve(expected))throw Error('The recorded process does not belong to this installed application.');
 const {alive}=require('./application/shared/launch-guard.cjs');
 try { process.kill(pid,'SIGTERM'); } catch(error) { if(error.code!=='ESRCH')throw error; }
 const deadline=Date.now()+35000;
 while(Date.now()<deadline){
  if(!alive(pid)){
   const s=await status();
   if(!s.running)return s;
   throw Error('The recorded service stopped, but a different service is still responding at this address.');
  }
  await new Promise(resolve=>setTimeout(resolve,200));
 }
 throw Error('The service process is still shutting down. Check status before restarting.');
}
async function recoverAdministrator(input) {
  if (component !== 'server') throw Error('Use TD Server on the server computer.');
  if (!config()) throw Error('Configure TD Server first.');
  if ((await status()).running) throw Error('Stop TD Server before resetting an administrator password.');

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
module.exports={defaults,status,configure,start,stop,recoverAdministrator};
