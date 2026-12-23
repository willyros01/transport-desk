'use strict';
// TD 0.5.7.6 acceptance: Full Restore from the TD Server desktop window (fresh, partial, existing installations),
// failed restores (wrong password, damage, foreign authority, interruption, running simulator, rollback), Undo last
// restore, 0.5.7.5 backups, Owner authority backup and restore, licences across computers, and the simulator folder
// rules. Uses a throwaway signing authority only; the embedded production public key is never changed in the source.
//
// Cross-computer mode (GitHub): TD_0576_EXPORT_DIR=<dir> writes a complete TD backup, an Owner backup and issued
// licences made on this computer; TD_0576_IMPORT_DIR=<dir> restores those on another operating system.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict'), {execFileSync, spawn, spawnSync} = require('node:child_process');

const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(process.env.RUNNER_TEMP || os.tmpdir()), 'td-0576-'));
const installed = process.env.TD_INSTALLED_ROOT ? path.resolve(process.env.TD_INSTALLED_ROOT) : null;
const exportDir = process.env.TD_0576_EXPORT_DIR && path.resolve(process.env.TD_0576_EXPORT_DIR);
const importDir = process.env.TD_0576_IMPORT_DIR && path.resolve(process.env.TD_0576_IMPORT_DIR);
const results = path.resolve('test-results', '0576');
fs.mkdirSync(results, {recursive: true});
const log = [];
const pass = text => { console.log('PASS ' + text); log.push('PASS ' + text); };
// Where the test is, printed every 30 seconds, so a slow or stuck step is visible in the GitHub log.
let doing = 'starting', since = Date.now();
const step = what => { doing = what; since = Date.now(); console.log('… ' + what); };
setInterval(() => console.log('… still: ' + doing + ' (' + Math.round((Date.now() - since) / 1000) + ' s)'), 30000).unref();
const serverHome = home => path.join(home, process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS' : '.transportdesk-cs');
const BACKUP_PASSWORD = 'Restore-test-only-2026!', ADMIN_PASSWORD = 'Original-Admin-Zebra-42', OWNER_PASSPHRASE = 'Owner-test-passphrase-0576', OWNER_BACKUP_PASSWORD = 'Owner-backup-test-0576!';
const python = installed ? path.join(installed, 'simulator', 'runtime', process.arch, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  : path.resolve('TD-Simulator', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

// One staged copy of each desktop payload (installed packages when TD_INSTALLED_ROOT is given).
function stage(component, source) {
  const p = path.join(tmp, 'payload-' + component);
  if (installed) { fs.cpSync(fs.realpathSync(path.join(installed, component)), p, {recursive: true}); return p; }
  fs.mkdirSync(p);
  fs.cpSync(source, path.join(p, 'application'), {recursive: true, filter: f => !/[\\/](?:\.venv|__pycache__|data)(?:[\\/]|$)/.test(f)});
  for (const f of ['control.cjs', 'service.cjs', 'simulator.cjs']) if (fs.existsSync('desktop/' + f)) fs.copyFileSync('desktop/' + f, path.join(p, f));
  fs.writeFileSync(path.join(p, 'COMPONENT'), component);
  return p;
}
const serverPayload = stage('server', 'TD-Server'), ownerPayload = stage('owner', 'TD-Owner');
const node = p => installed ? path.join(p, 'runtime', process.arch, process.platform === 'win32' ? 'node.exe' : 'node') : process.execPath;
function envFor(home, extra = {}) {
  const e = {...process.env, HOME: home, USERPROFILE: home, ...(installed ? {} : {TD_PYTHON: python}), ...extra};
  // Hosted Macs: no Keychain prompts in a test; each computer still has its own, different vault key.
  if (process.platform === 'darwin') e.TD_VAULT_KEY = crypto.createHash('sha256').update(home).digest().toString('base64');
  return e;
}
function control(payload, home, action, input = {}, extra = {}) {
  step(path.basename(payload) + ' ' + action + ' (' + path.basename(home) + ')');
  const r = spawnSync(node(payload), [path.join(payload, 'control.cjs'), action], {input: JSON.stringify(input), env: envFor(home, extra), encoding: 'utf8', timeout: 120000, maxBuffer: 256 * 1024 * 1024});
  if (r.status !== 0) throw Object.assign(Error((r.stderr || '').trim() || 'control failed: ' + action), {status: r.status});
  return JSON.parse(r.stdout);
}
// Server code run inside the staged server application, with the desktop's own data folder.
function server(home, code, extra = {}) {
  step('server code (' + path.basename(home) + ')');
  const r = spawnSync(node(serverPayload), ['-e', 'const fs=require("fs"),path=require("path"),assert=require("assert/strict"),b=require("./server/backup.cjs"),m=require("./server/model.cjs"),v=require("./server/vault.cjs"),l=require("./server/licensing.cjs");(async()=>{' + code + '})().then(x=>console.log(JSON.stringify(x===undefined?null:x))).catch(e=>{console.error(e.stack||e);process.exit(1)})'],
    {cwd: path.join(serverPayload, 'application'), env: envFor(home, {TRANSPORT_DESK_REQUEST_DIR: path.join(serverHome(home), 'data'), ...extra}), encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024});
  if (r.status !== 0) throw Error(r.stderr || String(r.error));
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
// A fingerprint of every file in a folder (to prove "nothing was changed").
function fingerprint(dir) {
  const out = {};
  (function walk(d, prefix) { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    const f = path.join(d, e.name), n = prefix + e.name;
    if (e.isDirectory()) walk(f, n + '/'); else if (e.isFile()) out[n] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  } })(dir, '');
  return JSON.stringify(out);
}
const freshHome = name => { const h = path.join(tmp, name); fs.mkdirSync(h, {recursive: true}); return h; };

// The throwaway authority: the staged server trusts it (as an owner-prepared build would).
const issuer = require(path.join(ownerPayload, 'application', 'issuer.cjs'));
let ownerHome, keys, otherKeys;
function prepareAuthority(publicJson) {
  const target = path.join(serverPayload, 'application', 'server', 'license-public.json');
  fs.writeFileSync(target, JSON.stringify({version: 1, authorities: [JSON.parse(publicJson)]}, null, 2));
}

const simulators = new Set();
async function startSimulator(home) {
  step('start simulator (' + path.basename(home) + ')');
  const lab = path.join(home, '.td-rfc-lab'), token = 'test-0576-control-' + crypto.randomBytes(6).toString('hex');
  fs.mkdirSync(lab, {recursive: true}); fs.writeFileSync(path.join(lab, 'desktop-control-token'), token);
  const script = installed ? path.join(installed, 'simulator', 'application', 'start_lab.py') : 'TD-Simulator/start_lab.py';
  const sim = spawn(python, [script, '--state-file', path.join(lab, 'state.json')], {env: envFor(home, {TD_LAB_TRANS_DIR: path.join(lab, 'trans'), TD_LAB_CONTROL_TOKEN: token, TD_LAB_RFC_PASSWORD: 'test-only-pass'}), stdio: ['ignore', 'inherit', 'inherit']});
  simulators.add(sim);
  const call = (route, body) => fetch('http://127.0.0.1:8781/' + route, {method: body ? 'POST' : 'GET', headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  // A first start creates the sample transports; a hosted Mac can need more than half a minute for it.
  let ready = false; for (let i = 0; i < 360 && !ready && sim.exitCode === null; i++) { try { ready = (await call('status')).ok; } catch {} if (!ready) await new Promise(r => setTimeout(r, 250)); }
  assert(ready, 'simulator readiness');
  // The simulator may already have ended before this waits for it (its exit event has then passed): check first.
  const ended = () => sim.exitCode !== null || sim.signalCode !== null;
  return {sim, call, async stop() {
    try { await call('stop', {}); } catch {}
    for (let i = 0; i < 80 && !ended(); i++) await new Promise(r => setTimeout(r, 100));
    if (!ended()) { sim.kill('SIGKILL'); for (let i = 0; i < 50 && !ended(); i++) await new Promise(r => setTimeout(r, 100)); }
  }};
}

// ---------------------------------------------------------------------------------------------------------------
async function makeSource() {
  ownerHome = freshHome('owner-mac');
  assert.throws(() => control(ownerPayload, ownerHome, 'owner-create', {passphrase: OWNER_PASSPHRASE, confirm: OWNER_PASSPHRASE}), /Tick the box/);
  assert.equal(control(ownerPayload, ownerHome, 'owner-status').initialized, false, 'a refused Create leaves no authority');
  const created = control(ownerPayload, ownerHome, 'owner-create', {passphrase: OWNER_PASSPHRASE, confirm: OWNER_PASSPHRASE, understood: 'yes'});
  const store = path.join(ownerHome, '.transportdesk-owner');
  const s = control(ownerPayload, ownerHome, 'owner-status');
  assert.equal(s.keyId, created.keyId); assert.equal(s.official, false, 'a test authority is not the official one'); assert.equal(s.officialKeyId, 'a97f6f318c47da498d25bc54');
  pass('TD Owner: Create needs the plain confirmation; a new authority is reported as not official (official key ID a97f6f318c47da498d25bc54)');
  prepareAuthority(fs.readFileSync(path.join(store, 'owner-public.json'), 'utf8'));
  keys = control(ownerPayload, ownerHome, 'owner-issue', {passphrase: OWNER_PASSPHRASE, organization: 'Willy Lab Corp', days: 0});
  otherKeys = control(ownerPayload, ownerHome, 'owner-issue', {passphrase: OWNER_PASSPHRASE, organization: 'Second Licence Ltd', days: 0});
  assert.equal(control(ownerPayload, ownerHome, 'owner-status').issued, 2);

  const home = freshHome('mac-source');
  control(serverPayload, home, 'install-new', {licenseKey: keys.license, setupKey: keys.admin, login: 'WROSALES', email: 'willy@example.test', password: ADMIN_PASSWORD});
  server(home, `
    const access=require('./server/access.cjs');
    v.save({identityProvider:{clientSecret:'sso-secret-not-real'},sapConnection:{password:'sap-secret-not-real'}});
    m.write(path.join(m.storeRoot,'schedule.json'),{enabled:true,mode:'legacy',revision:3,minutes:15,times:[],days:[1,2,3,4,5],date:''});
    for(let i=0;i<3;i++)m.write(path.join(m.storeRoot,'requests','0000000'+i+'-1234-4234-8234-123456789abc.json'),{id:'0000000'+i+'-1234-4234-8234-123456789abc',transportId:'DEVK90010'+i,status:'Imported',history:[{at:new Date().toISOString(),action:'Imported',rc:4}]});
  `);
  const sim = await startSimulator(home);
  let archive;
  try {
    assert.equal((await (await sim.call('generate', {count: 12})).json()).generated, 12);
    archive = server(home, `const r=await b.create('complete',process.env.PASS);assert(r.simulator,'running simulator included');return r.archive;`, {PASS: BACKUP_PASSWORD});
    assert.equal(server(home, `return await b.simulatorRunning();`), true);
  } finally { await sim.stop(); }
  assert.equal(server(home, `return await b.simulatorRunning();`), false, 'backup status says when the simulator is not running');
  pass('Source computer: activated TD with administrator, SSO and SAP secrets, schedule, transport requests, and a running simulator; complete backup includes the simulator');
  const file = path.join(tmp, 'source.tdbak'); fs.writeFileSync(file, archive);
  return {home, archive, store, file};
}

function checkRestored(home, label) {
  const r = server(home, `
    const a=JSON.parse(fs.readFileSync(path.join(m.storeRoot,'access.json')));
    return {activated:l.status().activated,licenseId:l.status().license?.licenseId,admin:require('./server/identities.cjs').verify('WROSALES',process.env.PW,'test'),
      users:a.users.map(u=>u.id),sso:v.open().identityProvider?.clientSecret,sap:v.open().sapConnection?.password,schedule:m.read(path.join(m.storeRoot,'schedule.json')).enabled,
      requests:fs.readdirSync(path.join(m.storeRoot,'requests')).length};`, {PW: ADMIN_PASSWORD});
  assert.equal(r.activated, true, label + ': licence active without a new activation');
  assert.equal(r.licenseId, keys.licenseId, label + ': the original licence');
  assert(r.admin, label + ': the original administrator password works');
  assert.deepEqual(r.users, ['WROSALES'], label + ': no administrator was created by the restore');
  assert.equal(r.sso, 'sso-secret-not-real'); assert.equal(r.sap, 'sap-secret-not-real');
  assert.equal(r.schedule, false, label + ': automatic imports suspended after restore');
  assert.equal(r.requests, 3, label + ': transport requests and their histories');
  const labDir = path.join(home, '.td-rfc-lab');
  assert(fs.readFileSync(path.join(labDir, 'trans', '.td-simulator'), 'utf8') === 'TD simulator only\n', label + ': simulator transport directory restored');
  return r;
}

async function restoreTests(source) {
  // TEST B: a never-configured computer (no TD Server settings, no licence, no administrator).
  const fresh = freshHome('linux-fresh');
  assert(!fs.existsSync(serverHome(fresh)));
  assert.throws(() => control(serverPayload, fresh, 'full-restore-validate', {archive: source.archive, password: 'Wrong-password-123'}), /incorrect/);
  const check = control(serverPayload, fresh, 'full-restore-validate', {archive: source.archive, password: BACKUP_PASSWORD});
  assert.equal(check.organization, 'Willy Lab Corp'); assert.equal(check.users, 1); assert.equal(check.administrators, 1); assert.equal(check.requests, 3); assert.equal(check.simulator, true);
  assert.equal(check.current.activated, false); assert.equal(check.licenseChanges, false);
  assert(check.kept.some(k => /vault/.test(k)), 'the summary says what stays from this computer');
  assert.throws(() => control(serverPayload, fresh, 'full-restore-apply', {archive: source.archive, password: BACKUP_PASSWORD}), /Confirm/);
  const applied = control(serverPayload, fresh, 'full-restore-apply', {archive: source.archive, password: BACKUP_PASSWORD, confirm: true});
  assert.equal(applied.restored, true); assert.equal(applied.simulatorCheck.ok, true, JSON.stringify(applied.simulatorCheck));
  assert.deepEqual(applied.simulatorCheck.systems.slice(0, 3), ['DEV', 'QAS', 'PRD']);
  checkRestored(fresh, 'Fresh computer');
  assert.equal(control(serverPayload, fresh, 'service-status').checkpoint !== null, true, 'Undo last restore is offered');
  pass('TEST B: complete backup restored onto a never-configured computer from the TD Server window: no administrator created, no setup key, no new activation; original password, licence, secrets, requests and simulator data (DEV/QAS/PRD check ' + JSON.stringify(applied.simulatorCheck.queues) + ')');

  // A 0.5.7.5 backup (same record format) is accepted by 0.5.7.6.
  const older = server(fresh, `const p=b.decode(fs.readFileSync(process.env.AF,'utf8'),process.env.PASS);p.version='0.5.7.5';return b.encode(p,process.env.PASS);`, {AF: source.file, PASS: BACKUP_PASSWORD});
  assert.equal(control(serverPayload, freshHome('older'), 'full-restore-validate', {archive: older, password: BACKUP_PASSWORD}).version, '0.5.7.5');
  const future = server(fresh, `const p=b.decode(fs.readFileSync(process.env.AF,'utf8'),process.env.PASS);p.version='9.9.9';return b.encode(p,process.env.PASS);`, {AF: source.file, PASS: BACKUP_PASSWORD});
  assert.throws(() => control(serverPayload, freshHome('future'), 'full-restore-validate', {archive: future, password: BACKUP_PASSWORD}), /Unsupported backup version/);
  pass('Backups made by 0.5.7.5 restore in 0.5.7.7; an unknown version is refused');
  // A Windows simulator writes its folder mark with a Windows line ending: such a backup restores everywhere, mark in standard form.
  const windowsMark = server(fresh, `const p=b.decode(fs.readFileSync(process.env.AF,'utf8'),process.env.PASS);p.simulator.files['trans/.td-simulator']=Buffer.from('TD simulator only\\r\\n').toString('base64');return b.encode(p,process.env.PASS);`, {AF: source.file, PASS: BACKUP_PASSWORD});
  const wHome = freshHome('windows-mark');
  assert.equal(control(serverPayload, wHome, 'full-restore-apply', {archive: windowsMark, password: BACKUP_PASSWORD, confirm: true}).simulatorCheck.ok, true);
  assert.equal(fs.readFileSync(path.join(wHome, '.td-rfc-lab', 'trans', '.td-simulator'), 'utf8'), 'TD simulator only\n');
  pass('A backup whose simulator mark has a Windows line ending is accepted and restored with the standard mark (Windows ↔ macOS/Linux)');

  // TEST C: activated with another licence, administrator records missing or damaged, nobody can sign in.
  const partial = freshHome('partial');
  control(serverPayload, partial, 'install-new', {licenseKey: otherKeys.license, setupKey: otherKeys.admin, login: 'OTHER', email: 'other@example.test', password: 'Second-admin-Lynx-77'});
  fs.writeFileSync(path.join(serverHome(partial), 'data', 'access.json'), '{ damaged');
  fs.rmSync(path.join(serverHome(partial), 'data', 'local-identities.json'));
  const p2 = control(serverPayload, partial, 'full-restore-validate', {archive: source.archive, password: BACKUP_PASSWORD});
  assert.equal(p2.licenseChanges, true, 'the different licence is shown before replacing'); assert.equal(p2.current.accessDamaged, true);
  control(serverPayload, partial, 'full-restore-apply', {archive: source.archive, password: BACKUP_PASSWORD, confirm: true});
  checkRestored(partial, 'Partial installation');
  pass('TEST C: activated installation with a different licence and missing/damaged administrator records restored without an administrator password or setup key');

  // TEST F: failures never damage the destination.
  const target = freshHome('existing');
  control(serverPayload, target, 'install-new', {licenseKey: otherKeys.license, setupKey: otherKeys.admin, login: 'OTHER', email: 'other@example.test', password: 'Second-admin-Lynx-77'});
  server(target, `m.write(path.join(m.storeRoot,'requests','11111111-1234-4234-8234-123456789abc.json'),{id:'keep'});`);
  const before = fingerprint(serverHome(target));
  const damaged = JSON.parse(source.archive); damaged.data = (damaged.data[10] === 'A' ? 'B' : 'A') + damaged.data.slice(1);
  for (const [label, input, re] of [['wrong password', {archive: source.archive, password: 'Not-the-password-1'}, /incorrect/],
    ['damaged archive', {archive: JSON.stringify(damaged), password: BACKUP_PASSWORD}, /damaged/],
    ['not a backup', {archive: '{"format":"other"}', password: BACKUP_PASSWORD}, /damaged|unsupported/],
    ['truncated file', {archive: source.archive.slice(0, 5000), password: BACKUP_PASSWORD}, /damaged|unsupported/]]) {
    assert.throws(() => control(serverPayload, target, 'full-restore-apply', {...input, confirm: true}), re, label);
  }
  // A backup whose licence was signed by another authority (for example a newly created one) is refused.
  const rogueOwner = path.join(tmp, 'rogue-owner'); issuer.createAuthority(rogueOwner, null, OWNER_PASSPHRASE);
  const rogueKeys = issuer.issue(rogueOwner, OWNER_PASSPHRASE, 'Rogue', 0);
  const foreign = server(target, `const p=b.decode(fs.readFileSync(process.env.AF,'utf8'),process.env.PASS);const a=JSON.parse(Buffer.from(p.files['activation.json'],'base64'));a.signedKey=process.env.K;a.licenseId=JSON.parse(Buffer.from(process.env.K.split('.')[1],'base64url')).licenseId;p.files['activation.json']=Buffer.from(JSON.stringify(a)).toString('base64');return b.encode(p,process.env.PASS);`, {AF: source.file, PASS: BACKUP_PASSWORD, K: rogueKeys.license});
  assert.throws(() => control(serverPayload, target, 'full-restore-apply', {archive: foreign, password: BACKUP_PASSWORD, confirm: true}), /not signed by the trusted TD Owner/);
  // A running simulator must be stopped first.
  const sim = await startSimulator(freshHome('sim-blocker'));
  try { assert.throws(() => control(serverPayload, target, 'full-restore-apply', {archive: source.archive, password: BACKUP_PASSWORD, confirm: true}), /Stop TD Simulator/); }
  finally { await sim.stop(); }
  assert.equal(fingerprint(serverHome(target)), before, 'nothing changed after any failed restore');
  // Interrupted restore (power cut between the two folder moves): the next start rolls back to the previous data.
  assert.throws(() => control(serverPayload, target, 'full-restore-apply', {archive: source.archive, password: BACKUP_PASSWORD, confirm: true}, {TD_TEST_CRASH_DURING_RESTORE: '1'}), e => e.status === 9);
  assert(fs.existsSync(path.join(serverHome(target), 'td-restore.journal')), 'the interruption left an unfinished restore');
  // The next restore action (or the next TD Server start) first rolls the unfinished restore back.
  assert.equal(control(serverPayload, target, 'full-restore-validate', {archive: source.archive, password: BACKUP_PASSWORD}).current.organization, 'Second Licence Ltd');
  assert(!fs.existsSync(path.join(serverHome(target), 'td-restore.journal')));
  // Only this computer's own vault key may be new (created for sealing when the installation had none yet).
  const afterRollback = JSON.parse(fingerprint(path.join(serverHome(target), 'data'))); delete afterRollback['vault-key'];
  assert.equal(JSON.stringify(afterRollback), JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(before)).filter(([k]) => k.startsWith('data/') && k !== 'data/vault-key').map(([k, v]) => [k.slice(5), v]))), 'rolled back exactly to the data before the interrupted restore');
  pass('TEST F: wrong password, damaged, truncated and foreign files, a foreign signing authority and a running simulator change nothing; an interrupted restore is rolled back to the exact previous data');

  // TEST D: a configured, running installation; the restore stops TD Server, replaces the data, Start works again.
  const ports = [19865, 19866];
  control(serverPayload, target, 'service-configure', {bind: '127.0.0.1', publicOrigin: 'https://127.0.0.1:' + ports[0], serverUrl: 'https://127.0.0.1:' + ports[1]});
  assert(control(serverPayload, target, 'service-start').running, 'TD Server running before the restore');
  const d = control(serverPayload, target, 'full-restore-validate', {archive: source.archive, password: BACKUP_PASSWORD});
  assert.equal(d.running, true); assert(d.kept.some(k => k.includes('https://127.0.0.1:' + ports[0])), 'this computer’s browser address is kept');
  const applied2 = control(serverPayload, target, 'full-restore-apply', {archive: source.archive, password: BACKUP_PASSWORD, confirm: true});
  assert.equal(applied2.status.running, false, 'TD Server stopped for the restore and not started by itself');
  assert(applied2.notes.some(n => n.includes('https://127.0.0.1:' + ports[0] + '/auth/callback')), 'the sign-in return address of this computer is shown');
  checkRestored(target, 'Existing installation');
  const runtime = JSON.parse(fs.readFileSync(path.join(serverHome(target), 'runtime.json'), 'utf8'));
  assert.equal(runtime.publicOrigin, 'https://127.0.0.1:' + ports[0], 'destination network settings are not replaced by the source computer’s');
  const started = control(serverPayload, target, 'service-start');
  assert(started.running, 'TD Server starts with the restored data');
  step('HTTPS health of the restored TD Server');
  const health = await new Promise((resolve, reject) => require('node:https').get({host: '127.0.0.1', port: ports[1], path: '/api/health', timeout: 20000, ca: fs.readFileSync(path.join(serverHome(target), 'tls', 'root.crt')), headers: {Host: '127.0.0.1:' + ports[1]}}, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => resolve(JSON.parse(b))); }).on('timeout', function () { this.destroy(Error('health check timed out')); }).on('error', reject));
  assert.equal(health.version, '0.5.7.7'); assert.equal(health.publicOrigin, 'https://127.0.0.1:' + ports[0]);
  pass('TEST D: configured running installation: restore stops TD Server, keeps this computer’s addresses and certificates, restored data starts and answers over HTTPS');

  // Undo last restore: the data from before the restore comes back, once.
  control(serverPayload, target, 'full-restore-undo', {confirm: true});
  const undone = server(target, `return {org:l.status().license?.issuedTo,keep:fs.existsSync(path.join(m.storeRoot,'requests','11111111-1234-4234-8234-123456789abc.json'))};`);
  assert.deepEqual(undone, {org: 'Second Licence Ltd', keep: true});
  assert.equal(control(serverPayload, target, 'service-status').checkpoint, null);
  assert.throws(() => control(serverPayload, target, 'full-restore-undo', {confirm: true}), /no earlier restore/);
  pass('Undo last restore puts back the previous licence and data; the checkpoint is used once');

  // 0.5.7.7: the lab company sign-in follows TD Server's browser address (Willy's Mac: ticking "Use from other devices"
  // changed the address and the lab sign-in refused TD with invalid_redirect_uri).
  control(serverPayload, target, 'service-stop');
  const ssoFile = path.join(target, '.td-rfc-lab', 'sso', 'config.json'); fs.mkdirSync(path.dirname(ssoFile), {recursive: true});
  const labSso = {organization: 'Lab', issuer: 'https://127.0.0.1:8782', callback: 'https://127.0.0.1:' + ports[0] + '/auth/callback', bind: '127.0.0.1', port: 8782, clientId: 'td-lab', enabled: true, users: {}};
  fs.writeFileSync(ssoFile, JSON.stringify(labSso));
  const moved = 'https://127.0.0.1:' + (ports[0] + 10);
  const configured = control(serverPayload, target, 'service-configure', {bind: '127.0.0.1', publicOrigin: moved, serverUrl: 'https://127.0.0.1:' + ports[1]});
  assert.equal(JSON.parse(fs.readFileSync(ssoFile, 'utf8')).callback, moved + '/auth/callback', 'the lab sign-in accepts the new address');
  assert.match(String(configured.note), /now accepts TD at/);
  assert.deepEqual({...JSON.parse(fs.readFileSync(ssoFile, 'utf8')), callback: labSso.callback}, labSso, 'nothing else in the lab sign-in settings changes');
  // An address that changed another way (automatic network change, edited file): corrected at the next Start.
  fs.writeFileSync(ssoFile, JSON.stringify(labSso));
  assert(control(serverPayload, target, 'service-start').running, 'TD Server starts at the new address');
  assert.equal(JSON.parse(fs.readFileSync(ssoFile, 'utf8')).callback, moved + '/auth/callback', 'corrected at Start');
  control(serverPayload, target, 'service-stop');
  pass('Company sign-in: when TD Server’s browser address changes, the lab sign-in service accepts TD at the new address (on Confirm configuration and at every Start); nothing else in its settings changes');
  return fresh;
}

