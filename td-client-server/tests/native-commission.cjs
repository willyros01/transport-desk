'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const {spawn, execFileSync} = require('node:child_process');
const source = path.resolve(__dirname, '..');
const workspace = path.resolve(source, '..');
const {createAuthority, issue} = require(path.join(workspace, 'td-owner-tools/issuer.cjs'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'td-integration-'));
const product = path.join(root, 'product');
const runtime = path.join(root, 'runtime');
const split=process.env.TD_TEST_SPLIT_DIR;
const keyStore = path.join(root, 'owner');
const jobs = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let output = '';
const sapPath=false;
const pseudo=false; // test fixture only; the TD worker has no simulator branch
function child(command, args, options = {}) {
 const proc = spawn(command, args, {stdio: ['ignore', 'pipe', 'pipe'], ...options}); jobs.push(proc);
 proc.stdout.on('data', b => { output += b; });proc.stderr.on('data', b => { output += b; }); return proc;
}
async function until(check, label, limit = 15000) {
 const end = Date.now() + limit;
 while (Date.now() < end) { try { const result = await check(); if (result) return result; } catch {} await sleep(100); }
 throw new Error('Timed out: ' + label + '\n' + output.slice(-1800));
}
function client(ca) {
 const jar = new Map();
 return async function api(route, data, expected = 200) {
  return new Promise((resolve, reject) => {
   const bytes = data === undefined ? null : Buffer.from(JSON.stringify(data));
   const req = https.request('https://localhost:18765' + route, {ca, method: bytes ? 'POST' : 'GET',
    headers: {Cookie: [...jar].map(([k,v]) => k+'='+v).join('; '), ...(bytes ? {'Content-Type':'application/json','Content-Length':bytes.length,Origin:'https://localhost:18765'} : {})}}, res => {
    for (const value of res.headers['set-cookie'] || []) { const [key,...rest] = value.split(';')[0].split('=');jar.set(key,rest.join('=')); }
    const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>{
     const text=Buffer.concat(chunks).toString();let result;try{result=JSON.parse(text)}catch{result={text}}
     try { assert.equal(res.statusCode, expected, route + ': ' + text);resolve(result); } catch(e){reject(e)}
    });
   });req.on('error',reject);req.end(bytes);
  });
 };
}
(async()=>{
 try {
  const packaged=process.env.TD_TEST_PACKAGE_ROOT;
  if(split){for(const name of ['Server','Client','Simulator','Owner'])execFileSync('unzip',['-q',path.join(split,'TD-'+name+'-0.4.1.zip'),'-d',root]);}
  fs.cpSync(split?path.join(root,'TD-Server'):packaged||source, product, {recursive:true,filter:src=>!src.split(path.sep).includes('tests')&&(packaged||split||!src.split(path.sep).includes('node_modules'))});
  if(!packaged&&!split){fs.symlinkSync(path.join(source,'server/node_modules'),path.join(product,'server/node_modules'),'dir');
  fs.symlinkSync(path.join(source,'shared/node_modules'),path.join(product,'shared/node_modules'),'dir');}
  let classes;
  if(sapPath){classes=path.join(root,'jco-fixture');fs.mkdirSync(classes);execFileSync('java',[path.join(source,'tests/jco-fixture/Compile.java'),path.join(source,'tests/jco-fixture'),classes],{stdio:'pipe'});}
  const env={...process.env,...(sapPath?{TD_TEST_SIM_SCRIPT:path.join(source,'tests/sap-fixture-host.cjs'),TD_TEST_NODE:process.execPath,TD_TEST_PRODUCT_ROOT:product}:{}),TD_RUNTIME_DIR:runtime,TD_CLIENT_PORT:'18765',TD_SERVER_PORT:'18766',TD_SERVER_URL:'https://127.0.0.1:18766',TD_SCHEDULER_MS:'600000',TD_SIM_ROOT:path.join(root,'simulator')};
  delete env.TD_OIDC_ISSUER;delete env.TD_OIDC_CLIENT_ID;delete env.TD_OIDC_CLIENT_SECRET;
  execFileSync(process.execPath,[path.join(product,'setup.cjs'),'--host','localhost'],{env,stdio:'pipe'});
  createAuthority(keyStore,product,'Integration owner passphrase only 42!');
  let ca=fs.readFileSync(path.join(runtime,'tls/root.crt'));
  const serverCa=ca;
  const p12=path.join(root,'mail.p12');
  execFileSync('openssl',['pkcs12','-export','-out',p12,'-inkey',path.join(runtime,'tls/server.key'),'-in',path.join(runtime,'tls/server.crt'),'-passout','pass:fixture-only'],{stdio:'pipe'});
  const green=path.join(workspace,'test-tools/greenmail.jar');
  if (!fs.existsSync(green)) throw new Error('Download the pinned GreenMail test fixture before running the live-mail suite.');
  child('java',['-Dgreenmail.smtps.hostname=127.0.0.1','-Dgreenmail.smtps.port=19465','-Dgreenmail.imaps.hostname=127.0.0.1','-Dgreenmail.imaps.port=19993',
    '-Dgreenmail.users=td:mail-password@company.test,manager:review-password@company.test',
    '-Dgreenmail.tls.keystore.file='+p12,'-Dgreenmail.tls.keystore.password=fixture-only','-jar',green]);
  const supervisor=child(process.execPath,[path.join(product,'run.cjs')],{env:{...env,NODE_EXTRA_CA_CERTS:path.join(runtime,'tls/root.crt')}});
  if(split){
    const clientRoot=path.join(root,'client-runtime'),clientProduct=path.join(root,'TD-Client');
    const clientEnv={...env,TD_RUNTIME_DIR:clientRoot};
    await until(()=>new Promise(resolve=>https.get('https://127.0.0.1:18766/api/health',{ca:serverCa},r=>{r.resume();resolve(r.statusCode===200)}).on('error',()=>resolve(false))),'separate server startup');
    execFileSync(process.execPath,[path.join(clientProduct,'setup.cjs'),'--host','localhost','--server-url','https://127.0.0.1:18766','--server-ca',path.join(runtime,'tls/root.crt')],{env:clientEnv,stdio:'pipe'});
    ca=fs.readFileSync(path.join(clientRoot,'tls/root.crt'));
    child(process.execPath,[path.join(clientProduct,'run.cjs')],{env:clientEnv});
  }
  const admin=client(ca), requester=client(ca), anonymous=client(ca);
  await until(()=>admin('/api/health'),'HTTPS startup');
  const initial=await admin('/api/session');assert(initial.bootstrapRequired);assert.equal(initial.user,null);assert.equal(initial.licensing.activated,false);
  const bootstrap=await until(()=>output.match(/First administrator setup key: ([A-Za-z0-9_-]+)/)?.[1],'bootstrap key');
  await admin('/auth/bootstrap',{setupKey:bootstrap,id:'operator',name:'Installation Owner',email:'owner@company.test',password:'A long secret phrase 42!',confirmPassword:'A long secret phrase 42!'},423);
  const license=issue(keyStore,'Integration owner passphrase only 42!',initial.licensing.requestCode,'Integration customer');
  const key=fs.readFileSync(license.keyFile,'utf8').trim();
  assert.throws(()=>issue(keyStore,'Integration owner passphrase only 42!',initial.licensing.requestCode,'Again'),/already been issued/);
  await admin('/api/license/activate',{key:key.slice(0,-2)+'xx'},403);
  await admin('/api/license/activate',{key});await admin('/api/license/activate',{key},409);
  await admin('/auth/bootstrap',{setupKey:'wrong'},403);
  await admin('/auth/bootstrap',{setupKey:bootstrap,id:'operator',name:'Installation Owner',email:'owner@company.test',password:'A long secret phrase 42!',confirmPassword:'A long secret phrase 42!'},201);
  await anonymous('/auth/bootstrap',{setupKey:bootstrap},409);
  console.log('PASS activation signature, one-time redemption, owner issuance ledger and first-admin creation');
  const step=async(n,extra={})=>admin('/api/setup/wizard',{step:n,...extra});
  await admin('/api/setup/wizard',{step:5},409);
  await admin('/api/setup/complete',{},409);
  await admin('/api/setup/start-hosts',{},404);
  await admin('/api/setup/wizard',{step:0},409);
  const ports=[19330,19331,19332], ids=['DEV','QAS','PRD'], clients=['100','200','300'];
  for(let i=0;i<3;i++)child(process.env.TD_PYTHON||'python3',[split?path.join(root,'TD-Simulator/peer.py'):path.join(source,'simulator/native/peer.py'),'--sid',ids[i],'--sysnr','0'+i,'--client',clients[i],'--port',String(ports[i]),'--state-file',path.join(root,'lab.json')],{env:{...env,TD_LAB_RFC_USER:'TDLAB',TD_LAB_RFC_PASSWORD:'test-only-secret'}});
  await sleep(500);
  await admin('/api/admin/sap-setup',{sid:'DEV',host:'127.0.0.1',port:String(ports[0]),sysnr:'00',client:'100',user:'TDLAB',password:'test-only-secret'});
  await step(0);
  const discovery=await admin('/api/setup/discover',{});
  assert.equal(discovery.candidates.length,2);
  const mappings=discovery.candidates.map(c=>({key:c.key,sourceClient:c.sourceClient||'100',targetClient:c.to==='QAS'?'200':'300',isProduction:c.to==='PRD',allowReturn:c.to==='QAS'}));
  const destinations=ids.slice(1).map((sid,j)=>({target:sid+'/'+clients[j+1],host:'127.0.0.1',sysnr:'0'+(j+1),port:String(ports[j+1])}));
  const confirmed=await admin('/api/setup/route-mappings',{mappings,destinations});
  const routeId=confirmed.landscape.routes.find(r=>r.to==='QAS/200'&&!r.forceOnly).id;
  const reverseId=confirmed.landscape.routes.find(r=>r.forceOnly).id;
  await step(1);
  await admin('/api/setup/settings',{routes:[routeId,reverseId]});
  await step(2);await step(3,{confirm:true});
  const reviewerRole='Transport Approver';
  const account=(id,authType,permissions={})=>({id,name:id==='alice'?'Alice Requester':'QA Manager',email:id==='alice'?'requester@company.test':'manager@company.test',authType,admin:false,enabled:true,permissions});
  const alice={...account('alice','local',{[routeId]:['request'],[reverseId]:['request']}),password:'A separate requester phrase 42!',confirmPassword:'A separate requester phrase 42!'};
  await admin('/api/admin/users',alice);await admin('/api/admin/users',account('manager','email',{[routeId]:[reviewerRole],[reverseId]:[reviewerRole]}));
  await admin('/api/admin/users',{...account('sso-person','sso'),email:'sso@company.test',login:'person@company.test'},409);
  await admin('/api/admin/users',{...account('short','local'),email:'short@company.test',password:'short',confirmPassword:'short'},400);
  const users=(await admin('/api/admin')).users;
  assert.equal(users.length,3);assert(!users.some(u=>['admin','requester','qa','release'].includes(u.id)));
  await admin('/api/admin/users',{...users.find(u=>u.id==='operator'),admin:false},400);
  const identities=fs.readFileSync(path.join(runtime,'data/local-identities.json'),'utf8');assert(!identities.includes('A long secret phrase'));assert(!identities.includes('A separate requester phrase'));
  await requester('/auth/local',{user:'alice',password:'bad'},401);await requester('/auth/local',{user:'alice',password:alice.password});
  await requester('/api/admin',undefined,403);
  await requester('/api/requests',{routeId,transportId:'DEVK900101',reason:'Before setup'},423);
  await admin('/api/run-worker',{},423);await admin('/api/override',{id:'x',token:'x',reason:'x'},423);
  console.log('PASS real local users, password hashing, role protection, missing-SSO rejection and server-side setup gates');
  await admin('/api/setup/validate',{},409);

  if(process.env.TD_TEST_BROWSER==='1')await require('./browser-smoke.cjs')({runtime,pseudo});
  await step(4);
  if(process.env.TD_TEST_BROWSER==='1')await require('./browser-smoke.cjs')({runtime,pseudo,onlyStep:6});
  await admin('/api/setup/wizard',{step:5},409);
  let checks;
  await until(()=>output.includes('Starting GreenMail') || output.includes('GreenMailStandaloneRunner'),'mail startup');
  await admin('/api/admin/mail-setup',{provider:'custom',smtpHost:'localhost',smtpPort:19465,smtpSecure:true,smtpFrom:'td@company.test',smtpUser:'td',smtpPassword:'mail-password',imapHost:'localhost',imapPort:19993,imapUser:'td',imapPassword:'mail-password',imapAddress:'td@company.test',imapMailbox:'INBOX'});
  await admin('/api/setup/mail-test',{});
  await until(async()=>{await admin('/api/admin/check-inbox',{});return (await admin('/api/setup')).mailVerification.verified},'signed SMTP/IMAP round trip');
  await step(5);
  if(process.env.TD_TEST_BROWSER==='1')await require('./browser-smoke.cjs')({runtime,pseudo,onlyStep:7});
  checks=await admin('/api/setup/validate',{});assert(checks.checks.filter(c=>!c.passed).every(c=>c.id==='adapter'),JSON.stringify(checks.checks));assert(checks.checks.some(c=>c.id==='adapter'&&!c.passed));
  await admin('/api/setup/complete',{},409);await requester('/api/dev',undefined,423);
  await admin('/api/setup/prove',{routeId,transportId:'DEVK900101',confirm:false},400);
  await admin('/api/setup/prove',{routeId,transportId:'DEVK900101',confirm:true});
  const proof=await admin('/api/setup/prove',{routeId:reverseId,transportId:'DEVK900101',confirm:true});
  assert(proof.checks.every(c=>c.passed),JSON.stringify(proof.checks));
  await admin('/api/setup/complete',{});assert((await admin('/api/setup')).operational);
  console.log('PASS actual commissioning import unlocks operational screen');
  const serverProcess=JSON.parse(fs.readFileSync(path.join(runtime,'processes/server.json')));
  process.kill(serverProcess.pid,'SIGTERM');
  await until(async()=>{try{await admin('/api/health');return false;}catch{return true;}},'server stopped');
  child(process.execPath,[path.join(product,'run.cjs'),'--component','server'],{env:{...env,NODE_EXTRA_CA_CERTS:path.join(runtime,'tls/root.crt')}});
  await until(async()=>{const health=await admin('/api/health');return health.operational;},'startup checks passed');
  await admin('/auth/local',{user:'operator',password:'A long secret phrase 42!'});
  await requester('/auth/local',{user:'alice',password:alice.password});
  assert((await admin('/api/setup')).startupPassed);
  console.log('PASS restart automatically validates backend and fresh email round trip before operational status');

  const transportId='DEVK900103';
  await admin('/api/admin/release-transport',{transportId,reason:'Integration release'});
  await until(async()=>(await requester('/api/dev')).queues['QAS/200'].includes(transportId),'released target queue');
  const record=await requester('/api/requests',{routeId,transportId,reason:'Actual integration workflow'},201);
  await until(async()=>(await admin('/api/admin')).messages.some(m=>m.status==='Sent'&&m.to==='manager@company.test'&&m.role===reviewerRole),'approval delivery');
  const {ImapFlow}=require(path.join(source,'server/node_modules/imapflow'));
  const {simpleParser}=require(path.join(source,'server/node_modules/mailparser'));
  const mailbox=new ImapFlow({host:'localhost',port:19993,secure:true,auth:{user:'manager',pass:'review-password'},tls:{ca:serverCa},logger:false});
  mailbox.on('error',()=>{});await mailbox.connect();const lock=await mailbox.getMailboxLock('INBOX',{readOnly:true});
  let parsed;try{const message=await mailbox.fetchOne('1',{source:true});parsed=await simpleParser(message.source)}finally{lock.release();await mailbox.logout()}
  const link=String(parsed.text).match(/Approve: (mailto:[^\r\n]+)/)[1];
  const subject=new URL(link).searchParams.get('subject');assert(subject.startsWith('TD-REPLY APPROVE '));
  const transport=require(path.join(source,'server/node_modules/nodemailer')).createTransport({host:'localhost',port:19465,secure:true,auth:{user:'manager',pass:'review-password'},tls:{ca:serverCa}});
  await transport.sendMail({from:'manager@company.test',to:'td@company.test',subject,text:'Reason: '});transport.close();
  await until(async()=>{await admin('/api/admin/check-inbox',{});return (await requester('/api/dev')).requests.find(r=>r.id===record.id).approvals.length===1},'email approval');
  await admin('/api/run-worker',{});

  let state=await requester('/api/dev');assert.equal(state.attempts.length,1);assert.equal(state.attempts[0].code,0);
  const currentLog=await requester('/api/transport-log?request='+record.id);assert(currentLog.rows.some(r=>r.TRKORR===transportId));
  await admin('/api/dev/import',{id:record.id});state=await requester('/api/dev');assert.equal(state.attempts.length,1);
  await admin('/api/admin/add-queue',{routeId:reverseId,transportId,force:true,reason:'Authorized lab forced return'});
  const returned=await requester('/api/requests',{routeId:reverseId,transportId,reason:'Return to DEV',force:true},201);
  await until(async()=>(await admin('/api/admin')).messages.some(m=>m.text?.includes('FORCED TRANSPORT REQUEST')&&m.status==='Sent'&&m.role===reviewerRole),'return approval delivery');
  const secondMailbox=new ImapFlow({host:'localhost',port:19993,secure:true,auth:{user:'manager',pass:'review-password'},tls:{ca:serverCa},logger:false});
  secondMailbox.on('error',()=>{});await secondMailbox.connect();const lock2=await secondMailbox.getMailboxLock('INBOX',{readOnly:true});let secondParsed;
  try{const message=await secondMailbox.fetchOne('*',{source:true});secondParsed=await simpleParser(message.source)}finally{lock2.release();await secondMailbox.logout()}
  const secondSubject=new URL(String(secondParsed.text).match(/Approve: (mailto:[^\r\n]+)/)[1]).searchParams.get('subject');
  const sender=require(path.join(source,'server/node_modules/nodemailer')).createTransport({host:'localhost',port:19465,secure:true,auth:{user:'manager',pass:'review-password'},tls:{ca:serverCa}});
  await sender.sendMail({from:'manager@company.test',to:'td@company.test',subject:secondSubject,text:'Reason: test return'});sender.close();
  await until(async()=>{await admin('/api/admin/check-inbox',{});return (await requester('/api/dev')).requests.find(r=>r.id===returned.id).approvals.length===1},'return email approval');
  await admin('/api/run-worker',{});state=await requester('/api/dev');assert.equal(state.attempts.length,2);assert.equal(state.attempts.find(a=>a.requestId===returned.id).code,0);
  console.log('PASS protected forced return through email approval and direct RFC import');
  await step(6,{back:true});await requester('/api/dev',undefined,423);
  console.log('PASS email-only approval, scheduler, actual TCP RFC import, log, deduplication, setup lock');
 } finally { for(const proc of jobs.reverse())proc.kill('SIGTERM');await sleep(500);fs.rmSync(root,{recursive:true,force:true}); }
})().catch(e=>{console.error(e.stack);process.exitCode=1});
