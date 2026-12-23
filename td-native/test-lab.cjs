// Shared lab for the browser tests (test-wizard-ipad.cjs, test-everyday-ipad.cjs): owner keys, TD Simulator,
// a small mail server that hands TD's setup test email back through the mail gateway, TD Server and TD Client,
// the browser (WebKit with touch; Chromium touch emulation only where WebKit cannot be installed, never in CI),
// and checks every screen must pass (fits one iPad portrait screen, no sideways scrolling, no lab values).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const https = require('node:https'), tls = require('node:tls');
const playwright = require('playwright');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const passphrase = 'test-owner-passphrase-123', labPassword = 'test-only-pass', controlToken = 'test-only-control-token';
const gatewayToken = 'test-only-gateway-token-'.padEnd(48, 'Y');

async function startLab({name, origin, serverUrl, smtpPort, mailAddress, smtpSecret = null, generate = 0, fixtureSeed = null, env: extraEnv = {}, serverSource = 'TD-Server', serverServiceSource = 'desktop/service.cjs'}) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(process.env.RUNNER_TEMP || os.tmpdir()), 'td-' + name + '-'));
  const home = path.join(tmp, 'home'); fs.mkdirSync(home);
  const python = path.resolve('TD-Simulator/.venv/bin/python');
  const env = {...process.env, HOME: home, USERPROFILE: home, TD_PYTHON: python, ...extraEnv};
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(tmp, 'smtp-key.pem'), '-out', path.join(tmp, 'smtp-cert.pem')], {stdio: 'ignore'});
  env.NODE_EXTRA_CA_CERTS = path.join(tmp, 'smtp-cert.pem');
  const stage = (component, src) => { const p = path.join(tmp, component); fs.mkdirSync(p); fs.cpSync(src, path.join(p, 'application'), {recursive: true}); for (const f of ['control.cjs', 'service.cjs']) fs.copyFileSync('desktop/' + f, path.join(p, f)); fs.writeFileSync(path.join(p, 'COMPONENT'), component); return p; };
  const owner = stage('owner', 'TD-Owner'), worker = stage('server', serverSource), client = stage('client', 'TD-Client');
  // An upgrade starts the historic server with its matching desktop controller.
  fs.copyFileSync(serverServiceSource, path.join(worker, 'service.cjs'));
  const control = (action, input = {}) => JSON.parse(execFileSync(process.execPath, [path.join(owner, 'control.cjs'), action], {input: JSON.stringify(input), env, encoding: 'utf8', timeout: 60000}));
  const service = (p, fn, arg) => JSON.parse(execFileSync(process.execPath, ['-e', 'Promise.resolve(require("./service.cjs").' + fn + '(' + JSON.stringify(arg) + ')).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e);process.exit(1)})'], {cwd: p, env, encoding: 'utf8', timeout: 90000}));
  const lab = {tmp, home, env, owner, worker, client, service, origin, serverUrl, mailAddress, gatewayToken, labPassword, messages: [], pending: new Set(), sim: null, smtp: null, simOut: ''};

  control('owner-create', {passphrase, confirm: passphrase, understood: 'yes'});
  require(path.join(owner, 'application', 'issuer.cjs')).prepareProduct(path.join(home, '.transportdesk-owner'), path.join(worker, 'application'));
  lab.keys = control('owner-issue', {passphrase, organization: name + ' lab', days: 0});

  lab.call = (route, body) => fetch('http://127.0.0.1:8781/' + route, {method: body ? 'POST' : 'GET', headers: {Authorization: 'Bearer ' + controlToken, 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  lab.startSimulator = async () => {
    const args = ['TD-Simulator/start_lab.py', '--state-file', lab.stateFile];
    // Use a reproducible catalog only for tests that opt in; restarting never creates more records.
    if (fixtureSeed !== null && !fs.existsSync(lab.stateFile)) {
      args.push('--generate', String(50 + generate), '--seed', String(fixtureSeed));
    }
    lab.sim = spawn(python, args, {env: {...env, TD_LAB_TRANS_DIR: path.join(tmp, 'trans'), TD_LAB_RFC_PASSWORD: labPassword, TD_LAB_CONTROL_TOKEN: controlToken}, stdio: ['ignore', 'pipe', 'ignore']});
    lab.sim.stdout.on('data', chunk => { lab.simOut += chunk; });
    let ready = false;
    for (let i = 0; i < 80 && !ready; i++) { try { ready = (await lab.call('status')).ok; } catch {} if (!ready) await sleep(250); }
    assert(ready, 'TD Simulator started');
  };
  lab.stopSimulator = async () => { if (lab.sim && lab.sim.exitCode === null) { const exit = new Promise(resolve => lab.sim.once('exit', resolve)); lab.sim.kill('SIGTERM'); await exit; } };
  lab.stateFile = path.join(tmp, 'state.json');
  lab.stop = async browser => {
    if (browser) await browser.close().catch(() => {});
    for (const p of [client, worker]) try { service(p, 'stop'); } catch {}
    lab.smtp?.close();
    await Promise.allSettled([...lab.pending]);
    await lab.stopSimulator();
    fs.rmSync(tmp, {recursive: true, force: true});
  };
  try {
  await lab.startSimulator();
  if (generate && fixtureSeed === null) assert.equal((await (await lab.call('generate', {count: generate})).json()).generated, generate);

  // Mail: what TD sends lands in lab.messages; replies go to TD through its mail gateway.
  const {simpleParser} = require(path.join(worker, 'application/server/node_modules/mailparser'));
  lab.incoming = (subject, from = mailAddress, body = 'ok') => new Promise((resolve, reject) => {
    const request = https.request(serverUrl + '/api/mail/incoming', {method: 'POST', ca: fs.readFileSync(lab.caFile), headers: {Authorization: 'Bearer ' + gatewayToken, 'Content-Type': 'message/rfc822'}}, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    request.on('error', reject);
    request.end('From: ' + from + '\r\nTo: ' + mailAddress + '\r\nSubject: ' + subject + '\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n' + body + '\r\n');
  });
  lab.mailTo = (address, test = () => true) => lab.messages.filter(message => message.to?.value?.some(item => item.address === address) && test(message));
  lab.waitForMail = async (address, test = () => true, timeout = 90000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(500)) { const found = lab.mailTo(address, test); if (found.length) return found.at(-1); }
    throw Error('No email to ' + address + ' arrived in time.');
  };
  lab.smtp = tls.createServer({key: fs.readFileSync(path.join(tmp, 'smtp-key.pem')), cert: fs.readFileSync(path.join(tmp, 'smtp-cert.pem'))}, socket => {
    socket.setEncoding('utf8'); socket.write('220 test SMTP\r\n');
    let buffer = '', data = false, lines = [], authStep = null;
    const passOk = pass => smtpSecret === null || pass === smtpSecret;
    socket.on('data', chunk => {
      buffer += chunk; let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        if (data) {
          if (line === '.') {
            data = false; socket.write('250 accepted\r\n');
            const raw = lines.join('\r\n'); lines = [];
            const task = simpleParser(raw).then(async parsed => { lab.messages.push(parsed); if (parsed.subject?.startsWith('TD-REPLY VERIFY')) { await sleep(300); await lab.incoming(parsed.subject); } });
            lab.pending.add(task); task.catch(console.error).finally(() => lab.pending.delete(task));
          } else lines.push(line);
          continue;
        }
        if (authStep === 'user') { authStep = 'pass'; socket.write('334 UGFzc3dvcmQ6\r\n'); continue; }
        if (authStep === 'pass') { authStep = null; socket.write(passOk(Buffer.from(line, 'base64').toString()) ? '235 ok\r\n' : '535 5.7.8 authentication failed\r\n'); continue; }
        if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^AUTH PLAIN/i.test(line)) socket.write(passOk(Buffer.from(line.split(' ')[2] || '', 'base64').toString().split('\0')[2]) ? '235 ok\r\n' : '535 5.7.8 authentication failed\r\n');
        else if (/^AUTH LOGIN/i.test(line)) { authStep = 'user'; socket.write('334 VXNlcm5hbWU6\r\n'); }
        else if (/^DATA/i.test(line)) { data = true; socket.write('354 send content\r\n'); }
        else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
    socket.on('error', () => {});
  });
  await new Promise(resolve => lab.smtp.listen(smtpPort, '127.0.0.1', resolve)); lab.smtp.unref();

  service(worker, 'configure', {bind: '127.0.0.1', publicOrigin: origin, serverUrl}); assert(service(worker, 'start').running, 'TD Server runs');
  lab.caFile = service(client, 'defaults').serverCaCert;
  service(client, 'configure', {bind: '127.0.0.1', publicOrigin: origin, serverUrl, serverCaCert: lab.caFile}); assert(service(client, 'start').running, 'TD Client runs');

  return lab;
  } catch (error) { await lab.stop().catch(cleanupError => console.error('Lab cleanup:', cleanupError.message)); throw error; }
}

// WebKit with touch; Chromium touch emulation only where WebKit cannot be installed (never in CI).
async function browserEngine() {
  let engine = playwright.webkit, engineName = 'WebKit';
  try { fs.accessSync(playwright.webkit.executablePath()); }
  catch {
    if (process.env.GITHUB_ACTIONS === 'true' || process.env.TD_REQUIRE_WEBKIT === '1') throw Error('WebKit is not installed. Run: npx playwright install --with-deps webkit');
    engine = playwright.chromium; engineName = 'Chromium touch emulation (WebKit is not installed on this computer)';
  }
  const browser = await engine.launch(engine === playwright.chromium ? {args: ['--no-sandbox']} : {});
  const device = name => { const d = {...playwright.devices[name], ignoreHTTPSErrors: true, acceptDownloads: true}; if (engine === playwright.chromium) delete d.defaultBrowserType; return d; };
  return {browser, engineName, ipad: {...device('iPad (gen 7)'), deviceScaleFactor: 2}, phone: device('iPhone 13')};
}

// Every screen in its normal state fits one iPad portrait screen (820 x 1180 and 768 x 1024) without page
// scrolling, and a phone (390 x 844) without sideways scrolling; no inner scroll boxes; nothing cut off.
const SIZES = [['iPad 820 x 1180', 820, 1180, true], ['iPad 768 x 1024', 768, 1024, true], ['phone 390 x 844', 390, 844, false]];
async function layoutProblems(page, fit) {
  return page.evaluate(fit => {
    const out = [], root = document.documentElement;
    if (root.scrollWidth > innerWidth + 1) out.push('the page is ' + root.scrollWidth + ' px wide in a ' + innerWidth + ' px window');
    if (fit && root.scrollHeight > innerHeight + 1) out.push('the page scrolls: ' + root.scrollHeight + ' px tall in a ' + innerHeight + ' px window');
    for (const element of document.querySelectorAll('main *')) {
      if (!element.getClientRects().length) continue;
      const style = getComputedStyle(element);
      if (/(auto|scroll)/.test(style.overflowY + style.overflowX) && (element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1)) out.push('inner scroll box: ' + element.tagName + '#' + element.id);
      if (element.getBoundingClientRect().right > innerWidth + 1) out.push('cut off on the right: ' + element.tagName + (element.id ? '#' + element.id : '') + ' ' + (element.textContent || '').trim().slice(0, 30));
    }
    // 0.5.7.3: a text column squeezed so narrow that its words break one per line (a list row laid out for a tick box
    // it does not have) fits the window and scrolls nothing, so the checks above never saw it.
    for (const cell of document.querySelectorAll('main .rows > .row > div')) {
      if (!cell.getClientRects().length) continue;
      const text = (cell.innerText || '').trim(), width = cell.getBoundingClientRect().width;
      if (text.length > 10 && width < 70) out.push('squeezed text column (' + Math.round(width) + ' px wide): ' + text.replace(/\s+/g, ' ').slice(0, 30));
    }
    return out;
  }, fit);
}
async function fitsEverySize(page, label, restore) {
  for (const [name, width, height, fit] of SIZES) {
    await page.setViewportSize({width, height});
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.deepEqual(await layoutProblems(page, fit), [], label + ' on ' + name);
  }
  if (restore) await page.setViewportSize(restore);
}
// Company screens never show lab values (the lab is set up with the same screens as a company).
const LAB_VALUES = /\b(alice|DEVK9\d+|127\.0\.0\.1|TDLAB|330[0-2]|TD Simulator)\b/i;
async function noLabValues(page, label) {
  const text = await page.evaluate(() => [document.querySelector('main').innerText, ...[...document.querySelectorAll('input')].filter(input => input.getClientRects().length).map(input => input.placeholder)].join('\n'));
  const found = text.match(LAB_VALUES);
  assert(!found, label + ' shows the lab value "' + found?.[0] + '"');
}

module.exports = {startLab, browserEngine, fitsEverySize, layoutProblems, noLabValues, LAB_VALUES, sleep, labPassword, gatewayToken};

