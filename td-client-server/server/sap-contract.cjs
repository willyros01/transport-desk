'use strict';
const operations=new Set(['PING','CAPABILITIES','DETAIL','LANDSCAPE','CATALOG','QUEUE','IMPORT','STATUS','LOG','RELEASE','ADD_QUEUE']);
const target=/^[A-Z][A-Z0-9]{2}\/\d{3}$/;
const request=/^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function bad(code,message){return Object.assign(new Error(message),{code,status:502});}
function input(value){
 if(!value||!operations.has(value.operation))throw bad('SAP_INVALID_OPERATION','Unsupported SAP gateway operation.');
 if(['QUEUE','IMPORT','STATUS','LOG','ADD_QUEUE'].includes(value.operation)&&!target.test(value.target||''))throw bad('SAP_INVALID_TARGET','Choose a SID and three-digit target client.');
 if(['IMPORT','RELEASE','ADD_QUEUE','DETAIL'].includes(value.operation)&&!request.test(value.transportId||''))throw bad('SAP_INVALID_REQUEST','Choose a valid transport request.');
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
 if(envelope.operation!==call.operation||typeof envelope.payload!=='string')throw bad('SAP_INVALID_RESPONSE','The RFC response does not match the requested operation.');
 let reply;try{reply=normalize(JSON.parse(envelope.payload));}catch(error){if(error.code)throw error;throw bad('SAP_INVALID_RESPONSE','The SAP gateway returned invalid JSON.');}
 if(reply.protocol!=='TD_SAP_RFC_1'||reply.schema!==1)throw bad('SAP_GATEWAY_VERSION','Install a compatible Transport Desk SAP gateway.');
 if(!yes(reply.ok))throw bad(reply.errorCode||'SAP_APPLICATION_ERROR',String(reply.errorText||'The SAP gateway rejected this operation.').slice(0,500));
 if(call.operation==='CAPABILITIES'){
  if(!Array.isArray(reply.operations)||!['LANDSCAPE','CATALOG','DETAIL','QUEUE','IMPORT','STATUS','LOG','RELEASE','ADD_QUEUE'].every(op=>reply.operations.includes(op))||!yes(reply.ready))throw bad('SAP_CAPABILITY_MISSING','The installed SAP gateway has not passed its required interface and configuration checks.');
  return {schema:1,protocol:'sap-rfc',sid:configuration.sid,client:configuration.client,sapBasis:reply.sapBasis,gatewayVersion:reply.gatewayVersion,operations:reply.operations,ready:true};
 }
 if(call.operation==='LANDSCAPE'){
  const value=reply.landscape;
  if(!value||!Array.isArray(value.systems)||!Array.isArray(value.routes)||!value.systems.every(s=>target.test(s)))throw bad('SAP_INVALID_RESPONSE','The SAP gateway returned an invalid transport landscape.');
  const ids=new Set();
  for(const route of value.routes){if(!/^[a-z][a-z0-9-]{0,39}$/.test(route.id)||ids.has(route.id)||!value.systems.includes(route.from)||!value.systems.includes(route.to)||!Array.isArray(route.approvers))throw bad('SAP_INVALID_RESPONSE','The SAP gateway returned an invalid transport route.');if(typeof route.isProduction!=='undefined')route.isProduction=yes(route.isProduction);if(typeof route.forceOnly!=='undefined')route.forceOnly=yes(route.forceOnly);ids.add(route.id);}
  return {landscape:value};
 }
 if(call.operation==='CATALOG'||call.operation==='QUEUE'){
  const rows=call.operation==='CATALOG'?reply.requests:reply.queue;
  if(!Array.isArray(rows)||rows.some(row=>!request.test(row.id)||!Array.isArray(row.objects)||!Array.isArray(row.tasks)))throw bad('SAP_INVALID_RESPONSE','The SAP gateway returned an invalid transport list.');
  return call.operation==='CATALOG'?{requests:rows}:{queue:rows,target:call.target};
 }
 if(['IMPORT','STATUS','LOG'].includes(call.operation)){
  const job=reply.job;
  if(!job||job.operationId!==call.operationId||job.target!==call.target||!request.test(job.transportId)||call.transportId&&job.transportId!==call.transportId||!['Prepared','Running','Completed','Unknown'].includes(job.status)||!Array.isArray(job.steps))throw bad('SAP_INVALID_RESPONSE','The SAP import result did not match the persisted operation.');
  if(job.status==='Completed'&&(!Number.isInteger(job.code)||job.code<0||job.code>9999||!yes(job.completionVerified)))throw bad('SAP_COMPLETION_UNVERIFIED','The SAP gateway did not provide a verified final import result.');
  if(job.status!=='Completed')job.code=null;
  return {job,...(reply.log?{log:reply.log}:{})};
 }
 if(['RELEASE','DETAIL'].includes(call.operation)&&reply.request?.id!==call.transportId)throw bad('SAP_INVALID_RESPONSE','SAP released a different request than the one selected.');
 return ['RELEASE','DETAIL'].includes(call.operation)?{request:reply.request}:{added:yes(reply.added)};
}
module.exports={input,decode,normalize};
