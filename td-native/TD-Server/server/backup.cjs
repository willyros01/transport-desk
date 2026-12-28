'use strict';
// Portable, password-encrypted TD archive. Only explicitly recognized application records are accepted.
// No runtime executables, OS vault keys, server TLS private keys, live sessions or arbitrary paths.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {writeAtomic,writeJSON}=require('../shared/files.cjs');
const LIMIT=64*1024*1024, RAW_LIMIT=128*1024*1024, FORMAT='TD-backup-2', LEGACY_FORMAT='TD-backup-1', version='0.5.7.8';
const zlib=require('node:zlib');
// 0.5.7.6 reads backups made by 0.5.7.5 (same record format) so an upgrade or a migration keeps the current data.
const SUPPORTED=new Set(['0.5.7.5','0.5.7.6','0.5.7.7','0.5.7.8']);
const fail=(status,message)=>Object.assign(Error(message),{status});
const root=()=>path.resolve(process.env.TRANSPORT_DESK_REQUEST_DIR||path.join(__dirname,'data'));
const lab=()=>path.join(os.homedir(),'.td-rfc-lab');
const pending=()=>path.join(path.dirname(root()),'td-restore.pending');
const configNames=new Set(['activation.json','access.json','local-identities.json','commissioning.json','landscapes.json','mail-settings.json','override-token.json','release-settings.json','tickets.json','transport-ownership-exceptions.json','dummy-tms.json']);
const extraNames=new Set(['releases.json','queue-changes.json','ticket-health.json','ticket-events.json','ticket-notes.json','lock-alerts.json','password-links.json','password-link.key']);
function allowed(name,mode){
 if(!validPath(name))return false;
 if(configNames.has(name)||/^schedule(?:-[a-z0-9-]+)?\.json$/.test(name)||/^trust\/[a-z0-9-]+\.pem$/.test(name))return true;
 if(name==='approval-mail/admin-alerts/preferences.json')return true;
 return mode==='complete'&&(extraNames.has(name)||/^requests\/[a-f0-9-]{36}\.json$/.test(name)||/^approval-mail\/(?:[a-z0-9-]+\.json|approval-link\.key|(?:notifications|admin-alerts|batches)\/[a-z0-9-]+\.json)$/.test(name));
}
function validPath(name){return typeof name==='string'&&name.length<300&&name.split('/').every(p=>/^[a-zA-Z0-9_.-]+$/.test(p)&&p!=='.'&&p!=='..'&&!/[. ]$/.test(p)&&!/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(p));}
function labAllowed(name){return validPath(name)&&(/^(?:state(?:-bw)?|tdlab-password|bw-landscape)\.json$/.test(name)||/^(?:sso|tickets|ctms)\/(?:config|data|service-key-import|service-key-export-only)\.json$/.test(name)||/^(?:sso|tickets|ctms)\/tls\/(?:root|server)\.(?:crt|key)$/.test(name)||/^trans\/(?:domain-BW\/)?(?:\.td-simulator|(?:actlog|bin|buffer|cofiles|data|log|olddata|sapnames)\/[a-zA-Z0-9_.-]+)$/.test(name));}
function key(password,salt){if(typeof password!=='string'||password.length<12||password.length>256)throw fail(400,'Use a backup password of 12–256 characters.');return crypto.scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
function encode(payload,password){
 const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(password,salt),iv);cipher.setAAD(Buffer.from(FORMAT));
 const plain=Buffer.from(JSON.stringify(payload));if(plain.length>RAW_LIMIT)throw fail(413,'Uncompressed backup exceeds 128 MB. Nothing was changed.');
 const compressed=zlib.gzipSync(plain);if(compressed.length>LIMIT)throw fail(413,'Compressed backup exceeds 64 MB. Nothing was changed.');
 const ciphertext=Buffer.concat([cipher.update(compressed),cipher.final()]);
 return JSON.stringify({format:FORMAT,salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:ciphertext.toString('base64')});
}
function decode(archive,password){
 if(typeof archive!=='string'||Buffer.byteLength(archive)>Math.ceil(LIMIT*4/3)+1024)throw fail(400,'Choose a valid TD backup file (maximum 86 MB).');
 try{const a=JSON.parse(archive);if(![FORMAT,LEGACY_FORMAT].includes(a.format))throw Error();const salt=Buffer.from(a.salt,'base64'),iv=Buffer.from(a.iv,'base64'),tag=Buffer.from(a.tag,'base64');if(salt.length!==16||iv.length!==12||tag.length!==16)throw Error();
 const c=crypto.createDecipheriv('aes-256-gcm',key(password,salt),iv);c.setAAD(Buffer.from(a.format));c.setAuthTag(tag);const decrypted=Buffer.concat([c.update(Buffer.from(a.data,'base64')),c.final()]);return validate(JSON.parse(a.format===FORMAT?zlib.gunzipSync(decrypted,{maxOutputLength:RAW_LIMIT}):decrypted));}
 catch(e){if(e.status)throw e;throw fail(400,'Backup password is incorrect, or the backup is damaged or unsupported.');}
}
function bytes(value){if(typeof value!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw fail(400,'Invalid backup record.');return Buffer.from(value,'base64');}
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function parseFile(files,name){try{return JSON.parse(bytes(files[name]));}catch{throw fail(400,'Invalid or missing '+name+' in backup.');}}
function validate(p){
 if(!object(p)||!SUPPORTED.has(p.version)||!['configuration','complete'].includes(p.mode)||!object(p.files)||!object(p.vault)||!Number.isFinite(Date.parse(p.createdAt)))throw fail(400,'Unsupported backup version or structure.');
 if(p.vault.serviceEnvironment!==undefined&&(!object(p.vault.serviceEnvironment)||Object.entries(p.vault.serviceEnvironment).some(([k,v])=>!/^TD_(?:SIM_|OIDC_|DIRECTORY_|RFC_|JCO_|SMTP_|IMAP_|ICLOUD_|GRAPH_|WORKSPACE_|MAIL_GATEWAY|JAVA$)/.test(k)||typeof v!=='string')))throw fail(400,'Invalid managed service settings in backup.');
 const names=Object.keys(p.files);if(names.length>120000)throw fail(400,'Too many backup records.');
 const seen=new Set();for(const name of names){if(!allowed(name,p.mode)||seen.has(name.toLowerCase()))throw fail(400,'Unexpected backup record.');seen.add(name.toLowerCase());if(name.endsWith('.json'))parseFile(p.files,name);else bytes(p.files[name]);}
 const activation=parseFile(p.files,'activation.json'),license=require('./licensing.cjs').verifyKey(activation.signedKey);
 if(activation.licenseId!==license.licenseId)throw fail(400,'Invalid backup license.');
 const access=parseFile(p.files,'access.json'),identities=parseFile(p.files,'local-identities.json');
 if(access.schema!==2||!Array.isArray(access.users)||!object(identities.users)||!access.users.some(u=>u.enabled&&u.admin&&u.authType==='local'&&identities.users[u.id]?.hash))throw fail(400,'Backup must include an enabled local administrator.');
 const state=parseFile(p.files,'dummy-tms.json');if(!Array.isArray(state.attempts)||!Array.isArray(state.operations)||!object(state.queues)||!Array.isArray(state.catalog))throw fail(400,'Invalid transport state.');
 if(p.simulator!==null){if(p.mode!=='complete'||!object(p.simulator)||!object(p.simulator.files))throw fail(400,'Invalid simulator backup.');
 const seen=new Set();for(const [name,value] of Object.entries(p.simulator.files)){if(!labAllowed(name)||seen.has(name.toLowerCase()))throw fail(400,'Unexpected simulator record.');seen.add(name.toLowerCase());if(name.endsWith('.json'))JSON.parse(bytes(value));else bytes(value);}
 if(!p.simulator.files['state.json']||!p.simulator.files['trans/.td-simulator']||!simulatorMark(p.simulator.files['trans/.td-simulator']))throw fail(400,'Invalid simulator state.');}
 return p;
}
// The simulator's folder mark. Python on Windows writes it with a Windows line ending; both forms are the same mark.
const MARK='TD simulator only\n';
function simulatorMark(value){return bytes(value).toString().replace(/\r\n/g,'\n')===MARK;}
// 0.5.7.7: backups are kept in TD Server's own folder, next to its data and never inside a backup:
// Mac ~/Library/Application Support/TransportDesk-CS/backups, Windows and Linux ~/.transportdesk-cs/backups.
const backupsDir=()=>path.join(path.dirname(root()),'backups');
function save(archive,mode){
 const dir=backupsDir();fs.mkdirSync(dir,{recursive:true,mode:0o700});try{fs.chmodSync(dir,0o700)}catch{}
 const stamp=new Date().toISOString().slice(0,16).replace('T','-').replace(':','');
 for(let i=0;;i++){
  const file=path.join(dir,'TD-'+(mode==='complete'?'complete':'configuration')+'-'+stamp+(i?'-'+i:'')+'.tdbak');
  try{fs.writeFileSync(file,archive,{flag:'wx',mode:0o600});return file}catch(e){if(e.code!=='EEXIST'||i>50)throw e}
 }
}
function listBackups(dir=backupsDir()){
 let names=[];try{names=fs.readdirSync(dir)}catch{return []}
 return names.filter(n=>n.endsWith('.tdbak')).map(n=>{const f=path.join(dir,n);try{const st=fs.lstatSync(f);return st.isFile()?{name:n,path:f,size:st.size,modified:st.mtime.toISOString()}:null}catch{return null}})
  .filter(Boolean).sort((a,b)=>b.modified.localeCompare(a.modified));
}
function capture(dir,permit){
 const output={};let total=0;
 function walk(current,prefix=''){if(!fs.existsSync(current))return;for(const entry of fs.readdirSync(current,{withFileTypes:true})){
 const name=prefix+entry.name,file=path.join(current,entry.name);
 if(entry.isSymbolicLink())continue;
 if(entry.isDirectory()){if(!prefix&&['requests','approval-mail','trust'].includes(entry.name)||prefix==='approval-mail/'&&['notifications','admin-alerts','batches'].includes(entry.name))walk(file,name+'/');}
 else if(entry.isFile()&&permit(name)){const data=fs.readFileSync(file);total+=data.length;if(total>RAW_LIMIT*3/4)throw fail(413,'Backup exceeds the supported uncompressed size.');output[name]=data.toString('base64');}
 }}
 walk(dir);return output;
}
function put(files,name,value){files[name]=Buffer.from(JSON.stringify(value)).toString('base64');}
async function simulatorRunning(){
 let token;try{token=fs.readFileSync(path.join(lab(),'desktop-control-token'),'utf8').trim();}catch{return false;}
 try{const r=await fetch('http://127.0.0.1:8781/status',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(1500)});return r.ok&&(await r.json()).running===true;}catch{return false;}
}
async function simulatorSnapshot(){
 let token;try{token=fs.readFileSync(path.join(lab(),'desktop-control-token'),'utf8').trim();}catch{return null;}
 let status;try{status=await fetch('http://127.0.0.1:8781/status',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(1500)});}catch{return null;}
 if(!status.ok||!(await status.json()).running)return null;
 const response=await fetch('http://127.0.0.1:8781/backup',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw fail(409,'The running simulator could not be backed up. Upgrade TD Simulator and try again.');
 const result=await response.json();return result;
}
async function create(mode,password,assertIdle=()=>{}){
 if(!['configuration','complete'].includes(mode))throw fail(400,'Choose a backup type.');
 const simulator=mode==='complete'?await simulatorSnapshot():null;assertIdle();
 const files=capture(root(),n=>allowed(n,mode)),vault=require('./vault.cjs').open();
 if(mode==='configuration'){const s=parseFile(files,'dummy-tms.json');put(files,'dummy-tms.json',{...s,queues:{},catalog:[],operations:[],attempts:[],systemStatus:{}});}
 // Environment-based external credentials must be configured on the destination independently of OS file locations.
 const p={version,mode,createdAt:new Date().toISOString(),files,vault,simulator};validate(p);return {archive:encode(p,password),simulator:!!simulator};
}
function summary(p){const a=parseFile(p.files,'activation.json'),l=require('./licensing.cjs').verifyKey(a.signedKey);return {createdAt:p.createdAt,version:p.version,mode:p.mode,organization:l.issuedTo,licenseId:l.licenseId,simulator:!!p.simulator,records:Object.keys(p.files).length};}
// 0.5.7.6: what the backup holds, shown before anything is replaced.
function details(p){
 const s=summary(p),access=parseFile(p.files,'access.json'),names=Object.keys(p.files);
 let landscapes=0;try{landscapes=parseFile(p.files,'landscapes.json').landscapes.length}catch{landscapes=p.files['landscapes.json']?0:1}
 const users=access.users.filter(u=>u.enabled!==false);
 return {...s,users:users.length,administrators:users.filter(u=>u.admin).length,landscapes,requests:names.filter(n=>n.startsWith('requests/')).length,
  approvalRecords:names.filter(n=>n.startsWith('approval-mail/')).length,simulatorFiles:p.simulator?Object.keys(p.simulator.files).length:0};
}
/** What is installed now (read only; damaged or missing records are reported, never repaired here). */
function current(){
 const l=require('./licensing.cjs'),s=l.status(),out={activated:s.activated,organization:s.license?.issuedTo||null,licenseId:s.license?.licenseId||null,users:0,administrators:0,requests:0,empty:true};
 try{out.empty=!fs.readdirSync(root()).some(n=>!['vault-key','server.lock'].includes(n)&&!n.endsWith('.log'))}catch{}
 try{const a=JSON.parse(fs.readFileSync(path.join(root(),'access.json')));const u=a.users.filter(x=>x.enabled!==false);out.users=u.length;out.administrators=u.filter(x=>x.admin).length}catch{out.accessDamaged=fs.existsSync(path.join(root(),'access.json'))}
 try{out.requests=fs.readdirSync(path.join(root(),'requests')).filter(n=>n.endsWith('.json')).length}catch{}
 return out;
}
/**
 * fresh+setupKey: first installation from TD Client era (kept for compatibility).
 * local: 0.5.7.6 Full Restore from the TD Server desktop window. Authorized by the operating-system account that owns
 * the TD data (only it can run the desktop control program on these files) plus the backup password (already used to
 * decrypt). The backup's licence must be signed by the built-in TD Owner authority (checked in validate). No
 * administrator, setup key or new activation is needed, whatever the current licence state.
 * Otherwise (TD Client admin restore): the same activated licence only.
 */