function ownerTests(source) {
  const backup = control(ownerPayload, ownerHome, 'owner-backup', {password: OWNER_BACKUP_PASSWORD, confirm: OWNER_BACKUP_PASSWORD, reveal: false});
  assert(fs.existsSync(backup.path)); assert.equal(backup.issued, 2);
  const archive = fs.readFileSync(backup.path, 'utf8');
  assert(!archive.includes('PRIVATE KEY') && !archive.includes(keys.license.slice(5, 60)), 'nothing readable without the backup password');
  const inner = issuer.readOwnerBackup(archive, OWNER_BACKUP_PASSWORD);
  assert(inner.files['owner-private.pem'].toString().includes('BEGIN ENCRYPTED PRIVATE KEY'), 'the private key stays encrypted with the owner passphrase inside the backup');
  const linuxOwner = freshHome('owner-linux');
  assert.match(control(ownerPayload, linuxOwner, 'owner-status').initialized ? 'x' : 'No owner authority yet', /No owner/);
  assert.throws(() => control(ownerPayload, linuxOwner, 'owner-restore', {archive, password: 'Wrong-owner-pass-1'}), /incorrect/);
  assert.throws(() => control(ownerPayload, linuxOwner, 'owner-restore', {archive: source.archive, password: BACKUP_PASSWORD}), /TD Server backup/);
  const restored = control(ownerPayload, linuxOwner, 'owner-restore', {archive, password: OWNER_BACKUP_PASSWORD});
  const original = control(ownerPayload, ownerHome, 'owner-status');
  assert.equal(restored.keyId, original.keyId, 'the same signing authority (fingerprint)'); assert.equal(restored.issued, 2, 'issued licences and administrator setup keys kept');
  assert.equal(control(ownerPayload, linuxOwner, 'owner-restore', {archive, password: OWNER_BACKUP_PASSWORD}).added, 0, 'restoring again is harmless');
  // New licences from the restored authority are valid on TD Server; old ones too; tampered or foreign ones are refused.
  const fresh = control(ownerPayload, linuxOwner, 'owner-issue', {passphrase: OWNER_PASSPHRASE, organization: 'Issued after migration', days: 30});
  const verdict = server(freshHome('verify'), `const r={};for(const [k,v] of Object.entries(JSON.parse(process.env.K))){try{r[k]=l.verifyKey(v).issuedTo}catch(e){r[k]='refused: '+e.message}}return r;`,
    {K: JSON.stringify({old: keys.license, second: otherKeys.license, fresh: fresh.license, tampered: fresh.license.slice(0, -3) + (fresh.license.endsWith('A') ? 'BBB' : 'AAA'), adminAsLicence: fresh.admin})});
  assert.equal(verdict.old, 'Willy Lab Corp'); assert.equal(verdict.second, 'Second Licence Ltd'); assert.equal(verdict.fresh, 'Issued after migration');
  assert.match(verdict.tampered, /refused/); assert.match(verdict.adminAsLicence, /refused/);
  // A computer that already has a different authority is never overwritten.
  const otherOwner = freshHome('owner-other');
  control(ownerPayload, otherOwner, 'owner-create', {passphrase: OWNER_PASSPHRASE, confirm: OWNER_PASSPHRASE, understood: 'yes'});
  const otherBefore = fingerprint(path.join(otherOwner, '.transportdesk-owner'));
  assert.throws(() => control(ownerPayload, otherOwner, 'owner-restore', {archive, password: OWNER_BACKUP_PASSWORD}), /different owner authority/);
  assert.equal(fingerprint(path.join(otherOwner, '.transportdesk-owner')), otherBefore);
  pass('TEST E (one computer): Owner backup keeps the key encrypted; restore on an empty Owner gives the same key ID and both issued licences; old and new licences verify, tampered ones are refused; a different authority is never overwritten');
  // The official key ID in TD Owner matches the key built into TD Server (production trust anchor unchanged).
  assert.equal(issuer.OFFICIAL_KEY_ID, JSON.parse(fs.readFileSync('TD-Server/server/license-public.json', 'utf8')).authorities[0].keyId);
  assert.equal(issuer.OFFICIAL_KEY_ID, 'a97f6f318c47da498d25bc54');
  pass('TD Owner knows the official authority a97f6f318c47da498d25bc54, the same key TD Server trusts; the source trust anchor is unchanged');
  return {archive};
}

