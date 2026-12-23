'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const https = require('node:https');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: wait} = require('node:timers/promises');
const installed = process.env.TD_INSTALLED_ROOT ? path.resolve(process.env.TD_INSTALLED_ROOT) : null;
const simulatorPayload = process.env.TD_INSTALLED_SIMULATOR || (installed && path.join(installed,'simulator'));
const simulatorRoot = simulatorPayload ? path.join(simulatorPayload,'application') : path.join(__dirname,'TD-Simulator');
const clientRoot = installed ? path.join(installed,'client','application','client') : path.join(__dirname,'TD-Client','client');
const serverRoot = installed ? path.join(installed,'server','application','server') : path.join(__dirname,'TD-Server','server');
const {action, ACR, base32} = require(path.join(simulatorRoot,'sso/setup.cjs'));
const nativeRuntime = simulatorPayload && path.join(simulatorPayload,'runtime',process.arch);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'td-oidc-'));
const configDir = path.join(root, 'sso');
const issuer = 'https://127.0.0.1:17882';
const serverAddress = 'https://127.0.0.1:17883';
const origin = 'https://127.0.0.1:17884';
const email = 'operator@example.com', password = 'Test account only 45!';
const localPassword = 'Different local password 77!';
process.env.TRANSPORT_DESK_REQUEST_DIR = root;
process.env.TD_VAULT_KEY = Buffer.alloc(32, 24).toString('base64');
const access = require(path.join(serverRoot,'access.cjs'));
const settings = require(path.join(serverRoot,'sso-config.cjs'));
const {createAuth} = require(path.join(serverRoot,'auth.cjs'));
const python = process.env.TD_TEST_PYTHON || (nativeRuntime ? path.join(nativeRuntime, 'python', process.platform==='win32'?'python.exe':'bin/python3') : path.join(simulatorRoot,'.venv/bin/python'));
const cookies = new Map();
let simulator, web, client, client2;

