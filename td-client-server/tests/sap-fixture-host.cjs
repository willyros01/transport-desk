'use strict';
// Runs only inside the JCo method-contract fixture. Transport operations go to the independently running
// DEV/QAS/PRD TLS simulator. This tests the application's SAP adapter path, NOT SAP RFC wire compatibility.
const path=require('node:path');
const common=require(path.join(process.env.TD_TEST_PRODUCT_ROOT,'simulator/common.cjs'));
const [operation,transportId,target,operationId,forced,reason,actorId]=process.argv.slice(2);
function encode(value){
 if(Array.isArray(value))return value.map(encode);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key.replace(/[A-Z]/g,c=>'_'+c).toUpperCase(),encode(item)]));
 if(typeof value==='boolean')return value?'X':'';
 return value;
}
(async()=>{
 const entry=Object.values(common.domain().systems).find(s=>s.role==='DEV').sid;
 const call=(op,values={})=>common.rpc(entry,op,values);
 let response;
 if(operation==='PING'){response=await call('PING');}
 else if(operation==='CAPABILITIES'){
  await call('PING');response={ready:true,sapBasis:'FIXTURE',gatewayVersion:'contract-fixture',operations:['LANDSCAPE','CATALOG','DETAIL','QUEUE','IMPORT','STATUS','LOG','RELEASE','ADD_QUEUE']};
 }else if(operation==='DETAIL'){
  const {requests}=await call('CATALOG');response={request:requests.find(r=>r.id===transportId)};
 }else{
  let from; if(operation==='ADD_QUEUE'){const {landscape}=await call('LANDSCAPE');from=landscape.routes.find(r=>r.to===target&&Boolean(r.forceOnly)===(forced==='X'))?.from;}
  response=await call(operation,{...(from?{from}:{}),...(transportId?{transportId}:{}),...(target?{target}:{}),...(operationId?{operationId}:{}),force:forced==='X',reason,actorId});
  if(response.job){response.job.completionVerified=response.job.status==='Completed';}
 }
 process.stdout.write(JSON.stringify({PROTOCOL:'TD_SAP_RFC_1',SCHEMA:1,OK:'X',...encode(response)}));
})().catch(error=>{
 process.stdout.write(JSON.stringify({PROTOCOL:'TD_SAP_RFC_1',SCHEMA:1,OK:'',ERROR_CODE:error.code||'SAP_FIXTURE_ERROR',ERROR_TEXT:error.message}));
 if(operation==='PING')process.exitCode=2;
});