function authorize(p,{fresh=false,setupKey,local=false}={}){
 const l=require('./licensing.cjs'),source=summary(p),now=l.status();
 if(local){const d=details(p),c=current();return {...d,current:c,licenseChanges:!!c.licenseId&&c.licenseId!==d.licenseId};}
 if(fresh){if(now.activated)throw fail(409,'Use Backup & Restore in TD Client for an activated installation.');const a=l.verifyPair(parseFile(p.files,'activation.json').signedKey,setupKey);if(a.licenseId!==source.licenseId)throw fail(403,'Administrator key does not match backup license.');}
 else if(!now.activated||now.license.licenseId!==source.licenseId)throw fail(403,'Backup belongs to a different or inactive license.');
 return source;
}
function stage(p,options){
 const info=authorize(p,options);
 if(fs.existsSync(pending())){if(options?.fresh){const prior=require('./vault.cjs').unseal(JSON.parse(fs.readFileSync(pending())),'TransportDesk pending restore v1');if(JSON.stringify(prior)===JSON.stringify(p))return info;}throw fail(409,'A restore is already waiting for restart.');}
 // The portable secrets are re-encrypted with the destination vault key. The pending transaction contains no plaintext secrets.
 fs.mkdirSync(root(),{recursive:true,mode:0o700});
 writeJSON(pending(),require('./vault.cjs').seal(p,'TransportDesk pending restore v1'));
 return info;
}
function isPending(){return fs.existsSync(pending());}
function liveLock(){try{const pid=JSON.parse(fs.readFileSync(path.join(root(),'server.lock','owner.json'))).pid;try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}catch{return fs.existsSync(path.join(root(),'server.lock'));}}
async function assertLabStopped(){
 for(const port of [8781,8780,3300,3301,3302,3303,3304,3305,8791,8792,8793]){
 const open=await new Promise(resolve=>{const s=require('node:net').connect(port,'127.0.0.1');s.setTimeout(300);s.once('connect',()=>{s.destroy();resolve(true);});s.once('error',()=>resolve(false));s.once('timeout',()=>{s.destroy();resolve(true);});});if(open)throw fail(409,'Stop TD Simulator before applying this backup.');}
}
function writeTree(dir,files){for(const [name,value] of Object.entries(files)){const file=path.join(dir,...name.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});writeAtomic(file,bytes(value));}}
const journalFile=()=>path.join(path.dirname(root()),'td-restore.journal');
const checkpointFile=()=>path.join(path.dirname(root()),'td-restore.checkpoint.json');
function recover(){
 const journal=journalFile();
 if(!fs.existsSync(journal))return;
 const j=JSON.parse(fs.readFileSync(journal));if(j.root!==root()||j.lab!==lab())throw Error('Restore journal belongs to another environment.');
 // A committed transaction is retained as rollback; otherwise restore the previous directories.
 if(!j.committed){for(const [dest,old,staged] of j.moves.slice().reverse()){if(fs.existsSync(old)){fs.rmSync(dest,{recursive:true,force:true});fs.renameSync(old,dest);}else if(!fs.existsSync(staged))fs.rmSync(dest,{recursive:true,force:true});fs.rmSync(staged,{recursive:true,force:true});}}
 else{fs.rmSync(pending(),{force:true});finishCommitted(j);}
 fs.rmSync(journal,{force:true});
}
/** After a committed restore: the replaced data becomes the one recovery checkpoint ("Undo last restore"); an undo discards what it replaced. */
function finishCommitted(j){
 const previous=readCheckpoint();
 if(j.undo){for(const [,old] of j.moves)fs.rmSync(old,{recursive:true,force:true});fs.rmSync(checkpointFile(),{force:true});return;}
 // Only one restore cycle is kept: the checkpoint of an earlier restore is removed once a newer one exists.
 const next={at:j.at||new Date().toISOString(),source:j.source||null,root:root(),lab:lab(),moves:j.moves.map(([dest,old])=>[dest,old,fs.existsSync(old)])};
 writeJSON(checkpointFile(),next);
 if(previous)for(const [,old] of previous.moves)if(!next.moves.some(([,o])=>o===old))fs.rmSync(old,{recursive:true,force:true});
}
function readCheckpoint(){try{const c=JSON.parse(fs.readFileSync(checkpointFile()));return c.root===root()&&c.lab===lab()&&Array.isArray(c.moves)?c:null;}catch{return null;}}
function checkpoint(){const c=readCheckpoint();return c?{at:c.at,source:c.source,simulator:c.moves.length>1}:null;}
async function applyPending(){
 if(liveLock())throw fail(409,'Stop TD Server before restoring.');
 recover();if(!isPending())return null;
 const p=validate(require('./vault.cjs').unseal(JSON.parse(fs.readFileSync(pending())),'TransportDesk pending restore v1'));
 return applyPayload(p);
}
/** Local Full Restore (TD Server desktop window): the decrypted backup is applied directly, transactionally. */
async function applyLocal(p,progress=()=>{}){
 if(liveLock())throw fail(409,'Stop TD Server before restoring.');
 recover();
 const result=await applyPayload(p,progress);
 fs.rmSync(pending(),{force:true});   // a restore that was waiting from TD Client is replaced by this one
 return result;
}
async function applyPayload(p,progress=()=>{}){
 if(p.simulator)await assertLabStopped();
 const suffix=crypto.randomUUID(),stageRoot=root()+'.restore-'+suffix,oldRoot=root()+'.rollback-'+suffix;
 const moves=[[root(),oldRoot,stageRoot]];
 const journal=journalFile();
 try{
 progress('Writing the backup records');
 fs.mkdirSync(root(),{recursive:true,mode:0o700});
 fs.mkdirSync(stageRoot,{mode:0o700});writeTree(stageRoot,p.files);
 // Preserve only the destination's machine-bound key (created now on a computer that has none yet); seal the
 // portable secret values with it.
 const sealed=require('./vault.cjs').seal(p.vault);
 if(fs.existsSync(path.join(root(),'vault-key')))fs.copyFileSync(path.join(root(),'vault-key'),path.join(stageRoot,'vault-key'));
 writeJSON(path.join(stageRoot,'secrets.json'),sealed);
 // Disable automatic import on restoration until the administrator verifies the destination.
 for(const name of fs.readdirSync(stageRoot).filter(n=>/^schedule(?:-[a-z0-9-]+)?\.json$/.test(n))){const file=path.join(stageRoot,name),s=JSON.parse(fs.readFileSync(file));writeJSON(file,{...s,enabled:false});}
 if(!fs.existsSync(path.join(stageRoot,'schedule.json')))writeJSON(path.join(stageRoot,'schedule.json'),{enabled:false,mode:'legacy',minutes:15,times:[],days:[0,1,2,3,4,5,6],date:'',revision:0});
 writeJSON(path.join(stageRoot,'restored.json'),{at:new Date().toISOString(),source:p.createdAt,sourceVersion:p.version,mode:p.mode,simulator:!!p.simulator});
 let lab_=null;
 if(p.simulator){progress('Writing the simulator data');const target=lab(),staged=target+'.restore-'+suffix,old=target+'.rollback-'+suffix;fs.mkdirSync(staged,{mode:0o700});moves.push([target,old,staged]);writeTree(staged,p.simulator.files);
 // The mark is always written in its standard form, so a Windows backup works on macOS and Linux and the reverse.
 for(const mark of ['trans/.td-simulator','trans/domain-BW/.td-simulator'])if(p.simulator.files[mark])writeAtomic(path.join(staged,...mark.split('/')),MARK);
 for(const name of ['sso','tickets','ctms']){const file=path.join(staged,name,'config.json');if(fs.existsSync(file)){const c=JSON.parse(fs.readFileSync(file));c.tlsDir=path.join(target,name,'tls');writeJSON(file,c);}}
 // Keep this computer's own simulator control token (the desktop window talks to the simulator with it).
 if(fs.existsSync(path.join(target,'desktop-control-token')))fs.copyFileSync(path.join(target,'desktop-control-token'),path.join(staged,'desktop-control-token'));
 lab_=labCheck(staged,p.files);}
 progress('Replacing the data (the previous data is kept as a checkpoint)');
 const j={root:root(),lab:lab(),moves,committed:false,at:new Date().toISOString(),source:{createdAt:p.createdAt,organization:summary(p).organization,version:p.version}};writeJSON(journal,j);
 for(const [dest,old,staged] of moves){if(fs.existsSync(dest))fs.renameSync(dest,old);
  // Test only: a power cut between the two renames. The next start rolls the half-done restore back (recover()).
  if(process.env.TD_TEST_CRASH_DURING_RESTORE==='1')process.exit(9);
  fs.renameSync(staged,dest);}
 writeJSON(journal,{...j,committed:true});recover();
 return {...summary(p),simulatorCheck:lab_};
 }catch(e){if(fs.existsSync(journal))recover();else for(const [, ,staged] of moves)fs.rmSync(staged,{recursive:true,force:true});throw e;}
}
/** "Undo last restore": put back the data that the last restore replaced (one cycle). */
async function undo(){
 if(liveLock())throw fail(409,'Stop TD Server before undoing the restore.');
 recover();
 const c=readCheckpoint();if(!c)throw fail(404,'There is no earlier restore to undo.');
 if(c.moves.length>1)await assertLabStopped();
 const suffix=crypto.randomUUID(),moves=[];
 for(const [dest,old,existed] of c.moves){
  if(existed&&!fs.existsSync(old))throw fail(409,'The checkpoint of the last restore is incomplete. Nothing was changed.');
  // A destination that did not exist before the restore goes back to not existing: an empty staged folder is moved in and removed.
  const staged=existed?old:dest+'.empty-'+suffix;if(!existed)fs.mkdirSync(staged,{mode:0o700});
  moves.push([dest,dest+'.undone-'+suffix,staged]);
 }
 const j={root:root(),lab:lab(),moves,committed:false,undo:true};writeJSON(journalFile(),j);
 try{for(const [dest,old,staged] of moves){if(fs.existsSync(dest))fs.renameSync(dest,old);fs.renameSync(staged,dest);}
  for(const [dest,,staged] of moves)if(staged.includes('.empty-'))fs.rmSync(dest,{recursive:true,force:true});
  writeJSON(journalFile(),{...j,committed:true});recover();}
 catch(e){if(fs.existsSync(journalFile()))recover();throw e;}
 return {undone:true,at:c.at,source:c.source};
}
/**
 * Simulator consistency after a restore (files at rest, simulator stopped): DEV, QAS and PRD present, the transports
 * waiting in each queue known to the simulator, and their transport-directory files present. Missing files are
 * rebuilt by the simulator at its next start from its state, so they are reported, not fatal.
 */
