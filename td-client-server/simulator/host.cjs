'use strict';
const fs=require('node:fs'),path=require('node:path'),tls=require('node:tls');
const {timingSafeEqual,randomUUID}=require('node:crypto');
const {root,domain,read,write,stateFile,rpc}=require('./common.cjs');
const {generate}=require('./generator.cjs');
const transportArea=require('./transport-area.cjs');
const sid=String(process.argv[2]||'').toUpperCase(),config=domain(),system=config.systems[sid];
if(!system)throw new Error('Configure the simulator SID with startsap first.');
const file=stateFile(sid);let state=fs.existsSync(file)?read(file):{sid,role:system.role,client:system.role==='DEV'?'100':system.role==='QAS'?'200':'300',requests:[],queue:[],imports:[],users:[]};
const now=()=>new Date().toISOString();

function save(){transportArea.writeBuffer(sid,state.queue);write(file,state);}
function failure(code,message){return Object.assign(new Error(message),{code});}
function layout(){const value=transportArea.readLandscape();return {entry:Object.values(domain().systems).find(s=>s.role==='DEV')?.sid||sid,systems:value.systems,routes:value.routes,revision:value.revision,transportDirectory:transportArea.area()};}
async function forward(job){
 if(job.code>=8||job.forwarded)return;
 const next=layout().routes.find(r=>r.from===sid+'/'+state.client&&!r.forceOnly);if(!next){job.forwarded=true;save();return;}
 try{await rpc(next.to.split('/')[0],'ADD_QUEUE',{request:job.request,from:sid+'/'+state.client});job.forwarded=true;save();}catch{}
}
async function update(job){
 if(job.status!=='Completed'&&Date.now()-Date.parse(job.startedAt)>=(job.importDelayMs||2200)){
  const completed={...structuredClone(job),status:'Completed',finishedAt:now(),code:job.request.simulationReturnCode};
  const repository=structuredClone(state.repository||{});
  if(completed.code<8){
   for(const object of completed.request.objects){
    const key=[object.programId,object.objectType,object.name,...(object.keys||[])].join(':');
    const installed=structuredClone(object);
    if(installed.simulatedPayload?.rows)installed.simulatedPayload.rows=installed.simulatedPayload.rows.map(row=>({...row,client:state.client}));
    repository[key]={...installed,transportId:completed.transportId,operationId:completed.operationId,importedAt:completed.finishedAt,client:object.objectType==='TABU'?state.client:null};
   }
   completed.steps.push({at:completed.finishedAt,code:0,message:'SIMULATED: Applied '+completed.request.objects.length+' objects from the shared data file to '+sid+'.'});
  }
  completed.steps.push({at:completed.finishedAt,code:completed.code,message:completed.code===8?'SIMULATED: Dictionary activation failed for a test object.':completed.code===4?'SIMULATED: Import completed with a non-fatal test warning.':'SIMULATED: Import completed successfully.'});
  transportArea.recordJob(sid,completed);
  const previous={job:structuredClone(job),repository:state.repository,queue:state.queue};
  Object.assign(job,completed);state.repository=repository;
  if(job.code<8)state.queue=state.queue.filter(r=>r.id!==job.request.id);
  try{save();}catch(error){for(const key of Object.keys(job))delete job[key];Object.assign(job,previous.job);state.repository=previous.repository;state.queue=previous.queue;throw error;}
 }
 if(job.status==='Completed')await forward(job);return job;
}

