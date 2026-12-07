'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const vault=require('./vault.cjs');
const {error}=require('./model.cjs');
const exec=promisify(execFile);
function configuration(){return vault.open().sapConnection||{};}
function publicSettings(){const value=configuration();const {password,...fields}=value;return {...fields,hasPassword:Boolean(password)};}
function save(input){
 const clean=k=>typeof input[k]==='string'?input[k].trim():'';
 const fields=Object.fromEntries(['sid','host','sysnr','client','user','port','jar','nativeDir','sncPartner','sncName','sncLib','gatewayService','programId'].map(k=>[k,clean(k)]));
 fields.sid=fields.sid.toUpperCase();
 if(fields.port&&(!/^\d{1,5}$/.test(fields.port)||Number(fields.port)<1||Number(fields.port)>65535))throw error(400,'Invalid RFC TCP port.');
 if(input.connectionType&&input.connectionType!=='application')throw error(400,'Only direct application-server RFC is supported.');
 fields.connectionType='application';
 if(!/^[A-Z][A-Z0-9]{2}$/.test(fields.sid)||!/^[a-z0-9.-]+$/i.test(fields.host)||!/^\d{3}$/.test(fields.client)||(fields.connectionType==='application'&&(!/^\d{2}$/.test(fields.sysnr)||!fields.user||fields.user.length>40))||(fields.connectionType==='registered'&&(!/^[a-zA-Z0-9_]{1,32}$/.test(fields.gatewayService)||!/^[A-Za-z0-9_.-]{1,64}$/.test(fields.programId)))||Object.values(fields).some(v=>/[\x00-\x1f]/.test(v)))throw error(400,'Enter the actual SAP SID, host, two-digit system number, three-digit client and technical user.');
 const previous=configuration(),same=previous.host===fields.host&&previous.sysnr===fields.sysnr&&previous.client===fields.client&&previous.user===fields.user;
 fields.password=typeof input.password==='string'&&input.password?input.password:same?previous.password:'';
 if((fields.connectionType==='application'&&!fields.password)||fields.password.length>256)throw error(400,'Enter the SAP connection password. Blank retains a password only for the same SAP logon.');
 fields.snc=input.snc===true;
 if(fields.connectionType==='registered'&&!fields.snc)throw error(400,'Registered RFC connections require approved SNC identity protection.');
 if(fields.snc&&(!fields.sncPartner||!fields.sncLib))throw error(400,'SNC needs the partner name and SAP cryptographic-library path supplied by Basis.');
 if(same&&previous.sid===fields.sid&&previous.port===fields.port){fields.routeMappings=previous.routeMappings||[];fields.destinations=previous.destinations||{};}
 const value=vault.open();value.sapConnection=fields;vault.save(value);return publicSettings();
}
async function call(request){
 if(request.operation==='LANDSCAPE'){
  const cfg=configuration();
  return {landscape:require('./route-discovery.cjs').landscape(await call({operation:'DISCOVER'}),cfg.routeMappings,cfg.sid,cfg.client)};
 }
 require('./sap-contract.cjs').input(request);
 let cfg=configuration();
 if(request.target&&['IMPORT','LOG','QUEUE','CAPABILITIES','ADD_QUEUE'].includes(request.operation)&&request.target!==cfg.sid+'/'+cfg.client){
  const dest=cfg.destinations?.[request.target];
  if(!dest)throw error(409,'Confirm the RFC destination for '+request.target+' in the setup wizard.');
  cfg={...cfg,...dest};
 }
 if(!cfg.host)throw error(409,'Configure the SAP RFC connection first.');
 if(cfg.connectionType!=='application')throw error(409,'Configure a direct SAP application-server RFC destination.');
 const env={...process.env,TD_RFC_CONFIG:JSON.stringify(cfg),TD_RFC_CALL:JSON.stringify(request)};
 try{
  const result=await exec(process.env.TD_PYTHON||'python3',[path.join(__dirname,'rfc-runtime.py')],{env,timeout:request.operation==='IMPORT'?3660000:25000,windowsHide:true,maxBuffer:8*1024*1024});
  const frames=result.stdout.split(/\r?\n/).filter(line=>line.startsWith('TD_RFC_V1 '));
  if(frames.length!==1)throw error(502,'The SAP bridge did not return one authenticated-system response.');
  const response=JSON.parse(frames[0].slice(10));
  return require('./sap-contract.cjs').decode(response,request,cfg);
 }catch(failure){
  if(failure.status)throw failure;
  const category=String(failure.stderr||'').match(/^RFC_ERROR ([A-Z0-9_]+)$/m)?.[1]||'SAP_RFC_BRIDGE_FAILURE';
  throw error(502,'SAP RFC operation failed ('+category+'). Check the RFC runtime, credentials, network and SNC settings.');
 }
}
async function saveMappings(input,destinationInput=[]){
 const cfg=configuration(),discovery=await call({operation:'DISCOVER'});
 if(JSON.stringify(cfg)!==JSON.stringify(configuration()))throw error(409,'Connection changed during discovery.');
 if(input.some(m=>!m||typeof m.key!=='string'||m.key.length>100))throw error(400,'Invalid route selection.');
 const mappings=input.map(m=>({key:m.key,sourceClient:m.sourceClient,targetClient:m.targetClient,isProduction:m.isProduction,allowReturn:m.allowReturn===true}));
 const layout=require('./route-discovery.cjs').landscape(discovery,mappings,cfg.sid,cfg.client);
 const destinations={};
 for(const target of layout.systems){
  if(target===cfg.sid+'/'+cfg.client)continue;
  const [sid,client]=target.split('/'),v=destinationInput.find(d=>d.target===target);
  if(!v||typeof v.host!=='string'||! /^[a-z0-9.-]+$/i.test(v.host)||! /^\d{2}$/.test(v.sysnr)||v.port&&(! /^\d{1,5}$/.test(v.port)||Number(v.port)<1||Number(v.port)>65535))throw error(400,'Confirm the host, system number and optional port for '+target);
  if(cfg.snc&&(!v.sncPartner||typeof v.sncPartner!=='string'))throw error(400,'Confirm the SNC partner for '+target);
  destinations[target]={sid,client,host:v.host,sysnr:v.sysnr,port:v.port||'',sncPartner:v.sncPartner||''};
 }
 const value=vault.open();value.sapConnection={...cfg,routeMappings:mappings,destinations};vault.save(value);
 return layout;
}
const ping=()=>call({operation:'PING'});
module.exports={configuration,publicSettings,save,ping,call,saveMappings};
