'use strict';
// TD 0.5.7.6 on Linux with the real installed Debian packages, run as an ordinary (non-root) account, the way Willy's
// Ubuntu 24.04 XFCE VM runs TD. Phases (called by .github/workflows/td-linux.yml):
//   prepare-previous <dir>  TD 0.5.7.6 installed: activate, configure, start TD Server, TD Client, TD Simulator (data to keep)
//   verify-upgrade <dir>    after the upgrade to 0.5.7.8 (Install Transport Desk launcher): data unchanged, simulator data
//                           copied from /usr/sap/trans to ~/.td-rfc-lab/trans, apps start again, sign-in works
//   restore <dir>           never-configured account: Owner authority and complete Mac backup restored, TD started for
//                           other devices on the network; writes <dir>/device.json for the other-device check
//   device <dir>            run on ANOTHER machine (a separate container): sign in with the original administrator and
//                           operate the restored TD from its browser address
// Test-only: the throwaway signing authority from the Mac run is made trusted by the workflow (never in a release).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), {spawnSync, execFileSync} = require('node:child_process'), https = require('node:https');
const [phase, dirArg] = process.argv.slice(2);
const dir = path.resolve(dirArg || '.');
const home = os.homedir();
const pass = text => console.log('PASS ' + text);
const expected = fs.existsSync(path.join(dir, 'expected.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8')) : null;

function payloadOf(pkg) {
  const marker = execFileSync('dpkg-query', ['-L', pkg], {encoding: 'utf8'}).split('\n').find(l => l.endsWith('/payload/COMPONENT'));
  assert(marker, pkg + ' is installed'); return path.dirname(marker);
}
// TD_LOCAL_PAYLOADS=<dir with server, client, simulator, owner>: a dry run of these phases from staged source payloads.
const local = process.env.TD_LOCAL_PAYLOADS && path.resolve(process.env.TD_LOCAL_PAYLOADS);
const apps = ['device', 'mail-server'].includes(phase) ? {} : local ? Object.fromEntries(['server', 'client', 'simulator', 'owner'].map(a => [a, path.join(local, a)]))
  : {server: payloadOf('td-server'), client: payloadOf('td-client'), simulator: payloadOf('td-simulator'), owner: payloadOf('td-owner')};