async function req(url, options = {}) {
  const response = await fetch(url, {...options, redirect: 'manual',
    headers: {...options.headers, Cookie: [...cookies].map(([k,v]) => k+'='+v).join('; ')}});
  for (const value of response.headers.getSetCookie()) {
    const [part] = value.split(';'), equal = part.indexOf('=');
    if (part.slice(equal+1)) cookies.set(part.slice(0,equal), part.slice(equal+1));
    else cookies.delete(part.slice(0,equal));
  }
  return response;
}
async function until(check) {
  for (let i = 0; i < 30; i++) {
    if (await check()) return;
    await wait(250);
  }
  throw Error('OIDC status did not reach the expected state');
}
function startSimulatorSso() {
  const process = spawn(python, ['-c', 'import sys, threading; from pathlib import Path; from sso_service import supervise_sso; done=threading.Event(); threading.Thread(target=lambda: (sys.stdin.read(), done.set()), daemon=True).start(); supervise_sso(Path(sys.argv[1]), done)', root],
    {cwd: simulatorRoot, stdio: ['pipe','inherit','inherit'], env: {...global.process.env, TD_LAB_NODE: nativeRuntime ? path.join(nativeRuntime, global.process.platform==='win32'?'node.exe':'node') : global.process.execPath}});
  return process;
}
async function stopSimulatorSso() {
  if (!simulator || simulator.exitCode !== null || simulator.signalCode) return;
  const exit = once(simulator, 'exit');
  simulator.stdin.end();
  await exit;
}
async function main() {
  const definition = await action(configDir, 'sso-setup', {issuer, callback: origin+'/auth/callback',
    organization:'TD Test Company', email, password, mfa:true});
  await action(configDir, 'sso-setup', {issuer, callback: origin+'/auth/callback',
    organization:'TD Test Company', email:'fixture@company.test', password});
  assert.equal(definition.enabled, false);
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), fs.readFileSync(definition.ca, 'utf8')]);
  simulator = startSimulatorSso();
  assert.equal((await action(configDir,'sso-status',{})).ready, false);
  await action(configDir, 'sso-switch', {enabled:true});
  await until(async () => (await action(configDir,'sso-status',{})).ready);
  const {clientSecret, otp} = await action(configDir, 'sso-secret', {email});
  const code = () => {
    const bits = [...otp].map(char => base32.indexOf(char).toString(2).padStart(5,'0')).join('');
    const bytes = Buffer.from(bits.match(/.{8}/g).map(value => parseInt(value,2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
    const digest = require('node:crypto').createHmac('sha1',bytes).update(counter).digest();
    return String((digest.readUInt32BE(digest.at(-1)&15)&0x7fffffff)%1000000).padStart(6,'0');
  };
  await settings.save({type:'oidc', issuer, clientId:definition.clientId, clientSecret, prdAcr:ACR});
  access.initializeAccess();
  const operator = await access.saveUser({id:'TEST', name:'Test Operator', email, sapUserId:'TEST', authType:'local',
    password:localPassword, enabled:true, admin:true, permissions:{}}, null, {bootstrap:true});
  await access.linkSso({id:operator.id, login:email}, operator);
  let auth = await createAuth(origin, access.accounts);
  web = https.createServer({key:fs.readFileSync(path.join(configDir,'tls/server.key')), cert:fs.readFileSync(path.join(configDir,'tls/server.crt'))},
    async (request, response) => {
      try {
        const parsed = new URL(request.url, origin);
        if (parsed.pathname === '/auth/login') {
          if (!await auth.begin(response,'/',{reauthenticate:parsed.searchParams.has('verify')})) response.writeHead(303,{Location:'/?local=1'}).end();
        } else if (parsed.pathname === '/auth/callback') await auth.finish(request,response,parsed.search);
        else if (parsed.pathname === '/auth/local' && request.method === 'POST') {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          await auth.loginLocal(request, response, JSON.parse(Buffer.concat(chunks)));
          response.end('{}');
        } else {
          const identity = auth.session(request);
          if (parsed.pathname === '/api/fresh') auth.requireFreshPrd(identity || {});
          const available = await auth.ssoAvailable();
          response.end(JSON.stringify({available,ssoAvailable:available,ssoConfigured:true,licensing:{activated:true}, user:identity?.user.id || null}));
        }
      } catch (error) { response.writeHead(error.status || 500).end(error.message); }
    });
  web.listen(17883, '127.0.0.1'); await once(web, 'listening');
  const clientNode = installed ? path.join(installed,'client','runtime',process.arch,process.platform==='win32'?'node.exe':'node') : process.execPath;
  client = spawn(clientNode,[path.join(clientRoot,'client.cjs')],{stdio:'inherit',env:{...process.env,
    TD_PUBLIC_ORIGIN: origin, TD_CLIENT_BIND: '127.0.0.1', TD_CLIENT_PORT:'17884', TD_SERVER_URL: serverAddress,
    TD_TLS_KEY: path.join(configDir,'tls/server.key'), TD_TLS_CERT: path.join(configDir,'tls/server.crt'), TD_SERVER_CA_CERT: definition.ca}});
  await until(async () => {try {return (await req(origin+'/api/session')).ok;} catch {return false;}});
  assert.equal((await req(origin)).headers.get('location'),'/auth/silent');
  const {chromium, webkit} = require('playwright');
  const browser = await (process.env.TD_SSO_BROWSER === 'webkit' ? webkit.launch() : chromium.launch({
    executablePath: process.env.TD_CHROMIUM || undefined, headless:true, args:['--no-sandbox']}));
  try {
    const page = await browser.newPage({ignoreHTTPSErrors:true});
    await page.goto(origin+'/auth/login?verify=1');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByLabel('Authenticator code').fill(code());
    // Submit the real form so the browser applies the document's referrer policy.
    const submitted = page.waitForResponse(response => response.url().startsWith(issuer+'/lab-login/') &&
      response.request().method() === 'POST');
    await page.getByRole('button', {name:'Sign in', exact:true}).click();
    const result = await submitted;
    assert.equal(result.status(),303,'the Simulator must accept a browser form submission');
    await page.waitForURL(origin+'/');
    assert.equal((await (await page.request.get(origin+'/api/session')).json()).user,'TEST');
    assert.equal((await page.request.get(origin+'/api/fresh')).status(),200,'TD accepts the verified fresh MFA claim');
  } finally {
    await browser.close();
  }
  await action(configDir,'sso-switch',{enabled:false});
  await until(async () => !(await action(configDir,'sso-status',{})).ready);
  await until(async () => (await req(origin+'/auth/login')).headers.get('location') === '/?local=1');
  await stopSimulatorSso();
  simulator = startSimulatorSso();
  auth = await createAuth(origin, access.accounts);
  assert.equal((await action(configDir,'sso-status',{})).enabled,false);
  const local = await req(origin);
  assert.equal(local.status,200,'the TD Client must serve the local login page without a redirect loop');
  assert.match(await local.text(), /local-sign-in/);
  assert.equal((await (await req(origin+'/api/session')).json()).available,false);
  assert.equal((await req(origin+'/auth/local', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({user:'TEST', password:localPassword})})).status,200);
  assert.equal((await (await req(origin+'/api/session')).json()).user,'TEST');
  assert.equal((await req(origin+'/api/fresh')).status,403,'local fallback must not satisfy production MFA');
  await action(configDir,'sso-switch',{enabled:true});
  await until(async () => (await action(configDir,'sso-status',{})).ready);
  await stopSimulatorSso();
  simulator = startSimulatorSso();
  await until(async () => (await action(configDir,'sso-status',{})).ready);
  auth = await createAuth(origin, access.accounts);
  assert.equal((await (await req(origin+'/api/session')).json()).available,true);
  assert.equal((await action(configDir,'sso-status',{})).clientId, definition.clientId);
  assert.equal(access.accounts().find(user => user.id === 'TEST').ssoLink.login,email);
  console.log('PASS trusted discovery, linked operator OIDC login with MFA, local password fallback on the same account, Off and On across restart');
  // 0.5.7.7: TD's browser address changes (for example "Use from other devices"): TD updates the lab sign-in's return
  // address (desktop/service.cjs syncLabSignIn) and the running lab sign-in service picks it up by itself.
  const origin2 = 'https://127.0.0.1:17885';
  const configFile = path.join(configDir, 'config.json'), changed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  changed.callback = origin2 + '/auth/callback';
  fs.writeFileSync(configFile, JSON.stringify(changed, null, 2) + '\n', {mode: 0o600});
  await wait(2500);
  await until(async () => (await action(configDir,'sso-status',{})).ready);
  auth = await createAuth(origin2, access.accounts);
  client2 = spawn(clientNode,[path.join(clientRoot,'client.cjs')],{stdio:'inherit',env:{...process.env,
    TD_PUBLIC_ORIGIN: origin2, TD_CLIENT_BIND: '127.0.0.1', TD_CLIENT_PORT:'17885', TD_SERVER_URL: serverAddress,
    TD_TLS_KEY: path.join(configDir,'tls/server.key'), TD_TLS_CERT: path.join(configDir,'tls/server.crt'), TD_SERVER_CA_CERT: definition.ca}});
  await until(async () => {try {return (await req(origin2+'/api/session')).ok;} catch {return false;}});
  const browser2 = await (process.env.TD_SSO_BROWSER === 'webkit' ? webkit.launch() : chromium.launch({
    executablePath: process.env.TD_CHROMIUM || undefined, headless:true, args:['--no-sandbox']}));
  try {
    const page = await browser2.newPage({ignoreHTTPSErrors:true});
    await page.goto(origin2+'/auth/login?verify=1');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByLabel('Authenticator code').fill(code());
    await page.getByRole('button', {name:'Sign in', exact:true}).click();
    await page.waitForURL(origin2+'/');
    assert.equal((await (await page.request.get(origin2+'/api/session')).json()).user,'TEST');
  } finally {
    await browser2.close();
  }
  console.log('PASS after TD’s browser address changed, the lab sign-in accepts TD at the new address and the operator signs in with MFA (no invalid_redirect_uri)');
}
main().catch(error => {console.error(error); process.exitCode = 1;}).finally(async () => {
  if (simulator && simulator.exitCode === null && !simulator.signalCode) {
    await action(configDir,'sso-switch',{enabled:false});
    await wait(2200);
    await stopSimulatorSso();
  }
  for (const c of [client, client2]) if (c && c.exitCode === null && !c.signalCode) {const exit = once(c,'exit'); c.kill(); await exit;}
  web?.close();
  fs.rmSync(root,{force:true,recursive:true});
});
