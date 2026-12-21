'use strict';
// Portable, password-encrypted TD archive. Only explicitly recognized application records are accepted.
// No runtime executables, OS vault keys, server TLS private keys, live sessions or arbitrary paths.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {writeAtomic,writeJSON}=require('../shared/files.cjs');
const LIMIT=64*1024*1024, FORMAT='TD-backup-1', version='0.5.7.5';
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
 const plain=Buffer.from(JSON.stringify(payload));if(plain.length>LIMIT)throw fail(413,'Backup is larger than 64 MB. Nothing was changed.');
 const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
 return JSON.stringify({format:FORMAT,salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:ciphertext.toString('base64')});
}
function decode(archive,password){
 if(typeof archive!=='string'||Buffer.byteLength(archive)>Math.ceil(LIMIT*4/3)+1024)throw fail(400,'Choose a valid TD backup file (maximum 86 MB).');
 try{const a=JSON.parse(archive);if(a.format!==FORMAT)throw Error();const salt=Buffer.from(a.salt,'base64'),iv=Buffer.from(a.iv,'base64'),tag=Buffer.from(a.tag,'base64');if(salt.length!==16||iv.length!==12||tag.length!==16)throw Error();
 const c=crypto.createDecipheriv('aes-256-gcm',key(password,salt),iv);c.setAAD(Buffer.from(FORMAT));c.setAuthTag(tag);return validate(JSON.parse(Buffer.concat([c.update(Buffer.from(a.data,'base64')),c.final()])));}
 catch(e){if(e.status)throw e;throw fail(400,'Backup password is incorrect, or the backup is damaged or unsupported.');}
}
function bytes(value){if(typeof value!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw fail(400,'Invalid backup record.');return Buffer.from(value,'base64');}
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function parseFile(files,name){try{return JSON.parse(bytes(files[name]));}catch{throw fail(400,'Invalid or missing '+name+' in backup.');}}
function validate(p){
 if(!object(p)||p.version!==version||!['configuration','complete'].includes(p.mode)||!object(p.files)||!object(p.vault)||!Number.isFinite(Date.parse(p.createdAt)))throw fail(400,'Unsupported backup version or structure.');
 if(p.vault.serviceEnvironment!==undefined&&(!object(p.vault.serviceEnvironment)||Object.entries(p.vault.serviceEnvironment).some(([k,v])=>!/^TD_(?:SIM_|OIDC_|DIRECTORY_|RFC_|JCO_|SMTP_|IMAP_|ICLOUD_|GRAPH_|WORKSPACE_|MAIL_GATEWAY|JAVA$)/.test(k)||typeof v!=='string')))throw fail(400,'Invalid managed service settings in backup.');
 const names=Object.keys(p.files);if(names.length>20000)throw fail(400,'Too many backup records.');
 const seen=new Set();for(const name of names){if(!allowed(name,p.mode)||seen.has(name.toLowerCase()))throw fail(400,'Unexpected backup record.');seen.add(name.toLowerCase());if(name.endsWith('.json'))parseFile(p.files,name);else bytes(p.files[name]);}
 const activation=parseFile(p.files,'activation.json'),license=require('./licensing.cjs').verifyKey(activation.signedKey);
 if(activation.licenseId!==license.licenseId)throw fail(400,'Invalid backup license.');
 const access=parseFile(p.files,'access.json'),identities=parseFile(p.files,'local-identities.json');
 if(access.schema!==2||!Array.isArray(access.users)||!object(identities.users)||!access.users.some(u=>u.enabled&&u.admin&&u.authType==='local'&&identities.users[u.id]?.hash))throw fail(400,'Backup must include an enabled local administrator.');
 const state=parseFile(p.files,'dummy-tms.json');if(!Array.isArray(state.attempts)||!Array.isArray(state.operations)||!object(state.queues)||!Array.isArray(state.catalog))throw fail(400,'Invalid transport state.');
 if(p.simulator!==null){if(p.mode!=='complete'||!object(p.simulator)||!object(p.simulator.files))throw fail(400,'Invalid simulator backup.');
 const seen=new Set();for(const [name,value] of Object.entries(p.simulator.files)){if(!labAllowed(name)||seen.has(name.toLowerCase()))throw fail(400,'Unexpected simulator record.');seen.add(name.toLowerCase());if(name.endsWith('.json'))JSON.parse(bytes(value));else bytes(value);}
 if(!p.simulator.files['state.json']||!p.simulator.files['trans/.td-simulator']||bytes(p.simulator.files['trans/.td-simulator']).toString()!=='TD simulator only\n')throw fail(400,'Invalid simulator state.');}
 return p;
}
function capture(dir,permit){
 const output={};let total=0;
 function walk(current,prefix=''){if(!fs.existsSync(current))return;for(const entry of fs.readdirSync(current,{withFileTypes:true})){
 const name=prefix+entry.name,file=path.join(current,entry.name);
 if(entry.isSymbolicLink())continue;
 if(entry.isDirectory()){if(!prefix&&['requests','approval-mail','trust'].includes(entry.name)||prefix==='approval-mail/'&&['notifications','admin-alerts','batches'].includes(entry.name))walk(file,name+'/');}
 else if(entry.isFile()&&permit(name)){const data=fs.readFileSync(file);total+=data.length;if(total>LIMIT)throw fail(413,'Backup exceeds the supported size.');output[name]=data.toString('base64');}
 }}
 walk(dir);return output;
}
function put(files,name,value){files[name]=Buffer.from(JSON.stringify(value)).toString('base64');}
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
function authorize(p,{fresh=false,setupKey}={}){
 const l=require('./licensing.cjs'),source=summary(p),current=l.status();
 if(fresh){if(current.activated)throw fail(409,'Use Backup & Restore in TD Client for an activated installation.');const a=l.verifyPair(parseFile(p.files,'activation.json').signedKey,setupKey);if(a.licenseId!==source.licenseId)throw fail(403,'Administrator key does not match backup license.');}
 else if(!current.activated||current.license.licenseId!==source.licenseId)throw fail(403,'Backup belongs to a different or inactive license.');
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
function recover(){
 const journal=path.join(path.dirname(root()),'td-restore.journal');
 if(!fs.existsSync(journal))return;
 const j=JSON.parse(fs.readFileSync(journal));if(j.root!==root()||j.lab!==lab())throw Error('Restore journal belongs to another environment.');
 // A committed transaction is retained as rollback; otherwise restore the previous directories.
 if(!j.committed){for(const [dest,old,staged] of j.moves.slice().reverse()){if(fs.existsSync(old)){fs.rmSync(dest,{recursive:true,force:true});fs.renameSync(old,dest);}else if(!fs.existsSync(staged))fs.rmSync(dest,{recursive:true,force:true});fs.rmSync(staged,{recursive:true,force:true});}}
 else fs.rmSync(pending(),{force:true});
 fs.rmSync(journal,{force:true});
}
async function applyPending(){
 if(liveLock())throw fail(409,'Stop TD Server before restoring.');
 recover();if(!isPending())return null;
 const p=validate(require('./vault.cjs').unseal(JSON.parse(fs.readFileSync(pending())),'TransportDesk pending restore v1'));
 if(p.simulator)await assertLabStopped();
 const suffix=crypto.randomUUID(),stageRoot=root()+'.restore-'+suffix,oldRoot=root()+'.rollback-'+suffix;
 const moves=[[root(),oldRoot,stageRoot]];
 const journal=path.join(path.dirname(root()),'td-restore.journal');
 try{
 fs.mkdirSync(stageRoot,{mode:0o700});writeTree(stageRoot,p.files);
 // Preserve only the destination's machine-bound key; seal the portable secret values with it.
 if(fs.existsSync(path.join(root(),'vault-key')))fs.copyFileSync(path.join(root(),'vault-key'),path.join(stageRoot,'vault-key'));
 writeJSON(path.join(stageRoot,'secrets.json'),require('./vault.cjs').seal(p.vault));
 // Disable automatic import on restoration until the administrator verifies the destination.
 for(const name of fs.readdirSync(stageRoot).filter(n=>/^schedule(?:-[a-z0-9-]+)?\.json$/.test(n))){const file=path.join(stageRoot,name),s=JSON.parse(fs.readFileSync(file));writeJSON(file,{...s,enabled:false});}
 if(!fs.existsSync(path.join(stageRoot,'schedule.json')))writeJSON(path.join(stageRoot,'schedule.json'),{enabled:false,mode:'legacy',minutes:15,times:[],days:[0,1,2,3,4,5,6],date:'',revision:0});
 writeJSON(path.join(stageRoot,'restored.json'),{at:new Date().toISOString(),source:p.createdAt,mode:p.mode,simulator:!!p.simulator});
 if(p.simulator){const target=lab(),staged=target+'.restore-'+suffix,old=target+'.rollback-'+suffix;fs.mkdirSync(staged,{mode:0o700});moves.push([target,old,staged]);writeTree(staged,p.simulator.files);
 for(const name of ['sso','tickets','ctms']){const file=path.join(staged,name,'config.json');if(fs.existsSync(file)){const c=JSON.parse(fs.readFileSync(file));c.tlsDir=path.join(target,name,'tls');writeJSON(file,c);}}}
 const j={root:root(),lab:lab(),moves,committed:false};writeJSON(journal,j);
 for(const [dest,old,staged] of moves){if(fs.existsSync(dest))fs.renameSync(dest,old);fs.renameSync(staged,dest);}
 writeJSON(journal,{...j,committed:true});recover();return summary(p);
 }catch(e){if(fs.existsSync(journal))recover();else for(const [, ,staged] of moves)fs.rmSync(staged,{recursive:true,force:true});throw e;}
}
module.exports={LIMIT,encode,decode,create,summary,authorize,stage,isPending,applyPending,allowed,labAllowed};