function simulatorFolderTests() {
  const sim = path.join(tmp, 'payload-simulator');
  fs.mkdirSync(sim); fs.copyFileSync('desktop/simulator.cjs', path.join(sim, 'simulator.cjs'));
  const run = (home, target) => {
    const r = spawnSync(process.execPath, ['-e', 'const s=require(process.argv[1]);console.log(JSON.stringify({dir:s.prepareTransportDirectory(),note:(()=>{try{return JSON.parse(require("fs").readFileSync(require("path").join(require("os").homedir(),".td-rfc-lab","transport-directory.json"))).note}catch{return ""}})()}))', path.join(sim, 'simulator.cjs')],
      {env: {...process.env, HOME: home, USERPROFILE: home, TD_TEST_SAP_TRANS_TARGET: target, TD_LAB_TRANS_DIR: '', PATH: process.env.PATH}, encoding: 'utf8'});
    if (r.status !== 0) throw Error(r.stderr); return JSON.parse(r.stdout);
  };
  const base = path.join(tmp, 'sapfs');
  const own = home => path.join(home, '.td-rfc-lab', 'trans');
  // 0.5.7.7: the simulator always uses its own home folder ~/.td-rfc-lab/trans; TD never needs /usr/sap/trans.
  // 1. Nothing there before: the home folder is used, nothing is created at the SAP path.
  const absent = path.join(base, 'a', 'trans'), homeA = freshHome('simA');
  let r = run(homeA, absent); assert.equal(r.dir, own(homeA)); assert.equal(r.note, ''); assert(!fs.existsSync(absent), 'nothing created at the SAP path');
  // 2. A real SAP folder (no TD mark): never read, used or changed.
  const real = path.join(base, 'b', 'trans'); fs.mkdirSync(path.join(real, 'cofiles'), {recursive: true}); fs.writeFileSync(path.join(real, 'cofiles', 'K900001.PRD'), 'real');
  const realBefore = fingerprint(real), homeB = freshHome('simB');
  r = run(homeB, real); assert.equal(r.dir, own(homeB)); assert.equal(r.note, ''); assert.equal(fingerprint(real), realBefore);
  assert(!fs.existsSync(path.join(own(homeB), 'cofiles', 'K900001.PRD')), 'nothing copied from a real SAP folder');
  // 3. Simulator data from 0.5.7.6 or older in a TD-marked SAP-path folder: copied over once, file for file; the old folder is left as it is.
  const old = path.join(base, 'c', 'trans'); fs.mkdirSync(path.join(old, 'cofiles'), {recursive: true}); fs.mkdirSync(path.join(old, 'domain-BW', 'data'), {recursive: true});
  fs.writeFileSync(path.join(old, '.td-simulator'), 'TD simulator only\n'); fs.writeFileSync(path.join(old, 'cofiles', 'K900010.DEV'), 'cofile');
  fs.writeFileSync(path.join(old, 'domain-BW', '.td-simulator'), 'TD simulator only\n'); fs.writeFileSync(path.join(old, 'domain-BW', 'data', 'R900011.BWD'), 'data');
  const oldBefore = fingerprint(old), homeC = freshHome('simC');
  r = run(homeC, old); assert.equal(r.dir, own(homeC)); assert.equal(r.note, '');
  assert.deepEqual(fingerprint(own(homeC)), oldBefore, 'every simulator file copied unchanged'); assert.equal(fingerprint(old), oldBefore, 'the old folder is left as it was');
  const note = JSON.parse(fs.readFileSync(path.join(homeC, '.td-rfc-lab', 'transport-directory.json'), 'utf8'));
  assert.equal(note.copiedFrom, old);
  // 4. The next start keeps using the home folder (no second copy).
  fs.writeFileSync(path.join(old, 'cofiles', 'K900099.DEV'), 'later');
  r = run(homeC, old); assert.equal(r.dir, own(homeC)); assert(!fs.existsSync(path.join(own(homeC), 'cofiles', 'K900099.DEV')), 'copied only once');
  pass('Simulator folder (0.5.7.7): always ~/.td-rfc-lab/trans; nothing is created at /usr/sap/trans; a real SAP folder is never touched; simulator data from an older TD-marked folder is copied over once, file for file, and the old folder is left as it was');
}

