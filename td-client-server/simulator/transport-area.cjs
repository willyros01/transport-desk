'use strict';
// Simulator formats only. These files must never be supplied to SAP tp or R3trans.
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {root,read,write}=require('./common.cjs');
const format='TD-SIMULATOR-ONLY-1';
function fail(code,message){return Object.assign(new Error(message),{code});}
function area(){
 const cfg=read(path.join(root(),'domain.json'));
 const configured=process.env.TD_SIM_TRANS_DIR;
 if(configured&&!path.isAbsolute(configured))throw new Error('TD_SIM_TRANS_DIR must be an absolute path.');
 const directory=cfg.transportDirectory||path.join(root(),'usr','sap','trans');
 if(configured&&path.resolve(configured)!==directory)throw new Error('This simulator domain already uses '+directory+'. All its instances must use the same transport directory.');
 return directory;
}
function safeDirectory(directory){
 if(fs.existsSync(directory)&&fs.lstatSync(directory).isSymbolicLink())throw new Error('Simulator transport directories cannot be symbolic links.');
 fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.chmodSync(directory,0o700);
}
function initialize(cfg){
 const requested=process.env.TD_SIM_TRANS_DIR;
 if(requested&&!path.isAbsolute(requested))throw new Error('TD_SIM_TRANS_DIR must be an absolute path.');
 const directory=cfg.transportDirectory||path.resolve(requested||path.join(root(),'usr','sap','trans'));
 if(requested&&path.resolve(requested)!==directory)throw new Error('All simulated instances must use their domain transport directory: '+directory);
 if(!/^[A-Z0-9_]{1,40}$/.test(cfg.domain))throw new Error('Invalid simulator domain name.');
 if(fs.existsSync(directory)){const stat=fs.lstatSync(directory);if(stat.isSymbolicLink()||!stat.isDirectory())throw new Error('Choose a real directory for the simulator transport area.');}
 const marker=path.join(directory,'.td-simulator.json');
 if(!fs.existsSync(marker)){
  if(fs.existsSync(directory)&&fs.readdirSync(directory).length)throw new Error('Refusing to use an unmarked, non-empty transport directory. Choose a dedicated simulator area; real SAP files must be preserved.');
  safeDirectory(directory);
  write(marker,{format,domain:cfg.domain,instance:randomUUID()});
 }
 if(read(marker).format!==format)throw new Error('This is not a TD simulator transport area.');
 safeDirectory(directory);
 for(const name of ['bin','buffer','cofiles','data','log','tmp'])safeDirectory(path.join(directory,name));
 cfg.transportDirectory=directory;
 const landscape=path.join(directory,'bin','TD_SIMULATOR_DOMAIN.json');
 if(!fs.existsSync(landscape))write(landscape,{format,domain:cfg.domain,revision:1,systems:[],routes:[]});
 fs.writeFileSync(path.join(directory,'SIMULATOR-ONLY.txt'),'TD SIMULATOR ONLY\nSAP-style transport directory layout. Payloads, cofiles, buffers and profiles use TD simulation formats, not SAP transport binaries. Never pass these files to SAP tp or R3trans.\n',{mode:0o600});
 return cfg;
}
function sid(value){if(!/^[A-Z][A-Z0-9]{2}$/.test(value))throw fail('INVALID_SID','Invalid transport system ID.');return value;}
function requestFiles(id){
 const match=/^([A-Z][A-Z0-9]{2})K(\d{6})$/.exec(id||'');if(!match)throw fail('INVALID_TRANSPORT','Invalid transport request number.');
 return {cofile:path.join(area(),'cofiles','K'+match[2]+'.'+match[1]),data:path.join(area(),'data','R'+match[2]+'.'+match[1])};
}
function hash(bytes){return createHash('sha256').update(bytes).digest('hex');}
function requestLock(id,action){
 requestFiles(id);
 const lock=path.join(area(),'tmp',id+'.lock');let acquired=false;
 for(let attempt=0;attempt<40;attempt++){
  try{fs.mkdirSync(lock,{mode:0o700});write(path.join(lock,'owner.json'),{pid:process.pid});acquired=true;break;}
  catch(error){if(error.code!=='EEXIST')throw error;
   try{const owner=read(path.join(lock,'owner.json'));try{process.kill(owner.pid,0);}catch(check){if(check.code==='ESRCH'){fs.rmSync(lock,{recursive:true});continue;}throw check;}}
   catch(check){if(check.code!=='ENOENT')throw check;if(Date.now()-fs.statSync(lock).mtimeMs>10000)fs.rmSync(lock,{recursive:true,force:true});}
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
  }
 }
 if(!acquired)throw fail('TRANSPORT_FILE_BUSY','The simulated transport files are being updated. Retry shortly.');
 try{return action();}finally{fs.rmSync(lock,{recursive:true,force:true});}
}
function exportRequest(record){
 if(record.status!=='Released')return;
 return requestLock(record.id,()=>{
 const files=requestFiles(record.id),payload={format,transportId:record.id,sourceSid:record.sourceSid,objects:record.objects,tasks:record.tasks};
 write(files.data,payload);
 let existing;try{existing=read(files.cofile)}catch(error){if(error.code!=='ENOENT')throw error;}
 write(files.cofile,{format,request:record,dataSha256:hash(fs.readFileSync(files.data)),imports:existing?.imports||[]});
 });
}
function loadRequest(id){
 return requestLock(id,()=>{
 const files=requestFiles(id);let control,dataBytes;
 try{control=read(files.cofile);dataBytes=fs.readFileSync(files.data);}catch(error){if(error.code==='ENOENT')throw fail('TRANSPORT_FILE_MISSING','The shared transport area is missing a cofile or data file for '+id+'.');throw error;}
 let payload;try{payload=JSON.parse(dataBytes)}catch{throw fail('TRANSPORT_FILE_DAMAGED','The simulated transport data file is damaged for '+id+'.');}
 if(control.format!==format||payload.format!==format||control.request?.id!==id||payload.transportId!==id||control.dataSha256!==hash(dataBytes))throw fail('TRANSPORT_FILE_DAMAGED','The simulated cofile/data integrity check failed for '+id+'.');
 const record=control.request;
 if(record.status!=='Released'||record.sourceSid!==id.slice(0,3)||![0,4,8].includes(record.simulationReturnCode)||!Array.isArray(record.dependencies)||record.dependencies.some(value=>!/^[A-Z][A-Z0-9]{2}K\d{6}$/.test(value))||!Array.isArray(payload.objects)||!Array.isArray(payload.tasks)||payload.tasks.some(task=>task.status!=='Released'))throw fail('TRANSPORT_FILE_DAMAGED','The simulated transport metadata is invalid for '+id+'.');
 return {...record,objects:payload.objects,tasks:payload.tasks};
 });
}
function readBuffer(system){
 const file=path.join(area(),'buffer',sid(system));
 if(!fs.existsSync(file))return [];
 const value=read(file);if(value.format!==format||value.sid!==system||!Array.isArray(value.requests))throw fail('BUFFER_DAMAGED','The shared import buffer for '+system+' is invalid.');
 return value.requests;
}
function writeBuffer(system,requests){write(path.join(area(),'buffer',sid(system)),{format,sid:system,updatedAt:new Date().toISOString(),requests});}
function configFile(){return path.join(area(),'bin','TD_SIMULATOR_DOMAIN.json');}
function readLandscape(){const cfg=read(configFile());if(cfg.format!==format||!Array.isArray(cfg.systems)||!Array.isArray(cfg.routes))throw fail('LANDSCAPE_DAMAGED','The simulated domain configuration is invalid.');return cfg;}
function validateLandscape(value){
 if(!Array.isArray(value.systems)||!Array.isArray(value.routes))throw fail('INVALID_LANDSCAPE','Provide systems and routes.');
 const systems=new Set(value.systems.map(s=>{if(!/^[A-Z][A-Z0-9]{2}\/\d{3}$/.test(s))throw fail('INVALID_LANDSCAPE','Use SID/client system names.');return s;}));
 if(systems.size!==value.systems.length)throw fail('INVALID_LANDSCAPE','Duplicate landscape systems.');
 const ids=new Set();
 for(const r of value.routes){
  if(!/^[a-z][a-z0-9-]{0,39}$/.test(r.id)||ids.has(r.id)||!systems.has(r.from)||!systems.has(r.to)||r.from===r.to||!Array.isArray(r.approvers)||!r.approvers.length||r.approvers.some(v=>typeof v!=='string'||!v.trim()))throw fail('INVALID_LANDSCAPE','Invalid route, endpoint or approval role.');
  for(const flag of ['isProduction','forceOnly'])if(typeof r[flag]!=='undefined'&&typeof r[flag]!=='boolean')throw fail('INVALID_LANDSCAPE','Choose explicit production and force-only options.');
  ids.add(r.id);
 }
 const automatic=value.routes.filter(r=>!r.forceOnly);
 if(new Set(automatic.map(r=>r.from)).size!==automatic.length)throw fail('INVALID_LANDSCAPE','This simulator supports one automatic delivery route per source. Additional return routes must be force-only.');
 for(const start of systems){const seen=new Set();let current=start;while(current){if(seen.has(current))throw fail('INVALID_LANDSCAPE','Automatic transport routes cannot form a cycle. Use an explicit force-only return route.');seen.add(current);current=automatic.find(r=>r.from===current)?.to;}}
}

