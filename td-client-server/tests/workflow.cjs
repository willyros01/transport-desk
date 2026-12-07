'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
module.exports=async({admin,requester,client,ca,root,runtime,source,sapPath,until,transportId})=>{
 const role='Transport Approver',forceRoute={id:'return-prd-dev',from:'PRD/300',to:'DEV/100',forceOnly:true,isProduction:false,approvers:[role]};
 process.env.TD_SIM_ROOT=path.join(root,'simulator');const {rpc}=require('../simulator/common.cjs');
 const initial=(await rpc('DEV','LANDSCAPE')).landscape;
 const routes=[...initial.routes,forceRoute];
 await rpc('DEV','SET_LANDSCAPE',{landscape:{systems:initial.systems,routes}});await admin('/api/setup/discover',{});
 let users=(await admin('/api/admin')).users;
 const alice=users.find(u=>u.id==='alice'),manager=users.find(u=>u.id==='manager');
 alice.permissions={'dev-qa':['request'],'qa-prd':['request'],'return-prd-dev':['request']};manager.permissions={'dev-qa':[role],'qa-prd':[role],'return-prd-dev':[role]};
 await admin('/api/admin/users',alice);await admin('/api/admin/users',manager);
 await admin('/api/admin/users',{id:'director',name:'Named Director',email:'director@company.test',authType:'local',enabled:true,admin:false,permissions:{'dev-qa':[role]},password:'An approval fixture phrase 42!',confirmPassword:'An approval fixture phrase 42!'});
 const director=client(ca);await director('/auth/local',{user:'director',password:'An approval fixture phrase 42!'});
 await requester('/auth/local',{user:'alice',password:'A separate requester phrase 42!'});
 await admin('/api/admin/override-token',{token:'Fixture override token with reason 42!'});
 async function commission(approvalRequired){
  for(let step=6;step>2;step--)await admin('/api/setup/wizard',{step,back:true});
  await admin('/api/setup/settings',{mode:sapPath?'sap':'simulation',routes:routes.map(r=>r.id),approvalRequired});
  for(let step=2;step<6;step++)await admin('/api/setup/wizard',{step,confirm:true});
  const checks=await admin('/api/setup/validate',{});assert(checks.checks.every(c=>c.passed),JSON.stringify(checks.checks));await admin('/api/setup/complete',{});
 }
 await commission();
 const {ImapFlow}=require(path.join(source,'server/node_modules/imapflow')),{simpleParser}=require(path.join(source,'server/node_modules/mailparser'));
 const transport=require(path.join(source,'server/node_modules/nodemailer')).createTransport({host:'localhost',port:19465,secure:true,auth:{user:'manager',pass:'review-password'},tls:{ca}});
 async function readManager(predicate){
  const box=new ImapFlow({host:'localhost',port:19993,secure:true,auth:{user:'manager',pass:'review-password'},tls:{ca},logger:false});box.on('error',()=>{});await box.connect();const lock=await box.getMailboxLock('INBOX',{readOnly:true});
  try{for await(const row of box.fetch('1:*',{source:true})){const message=await simpleParser(row.source);if(predicate(message))return message;}}finally{lock.release();await box.logout();}
 }
 async function email(record,verb='Approve',reason=''){
  await until(async()=>(await admin('/api/admin')).messages.some(m=>m.status==='Sent'&&m.to==='manager@company.test'&&m.text.includes(record.reason)),'manager approval email');
  const message=await until(()=>readManager(m=>String(m.text).includes(record.reason)&&String(m.text).includes(verb+': mailto:')),'mail delivered to manager');
  const link=String(message.text).match(new RegExp(verb+': (mailto:[^\\r\\n]+)'))[1],subject=new URL(link).searchParams.get('subject');
  await transport.sendMail({from:'manager@company.test',to:'td@company.test',subject,text:'Reason: '+reason});await admin('/api/admin/check-inbox',{});return subject;
 }
 const recordState=async id=>(await requester('/api/dev')).requests.find(r=>r.id===id);
 async function finish(id,code){await until(async()=>{await admin('/api/run-worker',{});const result=(await requester('/api/dev')).attempts.find(a=>a.requestId===id);if(result){assert.equal(result.code,code);return result;}},'transport result '+id,60000);}
 try{
  const prd=await requester('/api/requests',{routeId:'qa-prd',transportId,reason:'Workflow suite: normal production delivery'},201);await email(prd);await until(async()=>(await recordState(prd.id)).approvals.length===1,'production approval');await finish(prd.id,0);
  await admin('/api/admin/add-queue',{routeId:forceRoute.id,transportId,force:false,reason:'Invalid unforced return'},400);
  await admin('/api/admin/add-queue',{routeId:forceRoute.id,transportId,force:true,reason:''},400);
  await admin('/api/admin/add-queue',{routeId:forceRoute.id,transportId,force:true,reason:'Stage approved rollback to development'});
  await requester('/api/requests',{routeId:forceRoute.id,transportId,reason:'Return without force confirmation'},400);
  const returned=await requester('/api/requests',{routeId:forceRoute.id,transportId,force:true,reason:'Workflow suite: restore the approved version to development'},201);
  await director('/api/override',{id:returned.id,token:'Fixture override token with reason 42!',reason:''},400);
  await director('/api/override',{id:returned.id,token:'wrong',reason:'Emergency restore approved'},403);
  if(process.env.TD_TEST_BROWSER==='1')await require('./browser-override.cjs')({runtime,id:returned.id});
  const overridden=process.env.TD_TEST_BROWSER==='1'?await recordState(returned.id):await director('/api/override',{id:returned.id,token:'Fixture override token with reason 42!',reason:'Named director authorizes the emergency restore'});assert.equal(overridden.override.actorId,'director');assert(overridden.override.reason.includes('Named director'));
  await finish(returned.id,0);
  const audit=JSON.parse(fs.readFileSync(path.join(runtime,'data/queue-changes.json')));assert(audit.some(row=>row.force&&row.actorId==='operator'&&row.status==='Completed'&&row.reason.includes('rollback')));
  const operation=(await requester('/api/dev')).operations.find(o=>o.requestId===returned.id);
  const forcedJob=(await rpc('DEV','STATUS',{target:'DEV/100',operationId:operation.operationId})).job;assert.equal(forcedJob.actorId,'director');assert(forcedJob.reason.includes('Named director'));
  const catalog=(await admin('/api/admin/transports')).catalog;
  async function assign(id){if(!sapPath)await admin('/api/admin/transport-assignment',{transportId:id,creatorId:'operator',requesterId:'alice'});}
  await assign(catalog[1].id);
  const one=await requester('/api/requests',{routeId:'dev-qa',transportId:catalog[1].id,reason:'Workflow suite: one approval from multiple eligible approvers'},201);const replay=await email(one);
  await until(async()=>(await recordState(one.id)).approvals.length===1,'one-of-many approval');await director('/api/approve',{id:one.id,role,decision:'approve',reason:''},403);
  await transport.sendMail({from:'manager@company.test',to:'td@company.test',subject:replay,text:'Reason: replay'});await admin('/api/admin/check-inbox',{});assert.equal((await recordState(one.id)).approvals.length,1);await finish(one.id,4);
  await assign(catalog[2].id);
  const deny=await requester('/api/requests',{routeId:'dev-qa',transportId:catalog[2].id,reason:'Workflow suite: denial reason enforcement'},201);await email(deny,'Deny','');
  await until(()=>readManager(m=>String(m.text).includes('Please resend it with a reason')),'denial reason reminder');assert(!(await recordState(deny.id)).rejection);
  await email(deny,'Deny','Object activation must be corrected first');await until(async()=>Boolean((await recordState(deny.id)).rejection),'denial with reason');
  assert.equal((await recordState(deny.id)).rejection.reason,'Object activation must be corrected first');
  await admin('/api/run-worker',{});assert(!(await requester('/api/dev')).attempts.some(a=>a.requestId===deny.id));
  const withdrawn=await requester('/api/requests',{routeId:'dev-qa',transportId:catalog[2].id,reason:'Workflow suite: request withdrawn before processing'},201);
  await requester('/api/cancel',{id:withdrawn.id,reason:''},400);await director('/api/cancel',{id:withdrawn.id,reason:'Not the requester'},403);
  await requester('/api/cancel',{id:withdrawn.id,reason:'Requester withdraws the change'});assert((await recordState(withdrawn.id)).cancellation);
  await director('/api/override',{id:withdrawn.id,token:'Fixture override token with reason 42!',reason:'Cannot override withdrawal'},409);
  await commission({'dev-qa':false,'qa-prd':true,'return-prd-dev':true});
  const automatic=await requester('/api/requests',{routeId:'dev-qa',transportId:catalog[2].id,reason:'Workflow suite: route explicitly configured without approval'},201);assert.equal(automatic.route.approvers.length,0);await finish(automatic.id,8);
  await commission();
  console.log('PASS real mail one-of-many approval/replay/denial reason; named token override; audited forced PRD-to-DEV return; withdrawal; approval-disabled route; failed-import reporting.');
 }finally{transport.close();}
};