// 0.5.7.7: backups are kept in TD's own folders (TD Server: <TD Server folder>/backups, TD Owner: ~/.transportdesk-owner/backups),
// never inside a backup, and Full Restore / Restore Owner authority list them.
function savedBackupTests(source) {
  const home = freshHome('saved-backups');
  const archiveFile = path.join(tmp, 'saved-source.tdbak'); fs.writeFileSync(archiveFile, source.archive);
  const r = server(home, `const p=b.save(fs.readFileSync(process.env.A,'utf8'),'complete');return {p,list:b.listBackups(),dir:b.backupsDir(),mode:fs.statSync(p).mode&0o777,dirMode:fs.statSync(b.backupsDir()).mode&0o777};`, {A: archiveFile});
  assert.equal(r.dir, path.join(serverHome(home), 'backups'), 'next to TD Server’s data');
  assert.equal(path.dirname(r.p), r.dir); assert.match(path.basename(r.p), /^TD-complete-\d{4}-\d{2}-\d{2}-\d{4}\.tdbak$/);
  if (process.platform !== 'win32') { assert.equal(r.mode, 0o600); assert.equal(r.dirMode, 0o700); }
  assert.deepEqual(r.list.map(x => x.path), [r.p]);
  const listed = control(serverPayload, home, 'full-restore-list');
  assert.equal(listed.folder, r.dir); assert.equal(listed.backups[0].path, r.p);
  const check = control(serverPayload, home, 'full-restore-validate', {file: r.p, password: BACKUP_PASSWORD});
  assert.equal(check.organization, 'Willy Lab Corp');
  const applied = control(serverPayload, home, 'full-restore-apply', {file: r.p, password: BACKUP_PASSWORD, confirm: true});
  assert.equal(applied.restored, true);
  assert(fs.existsSync(r.p), 'the backup stays in the backups folder after the restore');
  assert.throws(() => control(serverPayload, home, 'full-restore-validate', {file: path.join(r.dir, 'missing.tdbak'), password: BACKUP_PASSWORD}), /was not found/);
  // A new backup made afterwards does not contain the backups folder.
  const inside = server(home, `const x=await b.create('configuration',process.env.P);const p=b.decode(x.archive,process.env.P);return Object.keys(p.files).filter(n=>/backups|tdbak/.test(n));`, {P: BACKUP_PASSWORD});
  assert.deepEqual(inside, []);
  pass('Backups (0.5.7.7): TD Server keeps them in ' + path.join('<TD Server folder>', 'backups') + ' (private), Full Restore lists them and restores from the list; the backups folder is never inside a backup');
  const backup = control(ownerPayload, ownerHome, 'owner-backup', {password: OWNER_BACKUP_PASSWORD, confirm: OWNER_BACKUP_PASSWORD, reveal: false});
  assert.equal(path.dirname(backup.path), path.join(ownerHome, '.transportdesk-owner', 'backups'));
  const ownerList = control(ownerPayload, ownerHome, 'owner-backups');
  assert(ownerList.backups.some(b => b.path === backup.path));
  const again = control(ownerPayload, ownerHome, 'owner-backup', {password: OWNER_BACKUP_PASSWORD, confirm: OWNER_BACKUP_PASSWORD, reveal: false});
  assert(!fs.readFileSync(again.path, 'utf8').includes('.tdowner'), 'the Owner backups folder is never inside an Owner backup');
  // A new computer: the Owner backup copied into TD Owner's backups folder (as the copy script does), then restored from the list.
  const newOwner = freshHome('owner-from-list'), folder = path.join(newOwner, '.transportdesk-owner', 'backups');
  fs.mkdirSync(folder, {recursive: true, mode: 0o700}); fs.copyFileSync(backup.path, path.join(folder, path.basename(backup.path)));
  assert.equal(control(ownerPayload, newOwner, 'owner-status').initialized, false, 'a backups folder alone is not an authority');
  const fromList = control(ownerPayload, newOwner, 'owner-backups').backups[0];
  const restored = control(ownerPayload, newOwner, 'owner-restore', {file: fromList.path, password: OWNER_BACKUP_PASSWORD});
  assert.equal(restored.keyId, backup.keyId);
  assert(fs.existsSync(path.join(folder, path.basename(backup.path))), 'the copied Owner backup is kept after the restore');
  pass('Owner backups (0.5.7.7): kept in ~/.transportdesk-owner/backups, listed by Restore Owner authority and restored from the list on a new computer; never inside an Owner backup');
}