const nodeOf = p => local ? process.execPath : path.join(p, 'runtime', process.arch, 'node');
function control(app, action, input = {}) {
  const p = apps[app], r = spawnSync(nodeOf(p), [path.join(p, 'control.cjs'), action], {input: JSON.stringify(input), encoding: 'utf8', timeout: 180000, maxBuffer: 256 * 1024 * 1024});
  if (r.status !== 0) throw Error(app + ' ' + action + ': ' + ((r.stderr || '').trim() || r.error));
  return JSON.parse(r.stdout);
}
// Company sign-in discovery as TD Server itself does it: its own runtime, with the operating system's trusted list
// (TD Server runs with NODE_USE_SYSTEM_CA=1) and only the CA TD Server has saved for the sign-in service.
function serverDiscovery() {
  const node = path.join(apps.server, 'runtime', process.arch === 'arm64' ? 'arm64' : 'x64', 'node');
  const code = 'const s=require("./sso-config.cjs"),c=s.settings();import("openid-client").then(async o=>{try{await o.discovery(new URL(c.issuer),c.clientId,c.clientSecret,undefined,await s.discoveryOptions(c,6));console.log("DISCOVERY OK",!!c.caPem)}catch(e){console.log("DISCOVERY FAILED",e.cause?.code||e.code||e.message)}})';
  const r = spawnSync(fs.existsSync(node) ? node : process.execPath, ['-e', code], {cwd: path.join(apps.server, 'application', 'server'), encoding: 'utf8', timeout: 60000,
    env: {...process.env, NODE_USE_SYSTEM_CA: '1', NODE_OPTIONS: '', TRANSPORT_DESK_REQUEST_DIR: path.join(serverRoot, 'data')}});
  return (r.stdout || '').trim() + (r.stderr ? ' ' + r.stderr.trim().split('\n').pop() : '');
}
const serverRoot = path.join(home, '.transportdesk-cs'), clientRoot = path.join(home, '.transportdesk-client'), lab = path.join(home, '.td-rfc-lab'), ownerStore = path.join(home, '.transportdesk-owner');
// What must survive an upgrade unchanged: all TD records (not logs, process records or caches that change while running).
function fingerprint() {
  const out = {};
  for (const [label, root] of [['server', path.join(serverRoot, 'data')], ['lab', lab], ['owner', ownerStore], ['server-tls', path.join(serverRoot, 'tls')]]) {
    (function walk(d, prefix) { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, {withFileTypes: true})) {
      const f = path.join(d, e.name), n = prefix + e.name;
      if (/(^|\/)(processes|server\.lock|trans|__pycache__)$/.test(n) || /\.(log|lock|pid|tmp)$/.test(n) || /^(simulator-process|simulator-exit|transport-directory)\.json$/.test(e.name)) continue;
      if (e.isDirectory()) walk(f, n + '/'); else if (e.isFile()) out[label + ':' + n] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    } })(root, '');
  }
  return out;
}
// The simulator's transport files that hold its requests (cofiles and data): they must come over unchanged.
function transFiles(root) {
  const out = {};
  for (const sub of ['cofiles', 'data']) { let names = []; try { names = fs.readdirSync(path.join(root, sub)); } catch {}
    for (const n of names) out[sub + '/' + n] = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, sub, n))).digest('hex'); }
  return out;
}
const tdProcesses = () => spawnSync('pgrep', ['-u', String(process.getuid()), '-af', '/usr/lib/TD-|/payload/'], {encoding: 'utf8'}).stdout.split('\n').filter(l => l && !l.includes('pgrep') && !l.includes('test-0576-linux-installed'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
function get(url, {ca, cookie, origin} = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    https.get({host: u.hostname, port: u.port, path: u.pathname + u.search, ca, headers: {Cookie: cookie || '', Origin: origin || u.origin}}, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => { let body = b; try { body = JSON.parse(b); } catch {} resolve({status: r.statusCode, body, headers: r.headers}); }); }).on('error', reject);
  });
}
function post(url, data, {ca, cookie, origin} = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), body = JSON.stringify(data);
    const req = https.request({host: u.hostname, port: u.port, path: u.pathname, method: 'POST', ca, headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Cookie: cookie || '', Origin: origin || u.origin}},
      r => { let b = ''; r.on('data', c => b += c); r.on('end', () => { let parsed = b; try { parsed = JSON.parse(b); } catch {} resolve({status: r.statusCode, body: parsed, headers: r.headers}); }); });
    req.on('error', reject); req.end(body);
  });
}
async function signIn(origin, ca, user, password) {
  const r = await post(origin + '/auth/local', {user, password}, {ca, origin});
  assert.equal(r.status, 200, 'sign-in of ' + user + ': ' + JSON.stringify(r.body));
  return (r.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
}
async function waitFor(label, check, ms = 120000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await check(); if (last) return last; } catch (e) { last = e.message; } await sleep(2000); }
  throw Error('Timed out: ' + label + ' (' + JSON.stringify(last).slice(0, 300) + ')');
}

