'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const vault=require('./vault.cjs');
const {error}=require('./model.cjs');
const exec=promisify(execFile);
// 0.5.7: one connection per landscape. The first landscape keeps the 0.5.6.5 vault slot "sapConnection".
const landscapes=()=>require('./landscapes.cjs');
function configuration(landscapeId){if(landscapes().isFirst(landscapeId))return vault.open().sapConnection||{};return vault.open().landscapeConnections?.[landscapeId]||{};}
function store(value,landscapeId,vaultValue=vault.open()){if(landscapes().isFirst(landscapeId))vaultValue.sapConnection=value;else{vaultValue.landscapeConnections||={};vaultValue.landscapeConnections[landscapeId]=value;}vault.save(vaultValue);}
function forget(landscapeId){if(landscapes().isFirst(landscapeId))return;const value=vault.open();if(value.landscapeConnections){delete value.landscapeConnections[landscapeId];vault.save(value);}}
function publicSettings(landscapeId){const value=configuration(landscapeId);const {password,serviceKey,ca,...fields}=value;return {...fields,hasPassword:Boolean(password),...(value.kind==='ctms'?{hasServiceKey:Boolean(serviceKey),serviceKeyUri:serviceKey?.uri||'',caInstalled:Boolean(ca)}:{})};}
function save(input,landscapeId){
 const clean=k=>typeof input[k]==='string'?input[k].trim():'';
 const fields=Object.fromEntries(['sid','host','sysnr','client','user','port','jar','nativeDir','sncPartner','sncName','sncLib','gatewayService','programId'].map(k=>[k,clean(k)]));
 fields.sid=fields.sid.toUpperCase();
 if(fields.port&&(!/^\d{1,5}$/.test(fields.port)||Number(fields.port)<1||Number(fields.port)>65535))throw error(400,'Invalid RFC TCP port.');
 if(input.connectionType&&input.connectionType!=='application')throw error(400,'Only direct application-server RFC is supported.');
 fields.connectionType='application';
 if(!/^[A-Z][A-Z0-9]{2}$/.test(fields.sid)||!/^[a-z0-9.-]+$/i.test(fields.host)||!/^\d{3}$/.test(fields.client)||(fields.connectionType==='application'&&(!/^\d{2}$/.test(fields.sysnr)||!fields.user||fields.user.length>40))||(fields.connectionType==='registered'&&(!/^[a-zA-Z0-9_]{1,32}$/.test(fields.gatewayService)||!/^[A-Za-z0-9_.-]{1,64}$/.test(fields.programId)))||Object.values(fields).some(v=>/[\x00-\x1f]/.test(v)))throw error(400,'Enter the actual SAP SID, host, two-digit system number, three-digit client and technical user.');
 const previous=configuration(landscapeId),same=previous.host===fields.host&&previous.sysnr===fields.sysnr&&previous.client===fields.client&&previous.user===fields.user;
 fields.password=typeof input.password==='string'&&input.password?input.password:same?previous.password:'';
 if((fields.connectionType==='application'&&!fields.password)||fields.password.length>256)throw error(400,'Enter the SAP connection password. Blank retains a password only for the same SAP logon.');
 fields.snc=input.snc===true;
 if(fields.connectionType==='registered'&&!fields.snc)throw error(400,'Registered RFC connections require approved SNC identity protection.');
 if(fields.snc&&(!fields.sncPartner||!fields.sncLib))throw error(400,'SNC needs the partner name and SAP cryptographic-library path supplied by Basis.');
 if(same&&previous.sid===fields.sid&&previous.port===fields.port){fields.routeMappings=previous.routeMappings||[];fields.destinations=previous.destinations||{};}
 store(fields,landscapeId);return publicSettings(landscapeId);
}
async function call(request,{as,timeoutMs,landscapeId}={}){
 if(request.operation==='LANDSCAPE'){
  const cfg=configuration(landscapeId);
  return {landscape:require('./route-discovery.cjs').landscape(await call({operation:'DISCOVER'},{landscapeId}),cfg.routeMappings,cfg.sid,cfg.client)};
 }
 require('./sap-contract.cjs').input(request);
 let cfg=configuration(landscapeId);
 if(as)cfg={...cfg,...as};
 if(request.target&&['IMPORT','IMPORT_BATCH','IMPORTED','LOG','QUEUE','CAPABILITIES','ADD_QUEUE'].includes(request.operation)&&request.target!==cfg.sid+'/'+cfg.client){
  const dest=cfg.destinations?.[request.target];
  if(!dest)throw error(409,'Confirm the RFC destination for '+request.target+' in the setup wizard.');
  cfg={...cfg,...dest};
 }
 if(!cfg.host)throw error(409,'Configure the SAP RFC connection first.');
 if(cfg.connectionType!=='application')throw error(409,'Configure a direct SAP application-server RFC destination.');
 const env={...process.env,TD_RFC_CONFIG:JSON.stringify(cfg),TD_RFC_CALL:JSON.stringify(request)};
 try{
  const result=await exec(process.env.TD_PYTHON||'python3',[path.join(__dirname,'rfc-runtime.py')],{env,timeout:timeoutMs||(['IMPORT','IMPORT_BATCH'].includes(request.operation)?3660000:['OBJECTS','IMPORTED','CATALOG','CAPABILITIES'].includes(request.operation)?120000:25000),windowsHide:true,maxBuffer:64*1024*1024});
  const frames=result.stdout.split(/\r?\n/).filter(line=>line.startsWith('TD_RFC_V1 '));
  if(frames.length!==1)throw error(502,'The SAP bridge did not return one authenticated-system response.');
  const response=JSON.parse(frames[0].slice(10));
  return require('./sap-contract.cjs').decode(response,request,cfg);
 }catch(failure){
  if(failure.status)throw failure;
  const stderr=String(failure.stderr||'');
  const category=stderr.match(/^RFC_ERROR ([A-Z0-9_]+)$/m)?.[1]||(failure.killed?'RFC_TIMEOUT':'SAP_RFC_BRIDGE_FAILURE');
  let detail={};try{detail=JSON.parse(stderr.match(/^RFC_DETAIL (\{.*\})$/m)?.[1]||'{}');}catch{}
  throw plainError(category,cfg,detail,request);
 }
}
// Plain, safe SAP failure text: names the system, address, user and function; never a password.
function address(cfg){return cfg.host+':'+(cfg.port||('33'+String(cfg.sysnr||'00').padStart(2,'0')));}
function lab(cfg){return ['127.0.0.1','localhost'].includes(String(cfg.host).toLowerCase())&&['3300','3301','3302','3303','3304','3305'].includes(String(cfg.port||('33'+cfg.sysnr)));}
function plainMessage(code,cfg,detail={},request={}){
 const system=cfg.sid+'/'+cfg.client,where=address(cfg),fn=detail.function||'the requested function';
 switch(code){
  case 'RFC_UNREACHABLE':return 'Cannot reach SAP system '+cfg.sid+' at '+where+' (nothing is answering). Check that the SAP system'+(lab(cfg)?' (the TD Simulator)':'')+' is running and the host and port are right.';
  case 'RFC_NO_ROUTE':return 'Cannot reach SAP system '+cfg.sid+' at '+where+' (no network route to that address). Check the network connection, VPN or firewall.';
  case 'RFC_HOST_UNKNOWN':return 'Cannot find the SAP host '+cfg.host+' for system '+cfg.sid+'. Check the host name.';
  case 'RFC_TIMEOUT':return 'SAP system '+cfg.sid+' at '+where+' timed out (it did not answer in time). Try again; if it keeps happening, check the SAP system and network.';
  case 'RFC_CONNECTION_LOST':return 'The connection to SAP system '+cfg.sid+' at '+where+' was interrupted. Try again.';
  case 'RFC_LOGON_FAILED':return 'Logon failed for user '+cfg.user+' on '+system+': wrong password or user locked.'+(lab(cfg)?' The TD Simulator already has a different TDLAB password, set at the first logon. Enter that password, or press Reset TDLAB password in TD Simulator so the next Save and test sets it.':' Ask SAP Basis to check the user.');
  case 'RFC_WRONG_SYSTEM':return 'Wrong system or client: TD expected '+system+' at '+where+(detail.actual?' but that address answered as '+detail.actual:'')+'. Check the system number, port and client.';
  case 'RFC_RELEASE_NOT_AUTHORIZED':return 'SAP user '+cfg.user+' may not release transports on '+system+': the authorization S_TRANSPRT with activity (ACTVT) 43 (release) is missing. Ask SAP Basis. Nothing more was released.';
  case 'RFC_RELEASE_LOCKED':return 'SAP system '+system+' could not release '+(request.taskId||request.transportId||'the transport')+': objects are locked or being edited. Close them in SAP (SE09/SE10) and try again.';
  case 'RFC_RELEASE_PRECONDITIONS':return (request.taskId||request.transportId||'The transport')+' cannot be released on '+system+' yet: it is not modifiable or a task of it is not released.';
  case 'RFC_RELEASE_REJECTED':return 'SAP system '+system+' refused to release '+(request.taskId||request.transportId||'the transport')+'. Check it in SAP (SE09): objects may be inactive, locked or need a check first.';
  case 'RFC_RELEASE_UNCERTAIN':return 'SAP answered, but '+(request.taskId||request.transportId||'the transport')+' still shows as not released on '+system+'. Check it in SAP (SE09).';
  case 'RFC_REQUEST_NOT_FOUND':return 'SAP system '+system+' does not know '+(request.taskId||request.transportId||'this transport')+'.';
  case 'RFC_NOT_AUTHORIZED':if(detail.function==='BAPI_CTREQUEST_RELEASE')return 'SAP user '+cfg.user+' may not release transports on '+system+': the authorization S_TRANSPRT with activity (ACTVT) 43 (release) is missing. Ask SAP Basis.';
  // falls through
  case 'RFC_FUNCTION_NOT_FOUND':return 'Function module '+fn+' not found or not authorized on '+system+' for user '+cfg.user+'. Ask SAP Basis to check the RFC authorizations.';
  case 'RFC_SAP_ERROR':return 'SAP system '+system+' reported an error in '+fn+'. Ask SAP Basis to check the system log.';
  case 'RFC_IMPORT_NOT_IN_QUEUE':return 'The transport is not in the import queue of '+system+'.';
  case 'RFC_IMPORT_EXISTING_HISTORY':return 'The transport already has import history in '+system+'. Check the import log in SAP before importing again.';
  case 'RFC_IMPORT_UNCERTAIN':return 'The import result in '+system+' could not be confirmed. Check the import log in SAP; TD will not import it again automatically.';
  case 'RFC_IMPORT_TARGET_NOT_LOCAL':return 'The import target '+(request.target||'')+' does not match the connection for '+system+'.';
  case 'RFC_QUEUE_ADD_REJECTED':return 'SAP system '+system+' refused to add the transport to its import queue.';
  case 'RFC_QUEUE_ADD_UNCERTAIN':return 'Adding the transport to the import queue of '+system+' could not be confirmed. Check the queue in SAP.';
  case 'SAP_RFC_BRIDGE_FAILURE':return 'The SAP connection program on the TD server did not run. Restart TD Server; if it keeps happening, reinstall it.';
  default:return 'SAP RFC operation on '+system+' at '+where+' failed ('+code+').';
 }
}
function plainError(code,cfg,detail={},request={}){
 return Object.assign(error(502,plainMessage(code,cfg,detail,request)),{code,plain:true,notDispatched:detail.dispatched===false,sapError:{code,system:cfg.sid+'/'+cfg.client,address:address(cfg),user:cfg.user,function:detail.function||''}});
}
async function saveMappings(input,destinationInput=[],landscapeId){
 const cfg=configuration(landscapeId),discovery=await call({operation:'DISCOVER'},{landscapeId});
 if(JSON.stringify(cfg)!==JSON.stringify(configuration(landscapeId)))throw error(409,'Connection changed during discovery.');
 if(input.some(m=>!m||typeof m.key!=='string'||m.key.length>100))throw error(400,'Invalid route selection.');
 const mappings=input.map(m=>({key:m.key,sourceClient:m.sourceClient,targetClient:m.targetClient,isProduction:m.isProduction,allowReturn:m.allowReturn===true}));
 const layout=require('./route-discovery.cjs').landscape(discovery,mappings,cfg.sid,cfg.client);
 const destinations={};
 for(const target of layout.systems){
  if(target===cfg.sid+'/'+cfg.client)continue;
  const [sid,client]=target.split('/'),v=destinationInput.find(d=>d.target===target) || destinationInput.find(d=>d.target.split('/')[0]===sid) || (sid===cfg.sid?cfg:null);
  if(!v||typeof v.host!=='string'||! /^[a-z0-9.-]+$/i.test(v.host)||! /^\d{2}$/.test(v.sysnr)||v.port&&(! /^\d{1,5}$/.test(v.port)||Number(v.port)<1||Number(v.port)>65535))throw error(400,'Confirm the host, system number and optional port for '+target);
  if(cfg.snc&&(!v.sncPartner||typeof v.sncPartner!=='string'))throw error(400,'Confirm the SNC partner for '+target);
  destinations[target]={sid,client,host:v.host,sysnr:v.sysnr,port:v.port||'',sncPartner:v.sncPartner||''};
 }
 store({...cfg,routeMappings:mappings,destinations},landscapeId);
 return layout;
}
const ping=landscapeId=>call({operation:'PING'},{landscapeId});
// Logs on to another SAP system of the landscape with the same RFC user (setup only); SAP must answer as sid/client.
const probe=(system,timeoutMs=15000,landscapeId)=>call({operation:'PING'},{as:{sid:system.sid,client:system.client,host:system.host,sysnr:system.sysnr,port:system.port||'',...(system.sncPartner?{sncPartner:system.sncPartner}:{})},timeoutMs,landscapeId});
// A single landscape logon template; each SID/client still requires a real SAP user
// and approved authorizations. Never create SAP users, change passwords or use TMSADM.
function rfcUserPlan(landscapeId) {
  const cfg=configuration(landscapeId);
  if (!cfg.sid || cfg.kind==='ctms') return null;
  const destinations = [{target:cfg.sid+'/'+cfg.client, host:cfg.host, sysnr:cfg.sysnr},
    ...Object.entries(cfg.destinations||{}).map(([target,value])=>({target, host:value.host, sysnr:value.sysnr}))];
  return {user:cfg.user, destinations, advice:'Ask Basis to provision the same dedicated RFC user in each listed SAP client (SU01 or your approved CUA/identity management process). Assign only the authorized TD roles. TD does not create accounts or modify TMSADM/TMSSUP.'};
}
async function verifyRfcUser(landscapeId, target) {
  const plan=rfcUserPlan(landscapeId), cfg=configuration(landscapeId);
  if (!plan) throw error(409,'Configure an ABAP RFC landscape first.');
  const chosen=plan.destinations.find(item=>item.target===target);
  if (!chosen) throw error(400,'Choose one configured RFC destination.');
  const rows=[];
  for (const item of [chosen]) {
    if (JSON.stringify(configuration(landscapeId))!==JSON.stringify(cfg)) throw error(409,'RFC configuration changed; repeat the verification.');
    try {
      const value=await call({operation:'CAPABILITIES',target:item.target},{landscapeId,timeoutMs:22000});
      rows.push({...item, verified:true, checks:value.checks, pending:value.pending, note:'Read and interface checks only; import and release authorizations require commissioning proof.'});
    } catch (failure) {rows.push({...item, verified:false, note:failure.status?failure.message:'RFC verification failed.'});}
  }
  return {...plan, rows, checkedAt:new Date().toISOString()};
}
module.exports={rfcUserPlan,verifyRfcUser,configuration,publicSettings,save,ping,probe,call,saveMappings,plainMessage,forget,store};