async function crossComputer() {
  if (exportDir) {
    const source = await makeSource();
    const ownerBackup = control(ownerPayload, ownerHome, 'owner-backup', {password: OWNER_BACKUP_PASSWORD, confirm: OWNER_BACKUP_PASSWORD, reveal: false});
    fs.mkdirSync(exportDir, {recursive: true});
    fs.writeFileSync(path.join(exportDir, 'TD-complete.tdbak'), source.archive);
    fs.copyFileSync(ownerBackup.path, path.join(exportDir, 'TD-Owner-authority.tdowner'));
    fs.writeFileSync(path.join(exportDir, 'expected.json'), JSON.stringify({platform: process.platform, keyId: ownerBackup.keyId, licenseId: keys.licenseId, license: keys.license, second: otherKeys.license,
      publicAuthority: fs.readFileSync(path.join(source.store, 'owner-public.json'), 'utf8')}, null, 2));
    pass('Exported a complete TD backup and an Owner backup made on ' + process.platform + ' for restore on another operating system');
    return true;
  }
  if (importDir) {
    const expected = JSON.parse(fs.readFileSync(path.join(importDir, 'expected.json'), 'utf8'));
    prepareAuthority(expected.publicAuthority);
    keys = {licenseId: expected.licenseId, license: expected.license};
    const archive = fs.readFileSync(path.join(importDir, 'TD-complete.tdbak'), 'utf8');
    const home = freshHome('restored-from-' + expected.platform);
    const applied = control(serverPayload, home, 'full-restore-apply', {archive, password: BACKUP_PASSWORD, confirm: true});
    assert.equal(applied.simulatorCheck.ok, true, JSON.stringify(applied.simulatorCheck));
    checkRestored(home, 'Restored from ' + expected.platform);
    pass('TEST B (' + expected.platform + ' → ' + process.platform + '): complete backup restored on a never-configured ' + process.platform + ' computer with the original administrator password, licence, secrets, requests and simulator data');
    const owner = freshHome('owner-from-' + expected.platform);
    const restored = control(ownerPayload, owner, 'owner-restore', {archive: fs.readFileSync(path.join(importDir, 'TD-Owner-authority.tdowner'), 'utf8'), password: OWNER_BACKUP_PASSWORD});
    assert.equal(restored.keyId, expected.keyId); assert.equal(restored.issued, 2);
    const fresh = control(ownerPayload, owner, 'owner-issue', {passphrase: OWNER_PASSPHRASE, organization: 'Issued on ' + process.platform, days: 0});
    const verdict = server(freshHome('verify-x'), `return [l.verifyKey(process.env.A).issuedTo,l.verifyKey(process.env.B).issuedTo,l.verifyKey(process.env.C).issuedTo];`, {A: expected.license, B: expected.second, C: fresh.license});
    assert.deepEqual(verdict, ['Willy Lab Corp', 'Second Licence Ltd', 'Issued on ' + process.platform]);
    fs.writeFileSync(path.join(results, 'licence-issued-on-' + process.platform + '.json'), JSON.stringify({license: fresh.license, keyId: restored.keyId}));
    pass('TEST E (' + expected.platform + ' → ' + process.platform + '): Owner authority restored with the same key ID ' + restored.keyId + ' and both issued licences; old licences and a new licence issued on ' + process.platform + ' are valid');
    return true;
  }
  return false;
}

(async () => {
  try {
    if (await crossComputer()) return;
    const source = await makeSource();
    await restoreTests(source);
    ownerTests(source);
    savedBackupTests(source);
    simulatorFolderTests();
  } finally {
    fs.writeFileSync(path.join(results, 'summary-' + process.platform + '.txt'), log.join('\n') + '\n');
    fs.rmSync(tmp, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  // Never leave a simulator running, and never keep the test waiting on one after a failure.
  for (const sim of simulators) if (sim.exitCode === null && sim.signalCode === null) try { sim.kill('SIGKILL'); } catch {}
  setTimeout(() => process.exit(), 2000).unref();
});
