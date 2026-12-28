'use strict';
// TD 0.5.7 small items, plain-named checks (stops at the first failure):
//  1  MFA QR code in the TD Simulator window: present, hidden with the setup secrets, decodes to the otpauth URI.
//  2  The administrator changes the email of a company sign-in person (and sets it back); TD mail goes there; the
//     sign-in service's email claim never overwrites it.
//  4  Company sign-in with the lab CA file works without operating-system trust; a wrong CA and a private key are
//     refused plainly; the CA file is an identity decision (setup fingerprint) like the issuer.
//  5  The licensed organization is shown next to the logo at iPad and phone size, blank without a licence.
//  6  First emails carry TD-root-certificate.crt (same bytes as TD Client's root.crt, no private key, install steps),
//     none for email-only approvers, in local and company sign-in modes; a CA change reaches the next email.
//  8  Emergency import from the transports screen at iPad and phone size with touch.
//  9  Release in TD: off by default, owner-only, own tasks then request, foreign task stops, recorded in Reports.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const {execFileSync, spawn, spawnSync} = require('node:child_process');
const https = require('node:https');
const {once} = require('node:events');
const {pathToFileURL} = require('node:url');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'td-057-small-'));
// A private home folder for TD (device certificate lookup); Playwright keeps finding its installed browsers.
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright');
process.env.HOME = path.join(work, 'home'); fs.mkdirSync(process.env.HOME);
process.env.TRANSPORT_DESK_REQUEST_DIR = path.join(work, 'data');
process.env.TD_VAULT_KEY = Buffer.alloc(32, 57).toString('base64');
const load = require('node:module').createRequire(path.join(__dirname, 'TD-Server/server/server.cjs'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pass = text => console.log('PASS ' + text);
const openssl = (...args) => execFileSync('openssl', args, {stdio: 'ignore'});
function makeCa(name) {
  const key = path.join(work, name + '.key'), crt = path.join(work, name + '.crt');
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=' + name, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', key, '-out', crt);
  return {key, crt, pem: fs.readFileSync(crt, 'utf8')};
}

// ---- QR reader for a perfect module grid (independent tables from ISO/IEC 18004, level M, versions 1-13) ----
const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62]];
const M_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9], M_ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22];
function readQr(modules) {
  const size = modules.length, version = (size - 17) / 4;
  assert(Number.isInteger(version) && version >= 1 && version <= 13, 'a QR code of version 1-13, got ' + size + ' modules');
  let word = 0;
  const formatAt = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  formatAt.forEach(([x, y], i) => { if (modules[y][x]) word |= 1 << i; });
  const format = (word ^ 0x5412) >>> 10, level = format >>> 3, mask = format & 7;
  assert.equal(level, 0, 'error correction level M');
  const fixed = Array.from({length: size}, () => new Array(size).fill(false)), mark = (x, y) => { if (x >= 0 && y >= 0 && x < size && y < size) fixed[y][x] = true; };
  // Finder patterns with separators and format areas: 9x9 top-left, 8 wide x 9 high top-right, 9 wide x 8 high bottom-left.
  for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) { mark(i, j); if (i < 8) { mark(size - 1 - i, j); mark(j, size - 1 - i); } }
  for (let i = 0; i < size; i++) { mark(6, i); mark(i, 6); }
  const positions = ALIGN[version];
  for (const x of positions) for (const y of positions) {
    if ((x === 6 && y === 6) || (x === 6 && y === positions.at(-1)) || (x === positions.at(-1) && y === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) mark(x + dx, y + dy);
  }
  if (version >= 7) for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) { mark(size - 11 + j, i); mark(i, size - 11 + j); }
  const masks = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0, (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
      if (!fixed[y][x]) bits.push(modules[y][x] !== masks[mask](x, y) ? 1 : 0);
    }
  }
  const raw = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) raw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const blocks = M_BLOCKS[version], ecc = M_ECC[version], shortLength = Math.floor(raw.length / blocks), shortBlocks = blocks - raw.length % blocks;
  const lengths = Array.from({length: blocks}, (_, i) => shortLength - ecc + (i < shortBlocks ? 0 : 1)), data = lengths.map(() => []);
  let k = 0;
  for (let i = 0; i < Math.max(...lengths); i++) for (let b = 0; b < blocks; b++) if (i < lengths[b]) data[b].push(raw[k++]);
  const stream = data.flat().flatMap(value => [7, 6, 5, 4, 3, 2, 1, 0].map(shift => (value >>> shift) & 1));
  const take = n => { const value = stream.splice(0, n).reduce((a, b) => (a << 1) | b, 0); return value; };
  assert.equal(take(4), 4, 'byte mode');
  const count = take(version <= 9 ? 8 : 16);
  return Buffer.from(Array.from({length: count}, () => take(8))).toString('utf8');
}
const pathModules = (d, size) => {
  const grid = Array.from({length: size}, () => new Array(size).fill(false));
  for (const [, x, y] of d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) grid[Number(y) - 4][Number(x) - 4] = true;
  return grid;
};

