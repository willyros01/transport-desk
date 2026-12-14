'use strict';
// Run as a separate Node process. Isolated store, real MIME parser, no external mail or SAP.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'td-fix-'));
process.env.TRANSPORT_DESK_REQUEST_DIR = root;
process.on('exit',()=>fs.rmSync(root,{recursive:true,force:true}));
const serverRoot = process.env.TD_INSTALLED_SERVER ? path.join(process.env.TD_INSTALLED_SERVER,'application/server') : path.join(__dirname,'TD-Server/server');
const load = require('node:module').createRequire(path.join(serverRoot,'server.cjs'));
const model = load('./model.cjs'), access = load('./access.cjs');
model.initialize(); access.initializeAccess();
const route = {id:'qa',from:'DEV/100',to:'QAS/200',approvers:['Transport Approver']};
model.landscape.routes.push(route);
const out = [], flush = () => new Promise(resolve=>setImmediate(resolve));
let active = true;
const config = load('./mail-config.cjs');
config.createMailConfig = () => ({connection:()=>({from:'td@example.test',replyTo:'td@example.test',smtp:{secure:true},gatewayToken:'fixture'})});
load('nodemailer').createTransport = () => ({sendMail:async m=>out.push(m)});
const mail = load('./mail.cjs').createMail('local',{isOperational:()=>active});
const commission = load('./commission.cjs').createCommission({mail,backend:{mode:'sap'}});
const people = load('./people.cjs').createPeople({commission:{...commission,watch:()=>{},routeEnabled:()=>true},mail});
const saveRoutes = () => model.write(path.join(root,'commissioning.json'),{wizardVersion:2,wizardStep:1,settings:{routes:model.landscape.routes.map(r=>r.id)}});
const get = id => access.accounts().find(u=>u.id===id);
(async()=>{
  saveRoutes();
  const password = 'Example!19823Test';
  const admin = await access.saveUser({id:'ADMIN',name:'Administrator',admin:true,enabled:true,email:'admin@example.test',authType:'local',password},null,{bootstrap:true});
  const auth = await load('./auth.cjs').createAuth('https://localhost',access.accounts);
  const req = {headers:{},socket:{}};
  await auth.loginLocal(req,{appendHeader:(k,v)=>{if(v.startsWith('td_session='))req.headers.cookie=v.split(';')[0]}},{user:'ADMIN',password});
  await people.add({role:'approver-email',email:'eva@example.test'},admin);
  assert(auth.session(req));
  await people.add({role:'requester',login:'ADMIN',email:admin.email},admin);
  auth.followRoleChange(req,admin);
  assert(auth.session(req).user.permissions.qa.includes('request'));
  await people.add({role:'mover',login:'MOVER',email:'mover@example.test'},get('ADMIN'));
  assert(commission.peopleChecks().people.passed);
  model.landscape.routes.push({...route,id:'return',from:route.to,to:route.from,forceOnly:true});
  saveRoutes();
  assert(!commission.peopleChecks().people.passed);
  for(const id of people.list(admin).missingRoutes) await people.extend({id},get('ADMIN'));
  assert(commission.peopleChecks().people.passed);
  console.log('PASS admin session, repeated People actions and independent forced-return coverage');
  const id = require('node:crypto').randomUUID(), now = new Date().toISOString();
  model.write(path.join(root,'requests',id+'.json'),{id,route,transportId:'DEVK900001',requesterName:'Admin',requesterId:'ADMIN',createdAt:now,runAt:now,reason:'Regression',approvals:[]});
  mail.tick(); await flush();
  const invitation = out.find(m=>m.subject.includes('TD-REPLY'));
  assert(invitation);
  const reply = (sender,body) => mail.receiveGateway(Buffer.from(['From: '+sender,'Subject: Re: '+invitation.subject,'Content-Type: text/plain; charset=utf-8','',body].join('\r\n')),Buffer.from('Bearer fixture'));
  const decisions = ()=>model.getRequest(id).record.approvals;
  await reply('wrong@example.test','APPROVE');
  await reply(invitation.to,'DENY');
  await flush();
  assert(!model.getRequest(id).record.rejection);
  active=false;
  await reply(invitation.to,'APPROVE - Good\r\n\r\nSent from my iPad');
  assert.equal(decisions().length,0);
  active=true; mail.tick(); await flush();
  assert.equal(decisions()[0].reason,'Good');
  await reply(invitation.to,'APPROVE');
  assert.equal(decisions().length,1);
  console.log('PASS MIME reply, sender, denial reason, pause/resume and replay');
  const file=path.join(root,'dummy-tms.json'),state=model.read(file);
  state.attempts.push({requestId:id,code:8,at:now});
  model.write(file,state);
  mail.tick();await flush();mail.tick();await flush();
  for(const to of ['mover@example.test',invitation.to,admin.email])
    assert.equal(out.filter(m=>m.to===to && m.subject.endsWith('— result')).length,1,to);
  mail.options(admin,{locks:false});
  assert.equal(mail.notifyAdmins({key:'lock:test',subject:'test',text:'test'}).queued.length,0);
  model.write(path.join(root,'approval-mail/admin-alerts/summary-day.json'),{day:'previous'});
  mail.tick();await flush();mail.tick();await flush();
  assert.equal(out.filter(m=>m.subject.includes('email activity')).length,2);
  load('./identities.cjs').setPassword('ADMIN','Different!12478');
  assert(!auth.session(req));
  console.log('PASS failure mail, preferences and daily deduplication');
  const batch=require('node:crypto').randomUUID(),ids=[];
  const transports = ['DEVK900101','DEVK900102','DEVK900103','DEVK900104','DEVK900105'];
  for(const transportId of transports){
    const id=require('node:crypto').randomUUID();ids.push(id);
    model.write(path.join(root,'requests',id+'.json'),{id,requestBatch:batch,route,transportId,requesterName:'Admin',requesterId:'ADMIN',createdAt:now,runAt:now,reason:'Batch',approvals:[]});
  }
  mail.tick();await flush();await flush();
  const grouped=out.filter(m=>m.to===invitation.to&&m.subject.startsWith('Review 5'));
  assert.equal(grouped.length,1);
  assert.match(grouped[0].html, /<a style="[^"]*background:#0064d9;color:#fff" href="[^"]+">Review transports<\/a>/);
  assert(!grouped[0].html.includes('mailto:'));
  const reviewTicket = grouped[0].text.match(/\/api\/batch-review#([a-f0-9.]+)/)[1];
  assert.throws(() => mail.batchReview({ticket:reviewTicket},admin), {status:403});
  assert.throws(() => mail.batchReview({ticket:reviewTicket.slice(0,-1)},null), {status:403});
  assert.equal(mail.batchReview({ticket:reviewTicket},null).items.length,5);
  assert.throws(() => mail.batchReview({ticket:reviewTicket, decisions:[]},null,true),{status:400});
  const submissions = out.filter(m=>m.to===admin.email && m.subject==='Transport Desk received 5 requests');
  assert.equal(submissions.length,1);
  assert(transports.every(id=>submissions[0].text.includes(id)));
  const decisionText = 'DEVK900101 approved\r\nDEVK900102 rejected: wrong release\r\nDEVK900105 reject\r\n> DEVK900102 APPROVE';
  const act = async (sender, body) => {
    await mail.receiveGateway(Buffer.from(['From: '+sender,'Subject: Re: '+grouped[0].subject,
      'Content-Type: text/plain; charset=utf-8','',body].join('\r\n')),Buffer.from('Bearer fixture'));
  };
  await act('intruder@example.test',decisionText);
  await act(invitation.to,'TD batch reply template\r\n'+decisionText);
  assert(ids.every(id=>!model.getRequest(id).record.approvals.length && !model.getRequest(id).record.rejection));
  active=false;
  await act(invitation.to,decisionText);
  assert(ids.every(id=>!model.getRequest(id).record.approvals.length && !model.getRequest(id).record.rejection));
  active=true; mail.tick(); await flush(); await flush();
  await act(invitation.to,decisionText); await flush(); await flush();
  const receipts = out.filter(m=>m.to===invitation.to && m.subject==='Transport Desk: batch decisions recorded');
  assert.equal(receipts.length,1);
  assert(receipts[0].text.includes('DEVK900101 — Approved') && receipts[0].text.includes('DEVK900102 — Rejected'));
  assert.match(receipts[0].text,/DEVK900105 — Still pending\. REJECT requires a reason\./);
  for (let attempt = 0; attempt < 2; attempt++) {
    await act(invitation.to,'DEVK900105 reject'); await flush(); await flush();
  }
  const errors = out.filter(m=>m.to===invitation.to && m.subject==='Transport Desk: batch reply needs correction');
  assert.equal(errors.length,1);
  assert.match(errors[0].text,/DEVK900105 — Still pending\. REJECT requires a reason\./);
  const decisionNotices = () => out.filter(m=>m.to===admin.email &&
    (m.subject === 'Transport Desk: batch approval results' || transports.some(id=>m.subject.includes(id))));
  assert.equal(decisionNotices().length,0,'a partial reply must not send individual or interim requester decision emails');
  const decisionsMade=ids.map(id=>model.getRequest(id).record);
  assert.equal(decisionsMade.filter(r=>r.approvals.length===1).length,1);
  assert.equal(decisionsMade.filter(r=>r.rejection?.reason==='wrong release').length,1);
  const approver = access.accounts().find(user=>user.email===invitation.to);
  for (const id of ids.slice(2,4)) {
    // These records represent legacy individual email links or decisions entered at different times.
    model.decide(id, route.approvers[0], approver, 'approve', 'email');
    mail.tick(); await flush(); await flush();
    assert.equal(decisionNotices().length,0,'an individual decision on a batch member must not send a requester email');
  }
  const last = 'DEVK900105 Approved.';
  await act(invitation.to,last); await flush(); await flush();
  await act(invitation.to,last); await flush(); await flush();
  const updates = decisionNotices();
  assert.equal(updates.length,1);
  assert.equal(updates[0].subject,'Transport Desk: batch approval results');
  assert(transports.every(id=>updates[0].text.includes(id)));
  assert.match(updates[0].text,/DEVK900102 .* — Rejected\. Reason: wrong release/);
  const webBatch = require('node:crypto').randomUUID();
  const webIds = ['DEVK901201','DEVK901202','DEVK901203','DEVK901204'];
  for (const transportId of webIds) {
    const id = require('node:crypto').randomUUID();
    model.write(path.join(root,'requests',id+'.json'),{id,requestBatch:webBatch,route,transportId,
      requesterName:'Admin',requesterId:'ADMIN',createdAt:now,runAt:now,reason:'Review',approvals:[]});
  }
  mail.tick(); await flush(); await flush();
  const invite = out.find(m=>m.to===invitation.to && m.subject.startsWith('Review 4'));
  const ticket = invite.text.match(/\/api\/batch-review#([a-f0-9.]+)/)[1];
  const choices = mail.batchReview({ticket},null).items.map((item,index) =>
    ({label:item.label, verb:index===1?'REJECT':'APPROVE', reason:''}));
  assert.throws(() => mail.batchReview({ticket,decisions:choices},null,true),{status:400});
  assert.equal(mail.batchReview({ticket},null).items.length,4);
  choices[1].reason='Wrong release';
  const submission = mail.batchReview({ticket,decisions:choices},null,true);
  assert.equal(submission.results.filter(row=>row.decision==='Approved').length,3);
  assert.equal(submission.results.filter(row=>row.decision==='Rejected').length,1);
  assert.deepEqual(mail.batchReview({ticket,decisions:choices},null,true),submission);
  await flush(); await flush();
  const webNotices = out.filter(m=>m.to===admin.email && m.subject==='Transport Desk: batch approval results' &&
    webIds.every(id=>m.text.includes(id)));
  assert.equal(webNotices.length,1);
  assert.match(webNotices[0].text,/Wrong release/);
  console.log('PASS one web submission, rejection validation, recorded confirmation and no duplicate requester summary');
  console.log('PASS one signed mixed batch reply, wrong sender, quoted template, pause/resume, and replay');
})().catch(err=>{console.error(err);process.exitCode=1});