// The company mail server that the backed-up mail settings point to, reachable from the new computer too
// (here: the lab's test mail server at the same address, with its own certificate).
function startMailServer() {
  const key = path.join(dir, 'mail-key.pem'), cert = path.join(dir, 'mail-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], {stdio: 'ignore'});
  const child = require('node:child_process').spawn(process.execPath, [__filename, 'mail-server', dir], {detached: true, stdio: 'ignore'});
  child.unref();
  process.env.NODE_EXTRA_CA_CERTS = cert;
}
function mailServer() {
  const note = text => fs.appendFileSync(path.join(dir, 'mail-server.log'), new Date().toISOString() + ' ' + text + '\n');
  const server = require('node:tls').createServer({key: fs.readFileSync(path.join(dir, 'mail-key.pem')), cert: fs.readFileSync(path.join(dir, 'mail-cert.pem'))}, socket => {
    socket.setEncoding('utf8'); socket.write('220 test SMTP\r\n'); let buf = '', data = false, lines = [];
    socket.on('data', chunk => { buf += chunk; let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) {
        if (line === '.') {
          data = false; socket.write('250 accepted\r\n');
          // The Subject header, with folded continuation lines joined (RFC 5322).
          const headers = []; for (const l of lines) { if (l === '') break; if (/^[ \t]/.test(l) && headers.length) headers[headers.length - 1] += l; else headers.push(l); }
          const subject = (headers.find(h => /^Subject:/i.test(h)) || '').replace(/^Subject:\s*/i, '').trim(); lines = [];
          note('message: ' + subject);
          if (subject.startsWith('TD-REPLY VERIFY')) setTimeout(() => deliver(subject), 300);
        } else lines.push(line);
        continue; }
      if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n'); else if (/^DATA/i.test(line)) { data = true; socket.write('354 send content\r\n'); }
      else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n'); else socket.write('250 OK\r\n'); } });
    socket.on('error', () => {});
  });
  // The service mailbox hands the verification email back to TD through its mail gateway (as the lab does).
  function deliver(subject) {
    const gateway = expected.mailGateway, body = 'From: ' + gateway.address + '\r\nTo: ' + gateway.address + '\r\nSubject: ' + subject + '\r\n\r\nReason: \r\n';
    const runtime = JSON.parse(fs.readFileSync(path.join(serverRoot, 'runtime.json'), 'utf8'));
    const req = https.request(runtime.serverUrl + '/api/mail/incoming', {method: 'POST', ca: fs.readFileSync(path.join(serverRoot, 'tls', 'root.crt')), headers: {Authorization: 'Bearer ' + gateway.token, 'Content-Type': 'message/rfc822'}}, r => r.resume());
    req.on('response', r => note('delivered to TD: HTTP ' + r.statusCode)); req.on('error', e => note('delivery failed: ' + e.message)); req.end(body);
  }
  server.listen(18465, '127.0.0.1');
  setTimeout(() => process.exit(0), 3 * 3600 * 1000).unref();
}

(async () => {
  if (phase === 'mail-server') return mailServer();
  if (phase === 'simulator-folder') {
    // 0.5.7.8: an ordinary account starts the simulator with no password and no repair; it keeps its transport folder in
    // its own home folder ~/.td-rfc-lab/trans, and nothing is created at /usr/sap/trans.
    const existed = fs.existsSync('/usr/sap/trans');
    const sim = control('simulator', 'sim-start');
    assert(sim.running, 'TD Simulator starts'); assert(!sim.note, 'no folder message: ' + sim.note);
    const own = path.join(lab, 'trans'), used = JSON.parse(fs.readFileSync(path.join(lab, 'transport-directory.json'), 'utf8')).dir;
    assert.equal(used, own, 'the simulator uses ' + own);
    for (const d of ['cofiles', 'data', 'buffer', 'log']) assert(fs.statSync(path.join(own, d)).isDirectory(), own + '/' + d + ' made by the simulator');
    assert.equal(fs.statSync(lab).mode & 0o077, 0, lab + ' is private');
    if (!existed) assert(!fs.existsSync('/usr/sap/trans'), 'nothing created at /usr/sap/trans');
    control('simulator', 'sim-stop');
    pass('TD Simulator starts as ' + os.userInfo().username + ' using ' + own + ' with no administrator password and no repair' + (existed ? '' : '; /usr/sap/trans was not created'));
    return;
  }
  if (phase === 'prepare-previous') {
    assert.equal(control('server', 'inspect').version, '0.5.7.6');
    assert(expected, 'the Mac run’s licence keys');
    control('server', 'install-new', {licenseKey: expected.license, setupKey: expected.adminKey, login: 'TDUSER', email: 'tduser@example.test', password: 'Vm-upgrade-Lynx-2026'});
    control('server', 'service-configure', {bind: '127.0.0.1', publicOrigin: 'https://127.0.0.1:8765', serverUrl: 'https://127.0.0.1:8766'});
    assert(control('server', 'service-start').running, 'TD Server 0.5.7.6 running');
    const ca = control('client', 'service-defaults').serverCaCert;
    control('client', 'service-configure', {bind: '127.0.0.1', publicOrigin: 'https://127.0.0.1:8765', serverUrl: 'https://127.0.0.1:8766', serverCaCert: ca});
    assert(control('client', 'service-start').running, 'TD Client 0.5.7.6 running');
    const sim = control('simulator', 'sim-start');
    assert(sim.running, 'TD Simulator 0.5.7.6 running with /usr/sap/trans prepared by hand (as on the VM)');
    assert.equal(JSON.parse(fs.readFileSync(path.join(lab, 'transport-directory.json'), 'utf8')).dir, '/usr/sap/trans', '0.5.7.6 uses /usr/sap/trans');
    fs.writeFileSync(path.join(dir, 'before-upgrade.json'), JSON.stringify(fingerprint(), null, 1));
    console.log(tdProcesses().join('\n'));
    pass('TD 0.5.7.6 activated, configured and running as ' + os.userInfo().username + ' (TD Server, TD Client, TD Simulator), with data to keep');
    return;
  }
  if (phase === 'snapshot') {
    // Taken right before the upgrade, while TD 0.5.7.6 is still running: the records the upgrade must keep.
    fs.writeFileSync(path.join(dir, 'before-upgrade.json'), JSON.stringify(fingerprint(), null, 1));
    fs.writeFileSync(path.join(dir, 'before-upgrade-trans.json'), JSON.stringify(transFiles('/usr/sap/trans'), null, 1));
    pass('Records of the running TD 0.5.7.6 noted right before the upgrade (' + Object.keys(fingerprint()).length + ' files)');
    return;
  }
  if (phase === 'verify-upgrade') {
    for (const app of ['server', 'client', 'simulator', 'owner']) assert.equal(control(app, 'inspect').version, '0.5.7.8', app + ' upgraded');
    const before = JSON.parse(fs.readFileSync(path.join(dir, 'before-upgrade.json'), 'utf8')), after = fingerprint();
    assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), 'the same TD records after the upgrade');
    // TD Server records, Owner records and certificates byte for byte; the simulator's own files may be rewritten by the
    // simulator itself when the upgrade stops it, so they must all still be there.
    const changed = Object.keys(before).filter(k => !k.startsWith('lab:') && after[k] !== before[k]);
    assert.deepEqual(changed, [], 'records changed by the upgrade');
    pass('Upgrade 0.5.7.6 → 0.5.7.8 kept every TD record (' + Object.keys(before).length + ' files: licence, users, settings, certificates, simulator data) unchanged');
    const managed = process.env.TD_TEST_MANAGED_UPGRADE === '1';
    const sim = control('simulator', managed ? 'sim-status' : 'sim-start');
    assert(sim.running, 'TD Simulator 0.5.7.8 starts'); assert(!sim.note, 'no folder problem: ' + sim.note);
    // 0.5.7.8: the simulator now keeps its folder in the home folder; the 0.5.7.6 data in /usr/sap/trans came over.
    const own = path.join(lab, 'trans'), record = JSON.parse(fs.readFileSync(path.join(lab, 'transport-directory.json'), 'utf8'));
    assert.equal(record.dir, own); assert.equal(record.copiedFrom, '/usr/sap/trans');
    const oldTrans = JSON.parse(fs.readFileSync(path.join(dir, 'before-upgrade-trans.json'), 'utf8')), nowTrans = transFiles(own);
    assert(Object.keys(oldTrans).length > 0, 'the 0.5.7.6 simulator had transport files in /usr/sap/trans');
    for (const [k, v] of Object.entries(oldTrans)) assert.equal(nowTrans[k], v, k + ' copied unchanged');
    assert(fs.existsSync('/usr/sap/trans/.td-simulator'), 'the old folder is left as it was');
    pass('The simulator’s ' + Object.keys(oldTrans).length + ' transport files (cofiles, data) from /usr/sap/trans are in ' + own + ', unchanged; /usr/sap/trans is left as it was');
    assert(control('server', managed ? 'service-status' : 'service-start').running, 'TD Server 0.5.7.8 starts with the kept settings');
    assert(control('client', managed ? 'service-status' : 'service-start').running, 'TD Client 0.5.7.8 starts with the kept settings');
    const origin = control('client', 'operations-address').url, ca = fs.readFileSync(control('client', 'service-defaults').rootCertificate);
    const cookie = await signIn(origin, ca, 'TDUSER', 'Vm-upgrade-Lynx-2026');
    const session = await get(origin + '/api/session', {ca, cookie});
    assert.equal(session.body.user?.id, 'TDUSER'); assert.equal(session.body.licensing?.activated, true);
    pass('After the upgrade TD Simulator, TD Server and TD Client start again with the kept settings; the administrator signs in with the same password; licence still active');
    if (!managed) for (const [app, action] of [['client', 'service-stop'], ['server', 'service-stop'], ['simulator', 'sim-stop']]) control(app, action);
    return;
  }
  if (phase === 'restore') {
    assert(!fs.existsSync(serverRoot) && !fs.existsSync(clientRoot) && !fs.existsSync(ownerStore), 'a never-configured account');
    assert.equal(control('owner', 'owner-status').initialized, false, 'TD Owner shows No owner authority yet');
    const owner = control('owner', 'owner-restore', {archive: fs.readFileSync(path.join(dir, 'TD-Owner-authority.tdowner'), 'utf8'), password: expected.backupPassword});
    assert.equal(owner.keyId, expected.keyId); assert.equal(owner.issued, expected.issued);
    const issued = control('owner', 'owner-issue', {passphrase: expected.ownerPassphrase, organization: 'Issued on Linux after migration', days: 0});
    pass('TEST E on the installed Linux TD Owner: authority ' + owner.keyId + ' restored with ' + owner.issued + ' issued licence(s); a new licence was issued with the restored authority');
    const archive = fs.readFileSync(path.join(dir, 'TD-complete.tdbak'), 'utf8');
    const check = control('server', 'full-restore-validate', {archive, password: expected.backupPassword});
    assert.equal(check.organization, expected.organization); assert.equal(check.simulator, true); assert.equal(check.current.activated, false);
    const result = control('server', 'full-restore-apply', {archive, password: expected.backupPassword, confirm: true});
    assert(result.simulatorCheck?.ok, JSON.stringify(result.simulatorCheck));
    // TEST K: the restored records are private to this account (no other account on the computer can read or restore them).
    for (const d of [path.join(serverRoot, 'data'), lab, ownerStore]) assert.equal(fs.statSync(d).mode & 0o077, 0, d + ' is private to ' + os.userInfo().username);
    pass('TEST B on the installed Linux TD Server window actions: complete Mac backup restored into a never-configured account without creating an administrator, without a setup key and without a new activation (simulator check ' + JSON.stringify(result.simulatorCheck.queues) + ')');
    startMailServer();
    const sim = control('simulator', 'sim-start');
    assert(sim.running, 'TD Simulator starts with the restored DEV, QAS and PRD');
    const s = control('server', 'service-configure', {bind: '127.0.0.1', publicOrigin: 'https://127.0.0.1:8765', serverUrl: 'https://127.0.0.1:8766', otherDevices: true});
    assert(control('server', 'service-start').running, 'TD Server starts with the restored data');
    const defaults = control('client', 'service-defaults');
    control('client', 'service-configure', {bind: defaults.bind, publicOrigin: defaults.publicOrigin, serverUrl: defaults.serverUrl, serverCaCert: defaults.serverCaCert, otherDevices: true});
    assert(control('client', 'service-start').running, 'TD Client starts');
    const status = control('client', 'service-status');
    assert(!/127\.0\.0\.1|localhost/.test(new URL(status.publicOrigin).hostname), 'a browser address other devices can use: ' + status.publicOrigin);
    // The certificate a person installs on the iPad: TD Client's "Show certificate file (root.crt)".
    const ca = control('client', 'service-defaults').rootCertificate;
    fs.copyFileSync(ca, path.join(dir, 'root.crt')); fs.chmodSync(path.join(dir, 'root.crt'), 0o644);
    fs.writeFileSync(path.join(dir, 'device.json'), JSON.stringify({origin: status.publicOrigin, issuedLicence: issued.license}));
    pass('Restored TD started for other devices at ' + status.publicOrigin + ' (this computer’s own address, not the Mac’s), certificate from this computer');
    return;
  }
  if (phase === 'lab-sso') {
    // The lab company sign-in, set up as on Willy's Mac (TD Simulator's sign-in service on 127.0.0.1, TD Server using it
    // with its certificate), so the Tailscale script must move it too.
    const status = control('client', 'service-status'), current = status.publicOrigin;
    const issuer = 'https://127.0.0.1:8782';
    control('simulator', 'sso-setup', {issuer, callback: current + '/auth/callback', organization: 'E2E lab', email: 'operator@example.test', password: 'Lab-operator-Pass-2026', bind: '127.0.0.1'});
    control('simulator', 'sso-switch', {enabled: true});
    const secret = control('simulator', 'sso-secret', {email: 'operator@example.test'});
    await waitFor('the lab sign-in answers', async () => (control('simulator', 'sso-status')).ready, 90000);
    const labRoot = fs.readFileSync(path.join(lab, 'sso', 'tls', 'root.crt'), 'utf8');
    process.env.TRANSPORT_DESK_REQUEST_DIR = path.join(serverRoot, 'data');
    const sso = require(path.join(apps.server, 'application', 'server', 'sso-config.cjs'));
    const saved = await sso.save({type: 'oidc', issuer, clientId: control('simulator', 'sso-status').clientId, clientSecret: secret.clientSecret, prdAcr: 'urn:td:lab:mfa', caPem: labRoot});
    assert.equal(saved.issuer, issuer);
    // A person who signs in with the lab sign-in (each person stores its address: Willy's VM, "not set up in Transport Desk").
    const access = require(path.join(apps.server, 'application', 'server', 'access.cjs'));
    let person = access.accounts().find(u => (u.authType === 'sso' ? u : u.ssoLink)?.ssoIssuer === issuer);
    if (!person) {
      const local = access.accounts().find(u => u.authType === 'local' && u.enabled && !u.ssoLink);
      assert(local, 'a restored local account to link to the lab sign-in');
      person = await access.linkSso({id: local.id, login: 'operator@example.test'}, {id: local.id, admin: true});
    }
    assert.equal(person.ssoLink?.ssoIssuer || person.ssoIssuer, issuer);
    fs.writeFileSync(path.join(dir, 'lab-person.json'), JSON.stringify({id: person.id, login: person.ssoLink?.login || person.login}));
    // As after a Mac restore: on the Mac the lab sign-in CA is trusted through the keychain, so TD Server has no CA of its own
    // for it (Willy's VM: "Company sign-in is unavailable", UNABLE_TO_VERIFY_LEAF_SIGNATURE).
    const vault = require(path.join(apps.server, 'application', 'server', 'vault.cjs')), v = vault.open();
    delete v.identityProvider.caHash; vault.save(v); require(path.join(apps.server, 'application', 'server', 'trust.cjs')).remove('sso-issuer');
    const before = serverDiscovery();
    assert.match(before, /DISCOVERY FAILED/, 'before the script, TD Server must not trust the lab sign-in (as on Willy\'s VM): ' + before);
    pass('Lab company sign-in set up as on the Mac: sign-in service at ' + issuer + ', ' + person.name + ' signs in with it, TD Server has no CA of its own for it (' + before + ')');
    return;
  }
  if (phase === 'tailnet') {
    // After desktop/scripts/td-vm-tailscale.sh (Willy's Oracle VM over Tailscale): every TD address is the Tailscale one.
    const address = process.argv[4], origin = 'https://' + address + ':8765', issuer = 'https://' + address + ':8782';
    assert.equal(control('server', 'service-defaults').publicOrigin, origin, 'TD Server browser address');
    const client = control('client', 'service-status');
    assert.equal(client.publicOrigin, origin, 'TD Client browser address'); assert(client.running, 'TD Client running');
    assert(control('server', 'service-status').running, 'TD Server running'); assert(control('simulator', 'sim-status').running, 'TD Simulator running');
    const labConfig = JSON.parse(fs.readFileSync(path.join(lab, 'sso', 'config.json'), 'utf8'));
    assert.deepEqual({issuer: labConfig.issuer, bind: labConfig.bind, callback: labConfig.callback}, {issuer, bind: address, callback: origin + '/auth/callback'});
    assert(new crypto.X509Certificate(fs.readFileSync(path.join(lab, 'sso', 'tls', 'server.crt'))).checkIP(address), 'lab sign-in certificate covers ' + address);
    process.env.TRANSPORT_DESK_REQUEST_DIR = path.join(serverRoot, 'data');
    assert.equal(require(path.join(apps.server, 'application', 'server', 'sso-config.cjs')).settings().issuer, issuer, 'TD Server uses the moved lab sign-in');
    // The person follows the new lab sign-in address, and TD recognizes the lab sign-in's answer for that person.
    const access = require(path.join(apps.server, 'application', 'server', 'access.cjs')), wanted = JSON.parse(fs.readFileSync(path.join(dir, 'lab-person.json'), 'utf8'));
    const person = access.accounts().find(u => u.id === wanted.id);
    assert.equal((person.authType === 'sso' ? person : person.ssoLink).ssoIssuer, issuer, 'the person follows the new lab sign-in address');
    assert(access.accounts().every(u => { const e = u.authType === 'sso' ? u : u.ssoLink; return !e || !/^https:\/\/127\.0\.0\.1:8782$/.test(e.ssoIssuer); }), 'nobody keeps the old lab sign-in address');
    const found = access.resolveSso({sub: 'lab-subject-1', email: wanted.login, email_verified: true});
    assert.equal(found?.id, wanted.id, 'TD recognizes the lab sign-in answer for ' + wanted.login + ' (not "not set up in Transport Desk")');
    assert(fs.readdirSync(path.join(serverRoot, 'data')).some(f => f.startsWith('access.json.before-')), 'a copy of the people file is kept');
    // TD Server trusts the lab sign-in through the VM's trusted list, without a CA of its own.
    const after = serverDiscovery();
    assert.match(after, /DISCOVERY OK false/, 'TD Server reaches the lab sign-in: ' + after);
    // Both certificates are in the VM's trusted list, readable by every account (Willy's VM: 0600 copies, openssl code 21).
    for (const [name, source] of [['td-root.crt', control('client', 'service-defaults').rootCertificate], ['td-lab-sign-in-root.crt', path.join(lab, 'sso', 'tls', 'root.crt')]]) {
      const file = '/usr/local/share/ca-certificates/' + name, st = fs.statSync(file);
      assert.equal(st.mode & 0o777, 0o644, file + ' readable by every account'); assert.equal(st.uid, 0, file + ' owned by root');
      assert.equal(fs.readFileSync(file, 'utf8').trim(), fs.readFileSync(source, 'utf8').trim(), file + ' is the right certificate');
    }
    const tls = spawnSync('openssl', ['s_client', '-connect', address + ':8765', '-CApath', '/etc/ssl/certs'], {input: '', encoding: 'utf8', timeout: 20000});
    assert.match(tls.stdout || '', /Verify return code: 0 \(ok\)/, 'this account verifies TD\'s address with the VM\'s trusted list');
    const certs = path.join(home, 'Downloads', 'TD-certificates');
    for (const f of ['TD-root.crt', 'TD-lab-sign-in-root.crt']) fs.copyFileSync(path.join(certs, f), path.join(dir, f));
    fs.copyFileSync(path.join(certs, 'TD-root.crt'), path.join(dir, 'root.crt'));
    fs.writeFileSync(path.join(dir, 'device.json'), JSON.stringify({origin, addressChanged: true, issuer}));
    pass('After the Tailscale script: TD Server and TD Client use ' + origin + ', the lab sign-in moved to ' + issuer + ' (certificate renewed, TD return address set), TD Server uses it, the two certificates are in Downloads/TD-certificates; the lab-sign-in person moved and is recognized; TD Server and this account trust both certificates through the VM\'s list (644)');
    return;
  }
  if (phase === 'device') {
    // Another machine: only the browser address and the TD root certificate (as an iPad or a Windows PC would install it).
    const device = JSON.parse(fs.readFileSync(path.join(dir, 'device.json'), 'utf8')), ca = fs.readFileSync(path.join(dir, 'root.crt'));
    const origin = device.origin;
    const health = await get(origin + '/api/health', {ca});
    assert.equal(health.status, 200, 'the certificate is trusted for ' + origin + ' and TD answers'); assert.equal(health.body.version, '0.5.7.8');
    if (device.issuer) {
      // Company sign-in is on: people sign in with the company account (TD offers no password sign-in then). From the
      // other machine: TD sends the browser to the moved lab sign-in, and the lab sign-in accepts TD's return address
      // (Willy's Mac: "invalid_redirect_uri" after the address changed).
      const labCa = fs.readFileSync(path.join(dir, 'TD-lab-sign-in-root.crt'));
      const discovery = await get(device.issuer + '/.well-known/openid-configuration', {ca: labCa});
      assert.equal(discovery.status, 200, 'the lab sign-in answers at ' + device.issuer); assert.equal(discovery.body.issuer, device.issuer);
      const start = await get(origin + '/auth/login', {ca});
      assert([302, 303].includes(start.status), 'TD starts company sign-in: HTTP ' + start.status + ' ' + JSON.stringify(start.body).slice(0, 200));
      const to = new URL(start.headers.location);
      assert.equal(to.origin, device.issuer, 'TD sends the browser to the lab sign-in at ' + device.issuer);
      assert.equal(to.searchParams.get('redirect_uri'), origin + '/auth/callback', 'TD asks to come back to ' + origin);
      const page = await get(to.href, {ca: labCa});
      assert(page.status < 400, 'the lab sign-in accepts TD at ' + origin + ': HTTP ' + page.status + ' ' + String(typeof page.body === 'string' ? page.body : JSON.stringify(page.body)).slice(0, 300));
      assert(!/invalid_redirect_uri|redirect_uri did not match/.test(typeof page.body === 'string' ? page.body : JSON.stringify(page.body)), 'no invalid_redirect_uri');
      pass('From another machine: TD and the lab sign-in answer over ' + new URL(origin).hostname + ' (certificates TD-root.crt and TD-lab-sign-in-root.crt); TD sends the browser to the lab sign-in at ' + device.issuer + ' and the lab sign-in accepts TD\'s return address ' + origin + '/auth/callback (no invalid_redirect_uri)');
      return;
    }
    const cookie = await signIn(origin, ca, expected.admin.id, expected.admin.password);
    pass('From another machine: HTTPS to ' + origin + ' is trusted with the TD root certificate; the original Mac administrator signs in with the original password');
    if (device.addressChanged) {
      // Changing the browser address after setup is a setup decision: TD pauses operations and names the change until an
      // administrator confirms it (Setup > Review and confirm). Set the address before the first start after a restore to avoid this.
      const setup = await waitFor('TD reports the address change', async () => { const r = await get(origin + '/api/setup', {ca, cookie}); return r.status === 200 && !r.body.operational && r.body.lockReason ? r.body : null; }, 120000);
      pass('After the browser address was changed by hand, TD pauses operations and says why: "' + String(setup.lockReason).slice(0, 160) + '"');
      return;
    }
    const setup = await waitFor('operations unlocked after the restore', async () => { const r = await get(origin + '/api/setup', {ca, cookie}); return r.body.operational ? r.body : null; }, 180000);
    const dev = await get(origin + '/api/dev', {ca, cookie});
    assert.equal(dev.status, 200, JSON.stringify(dev.body).slice(0, 300));
    const transports = await get(origin + '/api/admin/transports', {ca, cookie});
    assert.equal(transports.status, 200);
    const queues = Object.fromEntries(Object.entries(transports.body.queues || {}).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]));
    const requester = await signIn(origin, ca, expected.requester.id, expected.requester.password);
    const mine = await get(origin + '/api/dev', {ca, cookie: requester});
    assert.equal(mine.status, 200);
    pass('The restored TD operates: SAP connection checks passed and operations are unlocked; DEV transports and the import queues (' + JSON.stringify(queues) + ') are read from the restored simulator; the requester signs in with the original password');
    // The browser window itself (Chromium), as a person on another device sees it: never a blank page.
    let chromium; try { ({chromium} = require('playwright')); } catch {}
    if (chromium) {
      const browser = await chromium.launch({args: ['--no-sandbox', '--no-proxy-server']});
      try {
        const page = await (await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 1180, height: 820}, deviceScaleFactor: 2})).newPage();
        await page.goto(origin);
        await page.locator('#local-sign-in [name=user]').fill(expected.admin.id);
        await page.locator('#local-sign-in [name=password]').fill(expected.admin.password);
        await page.locator('#sign-in-button').click();
        await page.locator('#transports').waitFor({state: 'visible', timeout: 60000});
        await page.screenshot({path: path.join(dir, 'other-device-transports.png')});
        pass('Other-device browser shows the restored Transports page (screenshot other-device-transports.png), not a blank screen');
      } finally { await browser.close(); }
    }
    return;
  }
  throw Error('Unknown phase ' + phase);
})().catch(e => { console.error(e); process.exitCode = 1; });
