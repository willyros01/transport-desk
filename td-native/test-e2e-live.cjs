const docs = require('./guide-captures.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync,spawn}=require('node:child_process'),{chromium}=require('playwright');
const {createConnection} = require('node:net');
const {once} = require('node:events');
const tmp=fs.mkdtempSync(path.join(fs.realpathSync.native(process.env.RUNNER_TEMP||os.tmpdir()),'td-e2e-'));
const macCi = process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true' &&
  process.env.TD_NATIVE_MAC_CI === '1' && Boolean(process.env.TD_INSTALLED_ROOT);
const home = macCi ? os.homedir() : path.join(tmp, 'home');
if (macCi) {
  for (const dir of ['Library/Application Support/TransportDesk-CS','.transportdesk-client','.transportdesk-owner']) {
    assert(!fs.existsSync(path.join(home, dir)), 'Native CI requires a fresh account: ' + dir);
  }
  // Hosted Mac Keychain access needs the real login home. Certificate approval
  // is handled by the runner; the browser test explicitly trusts the lab TLS.
  const clientRoot = path.join(home, '.transportdesk-client');
  fs.mkdirSync(clientRoot, {mode: 0o700});
  fs.writeFileSync(path.join(clientRoot, 'runtime.json'), JSON.stringify({macTrusted:true}), {mode: 0o600});
} else fs.mkdirSync(home);
const installed=process.env.TD_INSTALLED_ROOT?path.resolve(process.env.TD_INSTALLED_ROOT):null;
const nativeNode=p=>installed?path.join(p,'runtime',process.arch,process.platform==='win32'?'node.exe':'node'):process.execPath;
const python=installed?path.join(installed,'simulator','runtime',process.arch,'python',process.platform==='win32'?'python.exe':'bin/python3'):path.resolve('TD-Simulator/.venv/bin/python'),env={...process.env,HOME:home,USERPROFILE:home,TD_PYTHON:python};
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',path.join(tmp,'smtp-key.pem'),'-out',path.join(tmp,'smtp-cert.pem')],{stdio:'ignore'});env.NODE_EXTRA_CA_CERTS=path.join(tmp,'smtp-cert.pem');
const origin='https://127.0.0.1:18765',server='https://127.0.0.1:18766',passphrase='test-owner-passphrase-123',password='Zebra!River-83-Lab';
const stage=(component,src)=>{const p=path.join(tmp,component);if(installed){fs.cpSync(fs.realpathSync(path.join(installed,component)),p,{recursive:true});return p}fs.mkdirSync(p);fs.cpSync(src,path.join(p,'application'),{recursive:true});for(const f of ['control.cjs','service.cjs'])fs.copyFileSync('desktop/'+f,path.join(p,f));fs.writeFileSync(path.join(p,'COMPONENT'),component);return p};
const owner=stage('owner','TD-Owner'),worker=stage('server','TD-Server'),client=stage('client','TD-Client');
const control=(action,input={})=>JSON.parse(execFileSync(nativeNode(owner),[path.join(owner,'control.cjs'),action],{input:JSON.stringify(input),env,encoding:'utf8',timeout:60000}));
const service=(p,fn,arg)=>JSON.parse(execFileSync(nativeNode(p),['-e','Promise.resolve(require("./service.cjs").'+fn+'('+JSON.stringify(arg)+')).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e);process.exit(1)})'],{cwd:p,env,encoding:'utf8',timeout:90000}));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{let browser,sim,smtp;const pending=new Set();const errors=[];
try{
 console.log('01 Owner generates real signing authority and paired keys');
 assert(control('owner-create',{passphrase,confirm:passphrase,understood:'yes'}).keyId);
 require(path.join(owner,'application','issuer.cjs')).prepareProduct(path.join(home,'.transportdesk-owner'),path.join(worker,'application'));
 const keys=control('owner-issue',{passphrase,organization:'E2E lab',days:0});
 assert(keys.license.startsWith('TDL2.')&&keys.admin.startsWith('TDA2.'));
 console.log('02 Simulator starts independent RFC listeners and generates transports');
 let organizerPassword='';
 sim=spawn(python,[installed?path.join(installed,'simulator','application','start_lab.py'):'TD-Simulator/start_lab.py','--state-file',path.join(tmp,'state.json')],{env:{...env,TD_LAB_TRANS_DIR:path.join(tmp,'trans'),TD_LAB_RFC_PASSWORD:'test-only-pass',TD_LAB_CONTROL_TOKEN:'test-only-control-token'},stdio:docs.enabled?['ignore','pipe','inherit']:'inherit'});
 if(docs.enabled){
   let output='';
   sim.stdout.on('data',chunk=>{
     output+=chunk;
     organizerPassword=output.match(/Organizer login ALICE: ([A-Za-z0-9_-]+)/)?.[1]||organizerPassword;
   });
 }
 const call=async(route,body)=>fetch('http://127.0.0.1:8781/'+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer test-only-control-token','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
 // 0.5.7.6: a first simulator start from source on a hosted Mac takes about 40 s (TD_E2E_SIMULATOR_WAIT_SECONDS there).
 let ready=false;const simWait=Number(process.env.TD_E2E_SIMULATOR_WAIT_SECONDS||20)*4;for(let i=0;i<simWait;i++){try{ready=(await call('status')).ok;if(ready)break}catch{}await sleep(250)}assert(ready,'simulator readiness');
 assert.equal((await (await call('generate',{count:50})).json()).generated,50);
 console.log('03 Server and separate client configure/start using actual desktop service layer');
 service(worker,'configure',{bind:'127.0.0.1',publicOrigin:origin,serverUrl:server});assert(service(worker,'start').running);
 const ca=service(client,'defaults').serverCaCert;assert(ca,'server CA discovery');
 service(client,'configure',{bind:'127.0.0.1',publicOrigin:origin,serverUrl:server,serverCaCert:ca});assert(service(client,'start').running);
 console.log('04 First start on one screen: invalid keys and a weak password give plain messages, then the administrator signs in');
 browser=await chromium.launch({headless:true,executablePath:process.env.TD_CHROMIUM||undefined,args:['--no-sandbox']});const page=await browser.newPage({ignoreHTTPSErrors:true});page.on('pageerror',e=>errors.push(e.message));
 if(docs.enabled){
  await docs.desktop(browser);
  const organizer=await browser.newPage({viewport:{width:950,height:850}});
  await organizer.goto('http://127.0.0.1:8780/');
  await docs.shot(organizer,'organizer-login','body');
  assert(organizerPassword,'lab organizer started');
  await organizer.locator('[name=user]').fill('ALICE');
  await organizer.locator('[name=password]').fill(organizerPassword);
  await organizer.getByRole('button',{name:'Sign in'}).click();
  await organizer.getByRole('heading',{name:'Create transport'}).waitFor();
  await docs.shot(organizer,'organizer-create','form:has([name=title])');
  await docs.shot(organizer,'organizer-release',organizer.locator('article:has(button)').first());
  await organizer.close();
 }
 await page.goto(origin);
 const first=page.locator('#first-start-form');
 await docs.shot(page,'first-start','#first-start-form');
 for(const [k,v] of Object.entries({licenseKey:keys.license+'x',setupKey:keys.admin,login:'admin',email:'admin@example.test',password}))await first.locator('[name='+k+']').fill(v);
 await page.locator('#first-start-save').click();
 await page.locator('#first-start-status.error').waitFor();
 assert(await first.isVisible(),'an invalid licence key does not advance');
 await first.locator('[name=licenseKey]').fill(keys.license);
 await first.locator('[name=password]').fill('admin-invalid-password-123');
 await page.locator('#first-start-save').click();
 await page.locator('#first-start-status.error').getByText('does not contain the user ID').waitFor();
 await first.locator('[name=password]').fill(password);
 await page.locator('#first-start-save').click();
 await page.locator('#setup-title').getByText('Connect to SAP',{exact:true}).waitFor({timeout:30000});
 await page.locator('#avatar').click();await page.locator('#sign-out').click();
 await docs.shot(page,'signin','#sign-in');
 await page.locator('#local-sign-in [name=user]').fill('admin');await page.locator('#local-sign-in [name=password]').fill(password);await page.locator('#sign-in-button').click();
 const api=async(route,data)=>page.evaluate(async({route,data})=>{const r=await fetch(route,{method:data===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()}},{route,data});
 let session;for(let i=0;i<40;i++){session=await api('/api/session');if(session.body.user)break;await sleep(250)}assert(session.body.user,'authenticated session');
 assert.equal(session.body.user.id,'ADMIN','the SAP login name is the user ID');
 console.log('05 Startup gate rejects operations until commissioning');
 const setup=await api('/api/setup');assert.equal(setup.body.operational,false);assert.notEqual((await api('/api/dev')).status,200);
 console.log('06 Connect to SAP: real RFC logon, discovery and every other system answering');
 const cfg={sid:'DEV',host:'127.0.0.1',sysnr:'00',client:'100',user:'TDLAB',password:'test-only-pass'};
 await page.setViewportSize({width:1175,height:806});
 await page.evaluate(()=>document.documentElement.dataset.text='extra');
 const connection=page.locator('#sap-form');
 await connection.waitFor({state:'visible'});
 assert(await page.locator('.shell .logo').evaluate(img=>img.complete&&img.naturalWidth>0),'the approved logo is in the top bar');
 assert.equal(await page.locator('text=TD Simulator').count(),0,'no lab button or lab words on the company screen');
 fs.mkdirSync('test-results',{recursive:true});
 await page.screenshot({path:path.join('test-results','wizard-large-text.png')});
 assert.equal(await connection.locator('[name=sid]').inputValue(),'','initial RFC values remain blank');
 await docs.shot(page,'connect-company','#setup');
 for(const [key,value] of Object.entries({...cfg,password:'Wrong-Lab-Password-1'})) await connection.locator('[name='+key+']').fill(value);
 await page.locator('#sap-save').click();
 await page.locator('#sap-status.error').getByText('Logon failed for user TDLAB on DEV/100: wrong password or user locked.',{exact:false}).waitFor();
 assert.equal(await connection.locator('[name=password]').inputValue(),'Wrong-Lab-Password-1','a failed test keeps the password field');
 assert.equal((await api('/api/setup/wizard',{to:1})).status,409,'People cannot be opened before SAP is verified');
 await connection.locator('[name=password]').fill(cfg.password);
 await page.locator('#sap-save').click();
 await page.locator('#route-review').waitFor({state:'visible',timeout:60000});
 assert.equal(await connection.locator('[name=password]').inputValue(),'','the password field is emptied only after a successful save');
 const ok=async(route,data)=>{const r=await api(route,data);assert(r.status>=200&&r.status<300,route+' '+JSON.stringify(r));return r.body};
 const review=(await ok('/api/setup')).sapReview;
 assert.deepEqual(review.systems.map(s=>[s.key,s.reachable]),[['QAS/200',true],['PRD',false]],'QAS is found by itself; PRD needs its client: '+JSON.stringify(review.systems));
 assert.deepEqual(review.routes.map(r=>[r.from,r.to,r.use,r.production]),[['DEV','QAS',true,false],['QAS','PRD',true,true]],'all routes chosen; production protection only into the last system');
 await docs.shot(page,'connect-review','#route-review');
 await page.locator('#review-systems input[name="PRD:client"]').fill('300');
 await page.locator('#routes-confirm').click();
 await page.locator('#setup-title').getByText('People',{exact:true}).waitFor({timeout:60000});
 const setupAfterRoutes=await ok('/api/setup');
 assert.equal(setupAfterRoutes.settings.routes.length,2,'both routes enabled');
 assert(Object.values(setupAfterRoutes.settings.approvalRequired).every(Boolean),'approval required on every route');
 const sapSaved=await ok('/api/admin/sap-setup');
 assert.deepEqual(Object.keys(sapSaved.destinations).sort(),['PRD/300','QAS/200'],'addresses of QAS and PRD found and saved');
 assert.equal(sapSaved.password,undefined,'the SAP password never comes back to the browser');
 assert.deepEqual(sapSaved.routeMappings.map(m=>m.isProduction),[false,true],'production protection saved as confirmed');

 console.log('07 People: the SAP user with most released transports as requester (user ID = SAP login name) and an independent email approver; email verified');
 const layout={routes:(await ok('/api/admin')).routes};
 const transports=(await ok('/api/admin/transports')).catalog;
 assert(Array.isArray(transports)&&transports.length,'RFC catalog');
 const released=transports.filter(t=>['Released','Released (protected)'].includes(t.status));assert(released.length>3,'released test transports');
 const groups=Object.groupBy(released,t=>t.owner);const ownerId=Object.keys(groups).sort((a,b)=>groups[b].length-groups[a].length)[0];
 const requesterId=ownerId;
 await docs.shot(page,'people-company','#setup');
 const add=page.locator('#add-person');
 await add.locator('[name=login]').fill(ownerId.toLowerCase());await add.locator('[name=second]').fill('requester@example.test');
 await page.locator('#add-person-button').click();
 await page.locator('#add-person-status.ok').getByText('Added '+ownerId).waitFor();
 await add.locator('[name=role]').selectOption('approver-email');
 await add.locator('[name=login]').fill('approver@example.test');
 await page.locator('#add-person-button').click();
 await page.locator('#add-person-status.ok').getByText('Added approver@example.test').waitFor();
 if(docs.enabled){await page.locator('#signin-choice button[data-choice=sso]').click();for(const option of ['entra','oidc']){await page.locator('#sso-form select[name=type]').selectOption(option);await docs.shot(page,'sso-'+option,'#sso-form');}await page.locator('#signin-choice button[data-choice=local]').click();}
 await page.locator('#people-continue').click();
 await page.locator('#setup-title').getByText('Email',{exact:true}).waitFor({timeout:30000});
 const accounts=(await ok('/api/admin')).users;
 const requesterAccount=accounts.find(u=>u.id===requesterId),approverAccount0=accounts.find(u=>u.id==='approver');
 assert.equal(requesterAccount.sapUserId,ownerId);assert.equal(approverAccount0.authType,'email');
 assert(layout.routes.every(r=>requesterAccount.permissions[r.id].includes('request')&&r.approvers.every(role=>approverAccount0.permissions[r.id].includes(role))),'both get every enabled route');
 await ok('/api/admin/approval-policy',{requirePrdMfa:false});
 const token='test-only-gateway-token-'.padEnd(48,'X');
 const mailAddress='td@example.test';
 const messages=[];
 const tls=require('node:tls'),https=require('node:https');
 const {simpleParser}=require(path.join(worker,'application/server/node_modules/mailparser'));
 const incoming=(subject,from,reason='',auth=token)=>new Promise((resolve,reject)=>{
 const req=https.request(server+'/api/mail/incoming',{method:'POST',ca:fs.readFileSync(ca),headers:{Authorization:'Bearer '+auth,'Content-Type':'message/rfc822'}},r=>{r.resume();r.on('end',()=>resolve(r.statusCode))});req.on('error',reject);req.end('From: '+from+'\r\nTo: '+mailAddress+'\r\nSubject: '+subject+'\r\n\r\nReason: '+reason+'\r\n')});
 smtp=tls.createServer({key:fs.readFileSync(path.join(tmp,'smtp-key.pem')),cert:fs.readFileSync(path.join(tmp,'smtp-cert.pem'))},socket=>{socket.setEncoding('utf8');socket.write('220 test SMTP\r\n');let buf='',data=false,lines=[];socket.on('data',chunk=>{buf+=chunk;let i;while((i=buf.indexOf('\r\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+2);if(data){if(line==='.') {data=false;socket.write('250 accepted\r\n');const raw=lines.join('\r\n');lines=[];simpleParser(raw).then(m=>{messages.push(m);if(m.subject?.startsWith('TD-REPLY VERIFY'))(()=>{const task=new Promise(r=>setTimeout(r,300)).then(()=>incoming(m.subject,mailAddress));pending.add(task);task.catch(console.error).finally(()=>pending.delete(task))})()}).catch(console.error)}else lines.push(line);continue}if(/^EHLO/i.test(line))socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');else if(/^DATA/i.test(line)){data=true;socket.write('354 send content\r\n')}else if(/^QUIT/i.test(line))socket.end('221 bye\r\n');else socket.write('250 OK\r\n')}});socket.on('error',()=>{})});
 await new Promise(r=>smtp.listen(18465,'127.0.0.1',r));smtp.unref();
 const mailForm=page.locator('#mail-form');
 if(docs.enabled){
   for(const address of ['transport.desk@gmail.com','transport.desk@icloud.com','transport.desk@outlook.com']){await mailForm.locator('[name=address]').fill(address);await docs.shot(page,'mail-'+address.split('@')[1].split('.')[0],'#mail-form');}
 }
 await mailForm.locator('[name=address]').fill(mailAddress);
 assert.equal(await page.locator('#mail-kind [aria-checked=true]').textContent(),'Other mail server','a company address asks for the mail server');
 await mailForm.locator('[name=smtpHost]').fill('127.0.0.1');await mailForm.locator('[name=smtpPort]').fill('18465');await mailForm.locator('[name=smtpSecure]').check();
 await mailForm.locator('[name=receive]').selectOption('gateway');await mailForm.locator('[name=gatewayToken]').fill(token);
 await docs.shot(page,'mail-custom','#mail-form');
 await page.locator('#mail-save').click();
 await page.locator('#setup-title').getByText('Finish',{exact:true}).waitFor({timeout:200000});
 assert((await ok('/api/setup')).mailVerification.verified,'round-trip mail verification');

 console.log('08 Finish: all ten checks, one explicit authorization, test imports in delivery order, enable operations');
 await page.locator('#checks-line').getByText('9 of 10 setup checks passed',{exact:false}).waitFor({timeout:120000});
 assert.equal(await page.locator('#checks-failed li').count()+await page.locator('#checks-passed li').count(),9,'nine checks listed; the tenth is the test import below');
 const proposal=(await ok('/api/setup/details')).finish;
 assert.deepEqual(proposal.routes.map(r=>r.label),['DEV/100 → QAS/200','QAS/200 → PRD/300'],'routes in delivery order');
 assert.equal((await api('/api/setup/prove',{transportId:proposal.transportId,routeIds:proposal.pending,confirm:false})).status,400,'no test import without explicit authorization');
 assert.equal((await api('/api/setup/complete',{})).status,409,'operations cannot be enabled before the test imports');
 assert(await page.locator('#setup-start').isDisabled(),'Start is not offered before the test import');
 // Choose the newest released transport in the queue (the person may pick another than the proposal), keeping older ones for later checks.
 const options=await page.locator('#proof-transport option').evaluateAll(list=>list.map(o=>o.value));
 const chosen=[...options].sort().at(-1);
 await page.locator('#proof-change').click();
 await page.locator('#proof-transport').selectOption(chosen);
 assert.equal(await page.locator('#proof-authorization').textContent(),'I authorize this test import of '+chosen+' into QAS/200 and PRD/300.');
 await docs.shot(page,'commission','#proof');
 await page.locator('#proof-confirm').check();
 await page.locator('#proof-status').getByText('Every route was proven').waitFor({timeout:180000});
 const commissioningTransport={id:chosen};
 const run=(await ok('/api/setup')).proofRun;
 assert.deepEqual(run.routes.map(r=>[r.label,r.status]),[['DEV/100 → QAS/200','passed'],['QAS/200 → PRD/300','passed']],'each route imported in delivery order');
 await page.locator('#checks-line').getByText('All 10 setup checks passed').waitFor({timeout:60000});
 await docs.shot(page,'enable','#setup-start');
 await page.locator('#setup-start').click();
 await page.locator('#transports').waitFor({state:'visible',timeout:60000});
 assert((await ok('/api/setup')).operational);
 console.log('09 Requester sets a password from the emailed link, ownership, email approval, import, report exports');
 await page.reload();
 await page.locator('#menu button[data-view=reports]').click();
 await page.locator('#report-page').getByText('Page 1 of',{exact:false}).waitFor();
 await docs.shot(page,'report-filters','#report-filters');
 const csvButton=page.locator('#report-csv');
 await page.route('**/api/reports?*format=csv*',route=>route.fulfill({status:503,json:{error:'Test export unavailable.'}}),{times:1});
 await csvButton.click();
 await page.locator('#report-status.error').getByText('Test export unavailable.').waitFor();
 const downloadPromise=page.waitForEvent('download');
 await csvButton.click();
 assert.match((await downloadPromise).suggestedFilename(),/\.csv$/);
 await page.locator('#report-status').getByText('Download started.').waitFor();
 await page.locator('#menu button[data-view=transports]').click();
 await page.locator('#mover').waitFor({state:'visible'});
 await page.screenshot({path:path.join('test-results','transport-operations.png')});
 const linkMail=await (async()=>{for(let i=0;i<60;i++){const m=messages.find(m=>m.subject==='Transport Desk: set your password'&&m.to?.value?.some(r=>r.address==='requester@example.test'));if(m)return m;await sleep(500)}assert.fail('set-password email for the requester')})();
 const requester=await browser.newPage({ignoreHTTPSErrors:true});await requester.goto(linkMail.text.match(/https:\/\/\S+\?set-password=\S+/)[0]);
 await requester.locator('#set-password-form [name=password]').fill('Cedar!Mountain-92-Lab');await requester.locator('#set-password-save').click();
 await requester.locator('#released').waitFor({state:'visible',timeout:30000});
 const requestApi=async(route,data)=>requester.evaluate(async({route,data})=>{const r=await fetch(route,{method:data===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()}},{route,data});
 let state;for(let i=0;i<30;i++){state=await requestApi('/api/dev');if(state.status===200)break;await sleep(500)}
 assert.equal(state.status,200,JSON.stringify(state.body));
 if(process.env.GITHUB_REF_NAME==='td-e2e-validation-055')await requester.locator('#transports').screenshot({path:path.join('test-results','guide-operations.png')});
 const route=layout.routes.find(r=>r.from.startsWith('DEV/'));
 const eligibleOf=body=>body.releasedMine.filter(item=>item.routeId===route.id).map(item=>item.transportId);
 const eligible=eligibleOf(state.body);assert(eligible.length,'owner has eligible transports');
 assert(eligible.every(id=>transports.find(t=>t.id===id).owner===ownerId),'only the requester\'s own transports are offered');
 await docs.shot(requester,'move-request','#released');
 const payload={routeId:route.id,transportId:eligible[0],reason:'E2E release request',runAt:new Date(Date.now()+15000).toISOString()};
 const record=await requestApi('/api/requests',payload);assert.equal(record.status,201,JSON.stringify(record.body));assert.notEqual((await requestApi('/api/requests',payload)).status,201);
 await docs.shot(requester,'requester-pending','#my-requests');
 assert.notEqual((await requestApi('/api/approve',{id:record.body.id,role:route.approvers[0],decision:'approve'})).status,200);
 const mailForApprover=()=>messages.find(m=>m.subject?.includes(payload.transportId)&&String(m.text).includes('APPROVE')&&m.to?.value?.some(recipient=>recipient.address==='approver@example.test'));
 let approval;for(let i=0;i<40;i++){const m=mailForApprover();if(m){approval=decodeURIComponent(m.text).match(/TD-REPLY APPROVE [a-f0-9]{64}\.[a-f0-9]{64}/i)?.[0];if(approval)break}await sleep(500)}assert(approval,'actual approval email');
 if(docs.enabled)await docs.email(browser,mailForApprover());
 assert.equal(await incoming(approval,'approver@example.test','approved','invalid'),401);
 assert.equal(await incoming(approval,'approver@example.test','approved'),202);
 const updated=(await requestApi('/api/dev')).body.requests.find(r=>r.id===record.body.id);assert.equal(updated.approvals.length,1);
 assert.equal(await incoming(approval,'approver@example.test','replay'),202);
 assert.equal((await requestApi('/api/dev')).body.requests.find(r=>r.id===record.body.id).approvals.length,1);
 await docs.shot(page,'implementor-queue','#queues');
 await sleep(Math.max(0, Date.parse(payload.runAt) - Date.now()) + 500);
 {
   // Import All: movers and administrators only; a transport that is not approved and waiting is refused by name.
   assert.equal((await requestApi('/api/import',{target:route.to,requestIds:[record.body.id]})).status,403,'requesters cannot import');
   assert.equal((await api('/api/import',{})).status,400,'Import needs the chosen transports');
   assert.equal((await api('/api/import',{target:route.to,requestIds:['00000000-0000-4000-8000-000000000000']})).status,409,'Import refuses a transport that is not approved and waiting');
   const queue=(await ok('/api/dev')).importQueues.find(item=>item.target===route.to);
   if(queue.transports.length)await ok('/api/import',{target:route.to,requestIds:queue.transports.map(item=>item.requestId)});
 }
 let imported;
 for (let i=0;i<80;i++) {
   const state = await ok('/api/dev');
   imported = state.attempts.find(attempt => attempt.requestId === record.body.id);
   if (imported) break;
   await sleep(500);
 }
 assert(imported,'approved transport imported');
 assert([0,4,8].includes(imported.code));
 await docs.shot(requester,'requester-completed','#my-requests');
 const reports=await ok('/api/reports');assert(reports.total>0);
 for(const format of ['csv','xlsx']){const res=await page.request.get(origin+'/api/reports?format='+format);assert(res.ok());const bytes=await res.body();assert(bytes.length>30);if(format==='xlsx')assert.equal(bytes.subarray(0,2).toString(),'PK');else assert(bytes.toString().includes(payload.transportId))}
 if(docs.enabled){
   await page.locator('#menu button[data-view=reports]').click();
   await page.locator('#report-page').getByText('Page 1 of',{exact:false}).waitFor();
   await docs.shot(page,'report-register','#reports');
   await page.locator('#menu button[data-view=setup]').click();
   await page.locator('#setup-more').waitFor({state:'visible'});
   await page.locator('#setup-more summary').click();
   await docs.shot(page,'more-settings','#setup-more');
 }
 console.log('PASS email approval, replay protection and downloadable reports');

 console.log('10 Restart server and client; check activation, setup and login persist');
 const waitingForTls = createConnection({host:'127.0.0.1', port:Number(new URL(origin).port)});
 waitingForTls.unref();
 await once(waitingForTls, 'connect');
 const connectionClosed = new Promise(resolve => waitingForTls.once('close', resolve));
 waitingForTls.on('error', error => assert.equal(error.code, 'ECONNRESET'));
 assert(!service(client,'stop').running);
 await connectionClosed;
 assert(!service(worker,'stop').running);assert(service(worker,'start').running);assert(service(client,'start').running);
 // TD reloads its own page after a restart; a reload by the test at the same moment can collide with it.
 await page.reload().catch(async error => { if (!/Not attached to an active page|navigation/i.test(String(error))) throw error; await page.waitForLoadState('load'); });
 // Read through the browser context, which shares the page's cookies but survives the page's automatic reload.
 const afterRestart = async route => {
   const response = await page.request.get(origin + route);
   assert(response.ok(), 'Restart check ' + route + ' returned ' + response.status());
   return response.json();
 };
 const persisted = await afterRestart('/api/session');
 assert(persisted.licensing.activated);
 assert.equal(persisted.bootstrapRequired,false);
 if (!persisted.user) {
   await page.locator('#local-sign-in [name=user]').fill('admin');
   await page.locator('#local-sign-in [name=password]').fill(password);
   await page.locator('#sign-in-button').click();
   for (let i=0;i<40;i++) {if ((await afterRestart('/api/session')).user) break; await sleep(250);}
   assert((await afterRestart('/api/session')).user,'administrator can sign in after restart');
 }
 for (let i=0;i<60;i++) {if ((await afterRestart('/api/setup')).operational) break; await sleep(500);}
 assert((await afterRestart('/api/setup')).operational,'startup revalidation must restore operations');
 assert.deepEqual(errors,[]);
 console.log('11 Recover the local administrator and retain activation and transport records');
 const dataRoot = path.join(home,process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS/data' : '.transportdesk-cs/data');
 const savedFiles = ['activation.json','access.json','commissioning.json',path.join('requests',record.body.id+'.json')];
 const originalFiles = savedFiles.map(file => fs.readFileSync(path.join(dataRoot,file)));
 const newPassword = 'Sunset!Gate-24-Lab';
 const recovery = {userId:'ADMIN', setupKey:keys.admin, password:newPassword, confirmPassword:newPassword};
 assert(!service(client,'stop').running);
 assert(!service(worker,'stop').running);
 const recover = input => JSON.parse(execFileSync(nativeNode(worker), [path.join(worker,'control.cjs'),'recover-administrator'], {
   input:JSON.stringify(input), env, encoding:'utf8', timeout:60000
 }));
 assert.throws(() => recover({...recovery,setupKey:'invalid'}), /valid|key/i);
 assert.equal(recover(recovery).userId,'ADMIN');
 assert(service(worker,'start').running);
 assert(service(client,'start').running);
 await page.reload();
 await page.locator('#local-sign-in [name=user]').fill('admin');
 await page.locator('#local-sign-in [name=password]').fill(password);
 await page.locator('#sign-in-button').click();
 await page.locator('#sign-in-status.error').getByText('Invalid user ID or password.',{exact:false}).waitFor();
 await page.locator('#local-sign-in [name=password]').fill(newPassword);
 await page.locator('#sign-in-button').click();
 await page.locator('#transports').waitFor({state:'visible'});
 const recovered = await api('/api/session');
 assert(recovered.body.licensing.activated);
 assert.equal(recovered.body.user.id,'ADMIN');
 for(const [index,file] of savedFiles.entries()) assert.deepEqual(fs.readFileSync(path.join(dataRoot,file)),originalFiles[index],file+' survives recovery');
 const setupState=async()=>(await ok('/api/setup'));
 const staysOperational=async(label,ms=2000)=>{const until=Date.now()+ms;while(Date.now()<until){const s=await setupState();assert(s.operational,label+': '+s.lockReason);await sleep(500)}};
 const waitFor=async(label,check,ms=30000,step=500)=>{const until=Date.now()+ms;let last;while(Date.now()<until){last=await check();if(last)return last;await sleep(step)}assert.fail(label)};
 const mailTo=(address,test)=>messages.filter(m=>m.to?.value?.some(r=>r.address===address)&&test(m));
 const signIn=async(p,user,pw)=>{
  // The page may redirect itself while it loads (seen once on Windows: "interrupted by another navigation"): try again.
  for(let i=0;;i++){try{await p.goto(origin);break}catch(e){if(i>=4||!/interrupted by another navigation|ERR_ABORTED/.test(e.message))throw e;await sleep(1000)}}
  await p.locator('#local-sign-in [name=user]').waitFor({state:'visible',timeout:30000});await p.locator('#local-sign-in [name=user]').fill(user);await p.locator('#local-sign-in [name=password]').fill(pw);await p.locator('#sign-in-button').click();await p.locator('#transports').waitFor({state:'visible'})};
 const rawIncoming=(subject,from,body,type='text/plain; charset=utf-8')=>new Promise((resolve,reject)=>{const req=https.request(server+'/api/mail/incoming',{method:'POST',ca:fs.readFileSync(ca),headers:{Authorization:'Bearer '+token,'Content-Type':'message/rfc822'}},r=>{r.resume();r.on('end',()=>resolve(r.statusCode))});req.on('error',reject);req.end('From: '+from+'\r\nTo: '+mailAddress+'\r\nSubject: '+subject+'\r\nContent-Type: '+type+'\r\n\r\n'+body+'\r\n')});
 const serverRoot=path.dirname(dataRoot),serverRuntime=JSON.parse(fs.readFileSync(path.join(serverRoot,'runtime.json'))),clientRuntime=JSON.parse(fs.readFileSync(path.join(home,'.transportdesk-client','runtime.json')));
 await waitFor('operations available after the restart',async()=>(await setupState()).operational,60000);
 console.log('12 Recovering the administrator password does not lock operations');
 await staysOperational('after administrator password recovery',1500);

 console.log('13 A user changing their own password does not lock operations');
 await signIn(requester,requesterId,'Cedar!Mountain-92-Lab');
 const changedPassword=await requestApi('/auth/password',{currentPassword:'Cedar!Mountain-92-Lab',password:'Maple!Harbor-57-Lab',confirmPassword:'Maple!Harbor-57-Lab'});
 assert.equal(changedPassword.status,200,JSON.stringify(changedPassword.body));
 await staysOperational('after a user password change');
 await signIn(requester,requesterId,'Maple!Harbor-57-Lab');

 async function verifyBatchReview() {
   console.log('Verify real approval email opens click-only batch review and sends one requester summary');
   assert.equal((await (await call('generate',{count:120})).json()).generated,120);
   const ids=await waitFor('four eligible transports',async()=>{
     const {status,body}=await requestApi('/api/dev');
     assert.equal(status,200,JSON.stringify(body));
     const list=eligibleOf(body);
     return list.length>=4?list.slice(0,4):null;
   });
   const payload={items:ids.map(transportId=>({routeId:route.id,transportId})),reason:'Browser batch review',
     runAt:new Date(Date.now()+86400000).toISOString()};
   const response=await requestApi('/api/requests/batch',payload);
   assert.equal(response.status,201,JSON.stringify(response.body));
   assert(response.body.results.every(item=>item.id));
   const requestIds=new Set(response.body.results.map(item=>item.id));
   const requesterResults=async()=>{
     const {status,body}=await requestApi('/api/dev');
     assert.equal(status,200,JSON.stringify(body));
     return body.requests.filter(record=>requestIds.has(record.id));
   };
   const mailBefore=mailTo('requester@example.test',()=>true).length;
   const invitations=()=>mailTo('approver@example.test',m=>m.subject?.includes('TD-REPLY-BATCH')&&ids.every(id=>m.text.includes(id)));
   const invite=await waitFor('one batch invitation',async()=>invitations()[0]);
   assert.equal(invitations().length,1);
   const reviewPage=await browser.newPage({ignoreHTTPSErrors:true});
   try {
     const href=invite.text.match(/https:\/\/\S+\/api\/batch-review#[a-f0-9.]+/)[0];
     await reviewPage.goto(href);
     await reviewPage.locator('h1').getByText('Review 4 transports').waitFor();
     const send=reviewPage.getByRole('button',{name:'Send decisions'});
     assert(await send.isDisabled());
     for(const [index,id] of ids.entries()){
       const row=reviewPage.getByRole('group',{name:id,exact:true});
       await row.getByRole('button',{name:index===1?'Reject':'Approve',exact:true}).click();
     }
     assert(await send.isDisabled(),'reject needs a reason');
     await reviewPage.getByRole('textbox', {name:'Rejection reason'}).fill('Wrong release');
     assert(await send.isEnabled());
     const before=await requesterResults();
     assert(before.length===4&&before.every(record=>!record.approvals.length&&!record.rejection));
     await send.click();
     await reviewPage.getByRole('status').getByText('3 approved · 1 rejected. Decisions recorded.').waitFor();
     await reviewPage.reload();
     await reviewPage.getByRole('status').getByText('3 approved · 1 rejected. Decisions recorded.').waitFor();
     const after=await requesterResults();
     assert.equal(after.filter(record=>record.approvals.length===1).length,3);
     assert.equal(after.find(record=>record.transportId===ids[1]).rejection.reason,'Wrong release');
     const recentMail=()=>mailTo('requester@example.test',()=>true).slice(mailBefore);
     const summaries=()=>recentMail().filter(m=>m.subject==='Transport Desk: batch approval results'&&ids.every(id=>m.text.includes(id)));
     await waitFor('one requester summary',async()=>summaries()[0]);
     assert.equal(summaries().length,1);
     assert.equal(recentMail().filter(m=>ids.some(id=>m.subject.includes(id))).length,0);
     console.log('PASS one invitation, only buttons and rejection reason, one send, TD statuses and one requester summary');
   } finally { await reviewPage.close(); }
 }
 if (process.env.TD_BATCH_REVIEW_ONLY === '1') { await verifyBatchReview(); return; }
 console.log('14 A Microsoft-style token refresh saved in the vault does not lock operations');
 execFileSync(nativeNode(worker),['-e',"const v=require('./server/vault.cjs');const c=v.open();c.mail.secrets.refreshToken='rotated-'+Date.now();v.save(c);"],{cwd:path.join(worker,'application'),env:{...env,TRANSPORT_DESK_REQUEST_DIR:dataRoot,...(serverRuntime.vaultBackend?{TD_VAULT_BACKEND:serverRuntime.vaultBackend}:{})},timeout:30000});
 await staysOperational('after a token refresh');

 console.log('15 A real setup change locks operations, names the change and emails the administrators');
 const approverAccount=(await ok('/api/admin')).users.find(u=>u.id==='approver');
 const prdRoute=layout.routes.find(r=>r.from.startsWith('QAS/'));
 const approverInput=permissions=>({id:'approver',name:approverAccount.name,email:approverAccount.email,authType:'email',enabled:true,admin:false,permissions});
 await ok('/api/admin/users',approverInput({...approverAccount.permissions,[prdRoute.id]:[]}));
 const locked=await waitFor('operations lock after a setup change',async()=>{const s=await setupState();return s.operational?null:s},15000);
 assert.match(locked.lockReason,/approver: roles changed for QAS\/200 → PRD\/300/,locked.lockReason);
 assert.doesNotMatch(locked.lockReason,/route-[0-9a-f]{6}/,'route ids never appear in the reason');
 assert.equal((await requestApi('/api/dev')).status,423,'operations are refused while locked');
 const lockMail=await waitFor('administrators are emailed about the lock',async()=>mailTo('admin@example.test',m=>m.subject==='Transport Desk is locked'&&String(m.text).includes('QAS/200 → PRD/300'))[0],20000);
 assert(String(lockMail.text).includes('What to do'),'the lock email says what to do');
 await ok('/api/admin/users',approverInput(approverAccount.permissions));
 await waitFor('operations return when the setup is restored',async()=>(await setupState()).operational,15000);
 assert.equal(mailTo('admin@example.test',m=>m.subject==='Transport Desk is locked').length,1,'one email per lock');

 console.log('16 Overlap warning names the older transport waiting in the same queue and the newer one already imported');
 assert.equal((await (await call('generate',{count:60})).json()).generated,60);
 let ownState;for(let i=0;i<30;i++){ownState=(await requestApi('/api/dev')).body;if(eligibleOf(ownState).length>=3)break;await sleep(500)}
 const qasQueue=(await ok('/api/admin/transports')).queues[route.to];
 const candidates=[...eligibleOf(ownState)].filter(id=>id<commissioningTransport.id).sort((a,b)=>qasQueue.indexOf(a)-qasQueue.indexOf(b));
 assert(candidates.length>=3,'three released transports of the requester are waiting for QAS');
 const [older,newer,stale]=candidates;
 const stateFile=path.join(tmp,'state.json'),labState=JSON.parse(fs.readFileSync(stateFile,'utf8'));
 labState.catalog.E071.push([older,'R3TR','PROG','ZTD_SHARED_PRICING'],[newer,'R3TR','PROG','ZTD_SHARED_PRICING'],[stale,'R3TR','PROG','ZTD_SHARED_REPORT'],[commissioningTransport.id,'R3TR','PROG','ZTD_SHARED_REPORT']);
 fs.writeFileSync(stateFile+'.tmp',JSON.stringify(labState));fs.renameSync(stateFile+'.tmp',stateFile);
 const runAt=new Date(Date.now()+18000).toISOString();
 const ask=async id=>{const r=await requestApi('/api/requests',{routeId:route.id,transportId:id,reason:'Batch and overlap check',runAt});assert.equal(r.status,201,JSON.stringify(r.body));return r.body};
 const newerRequest=await ask(newer),olderRequest=await ask(older),staleRequest=await ask(stale);
 assert.deepEqual(newerRequest.overlap.warnings.map(w=>[w.kind,w.transportId]),[['older-waiting',older]],JSON.stringify(newerRequest.overlap));
 assert(newerRequest.overlap.warnings[0].text.includes(older)&&newerRequest.overlap.warnings[0].text.includes('ZTD_SHARED_PRICING'));
 assert.deepEqual(olderRequest.overlap.warnings,[],'no warning for the transport first in the queue');
 assert.deepEqual(staleRequest.overlap.warnings.map(w=>[w.kind,w.transportId]),[['newer-imported',commissioningTransport.id]],JSON.stringify(staleRequest.overlap));
 assert(Number.isInteger(newerRequest.objectCount)&&newerRequest.objectCount>0,'objects counted');
 const adminView=(await ok('/api/dev')).requests.find(r=>r.id===newerRequest.id);
 assert(adminView.overlap.warnings[0].text.includes(older),'overlap warning is in the request data');
 assert.equal(adminView.statusText,'Waiting for Approver',adminView.statusText);
 const approvalMail=id=>mailTo('approver@example.test',m=>m.subject?.includes(id)&&/\[Ref TD-REPLY-[a-f0-9]{32}\]$/.test(m.subject))[0];
 const newerMail=await waitFor('approval email with the overlap warning',async()=>approvalMail(newer),20000);
 for(const text of ['Warning: Older transport '+older,'Route: '+route.from+' → '+route.to,'asks to import a transport into '+route.to,'Reason: Batch and overlap check','Or just reply to this email:','or REJECT and your reason'])assert(String(newerMail.text).includes(text),'approval email says: '+text);
 assert(String(newerMail.html).includes('Older transport '+older),'phone email shows the warning');

 console.log('17 A plain email reply approves or denies, from Apple Mail, Gmail or Outlook style replies');
 const olderMail=await waitFor('approval email for the older transport',async()=>approvalMail(older),20000),staleMail=await waitFor('approval email for the third transport',async()=>approvalMail(stale),20000);
 assert.equal(await rawIncoming('RE: '+newerMail.subject,'approver@example.test','<div dir="ltr">Approve - checked the overlap</div><div><br></div><hr><div><b>From:</b> Transport Desk<br><b>Sent:</b> Tuesday<br>To reject: reply with REJECT</div>','text/html; charset=utf-8'),202);
 await waitFor('the newer transport is approved first',async()=>(await ok('/api/dev')).requests.find(r=>r.id===newerRequest.id).approvals.length===1,15000);
 await sleep(50);
 assert.equal(await rawIncoming('Re: '+olderMail.subject,'Test approver <approver@example.test>','APPROVE\r\n\r\nSent from my iPhone\r\n\r\n> On 10 Dec 2026, at 10:00, Transport Desk <td@example.test> wrote:\r\n> To reject: reply with REJECT'),202);
 assert.equal(await rawIncoming('Re: '+staleMail.subject,'approver@example.test','Deny: would overwrite the newer pricing report\r\n\r\nOn Tue, 10 Dec 2026 at 10:00, Transport Desk <\r\ntd@example.test> wrote:\r\n> APPROVE'),202);
 assert.equal(await rawIncoming('Re: '+olderMail.subject,'someone@example.test','DENY not mine'),202);
 const decided=await waitFor('decisions recorded',async()=>{const rs=(await ok('/api/dev')).requests;const get=id=>rs.find(r=>r.id===id);return get(olderRequest.id).approvals.length===1&&get(newerRequest.id).approvals.length===1&&get(staleRequest.id).rejection?rs:null},15000);
 const staleDecided=decided.find(r=>r.id===staleRequest.id);
 assert.equal(staleDecided.rejection.reason,'would overwrite the newer pricing report');
 assert.equal(staleDecided.statusText,'Rejected: would overwrite the newer pricing report');
 assert(decided.find(r=>r.id===olderRequest.id).approvals[0].via==='email');
 assert.equal(await rawIncoming('Re: '+olderMail.subject,'approver@example.test','DENY replay'),202);
 assert(!(await ok('/api/dev')).requests.find(r=>r.id===olderRequest.id).rejection,'a replayed reply changes nothing');

 console.log('18 Two approved transports for the same target go in one import call, in approval order (not queue order), with evidence for each');
 const planned=(await ok('/api/dev')).importPlan;
 assert([...planned.later,...planned.nextRun.flatMap(g=>g.transports)].some(t=>t.transportId===older),'the import plan lists what will be imported');
 const both=await waitFor('both transports imported',async()=>{const s=await ok('/api/dev');const a=s.attempts.filter(x=>[olderRequest.id,newerRequest.id].includes(x.requestId));return a.length===2?s:null},60000,1000);
 const ops=[older,newer].map(id=>both.operations.find(o=>o.transportId===id&&[olderRequest.id,newerRequest.id].includes(o.requestId)));
 assert.equal(ops[0].batchId,ops[1].batchId,'one import call');
 assert.deepEqual(ops.map(o=>[o.batchOrder,o.batchSize]),[[1,2],[0,2]],'approval order: the newer transport, approved first, goes first');
 {const sid=ops[0].target.split('/')[0],calls=JSON.parse(fs.readFileSync(path.join(tmp,'state.json'),'utf8')).logs.filter(r=>r.TARSYSTEM===sid&&r.TRSTEP==='I').map(r=>r.TRKORR);assert(calls.indexOf(newer)>=0&&calls.indexOf(newer)<calls.indexOf(older),'SAP received the newer transport first, in approval order: '+calls.join(','));}
 for(const id of [olderRequest.id,newerRequest.id]){const a=both.attempts.find(x=>x.requestId===id);assert.equal(a.code,0);assert(a.steps.length>0,'TPALOG evidence per transport');assert.equal(both.requests.find(r=>r.id===id).statusText,'Imported · Return code 0')}

 console.log('19 Approvers and requesters get confirmation emails after each decision and after the import');
 await waitFor('approver confirmation of approval',async()=>mailTo('approver@example.test',m=>m.subject==='Transport Desk: you approved '+older)[0],20000);
 await waitFor('approver confirmation of denial',async()=>mailTo('approver@example.test',m=>m.subject==='Transport Desk: you rejected '+stale&&String(m.text).includes('would overwrite'))[0],20000);
 await waitFor('approver gets the import result',async()=>mailTo('approver@example.test',m=>m.subject==='Transport Desk: '+older+' — result'&&String(m.text).includes('return code 0: success'))[0],20000);
 for(const [id,event] of [[older,'approved'],[older,'result'],[stale,'rejected']])await waitFor('requester email '+id+' '+event,async()=>mailTo('requester@example.test',m=>m.subject==='Transport Desk: '+id+' — '+event)[0],20000);

 console.log('20 A wrong SAP password gives a plain message naming the user and system, never the password');
 const sapSettings=await ok('/api/admin/sap-setup');
 await ok('/api/admin/sap-setup',{...sapSettings,password:'Wrong-Lab-Password-1'});
 const wrong=await api('/api/admin/test-sap',{});
 assert.equal(wrong.status,502);
 assert(wrong.body.error.startsWith('Logon failed for user TDLAB on DEV/100: wrong password or user locked.'),wrong.body.error);
 assert(wrong.body.error.includes('The TD Simulator already has a different TDLAB password'),wrong.body.error);
 assert(!wrong.body.error.includes('Wrong-Lab-Password-1'),'the password is never shown');
 await ok('/api/admin/sap-setup',{...sapSettings,password:'test-only-pass'});
 assert((await ok('/api/admin/test-sap',{})).pingVerified);
 await staysOperational('a password correction is not a setup change',1000);

 // 0.5.7.6 migration source (GitHub): this full lab run, made on this computer, is exported as a complete TD backup
 // (with the running simulator) and an Owner backup, for restore on another computer and operating system.
 if(process.env.TD_E2E_EXPORT_DIR){
   const out=path.resolve(process.env.TD_E2E_EXPORT_DIR),backupPassword='Migration-test-only-2026!';
   fs.mkdirSync(out,{recursive:true});
   fs.mkdirSync(path.join(home,'.td-rfc-lab'),{recursive:true});fs.writeFileSync(path.join(home,'.td-rfc-lab','desktop-control-token'),'test-only-control-token');
   // TD refuses a backup while SAP activity runs (scheduler, queue refresh): wait for a quiet moment, as an administrator would.
   let exported;for(let i=0;i<60;i++){exported=await api('/api/admin/backup/export',{mode:'complete',password:backupPassword});if(exported.status!==409)break;await sleep(2000);}
   assert.equal(exported.status,200,JSON.stringify(exported.body).slice(0,300));assert.equal(exported.body.simulator,true,'the running simulator is in the backup');
   assert(exported.body.savedAs&&fs.existsSync(exported.body.savedAs)&&path.basename(path.dirname(exported.body.savedAs))==='backups','0.5.7.7: TD Server keeps the backup in its backups folder');
   fs.writeFileSync(path.join(out,'TD-complete.tdbak'),exported.body.archive);
   const ownerBackup=control('owner-backup',{password:backupPassword,confirm:backupPassword,reveal:false});
   fs.copyFileSync(ownerBackup.path,path.join(out,'TD-Owner-authority.tdowner'));
   const requests=(await api('/api/requests')).body;
   fs.writeFileSync(path.join(out,'expected.json'),JSON.stringify({platform:process.platform,backupPassword,ownerPassphrase:passphrase,admin:{id:'admin',password:newPassword},requester:{id:requesterId,password:'Maple!Harbor-57-Lab'},
     keyId:ownerBackup.keyId,issued:ownerBackup.issued,license:keys.license,adminKey:keys.admin,organization:'E2E lab',mailGateway:{token,address:mailAddress},requests:Array.isArray(requests)?requests.length:(requests.requests||[]).length,
     publicAuthority:fs.readFileSync(path.join(home,'.transportdesk-owner','owner-public.json'),'utf8')},null,2));
   console.log('PASS exported this full lab run (complete backup with simulator, Owner backup) for migration to another computer');
   return;   // the export job ends here; the certificate-renewal and SAP-outage step runs in every other run
 }
 console.log('21 A certificate near expiry is renewed at start with the same CA, and startup retries through an SAP outage');
 assert(!service(client,'stop').running);assert(!service(worker,'stop').running);
 const certs=require(path.join(worker,'application','shared','certificates.cjs'));
 const tlsFiles=[serverRuntime,clientRuntime].map(r=>({key:r.key,cert:r.cert,root:r.caCert,rootBytes:fs.readFileSync(r.caCert)}));
 for(const f of tlsFiles)await certs.issueLeaf({rootKey:path.join(path.dirname(f.root),'root.key'),rootCert:f.root,key:f.key,cert:f.cert,...certs.coverage(f.cert),validDays:10});
 sim.kill('SIGTERM');await once(sim,'exit');
 const outageEnv={...env,TD_STARTUP_RETRY_MS:'2000',TD_STARTUP_ALERT_MS:'3000',TD_STARTUP_MAIL_WAIT_MS:'30000'};
 const startWith=(p,e)=>JSON.parse(execFileSync(nativeNode(p),['-e','Promise.resolve(require("./service.cjs").start()).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e);process.exit(1)})'],{cwd:p,env:e,encoding:'utf8',timeout:90000}));
 assert(startWith(worker,outageEnv).running);assert(service(client,'start').running);
 const servedCertificate=port=>new Promise((resolve,reject)=>{const socket=tls.connect({host:'127.0.0.1',port,servername:'localhost',rejectUnauthorized:false},()=>{const c=socket.getPeerX509Certificate();socket.end();resolve(c)});socket.on('error',reject)});
 for(const [index,port] of [[0,Number(new URL(server).port)],[1,Number(new URL(origin).port)]]){
   const served=await servedCertificate(port),f=tlsFiles[index];
   assert(Date.parse(served.validTo)>Date.now()+300*86400000,'renewed certificate is served without a manual step');
   assert(served.verify(new (require('node:crypto').X509Certificate)(f.rootBytes).publicKey),'signed by the same local CA');
   assert.deepEqual(fs.readFileSync(f.root),f.rootBytes,'the local CA did not change');
 }
 await signIn(page,'admin',newPassword);
 const outage=await waitFor('startup reports the SAP outage plainly',async()=>{const s=await setupState();return s.startup?.lastFailure?s:null},30000);
 assert.equal(outage.operational,false);
 assert(outage.startup.lastFailure.startsWith('Cannot reach SAP system DEV at 127.0.0.1:3300 (nothing is answering)'),outage.startup.lastFailure);
 assert(outage.lockReason.includes('tries again automatically'),outage.lockReason);
 const down=await api('/api/admin/test-sap',{});
 assert.equal(down.status,502);assert(down.body.error.startsWith('Cannot reach SAP system DEV at 127.0.0.1:3300 (nothing is answering)'),down.body.error);
 await waitFor('administrators are told TD is still locked after a restart',async()=>mailTo('admin@example.test',m=>m.subject==='Transport Desk is still locked after a restart'&&String(m.text).includes('Cannot reach SAP system DEV'))[0],30000);
 sim=spawn(python,[installed?path.join(installed,'simulator','application','start_lab.py'):'TD-Simulator/start_lab.py','--state-file',path.join(tmp,'state.json')],{env:{...env,TD_LAB_TRANS_DIR:path.join(tmp,'trans'),TD_LAB_RFC_PASSWORD:'test-only-pass',TD_LAB_CONTROL_TOKEN:'test-only-control-token'},stdio:'ignore'});
 await waitFor('operations unlock when SAP is back',async()=>(await setupState()).operational,60000);
 assert((await setupState()).startup.attempts>=2,'startup retried');
 await signIn(requester,requesterId,'Maple!Harbor-57-Lab');
 await verifyBatchReview();
 console.log('PASS live five-component onboarding, startup gate, RFC discovery and restart');
 // 0.5.7.6: every file TD Server keeps after this full lab run is in the complete backup or deliberately left out.
 {
   const coverage=require(path.join(worker,'application','server','backup.cjs')),rows=[],unknown=[];
   (function walk(dir,prefix){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const name=prefix+e.name;if(e.isDirectory())walk(path.join(dir,e.name),name+'/');else{const c=coverage.classify(name);rows.push((c||'NOT COVERED')+'  '+name);if(!c)unknown.push(name);}}})(dataRoot,'');
   fs.mkdirSync('test-results',{recursive:true});fs.writeFileSync(path.join('test-results','backup-coverage.txt'),rows.sort().join('\n')+'\n');
   assert.deepEqual(unknown,[],'files TD writes that are neither backed up nor deliberately excluded');
   console.log('PASS backup coverage: all '+rows.length+' files TD Server wrote in the full lab run are in the complete backup ('+rows.filter(r=>r.startsWith('backup')).length+') or deliberately left out ('+rows.filter(r=>r.startsWith('excluded')).length+')');
 }
}catch(e){if(browser){for(const context of browser.contexts())for(const page of context.pages()){console.error('UI feedback:',await page.locator('#message, .status:not(:empty)').allTextContents().catch(()=>[]));await page.screenshot({path:path.join('test-results','failure.png'),fullPage:true}).catch(()=>{});}}
 for(const log of [path.join(home,'.transportdesk-client','desktop-launch.log'),path.join(home,process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs','desktop-launch.log')]){
  if(fs.existsSync(log))console.error(path.basename(path.dirname(log))+':',fs.readFileSync(log,'utf8').slice(-2600));
 }
 throw e}finally{if(browser)await browser.close();for(const p of [client,worker])try{service(p,'stop')}catch{}if(smtp)smtp.close();await Promise.allSettled([...pending]);if(sim)sim.kill();fs.rmSync(tmp,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
