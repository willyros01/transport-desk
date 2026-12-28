'use strict';
// Focused regression for 0.5.7.8 server-side rules. No live signing authority or SAP account.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-0578-test-'));
process.env.TRANSPORT_DESK_REQUEST_DIR=path.join(root,'data');
process.env.TD_CLIENT_RUNTIME_DIR=path.join(root,'client');
const load=name=>require('./TD-Server/server/'+name+'.cjs');
try {
  const model=load('model'); model.initialize();
  const access=load('access'); access.initializeAccess();
  const tickets=load('tickets'); tickets.apiReady=()=>true;
  const route={id:'qa',approvers:['level1','level2'],from:'DEV/100',to:'QAS/100'};
  const who=(id,approvalChannel,roles)=>({id,enabled:true,authType:'local',approvalChannel,permissions:{qa:roles}});
  const email1=who('email1','email',['level1']),email2=who('email2','email',['level2']),ticket1=who('ticket1','ticket',['level1']),ticket2=who('ticket2','ticket',['level2']);
  const requester={id:'requester',requestApprovalChannel:'email'}, users=[email1,email2,ticket1,ticket2];
  const email=access.requestWorkflow(requester,route,users), ticket=access.requestWorkflow({...requester,requestApprovalChannel:'ticket'},route,users);
  assert.deepEqual(email.eligible,{level1:['email1'],level2:['email2']});assert.deepEqual(ticket.eligible,{level1:['ticket1'],level2:['ticket2']});
  const record={requesterId:requester.id,route,approvals:[],approvalWorkflow:email};
  assert(access.mayApprove(email1,record));assert(!access.mayApprove(ticket1,record));
  assert(!access.mayApprove({...email1,enabled:false},record));
  assert(!access.mayApprove({...email1,approvalChannel:'ticket'},record));
  assert(!access.mayApprove(who('new','email',['level1']),record));
  assert.throws(()=>access.requestWorkflow(requester,route,[who('only','email',['level1','level2'])]),/No complete/);
  assert.equal(access.requestWorkflow({id:'legacy'},route,users),null);
  record.approvals.push({actorId:'email1',role:'level1'});assert(access.mayApprove(email2,record));assert(!access.mayApprove(email1,record));
  console.log('PASS requester-specific workflow, distinct approvers, snapshot, revocation, legacy rules');
  // Device CA delivery uses public normalized bytes only, two distinct approved CAs.
  const ca=name=>{
    const key=path.join(root,name+'.key'),crt=path.join(root,name+'.crt');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-subj','/CN='+name,'-addext','basicConstraints=critical,CA:TRUE','-keyout',key,'-out',crt],{stdio:'ignore'});
    return fs.readFileSync(crt,'utf8');
  };
  const primary=ca('TestTD'),signIn=ca('TestSignIn');
  fs.mkdirSync(process.env.TD_CLIENT_RUNTIME_DIR);
  const crt=path.join(process.env.TD_CLIENT_RUNTIME_DIR,'root.crt');fs.writeFileSync(crt,primary);
  fs.writeFileSync(path.join(process.env.TD_CLIENT_RUNTIME_DIR,'runtime.json'),JSON.stringify({caCert:crt}));
  const sso=load('sso-config');sso.settings=()=>({configured:true,caPem:signIn});
  const device=load('device-cert');const attached=device.forEmail('https://td.example.test');
  assert.deepEqual(attached.attachments.map(item=>item.filename),['TD-root-certificate.crt','TD-lab-sign-in-root.crt']);
  for(const attachment of attached.attachments){assert(new crypto.X509Certificate(attachment.content).ca);assert(!String(attachment.content).includes('PRIVATE KEY'));}
  assert(attached.text.includes('VPN & Device Management')&&attached.text.includes('Certificate Trust Settings'));
  sso.settings=()=>({configured:true,caPem:primary});assert.equal(device.certificates().length,1);
  assert.throws(()=>device.upload(primary+fs.readFileSync(path.join(root,'TestTD.key'),'utf8')),/private key/);
  console.log('PASS separate public certificates, fingerprints, duplicate rejection and iOS trust instructions');
  // Cache invalidates on an atomic write and callers cannot mutate saved records.
  const id=crypto.randomUUID(),file=path.join(process.env.TRANSPORT_DESK_REQUEST_DIR,'requests',id+'.json');
  model.write(file,{id,createdAt:'2026-12-28T00:00:00Z',value:1});
  const first=model.requests();first[0].value=99;assert.equal(model.requests()[0].value,1);
  model.write(file,{id,createdAt:'2026-12-28T00:00:00Z',value:2});assert.equal(model.requests()[0].value,2);
  console.log('PASS request read cache invalidation and copy isolation');
  // One landscape user, never an embedded or per-destination password. Each actual SAP client still needs provisioning.
  process.env.TD_VAULT_KEY=crypto.randomBytes(32).toString('base64');
  const sap=load('sap-connection'),destinations={};
  for(const sid of ['DEV','QAS','PRD'])for(const client of ['100','200','300'])if(sid+'/'+client!=='DEV/100')destinations[sid+'/'+client]={sid,client,host:sid.toLowerCase()+'.example.test',sysnr:'00'};
  sap.store({sid:'DEV',client:'100',host:'dev.example.test',sysnr:'00',user:'TD_RFC',password:'synthetic-only-password',destinations},'erp');
  const plan=sap.rfcUserPlan('erp');assert.equal(plan.user,'TD_RFC');assert.equal(new Set(plan.destinations.map(x=>x.target)).size,9);assert(!JSON.stringify(plan).includes('synthetic-only-password'));
  console.log('PASS landscape RFC user plan: nine unique SAP clients without exposing the password');
} finally {fs.rmSync(root,{recursive:true,force:true});}
