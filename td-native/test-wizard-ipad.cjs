// Setup wizard on an iPad (W7, W8, L3-L5): the full TD Simulator lab setup with touch, from the first sign-in to
// "Operations enabled", counted (screens, fields typed, taps, time) against the 0.5.5 wizard; then a wrong value
// on every screen, taps right after typing and during a refresh, layouts on iPad and phone sizes, and iPad
// screenshots of every screen for the early look (test-results/early-look, not committed).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const playwright = require('playwright');
const https = require('node:https'), tls = require('node:tls');

const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(process.env.RUNNER_TEMP || os.tmpdir()), 'td-wizard-'));
const home = path.join(tmp, 'home'); fs.mkdirSync(home);
const python = path.resolve('TD-Simulator/.venv/bin/python');
const env = {...process.env, HOME: home, USERPROFILE: home, TD_PYTHON: python};
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(tmp, 'smtp-key.pem'), '-out', path.join(tmp, 'smtp-cert.pem')], {stdio: 'ignore'});
env.NODE_EXTRA_CA_CERTS = path.join(tmp, 'smtp-cert.pem');
const origin = 'https://127.0.0.1:19765', serverUrl = 'https://127.0.0.1:19766', smtpPort = 19465;
const passphrase = 'test-owner-passphrase-123', adminPassword = 'Zebra!River-83-Lab', labPassword = 'test-only-pass', controlToken = 'test-only-control-token';
const mailAddress = 'td-lab@example.test', gatewayToken = 'test-only-gateway-token-'.padEnd(48, 'Y'), approverEmail = 'willy.approver@example.test';
const smtpUser = 'td-lab', smtpSecret = 'Right-Mailbox-Password-1';
const early = path.resolve('test-results', 'early-look');
const stage = (component, src) => { const p = path.join(tmp, component); fs.mkdirSync(p); fs.cpSync(src, path.join(p, 'application'), {recursive: true}); for (const f of ['control.cjs', 'service.cjs']) fs.copyFileSync('desktop/' + f, path.join(p, f)); fs.writeFileSync(path.join(p, 'COMPONENT'), component); return p; };
const owner = stage('owner', 'TD-Owner'), worker = stage('server', 'TD-Server'), client = stage('client', 'TD-Client');
const control = (action, input = {}) => JSON.parse(execFileSync(process.execPath, [path.join(owner, 'control.cjs'), action], {input: JSON.stringify(input), env, encoding: 'utf8', timeout: 60000}));
const service = (p, fn, arg) => JSON.parse(execFileSync(process.execPath, ['-e', 'Promise.resolve(require("./service.cjs").' + fn + '(' + JSON.stringify(arg) + ')).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e);process.exit(1)})'], {cwd: p, env, encoding: 'utf8', timeout: 90000}));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The 0.5.5 wizard (b7c93280 / td-e2e-validation-056 before this change), counted from its screens and from the
// steps test-e2e-live.cjs took through it for the same lab setup (DEV/100 -> QAS/200 -> PRD/300, one requester,
// one email approver, a mail gateway mailbox). Method: one entry per screen the administrator had to see; fields are
// text fields typed; taps are buttons, checkboxes, links and list choices (a list choice is two taps on an iPad).
const OLD = [
  ['Sign in', 2, 1],
  ['1 Connect to SAP: SID, host, port, system number, client, user, password; Save, Test, Next', 7, 3],
  ['2 Discover: Discover; pick the second route (2 taps); per route type source and target host, system number, port (2 x 6) and the 3 unknown clients; production box off for DEV->QAS; Confirm; Next', 15, 6],
  ['3 Routes and approval rules: tick 2 routes, Save setup choices, Next', 0, 4],
  ['4 Company sign-in: Verify and save, Next', 0, 2],
  ['5 Users and approvers: Create users and approvers', 0, 1],
  ['5a Configure access (requester): user ID, SAP user ID, name, email, password, confirm; Can request x2; Save', 6, 3],
  ['5b Configure access (approver): account list Add account (2 taps), user ID, name, email; login method Email-only (2 taps); Can approve x2; Save; Return to wizard; Next', 3, 9],
  ['6 Email: Configure service mailbox', 0, 1],
  ['6a Email setup: Email option list (2 taps), sending server, port, implicit TLS box, sender email, gateway token; Save and connect; Return to wizard', 4, 5],
  ['6b Email (wizard): Send setup test email, Check for test email (at least once), Next', 0, 3],
  ['7 Final validation: Run setup checks; first route: type transport ID, tick authorization, Run; second route: pick it (2 taps), type transport ID, tick, Run; Complete setup', 2, 8]];
