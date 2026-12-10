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
 assert(control('owner-create',{passphrase,confirm:passphrase}).keyId);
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
 let ready=false;for(let i=0;i<80;i++){try{ready=(await call('status')).ok;if(ready)break}catch{}await sleep(250)}assert(ready,'simulator readiness');
 assert.equal((await (await call('generate',{count:50})).json()).generated,50);
 console.log('03 Server and separate client configure/start using actual desktop service layer');
 service(worker,'configure',{bind:'127.0.0.1',publicOrigin:origin,serverUrl:server});assert(service(worker,'start').running);
 const ca=service(client,'defaults').serverCaCert;assert(ca,'server CA discovery');
 service(client,'configure',{bind:'127.0.0.1',publicOrigin:origin,serverUrl:server,serverCaCert:ca});assert(service(client,'start').running);
 console.log('04 Actual browser activation, invalid key, confirmation, bootstrap and login');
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
  const release=organizer.locator('article:has(button)').first();
  await docs.shot(organizer,'organizer-release',release);
  await organizer.close();
 }
 await page.goto(origin);
 await docs.shot(page,'activation','#activation');
 const activation=page.locator('#activation-form textarea');await activation.fill(keys.license+'x');await page.locator('#activation-form button').click();await page.waitForTimeout(500);assert(await activation.isVisible(),'invalid key must not advance');
 await activation.fill(keys.license);await page.locator('#activation-form button').click();await page.locator('#bootstrap').waitFor({state:'visible'});await page.waitForFunction(()=>document.querySelector('#bootstrap .inline-action-feedback')?.textContent.includes('activated successfully'));
 await docs.shot(page,'administrator','#bootstrap');
 for(const [k,v] of Object.entries({setupKey:keys.admin,id:'admin',name:'Test Admin',email:'admin@example.test',password,confirmPassword:password}))await page.locator('#bootstrap-form [name='+k+']').fill(v);
 await page.locator('#bootstrap-form [name=password]').fill('admin-invalid-password-123');await page.locator('#bootstrap-form [name=confirmPassword]').fill('admin-invalid-password-123');await page.locator('#bootstrap-form button').click();await page.waitForFunction(()=>document.querySelector('#bootstrap-form .inline-action-feedback')?.textContent.includes('does not contain the user ID'));await page.locator('#bootstrap-form [name=password]').fill(password);await page.locator('#bootstrap-form [name=confirmPassword]').fill(password);await page.locator('#bootstrap-form button').click();await page.waitForFunction(()=>document.querySelector('#setup-view .inline-action-feedback')?.textContent.includes('Administrator created successfully'));await page.locator('#workspace').waitFor({state:'visible'});assert.equal(await page.locator('#sign-in').isVisible(),false,'bootstrap automatically signs in');await page.locator('#session').getByRole('button',{name:'Sign out'}).click();await page.locator('#sign-in').waitFor({state:'visible'});await page.locator('#sign-in .inline-action-feedback').getByText('Signed out.',{exact:true}).waitFor();assert.equal(await page.locator('#session button').count(),0);
 await docs.shot(page,'signin','#sign-in');
 await page.locator('#demo-sign-in [name=user]').fill('admin');await page.locator('#demo-sign-in [name=password]').fill(password);await page.locator('#demo-sign-in button').click();
 const api=async(route,data)=>page.evaluate(async({route,data})=>{const r=await fetch(route,{method:data===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()}},{route,data});
 let session;for(let i=0;i<40;i++){session=await api('/api/session');if(session.body.user)break;await sleep(250)}assert(session.body.user,'authenticated session');
 console.log('05 Startup gate rejects operations until commissioning');
 const setup=await api('/api/setup');assert.equal(setup.body.operational,false);assert.notEqual((await api('/api/dev')).status,200);
 console.log('06 Real RFC credentials, ping and landscape discovery');
 const cfg={sid:'DEV',host:'127.0.0.1',sysnr:'00',client:'100',port:'3300',user:'TDLAB',password:'test-only-pass'};
 await page.setViewportSize({width:1175,height:806});
 await page.evaluate(()=>document.documentElement.dataset.text='extra');
 const connection = page.locator('#sap-setup-form');
 await connection.waitFor({state:'visible'});
 assert(await page.locator('.brand-mark img').evaluate(img=>img.complete&&img.naturalWidth>0));
 fs.mkdirSync('test-results',{recursive:true});
 await page.screenshot({path:path.join('test-results','wizard-large-text.png')});
 const sid = connection.locator('[name=sid]');
 assert.equal(await sid.inputValue(),'','initial RFC values remain blank');
 for(const [key,value] of Object.entries(cfg)) await connection.locator('[name='+key+']').fill(value);
 await connection.getByRole('button',{name:'Save protected SAP connection'}).click();
 await page.locator('#sap-connection-status').getByText('Connection saved.',{exact:false}).waitFor();
 await connection.getByRole('button',{name:'Test genuine SAP RFC connection'}).click();
 await page.locator('#sap-connection-status').getByText('Connection verified · DEV / 100').waitFor();
 if(process.env.GITHUB_REF_NAME==='td-e2e-validation-055'){
   await page.evaluate(()=>{document.documentElement.dataset.text='normal';document.documentElement.dataset.theme='light';});
   await connection.screenshot({path:path.join('test-results','guide-rfc.png')});
 }
 const discovery=await api('/api/setup/discover',{});assert.equal(discovery.status,200,JSON.stringify(discovery.body));assert(discovery.body.candidates.length>0,'RFC route candidates');
 
 console.log('07 Complete wizard, configure independent approver and verify actual email');
 const ok=async(route,data)=>{const r=await api(route,data);assert(r.status>=200&&r.status<300,route+' '+JSON.stringify(r));return r.body};
 const step=n=>ok('/api/setup/wizard',{step:n,confirm:true});
 await page.locator('#wizard-next').click();
 await page.locator('#setup-discover').click();
 await page.locator('#discovery-route').waitFor({state:'visible'});
 await docs.shot(page,'discovery-inventory','#discovery-results');
 await page.evaluate(()=>document.documentElement.dataset.text='extra');
 const routeConfirm=page.locator('#save-discovery-mappings');
 await routeConfirm.click();
 const routeFeedback=page.locator('#save-discovery-mappings + .inline-action-feedback');
 await routeFeedback.getByText('Enter three-digit SAP clients',{exact:false}).waitFor();
 assert.equal(await page.locator('#message').isVisible(),false);
 const sidClients={DEV:'100',QAS:'200',PRD:'300'},sys={DEV:'00',QAS:'01',PRD:'02'};
 for(const [index,c] of discovery.body.candidates.entries()){
   await page.locator('#discovery-route').selectOption(String(index));
   const group=page.locator('#discovery-mappings > fieldset').nth(index);
   for(const [side,system] of [['source',c.from],['target',c.to]]){
     const client=group.locator('[name='+side+'Client]');
     if(await client.isEditable())await client.fill(sidClients[system]);
     for(const [name,value] of Object.entries({host:'127.0.0.1',sysnr:sys[system],port:String(3300+Number(sys[system]))}))await group.locator('[name='+side+name+']').fill(value);
   }
   await group.locator('[name=isProduction]').setChecked(c.to==='PRD');
 }
 await routeConfirm.click();
 await routeFeedback.getByText('Route clients confirmed.',{exact:false}).waitFor();
 if(process.env.GITHUB_REF_NAME==='td-e2e-validation-055'){
   await page.setViewportSize({width:1175,height:1500});
   await page.evaluate(()=>{document.documentElement.dataset.text='normal';document.documentElement.dataset.theme='light';});
   await routeFeedback.scrollIntoViewIfNeeded();
   await page.evaluate(()=>{ document.querySelector('#setup-view .wizard-footer').style.position='static'; });
   assert(await routeFeedback.evaluate(node=>node.contains(document.elementFromPoint(node.getBoundingClientRect().left+12,node.getBoundingClientRect().top+12))),'route confirmation is in view');
   const buttonBox=await routeConfirm.boundingBox(), feedbackBox=await routeFeedback.boundingBox();
   await page.screenshot({path:path.join('test-results','guide-discovery.png')});
   fs.writeFileSync(path.join('test-results','guide-discovery-box.json'),JSON.stringify({left:Math.max(0,Math.floor(buttonBox.x-8)),top:Math.max(0,Math.floor(buttonBox.y-112)),right:Math.ceil(Math.max(buttonBox.x+buttonBox.width,feedbackBox.x+feedbackBox.width)+9),bottom:Math.ceil(feedbackBox.y+feedbackBox.height+12)}));
   await page.evaluate(()=>{ document.querySelector('#setup-view .wizard-footer').style.removeProperty('position'); });
   await page.setViewportSize({width:1175,height:806});
 }
 assert.equal(await page.locator('#message').isVisible(),false);
 const catalogResponse=await ok('/api/admin');
 const layout={routes:catalogResponse.routes};
 await page.locator('#wizard-next').click();
 await page.locator('#setup-route-options input[name=routes]').first().waitFor();
 for(const box of await page.locator('#setup-route-options input[name=routes]').all()) await box.check();
 await docs.shot(page,'routes','#setup-settings-form');
 await page.getByRole('button',{name:'Save setup choices'}).click();
 await page.locator('#setup-settings-form .inline-action-feedback').getByText('Setup choices saved.',{exact:false}).waitFor();
 await page.locator('#wizard-next').click();
 if(docs.enabled){
   const sso=page.locator('#sso-setup-form select[name=type]');
   await docs.shot(page,'sso-local','#sso-setup-form');
   for(const option of ['entra','oidc']){
     await sso.selectOption(option);
     await docs.shot(page,'sso-'+option,'#sso-setup-form');
   }
   await sso.selectOption('none');
 }
 await page.locator('#sso-setup-form button').click();
 await page.locator('#sso-setup-form .inline-action-feedback').getByText('Company sign-in settings saved.',{exact:false}).waitFor();
 await page.locator('#wizard-next').click();
 if(docs.enabled){
   await docs.shot(page,'users-wizard','[data-wizard-step="4"]');
   await page.locator('#setup-users').click();
   await docs.shot(page,'policy','#approval-policy-form');
   await docs.shot(page,'override-settings','#override-token-form');
   const kind=page.locator('#access-form select[name=authType]');
   for(const option of ['local','sso','email']){
     if(option==='sso')await kind.locator('option[value=sso]').evaluate(node=>{node.disabled=false;});
     await kind.selectOption(option);
     await docs.shot(page,'account-'+option,'#access-form');
   }
   await page.evaluate(()=>refreshSetup(true));
 }
 const catalog=await ok('/api/admin/transports');
 console.log('Catalog shape',Object.keys(catalog));
 const transports=Array.isArray(catalog)?catalog:catalog.transports||catalog.catalog||catalog.samples||catalog.requests;
 assert(Array.isArray(transports)&&transports.length,'RFC catalog');
 const released=transports.filter(t=>['Released','Released (protected)'].includes(t.status));assert(released.length>3,'released test transports');
 const groups=Object.groupBy(released,t=>t.owner);const ownerId=Object.keys(groups).sort((a,b)=>groups[b].length-groups[a].length)[0];
 await ok('/api/admin/users',{id:'requester',name:'Test requester',email:'requester@example.test',authType:'local',enabled:true,admin:false,sapUserId:ownerId,password:'Cedar!Mountain-92-Lab',confirmPassword:'Cedar!Mountain-92-Lab',permissions:Object.fromEntries(layout.routes.map(r=>[r.id,['request']]))});
 await ok('/api/admin/users',{id:'approver',name:'Test approver',email:'approver@example.test',authType:'email',enabled:true,admin:false,permissions:Object.fromEntries(layout.routes.map(r=>[r.id,r.approvers]))});
 if(docs.enabled)await ok('/api/admin/users',{id:'appapprover',name:'Lab app approver',email:'appapprover@example.test',authType:'local',password:'Illustration-Approver-98!',confirmPassword:'Illustration-Approver-98!',enabled:true,admin:false,permissions:Object.fromEntries(layout.routes.map(r=>[r.id,r.approvers]))});
 await ok('/api/admin/approval-policy',{requirePrdMfa:false});await step(4);
 if(docs.enabled){
   await page.evaluate(()=>refreshSetup(true));
   await docs.shot(page,'mail-wizard','[data-wizard-step="5"]');
   await page.locator('#setup-mail').click();
   const provider=page.locator('#mail-setup-form select[name=provider]');
   for(const option of ['gmail','icloud','microsoft','custom','gateway','graph','workspace','disabled']){
     await provider.selectOption(option);
     await docs.shot(page,'mail-'+option,'#mail-setup-form');
   }
   await docs.shot(page,'mail-settings','#email-settings-form');
   await page.evaluate(()=>refreshSetup(true));
 }
 const token='test-only-gateway-token-'.padEnd(48,'X');
 const mailAddress='td@example.test';
 const messages=[];
 const tls=require('node:tls'),https=require('node:https');
 const {simpleParser}=require(path.join(worker,'application/server/node_modules/mailparser'));
 const incoming=(subject,from,reason='',auth=token)=>new Promise((resolve,reject)=>{
 const req=https.request(server+'/api/mail/incoming',{method:'POST',ca:fs.readFileSync(ca),headers:{Authorization:'Bearer '+auth,'Content-Type':'message/rfc822'}},r=>{r.resume();r.on('end',()=>resolve(r.statusCode))});req.on('error',reject);req.end('From: '+from+'\r\nTo: '+mailAddress+'\r\nSubject: '+subject+'\r\n\r\nReason: '+reason+'\r\n'.replaceAll('\\\\r\\\\n','\r\n'))});
 smtp=tls.createServer({key:fs.readFileSync(path.join(tmp,'smtp-key.pem')),cert:fs.readFileSync(path.join(tmp,'smtp-cert.pem'))},socket=>{socket.setEncoding('utf8');socket.write('220 test SMTP\r\n');let buf='',data=false,lines=[];socket.on('data',chunk=>{buf+=chunk;let i;while((i=buf.indexOf('\r\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+2);if(data){if(line==='.') {data=false;socket.write('250 accepted\r\n');const raw=lines.join('\r\n');lines=[];simpleParser(raw).then(m=>{messages.push(m);if(m.subject?.startsWith('TD-REPLY VERIFY'))(()=>{const task=new Promise(r=>setTimeout(r,300)).then(()=>incoming(m.subject,mailAddress));pending.add(task);task.catch(console.error).finally(()=>pending.delete(task));})()}).catch(console.error)}else lines.push(line);continue}if(/^DATA/i.test(line)){data=true;socket.write('354 send content\r\n')}else if(/^QUIT/i.test(line)){socket.end('221 bye\r\n')}else socket.write('250 OK\r\n')}});socket.on('error',()=>{})});
 await new Promise(r=>smtp.listen(18465,'127.0.0.1',r));smtp.unref();
 await ok('/api/admin/mail-setup',{provider:'gateway',smtpHost:'127.0.0.1',smtpPort:18465,smtpSecure:true,smtpFrom:mailAddress,imapAddress:mailAddress,gatewayToken:token});
 await ok('/api/setup/mail-test',{});for(let i=0;i<30;i++){if((await ok('/api/setup')).mailVerification.verified)break;await sleep(500)}assert((await ok('/api/setup')).mailVerification.verified,'round-trip mail verification');await step(5);
 if(docs.enabled){
   await page.evaluate(()=>refreshSetup(true));
   await docs.shot(page,'commission','#setup-proof-form');
 }
 console.log('08 Commission actual RFC imports and enable operations');
 const ordered=[...layout.routes].sort((a,b)=>['DEV','QAS','PRD'].indexOf(a.from.slice(0,3))-['DEV','QAS','PRD'].indexOf(b.from.slice(0,3)));
 let commissioningTransport;
 for(const route of ordered){console.log('Proving route',route.from,route.to);const candidates=commissioningTransport?[commissioningTransport]:released;let proven=false;for(const t of candidates){const r=await api('/api/setup/prove',{routeId:route.id,transportId:t.id,confirm:true});if(r.status===200){proven=true;commissioningTransport=t;break}console.log('Commissioning candidate rejected',t.id,r.body.error)}assert(proven,'commissioning import '+route.from+' → '+route.to)}
 await ok('/api/setup/validate',{});
 if(docs.enabled){
   await page.evaluate(()=>refreshSetup(true));
   await page.locator('#setup-checks').evaluate(node=>{node.style.maxHeight='none';});
   await docs.shot(page,'validation','#setup-checks');
   await docs.shot(page,'enable','#setup-complete');
 }
 assert((await ok('/api/setup/complete',{})).operational);
 console.log('09 Requester login, ownership, email approval, import, report exports');
 await page.reload();
 await page.locator('#show-reports').click();
 await page.locator('#report-summary').getByText('matching records',{exact:false}).waitFor();
 await docs.shot(page,'report-filters','#report-filters');
 await docs.shot(page,'report-tools','.report-tools');
 const csvButton=page.locator('#report-csv');
 await page.route('**/api/reports?*format=csv*',route=>route.fulfill({status:503,json:{error:'Test export unavailable.'}}),{times:1});
 await csvButton.click();
 await page.locator('#report-csv + .inline-action-feedback.error').getByText('Test export unavailable.').waitFor();
 const downloadPromise=page.waitForEvent('download');
 await csvButton.click();
 assert.match((await downloadPromise).suggestedFilename(),/\.csv$/);
 await page.locator('#report-csv + .inline-action-feedback').getByText('Download started.').waitFor();
 await page.locator('#show-work').click();
 assert(await page.locator('.operations-panes').isVisible());
 await page.screenshot({path:path.join('test-results','transport-operations.png')});
 const requester=await browser.newPage({ignoreHTTPSErrors:true});await requester.goto(origin);
 await requester.locator('#demo-sign-in [name=user]').fill('requester');await requester.locator('#demo-sign-in [name=password]').fill('Cedar!Mountain-92-Lab');await requester.locator('#demo-sign-in button').click();
 const requestApi=async(route,data)=>requester.evaluate(async({route,data})=>{const r=await fetch(route,{method:data===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()}},{route,data});
 let state;for(let i=0;i<30;i++){state=await requestApi('/api/dev');if(state.status===200)break;await sleep(500)}
 assert.equal(state.status,200,JSON.stringify(state.body));
 if(process.env.GITHUB_REF_NAME==='td-e2e-validation-055'){
   await requester.evaluate(()=>{document.documentElement.dataset.text='normal';document.documentElement.dataset.theme='light';});
   await requester.locator('#work-view').waitFor({state:'visible'});
   await requester.locator('#work-view').screenshot({path:path.join('test-results','guide-operations.png')});
 }
 const route=layout.routes.find(r=>r.from.startsWith('DEV/'));const eligible=state.body.eligibleByRoute[route.id];assert(eligible.length,'owner has eligible transports');
 if(docs.enabled){
   const move=requester.locator('#request');
   await move.locator('select[name=routeId]').selectOption(route.id);
   await move.locator('select[name=transportId]').selectOption(eligible[0]);
   await move.locator('textarea[name=reason]').fill('Lab acceptance test');
   await docs.shot(requester,'move-request','#request');
 }
 const payload={routeId:route.id,transportId:eligible[0],reason:'E2E release request',runAt:new Date(Date.now()+15000).toISOString()};
 const record=await requestApi('/api/requests',payload);assert.equal(record.status,201,JSON.stringify(record.body));assert.notEqual((await requestApi('/api/requests',payload)).status,201);
 if(docs.enabled){
   const myRequest=requester.locator('#request-'+record.body.id);
   await requester.reload();
   await docs.shot(requester,'requester-pending',myRequest);
   await myRequest.locator('summary').getByText('Withdraw request',{exact:true}).click();
   await docs.shot(requester,'requester-withdraw',myRequest);
   const appApprover=await browser.newPage({ignoreHTTPSErrors:true});
   await appApprover.goto(origin);
   await appApprover.locator('#demo-sign-in [name=user]').fill('appapprover');
   await appApprover.locator('#demo-sign-in [name=password]').fill('Illustration-Approver-98!');
   await appApprover.locator('#demo-sign-in button').click();
   const review=appApprover.locator('#request-'+record.body.id+'-review');
   await docs.shot(appApprover,'approver-review',review);
   await review.locator('textarea').fill('Destination validation is incomplete.');
   await docs.shot(appApprover,'approver-deny',review);
   await appApprover.close();
 }
 assert.notEqual((await requestApi('/api/approve',{id:record.body.id,role:route.approvers[0],decision:'approve'})).status,200);
 const mailForApprover=()=>messages.find(m=>m.subject?.includes(payload.transportId)&&String(m.text).includes('APPROVE')&&m.to?.value?.some(recipient=>recipient.address==='approver@example.test'));
 let approval;for(let i=0;i<40;i++){const m=mailForApprover();if(m){approval=decodeURIComponent(m.text).match(/TD-REPLY APPROVE [a-f0-9]{64}\.[a-f0-9]{64}/i)?.[0];if(approval)break}await sleep(500)}assert(approval,'actual approval email');
 if(docs.enabled){
   const message=mailForApprover();
   assert(message,'approval example email received');
   await docs.email(browser,message);
 }
 assert.equal(await incoming(approval,'approver@example.test','approved','invalid'),401);
 assert.equal(await incoming(approval,'approver@example.test','approved'),202);
 const updated=(await requestApi('/api/dev')).body.requests.find(r=>r.id===record.body.id);assert.equal(updated.approvals.length,1);
 assert.equal(await incoming(approval,'approver@example.test','replay'),202);
 assert.equal((await requestApi('/api/dev')).body.requests.find(r=>r.id===record.body.id).approvals.length,1);
 if(docs.enabled){
   await page.reload();
   const implementation=page.locator('#request-'+record.body.id);
   await docs.shot(page,'implementor-start',implementation);
   await docs.shot(page,'implementor-queue',page.locator('#queues .queue').filter({hasText:'QAS/200'}).first());
 }
 await sleep(Math.max(0, Date.parse(payload.runAt) - Date.now()) + 500);
 {
   // Import now: administrators only, and only for the exact list they were shown.
   assert.equal((await requestApi('/api/import-now',{confirm:{target:route.to,requestIds:[record.body.id],transportIds:[payload.transportId]}})).status,403,'requesters cannot import now');
   assert.equal((await api('/api/import-now',{})).status,400,'import now needs a confirmation');
   assert.equal((await api('/api/import-now',{confirm:{target:route.to,requestIds:[record.body.id],transportIds:['DEVK999999']}})).status,409,'import now refuses a list that differs from what is due');
   const plan=(await ok('/api/dev')).importPlan,due=plan.importNow.find(item=>item.target===route.to);
   if(due)await ok('/api/import-now',{confirm:{target:due.target,requestIds:due.requestIds,transportIds:due.transportIds}});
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
 if(docs.enabled){
   await requester.reload();
   await docs.shot(requester,'requester-completed',requester.locator('#request-'+record.body.id));
   await page.reload();
   const evidence=page.locator('#history article').filter({hasText:payload.transportId}).first();
   await evidence.getByText('View detailed log',{exact:true}).click();
   await docs.shot(page,'implementor-log',evidence);
 }
 const reports=await ok('/api/reports');assert(reports.total>0);
 for(const format of ['csv','xlsx']){const res=await page.request.get(origin+'/api/reports?format='+format);assert(res.ok());const bytes=await res.body();assert(bytes.length>30);if(format==='xlsx')assert.equal(bytes.subarray(0,2).toString(),'PK');else assert(bytes.toString().includes(payload.transportId))}
 if(docs.enabled){
   await page.locator('#show-reports').click();
   await page.locator('#report-summary').getByText('matching records',{exact:false}).waitFor();
   await docs.shot(page,'report-register','#reports-view');
   await page.locator('#show-transports').click();
   await docs.shot(page,'management','#transports-view');
   await docs.shot(page,'queue-add','#add-queue-form');
   await page.evaluate(()=>document.querySelector('#show-override').click());
   await docs.shot(page,'override-approval','#override-view');
   await page.locator('#show-work').click();
   await docs.shot(page,'import-history','section:has(> #history)');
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
 await page.reload();const persisted=await api('/api/session');assert(persisted.body.licensing.activated);assert.equal(persisted.body.bootstrapRequired,false);if(!persisted.body.user){await page.locator('#demo-sign-in [name=user]').fill('admin');await page.locator('#demo-sign-in [name=password]').fill(password);await page.locator('#demo-sign-in button').click();for(let i=0;i<40;i++){if((await api('/api/session')).body.user)break;await sleep(250)}assert((await api('/api/session')).body.user,'administrator can sign in after restart')}for(let i=0;i<60;i++){if((await ok('/api/setup')).operational)break;await sleep(500)}assert((await ok('/api/setup')).operational,'startup revalidation must restore operations');assert.deepEqual(errors,[]);
 console.log('11 Recover the local administrator and retain activation and transport records');
 const dataRoot = path.join(home,process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS/data' : '.transportdesk-cs/data');
 const savedFiles = ['activation.json','access.json','commissioning.json',path.join('requests',record.body.id+'.json')];
 const originalFiles = savedFiles.map(file => fs.readFileSync(path.join(dataRoot,file)));
 const newPassword = 'Sunset!Gate-24-Lab';
 const recovery = {userId:'admin', setupKey:keys.admin, password:newPassword, confirmPassword:newPassword};
 assert(!service(client,'stop').running);
 assert(!service(worker,'stop').running);
 const recover = input => JSON.parse(execFileSync(nativeNode(worker), [path.join(worker,'control.cjs'),'recover-administrator'], {
   input:JSON.stringify(input), env, encoding:'utf8', timeout:60000
 }));
 assert.throws(() => recover({...recovery,setupKey:'invalid'}), /valid|key/i);
 assert.equal(recover(recovery).userId,'admin');
 assert(service(worker,'start').running);
 assert(service(client,'start').running);
 await page.reload();
 await page.locator('#demo-sign-in [name=user]').fill('admin');
 await page.locator('#demo-sign-in [name=password]').fill(password);
 await page.locator('#demo-sign-in button').click();
 await page.locator('#demo-sign-in .inline-action-feedback.error').getByText('Invalid user ID or password.',{exact:false}).waitFor();
 await page.locator('#demo-sign-in [name=password]').fill(newPassword);
 await page.locator('#demo-sign-in button').click();
 await page.locator('#workspace').waitFor({state:'visible'});
 const recovered = await api('/api/session');
 assert(recovered.body.licensing.activated);
 assert.equal(recovered.body.user.id,'admin');
 for(const [index,file] of savedFiles.entries()) assert.deepEqual(fs.readFileSync(path.join(dataRoot,file)),originalFiles[index],file+' survives recovery');
 const setupState=async()=>(await ok('/api/setup'));
 const staysOperational=async(label,ms=2000)=>{const until=Date.now()+ms;while(Date.now()<until){const s=await setupState();assert(s.operational,label+': '+s.lockReason);await sleep(500)}};
 const waitFor=async(label,check,ms=30000,step=500)=>{const until=Date.now()+ms;let last;while(Date.now()<until){last=await check();if(last)return last;await sleep(step)}assert.fail(label)};
 const mailTo=(address,test)=>messages.filter(m=>m.to?.value?.some(r=>r.address===address)&&test(m));
 const signIn=async(p,user,pw)=>{await p.goto(origin);await p.locator('#demo-sign-in [name=user]').fill(user);await p.locator('#demo-sign-in [name=password]').fill(pw);await p.locator('#demo-sign-in button').click();await p.locator('#workspace').waitFor({state:'visible'})};
 const rawIncoming=(subject,from,body,type='text/plain; charset=utf-8')=>new Promise((resolve,reject)=>{const req=https.request(server+'/api/mail/incoming',{method:'POST',ca:fs.readFileSync(ca),headers:{Authorization:'Bearer '+token,'Content-Type':'message/rfc822'}},r=>{r.resume();r.on('end',()=>resolve(r.statusCode))});req.on('error',reject);req.end('From: '+from+'\r\nTo: '+mailAddress+'\r\nSubject: '+subject+'\r\nContent-Type: '+type+'\r\n\r\n'+body+'\r\n')});
 const serverRoot=path.dirname(dataRoot),serverRuntime=JSON.parse(fs.readFileSync(path.join(serverRoot,'runtime.json'))),clientRuntime=JSON.parse(fs.readFileSync(path.join(home,'.transportdesk-client','runtime.json')));
 await waitFor('operations available after the restart',async()=>(await setupState()).operational,60000);
 console.log('12 Recovering the administrator password does not lock operations');
 await staysOperational('after administrator password recovery',1500);

 console.log('13 A user changing their own password does not lock operations');
 await signIn(requester,'requester','Cedar!Mountain-92-Lab');
 const changedPassword=await requestApi('/auth/password',{currentPassword:'Cedar!Mountain-92-Lab',password:'Maple!Harbor-57-Lab',confirmPassword:'Maple!Harbor-57-Lab'});
 assert.equal(changedPassword.status,200,JSON.stringify(changedPassword.body));
 await staysOperational('after a user password change');
 await signIn(requester,'requester','Maple!Harbor-57-Lab');

 console.log('14 A Microsoft-style token refresh saved in the vault does not lock operations');
 execFileSync(nativeNode(worker),['-e',"const v=require('./server/vault.cjs');const c=v.open();c.mail.secrets.refreshToken='rotated-'+Date.now();v.save(c);"],{cwd:path.join(worker,'application'),env:{...env,TRANSPORT_DESK_REQUEST_DIR:dataRoot,...(serverRuntime.vaultBackend?{TD_VAULT_BACKEND:serverRuntime.vaultBackend}:{})},timeout:30000});
 await staysOperational('after a token refresh');

 console.log('15 A real setup change locks operations, names the change and emails the administrators');
 const approverAccount=(await ok('/api/admin')).users.find(u=>u.id==='approver');
 const prdRoute=layout.routes.find(r=>r.from.startsWith('QAS/'));
 const approverInput=permissions=>({id:'approver',name:approverAccount.name,email:approverAccount.email,authType:'email',enabled:true,admin:false,permissions});
 await ok('/api/admin/users',approverInput({...approverAccount.permissions,[prdRoute.id]:[]}));
 const locked=await waitFor('operations lock after a setup change',async()=>{const s=await setupState();return s.operational?null:s},15000);
 assert.match(locked.lockReason,/account approver: roles changed for QAS\/200 → PRD\/300/,locked.lockReason);
 assert.doesNotMatch(locked.lockReason,/route-[0-9a-f]{6}/,'route ids never appear in the reason');
 assert.equal((await requestApi('/api/dev')).status,423,'operations are refused while locked');
 const lockMail=await waitFor('administrators are emailed about the lock',async()=>mailTo('admin@example.test',m=>m.subject==='Transport Desk is locked'&&String(m.text).includes('QAS/200 → PRD/300'))[0],20000);
 assert(String(lockMail.text).includes('What to do'),'the lock email says what to do');
 await ok('/api/admin/users',approverInput(approverAccount.permissions));
 await waitFor('operations return when the setup is restored',async()=>(await setupState()).operational,15000);
 assert.equal(mailTo('admin@example.test',m=>m.subject==='Transport Desk is locked').length,1,'one email per lock');

 console.log('16 Overlap warning names the older transport waiting in the same queue and the newer one already imported');
 assert.equal((await (await call('generate',{count:60})).json()).generated,60);
 let ownState;for(let i=0;i<30;i++){ownState=(await requestApi('/api/dev')).body;if(ownState.eligibleByRoute?.[route.id]?.length>=3)break;await sleep(500)}
 const qasQueue=(await ok('/api/dev')).queues[route.to];
 const candidates=[...ownState.eligibleByRoute[route.id]].filter(id=>id<commissioningTransport.id).sort((a,b)=>qasQueue.indexOf(a)-qasQueue.indexOf(b));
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
 assert(adminView.statusText.startsWith('Waiting for approval by ')&&adminView.statusText.includes('Test approver'),adminView.statusText);
 const approvalMail=id=>mailTo('approver@example.test',m=>m.subject?.includes(id)&&/\[Ref TD-REPLY-[a-f0-9]{32}\]$/.test(m.subject))[0];
 const newerMail=await waitFor('approval email with the overlap warning',async()=>approvalMail(newer),20000);
 for(const text of ['Warning: Older transport '+older,'Where: '+route.from+' → '+route.to,'Asked by: Test requester','Why: Batch and overlap check','To approve: reply to this email with the word APPROVE','reply with DENY and the reason'])assert(String(newerMail.text).includes(text),'approval email says: '+text);
 assert(String(newerMail.html).includes('Warning:'),'phone email shows the warning');

 console.log('17 A plain email reply approves or denies, from Apple Mail, Gmail or Outlook style replies');
 const olderMail=await waitFor('approval email for the older transport',async()=>approvalMail(older),20000),staleMail=await waitFor('approval email for the third transport',async()=>approvalMail(stale),20000);
 assert.equal(await rawIncoming('Re: '+olderMail.subject,'Test approver <approver@example.test>','APPROVE\r\n\r\nSent from my iPhone\r\n\r\n> On 10 Dec 2026, at 10:00, Transport Desk <td@example.test> wrote:\r\n> To deny: reply with DENY'),202);
 assert.equal(await rawIncoming('RE: '+newerMail.subject,'approver@example.test','<div dir="ltr">Approve - checked the overlap</div><div><br></div><hr><div><b>From:</b> Transport Desk<br><b>Sent:</b> Tuesday<br>To deny: reply with DENY</div>','text/html; charset=utf-8'),202);
 assert.equal(await rawIncoming('Re: '+staleMail.subject,'approver@example.test','Deny: would overwrite the newer pricing report\r\n\r\nOn Tue, 10 Dec 2026 at 10:00, Transport Desk <\r\ntd@example.test> wrote:\r\n> APPROVE'),202);
 assert.equal(await rawIncoming('Re: '+olderMail.subject,'someone@example.test','DENY not mine'),202);
 const decided=await waitFor('decisions recorded',async()=>{const rs=(await ok('/api/dev')).requests;const get=id=>rs.find(r=>r.id===id);return get(olderRequest.id).approvals.length===1&&get(newerRequest.id).approvals.length===1&&get(staleRequest.id).rejection?rs:null},15000);
 const staleDecided=decided.find(r=>r.id===staleRequest.id);
 assert.equal(staleDecided.rejection.reason,'would overwrite the newer pricing report');
 assert.equal(staleDecided.statusText,'Denied by Test approver: would overwrite the newer pricing report');
 assert(decided.find(r=>r.id===olderRequest.id).approvals[0].via==='email');
 assert.equal(await rawIncoming('Re: '+olderMail.subject,'approver@example.test','DENY replay'),202);
 assert(!(await ok('/api/dev')).requests.find(r=>r.id===olderRequest.id).rejection,'a replayed reply changes nothing');

 console.log('18 Two approved transports for the same target go in one import call, in queue order, with evidence for each');
 const planned=(await ok('/api/dev')).importPlan;
 assert([...planned.later,...planned.nextRun.flatMap(g=>g.transports)].some(t=>t.transportId===older),'the import plan lists what will be imported');
 const both=await waitFor('both transports imported',async()=>{const s=await ok('/api/dev');const a=s.attempts.filter(x=>[olderRequest.id,newerRequest.id].includes(x.requestId));return a.length===2?s:null},60000,1000);
 const ops=[older,newer].map(id=>both.operations.find(o=>o.transportId===id&&[olderRequest.id,newerRequest.id].includes(o.requestId)));
 assert.equal(ops[0].batchId,ops[1].batchId,'one import call');
 assert.deepEqual(ops.map(o=>[o.batchOrder,o.batchSize]),[[0,2],[1,2]],'queue order: older first');
 for(const id of [olderRequest.id,newerRequest.id]){const a=both.attempts.find(x=>x.requestId===id);assert.equal(a.code,0);assert(a.steps.length>0,'TPALOG evidence per transport');assert.equal(both.requests.find(r=>r.id===id).statusText,'Imported into '+route.to+' (return code 0: success)')}
 assert(both.summary.tiles.find(t=>t.key==='imported').value>=2,'dashboard counts imports in plain words');

 console.log('19 Approvers and requesters get confirmation emails after each decision and after the import');
 await waitFor('approver confirmation of approval',async()=>mailTo('approver@example.test',m=>m.subject==='Transport Desk: you approved '+older)[0],20000);
 await waitFor('approver confirmation of denial',async()=>mailTo('approver@example.test',m=>m.subject==='Transport Desk: you denied '+stale&&String(m.text).includes('would overwrite'))[0],20000);
 await waitFor('approver gets the import result',async()=>mailTo('approver@example.test',m=>m.subject==='Transport Desk: '+older+' — result'&&String(m.text).includes('return code 0: success'))[0],20000);
 for(const [id,event] of [[older,'approved'],[older,'result'],[stale,'denied']])await waitFor('requester email '+id+' '+event,async()=>mailTo('requester@example.test',m=>m.subject==='Transport Desk: '+id+' — '+event)[0],20000);

 console.log('20 A wrong SAP password gives a plain message naming the user and system, never the password');
 const sapSettings=await ok('/api/admin/sap-setup');
 await ok('/api/admin/sap-setup',{...sapSettings,password:'Wrong-Lab-Password-1'});
 const wrong=await api('/api/admin/test-sap',{});
 assert.equal(wrong.status,502);
 assert(wrong.body.error.startsWith('Logon failed for user TDLAB on DEV/100: wrong password or user locked.'),wrong.body.error);
 assert(wrong.body.error.includes('The TD Simulator password differs from the one saved in TD'),wrong.body.error);
 assert(!wrong.body.error.includes('Wrong-Lab-Password-1'),'the password is never shown');
 await ok('/api/admin/sap-setup',{...sapSettings,password:'test-only-pass'});
 assert((await ok('/api/admin/test-sap',{})).pingVerified);
 await staysOperational('a password correction is not a setup change',1000);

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
 console.log('PASS live five-component onboarding, startup gate, RFC discovery and restart');
}catch(e){if(browser){for(const context of browser.contexts())for(const page of context.pages()){console.error('UI feedback:',await page.locator('#message, .inline-action-feedback').allTextContents().catch(()=>[]));await page.screenshot({path:path.join('test-results','failure.png'),fullPage:true}).catch(()=>{});}}
 for(const log of [path.join(home,'.transportdesk-client','desktop-launch.log'),path.join(home,process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs','desktop-launch.log')]){
  if(fs.existsSync(log))console.error(path.basename(path.dirname(log))+':',fs.readFileSync(log,'utf8').slice(-2600));
 }
 throw e}finally{if(browser)await browser.close();for(const p of [client,worker])try{service(p,'stop')}catch{}if(smtp)smtp.close();await Promise.allSettled([...pending]);if(sim)sim.kill();fs.rmSync(tmp,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
