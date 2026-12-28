'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const component=fs.readFileSync(path.join(__dirname,'COMPONENT'),'utf8').trim();
/** Open a fixed address, or show a file in Finder / File Explorer / the file manager. Resolves false when that is not possible. */
function openOnDesktop(target,reveal=false){
 const [command,args]=process.platform==='darwin'?['/usr/bin/open',reveal?['-R',target]:[target]]
  :process.platform==='win32'?['explorer.exe',[reveal?'/select,'+target:target]]
  :['xdg-open',[reveal?path.dirname(target):target]];
 return new Promise(resolve=>{const child=spawn(command,args,{detached:true,stdio:'ignore',windowsHide:true});child.once('error',()=>resolve(false));child.once('spawn',()=>{child.unref();resolve(true)})});
}
async function main(){
 const action=process.argv[2],body=JSON.parse(fs.readFileSync(0,'utf8')||'{}');
 if(action==='inspect')return {component,home:os.homedir(),version:'0.5.7.8'};
 if(component==='simulator'){
   const sim=require('./simulator.cjs');
   if (['sso-status','sso-setup','sso-switch','sso-secret','sso-rotate','sso-end-sessions','sso-user'].includes(action)) {
     const root = path.join(os.homedir(), '.td-rfc-lab', 'sso');
     return require('./application/sso/setup.cjs').action(root, action, body);
   }
   if (['tickets-status','tickets-switch'].includes(action)) {   // 0.5.7: lab ticket simulator (Jira 8791, ServiceNow 8792)
     return require('./application/tickets/setup.cjs').action(path.join(os.homedir(), '.td-rfc-lab', 'tickets'), action, body);
   }
   if (['ctms-status','ctms-switch','ctms-upload'].includes(action)) {   // 0.5.7: lab SAP Cloud Transport Management (port 8793)
     return require('./application/ctms/setup.cjs').action(path.join(os.homedir(), '.td-rfc-lab', 'ctms'), action, body);
   }
   if(action==='sim-status')return sim.status();
   if(action==='sim-start')return sim.start();
   if(action==='sim-reset-password')return sim.resetPassword();
   if(action==='sim-bw')return sim.setBw(body.enabled);
   if(action==='sim-open-organizer'||action==='sim-open-certificates'){const url='http://127.0.0.1:8780'+(action==='sim-open-certificates'?'/certificates':'');return {url,opened:await openOnDesktop(url)}}
   // 0.5.7.3: the lab ticket lists (pretend Jira and ServiceNow) and the lab BTP node queues, fixed addresses only.
   if(action==='sim-open-lab'){const url={jira:'https://127.0.0.1:8791/',servicenow:'https://127.0.0.1:8792/',ctms:'https://127.0.0.1:8793/'}[body.page];if(!url)throw Error('Unknown lab page.');return {url,opened:await openOnDesktop(url)}}
   if(action==='sim-stop')return sim.stop();
   if(action==='sim-generate')return sim.generate(Number(body.count));
 }
 if(['server','client'].includes(component)){
   const service=require('./service.cjs');
   if(['install-new','install-validate','install-restore'].includes(action)&&component==='server')return service.firstInstall(body,action.slice(8));
   if(action==='service-defaults')return service.defaults();
   if(action==='service-status')return service.status();
   if(action==='operations-address')return service.operationsAddress();
   if(action==='service-configure')return service.configure(body);
   if(action==='service-start')return service.start();
   if(action==='service-stop')return service.stop();
   if(action==='service-show-certificate'){
     const file=service.defaults().rootCertificate;
     if(!fs.existsSync(file))throw Error('The certificate is created when the settings are saved. Press Start first.');
     return {path:file,shown:await openOnDesktop(file,true)};
   }
   if(action==='recover-administrator' && component==='server')return service.recoverAdministrator(body);
   if(['full-restore-validate','full-restore-apply','full-restore-undo','full-restore-list'].includes(action)&&component==='server')return service.fullRestore(body,action.slice(13));
 }
 if(component!=='owner')throw Error('Native service control is not yet implemented for this component.');
 const owner=require('./application/issuer.cjs'),store=path.join(os.homedir(),'.transportdesk-owner');
 const ownerBackups=dir=>path.join(dir,'backups');
 if(action==='owner-status')return owner.authorityStatus(store);
 if(action==='owner-create'){
   // 0.5.7.6: a new authority is not accepted by current TD Server builds; only after a clear confirmation.
   if(body.understood!=='yes')throw Error('Tick the box to confirm that licences from a new authority are refused by current TD Server builds. To move an existing authority, use Restore Owner authority.');
   if(body.passphrase!==body.confirm)throw Error('Passphrases do not match.');
   return {keyId:owner.createAuthority(store,null,body.passphrase)};
 }
 if(action==='owner-backup'){
   if(body.password!==body.confirm)throw Error('Enter the same Owner backup password twice.');
   const r=owner.backupAuthority(store,body.password);
   // 0.5.7.8: kept in TD Owner's own folder, never inside an Owner backup (only the authority's records are backed up).
   const folder=ownerBackups(store);fs.mkdirSync(folder,{recursive:true,mode:0o700});try{fs.chmodSync(folder,0o700)}catch{}
   const file=path.join(folder,'TD-Owner-authority-'+r.keyId+'-'+new Date().toISOString().slice(0,10)+'-'+Date.now().toString(36)+'.tdowner');
   fs.writeFileSync(file,r.archive,{flag:'wx',mode:0o600});
   return {path:file,keyId:r.keyId,issued:r.issued,shown:body.reveal===false?false:await openOnDesktop(file,true)};
 }
 if(action==='owner-backups'){
   const folder=ownerBackups(store);let names=[];try{names=fs.readdirSync(folder)}catch{}
   const backups=names.filter(n=>n.endsWith('.tdowner')).map(n=>{const f=path.join(folder,n);try{const st=fs.lstatSync(f);return st.isFile()?{name:n,path:f,size:st.size,modified:st.mtime.toISOString()}:null}catch{return null}}).filter(Boolean).sort((a,b)=>b.modified.localeCompare(a.modified));
   return {folder,backups};
 }
 if(action==='owner-restore'){
   let archive=body.archive;
   if(!archive&&typeof body.file==='string'&&body.file.endsWith('.tdowner')){
     let st;try{st=fs.statSync(body.file)}catch{throw Error('The Owner backup file '+body.file+' was not found.')}
     if(!st.isFile()||st.size>50*1024*1024)throw Error('Choose a TD Owner backup file (.tdowner).');
     archive=fs.readFileSync(body.file,'utf8');
   }
   return owner.restoreAuthority(store,archive,body.password);
 }
 if(action==='owner-export')return {authority:fs.readFileSync(path.join(store,'owner-public.json'),'utf8')};
 if(action==='owner-issue'){
   return owner.issue(store,body.passphrase,body.organization,Number(body.days||0));
 }
 throw Error('Unsupported control action.');
}
main().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1});