function labCheck(dir,tdFiles={}){
 const out={ok:true,systems:[],queues:{},queuedTransports:0,missingFiles:0,problems:[]};
 let state;try{state=JSON.parse(fs.readFileSync(path.join(dir,'state.json')));}catch{out.ok=false;out.problems.push('The simulator state could not be read.');return out;}
 out.systems=Array.isArray(state.systems)?state.systems:[];
 for(const sid of ['DEV','QAS','PRD'])if(!out.systems.includes(sid)){out.ok=false;out.problems.push(sid+' is missing from the simulator.');}
 const base=path.join(dir,'trans');
 if(!fs.existsSync(path.join(base,'.td-simulator'))){out.ok=false;out.problems.push('The simulator transport directory is missing.');}
 if(!state.queues||typeof state.queues!=='object'){out.ok=false;out.problems.push('The simulator import queues are missing.');return out;}
 for(const [sid,queue] of Object.entries(state.queues)){
  if(!Array.isArray(queue)){out.ok=false;out.problems.push('The '+sid+' import queue is damaged.');continue;}
  out.queues[sid]=queue.length;out.queuedTransports+=queue.length;
  for(const item of queue){const id=String(item?.TRKORR||'');if(!/^[A-Z0-9]{3}K[0-9]{6}$/.test(id)){out.ok=false;out.problems.push('A damaged entry is in the '+sid+' queue.');continue;}
   const suffix=id.slice(4)+'.'+id.slice(0,3);
   if(!(fs.existsSync(path.join(base,'cofiles','K'+suffix))&&fs.existsSync(path.join(base,'data','R'+suffix))))out.missingFiles++;}
 }
 out.tdRequests=Object.keys(tdFiles).filter(n=>n.startsWith('requests/')).length;
 return out;
}
/**
 * Every file TD Server keeps in its data folder is either in the complete backup or deliberately left out.
 * Returns 'backup', 'excluded' (with the reason in EXCLUDED) or null (unknown: a test fails on it).
 */