async function simulatorQr(browser) {
  const {action, otpUri} = require('./TD-Simulator/sso/setup.cjs');
  const dir = path.join(work, 'sim-sso'), email = 'alice@example.test', organization = 'Cuberoot Systems Architects Ltd';
  await action(dir, 'sso-setup', {issuer: 'https://127.0.0.1:17982', callback: 'https://127.0.0.1:17984/auth/callback', organization, email, password: 'Lab account only 57!', mfa: true});
  const {otp} = await action(dir, 'sso-secret', {email});
  const expected = 'otpauth://totp/Cuberoot%20Systems%20Architects%20Ltd:alice%40example.test?secret=' + otp + '&issuer=Cuberoot%20Systems%20Architects%20Ltd&algorithm=SHA1&digits=6&period=30';
  assert.equal(otpUri(organization, email, otp), expected, 'the standard otpauth key URI');
  const page = await browser.newPage({viewport: {width: 1100, height: 800}, deviceScaleFactor: 3});
  await page.exposeFunction('tdSso', (name, input) => action(dir, name, input));
  await page.addInitScript(() => {
    window.__TAURI__ = {core: {invoke(command, args) {
      if (command === 'component') return Promise.resolve('simulator');
      if (command === 'local_action' && String(args.action).startsWith('sso-')) return window.tdSso(args.action, args.input);
      if (command === 'local_action' && args.action === 'inspect') return Promise.resolve({component: 'simulator'});
      if (command === 'local_action' && args.action === 'sim-status') return Promise.resolve({running: false});
      return Promise.resolve({});
    }}};
  });
  await page.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
  await page.getByText('Company sign-in (SSO)', {exact: true}).click();
  await page.locator('#ssoReveal').click();
  const svg = page.locator('#ssoQr svg');
  await svg.waitFor({state: 'visible'});
  assert.equal(await page.locator('#ssoOtp').inputValue(), otp, 'the manual setup key is kept next to the QR code');
  const size = Number(await svg.getAttribute('data-modules')), d = await svg.locator('path').getAttribute('d');
  assert.equal(readQr(pathModules(d, size)), expected, 'the QR code decodes to the otpauth URI');
  const cv = spawnSync('python3', ['-c', 'import cv2'], {stdio: 'ignore'});
  if (cv.status === 0) {
    const shot = path.join(work, 'qr.png');
    await svg.screenshot({path: shot});
    const decoded = execFileSync('python3', ['-I', '-c', 'import cv2,sys;print(cv2.QRCodeDetector().detectAndDecode(cv2.imread(sys.argv[1]))[0])', shot], {encoding: 'utf8'}).trim();
    assert.equal(decoded, expected, 'an independent QR reader (OpenCV) decodes the same URI');
  } else console.log('  (OpenCV is not installed: the built-in grid reader checked the code)');
  await page.locator('#ssoReveal').click();
  assert.equal(await page.locator('#ssoQr svg').count(), 0, 'hidden together with the other setup secrets');
  assert(await page.locator('#ssoQrBox').isHidden());
  await page.close();
  pass('1 the Simulator shows a scannable authenticator QR code (otpauth URI) next to the manual key, hidden with the setup secrets');
}

// ---- company sign-in with the lab CA file (no operating-system trust) ----
async function signInServiceCertificate(browser) {
  const settings = load('./sso-config.cjs'), access = load('./access.cjs'), {createAuth} = load('./auth.cjs');
  const {action} = require('./TD-Simulator/sso/setup.cjs');
  const root = path.join(work, 'oidc'), dir = path.join(root, 'sso'), issuer = 'https://127.0.0.1:17882', origin = 'https://127.0.0.1:17884';
  const email = 'operator@example.com', password = 'Lab account only 57!';
  const definition = await action(dir, 'sso-setup', {issuer, callback: origin + '/auth/callback', organization: 'TD Test Company', email, password});
  const simulator = spawn(path.resolve('TD-Simulator/.venv/bin/python'), ['-c', 'import sys, threading; from pathlib import Path; from sso_service import supervise_sso; done=threading.Event(); threading.Thread(target=lambda: (sys.stdin.read(), done.set()), daemon=True).start(); supervise_sso(Path(sys.argv[1]), done)', root],
    {cwd: path.resolve('TD-Simulator'), stdio: ['pipe', 'ignore', 'inherit'], env: {...process.env, TD_LAB_NODE: process.execPath}});
  let web;
  try {
    await action(dir, 'sso-switch', {enabled: true});
    for (let i = 0; i < 80 && !(await action(dir, 'sso-status', {})).ready; i++) await sleep(250);
    const {clientSecret} = await action(dir, 'sso-secret', {email});
    const base = {type: 'oidc', issuer, clientId: definition.clientId, clientSecret};
    await assert.rejects(settings.save(base), error => error.status === 502 && /does not trust the HTTPS certificate of 127\.0\.0\.1:17882\. Add the sign-in service certificate/.test(error.message), 'without the CA file: refused, naming what to add');
    const wrong = makeCa('Wrong Company CA');
    await assert.rejects(settings.save({...base, caPem: wrong.pem}), error => error.status === 502 && /does not match the CA file you gave/.test(error.message), 'a wrong CA is refused plainly');
    await assert.rejects(settings.save({...base, caPem: fs.readFileSync(wrong.key, 'utf8')}), error => error.status === 400 && /private key/.test(error.message), 'a private key is refused');
    assert.equal(settings.settings().configured, false, 'nothing was saved');
    load('./model.cjs').initialize(); access.initializeAccess();
    const mail = {settings: () => ({}), verification: () => ({}), notifyAdmins() {}};
    const commission = load('./commission.cjs').createCommission({mail, auth: {hasSso: false}, backend: {mode: 'sap'}});
    const before = commission.decisions().sso;
    const saved = await settings.save({...base, caPem: fs.readFileSync(definition.ca, 'utf8')});
    assert.equal(saved.configured, true);
    assert.equal(saved.ca.subject, 'TD Simulator Lab SSO CA');
    const stored = path.join(process.env.TRANSPORT_DESK_REQUEST_DIR, 'trust', 'sso-issuer.pem');
    assert.equal(fs.statSync(stored).mode & 0o077, 0, 'the CA file is stored in the server data folder, not readable by others');
    const withCa = commission.decisions().sso;
    assert.equal(withCa.caHash, saved.ca.hash, 'the CA file is an identity decision in the setup fingerprint');
    assert.equal(before.caHash, undefined, 'without a CA file the identity decision is as in 0.5.6.5');
    assert.equal(withCa.issuer, issuer);
    // Sign in through the provider: discovery, token, JWKS and userinfo all go through the CA file only.
    const operator = await access.saveUser({id: 'OPERATOR', name: 'Operator', email, sapUserId: 'OPERATOR', authType: 'local', password: 'Local password only 57!', enabled: true, admin: true, permissions: {}}, null, {bootstrap: true});
    await access.linkSso({id: operator.id, login: email}, operator);
    const auth = await createAuth(origin, access.accounts);
    assert.equal(await auth.ssoAvailable(), true, 'TD reaches the sign-in service with the CA file (no operating-system trust)');
    web = https.createServer({key: fs.readFileSync(path.join(dir, 'tls/server.key')), cert: fs.readFileSync(path.join(dir, 'tls/server.crt'))}, async (request, response) => {
      try {
        const url = new URL(request.url, origin);
        if (url.pathname === '/auth/login') { if (!await auth.begin(response, '/')) response.writeHead(303, {Location: '/?local=1'}).end(); }
        else if (url.pathname === '/auth/callback') await auth.finish(request, response, url.search);
        else response.end(JSON.stringify({user: auth.session(request)?.user.id || null}));
      } catch (failure) { response.writeHead(failure.status || 500).end(failure.message); }
    });
    web.listen(17884, '127.0.0.1'); await once(web, 'listening');
    const page = await browser.newPage({ignoreHTTPSErrors: true});
    await page.goto(origin + '/auth/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', {name: 'Sign in', exact: true}).click();
    await page.waitForURL(origin + '/');
    assert.equal(JSON.parse(await page.locator('body').innerText()).user, 'OPERATOR', 'company sign-in completes (token and keys checked with the CA file)');
    await page.close();
    // A different CA for the same issuer is refused and the working one stays.
    await assert.rejects(settings.save({...base, clientSecret: '', caPem: wrong.pem}), error => /does not match/.test(error.message));
    assert.equal(settings.publicSettings().ca.hash, saved.ca.hash, 'the working CA file is kept after a refused change');
    // Removing it returns to operating-system trust (and is refused here, because the OS does not trust the lab CA).
    await assert.rejects(settings.save({...base, clientSecret: '', removeCa: true}), error => /does not trust/.test(error.message));
    await settings.save({type: 'none'});
    assert(!fs.existsSync(stored), 'turning company sign-in off removes the CA file');
  } finally {
    web?.close();
    await action(dir, 'sso-switch', {enabled: false}).catch(() => {});
    await sleep(2200);
    simulator.stdin.end(); await once(simulator, 'exit');
  }
  pass('4 company sign-in works with the lab CA file and no operating-system trust; no CA, a wrong CA and a private key are refused plainly; the CA file is an identity decision');
}