const oldTotals = {screens: 9, fields: OLD.reduce((n, row) => n + row[1], 0), taps: OLD.reduce((n, row) => n + row[2], 0)};

(async () => {
  let browser, sim, smtp; const pending = new Set(); const errors = []; const captions = [];
  try {
    console.log('Setup wizard on an iPad: lab setup from the first sign-in to Operations enabled');
    fs.rmSync(early, {recursive: true, force: true});
    // ---- Lab: owner keys, TD Simulator (with the local hand-off token), mail server, TD Server and TD Client ----
    control('owner-create', {passphrase, confirm: passphrase});
    require(path.join(owner, 'application', 'issuer.cjs')).prepareProduct(path.join(home, '.transportdesk-owner'), path.join(worker, 'application'));
    const keys = control('owner-issue', {passphrase, organization: 'Wizard lab', days: 0});
    fs.mkdirSync(path.join(home, '.td-rfc-lab'), {mode: 0o700});
    fs.writeFileSync(path.join(home, '.td-rfc-lab', 'desktop-control-token'), controlToken, {mode: 0o600});
    sim = spawn(python, ['TD-Simulator/start_lab.py', '--state-file', path.join(tmp, 'state.json')], {env: {...env, TD_LAB_TRANS_DIR: path.join(tmp, 'trans'), TD_LAB_RFC_PASSWORD: labPassword, TD_LAB_CONTROL_TOKEN: controlToken}, stdio: 'ignore'});
    let ready = false;
    for (let i = 0; i < 80 && !ready; i++) { try { ready = (await fetch('http://127.0.0.1:8781/status', {headers: {Authorization: 'Bearer ' + controlToken}})).ok; } catch {} if (!ready) await sleep(250); }
    assert(ready, 'TD Simulator started');
    const messages = [];
    const {simpleParser} = require(path.join(worker, 'application/server/node_modules/mailparser'));
    const incoming = subject => new Promise((resolve, reject) => {
      const request = https.request(serverUrl + '/api/mail/incoming', {method: 'POST', ca: fs.readFileSync(caFile), headers: {Authorization: 'Bearer ' + gatewayToken, 'Content-Type': 'message/rfc822'}}, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
      request.on('error', reject); request.end('From: ' + mailAddress + '\r\nTo: ' + mailAddress + '\r\nSubject: ' + subject + '\r\n\r\nok\r\n');
    });
    // A small mail server: accepts mail without a login, refuses a login with the wrong password, and hands the
    // setup test message back to TD through the mail gateway (as a company mail gateway would).
    smtp = tls.createServer({key: fs.readFileSync(path.join(tmp, 'smtp-key.pem')), cert: fs.readFileSync(path.join(tmp, 'smtp-cert.pem'))}, socket => {
      socket.setEncoding('utf8'); socket.write('220 test SMTP\r\n');
      let buffer = '', data = false, lines = [], authStep = null;
      socket.on('data', chunk => {
        buffer += chunk; let index;
        while ((index = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
          if (data) {
            if (line === '.') {
              data = false; socket.write('250 accepted\r\n');
              const raw = lines.join('\r\n'); lines = [];
              const task = simpleParser(raw).then(async parsed => {
                messages.push(parsed);
                if (parsed.subject?.startsWith('TD-REPLY VERIFY')) { await sleep(300); await incoming(parsed.subject); }
              });
              pending.add(task); task.catch(console.error).finally(() => pending.delete(task));
            } else lines.push(line);
            continue;
          }
          if (authStep === 'user') { authStep = 'pass'; socket.write('334 UGFzc3dvcmQ6\r\n'); continue; }
          if (authStep === 'pass') { authStep = null; socket.write(Buffer.from(line, 'base64').toString() === smtpSecret ? '235 ok\r\n' : '535 5.7.8 authentication failed\r\n'); continue; }
          if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
          else if (/^AUTH PLAIN/i.test(line)) { const pass = Buffer.from(line.split(' ')[2] || '', 'base64').toString().split('\0')[2]; socket.write(pass === smtpSecret ? '235 ok\r\n' : '535 5.7.8 authentication failed\r\n'); }
          else if (/^AUTH LOGIN/i.test(line)) { authStep = 'user'; socket.write('334 VXNlcm5hbWU6\r\n'); }
          else if (/^DATA/i.test(line)) { data = true; socket.write('354 send content\r\n'); }
          else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
          else socket.write('250 OK\r\n');
        }
      });
      socket.on('error', () => {});
    });
    await new Promise(resolve => smtp.listen(smtpPort, '127.0.0.1', resolve)); smtp.unref();
    service(worker, 'configure', {bind: '127.0.0.1', publicOrigin: origin, serverUrl}); assert(service(worker, 'start').running, 'TD Server runs');
    const caFile = service(client, 'defaults').serverCaCert;
    service(client, 'configure', {bind: '127.0.0.1', publicOrigin: origin, serverUrl, serverCaCert: caFile}); assert(service(client, 'start').running, 'TD Client runs');

    // ---- Browser: WebKit iPad with touch (Chromium touch emulation only where WebKit cannot be installed) ----
    let engine = playwright.webkit, engineName = 'WebKit';
    try { fs.accessSync(playwright.webkit.executablePath()); }
    catch {
      if (process.env.GITHUB_ACTIONS === 'true' || process.env.TD_REQUIRE_WEBKIT === '1') throw Error('WebKit is not installed. Run: npx playwright install --with-deps webkit');
      engine = playwright.chromium; engineName = 'Chromium touch emulation (WebKit is not installed on this computer)';
    }
    console.log('Browser: ' + engineName);
    browser = await engine.launch(engine === playwright.chromium ? {args: ['--no-sandbox']} : {});
    const ipad = {...playwright.devices['iPad (gen 7)'], deviceScaleFactor: 2, ignoreHTTPSErrors: true};
    if (engine === playwright.chromium) delete ipad.defaultBrowserType;
    const context = await browser.newContext(ipad);
    const page = await context.newPage();
    page.on('pageerror', failure => errors.push(failure.message));
    const api = (route, data) => page.evaluate(async ({route, data}) => { const r = await fetch(route, {method: data === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}); return {status: r.status, body: await r.json()}; }, {route, data});

    // Activation and the first administrator come before the wizard (unchanged, not counted).
    await page.goto(origin);
    await page.locator('#activation-form textarea').fill(keys.license); await page.locator('#activation-form button').tap();
    await page.locator('#bootstrap').waitFor({state: 'visible'});
    for (const [name, value] of Object.entries({setupKey: keys.admin, id: 'admin', name: 'Lab Admin', email: 'admin@example.test', password: adminPassword, confirmPassword: adminPassword})) await page.locator('#bootstrap-form [name=' + name + ']').fill(value);
    await page.locator('#bootstrap-form button:not(.reveal-toggle)').tap();
    await page.locator('#setup-view').waitFor({state: 'visible'});
    await page.locator('#session').getByRole('button', {name: 'Sign out'}).tap(); await page.locator('#sign-in').waitFor({state: 'visible'});

    // ---- Counting helpers: every tap and every typed field goes through these; a tap must work the first time ----
    const count = {taps: 0, fields: 0, screens: new Set()};
    const tap = async (locator, what) => { await locator.waitFor({state: 'visible', timeout: 15000}); await locator.tap({timeout: 5000}); count.taps++; if (what) console.log('  tap: ' + what); };
    const type = async (locator, text) => { await locator.waitFor({state: 'visible'}); await locator.tap(); await locator.press('ControlOrMeta+a'); await page.keyboard.type(text); count.fields++; };
    const choose = async (locator, value) => { await locator.selectOption(value); count.taps += 2; };
    const screen = async title => { await page.locator('#wizard-title').getByText(title, {exact: true}).waitFor({timeout: 30000}); count.screens.add(title); };
    const status = (selector, text, timeout = 60000) => page.locator(selector).getByText(text, {exact: false}).waitFor({timeout, state: 'attached'});
    const shot = async (name, caption) => {
      fs.mkdirSync(early, {recursive: true});
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.screenshot({path: path.join(early, name + '.png'), fullPage: true, animations: 'disabled'});
      captions.push(name + '.png: ' + caption);
    };
    // Layout: no sideways scrolling, no inner scroll boxes, and the screen's main button is on the page.
    const layoutOk = async label => {
      const problems = await page.evaluate(() => {
        const out = [];
        if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push('page is ' + document.documentElement.scrollWidth + ' px wide in a ' + window.innerWidth + ' px window');
        for (const element of document.querySelectorAll('#setup-view *, #wizard-header *')) {
          if (!element.getClientRects().length) continue;
          const style = getComputedStyle(element);
          if (/(auto|scroll)/.test(style.overflowY + style.overflowX) && (element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1)) out.push('inner scroll box: ' + element.tagName + '#' + element.id);
          const box = element.getBoundingClientRect();
          if (box.right > window.innerWidth + 1 && element.closest('#setup-view, #wizard-header')) out.push('cut off on the right: ' + element.tagName + (element.id ? '#' + element.id : '') + ' ' + (element.textContent || '').trim().slice(0, 30));
        }
        return out;
      });
      assert.deepEqual(problems, [], label + ': ' + problems.join('; '));
    };
    const sizes = [['iPad portrait 768 x 1024', 768, 1024], ['iPad portrait 820 x 1180', 820, 1180], ['phone 390 x 844', 390, 844], ['iPad gen 7', 810, 1080]];
    const allSizesOk = async label => { for (const [name, width, height] of sizes) { await page.setViewportSize({width, height}); await layoutOk(label + ' on ' + name); } };

    // ---- The measured run ----
    const started = Date.now();
    await type(page.locator('#demo-sign-in [name=user]'), 'admin');
    await type(page.locator('#demo-sign-in [name=password]'), adminPassword);
    await tap(page.locator('#demo-sign-in button:not(.reveal-toggle)'), 'Sign in');

    console.log('Screen 1 Connect to SAP: one tap on Use the TD Simulator lab connects, discovers and finds every system');
    await screen('Connect to SAP');
    await page.locator('#lab-offer').waitFor({state: 'visible'});
    await allSizesOk('Connect to SAP'); await page.setViewportSize(ipad.viewport);
    await shot('01-connect-lab', 'Connect to SAP (lab): TD Simulator found on this computer; one tap connects, or enter your own SAP system.');
    await tap(page.locator('#use-lab'), 'Use the TD Simulator lab');
    await status('#sap-status', 'Connected to the TD Simulator lab.');
    const systems = await page.locator('#review-systems li').allTextContents();
    assert.deepEqual(systems.map(text => text.slice(0, 9)), ['✓ DEV/100', '✓ QAS/200', '✓ PRD/300'], 'every lab system found and answering: ' + systems.join(' | '));
    const routeRows = page.locator('#review-routes .route-row');
    assert.equal(await routeRows.count(), 2, 'two routes found');
    const production = await routeRows.evaluateAll(rows => rows.map(row => [row.querySelector('.route-name').textContent, row.querySelector('input[name$=":use"]').checked, row.querySelector('input[name$=":production"]').checked]));
    assert.deepEqual(production, [['DEV/100 → QAS/200', true, false], ['QAS/200 → PRD/300', true, true]], 'all routes chosen; production protection only into the last system: ' + JSON.stringify(production));
    assert.equal(await page.locator('#sap-form').isVisible(), false, 'the connection form folds away after a successful test');
    const password = await api('/api/admin/sap-setup');
    assert.equal(password.body.password, undefined, 'the lab password is never sent to the browser');
    assert(password.body.hasPassword, 'the lab password is saved (encrypted vault)');
    assert(!JSON.stringify((await api('/api/setup')).body).includes(labPassword) && !JSON.stringify((await api('/api/setup/details')).body).includes(labPassword), 'the lab password never appears in setup answers');
    await allSizesOk('Route review'); await page.setViewportSize(ipad.viewport);
    await shot('02-connect-review', 'Connect to SAP: systems found and every route pre-selected; production protection only into PRD; one Confirm.');
    await tap(page.locator('#routes-confirm'), 'Confirm routes');

    console.log('Screen 2 People: create the lab example people (alice -> ALICE, email approver)');
    await screen('People');
    await page.locator('#lab-people').waitFor({state: 'visible'});
    assert((await page.locator('#people-form [name=sapUser] option').allTextContents()).some(text => text.startsWith('ALICE')), 'SAP users found as transport owners are offered');
    await allSizesOk('People'); await page.setViewportSize(ipad.viewport);
    await shot('03-people-lab', 'People (lab): only the approver\'s email is needed; alice (SAP user ALICE) is created as requester.');
    await type(page.locator('#lab-approver-email'), approverEmail);
    await tap(page.locator('#lab-people-create'), 'Create the lab example people');

    console.log('Screen 3 Email: mailbox saved, test email sent and received automatically');
    await screen('Email');
    assert((await page.locator('#wizard-feedback').textContent()).includes('alice signs in to TD with the password'), 'the lab requester\'s password is shown once');
    await type(page.locator('#mail-form [name=address]'), mailAddress);
    assert.equal(await page.locator('#mail-form [name=service]').inputValue(), 'custom', 'a company address needs the mail server details');
    await type(page.locator('#mail-form [name=smtpHost]'), '127.0.0.1');
    await type(page.locator('#mail-form [name=smtpPort]'), String(smtpPort));
    await tap(page.locator('#mail-form [name=smtpSecure]'), 'TLS from the start');
    await choose(page.locator('#mail-form [name=receive]'), 'gateway');
    await type(page.locator('#mail-form [name=gatewayToken]'), gatewayToken);
    await allSizesOk('Email'); await page.setViewportSize(ipad.viewport);
    await shot('04-email-server', 'Email: a company address shows only the mail server fields; Save sends a test email and waits for it.');
    await tap(page.locator('#mail-save'), 'Save and send a test email');
    await status('#mail-status', 'Received. Email works.', 180000);

    console.log('Screen 4 Finish: checks run by themselves, one authorization, test imports in delivery order, Start');
    await screen('Finish');
    await status('#checks-status', 'Run the test imports below', 120000);
    const proposed = await page.locator('#proof-transport').inputValue();
    assert.equal(proposed, 'DEVK900101', 'TD proposes the released lab transport DEVK900101');
    const authorization = await page.locator('#proof-authorization').textContent();
    assert.equal(authorization, 'I authorize TD to import DEVK900101 into QAS/200 (route DEV/100 → QAS/200), then into PRD/300 (route QAS/200 → PRD/300).');
    assert.equal(await page.locator('#checks-failed li').count(), 1, 'only the test imports are missing');
    assert.equal(await page.locator('#checks-passed li').count(), 9, 'the other nine checks are shown in full');
    await allSizesOk('Finish'); await page.setViewportSize(ipad.viewport);
    await shot('05-finish-authorize', 'Finish: checks ran by themselves; one authorization names the transport and both routes in delivery order.');
    await tap(page.locator('#proof-confirm'), 'Authorize');
    await tap(page.locator('#proof-run'), 'Run the test imports');
    await status('#proof-status', 'All test imports passed.', 180000);
    const lines = await page.locator('#proof-routes li').allTextContents();
    assert(lines[0].startsWith('DEV/100 → QAS/200 — ✓ Proven') && lines[1].startsWith('QAS/200 → PRD/300 — ✓ Proven'), 'each route proven in delivery order: ' + lines.join(' | '));
    await status('#checks-status', 'All 10 checks passed.', 60000);
    assert.equal(await page.locator('#checks-passed li').count(), 10, 'all ten checks shown in full');
    await allSizesOk('Finish, all passed'); await page.setViewportSize(ipad.viewport);
    await shot('06-finish-ready', 'Finish: both routes proven, all ten checks passed; one button starts Transport Desk.');
    await tap(page.locator('#setup-start'), 'Start using Transport Desk');
    await page.locator('#setup-lock-status').getByText('Operations enabled').waitFor({timeout: 60000});
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    assert((await api('/api/setup')).body.operational, 'operations enabled');
    const now = {screens: count.screens.size, fields: count.fields, taps: count.taps};
    console.log('Measured on ' + engineName + ' (iPad gen 7, touch): ' + now.screens + ' screens, ' + now.fields + ' fields typed, ' + now.taps + ' taps, ' + seconds + ' s (automation, no thinking time)');
    console.log('0.5.5 for the same setup: ' + oldTotals.screens + ' screens, ' + oldTotals.fields + ' fields typed, ' + oldTotals.taps + ' taps (counted from its screens and test-e2e-live steps)');
    for (const [what, fields, taps] of OLD) console.log('  0.5.5 ' + what + ': ' + fields + ' fields, ' + taps + ' taps');
    console.log('  (Mailbox here is a company mail server with a gateway: 4 fields. A Gmail or iCloud mailbox needs 2: address and app password.)');
    assert(now.screens <= 4 && now.screens * 2 <= oldTotals.screens, 'far fewer screens');
    assert(now.fields * 3 <= oldTotals.fields, 'far fewer fields typed');
    assert(now.taps * 3 <= oldTotals.taps, 'far fewer taps');
    fs.mkdirSync('test-results', {recursive: true});
    fs.writeFileSync(path.join('test-results', 'wizard-counts.json'), JSON.stringify({engine: engineName, now: {...now, seconds}, old: oldTotals, oldDetail: OLD}, null, 1));

    // ---- Afterwards: open setup again; nothing is lost; wrong values give plain messages and keep the entries ----
    console.log('Setup opened again keeps everything and every screen is done');
    await page.locator('#show-setup').waitFor({state: 'visible'});
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#show-setup').tap();
    await screen('Connect to SAP');
    const marks = await page.locator('#wizard-progress li').evaluateAll(items => items.map(item => item.className));
    assert.deepEqual(marks, ['current', 'done', 'done', 'next'], 'done screens stay done: ' + marks);
    assert(await page.locator('#sap-summary').isVisible(), 'the saved connection is shown');

    console.log('A wrong SAP password gives a plain message next to the button and keeps the entries');
    await page.locator('#sap-change').tap();
    await page.locator('#sap-form').waitFor({state: 'visible'});
    await page.locator('#sap-form [name=password]').tap(); await page.keyboard.type('Wrong-Lab-Password-1');
    await page.locator('#sap-save').tap(); // right after typing: the first tap must work
    await status('#sap-status', 'Logon failed for user TDLAB on DEV/100: wrong password or user locked.');
    const sapStatus = await page.locator('#sap-status').textContent();
    assert(sapStatus.includes('TD Simulator password differs') && !sapStatus.includes('Wrong-Lab-Password-1'), sapStatus);
    assert.deepEqual(await page.locator('#sap-form').evaluate(form => ['sid', 'host', 'sysnr', 'client', 'user', 'password'].map(name => form.elements[name].value)), ['DEV', '127.0.0.1', '00', '100', 'TDLAB', 'Wrong-Lab-Password-1'], 'every entry kept, the password too');
    assert(await page.locator('#sap-save').isVisible() && await page.locator('#sap-status').isVisible(), 'message next to its button');
    const tooEarly = await api('/api/setup/wizard', {to: 3});
    assert.equal(tooEarly.status, 409, 'Finish cannot be opened while the SAP connection is not verified');
    assert.equal(tooEarly.body.error, 'Finish "Connect to SAP" first.');
    await shot('07-connect-wrong-password', 'Connect to SAP (company form): a wrong password says so plainly, next to the button; everything typed stays.');
    await page.setViewportSize({width: 390, height: 844}); await layoutOk('Connect to SAP form on a phone'); await page.setViewportSize(ipad.viewport);
    await page.locator('#use-lab').tap();
    await status('#sap-status', 'Connected to the TD Simulator lab.');
    await page.locator('#routes-confirm').tap();
    await screen('People');

    console.log('A wrong email for a person gives a plain message and keeps the entries; a tap during a refresh works');
    const people = page.locator('#people-form');
    await people.locator('[name=approverName]').fill('Second Approver');
    await people.locator('[name=approverEmail]').fill('second.approver-at-example.test');
    await shot('08-people-company', 'People (company form): requester picked from SAP users found as transport owners; approver needs only name and email.');
    const refreshing = page.evaluate(() => refreshSetup(true));
    await page.locator('#people-save').tap(); // during a refresh
    await refreshing;
    await status('#people-status', 'Enter a valid email address for Second Approver');
    assert.equal(await people.locator('[name=approverName]').inputValue(), 'Second Approver', 'name kept after the refresh and the failure');
    assert.equal(await people.locator('[name=approverEmail]').inputValue(), 'second.approver-at-example.test', 'email kept');
    assert(await page.locator('#people-status').isVisible(), 'message stays next to its button after a refresh');
    await page.evaluate(() => refreshSetup(true));
    assert((await page.locator('#people-status').textContent()).includes('Enter a valid email address'), 'message survives a redraw');
    await people.locator('[name=approverName]').fill(''); await people.locator('[name=approverEmail]').fill('');
    console.log('Reopening TD returns to the screen where setup was left');
    await page.reload();
    await screen('People');

    console.log('Jump to a done screen from the step list');
    await page.locator('#wizard-progress li').nth(2).locator('button').tap();
    await screen('Email');
    assert.equal(await page.locator('#mail-form [name=address]').inputValue(), mailAddress, 'the saved mailbox is shown');

    console.log('A wrong mailbox password gives a plain message and keeps the entries');
    await page.locator('#mail-form [name=smtpUser]').tap(); await page.keyboard.type(smtpUser);
    await page.locator('#mail-form [name=smtpPassword]').tap(); await page.keyboard.type('Wrong-Mailbox-Password');
    await page.locator('#mail-form [name=gatewayToken]').tap(); await page.keyboard.type(gatewayToken);
    await page.locator('#mail-save').tap();
    await status('#mail-status', 'The mail server 127.0.0.1 refused the sign-in. Check the email address and the app password.');
    assert.equal(await page.locator('#mail-form [name=smtpPassword]').inputValue(), 'Wrong-Mailbox-Password', 'the mailbox password stays until it is saved successfully');
    assert.equal(await page.locator('#mail-form [name=smtpUser]').inputValue(), smtpUser, 'user kept');
    await shot('09-email-wrong-password', 'Email: a wrong mailbox password is named plainly next to the button; the entries stay.');
    await page.locator('#mail-form [name=smtpPassword]').fill(smtpSecret);
    await page.locator('#mail-save').tap();
    await status('#mail-status', 'Received. Email works.', 180000);
    await screen('Finish');
    console.log('A changed mailbox login means the routes are proven again with one more authorization');
    await status('#checks-status', 'Run the test imports below', 120000);
    assert.equal(await page.locator('#proof-status').textContent(), '', 'the earlier test run is not shown as current');
    await page.locator('#proof-confirm').tap();
    await page.locator('#proof-run').tap();
    await status('#proof-status', 'All test imports passed.', 180000);
    await status('#checks-status', 'All 10 checks passed.', 60000);

    console.log('Email screen detects Gmail and iCloud from the address and links to the app-password page');
    await page.locator('#wizard-progress li').nth(2).locator('button').tap();
    await screen('Email');
    const address = page.locator('#mail-form [name=address]');
    await address.fill(''); await address.tap(); await page.keyboard.type('transport.desk@gmail.com');
    assert.equal(await page.locator('#mail-form [name=service]').inputValue(), 'gmail');
    assert(await page.locator('#mail-app-password').isVisible() && !await page.locator('#mail-custom').isVisible(), 'only the app password is asked');
    assert.equal(await page.locator('#mail-help a').getAttribute('href'), 'https://myaccount.google.com/apppasswords');
    await shot('10-email-gmail', 'Email: a Gmail address asks only for an app password, with a link to Google\'s app password page.');
    await address.fill(''); await address.tap(); await page.keyboard.type('transport.desk@icloud.com');
    assert.equal(await page.locator('#mail-form [name=service]').inputValue(), 'icloud');
    await address.fill(''); await address.tap(); await page.keyboard.type(mailAddress);
    await page.locator('#wizard-progress li').nth(3).locator('button').tap();
    await screen('Finish');
    await status('#checks-status', 'All 10 checks passed.', 120000);

    console.log('A failed check comes first, says what to do and jumps to the right screen');
    sim.kill('SIGTERM'); await new Promise(resolve => sim.once('exit', resolve));
    await page.locator('#checks-again').tap();
    await status('#checks-status', 'need attention', 120000);
    const failedChecks = page.locator('#checks-failed li');
    const firstFailed = await failedChecks.first().textContent();
    assert(firstFailed.includes('Backend connection') && firstFailed.includes('Cannot reach SAP system DEV at 127.0.0.1:3300'), 'the failed check comes first in plain words: ' + firstFailed);
    assert.equal(await failedChecks.count() + await page.locator('#checks-passed li').count(), 10, 'all ten checks are on the page');
    assert(await page.evaluate(() => document.querySelector('#checks-failed').compareDocumentPosition(document.querySelector('#checks-passed')) & Node.DOCUMENT_POSITION_FOLLOWING), 'failed checks are listed before passed ones');
    await allSizesOk('Finish with a failed check'); await page.setViewportSize(ipad.viewport);
    await shot('11-finish-failed-check', 'Finish: a failed check comes first, in plain words, with a button to the screen that fixes it.');
    const refused = await api('/api/setup/prove', {routeId: (await api('/api/admin')).body.routes[0].id, transportId: 'DEVK900102', confirm: true});
    assert.equal(refused.status, 409);
    assert(refused.body.error.includes('Failing: Backend connection'), 'a refused test import names the failing checks: ' + refused.body.error);
    sim = spawn(python, ['TD-Simulator/start_lab.py', '--state-file', path.join(tmp, 'state.json')], {env: {...env, TD_LAB_TRANS_DIR: path.join(tmp, 'trans'), TD_LAB_RFC_PASSWORD: labPassword, TD_LAB_CONTROL_TOKEN: controlToken}, stdio: 'ignore'});
    await failedChecks.first().getByRole('button', {name: 'Go to Connect to SAP'}).tap();
    await screen('Connect to SAP');
    await sleep(3000);
    await page.locator('#wizard-progress li').nth(3).locator('button').tap();
    await screen('Finish');
    await status('#checks-status', 'All 10 checks passed.', 120000);
    await page.locator('#setup-start').tap();
    await page.locator('#setup-lock-status').getByText('Operations enabled').waitFor({timeout: 60000});
    assert.deepEqual(errors, [], 'no script errors on the page');
    // One caption list for Willy: the everyday screens' lines (test-everyday-ipad) stay, the wizard lines are replaced.
    const captionFile = path.join(early, 'captions.txt');
    const everydayLines = fs.existsSync(captionFile) ? fs.readFileSync(captionFile, 'utf8').split('\n').filter(line => line.startsWith('everyday-')) : [];
    fs.writeFileSync(captionFile, [...captions, ...everydayLines].join('\n') + '\n');
    console.log('Screenshots: ' + early + ' (' + captions.length + ' with captions.txt)');
    console.log('PASS setup wizard on an iPad');
  } catch (failure) {
    if (browser) for (const context of browser.contexts()) for (const page of context.pages()) {
      console.error('Messages on screen:', await page.locator('.feedback:not(:empty), .inline-action-feedback, #message').allTextContents().catch(() => []));
      await page.screenshot({path: path.join('test-results', 'wizard-failure.png'), fullPage: true}).catch(() => {});
    }
    for (const log of [path.join(home, '.transportdesk-cs', 'desktop-launch.log')]) if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').slice(-2000));
    throw failure;
  } finally {
    if (browser) await browser.close();
    for (const p of [client, worker]) try { service(p, 'stop'); } catch {}
    if (smtp) smtp.close();
    await Promise.allSettled([...pending]);
    if (sim) sim.kill();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
})().catch(failure => { console.error(failure); process.exitCode = 1; });
