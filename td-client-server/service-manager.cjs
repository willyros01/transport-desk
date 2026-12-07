'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const escapeXml=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const quoteUnit=value=>'"'+value.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%')+'"';
function buildPlan({platform=process.platform,root,component='server',node=process.execPath,user=os.userInfo().username}={}) {
 if(!['server','client'].includes(component))throw new Error('Choose server or client.');
 root=path.resolve(root);
 if(/[\r\n\x00]/.test(root+node)||!user||/[\r\n\x00]/.test(user)||user==='root')throw new Error('Use a named, non-root worker account and valid absolute paths.');
 const application=path.join(root,'application'),runner=path.join(application,'run.cjs');
 if(platform==='linux') {
  const label='cuberoot-td-'+component+'.service',file='/etc/systemd/system/'+label;
  const unit='[Unit]\nDescription=Transport Desk '+component+'\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nUser='+user+'\nWorkingDirectory='+quoteUnit(application)+'\nExecStart='+quoteUnit(node)+' '+quoteUnit(runner)+' --component '+component+' --runtime '+quoteUnit(root)+'\nRestart=on-failure\nRestartSec=5\nUMask=0077\nNoNewPrivileges=true\nPrivateTmp=true\n\n[Install]\nWantedBy=multi-user.target\n';
  return {platform,component,root,application,runner,label,file,contents:unit};
 }
 if(platform==='darwin') {
  const label='com.cuberoot.td.'+component,file='/Library/LaunchDaemons/'+label+'.plist';
  const args=[node,runner,'--component',component,'--runtime',root];
  const xml='<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>'+ 
   '<key>Label</key><string>'+label+'</string><key>UserName</key><string>'+escapeXml(user)+'</string>'+ 
   '<key>ProgramArguments</key><array>'+args.map(a=>'<string>'+escapeXml(a)+'</string>').join('')+'</array>'+ 
   '<key>WorkingDirectory</key><string>'+escapeXml(application)+'</string>'+ 
   '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer><key>Umask</key><integer>63</integer>'+ 
   '<key>StandardOutPath</key><string>'+escapeXml(path.join(root,component+'-launchd.log'))+'</string>'+ 
   '<key>StandardErrorPath</key><string>'+escapeXml(path.join(root,component+'-launchd.log'))+'</string></dict></plist>';
  return {platform,component,root,application,runner,label,file,contents:xml};
 }
 if(platform==='win32')return {platform,component,root,application,runner,node,label:'Cuberoot-TD-'+component[0].toUpperCase()+component.slice(1)};
 throw new Error('Native background service installation is implemented for macOS, Windows and systemd-based Linux. Other Unix hosts can run the foreground command under their approved service manager.');
}
function native(command,args,privileged=false) {
 return execFileSync(privileged&&process.getuid?.()!==0?'sudo':command,privileged&&process.getuid?.()!==0?[command,...args]:args,{stdio:'inherit'});
}
function copyApplication(plan) {
 fs.mkdirSync(plan.application,{recursive:true,mode:0o700});
 for(const name of ['server','client','simulator','shared','sap','docs','README.txt','run.cjs','setup.cjs','bootstrap-node.sh','bootstrap-node.ps1','windows-service.ps1','uninstall-server.cjs','service-manager.cjs','install-service.cjs','Start-Desk.txt','Start-Desk.ps1','Start-Server.txt','Start-Server.ps1','Start-Client.txt','Start-Client.ps1','Install-Service.txt','Install-Service.ps1','Uninstall-Server.txt','Uninstall-Server.ps1']) {
  const from=path.join(__dirname,name),to=path.join(plan.application,name);
  if(path.resolve(from)===path.resolve(to))continue;
  fs.cpSync(from,to,{recursive:true,filter:src=>!src.startsWith(path.join(__dirname,'server/data'))});
 }
}
function registrationMatches(plan, contents) {
 if(plan.platform==='darwin')return contents.includes('<string>'+escapeXml(plan.root)+'</string>')&&contents.includes('<key>UserName</key><string>'+escapeXml(os.userInfo().username)+'</string>');
 if(plan.platform==='linux')return contents.includes('--runtime '+quoteUnit(plan.root)+'\n')&&contents.includes('User='+os.userInfo().username+'\n');
 return false;
}
function stopRegistered(plan) {
 if(plan.platform==='win32') {
  native('powershell.exe',['-NoProfile','-File',path.join(__dirname,'windows-service.ps1'),'-Action','prepare-upgrade','-Component',plan.component,'-RuntimeRoot',plan.root]);return;
 }
 if(!fs.existsSync(plan.file))return;
 if(!registrationMatches(plan,fs.readFileSync(plan.file,'utf8')))throw new Error('A background registration with this name belongs to another runtime or account. It was not replaced.');
 if(plan.platform==='linux')native('/usr/bin/systemctl',['stop',plan.label],true);
 else {
  const loaded=require('node:child_process').spawnSync('/bin/launchctl',['print','system/'+plan.label],{stdio:'ignore'}).status===0;
  if(loaded)native('/bin/launchctl',['bootout','system/'+plan.label],true);
 }
}
async function manage(action,options={}) {
 const root=options.root||path.resolve(process.env.TD_RUNTIME_DIR||path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs'));
 const cfg=path.join(root,'runtime.json');
 if(!fs.existsSync(cfg))throw new Error('Run the initial HTTPS setup first.');
 const plan=buildPlan({...options,root});
 if(options.plan)return plan;
 if(action==='install') {
  if(process.getuid?.()===0)throw new Error('Run the installer as the intended worker user. It will request sudo only for the native service registration.');
  stopRegistered(plan);
  const stop = require('./uninstall-server.cjs');
  if(plan.component==='server')await stop.stopWorker(root);else await stop.stopClient(root);
  if(plan.component==='server'&&process.platform==='darwin') {
   const env={...process.env,TRANSPORT_DESK_REQUEST_DIR:path.join(root,'data')};
   fs.mkdirSync(env.TRANSPORT_DESK_REQUEST_DIR,{recursive:true,mode:0o700});
   execFileSync(process.execPath,['-e',"require('./server/vault.cjs').prepareServiceKey()"],{cwd:__dirname,env,stdio:'inherit'});
   const config=JSON.parse(fs.readFileSync(cfg));config.vaultBackend='file';fs.writeFileSync(cfg,JSON.stringify(config,null,2),{mode:0o600});
  }
  if(plan.component==='server') {
   const env={...process.env,TRANSPORT_DESK_REQUEST_DIR:path.join(root,'data')};
   const config=JSON.parse(fs.readFileSync(cfg));if(config.vaultBackend)env.TD_VAULT_BACKEND=config.vaultBackend;
   fs.mkdirSync(env.TRANSPORT_DESK_REQUEST_DIR,{recursive:true,mode:0o700});
   execFileSync(process.execPath,['-e',"require('./server/vault.cjs').saveServiceEnvironment()"],{cwd:__dirname,env,stdio:'inherit'});
  }
  copyApplication(plan);
 }
 if(plan.platform==='linux') {
  if(action==='install') {
   const stage=path.join(root,plan.label);fs.writeFileSync(stage,plan.contents,{mode:0o600});
   native('/usr/bin/install',['-m','644',stage,plan.file],true);native('/usr/bin/systemctl',['daemon-reload'],true);
   native('/usr/bin/systemctl',['enable','--now',plan.label],true);
  } else native('/usr/bin/systemctl',[action,plan.label],action!=='status');
 } else if(plan.platform==='darwin') {
  if(action==='install') {
   const stage=path.join(root,plan.label+'.plist');fs.writeFileSync(stage,plan.contents,{mode:0o600});
   native('/usr/bin/install',['-m','644',stage,plan.file],true);native('/bin/launchctl',['bootstrap','system',plan.file],true);
  } else if(action==='start') {
   const loaded=require('node:child_process').spawnSync('/bin/launchctl',['print','system/'+plan.label],{stdio:'ignore'}).status===0;
   native('/bin/launchctl',loaded?['kickstart','system/'+plan.label]:['bootstrap','system',plan.file],true);
  }
  else if(action==='stop')native('/bin/launchctl',['bootout','system/'+plan.label],true);
  else if(action==='status')native('/bin/launchctl',['print','system/'+plan.label]);
  else throw new Error('Use Uninstall-Server to remove a server registration and program.');
 } else {
  const file=path.join(root,'windows-service-'+plan.component+'.json');
  if(action==='install')fs.writeFileSync(file,JSON.stringify(plan),{mode:0o600});
  native('powershell.exe',['-NoProfile','-File',path.join(__dirname,'windows-service.ps1'),'-Action',action,'-Component',plan.component,'-ConfigFile',file]);
 }
 return plan;
}
module.exports={buildPlan,manage,registrationMatches};
if(require.main===module) {
 (async()=>{
  const action=process.argv[2]||'status',component=process.argv[3]||'server';
  if(!['install','start','stop','status'].includes(action))throw new Error('Use install, start, stop or status, followed by server or client.');
  const result=await manage(action,{component,plan:process.argv.includes('--plan')});
  if(process.argv.includes('--plan'))console.log(JSON.stringify(result,null,2));
 })().catch(error=>{console.error(error.message);process.exitCode=1;});
}