// ---- email of company sign-in people, and the device certificate in first emails (both sign-in modes) ----
async function emailsAndCertificates() {
  const model = load('./model.cjs'), access = load('./access.cjs');
  model.initialize(); access.initializeAccess();
  model.landscape.routes.push({id: 'qa', from: 'DEV/100', to: 'QAS/200', approvers: ['Transport Approver']});
  model.write(path.join(process.env.TRANSPORT_DESK_REQUEST_DIR, 'commissioning.json'), {wizardVersion: 2, wizardStep: 1, settings: {routes: ['qa']}});
  const out = [];
  load('./mail-config.cjs').createMailConfig = () => ({connection: () => ({from: 'td@example.test', replyTo: 'td@example.test', smtp: {secure: true}, gatewayToken: 'fixture'})});
  load('nodemailer').createTransport = () => ({sendMail: async message => out.push(message), close() {}});
  const mail = load('./mail.cjs').createMail('local', {isOperational: () => true, publicOrigin: 'https://td.example.test'});
  const commission = load('./commission.cjs').createCommission({mail, backend: {mode: 'sap'}});
  const people = load('./people.cjs').createPeople({commission: {...commission, watch: () => {}, routeEnabled: () => true}, mail, publicOrigin: 'https://td.example.test'});
  const deviceCert = load('./device-cert.cjs');
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  const to = address => out.filter(message => message.to === address);
  const certOf = message => message.attachments?.find(item => item.filename === 'TD-root-certificate.crt');
  const admins = access.accounts().filter(user => user.admin && user.enabled);
  const admin = admins[0];
  assert(admin, 'the administrator from the sign-in check exists');
  // TD Client on this computer: its runtime.json names root.crt.
  const ca1 = makeCa('TD Lab Local CA'), ca2 = makeCa('TD Lab Renewed CA');
  const clientRuntime = path.join(process.env.HOME, '.transportdesk-client'), rootCrt = path.join(clientRuntime, 'tls', 'root.crt');
  fs.mkdirSync(path.dirname(rootCrt), {recursive: true}); fs.copyFileSync(ca1.crt, rootCrt);
  fs.writeFileSync(path.join(clientRuntime, 'runtime.json'), JSON.stringify({publicOrigin: 'https://td.example.test', caCert: rootCrt}));
  const checkFirstEmail = (message, bytes, label) => {
    const cert = certOf(message);
    assert(cert, label + ': TD-root-certificate.crt is attached');
    assert.equal(cert.contentType, 'application/x-x509-ca-cert', label + ': certificate content type');
    assert(Buffer.from(cert.content).equals(bytes), label + ': the same bytes as TD Client\'s root.crt');
    assert(!/PRIVATE KEY/.test(Buffer.from(cert.content).toString()), label + ': no private key');
    for (const step of ['VPN & Device Management', 'Certificate Trust Settings', 'full trust', 'Mac or Windows']) assert(message.text.includes(step), label + ': step "' + step + '"');
  };

  // Local sign-in mode: the set-your-password email.
  await people.add({role: 'requester', login: 'LENA', email: 'lena@example.test'}, admin, 'local');
  await flush();
  checkFirstEmail(to('lena@example.test').at(-1), fs.readFileSync(rootCrt), 'local set-password email');
  await people.add({role: 'approver-email', email: 'eva.approver@example.test'}, admin, 'local');
  await flush();
  assert.equal(to('eva.approver@example.test').length, 0, 'an email-only approver gets no first email and no certificate');
  // A CA change: the next email (password reset) carries the new file.
  fs.copyFileSync(ca2.crt, rootCrt);
  people.resend({id: 'LENA'}, admin, 'local'); await flush();
  checkFirstEmail(to('lena@example.test').at(-1), fs.readFileSync(ca2.crt), 'resend after a CA change');
  pass('6 local sign-in: the set-password and resend emails carry TD-root-certificate.crt (TD Client\'s root.crt bytes, no key, steps); none for email-only approvers; a CA change reaches the next email');

  // Company sign-in mode: a short welcome email with TD's address when the person is added.
  const ssoEnv = {TD_OIDC_ISSUER: 'https://issuer.example.test', TD_OIDC_CLIENT_ID: 'td-fixture', TD_OIDC_CLIENT_SECRET: 'test-only'};
  Object.assign(process.env, ssoEnv);
  try {
    await people.add({role: 'requester', login: 'sam.company@example.test', sapUser: 'SAM'}, admin, 'sso');
    await flush();
    const welcome = to('sam.company@example.test').at(-1);
    assert(welcome && /https:\/\/td\.example\.test/.test(welcome.text) && /company login sam\.company@example\.test/.test(welcome.text), 'the welcome names TD\'s address and the company login');
    checkFirstEmail(welcome, fs.readFileSync(ca2.crt), 'company sign-in welcome');
    await people.add({role: 'approver-email', email: 'joe.approver@example.test'}, admin, 'sso');
    await flush();
    assert.equal(to('joe.approver@example.test').length, 0, 'company mode: no certificate for an email-only approver');
    pass('6 company sign-in: the welcome email carries the certificate and steps; none for email-only approvers');

    // Item 2: the administrator changes the email of a company sign-in person, also their own, and sets it back.
    const sam = () => access.accounts().find(user => user.login === 'sam.company@example.test');
    await people.editProfile({id: sam().id, email: 'sam.private@example.test', sapUserId: 'SAM', roles: ['Requester', 'Administrator']}, admin, 'sso');
    assert.equal(sam().email, 'sam.private@example.test');
    assert.equal(sam().login, 'sam.company@example.test', 'the company login (identity) is unchanged');
    assert.equal(access.resolveSso({sub: 'sam-subject', email_verified: true, email: 'sam.company@example.test', name: 'Sam'}).id, sam().id, 'company sign-in still works');
    assert.equal(sam().email, 'sam.private@example.test', 'the sign-in service\'s email claim never overwrites the email set by the administrator');
    out.length = 0;
    mail.notifyAdmins({key: 'other:057-check', subject: 'Transport Desk: check', text: 'Check'}); await flush();
    assert(to('sam.private@example.test').length === 1 && !to('sam.company@example.test').length, 'TD mail goes to the changed email');
    await people.editProfile({id: sam().id, email: 'sam.company@example.test', sapUserId: 'SAM', roles: ['Requester', 'Administrator']}, admin, 'sso');
    assert.equal(sam().email, 'sam.company@example.test', 'set back to the company login address');
    const me = access.accounts().find(user => user.id === admin.id);
    await people.editProfile({id: me.id, email: 'operator.mail@example.test', sapUserId: me.sapUserId, roles: ['Administrator']}, me, 'sso');
    assert.equal(access.accounts().find(user => user.id === admin.id).email, 'operator.mail@example.test', 'an administrator may change their own email');
    await assert.rejects(people.editProfile({id: me.id, email: 'operator.mail@example.test', sapUserId: me.sapUserId, roles: ['Requester']}, access.accounts().find(user => user.id === admin.id), 'sso'), {status: 409});
    await assert.rejects(people.editProfile({id: sam().id, email: 'not-an-email', sapUserId: 'SAM', roles: ['Requester']}, admin, 'sso'), {status: 400});
    pass('2 the administrator changes a company sign-in person\'s email (and their own), TD mail goes there, the email claim never overwrites it, and it can be set back');
  } finally { for (const key of Object.keys(ssoEnv)) delete process.env[key]; }

  // Public authority: nothing attached. Not on this computer: the administrator's upload is used.
  const publicRoot = require('node:tls').rootCertificates.find(text => { try { load('./trust.cjs').check(text); return true; } catch { return false; } });
  fs.writeFileSync(rootCrt, publicRoot);
  assert.equal(deviceCert.status().public, true);
  people.resend({id: 'LENA'}, admin, 'local'); await flush();
  assert(!certOf(to('lena@example.test').at(-1)) && !/VPN & Device Management/.test(to('lena@example.test').at(-1).text), 'a public-authority certificate is not attached');
  fs.rmSync(clientRuntime, {recursive: true, force: true});
  assert.throws(() => deviceCert.upload(fs.readFileSync(ca1.key, 'utf8') + ca1.pem), {status: 400}, 'an upload with a private key is refused');
  deviceCert.upload(ca1.pem);
  people.resend({id: 'LENA'}, admin, 'local'); await flush();
  const uploaded = certOf(to('lena@example.test').at(-1));
  assert(uploaded && Buffer.from(uploaded.content).toString() === load('./trust.cjs').check(ca1.pem).pem, 'the uploaded certificate is attached when TD Client is not on this computer');
  pass('6 public-authority certificates are not attached; otherwise the uploaded certificate is used; a private key is never accepted');
}

