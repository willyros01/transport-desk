'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
async function main() {
const runtimeOption = process.argv.indexOf('--runtime');
const componentOption = process.argv.indexOf('--component');
const requestedComponent = componentOption >= 0 ? process.argv[componentOption + 1] : '';
const root = path.resolve((runtimeOption >= 0 ? process.argv[runtimeOption + 1] : '') || process.env.TD_RUNTIME_DIR || path.join(os.homedir(),
  process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS' : '.transportdesk-cs'));
let configuration = JSON.parse(fs.readFileSync(path.join(root, 'runtime.json')));
const fixedComponent=fs.existsSync(path.join(__dirname,'COMPONENT'))?fs.readFileSync(path.join(__dirname,'COMPONENT'),'utf8').trim():null;
const component=fixedComponent||requestedComponent||configuration.component||'both';
if (!['server','client','both'].includes(component))throw new Error('Choose server, client or both.');
const recovery=require('./shared/network-recovery.cjs');
const logFile = path.join(root, component === 'both' ? 'launcher.log' : component + '.log');
const logDescriptor = fs.openSync(logFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0), 0o600);
if (!fs.fstatSync(logDescriptor).isFile()) throw new Error('The worker log must be a regular private file.');
fs.fchmodSync(logDescriptor, 0o600);
for (const stream of [process.stdout, process.stderr]) {
  const original = stream.write.bind(stream);
  stream.write = (chunk, encoding, callback) => { fs.writeSync(logDescriptor, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8')); return original(chunk, encoding, callback); };
}
process.env.TRANSPORT_DESK_REQUEST_DIR = path.join(root, 'data');
if (configuration.vaultBackend) process.env.TD_VAULT_BACKEND = configuration.vaultBackend;
if(component!=='client'&&(fs.existsSync(path.join(root,'td-restore.pending'))||fs.existsSync(path.join(root,'td-restore.journal')))) await require('./server/backup.cjs').applyPending();
const savedEnvironment = component === 'client' ? {} : require('./server/vault.cjs').open().serviceEnvironment || {};
const sharedEnv = () => ({...savedEnvironment, ...process.env, TD_PUBLIC_ORIGIN: configuration.publicOrigin,
  TD_NETWORK_MODE:configuration.networkMode||'manual',TD_NETWORK_FALLBACK:configuration.networkFallback||'',
  TD_TLS_KEY: configuration.key, TD_TLS_CERT: configuration.cert, TD_CA_CERT: configuration.caCert,
  TD_SERVER_ORIGIN:process.env.TD_SERVER_ORIGIN||configuration.serverUrl||'https://127.0.0.1:8766',
  TD_SERVER_CA_CERT: configuration.serverCaCert||'',TD_SERVER_URL:process.env.TD_SERVER_URL||configuration.serverUrl||'https://127.0.0.1:8766',
  TD_SERVER_PORT:process.env.TD_SERVER_PORT||configuration.serverPort||8766,TD_CLIENT_PORT:process.env.TD_CLIENT_PORT||configuration.clientPort||8765,
  TD_SERVER_BIND:process.env.TD_SERVER_BIND||configuration.serverBind||'127.0.0.1',TD_CLIENT_BIND:process.env.TD_CLIENT_BIND||configuration.clientBind||'0.0.0.0',
  TD_AUTH_MODE: process.env.TD_AUTH_MODE || configuration.authMode, TRANSPORT_DESK_REQUEST_DIR: path.join(root, 'data')});
const serverRuntime=component==='client'?{}:{TD_PYTHON:require('./server/bootstrap-rfc.cjs').ensure(),NODE_USE_SYSTEM_CA:process.env.NODE_USE_SYSTEM_CA||'1'};
const children = new Set();
const processDirectory=path.join(root,'processes');
const stopMarker=path.join(processDirectory,'network-stop-'+process.pid);
let restarting=false,checking=false,watcher=null;
const stopRequested=()=>fs.existsSync(stopMarker);
process.once('exit',()=>{try{fs.rmSync(stopMarker,{force:true})}catch{}});
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  if(watcher)clearInterval(watcher);
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 1200);
}
const components=component==='both'?['server','client']:[component];
const releaseLaunch=require('./shared/launch-guard.cjs').reserve(root,components);
function launch(part){
  const shared={...sharedEnv(),...serverRuntime};
  const childEnv = {...shared};
  if (part === 'client') for (const key of Object.keys(childEnv)) {
    if (/^TD_(?:SIM_|RFC_|JCO_|OIDC_|DIRECTORY_|SMTP_|IMAP_|ICLOUD_|GRAPH_|MICROSOFT_|WORKSPACE_|MAIL_GATEWAY|VAULT_|WORKER_TOKEN)/.test(key)) delete childEnv[key];
  }
  const child = spawn(process.execPath, [path.join(__dirname, part, part + '.cjs')], {env: childEnv, stdio: ['inherit','pipe','pipe','ipc']});
  child.stdout.on('data',chunk=>process.stdout.write(chunk));
  child.stderr.on('data',chunk=>process.stderr.write(chunk));
  children.add(child);
  fs.mkdirSync(processDirectory, {recursive: true, mode: 0o700});
  const processFile = path.join(processDirectory, part + '.json');
  // What is really running: the desktop windows show this address and port and stop only this program.
  if (child.pid) fs.writeFileSync(processFile, JSON.stringify({pid: child.pid, entry: path.join(__dirname, part, part + '.cjs'), launcher: process.pid,
    bind: part === 'client' ? shared.TD_CLIENT_BIND : shared.TD_SERVER_BIND, port: Number(part === 'client' ? shared.TD_CLIENT_PORT : shared.TD_SERVER_PORT),
    publicOrigin: configuration.publicOrigin, serverUrl: shared.TD_SERVER_URL, started: new Date().toISOString()}), {mode: 0o600});
  child.once('error', failure => { console.error(failure.message); stop(1); });
  child.once('exit', code => {
    children.delete(child);
    if(restarting&&!stopping&&!stopRequested()){
      restarting=false;
      console.log('Restarting TD '+part+' with the current network settings.');
      launch(part);return;
    }
    restarting=false;
    try { if (JSON.parse(fs.readFileSync(processFile)).pid === child.pid) fs.unlinkSync(processFile); } catch {}
    if (!stopping) { if(watcher)clearInterval(watcher);console.error('TD ' + part + ' stopped with code ' + code + '. Other components remain independent.'); process.exitCode = code || 0; }
  });
}
try {
 if(component!=='both'){
  const result=await recovery.refreshConfiguration(root,component);
  if(result.configuration)configuration=result.configuration;
 }
 for (const part of components)launch(part);
} finally {releaseLaunch();}
if(component!=='both'){
 watcher=setInterval(async()=>{
  if(stopping||restarting||checking||!children.size||stopRequested())return;
  checking=true;
  try{
   const result=await recovery.refreshConfiguration(root,component);
   if(!result.changed||stopping||stopRequested()||!children.size)return;
   const next=result.configuration;
   const listenerChanged=['publicOrigin','serverUrl',component+'Bind'].some(k=>configuration[k]!==next[k]);
   configuration=next;
   if(!listenerChanged){
    for(const child of children)child.send({type:'network-refresh',fallback:next.networkFallback});
   }else{
    restarting=true;
    for(const child of children)child.send({type:'network-restart'});
   }
  }catch(error){console.error('Network address check: '+error.message);}
  finally{checking=false;}
 },15000);watcher.unref();
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
console.log('Open ' + configuration.publicOrigin + ' on this computer or a device on the same trusted network.');

if (process.platform === 'darwin' && component !== 'server') {
  const https = require('node:https');
  const ca = fs.readFileSync(configuration.caCert);
  let attempts = 0;
  function openClient() {
    if (stopping || ++attempts > 40) return;
    const request = https.get(new URL('/api/health', configuration.publicOrigin), {ca, timeout: 2000}, response => {
      response.resume();
      if (response.statusCode === 200) {
        spawn('/usr/bin/open', [configuration.publicOrigin], {stdio: 'ignore'}).on('error', () => {});
      } else setTimeout(openClient, 500);
    });
    request.once('error', () => setTimeout(openClient, 500));
    request.once('timeout', () => request.destroy());
  }
  setTimeout(openClient, 500);
}

}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
