'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const readline = require('node:readline/promises');
const rootDefault = () => path.resolve(process.env.TD_RUNTIME_DIR || path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS' : '.transportdesk-cs'));

function safeRuntime(root) {
  root = path.resolve(root);
  const real = fs.existsSync(root) ? fs.realpathSync(root) : root;
  const home = fs.realpathSync(os.homedir());
  const relativeHome = path.relative(real, home);
  if ([path.parse(real).root, home, fs.realpathSync(__dirname)].some(p => real === path.resolve(p)) || (relativeHome && !relativeHome.startsWith('..') && !path.isAbsolute(relativeHome))) throw new Error('Refusing to remove a system root, home directory, home ancestor or product directory as runtime data.');
  const file = path.join(root, 'runtime.json');
  if (!fs.existsSync(file)) throw new Error('No Transport Desk runtime configuration exists at the selected path. Nothing was removed.');
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('A symbolic-link runtime directory cannot be removed by the uninstaller.');
  const config = JSON.parse(fs.readFileSync(file));
  if (path.resolve(config.root) !== root) throw new Error('Runtime identity does not match its directory. Nothing was removed.');
  return root;
}
function plan({root = rootDefault(), removeData = false} = {}) {
  root = safeRuntime(root);
  const program = fs.existsSync(path.join(root, 'application/server/server.cjs')) ? path.join(root, 'application/server') : fs.existsSync(path.join(__dirname, 'server/server.cjs')) ? path.join(__dirname, 'server') : null;
  const registration = [];
  if (process.platform === 'darwin') {
    for (const [domain,file] of [['system','/Library/LaunchDaemons/com.cuberoot.td.server.plist'],
      ['gui/' + process.getuid(),path.join(os.homedir(),'Library/LaunchAgents/com.cuberoot.transportdesk.plist')]]) {
      if (fs.existsSync(file)) registration.push({kind:'launchd',domain,file,label:domain==='system'?'com.cuberoot.td.server':'com.cuberoot.transportdesk',legacy:domain!=='system'});
    }
  } else if (process.platform === 'linux') {
    const file='/etc/systemd/system/cuberoot-td-server.service';
    if(fs.existsSync(file))registration.push({kind:'systemd',file,label:'cuberoot-td-server.service'});
  } else if (process.platform === 'win32') registration.push({kind:'task',label:'Cuberoot-TD-Server'});
  return {root,program,registration,removeData,steps:['Stop the TD server worker','Remove the server background registration','Remove the installed server program',
    removeData?'Permanently remove server data, including requests, audit, secrets and activation. Shared client/runtime TLS files are retained. A new server installation needs a new owner-issued key.':'Preserve requests, audit, configuration, secrets and activation for this installation.',
    'Keep the separately installed client and shared Node.js/Java prerequisites. A legacy combined service also stops its hosted client.']};
}
function executeNative(command,args,{allowElevation=true}={}) {
  try { return execFileSync(command,args,{stdio:'inherit'}); }
  catch(failure) {
    if(allowElevation && process.platform!=='win32' && process.getuid()!==0) return execFileSync('sudo',[command,...args],{stdio:'inherit'});
    throw failure;
  }
}
function workerCommand(pid) {
  if(!Number.isInteger(pid)||pid<2||pid===process.pid)throw new Error('Invalid worker PID.');
  try {
    if(process.platform==='linux')return fs.readFileSync('/proc/'+pid+'/cmdline','utf8').replaceAll('\0',' ');
    if(process.platform==='darwin')return execFileSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8'});
    if(process.platform==='win32')return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '(Get-CimInstance Win32_Process -Filter "ProcessId = '+pid+'").CommandLine'],{encoding:'utf8',windowsHide:true});
  } catch(failure) {if(failure.code==='ENOENT'||failure.status===1)return '';throw failure;}
  return '';
}
async function stopWorker(root) {
  const owner=path.join(root,'data/server.lock/owner.json');
  if(!fs.existsSync(owner))return;
  const pid=JSON.parse(fs.readFileSync(owner)).pid;
  const command=workerCommand(pid).replaceAll('\\','/');
  if(!command)return;
  if(!command.includes('/server/server.cjs'))throw new Error('The recorded PID belongs to another program. It was not stopped or deleted.');
  process.kill(pid,'SIGTERM');
  for(let i=0;i<50;i++) {
    try{process.kill(pid,0)}catch(failure){if(failure.code==='ESRCH')return;throw failure;}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('The worker did not stop. Program and data removal were not performed.');
}
async function stopClient(root) {
  const file = path.join(root, 'processes/client.json'); if (!fs.existsSync(file)) return;
  const {pid} = JSON.parse(fs.readFileSync(file)); const command = workerCommand(pid).replaceAll('\\', '/');
  if (!command) return;
  if (!command.includes('/client/client.cjs')) throw new Error('The recorded client PID belongs to another program. Nothing was stopped.');
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 50; i++) { try { process.kill(pid, 0); } catch (failure) { if (failure.code === 'ESRCH') return; throw failure; } await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('The client component did not stop.');
}
async function uninstall(options = {}) {
  const todo=plan(options);
  for(const item of todo.registration) {
    if(item.kind==='launchd') {
      const loaded=require('node:child_process').spawnSync('/bin/launchctl',['print',item.domain+'/'+item.label],{stdio:'ignore'}).status===0;
      if(loaded)executeNative('/bin/launchctl',['bootout',item.domain+'/'+item.label]);
      if(item.domain==='system')executeNative('/bin/rm',[item.file]);else fs.unlinkSync(item.file);
    } else if(item.kind==='systemd') {
      executeNative('/usr/bin/systemctl',['disable','--now',item.label]);
      executeNative('/bin/rm',[item.file]); executeNative('/usr/bin/systemctl',['daemon-reload']);
    } else if(item.kind==='task') {
      const script=path.join(__dirname,'windows-service.ps1');
      executeNative('powershell.exe',['-NoProfile','-File',script,'-Action','uninstall','-Component','server']);
    }
  }
  await stopWorker(todo.root);
  if(todo.program){
    if(path.basename(todo.program)!=='server'||fs.lstatSync(todo.program).isSymbolicLink())throw new Error('Unsafe program removal path. Nothing was deleted.');
    fs.rmSync(todo.program,{recursive:true,force:false});
  }
  if(todo.removeData) {
    const data=path.join(safeRuntime(todo.root),'data');
    if(fs.existsSync(data))fs.rmSync(data,{recursive:true,force:false});
  }
  return todo;
}
async function main() {
  if(process.argv.includes('--plan')){console.log(JSON.stringify(plan(),null,2));return;}
  const rl=readline.createInterface({input:process.stdin,output:process.stdout});
  try {
    const selected=(await rl.question('Runtime directory (Enter for '+rootDefault()+'): ')).trim()||rootDefault();
    const todo=plan({root:selected});console.log(todo.steps.join('\n'));
    if((await rl.question('Stop and uninstall the server program? Type UNINSTALL: '))!=='UNINSTALL'){console.log('Cancelled. Nothing was removed.');return;}
    const removeData=(await rl.question('Keep private data and activation? Enter YES to keep them, or DELETE ALL TD DATA to erase them: '))==='DELETE ALL TD DATA';
    await uninstall({root:selected,removeData});
    console.log(removeData?'Server uninstalled; server data and activation removed. Shared client files retained. A new server installation needs a new key.':'Server uninstalled. Private data and activation retained.');
  } finally{rl.close();}
}
module.exports={plan,safeRuntime,stopWorker,stopClient,uninstall};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
