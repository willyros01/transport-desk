'use strict';
// Run as a separate Node process. Isolated store, real MIME parser, no external mail or SAP.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'td-fix-'));
process.env.TRANSPORT_DESK_REQUEST_DIR = root;
process.on('exit',()=>fs.rmSync(root,{recursive:true,force:true}));
const load = require('node:module').createRequire(path.join(__dirname,'TD-Server/server/server.cjs'));
const model = load('./model.cjs'), access = load('./access.cjs');
model.initialize(); access.initializeAccess();
const route = {id:'qa',from:'DEV/100',to:'QAS/200',approvers:['Transport Approver']};
model.landscape.routes.push(route);
const out = [], flush = () => new Promise(resolve=>setImmediate(resolve));
let active = true;
const config = load('./mail-config.cjs');
config.createMailConfig = () => ({connection:()=>({from:'td@example.test',replyTo:'td@example.test',smtp:{secure:true},gatewayToken:'fixture'})});
load('nodemailer').createTransport = () => ({sendMail:async m=>out.push(m)});
const pendingOverlap = new Set();
const mail = load('./mail.cjs').createMail('local',{pendingOverlap,isOperational:()=>active});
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
  const ssoEnv = {TD_OIDC_ISSUER:'https://issuer.example.test', TD_OIDC_CLIENT_ID:'td-fixture', TD_OIDC_CLIENT_SECRET:'test-only'};
  const oldEnv = Object.fromEntries(Object.keys(ssoEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, ssoEnv);
  const accessFile = path.join(root, 'access.json');
  const originalPeople = model.read(accessFile);
  const fixture = {...originalPeople, users: [...originalPeople.users, {
    id:'company-user', name:'Company user', email:'company@example.test', login:'company@example.test',
    authType:'sso', ssoIssuer:ssoEnv.TD_OIDC_ISSUER, enabled:false, requestedEnabled:true, permissions:{}
  }]};
  model.write(accessFile, fixture);
  try {
    const local = people.list(admin, 'local');
    const company = people.list(admin, 'sso');
    assert.equal(local.mode, 'local');
    assert.deepEqual(local.people.map(person => person.authType).sort(), ['email','local']);
    assert.equal(company.mode, 'sso');
    assert.deepEqual(company.people.map(person => person.authType).sort(), ['email','sso']);
    assert(company.people.find(person => person.id === 'company-user').pendingSignIn);
    assert.deepEqual(model.read(accessFile), fixture);
  } finally {
    model.write(accessFile, originalPeople);
  }
  console.log('PASS People shows one sign-in mode plus email-only approvers without changing accounts.');

  try {
    await people.add({role:'requester',login:'default@company.test',sapUser:'DEFAULT'},admin,'sso');
    assert.equal(get('default').email,'default@company.test');
    await people.add({role:'requester',login:'lab@company.test',email:'inbox@example.test',sapUser:'LAB'},admin,'sso');
    assert.equal(get('lab').login,'lab@company.test');
    assert.equal(get('lab').email,'inbox@example.test');
    assert.equal(access.resolveSso({sub:'fixture',email_verified:true,email:'inbox@example.test'}),null);
    assert.equal(access.resolveSso({sub:'fixture',email_verified:true,email:'lab@company.test'}).id,'lab');
    await people.add({role:'requester',login:'lab@company.test',sapUser:'LAB'},admin,'sso');
    assert.equal(get('lab').email,'inbox@example.test');
    await assert.rejects(access.linkSso({id:'ADMIN',login:'admin@example.com'},{admin:false}), {status:403});
    await assert.rejects(people.linkSso({id:'ADMIN',login:'lab@company.test'},admin,'sso'), {status:409});
    const linked = await people.linkSso({id:'ADMIN',login:'admin@example.com'},admin,'sso');
    assert.equal(linked.linked,'ADMIN');
    assert.equal(linked.awaitingSignIn,true);
    assert.equal(linked.people.find(person => person.id === 'ADMIN').login,'admin@example.com');
    assert(auth.session(req), 'Linking must preserve the active administrator session');
    assert.equal(get('ADMIN').email,admin.email);
    assert.equal(access.resolveSso({sub:'administrator',email_verified:false,email:'admin@example.com'}),null);
    assert.equal(access.resolveSso({sub:'administrator',email_verified:true,email:'admin@example.com'}).id,'ADMIN');
    assert.equal(access.resolveSso({sub:'changed-subject',email_verified:true,email:'admin@example.com'}),null);
    assert.equal(access.resolveSso({sub:'administrator',email_verified:true,email:'changed@example.com'}).id,'ADMIN');
    process.env.TD_OIDC_ISSUER = 'https://another.example.test';
    assert.equal(access.resolveSso({sub:'administrator',email_verified:true,email:'admin@example.com'}),null);
    process.env.TD_OIDC_ISSUER = ssoEnv.TD_OIDC_ISSUER;
    assert.equal(people.list(admin,'local').people.find(person => person.id === 'ADMIN').login,'');
    await people.add({role:'mover',login:'admin@example.com'},admin,'sso');
    assert.equal(get('ADMIN').ssoLink.subject,'administrator');
    assert.equal(get('ADMIN').admin,true);
    assert(get('ADMIN').permissions.qa.includes('import'));
    await people.add({role:'approver-email',email:'joe@example.test'},admin,'sso');
    await people.editProfile({id:'joe',email:'joe-mail@example.test',sapUserId:'',roles:['Approver']},admin,'sso');
    assert.equal(get('joe').authType,'email');
    assert.equal(get('joe').email,'joe-mail@example.test');
    await assert.rejects(people.add({role:'approver-email',email:'admin@example.test'},admin,'sso'), {status:409});
    await people.remove({id:'joe'},admin,'sso');
    assert(people.list(admin,'sso').removed.some(user=>user.id==='joe'));
    await people.restore({id:'joe'},admin,'sso');
    assert.equal(get('joe').email,'joe-mail@example.test');
    const localRevision = get('ADMIN').revision;
    const unlinked = people.unlinkSso({id:'ADMIN'},admin,'sso');
    assert(unlinked.linkable.includes('ADMIN'));
    assert.equal(get('ADMIN').ssoLink,undefined);
    assert.notEqual(get('ADMIN').revision,localRevision);
    assert.equal(access.resolveSso({sub:'administrator',email_verified:true,email:'admin@example.com'}),null);
    assert.equal(get('ADMIN').email,admin.email);
    assert(get('ADMIN').permissions.qa.includes('import'));
    const relinked = await people.linkSso({id:'ADMIN',login:'corrected@example.com'},admin,'sso');
    assert.equal(relinked.awaitingSignIn,true);
    assert.equal(get('ADMIN').ssoLink.login,'corrected@example.com');
  } finally {
    for (const [key,value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    model.write(accessFile, originalPeople);
  }
  console.log('PASS SSO notification email defaults to login and a delivery override is not an identity.');
  assert(auth.session(req));
  await people.add({role:'requester',login:'ADMIN',email:admin.email},admin);
  auth.followRoleChange(req,admin);
  assert(auth.session(req).user.permissions.qa.includes('request'));
  await people.add({role:'mover',login:'MOVER',email:'mover@example.test'},get('ADMIN'));
  await flush();
  const moverInvites = () => out.filter(m => m.to === 'mover@example.test' && m.subject === 'Transport Desk: set your password');
  assert.equal(moverInvites().length, 1);
  await people.remove({id:'MOVER'}, get('ADMIN'));
  const readded = await people.add({role:'mover',login:'MOVER',email:'mover@example.test'},get('ADMIN'));
  await flush();
  assert.equal(readded.invitationQueued, true);
  assert.equal(moverInvites().length, 2);
  assert.notEqual(moverInvites()[0].text.match(/set-password=\S+/)[0], moverInvites()[1].text.match(/set-password=\S+/)[0]);
  const duplicate = await people.add({role:'mover',login:'MOVER',email:'mover@example.test'},get('ADMIN'));
  await flush();
  assert.equal(duplicate.invitationQueued, false);
  assert.equal(moverInvites().length, 2);
  assert(commission.peopleChecks().people.passed);
  model.landscape.routes.push({...route,id:'return',from:route.to,to:route.from,forceOnly:true});
  saveRoutes();
  assert(!commission.peopleChecks().people.passed);
  for(const id of people.list(admin).missingRoutes) await people.extend({id},get('ADMIN'));
  assert(commission.peopleChecks().people.passed);
  console.log('PASS admin session, repeated People actions and independent forced-return coverage');
  const id = require('node:crypto').randomUUID(), now = new Date().toISOString();
  model.write(path.join(root,'requests',id+'.json'),{id,route,transportId:'DEVK900001',requesterName:'Admin',requesterId:'ADMIN',createdAt:now,runAt:now,reason:'Regression',approvals:[]});
  pendingOverlap.add(id);
  mail.tick(); await flush();
  assert(!out.some(m=>m.subject.includes('TD-REPLY')));
  model.annotate(id,{overlap:{warnings:[{text:'Older transport DEVK900000'}]}});
  pendingOverlap.delete(id);
  mail.tick(); await flush();
  const invitation = out.find(m=>m.subject.includes('TD-REPLY'));
  assert(invitation);
  assert(invitation.text.includes('Warning: Older transport DEVK900000'));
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
  // Exercise the same envelope, cursor, MIME and signed-decision code as IMAP.
  const second = require('node:crypto').randomUUID();
  model.write(path.join(root,'requests',second+'.json'),{...model.getRequest(id).record,
    id:second,transportId:'DEVK900002',approvals:[]});
  mail.tick(); await flush();
  const msg = out.find(m=>m.subject.startsWith('Approve DEVK900002'));
  const subject = new URL(msg.text.match(/Approve: (mailto:\S+)/)[1]).searchParams.get('subject');
  const folded = subject.slice(0,65)+'\r\n '+subject.slice(65);
  const raw = Buffer.from(['From: '+msg.to,'Subject: '+folded,'','Reason: Tested'].join('\r\n'));
  let next=2, unavailable=true, attempts=0;
  class InboxFixture {
    async connect() { this.mailbox={uidNext:next,uidValidity:1n}; }
    async getMailboxLock(){return {release(){}};}
    on(){} close(){}
    async search(query){return query.header || query.uid !== '2:2' ? [] : [2];}
    async fetchOne(uid,fields){
      if(fields.source){attempts++;return unavailable ? {} : {source:raw};}
      return {envelope:{subject:folded},size:raw.length};
    }
  }
  const inbox=load('./inbox.cjs').createInbox({mailbox:'INBOX'},async parsed=>{
    assert.equal(parsed.verb,'APPROVE');
    await mail.receiveGateway(raw,Buffer.from('Bearer fixture'));
  },InboxFixture);
  await inbox.poll();next++;
  assert((await inbox.poll()).error);
  unavailable=false;
  assert.equal((await inbox.poll()).error,null);
  await inbox.poll();
  assert.equal(attempts,2);
  assert.equal(model.getRequest(second).record.approvals[0].reason,'Tested');
  console.log('PASS folded signed subject and IMAP cursor retry');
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
})().catch(err=>{console.error(err);process.exitCode=1});
