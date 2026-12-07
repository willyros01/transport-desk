'use strict';
// Simulation only. The same ABAP source is carried as data; Node models its installation,
// rather than claiming to execute ABAP or produce SAP-native CTS binary files.
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {domain,rpc}=require('./common.cjs'),area=require('./transport-area.cjs');
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function contents(){
 const dir=path.join(__dirname,'../sap/src');
 const files=Object.fromEntries(fs.readdirSync(dir).sort().map(name=>[name,fs.readFileSync(path.join(dir,name),'utf8')]));
 const groups=[['TABL','ZTD_ROUTE'],['TABL','ZTD_STORE'],['DTEL','ZTD_SID'],['AUTH','ZTD_SID'],['SUSC','ZTD'],['SUSO','Z_TD_ACT'],['CLAS','ZCX_TD_ERROR'],['CLAS','ZCL_TD_JSON'],['CLAS','ZCL_TD_GATEWAY'],['FUGR','ZTD_API'],['PROG','ZTD_IMPORT'],['PROG','ZTD_SETUP']];
 const objects=groups.map(([objectType,name])=>({programId:'R3TR',objectType,name,simulatedPayload:{simulationOnly:true,sourceFiles:Object.fromEntries(Object.entries(files).filter(([file])=>file.startsWith(name.toLowerCase()+'.')&&file.includes('.'+objectType.toLowerCase()+'.')))}}));
 return {objects,version:digest(files)};
}
function desired(){
 const {objects,version}=contents();const cfg=area.readLandscape();
 const rows=cfg.routes.map(r=>({routeId:r.id,from:r.from,to:r.to,approvers:r.approvers,production:r.isProduction===true,forceOnly:r.forceOnly===true}));
 return {objects,version,policyVersion:digest({version,rows,role:'Z_TD_RFC-v1'}),rows};
}
function gatewayStatus(state){
 const want=desired(),installed=Object.values(state.repository||{});
 const code=installed.find(o=>o.objectType==='FUGR'&&o.name==='ZTD_API'&&o.simulatedPayload?.gatewayVersion===want.version);
 const role=installed.find(o=>o.objectType==='ACGR'&&o.name==='Z_TD_RFC'&&o.simulatedPayload?.policyVersion===want.policyVersion);
 const policy=installed.find(o=>o.objectType==='TABU'&&o.name==='ZTD_ROUTE'&&o.simulatedPayload?.policyVersion===want.policyVersion);
 return {ready:Boolean(code&&policy&&role),simulationOnly:true,codeTransport:code?.transportId||null,configurationTransport:policy?.transportId||null,version:want.version};
}
function releaseInDev(state){
 const want=desired(),sid=state.sid,now=new Date().toISOString();
 function record(kind,version,objects,dependencies=[]){
  const old=state.requests.find(r=>r.deploymentKind===kind&&r.deploymentVersion===version);
  if(old)return old;
  const used=new Set(state.requests.flatMap(r=>[r.id,...r.tasks.map(t=>t.id)]));
  const next=()=>{for(let n=800000;n<900000;n++){const id=sid+'K'+n;if(!used.has(id)){used.add(id);return id;}}throw new Error('Deployment transport number range exhausted');};
  const r={id:next(),sourceSid:sid,sourceClient:state.client,type:kind==='gateway-code'?'Workbench':'Customizing',description:kind==='gateway-code'?'TD simulated ABAP gateway installation':'TD simulated gateway route configuration',deploymentKind:kind,deploymentVersion:version,creatorId:null,requesterId:null,createdAt:now,releasedAt:now,status:'Released',targetLayer:kind==='gateway-code'?'ZDEV':null,tasks:[{id:next(),status:'Released',creatorId:null,description:'Simulated deployment task'}],objects,dependencies,simulationReturnCode:0};
  state.requests.push(r);return r;
 }
 const code=record('gateway-code',want.version,want.objects.map(o=>({...o,simulatedPayload:{...o.simulatedPayload,gatewayVersion:want.version}})));
 const policy=record('gateway-config',want.policyVersion,[{programId:'R3TR',objectType:'TABU',name:'ZTD_ROUTE',keys:['TD_GATEWAY_POLICY'],simulatedPayload:{simulationOnly:true,policyVersion:want.policyVersion,rows:want.rows}},{programId:'R3TR',objectType:'ACGR',name:'Z_TD_RFC',simulatedPayload:{simulationOnly:true,policyVersion:want.policyVersion,authorizationObjects:['S_RFC','Z_TD_ACT'],targets:[...new Set(want.rows.flatMap(r=>[r.from.split('/')[0],r.to.split('/')[0]]))],credentialsIncluded:false}}],[code.id]);
 for(const r of [code,policy]){
  area.exportRequest(r);
  state.repository ||= {};
  for(const o of r.objects){const key=[o.programId,o.objectType,o.name,...(o.keys||[])].join(':');state.repository[key]={...o,transportId:r.id,importedAt:now,client:o.objectType==='TABU'?state.client:null};}
 }
 return {code:code.id,configuration:policy.id};
}
let inFlight;
async function deploy(){
 if(inFlight)return inFlight;
 inFlight=(async()=>{
 const systems=Object.values(domain().systems),dev=systems.find(s=>s.role==='DEV');
 if(!dev)throw new Error('Start the simulated DEV instance first.');
 const ids=await rpc(dev.sid,'PREPARE_GATEWAY_TRANSPORTS',{},10000);
 const layout=area.readLandscape(),seen=new Set([dev.sid+'/100']),results=[{sid:dev.sid,...await rpc(dev.sid,'GATEWAY_STATUS')}];
 const pending=[...layout.routes.filter(r=>!r.forceOnly)];
 while(pending.length){
  const i=pending.findIndex(r=>seen.has(r.from));if(i<0)break;
  const route=pending.splice(i,1)[0],target=route.to.split('/')[0],source=route.from.split('/')[0];
  if(seen.has(route.to))continue;
  for(const id of [ids.code,ids.configuration]){
   const added=await rpc(target,'ADD_QUEUE',{transportId:id,from:route.from});
   if(added.alreadyImported)continue;
   const operationId=randomUUID();
   await rpc(target,'IMPORT',{transportId:id,operationId});
   let done=false;
   for(let n=0;n<100;n++){const {job}=await rpc(target,'STATUS',{operationId});if(job.status==='Completed'){if(job.code>=8)throw new Error('Gateway transport import failed: '+id);done=true;break;}await new Promise(r=>setTimeout(r,100));}
   if(!done)throw new Error('Gateway transport import timed out: '+id);
  }
  const status=await rpc(target,'GATEWAY_STATUS');if(!status.ready)throw new Error('Gateway installation is not verified on '+target);
  results.push({sid:target,...status});seen.add(route.to);
 }
 if(systems.some(s=>!results.some(r=>r.sid===s.sid)))throw new Error('Every simulated instance must be reachable through the configured normal deployment routes.');
 return {simulationOnly:true,transports:ids,systems:results};
 })();
 try{return await inFlight;}finally{inFlight=null;}
}
module.exports={deploy,releaseInDev,gatewayStatus};