// ---- the lab: TD Server, TD Client, TD Simulator, mail; iPad and phone with touch ----
async function lab(engine) {
  const {startLab, fitsEverySize, layoutProblems, gatewayToken, labPassword} = require('./test-lab.cjs');
  const origin = 'https://127.0.0.1:17865', serverUrl = 'https://127.0.0.1:17866', smtpPort = 17565, mailAddress = 'td-lab@example.test';
  const adminPassword = 'Zebra!River-83-Lab', passwords = {ALICE: 'Cedar!Harbor-41-Lab', PAT: 'Willow!Creek-61-Lab', MARIA: 'Summit!Meadow-27-Lab'};
  const waitFor = async (label, check, ms = 30000, step = 500) => { const until = Date.now() + ms; while (Date.now() < until) { const value = await check(); if (value) return value; await sleep(step); } throw Error('Timed out: ' + label); };
  const theLab = await startLab({name: 'small', origin, serverUrl, smtpPort, mailAddress, generate: 30, env: {TD_SCHEDULER_MS: '600000'}});
  const errors = [];
  try {
    const {browser, ipad, phone} = engine;
    const open = async kind => { const context = await browser.newContext(kind); const page = await context.newPage(); page.on('pageerror', failure => errors.push(failure.message)); return page; };
    const api = (page, route, data) => page.evaluate(async ({route, data}) => { const r = await fetch(route, {method: data === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}); return {status: r.status, body: await r.json()}; }, {route, data});
    const ok = async (page, route, data) => { const result = await api(page, route, data); assert(result.status < 300, route + ': ' + JSON.stringify(result.body)); return result.body; };
    const tap = async locator => { await locator.waitFor({state: 'visible', timeout: 20000}); await locator.tap({timeout: 5000}); };
    const type = async (locator, text) => { await locator.waitFor({state: 'visible'}); await locator.tap(); await locator.fill(text); };

    // 5: no licence yet: nothing next to the logo.
    const admin = await open(ipad);
    await admin.goto(origin);
    await admin.locator('#first-start').waitFor({state: 'visible'});
    assert(await admin.locator('#org-name').isHidden(), 'no company name before a licence is activated');
    await ok(admin, '/auth/first-start', {licenseKey: theLab.keys.license, setupKey: theLab.keys.admin, login: 'WROSALES', email: 'admin@example.test', password: adminPassword});
    const found = await ok(admin, '/api/setup/connect', {sid: 'DEV', client: '100', sysnr: '00', host: '127.0.0.1', user: 'TDLAB', password: labPassword});
    await ok(admin, '/api/setup/routes', {routes: found.review.routes.map(route => ({key: route.key, use: true, approval: true, production: route.production})), systems: [{key: 'PRD', client: '300'}]});
    for (const person of [{role: 'requester', login: 'ALICE', email: 'alice@example.test'}, {role: 'approver-email', email: 'bruno.approver@example.test'},
      {role: 'approver-td', login: 'PAT', email: 'pat@example.test'}, {role: 'mover', login: 'MARIA', email: 'maria@example.test'}]) await ok(admin, '/api/admin/people', person);
    assert((await ok(admin, '/api/setup/people', {})).ok, 'people complete');
    await ok(admin, '/api/setup/mail', {provider: 'gateway', address: mailAddress, smtpHost: '127.0.0.1', smtpPort: String(smtpPort), smtpSecure: true, smtpFrom: mailAddress, imapAddress: mailAddress, smtpUser: '', smtpPassword: '', gatewayToken});
    await waitFor('the setup test email arrives', async () => (await ok(admin, '/api/setup/mail-check', {})).verification.verified, 60000, 1000);
    await ok(admin, '/api/setup/validate', {});
    const proposal = (await ok(admin, '/api/setup/details')).finish;
    await ok(admin, '/api/setup/prove', {transportId: proposal.transportId, routeIds: proposal.pending, confirm: true});
    await waitFor('the test import finishes', async () => !(await ok(admin, '/api/setup')).proofRun?.running, 240000, 1000);
    await ok(admin, '/api/setup/validate', {}); await ok(admin, '/api/setup/complete', {});
    await admin.reload(); await admin.locator('#menu').waitFor({state: 'visible'});

    // 5: the licensed organization next to the logo, iPad and phone.
    const organization = (await ok(admin, '/api/session')).licensing.license.issuedTo;
    assert.equal(organization, 'small lab');
    for (const [label, kind] of [['iPad', ipad], ['phone', phone]]) {
      const page = label === 'iPad' ? admin : await open(phone);
      if (page !== admin) { await page.goto(origin); await page.locator('#sign-in').waitFor({state: 'visible'}); }
      const org = page.locator('#org-name');
      await org.waitFor({state: 'visible'});
      assert.equal(await org.textContent(), organization, label + ': the licensed organization is shown');
      const box = await org.boundingBox(), logo = await page.locator('header .logo').boundingBox();
      assert(box.x > logo.x && box.x - (logo.x + logo.width) < 200, label + ': next to the logo');
      await page.evaluate(() => { const element = document.querySelector('#org-name'); element.dataset.real = element.textContent; element.textContent = 'Cuberoot Systems Architects and Consolidated Transport Engineering Holdings Ltd'; });
      for (const [width, height] of label === 'iPad' ? [[820, 1180], [768, 1024], [1024, 768]] : [[390, 844]]) {
        await page.setViewportSize({width, height});
        const fit = await org.evaluate(element => ({clipped: element.scrollWidth > element.clientWidth, ellipsis: getComputedStyle(element).textOverflow, right: element.getBoundingClientRect().right}));
        assert(fit.clipped && fit.ellipsis === 'ellipsis' && fit.right <= width, label + ' ' + width + ': a long name is shortened with an ellipsis');
        assert.deepEqual((await layoutProblems(page, false)).filter(problem => /wide/.test(problem)), [], label + ' ' + width + ': no sideways scrolling');
      }
      await page.evaluate(() => { const element = document.querySelector('#org-name'); element.textContent = element.dataset.real; });
      await page.setViewportSize(kind.viewport);
      if (page !== admin) await page.context().close();
    }
    pass('5 the licensed organization is shown next to the logo at iPad and phone size (sign-in page and after sign-in), long names shortened, blank without a licence');

    // 6 in the lab: the set-password emails carry TD Client's root.crt.
    const rootCrt = fs.readFileSync(path.join(theLab.home, '.transportdesk-client', 'tls', 'root.crt'));
    const signInWithLink = async (page, id) => {
      const message = await theLab.waitForMail(id.toLowerCase() + '@example.test', item => item.subject === 'Transport Desk: set your password');
      const cert = message.attachments.find(item => item.filename === 'TD-root-certificate.crt');
      assert(cert && cert.contentType === 'application/x-x509-ca-cert' && new (require("node:crypto").X509Certificate)(cert.content).fingerprint256 === new (require("node:crypto").X509Certificate)(rootCrt).fingerprint256, id + ': the first email carries TD Client\'s root.crt as TD-root-certificate.crt');
      assert(/VPN & Device Management/.test(message.text) && !/PRIVATE KEY/.test(cert.content.toString()), id + ': install steps, no private key');
      await page.goto(message.text.match(/https:\/\/\S+\?set-password=\S+/)[0]);
      await page.locator('#set-password-form [name=password]').fill(passwords[id]);
      await page.locator('#set-password-save').tap();
      await page.locator('#transports[data-ready="1"]').waitFor({state: 'visible', timeout: 30000});
    };
    const alice = await open(ipad), pat = await open(phone), maria = await open(ipad);
    await signInWithLink(alice, 'ALICE'); await signInWithLink(pat, 'PAT'); await signInWithLink(maria, 'MARIA');
    assert(theLab.mailTo('bruno.approver@example.test').every(message => !message.attachments.length), 'the email-only approver never gets the certificate');
    pass('6 lab: every first email (set your password) carries TD-root-certificate.crt with the same bytes as TD Client\'s root.crt; none for the email-only approver');

    // ---- 9 Release in TD ----
    const routes = (await ok(admin, '/api/admin/transports')).routes, devRoute = routes.find(route => route.from.startsWith('DEV/'));
    let mine = await ok(alice, '/api/dev');
    assert.equal(mine.releaseAllowed, false, 'release in TD is off by default');
    assert.deepEqual(mine.modifiableMine, []);
    assert(await alice.locator('#modifiable').isHidden(), 'no Release list while it is off');
    const blocked = await api(alice, '/api/release', {transportId: 'DEVK900103'});
    assert(blocked.status === 403 && /TD does not release transports/.test(blocked.body.error), 'the server refuses while it is off');
    const setupBefore = await ok(admin, '/api/setup');
    await admin.locator('#menu [data-view=setup]').tap();
    await admin.locator('#setup-more').waitFor({state: 'visible', timeout: 20000});
    await admin.locator('#setup-more > summary').tap();
    await waitFor('More settings loaded', async () => Boolean((await admin.locator('#device-cert-status').textContent()).trim()));
    const releaseBox = admin.locator('#release-setting-form [name=allowed]');
    await releaseBox.waitFor({state: 'visible'});
    assert.equal(await releaseBox.isChecked(), false);
    await releaseBox.tap();
    if (!await releaseBox.isChecked()) await releaseBox.check();
    assert.equal(await releaseBox.isChecked(), true, 'the setting is ticked');
    await admin.locator('#release-setting-form button:not(.reveal-toggle)').first().tap();
    const releaseStatus = await waitFor('the release setting is saved', async () => { const text = (await admin.locator('#release-setting-form .status').textContent()).trim(); return text && text !== 'Saving…' && text; });
    assert(/Requesters can release/.test(releaseStatus), 'the setting is saved as on: ' + releaseStatus);
    const setupAfter = await ok(admin, '/api/setup');
    assert(setupBefore.operational && setupAfter.operational && setupAfter.commissioned.fingerprint === setupBefore.commissioned.fingerprint, 'switching release on never pauses operations');
    // A developer creates a transport in the Simulator's Transport Organizer (request + own task, not released).
    const organizerPassword = theLab.simOut.match(/Organizer login ALICE: (\S+)/)?.[1];
    const organizer = await open(ipad);
    await organizer.goto('http://127.0.0.1:8780/');
    await organizer.locator('[name=user]').fill('ALICE'); await organizer.locator('[name=password]').fill(organizerPassword);
    await organizer.getByRole('button', {name: 'Sign in'}).click();
    const create = async title => { await organizer.locator('[name=title]').fill(title); await organizer.getByRole('button', {name: 'Create request'}).click(); return (await organizer.locator('.action-feedback').first().textContent()).match(/DEVK\d{6}/)[0]; };
    const rid = await create('Release in TD check'), blockedRid = await create('Release with a colleague task');
    // A colleague (BOB) also has an open task in the second request (as SE09 allows).
    const state = JSON.parse(fs.readFileSync(theLab.stateFile, 'utf8')), bobTask = 'DEVK' + String(900000 + Math.floor(Math.random() * 90000));
    state.catalog.E070.push([bobTask, 'S', 'D', '', 'BOB', blockedRid]);
    fs.writeFileSync(theLab.stateFile + '.tmp', JSON.stringify(state)); fs.renameSync(theLab.stateFile + '.tmp', theLab.stateFile);
    await alice.reload(); await alice.locator('#transports[data-ready="1"]').waitFor();
    mine = await waitFor('the new transports are listed', async () => { const value = await ok(alice, '/api/dev'); return value.modifiableMine.some(item => item.transportId === rid) && value; });
    assert(mine.modifiableMine.every(item => /Modifiable|Protected/.test(item.status)), 'only not-yet-released transports');
    const catalog = (await ok(admin, '/api/admin/transports')).catalog;
    assert(mine.modifiableMine.every(item => catalog.find(row => row.id === item.transportId)?.owner === 'ALICE'), 'only her own transports (E070 owner = her SAP user)');
    const card = alice.locator('#modifiable');
    await card.waitFor({state: 'visible'});
    assert.equal(await card.locator('.qbody').isHidden(), true, 'the list is collapsed');
    await fitsEverySize(alice, 'Requester home with the Release list', ipad.viewport);
    await tap(card.locator('.qhead'));
    if (await card.locator('.more-rows').isVisible()) await tap(card.locator('.more-rows'));
    const row = card.locator('#modifiable-rows > .row', {hasText: rid});
    await tap(row.locator('button', {hasText: 'Release'}));
    await row.locator('.status').getByText('Released your task').waitFor({timeout: 60000});
    const detail = (await ok(admin, '/api/admin/transport-detail?transport=' + rid)).request;
    assert(detail.status === 'Released' && detail.tasks.every(task => task.status === 'Released'), 'her task, then the request, are released in SAP');
    mine = await waitFor('the released transport can be requested', async () => { const value = await ok(alice, '/api/dev'); return value.releasedMine.some(item => item.transportId === rid) && value; });
    assert(!mine.modifiableMine.some(item => item.transportId === rid), 'it moved to My released transports');
    // Somebody else's transport: refused by the server.
    const others = catalog.find(item => item.owner !== 'ALICE' && /Modifiable/.test(item.status));
    const notOwner = await api(alice, '/api/release', {transportId: others.id});
    assert(notOwner.status === 403 && notOwner.body.error.includes('belongs to ' + others.owner + '. Only its owner may release it'), 'a non-owner is refused');
    // A colleague's open task: stop with a plain message, nothing released.
    const stopped = await api(alice, '/api/release', {transportId: blockedRid});
    assert(stopped.status === 409 && stopped.body.error.includes('Task ' + bobTask) && /belongs to BOB/.test(stopped.body.error) && /Nothing was released/.test(stopped.body.error), 'a task owned by someone else stops the release: ' + stopped.body.error);
    const untouched = (await ok(admin, '/api/admin/transport-detail?transport=' + blockedRid)).request;
    assert(untouched.status !== 'Released' && untouched.tasks.every(task => task.status !== 'Released'), 'nothing was released');
    const report = await ok(admin, '/api/reports?search=' + rid), at = name => report.columns.indexOf(name);
    const reported = report.rows.find(line => line[at('Transport ID')] === rid);
    assert(reported && /Alice/.test(reported[at('Released in TD by')]) && reported[at('Released in TD UTC')] && /^Released/.test(reported[at('Release result')]), 'the release is in Reports (who, when, SAP result)');
    const refusedReport = (await ok(admin, '/api/reports?search=' + blockedRid)).rows.find(line => line[at('Transport ID')] === blockedRid);
    assert(/^Not released/.test(refusedReport[at('Release result')]), 'a refused release is recorded too');
    assert((await ok(admin, '/api/setup')).operational, 'operations never paused');
    pass('9 release in TD: off by default (no Release action, server refuses); on: the owner releases her own transport (tasks, then the request), it appears released and requestable; non-owner refused; a colleague\'s task stops it with nothing released; recorded in Reports; never pauses operations');

    // ---- 8 Emergency import ----
    const qas = (await ok(admin, '/api/admin/transports')).queues[devRoute.to];
    const candidates = (await ok(alice, '/api/dev')).releasedMine.filter(item => item.routeId === devRoute.id && qas.includes(item.transportId)).map(item => item.transportId);
    const [urgent, second] = candidates;
    for (const transportId of [urgent, second]) await ok(alice, '/api/requests', {routeId: devRoute.id, transportId, reason: 'Fix for incident INC-57'});
    const requests = (await ok(alice, '/api/dev')).requests, urgentId = requests.find(record => record.transportId === urgent).id;
    assert(requests.every(record => !record.emergencyImport), 'requesters never see Emergency import');
    assert((await ok(pat, '/api/dev')).requests.every(record => !record.emergencyImport), 'approvers never see Emergency import');
    assert((await ok(maria, '/api/dev')).requests.every(record => !record.emergencyImport), 'movers do not see it before the override token is set');
    const refusedRequester = await api(alice, '/api/emergency-import', {id: urgentId, token: 'x'.repeat(20), reason: 'r'});
    assert.equal(refusedRequester.status, 403, 'the server refuses a requester');
    await alice.reload(); await alice.locator('#transports[data-ready="1"]').waitFor();
    assert(await alice.locator('#emergency').isHidden());
    const token = 'Emergency-token-057-lab';
    await ok(admin, '/api/admin/override-token', {token});
    assert((await ok(maria, '/api/dev')).requests.some(record => record.emergencyImport), 'movers see it once the override token is set');
    // Phone: the overflow action and its panel fit; a wrong token and a missing reason are refused.
    const adminPhone = await open(phone);
    await adminPhone.goto(origin);
    await adminPhone.locator('#local-sign-in [name=user]').fill('WROSALES'); await adminPhone.locator('#local-sign-in [name=password]').fill(adminPassword);
    await adminPhone.locator('#sign-in-button').tap();
    await adminPhone.locator('#transports[data-ready="1"]').waitFor({timeout: 30000});
    const emergencyCard = page => page.locator('#emergency');
    const openPanel = async page => {
      const cardHere = emergencyCard(page);
      await cardHere.waitFor({state: 'visible'});
      if (await cardHere.locator('.qbody').isHidden()) await tap(cardHere.locator('.qhead'));
      const line = cardHere.locator('#emergency-rows > .row', {hasText: urgent});
      assert(await line.locator('.emergency-open').isHidden(), 'the action is behind an overflow menu');
      await tap(line.locator('.emergency-menu > summary'));
      await tap(line.locator('.emergency-open'));
      await line.locator('.emergency-panel').waitFor({state: 'visible'});
      return line;
    };
    let line = await openPanel(adminPhone);
    const warning = await line.locator('.emergency-panel .warnline').textContent();
    assert(warning.includes(urgent) && warning.includes(devRoute.to) && /without the normal approvals/.test(warning), 'a plain warning names the transport and target');
    assert(await line.locator('.emergency-panel [name=token] + .reveal-toggle').isVisible(), 'the token field has the eye button');
    await require('./guide-captures.cjs').shot(adminPhone, 'm-emergency', line);
    assert.deepEqual((await layoutProblems(adminPhone, false)).filter(problem => /wide|cut off/.test(problem)), [], 'phone: the panel fits without sideways scrolling');
    await type(line.locator('[name=token]'), 'Wrong-token-0000000');
    await type(line.locator('[name=reason]'), 'Production down');
    await tap(line.locator('button.danger'));
    await line.locator('.emergency-panel .status').getByText('Invalid override token.').waitFor();
    await type(line.locator('[name=token]'), token);
    await type(line.locator('[name=reason]'), '   ');
    await tap(line.locator('button.danger'));
    await line.locator('.emergency-panel .status').getByText('Write why').waitFor();
    const noReason = await api(adminPhone, '/api/emergency-import', {id: urgentId, token, reason: ''});
    assert(noReason.status === 400 && /mandatory override reason/.test(noReason.body.error), 'the server refuses a missing reason');
    assert((await ok(admin, '/api/dev')).requests.find(record => record.id === urgentId).status === 'waiting', 'nothing changed after the refusals');
    await adminPhone.context().close();
    // iPad: success imports at once and shows the result next to it.
    await admin.locator('#menu [data-view=transports]').tap();
    await admin.locator('#transports[data-ready="1"]').waitFor();
    line = await openPanel(admin);
    await type(line.locator('[name=token]'), token);
    await type(line.locator('[name=reason]'), 'Production down: incident INC-57');
    await tap(line.locator('button.danger'));
    await line.locator('.right .st').getByText('Emergency import · Imported').waitFor({timeout: 90000});
    const after = (await ok(admin, '/api/dev')).requests.find(record => record.id === urgentId);
    assert(after.status === 'imported' && after.statusText.startsWith('Emergency · Imported'), 'imported at once and marked Emergency in its status: ' + after.statusText);
    assert(after.override.emergency && after.override.actorId === 'WROSALES' && after.override.reason === 'Production down: incident INC-57', 'audit: who, when, why');
    const attempt = (await ok(admin, '/api/dev')).attempts.find(item => item.requestId === urgentId);
    assert(/Emergency import by/.test(attempt.trigger), 'the import is recorded as an emergency import');
    const rows = await ok(admin, '/api/reports?search=' + urgent), col = name => rows.columns.indexOf(name), entry = rows.rows.find(item => item[col('Request ID')] === urgentId);
    assert(entry[col('Emergency')] === 'Emergency' && /WROSALES/.test(entry[col('Override by')]) && entry[col('Override notes')] === 'Production down: incident INC-57' && entry[col('Override UTC')], 'Reports: Emergency, who, when, why');
    await admin.locator('#menu [data-view=reports]').tap();
    await admin.locator('#report-rows .row', {hasText: urgent}).getByText('Emergency').first().waitFor({timeout: 20000});
    for (const address of ['admin@example.test', 'alice@example.test']) {
      const message = await theLab.waitForMail(address, item => item.subject === 'Transport Desk: emergency import of ' + urgent + ' into ' + devRoute.to);
      assert(/By: .*WROSALES/.test(message.text) && /Why: Production down: incident INC-57/.test(message.text) && /Result: /.test(message.text), address + ': the emergency import email says who, why and the result');
    }
    assert((await ok(alice, '/api/dev')).requests.find(record => record.id === urgentId).statusText.startsWith('Emergency'), 'the requester sees Emergency in her status');
    pass('8 emergency import on the transports screen (iPad and phone, touch): hidden for requesters and approvers, wrong token and missing reason refused, success imports at once, audit, Emergency in status and Reports, emails to administrators and the requester');
    assert.deepEqual(errors, [], 'no browser errors');
  } finally { await theLab.stop(engine.browser); }
}

(async () => {
  const {browserEngine} = require('./test-lab.cjs');
  const engine = await browserEngine();
  try {
    console.log('TD 0.5.7 small items (browser: ' + engine.engineName + ')');
    await simulatorQr(engine.browser);
    await signInServiceCertificate(engine.browser);
    await emailsAndCertificates();
    await lab(engine);
    console.log('All TD 0.5.7 small-item checks passed.');
  } finally {
    await engine.browser.close().catch(() => {});
    fs.rmSync(work, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exit(1); });
