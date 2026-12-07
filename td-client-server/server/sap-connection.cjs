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
 const fields=Object.fromEntries(['sid','host','sysnr','client','user','jar','nativeDir','sncPartner','sncName','sncLib','gatewayService','programId'].map(k=>[k,clean(k)]));
 fields.sid=fields.sid.toUpperCase();
 fields.connectionType=input.connectionType==='registered'?'registered':'application';
 if(!/^[A-Z][A-Z0-9]{2}$/.test(fields.sid)||!/^[a-z0-9.-]+$/i.test(fields.host)||!/^\d{3}$/.test(fields.client)||(fields.connectionType==='application'&&(!/^\d{2}$/.test(fields.sysnr)||!fields.user||fields.user.length>40))||(fields.connectionType==='registered'&&(!/^[a-zA-Z0-9_]{1,32}$/.test(fields.gatewayService)||!/^[A-Za-z0-9_.-]{1,64}$/.test(fields.programId)))||Object.values(fields).some(v=>/[\x00-\x1f]/.test(v)))throw error(400,'Enter the actual SAP SID, host, two-digit system number, three-digit client and technical user.');
 const previous=configuration(),same=previous.host===fields.host&&previous.sysnr===fields.sysnr&&previous.client===fields.client&&previous.user===fields.user;
 fields.password=typeof input.password==='string'&&input.password?input.password:same?previous.password:'';
 if((fields.connectionType==='application'&&!fields.password)||fields.password.length>256)throw error(400,'Enter the SAP connection password. Blank retains a password only for the same SAP logon.');
 fields.snc=input.snc===true;
 if(fields.connectionType==='registered'&&!fields.snc)throw error(400,'Registered RFC connections require approved SNC identity protection.');
 if(fields.snc&&(!fields.sncPartner||!fields.sncLib))throw error(400,'SNC needs the partner name and SAP cryptographic-library path supplied by Basis.');
 const value=vault.open();value.sapConnection=fields;vault.save(value);return publicSettings();
}
async function call(request){
 require('./sap-contract.cjs').input(request);
 const cfg=configuration();
 if(!cfg.host)throw error(409,'Configure the SAP RFC connection first.');
 const jar=cfg.jar||process.env.TD_JCO_JAR,nativeDir=cfg.nativeDir||process.env.TD_JCO_NATIVE_DIR;
 if(!jar||!fs.existsSync(jar)||!nativeDir||!fs.existsSync(nativeDir)||!fs.statSync(nativeDir).isDirectory())throw error(409,'Install your authorized SAP JCo SDK on the worker and select sapjco3.jar and its matching native-library directory. SAP software is not bundled.');
 const env={...process.env,TD_RFC_OPERATION:request.operation,TD_RFC_REQUEST:request.transportId||'',TD_RFC_TARGET:request.target||'',TD_RFC_OPERATION_ID:request.operationId||'',TD_RFC_FORCE:request.force===true?'X':'',TD_RFC_REASON:request.reason||'',TD_RFC_ACTOR:request.actorId||'',TD_RFC_HOST:cfg.host,TD_RFC_SYSNR:cfg.sysnr,TD_RFC_CLIENT:cfg.client,TD_RFC_USER:cfg.user,TD_RFC_PASSWORD:cfg.password,TD_RFC_CONNECTION_TYPE:cfg.connectionType||'application',TD_RFC_GATEWAY_SERVICE:cfg.gatewayService||'',TD_RFC_PROGRAM_ID:cfg.programId||''};
 if(cfg.snc)Object.assign(env,{TD_RFC_SNC_MODE:'1',TD_RFC_SNC_PARTNERNAME:cfg.sncPartner,TD_RFC_SNC_MYNAME:cfg.sncName,TD_RFC_SNC_LIB:cfg.sncLib,TD_RFC_SNC_QOP:'3'});
 else for(const key of Object.keys(env))if(key.startsWith('TD_RFC_SNC_'))delete env[key];
 try{
  const result=await exec(process.env.TD_JAVA||'java',['-Djava.library.path='+nativeDir,'--class-path',jar,path.join(__dirname,'SapRfcProbe.java')],{env,timeout:25000,windowsHide:true,maxBuffer:8*1024*1024});
  const frames=result.stdout.split(/\r?\n/).filter(line=>line.startsWith('TD_RFC_V1 '));
  if(frames.length!==1)throw error(502,'The SAP bridge did not return one authenticated-system response.');
  const response=JSON.parse(frames[0].slice(10));
  return require('./sap-contract.cjs').decode(response,request,cfg);
 }catch(failure){
  if(failure.status)throw failure;
  const category=String(failure.stderr||'').match(/^RFC_ERROR ([A-Z0-9_]+)$/m)?.[1]||'SAP_RFC_BRIDGE_FAILURE';
  throw error(502,'SAP RFC operation failed ('+category+'). Check the JDK, SDK architecture, credentials, network and SNC settings.');
 }
}
const ping=()=>call({operation:'PING'});
module.exports={configuration,publicSettings,save,ping,call};