async function handle(message){
 const expected=Buffer.from(config.token),supplied=Buffer.from(typeof message.token==='string'?message.token:'');
 if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw failure('RFC_LOGON_FAILURE','The pseudo-SAP connection credential is invalid.');
 const operation=message.operation;state.queue=transportArea.readBuffer(sid);
 if(operation==='PING')return {protocol:'td-pseudo-sap-tls-json',genuineSapRfc:false,sid,role:system.role,instance:system.instance,client:state.client,transportDirectory:transportArea.area()};
 if(operation==='PREPARE_GATEWAY_TRANSPORTS'){if(system.role!=='DEV')throw failure('RFC_NOT_AUTHORIZED','Prepare deployment transports in DEV only.');const result=require('./gateway-deployment.cjs').releaseInDev(state);save();return result;}
 if(operation==='GATEWAY_STATUS'){const target=message.target?String(message.target).split('/')[0]:sid;if(target!==sid)return rpc(target,operation);return require('./gateway-deployment.cjs').gatewayStatus(state);}
 if(operation==='OBJECTS')return {sid,client:state.client,objects:Object.values(state.repository||{})};
 if(operation==='LANDSCAPE')return {landscape:layout()};
 if(operation==='SET_LANDSCAPE'){transportArea.saveLandscape(message.landscape);return {landscape:layout()};}
 if(operation==='CATALOG')return {requests:state.requests.map(({simulationReturnCode,...r})=>r)};
 if(operation==='SET_USERS'){
  if(!Array.isArray(message.users)||message.users.length>1000)throw failure('INVALID_INPUT','Invalid simulator user catalog.');
  state.users=message.users.map(u=>({id:String(u.id).slice(0,40),name:String(u.name).slice(0,80),enabled:u.enabled===true,authType:u.authType}));save();return {updated:true};
 }
 if(operation==='ASSIGN') {
  const record=state.requests.find(r=>r.id===message.transportId);if(!record)throw failure('NOT_FOUND','Transport not found.');
  for(const field of ['creatorId','requesterId'])if(message[field]!==null&&!state.users.some(u=>u.enabled&&u.authType!=='email'&&u.id===message[field]))throw failure('UNKNOWN_USER','Choose an enabled named user.');
  record.creatorId=message.creatorId;record.requesterId=message.requesterId;for(const task of record.tasks)task.creatorId=message.creatorId;transportArea.exportRequest(record);save();return {request:record};
 }
 if(operation==='RELEASE') {
  const record=state.requests.find(r=>r.id===message.transportId);if(!record)throw failure('NOT_FOUND','Transport not found.');
  if(!record.creatorId||!record.requesterId)throw failure('UNASSIGNED','Assign creator and requester before releasing this test transport.');
  record.status='Released';record.releasedAt=now();for(const task of record.tasks)task.status='Released';transportArea.exportRequest(record);save();return {request:record};
 }
 const target=message.target?String(message.target).split('/')[0]:sid;
 if(target!==sid)return rpc(target,operation,{...message,token:undefined,target:undefined});
 if(operation==='QUEUE')return {sid,client:state.client,queue:state.queue.map(({simulationReturnCode,...r})=>r)};
 if(operation==='ADD_QUEUE'){
  const record=message.transportId?transportArea.loadRequest(message.transportId):message.request;
  if(!record||!/^[A-Z][A-Z0-9]{2}K\d{6}$/.test(record.id)||record.status!=='Released'||!Array.isArray(record.dependencies)||![0,4,8].includes(record.simulationReturnCode))throw failure('NOT_RELEASED','Only valid released parent requests can enter the import queue.');
  const route=layout().routes.find(r=>r.from===message.from&&r.to===sid+'/'+state.client&&(message.force===true?r.forceOnly:!r.forceOnly));
  if(!route)throw failure('NO_TRANSPORT_ROUTE','No configured transport route connects the source to this target with the requested force option.');
  if(message.force===true&&(!String(message.actorId||'').trim()||!String(message.reason||'').trim()))throw failure('FORCE_REASON_REQUIRED','A forced queue addition requires the named actor and a reason.');
  if(!transportArea.presentInSource(record.id,message.from))throw failure('SOURCE_NOT_PRESENT','The shared cofile does not show the transport in the selected source system/client.');

  transportArea.loadRequest(record.id);
  if(message.force!==true&&state.imports.some(j=>j.transportId===record.id&&j.status==='Completed'&&j.code<8))return {added:false,alreadyImported:true};
  if(message.force===true)record.queueContext={routeId:route.id,from:route.from,force:true,actorId:message.actorId,reason:message.reason};
  const queued=state.queue.find(r=>r.id===record.id);
  if(queued)Object.assign(queued,record);else state.queue.push(record);save();return {added:true};
 }
 if(operation==='IMPORT'){
  if(typeof message.operationId!=='string'||!/^[0-9a-f-]{36}$/.test(message.operationId))throw failure('INVALID_OPERATION','A persistent operation ID is required.');
  let job=state.imports.find(j=>j.operationId===message.operationId);
  if(job){if(job.transportId!==message.transportId)throw failure('OPERATION_CONFLICT','Operation ID belongs to another transport.');return {job:await update(job)};}
  const request=state.queue.find(r=>r.id===message.transportId);if(!request)throw failure('NOT_IN_QUEUE','Transport is not in the target queue.');
  if(request.queueContext?.force){
   if(message.force!==true||!String(message.reason||'').trim()||!String(message.actorId||'').trim())throw failure('FORCE_REASON_REQUIRED','This queue entry requires an explicitly approved forced import with actor and reason.');
   if(!layout().routes.some(r=>r.id===request.queueContext.routeId&&r.forceOnly&&r.to===sid+'/'+state.client))throw failure('NO_TRANSPORT_ROUTE','The force-only route is no longer configured.');
  }else if(message.force===true)throw failure('FORCE_QUEUE_REQUIRED','Add this transport using its configured force-only route before requesting the forced import.');
  const exported=transportArea.loadRequest(request.id);
  if(exported.status!=='Released')throw failure('NOT_RELEASED','The transport cofile is not released.');
  if(exported.dependencies.some(id=>!state.imports.some(j=>j.transportId===id&&j.status==='Completed'&&j.code<8)))throw failure('DEPENDENCY_PENDING','An earlier dependent transport has not been imported.');
  if(state.imports.some(j=>j.transportId===request.id&&j.status!=='Completed'))throw failure('IMPORT_RUNNING','This transport is already importing.');
  const parameters=transportArea.readParameters();
  if(state.imports.filter(j=>j.status!=='Completed').length>=parameters.parallel)throw failure('IMPORT_CAPACITY','The shared transport profile import limit has been reached.');
  job={importDelayMs:parameters.delay,operationId:message.operationId,jobId:randomUUID(),transportId:request.id,target:sid+'/'+state.client,status:'Running',startedAt:now(),request:structuredClone(exported),force:message.force===true,actorId:message.actorId||null,reason:message.reason||null,
   steps:[{at:now(),code:0,message:'SIMULATED: Target queue and release state verified.'},{at:now(),code:0,message:'SIMULATED: Import job started.'}]};
  state.imports.push(job);transportArea.recordJob(sid,job);save();return {job};
 }
 if(operation==='STATUS'||operation==='LOG'){
  const job=state.imports.find(j=>j.operationId===message.operationId);if(!job)throw failure('OPERATION_NOT_FOUND','The target has no operation with this ID.');const updated=await update(job);return {job:updated,...(operation==='LOG'?{log:transportArea.readJobLog(sid,updated)}:{})};
 }
 throw failure('RFC_NOT_AUTHORIZED','This operation is not supported by the pseudo-SAP host.');
}
const server=tls.createServer({key:fs.readFileSync(path.join(root(),'tls/server.key')),cert:fs.readFileSync(path.join(root(),'tls/server.crt')),minVersion:'TLSv1.2'},socket=>{
 let frame='';socket.setEncoding('utf8');socket.setTimeout(10000,()=>socket.destroy());socket.on('error',()=>{});
 socket.on('data',chunk=>{frame+=chunk;if(frame.length>2*1024*1024)return socket.destroy();const end=frame.indexOf('\n');if(end<0)return;
  socket.removeAllListeners('data');let message;try{message=JSON.parse(frame.slice(0,end));}catch{return socket.end(JSON.stringify({error:{code:'PROTOCOL_ERROR',message:'Invalid JSON frame.'}})+'\n');}
  handle(message).then(result=>socket.end(JSON.stringify(result)+'\n'),error=>socket.end(JSON.stringify({error:{code:error.code||'SIMULATOR_ERROR',message:error.code?error.message:'The simulator operation failed.'}})+'\n'));
 });
});
server.on('tlsClientError',()=>{});server.once('error',error=>{console.error(error.message);process.exit(1);});
server.listen(system.port,'127.0.0.1',()=>{
if(system.role==='DEV') {
 const batch=generate({sid,existing:state.requests,users:state.users});state.requests.push(...batch);for(const record of batch)transportArea.exportRequest(record);write(file,state);
 console.log(sid+': generated '+batch.length+' realistic transports; '+batch.filter(r=>r.status==='Released').length+' released. Existing records retained.');
}
state.queue=transportArea.readBuffer(sid);
write(path.join(root(),sid,'process.json'),{pid:process.pid,instance:system.instance,startedAt:now()});console.log('Pseudo-SAP '+sid+' ('+system.role+') started on TLS port '+system.port+'. Protocol: TD simulation, not SAP RFC.');});
const timer=setInterval(()=>{state.queue=transportArea.readBuffer(sid);for(const job of state.imports)update(job).catch(()=>{});if(system.role==='DEV'){
 const route=layout().routes.find(r=>r.from===sid+'/'+state.client&&!r.forceOnly);if(route)for(const request of state.requests.filter(r=>r.status==='Released'))rpc(route.to.split('/')[0],'ADD_QUEUE',{request,from:sid+'/'+state.client}).catch(()=>{});
}},1000);timer.unref();
function stop(){server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),1000).unref();}
process.once('SIGTERM',stop);process.once('SIGINT',stop);