const EXCLUDED=[
 [/^vault-key$/,'this computer’s own key for the vault; the vault values are carried in the backup and sealed again with the destination key'],
 [/^secrets\.json$/,'the vault, carried in the backup as its values (re-sealed on restore)'],
 [/^server\.lock(?:\/owner\.json)?$/,'running-process lock'],
 [/^restored\.json$/,'note of the last restore on this computer'],
 [/(?:^|\/)[^/]+\.log$/,'program logs (transport logs and return codes are in the transport records)'],
 [/(?:^|\/)[^/]+\.[0-9a-f-]{36}\.tmp$/,'unfinished atomic write'],
 [/^sessions?(?:\/|\.json$)/,'sign-in sessions (people sign in again)'],
 [/^backup-before-0\.5\.7\//,'one-time copy made when an older TD was upgraded to 0.5.7 (the current records are backed up)'],
];
function classify(name){if(allowed(name,'complete'))return 'backup';const e=EXCLUDED.find(([re])=>re.test(name));return e?'excluded':null;}
module.exports={backupsDir,save,listBackups,recover,liveLock,simulatorRunning,LIMIT,SUPPORTED,version,encode,decode,create,summary,details,current,authorize,stage,isPending,applyPending,applyLocal,undo,checkpoint,labCheck,classify,EXCLUDED,allowed,labAllowed};