function saveLandscape(value,{automatic=false}={}){
 validateLandscape(value);const previous=readLandscape();
 const next={format,domain:previous.domain,revision:previous.revision+1,updatedAt:new Date().toISOString(),configured:automatic?previous.configured===true:true,systems:value.systems,routes:value.routes};
 write(configFile(),next);
 let previousProfile='';try{previousProfile=fs.readFileSync(path.join(area(),'bin','TP_DOMAIN_'+next.domain+'.PFL'),'utf8')}catch(error){if(error.code!=='ENOENT')throw error;}
 const parameter=(name,fallback)=>previousProfile.split(/\r?\n/).find(line=>line.startsWith(name+'='))||name+'='+fallback;
 const profile=['# TD SIMULATOR ONLY - not a SAP tp parameter profile','DOMAIN='+next.domain,'REVISION='+next.revision,'TRANSDIR='+area(),parameter('SIM_IMPORT_DELAY_MS',2200),parameter('SIM_MAX_PARALLEL_IMPORTS',1),...next.systems.map(s=>'SYSTEM='+s),...next.routes.map(r=>'ROUTE='+r.id+' '+r.from+' -> '+r.to+(r.forceOnly?' FORCE_ONLY':''))].join('\n')+'\n';
 fs.writeFileSync(path.join(area(),'bin','TP_DOMAIN_'+next.domain+'.PFL'),profile,{mode:0o600});
 return next;
}
function registerSystem(system,cfg){
 const current=readLandscape();const systems=Object.values(cfg.systems);const key=s=>s.sid+'/'+(s.role==='DEV'?'100':s.role==='QAS'?'200':'300');
 const dev=systems.find(s=>s.role==='DEV'),qas=systems.find(s=>s.role==='QAS'),prd=systems.find(s=>s.role==='PRD');
 const routes=current.configured?current.routes:[...(dev&&qas?[{id:'dev-qa',from:key(dev),to:key(qas),approvers:['Transport Approver']}]:[]),...(qas&&prd?[{id:'qa-prd',from:key(qas),to:key(prd),approvers:['Transport Approver'],isProduction:true}]:[])];
 saveLandscape({systems:systems.map(key),routes},{automatic:true});
 const file=path.join(area(),'buffer',system.sid);if(!fs.existsSync(file))writeBuffer(system.sid,[]);
}
function recordJob(system,job){
 return requestLock(job.transportId,()=>{
 const files=requestFiles(job.transportId),control=read(files.cofile);
 const summary={sid:system,client:job.target.split('/')[1],operationId:job.operationId,status:job.status,startedAt:job.startedAt,finishedAt:job.finishedAt||null,code:job.code??null};
 // Serialize shared cofile writers across independently running instances.
 const index=control.imports.findIndex(row=>row.operationId===job.operationId);if(index<0)control.imports.push(summary);else control.imports[index]=summary;write(files.cofile,control);
 const logfile=path.join(area(),'log',job.transportId+'.'+sid(system)+'.'+job.operationId+'.log');
 fs.writeFileSync(logfile,['TD SIMULATOR ONLY',JSON.stringify(summary),...job.steps.map(s=>s.at+' RC='+s.code+' '+s.message)].join('\n')+'\n',{mode:0o600});
 const audit=path.join(area(),'log','ALOG'+system+'.log');
 fs.appendFileSync(audit,JSON.stringify({...summary,at:new Date().toISOString()})+'\n',{mode:0o600});
 });
}
function readParameters(){
 const domain=readLandscape().domain;
 const file=path.join(area(),'bin','TP_DOMAIN_'+domain+'.PFL');
 const lines=fs.readFileSync(file,'utf8').split(/\r?\n/);const values={};
 for(const line of lines){if(!line||line.startsWith('#'))continue;const at=line.indexOf('=');if(at>0&&!['SYSTEM','ROUTE'].includes(line.slice(0,at)))values[line.slice(0,at)]=line.slice(at+1);}
 const delay=Number(values.SIM_IMPORT_DELAY_MS),parallel=Number(values.SIM_MAX_PARALLEL_IMPORTS);
 if(values.DOMAIN!==domain||path.resolve(values.TRANSDIR||'.')!==area()||!Number.isInteger(delay)||delay<100||delay>600000||!Number.isInteger(parallel)||parallel<1||parallel>8)throw fail('TRANSPORT_PROFILE_INVALID','The shared simulated transport profile has invalid domain, directory or import settings.');
 return {delay,parallel};
}
function presentInSource(id,source){
 const control=read(requestFiles(id).cofile),[system,client]=source.split('/');
 return control.request.sourceSid===system||control.imports.some(row=>row.sid===system&&row.client===client&&row.status==='Completed'&&row.code<8);
}
function readJobLog(system,job){
 const file=path.join(area(),'log',job.transportId+'.'+sid(system)+'.'+job.operationId+'.log');
 const text=fs.readFileSync(file,'utf8');
 const lines=text.trimEnd().split('\n');
 if(lines[0]!=='TD SIMULATOR ONLY')throw fail('LOG_DAMAGED','The shared simulator import log is invalid.');
 const summary=JSON.parse(lines[1]);if(summary.operationId!==job.operationId||summary.sid!==system)throw fail('LOG_DAMAGED','The shared log belongs to another import.');
 return {path:file,text};
}
module.exports={presentInSource,readParameters,readJobLog,area,initialize,requestFiles,exportRequest,loadRequest,readBuffer,writeBuffer,readLandscape,saveLandscape,registerSystem,recordJob};
