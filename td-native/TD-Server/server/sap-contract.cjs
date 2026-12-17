'use strict';
const operations=new Set(['PING','CAPABILITIES','DETAIL','DISCOVER','LANDSCAPE','CATALOG','QUEUE','IMPORT','STATUS','LOG','RELEASE','RELEASE_TASK','ADD_QUEUE','IMPORT_BATCH','OBJECTS','IMPORTED']);
const target=/^[A-Z][A-Z0-9]{2}\/\d{3}$/;
const request=/^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function bad(code,message){return Object.assign(new Error(message),{code,status:502});}
function input(value){
 if(!value||!operations.has(value.operation))throw bad('SAP_INVALID_OPERATION','Unsupported SAP gateway operation.');
 if(['IMPORT_BATCH','OBJECTS','IMPORTED'].includes(value.operation)&&(!Array.isArray(value.transportIds)||!value.transportIds.length||value.transportIds.length>(value.operation==='IMPORT_BATCH'?50:300)||new Set(value.transportIds).size!==value.transportIds.length||value.transportIds.some(id=>!request.test(id))))throw bad('SAP_INVALID_REQUEST','Choose valid transport requests.');
 if(value.operation==='IMPORT_BATCH'&&(!Array.isArray(value.operationIds)||value.operationIds.length!==value.transportIds.length||value.operationIds.some(id=>!uuid.test(id))))throw bad('SAP_INVALID_OPERATION_ID','A persistent import operation identifier is required for every transport.');
 if(['QUEUE','IMPORT','STATUS','LOG','ADD_QUEUE','IMPORT_BATCH','IMPORTED'].includes(value.operation)&&!target.test(value.target||''))throw bad('SAP_INVALID_TARGET','Choose a SID and three-digit target client.');
 if(['IMPORT','RELEASE','RELEASE_TASK','ADD_QUEUE','DETAIL','LOG'].includes(value.operation)&&!request.test(value.transportId||''))throw bad('SAP_INVALID_REQUEST','Choose a valid transport request.');
 if(value.operation==='RELEASE_TASK'&&!request.test(value.taskId||''))throw bad('SAP_INVALID_REQUEST','Choose a valid task of the transport request.');
 if(['IMPORT','STATUS','LOG'].includes(value.operation)&&!uuid.test(value.operationId||''))throw bad('SAP_INVALID_OPERATION_ID','A persistent import operation identifier is required.');
 if(value.force===true&&(!String(value.reason||'').trim()||!String(value.actorId||'').trim()))throw bad('SAP_FORCE_REASON_REQUIRED','A force operation requires the named actor and a reason.');
 if(String(value.reason||'').length>500||String(value.actorId||'').length>100)throw bad('SAP_INVALID_INPUT','The SAP operation reason or actor is too long.');
 return value;
}
function camel(value){return value.toLowerCase().replace(/_([a-z])/g,(_,c)=>c.toUpperCase());}
function normalize(value){
 if(Array.isArray(value))return value.map(normalize);
 if(value&&typeof value==='object'){
  const output=Object.create(null);
  for(const [key,item]of Object.entries(value)){
   const name=camel(key);if(['__proto__','prototype','constructor'].includes(name))throw bad('SAP_INVALID_RESPONSE','Invalid gateway field name.');
   if(Object.hasOwn(output,name))throw bad('SAP_INVALID_RESPONSE','Duplicate normalized gateway field.');
   output[name]=normalize(item);
  }return output;
 }
 return value;
}
const yes=value=>value===true||value==='X';
function decode(envelope,call,configuration){
 if(envelope.protocol!=='sap-rfc'||envelope.sid!==configuration.sid||envelope.client!==configuration.client)throw bad('RFC_WRONG_SYSTEM','The connected SAP SID/client did not match the configured entry point.');
 if(call.operation==='PING'){
  if(envelope.pingVerified!==true)throw bad('SAP_INVALID_RESPONSE','SAP did not confirm the RFC ping.');
  return {...envelope,tmsValidated:false};
 }
 if(envelope.operation!==call.operation)throw bad('SAP_INVALID_RESPONSE','RFC operation mismatch.');
 if(call.operation==='CAPABILITIES'){
  if(typeof envelope.ready!=='boolean'||!envelope.checks||!Array.isArray(envelope.pending)||Object.values(envelope.checks).some(v=>typeof v!=='boolean'))throw bad('SAP_INVALID_RESPONSE','Invalid RFC capability report.');
  return {ready:envelope.ready,checks:envelope.checks,pending:envelope.pending};
 }
 if(call.operation==='DISCOVER'){
  const inv=envelope.routeInventory;
  if(!Array.isArray(envelope.systems)||envelope.systems.some(s=>!/^([A-Z][A-Z0-9]{2})$/.test(s))||!inv||!/^\d{4}$/.test(inv.version)||!Array.isArray(inv.consolidation)||!Array.isArray(inv.delivery)||!Array.isArray(inv.groups))throw bad('SAP_INVALID_RESPONSE','Invalid SAP route inventory.');
  return {systems:envelope.systems,routeInventory:inv};
 }
 if(call.operation==='CATALOG'){
  if(!Array.isArray(envelope.requests)||envelope.requests.some(r=>!request.test(r.id)))throw bad('SAP_INVALID_RESPONSE','Invalid transport catalog.');
  return {requests:envelope.requests};
 }
 if(['DETAIL','RELEASE'].includes(call.operation)){
  const r=envelope.request;
  if(!r||r.id!==call.transportId||!Array.isArray(r.objects)||!Array.isArray(r.tasks)||!Array.isArray(r.dependencies))throw bad('SAP_INVALID_RESPONSE','Invalid transport detail.');
  return {request:r};
 }
 if(call.operation==='RELEASE_TASK'){
  const t=envelope.task;
  if(!t||t.id!==call.taskId||t.status!=='Released')throw bad('SAP_INVALID_RESPONSE','The task release was not verified.');
  return {task:t};
 }
 if(call.operation==='QUEUE'){
  if(!Array.isArray(envelope.rows))throw bad('SAP_INVALID_RESPONSE','Queue table missing.');
  const queue=envelope.rows.filter(r=>String(r.TARCLI||'').trim()===call.target.split('/')[1]).map(r=>({id:String(r.TRKORR||'').trim(),description:String(r.AS4TEXT||'').trim(),status:'Released',objects:[],tasks:[]}));
  if(queue.some(r=>!request.test(r.id)))throw bad('SAP_INVALID_RESPONSE','Invalid transport in queue.');
  return {queue,target:call.target};
 }
 if(call.operation==='IMPORT'){
  const r=envelope.result;
  if(!r||!Number.isInteger(r.code)||r.code<0||r.code>9999||!Array.isArray(r.steps)||!r.steps.length||r.steps.some(x=>x.TRKORR!==call.transportId||x.TRCLI!==configuration.client||!/^\d{1,4}$/.test(x.RETCODE)))throw bad('SAP_IMPORT_UNCERTAIN','Import evidence missing; never redispatch automatically.');
  return r;
 }
 if(call.operation==='IMPORT_BATCH'){
  // Per-transport evidence; anything without verified TPALOG rows is uncertain and never redispatched.
  const r=envelope.results;
  if(!r||!Array.isArray(r.order)||!Array.isArray(r.requests)||r.order.length!==call.transportIds.length||r.order.some(id=>!call.transportIds.includes(id)))throw bad('SAP_IMPORT_UNCERTAIN','Import evidence missing; never redispatch automatically.');
  const byId=new Map(r.requests.map(x=>[x.transportId,x]));
  return {order:r.order,requests:r.order.map(id=>{const x=byId.get(id);
   if(!x||x.uncertain||!Number.isInteger(x.code)||x.code<0||x.code>9999||!Array.isArray(x.steps)||!x.steps.length||x.steps.some(s=>s.TRKORR!==id||s.TRCLI!==configuration.client||!/^\d{1,4}$/.test(s.RETCODE)))return {transportId:id,uncertain:true};
   return {transportId:id,apiCode:x.apiCode,requestCode:x.requestCode,code:x.code,steps:x.steps,message:x.message};})};
 }
 if(call.operation==='OBJECTS'){
  const o=envelope.objects;if(!o||typeof o!=='object')throw bad('SAP_INVALID_RESPONSE','Invalid object list.');
  return {objects:Object.fromEntries(call.transportIds.map(id=>[id,Array.isArray(o[id])?o[id].filter(x=>x&&typeof x.name==='string').map(x=>({programId:String(x.programId||''),objectType:String(x.objectType||''),name:x.name})):[]]))};
 }
 if(call.operation==='IMPORTED'){
  if(!Array.isArray(envelope.imported)||envelope.imported.some(id=>!call.transportIds.includes(id)))throw bad('SAP_INVALID_RESPONSE','Invalid import history.');
  return {imported:envelope.imported};
 }
 if(call.operation==='ADD_QUEUE'){
  const r=envelope.result;if(!r||r.transportId!==call.transportId||r.target!==call.target||typeof r.alreadyQueued!=='boolean')throw bad('SAP_INVALID_RESPONSE','Queue addition was not verified.');return r;
 }
 if(call.operation==='LOG'){
  if(!Array.isArray(envelope.rows)||envelope.rows.some(x=>x.TRKORR!==call.transportId||x.TRCLI!==configuration.client))throw bad('SAP_INVALID_RESPONSE','Invalid import log.');
  return {rows:envelope.rows};
 }
 if(call.operation==='STATUS'){
  if(!Array.isArray(envelope.rows))throw bad('SAP_INVALID_RESPONSE','Missing tp status rows.');
  return {rows:envelope.rows};
 }
 throw bad('STANDARD_RFC_MAPPING_UNVERIFIED','Standard SAP RFC response received; workflow mapping is not yet validated.');
}
module.exports={input,decode,normalize};
