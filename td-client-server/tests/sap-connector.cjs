'use strict';
// This fixture exercises the real Java process and JCo method contract. It is not a SAP RFC wire test.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process'),{randomUUID}=require('node:crypto');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-sap-connector-'));
process.env.TRANSPORT_DESK_REQUEST_DIR=path.join(root,'data');fs.mkdirSync(process.env.TRANSPORT_DESK_REQUEST_DIR,{mode:0o700});
const connection=require('../server/sap-connection.cjs'),contract=require('../server/sap-contract.cjs');
(async()=>{
 try{
  const fixture=path.join(__dirname,'jco-fixture'),classes=path.join(root,'classes');fs.mkdirSync(classes);
  execFileSync('java',[path.join(fixture,'Compile.java'),fixture,classes],{stdio:'pipe'});
  process.env.TD_TEST_REPLY=path.join(root,'reply.json');process.env.TD_TEST_CAPTURE=path.join(root,'capture.txt');
  connection.save({sid:'DEV',host:'localhost',sysnr:'00',client:'100',user:'Z_TD_RFC',password:'fixture only secret',jar:classes,nativeDir:classes});
  assert.equal((await connection.ping()).pingVerified,true);
  const reply=value=>fs.writeFileSync(process.env.TD_TEST_REPLY,JSON.stringify({PROTOCOL:'TD_SAP_RFC_1',SCHEMA:1,OK:'X',...value}));
  reply({READY:'X',SAP_BASIS:'750',GATEWAY_VERSION:'1',OPERATIONS:['LANDSCAPE','CATALOG','DETAIL','QUEUE','IMPORT','STATUS','LOG','RELEASE','ADD_QUEUE']});
  assert.equal((await connection.call({operation:'CAPABILITIES'})).ready,true);
  const operationId=randomUUID(),call={operation:'IMPORT',transportId:'DEVK900001',target:'QAS/200',operationId,actorId:'named-user',reason:'Approved normal import'};
  const job={OPERATION_ID:operationId,TRANSPORT_ID:call.transportId,TARGET:call.target,STATUS:'Running',STEPS:[]};reply({JOB:job});
  assert.equal((await connection.call(call)).job.operationId,operationId);
  const captured=fs.readFileSync(process.env.TD_TEST_CAPTURE,'utf8');assert(captured.includes('IV_OPERATION=IMPORT'));assert(captured.includes('IV_REQUEST=DEVK900001'));assert(!captured.includes('fixture only secret'));
  const status={operation:'STATUS',target:call.target,operationId};
  reply({JOB:{...job,STATUS:'Completed',CODE:0,COMPLETION_VERIFIED:''}});await assert.rejects(connection.call(status),/verified final import/);
  reply({JOB:{...job,STATUS:'Completed',CODE:12,COMPLETION_VERIFIED:'X'}});assert.equal((await connection.call(status)).job.code,12);
  reply({JOB:{...job,OPERATION_ID:randomUUID()}});await assert.rejects(connection.call(status),/persisted operation/);
  reply({OK:'',ERROR_CODE:'RFC_NOT_AUTHORIZED',ERROR_TEXT:'No target import authorization.'});await assert.rejects(connection.call(call),/No target import authorization/);
  process.env.TD_TEST_SID='PRD';await assert.rejects(connection.ping(),/configured entry point/);delete process.env.TD_TEST_SID;
  assert.throws(()=>contract.input({...call,force:true,reason:''}),/reason/);
  assert.throws(()=>contract.input({...call,operationId:'invalid'}),/persistent import operation/);
  reply({LANDSCAPE:{ENTRY:'DEV',SYSTEMS:['DEV/100','QAS/200'],ROUTES:[{ID:'dev-qa',FROM:'DEV/100',TO:'QAS/200',APPROVERS:['Transport Approver']}]}});
  assert.equal((await connection.call({operation:'LANDSCAPE'})).landscape.routes[0].to,'QAS/200');
  console.log('PASS Java/JCo method-contract fixture, actual child-process bridge, SID/client identity checks, operation matching, force validation, final-result proof and preserved SAP errors. No SAP SDK or SAP RFC wire session was used.');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
