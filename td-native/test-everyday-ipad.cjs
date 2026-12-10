// Everyday screens on an iPad and a phone (E1-E8, L4, L5): what people do most, with touch, counted (taps, fields
// typed, time) per flow. Requester alice asks for moves DEV -> QAS and later QAS -> PRD, adds a reason and a date,
// withdraws one and follows the status; the approver approves and denies by email reply and approves in My
// Approvals on a phone; imports run by themselves and an administrator uses Import now with an in-page
// confirmation; the administrator watches the dashboard, transport management, import history and both reports;
// a developer releases a transport in the TD Simulator organizer and it appears in TD. Then the no-jello check on
// every screen: scrolling through several refresh cycles, nothing moves, nothing is rebuilt, nothing is wider than
// the screen. iPad screenshots of each reworked screen go to test-results/early-look (everyday-*.png).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const playwright = require('playwright');
const https = require('node:https'), tls = require('node:tls');

const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(process.env.RUNNER_TEMP || os.tmpdir()), 'td-everyday-'));
const home = path.join(tmp, 'home'); fs.mkdirSync(home);
const python = path.resolve('TD-Simulator/.venv/bin/python');
// Imports run by themselves every 30 seconds here (10 by default), so the administrator's Import now has a quiet window.
const env = {...process.env, HOME: home, USERPROFILE: home, TD_PYTHON: python, TD_SCHEDULER_MS: '30000'};
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(tmp, 'smtp-key.pem'), '-out', path.join(tmp, 'smtp-cert.pem')], {stdio: 'ignore'});
env.NODE_EXTRA_CA_CERTS = path.join(tmp, 'smtp-cert.pem');
const origin = 'https://127.0.0.1:17765', serverUrl = 'https://127.0.0.1:17766', smtpPort = 17465;
const passphrase = 'test-owner-passphrase-123', adminPassword = 'Zebra!River-83-Lab', labPassword = 'test-only-pass', controlToken = 'test-only-control-token';
const mailAddress = 'td-lab@example.test', gatewayToken = 'test-only-gateway-token-'.padEnd(48, 'Z'), approverEmail = 'lab.approver@example.test';
const patPassword = 'Willow!Creek-61-Lab';
const early = path.resolve('test-results', 'early-look');
const stage = (component, src) => { const p = path.join(tmp, component); fs.mkdirSync(p); fs.cpSync(src, path.join(p, 'application'), {recursive: true}); for (const f of ['control.cjs', 'service.cjs']) fs.copyFileSync('desktop/' + f, path.join(p, f)); fs.writeFileSync(path.join(p, 'COMPONENT'), component); return p; };
const owner = stage('owner', 'TD-Owner'), worker = stage('server', 'TD-Server'), client = stage('client', 'TD-Client');
const control = (action, input = {}) => JSON.parse(execFileSync(process.execPath, [path.join(owner, 'control.cjs'), action], {input: JSON.stringify(input), env, encoding: 'utf8', timeout: 60000}));
const service = (p, fn, arg) => JSON.parse(execFileSync(process.execPath, ['-e', 'Promise.resolve(require("./service.cjs").' + fn + '(' + JSON.stringify(arg) + ')).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e);process.exit(1)})'], {cwd: p, env, encoding: 'utf8', timeout: 90000}));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (label, check, ms = 30000, step = 500) => { const until = Date.now() + ms; while (Date.now() < until) { const value = await check(); if (value) return value; await sleep(step); } assert.fail('Timed out: ' + label); };

(async () => {
  let browser, sim, smtp; const pending = new Set(); const errors = []; const captions = []; const flows = []; let simOut = '';
  const startSimulator = () => {
    sim = spawn(python, ['TD-Simulator/start_lab.py', '--state-file', path.join(tmp, 'state.json')], {env: {...env, TD_LAB_TRANS_DIR: path.join(tmp, 'trans'), TD_LAB_RFC_PASSWORD: labPassword, TD_LAB_CONTROL_TOKEN: controlToken}, stdio: ['ignore', 'pipe', 'ignore']});
    sim.stdout.on('data', chunk => { simOut += chunk; });
  };
  try {
    console.log('Everyday screens on an iPad and a phone');
    // ---- Lab: owner keys, TD Simulator, mail server with a gateway, TD Server and TD Client ----
    control('owner-create', {passphrase, confirm: passphrase});
    require(path.join(owner, 'application', 'issuer.cjs')).prepareProduct(path.join(home, '.transportdesk-owner'), path.join(worker, 'application'));
    const keys = control('owner-issue', {passphrase, organization: 'Everyday lab', days: 0});
    fs.mkdirSync(path.join(home, '.td-rfc-lab'), {mode: 0o700});
    fs.writeFileSync(path.join(home, '.td-rfc-lab', 'desktop-control-token'), controlToken, {mode: 0o600});
    startSimulator();
    const call = (route, body) => fetch('http://127.0.0.1:8781/' + route, {method: body ? 'POST' : 'GET', headers: {Authorization: 'Bearer ' + controlToken, 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
    let ready = false;
    for (let i = 0; i < 80 && !ready; i++) { try { ready = (await call('status')).ok; } catch {} if (!ready) await sleep(250); }
    assert(ready, 'TD Simulator started');
    assert.equal((await (await call('generate', {count: 30})).json()).generated, 30);
    const messages = [];
    const {simpleParser} = require(path.join(worker, 'application/server/node_modules/mailparser'));
    let caFile;
    const incoming = (subject, from, body = 'ok') => new Promise((resolve, reject) => {
      const request = https.request(serverUrl + '/api/mail/incoming', {method: 'POST', ca: fs.readFileSync(caFile), headers: {Authorization: 'Bearer ' + gatewayToken, 'Content-Type': 'message/rfc822'}}, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
      request.on('error', reject); request.end('From: ' + from + '\r\nTo: ' + mailAddress + '\r\nSubject: ' + subject + '\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n' + body + '\r\n');
    });
    smtp = tls.createServer({key: fs.readFileSync(path.join(tmp, 'smtp-key.pem')), cert: fs.readFileSync(path.join(tmp, 'smtp-cert.pem'))}, socket => {
      socket.setEncoding('utf8'); socket.write('220 test SMTP\r\n');
      let buffer = '', data = false, lines = [];
      socket.on('data', chunk => {
        buffer += chunk; let index;
        while ((index = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
          if (data) {
            if (line === '.') {
              data = false; socket.write('250 accepted\r\n');
              const raw = lines.join('\r\n'); lines = [];
              const task = simpleParser(raw).then(async parsed => { messages.push(parsed); if (parsed.subject?.startsWith('TD-REPLY VERIFY')) { await sleep(300); await incoming(parsed.subject, mailAddress); } });
              pending.add(task); task.catch(console.error).finally(() => pending.delete(task));
            } else lines.push(line);
            continue;
          }
          if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
          else if (/^DATA/i.test(line)) { data = true; socket.write('354 send content\r\n'); }
          else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
          else socket.write('250 OK\r\n');
        }
      });
      socket.on('error', () => {});
    });
    await new Promise(resolve => smtp.listen(smtpPort, '127.0.0.1', resolve)); smtp.unref();
    const mailTo = (address, test) => messages.filter(m => m.to?.value?.some(r => r.address === address) && test(m));
    service(worker, 'configure', {bind: '127.0.0.1', publicOrigin: origin, serverUrl}); assert(service(worker, 'start').running, 'TD Server runs');
    caFile = service(client, 'defaults').serverCaCert;
    service(client, 'configure', {bind: '127.0.0.1', publicOrigin: origin, serverUrl, serverCaCert: caFile}); assert(service(client, 'start').running, 'TD Client runs');

    // ---- Browser: WebKit with touch (Chromium touch emulation only where WebKit cannot be installed) ----
    let engine = playwright.webkit, engineName = 'WebKit';
    try { fs.accessSync(playwright.webkit.executablePath()); }
    catch {
      if (process.env.GITHUB_ACTIONS === 'true' || process.env.TD_REQUIRE_WEBKIT === '1') throw Error('WebKit is not installed. Run: npx playwright install --with-deps webkit');
      engine = playwright.chromium; engineName = 'Chromium touch emulation (WebKit is not installed on this computer)';
    }
    console.log('Browser: ' + engineName);
    browser = await engine.launch(engine === playwright.chromium ? {args: ['--no-sandbox']} : {});
    const device = name => { const d = {...playwright.devices[name], ignoreHTTPSErrors: true, acceptDownloads: true}; if (engine === playwright.chromium) delete d.defaultBrowserType; return d; };
    const ipad = {...device('iPad (gen 7)'), deviceScaleFactor: 2}, phone = device('iPhone 13');
    const open = async kind => { const context = await browser.newContext(kind); const page = await context.newPage(); page.on('pageerror', failure => errors.push(failure.message)); page.on('dialog', dialog => { errors.push('A browser dialog appeared: ' + dialog.message()); dialog.dismiss(); }); return page; };
    const api = (page, route, data) => page.evaluate(async ({route, data}) => { const r = await fetch(route, {method: data === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}); return {status: r.status, body: await r.json()}; }, {route, data});

    // ---- Setup (not counted; the wizard has its own test): lab connection, alice, the email approver, Pat who
    // approves in the app, the mailbox, the test imports and Start ----
    const admin = await open(ipad);
    await admin.goto(origin);
    await admin.locator('#activation-form textarea').fill(keys.license); await admin.locator('#activation-form button').tap();
    await admin.locator('#bootstrap').waitFor({state: 'visible'});
    for (const [name, value] of Object.entries({setupKey: keys.admin, id: 'admin', name: 'Lab Admin', email: 'admin@example.test', password: adminPassword, confirmPassword: adminPassword})) await admin.locator('#bootstrap-form [name=' + name + ']').fill(value);
    await admin.locator('#bootstrap-form button:not(.reveal-toggle)').tap();
    await admin.locator('#use-lab').tap();
    await admin.locator('#sap-status').getByText('Connected to the TD Simulator lab.').waitFor({timeout: 60000});
    await admin.locator('#routes-confirm').tap();
    await admin.locator('#lab-approver-email').fill(approverEmail);
    await admin.locator('#lab-people-create').tap();
    await admin.locator('#wizard-title').getByText('Email', {exact: true}).waitFor({timeout: 30000});
    const alicePassword = (await admin.locator('#wizard-feedback').textContent()).match(/password (\S+) \(shown only once/)[1];
    const routes = (await api(admin, '/api/admin')).body.routes;
    const added = await api(admin, '/api/admin/users', {id: 'pat', name: 'Pat Approver', email: 'pat@example.test', authType: 'local', password: patPassword, confirmPassword: patPassword, enabled: true, admin: false, permissions: Object.fromEntries(routes.map(r => [r.id, r.approvers]))});
    assert.equal(added.status, 200, JSON.stringify(added.body));
    await admin.locator('#mail-form [name=address]').fill(mailAddress);
    await admin.locator('#mail-form [name=smtpHost]').fill('127.0.0.1'); await admin.locator('#mail-form [name=smtpPort]').fill(String(smtpPort));
    await admin.locator('#mail-form [name=smtpSecure]').check(); await admin.locator('#mail-form [name=receive]').selectOption('gateway');
    await admin.locator('#mail-form [name=gatewayToken]').fill(gatewayToken);
    await admin.locator('#mail-save').tap();
    await admin.locator('#wizard-title').getByText('Finish', {exact: true}).waitFor({timeout: 200000});
    await admin.locator('#checks-status').getByText('Run the test imports below', {exact: false}).waitFor({timeout: 120000});
    await admin.locator('#proof-confirm').tap(); await admin.locator('#proof-run').tap();
    await admin.locator('#checks-status').getByText('All 10 checks passed.').waitFor({timeout: 240000});
    await admin.locator('#setup-start').tap();
    await admin.locator('#setup-lock-status').getByText('Operations enabled').waitFor({timeout: 60000});
    const devRoute = routes.find(r => r.from.startsWith('DEV/')), prdRoute = routes.find(r => r.from.startsWith('QAS/'));
    const eyes = await admin.evaluate(() => [...document.querySelectorAll('input[type=password]')].map(input => [input.name || input.id, input.nextElementSibling?.matches('button.reveal-toggle[type=button]') === true]));
    assert(eyes.length >= 15 && eyes.every(([, has]) => has), 'every password field in the app has a show/hide eye: ' + JSON.stringify(eyes.filter(([, has]) => !has)));

    // ---- Counting: every tap and typed field of a flow goes through these; a tap must work the first time ----
    let count = {taps: 0, fields: 0};
    const tap = async (locator, timeout = 15000) => { await locator.waitFor({state: 'visible', timeout}); await locator.tap({timeout: 5000}); count.taps++; };
    const type = async (locator, text) => { await locator.waitFor({state: 'visible'}); await locator.tap(); count.taps++; await locator.press('ControlOrMeta+a'); await locator.page().keyboard.type(text); count.fields++; };
    const choose = async (locator, value) => { await locator.selectOption(value); count.taps += 2; };
    const flow = async (name, task) => {
      console.log(name);
      count = {taps: 0, fields: 0}; const started = Date.now();
      await task();
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      flows.push({name, taps: count.taps, fields: count.fields, seconds});
      console.log('  ' + count.taps + ' taps, ' + count.fields + ' fields typed, ' + seconds + ' s');
    };
    const text = (page, selector, wanted, timeout = 20000) => page.locator(selector).getByText(wanted, {exact: false}).first().waitFor({timeout, state: 'visible'});
    const shot = async (page, name, caption) => {
      fs.mkdirSync(early, {recursive: true});
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.screenshot({path: path.join(early, 'everyday-' + name + '.png'), fullPage: true, animations: 'disabled'});
      captions.push('everyday-' + name + '.png: ' + caption);
    };
    // Plain words: no route ids, no "RC", no scheduler or worker jargon, no leftover sign-in message.
    const plainWords = async (page, label) => {
      const body = await page.locator('body').innerText();
      for (const [pattern, what] of [[/route-[0-9a-f]{6}/, 'an internal route id'], [/\bRC \d/, 'a return code abbreviation'], [/scheduler cycle|worker/i, 'scheduler jargon'], [/^Signed in\.$/m, 'a leftover "Signed in." message'], [/No SAP user ID mapped/, 'the old SAP user message']])
        assert(!pattern.test(body), label + ' shows ' + what);
    };
    const signIn = async (page, user, password) => {
      await page.goto(origin);
      await type(page.locator('#demo-sign-in [name=user]'), user);
      await type(page.locator('#demo-sign-in [name=password]'), password);
      await tap(page.locator('#demo-sign-in button:not(.reveal-toggle)'));
      await page.locator('#work-view').waitFor({state: 'visible', timeout: 30000});
      await page.locator('#requests-panel').waitFor({state: 'visible', timeout: 30000});
    };
    const card = (page, id) => page.locator('#request-' + id);

    // Overlap (item 7): one of alice's released transports shares an object with an older transport ahead of it
    // in the QAS queue, so the approver is warned.
    const adminState = (await api(admin, '/api/dev')).body;
    const qasQueue = adminState.queues[devRoute.to];
    const aliceOwn = adminState.catalog.filter(t => t.owner === 'ALICE' && ['Released', 'Released (protected)'].includes(t.status)).map(t => t.id).filter(id => qasQueue.indexOf(id) > 0);
    assert(aliceOwn.length >= 3, 'alice has at least three released transports waiting for QAS: ' + aliceOwn.join(', '));
    const [t1, t2, t3] = aliceOwn.sort((a, b) => qasQueue.indexOf(a) - qasQueue.indexOf(b)).slice(-3);
    const older = qasQueue[qasQueue.indexOf(t1) - 1];
    const stateFile = path.join(tmp, 'state.json'), labState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    labState.catalog.E071.push([older, 'R3TR', 'PROG', 'ZTD_EVERYDAY_SHARED'], [t1, 'R3TR', 'PROG', 'ZTD_EVERYDAY_SHARED']);
    fs.writeFileSync(stateFile + '.tmp', JSON.stringify(labState)); fs.renameSync(stateFile + '.tmp', stateFile);

    console.log('Show password: tap the eye, the password shows unchanged, tap again it hides, typing goes on (iPad and phone)');
    for (const [size, kind] of [['iPad', ipad], ['phone', phone]]) {
      const page = await open(kind);
      await page.goto(origin);
      const field = page.locator('#demo-sign-in [name=password]'), eye = page.locator('#demo-sign-in .reveal-toggle');
      const send = page.locator('#demo-sign-in button:not(.reveal-toggle)');
      await field.tap(); await page.keyboard.type('Cedar-42');
      const before = {field: await field.boundingBox(), send: await send.boundingBox()};
      assert.equal(await field.getAttribute('type'), 'password', size + ': hidden by default');
      assert.equal(await eye.getAttribute('aria-label'), 'Show password');
      assert.equal(await eye.getAttribute('type'), 'button', size + ': the eye never sends the form');
      const target = await eye.boundingBox();
      assert(target.width >= 40 && target.height >= 40, size + ': the eye is a comfortable touch target (' + Math.round(target.width) + ' x ' + Math.round(target.height) + ')');
      assert(target.x >= before.field.x && target.x + target.width <= before.field.x + before.field.width + 1, size + ': the eye sits inside the field');
      await eye.tap();
      assert.equal(await field.getAttribute('type'), 'text', size + ': the password shows');
      assert.equal(await field.inputValue(), 'Cedar-42', size + ': the value is unchanged');
      assert.equal(await eye.getAttribute('aria-label'), 'Hide password');
      assert(await field.evaluate(input => document.activeElement === input), size + ': the field keeps the focus');
      assert.deepEqual({field: await field.boundingBox(), send: await send.boundingBox()}, before, size + ': nothing moves');
      assert(await page.locator('#sign-in').isVisible() && !(await page.locator('#demo-sign-in .inline-action-feedback').count()), size + ': nothing was sent');
      await page.keyboard.type('-Lab');
      assert.equal(await field.inputValue(), 'Cedar-42-Lab', size + ': typing goes on at the cursor');
      if (size === 'iPad') { await shot(page, '00-password-eye', 'Every password field has an eye: tap to see what you typed, tap again to hide it (here on the sign-in screen).'); await field.tap(); await field.press('End'); }
      await eye.tap();
      assert.equal(await field.getAttribute('type'), 'password', size + ': hidden again');
      assert.equal(await field.inputValue(), 'Cedar-42-Lab');
      await page.keyboard.type('!');
      assert.equal(await field.inputValue(), 'Cedar-42-Lab!', size + ': typing goes on after hiding');
      // A password field added later gets its eye too.
      await page.evaluate(() => { const input = document.createElement('input'); input.type = 'password'; input.id = 'later-password'; document.querySelector('#sign-in').append(input); });
      await page.locator('#later-password + .reveal-toggle').waitFor({state: 'attached'});
      await page.context().close();
    }

    const alice = await open(ipad), alicePhone = await open(phone), pat = await open(phone);
    const ids = {};
    const pick = async (page, routeId, transportId) => choose(page.locator('#request-pick'), routeId + ' ' + transportId);

    await flow('Requester signs in, finds her released transports and asks to move one into QAS', async () => {
      await signIn(alice, 'alice', alicePassword);
      await plainWords(alice, 'Requester home');
      const own = (await api(alice, '/api/dev')).body;
      const offered = await alice.locator('#request-pick option').evaluateAll(list => list.map(o => o.value.split(' ')[1]));
      assert.deepEqual([...offered].sort(), [...own.eligibleByRoute[devRoute.id]].sort(), 'the picker offers exactly her released transports waiting for QAS');
      assert((await alice.locator('#request-where').textContent()).startsWith('Moves into '), 'the target is named under the picker');
      await shot(alice, '01-requester-ask', 'Requester (iPad): one list of her released transports, a reason, one button. Nothing else on the screen.');
      await pick(alice, devRoute.id, t1);
      assert.equal(await alice.locator('#request-where').textContent(), 'Moves into ' + devRoute.to + ' (' + devRoute.from + ' → ' + devRoute.to + ') after approval.');
      await type(alice.locator('#request [name=reason]'), 'Pricing fix for the QAS test cycle');
      await tap(alice.locator('#request-send'));
      await text(alice, '#request-status', t1 + ' sent for approval.');
      await text(alice, '#requests', t1);
      ids.t1 = (await api(alice, '/api/dev')).body.requests.find(r => r.transportId === t1).id;
      assert((await card(alice, ids.t1).locator('.status').textContent()).startsWith('Waiting for approval by '), 'plain status: who must approve');
      assert(await alice.locator('#request-send').isVisible() && await alice.locator('#request-status').isVisible(), 'the message stays next to its button');
    });

    await flow('Requester asks for a second move with a reason and a later date', async () => {
      await pick(alice, devRoute.id, t2);
      await type(alice.locator('#request [name=reason]'), 'Inventory change, after the month end');
      await tap(alice.locator('#request-later summary'));
      const later = new Date(Date.now() + 2 * 86400000); later.setSeconds(0, 0);
      const local = new Date(later.getTime() - later.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      await alice.locator('#request [name=runAt]').fill(local); count.fields++;
      await tap(alice.locator('#request-send'));
      await text(alice, '#request-status', t2 + ' sent for approval.');
      const record = (await api(alice, '/api/dev')).body.requests.find(r => r.transportId === t2);
      ids.t2 = record.id;
      assert.equal(Date.parse(record.runAt), later.getTime(), 'the chosen date is kept');
    });

    await flow('Requester asks for a third move and withdraws it on a phone', async () => {
      await pick(alice, devRoute.id, t3);
      await type(alice.locator('#request [name=reason]'), 'Billing correction');
      await tap(alice.locator('#request-send'));
      await text(alice, '#request-status', t3 + ' sent for approval.');
      ids.t3 = (await api(alice, '/api/dev')).body.requests.find(r => r.transportId === t3).id;
      await signIn(alicePhone, 'alice', alicePassword);
      const third = card(alicePhone, ids.t3);
      await tap(third.locator('summary').getByText('Withdraw this request'));
      assert.equal(await third.locator('textarea').inputValue(), 'No longer needed', 'a plain reason is filled in already');
      await tap(third.getByRole('button', {name: 'Withdraw', exact: true}));
      await text(alicePhone, '#request-' + ids.t3 + ' .feedback', 'Withdrawn. Nothing will be imported.');
      await text(alicePhone, '#request-' + ids.t3 + ' .status', 'Withdrawn');
      assert(await third.locator('.feedback').isVisible(), 'the result stays on the card');
      await waitFor('the withdrawn transport can be asked for again', async () => (await alicePhone.locator('#request-pick option').evaluateAll(list => list.map(o => o.value))).includes(devRoute.id + ' ' + t3), 20000);
    });

    let approvalMails;
    await flow('Approver gets approval emails a phone can read', async () => {
      approvalMails = await waitFor('approval emails for both open requests', async () => {
        const found = [t1, t2].map(id => mailTo(approverEmail, m => m.subject?.includes(id) && /\[Ref TD-REPLY-[a-f0-9]{32}\]$/.test(m.subject))[0]);
        return found.every(Boolean) ? found : null;
      }, 30000);
      const first = String(approvalMails[0].text);
      for (const line of [t1, 'Where: ' + devRoute.from + ' → ' + devRoute.to, 'SAP owner: ALICE · ', 'Asked by: Alice', 'Why: Pricing fix for the QAS test cycle', 'When: imports automatically right after approval', 'Warning: Older transport ' + older, 'APPROVE', 'DENY'])
        assert(first.includes(line), 'the approval email says: ' + line);
      assert(String(approvalMails[1].text).includes('When: imports automatically at '), 'the later date is in the email');
    });

    await flow('Approver approves in My Approvals on a phone with one tap', async () => {
      await signIn(pat, 'pat', patPassword);
      await plainWords(pat, 'Approver home');
      const review = pat.locator('#request-' + ids.t1 + '-review');
      await review.waitFor({timeout: 20000});
      const says = await review.innerText();
      for (const part of [t1, 'Move ' + devRoute.from + ' → ' + devRoute.to, 'Owner ALICE', ' objects', 'Alice (lab requester) asks: Pricing fix for the QAS test cycle', 'Imports automatically right after approval', 'Older transport ' + older, 'ZTD_EVERYDAY_SHARED'])
        assert(says.includes(part), 'My Approvals shows: ' + part + '\n' + says);
      assert.equal(await pat.locator('#request-' + ids.t3 + '-review').count(), 0, 'a withdrawn request is not offered for approval');
      console.log('  Deny needs a reason: an empty note gives a plain message next to the button and decides nothing');
      const second = pat.locator('#request-' + ids.t2 + '-review');
      await second.getByRole('button', {name: 'Deny', exact: true}).tap();
      await text(pat, '#request-' + ids.t2 + '-review .feedback', 'Write in the note why you deny it, then tap Deny.');
      assert.equal((await api(pat, '/api/dev')).body.requests.find(r => r.id === ids.t2).rejection, undefined, 'nothing was denied');
      await pat.setViewportSize({width: 390, height: 844});
      await shot(pat, '05-approver-phone', 'My Approvals on a phone: what, where, who and why, when it imports, the overlap warning, and Approve / Deny with one tap each.');
      console.log('  The Approve tap lands during a refresh');
      const refreshing = pat.evaluate(() => refresh());
      await tap(review.getByRole('button', {name: 'Approve', exact: true}));
      await refreshing;
      await text(pat, '#request-' + ids.t1 + '-review .feedback', 'Approved. TD imports it automatically within a few seconds.');
      ids.approvedAt = Date.now();
      assert.equal((await api(pat, '/api/dev')).body.requests.find(r => r.id === ids.t1).approvals.length, 1, 'approved once');
      await sleep(6000);
      assert(await review.locator('.feedback').isVisible(), 'the result stays next to where the buttons were after the next refresh');
      // The requester sees the approval (or, when the automatic run came first, the import already under way or done).
      await alice.locator('#request-' + ids.t1 + ' .status').filter({hasText: /^(Approved — imports automatically at|Importing now|Imported into)/}).waitFor({timeout: 20000});
    });

    await flow('Approver denies by email reply', async () => {
      assert.equal(await incoming('Re: ' + approvalMails[1].subject, 'Lab approver <' + approverEmail + '>', 'Deny: not ready before the month end\r\n\r\nSent from my iPhone\r\n\r\n> To approve: reply with APPROVE'), 202);
      await text(alice, '#request-' + ids.t2 + ' .status', 'Denied by Lab approver: not ready before the month end', 20000);
      await waitFor('the approver is told the denial was recorded', async () => mailTo(approverEmail, m => m.subject === 'Transport Desk: you denied ' + t2)[0], 20000);
      const aliceEmail = (await api(admin, '/api/admin')).body.users.find(u => u.id === 'alice').email;
      await waitFor('the requester is told', async () => mailTo(aliceEmail, m => m.subject === 'Transport Desk: ' + t2 + ' — denied')[0], 20000);
      await text(pat, '#requests', 'Denied by Lab approver');
    });

    await flow('The approved transport imports by itself and both people see the result', async () => {
      await text(alice, '#request-' + ids.t1 + ' .status', 'Imported into ' + devRoute.to + ' (return code 0: success)', 90000);
      await text(pat, '#request-' + ids.t1 + ' .status', 'Imported into ' + devRoute.to + ' (return code 0: success)', 20000);
      const attempt = (await api(alice, '/api/dev')).body.attempts.find(a => a.requestId === ids.t1);
      assert.equal(attempt.trigger, 'Scheduled', 'imported by the automatic schedule');
      console.log('  imported automatically ' + Math.round((Date.parse(attempt.at) - ids.approvedAt) / 1000) + ' s after the approval (TD checks every 30 s in this test)');
      await shot(alice, '02-requester-status', 'Requester (iPad): every request in plain words: imported with its return code meaning, denied with the reason, withdrawn.');
    });

    let released;
    await flow('Developer releases a transport in the TD Simulator organizer and it appears in TD', async () => {
      const organizerPassword = simOut.match(/Organizer login ALICE: (\S+)/)?.[1];
      assert(organizerPassword, 'organizer logins printed by the TD Simulator');
      const organizer = await open(ipad);
      await organizer.goto('http://127.0.0.1:8780/');
      await type(organizer.locator('[name=user]'), 'ALICE');
      await type(organizer.locator('[name=password]'), organizerPassword);
      await tap(organizer.getByRole('button', {name: 'Sign in'}));
      await type(organizer.locator('[name=title]'), 'Everyday release check');
      await tap(organizer.getByRole('button', {name: 'Create request'}));
      released = (await organizer.locator('.action-feedback').first().textContent()).match(/Created (DEVK\d{6})/)[1];
      await tap(organizer.locator('#request-' + released + ' button'));
      await organizer.locator('.action-feedback').getByText('Released ' + released).waitFor();
      await organizer.context().close();
      const seen = Date.now();
      await waitFor('the released transport is offered to alice without reloading', async () => (await alice.locator('#request-pick option').evaluateAll(list => list.map(o => o.value))).some(v => v.endsWith(' ' + released)), 40000, 250);
      console.log('  appeared in TD ' + Math.round((Date.now() - seen) / 100) / 10 + ' s after the release');
    });

    await flow('Requester asks to move the imported transport on to PRD on a phone', async () => {
      await waitFor('the transport waits for PRD', async () => (await alicePhone.locator('#request-pick option').evaluateAll(list => list.map(o => o.value))).includes(prdRoute.id + ' ' + t1), 30000);
      await pick(alicePhone, prdRoute.id, t1);
      assert.equal(await alicePhone.locator('#request-where').textContent(), 'Moves into ' + prdRoute.to + ' (' + prdRoute.from + ' → ' + prdRoute.to + ') after approval.');
      await type(alicePhone.locator('#request [name=reason]'), 'Tested in QAS, ready for production');
      await tap(alicePhone.locator('#request-send'));
      await text(alicePhone, '#request-status', t1 + ' sent for approval.');
      ids.prd = (await api(alice, '/api/dev')).body.requests.find(r => r.transportId === t1 && r.route.to === prdRoute.to).id;
    });

    // Wait for an automatic run to pass so the administrator's Import now has a quiet window (runs every 30 s here).
    const lastRun = (await api(admin, '/api/dev')).body.importPlan.nextRunAt;
    await waitFor('an automatic import run passed', async () => (await api(admin, '/api/dev')).body.importPlan.nextRunAt !== lastRun, 40000);

    await flow('Approver approves the move to PRD by email reply', async () => {
      const mail = await waitFor('approval email for PRD', async () => mailTo(approverEmail, m => m.subject?.includes(t1) && m.text?.includes(prdRoute.from + ' → ' + prdRoute.to) && /\[Ref TD-REPLY-/.test(m.subject))[0], 30000);
      assert.equal(await incoming('Re: ' + mail.subject, approverEmail, 'Approve'), 202);
      await text(alice, '#request-' + ids.prd + ' .status', 'Approved — imports automatically at', 20000);
      await waitFor('the approver is told the approval was recorded', async () => mailTo(approverEmail, m => m.subject === 'Transport Desk: you approved ' + t1)[0], 20000);
    });

    await flow('Administrator sees what the next import run will do and imports now after an in-page confirmation', async () => {
      await tap(admin.locator('#show-work'));
      await plainWords(admin, 'Administrator home');
      assert.equal(await admin.locator('#new-request').isVisible(), false, 'no requester panel for an administrator without an SAP user');
      await text(admin, '#plan-text', 'Next import run at', 20000);
      assert((await admin.locator('#plan-text').textContent()).includes(t1 + ' into ' + prdRoute.to), 'the plan names the transport and the target');
      await shot(admin, '06-admin-dashboard', 'Administrator (iPad): next import run and what it imports, Import now, five tiles in plain words, all requests, queues and history.');
      await tap(admin.locator('#worker'));
      const confirmText = await admin.locator('#import-confirm-list p').first().textContent();
      assert.equal(confirmText, 'Import ' + t1 + ' into ' + prdRoute.to + ' now, in this order?');
      await shot(admin, '07-admin-import-confirm', 'Import now asks on the page, naming each transport and the target; Cancel imports nothing.');
      await tap(admin.getByRole('button', {name: 'Import into ' + prdRoute.to}));
      await text(admin, '#worker-status', t1 + ' · Imported into ' + prdRoute.to + ' (return code 0: success)', 60000);
      const attempt = (await api(admin, '/api/dev')).body.attempts.find(a => a.requestId === ids.prd);
      assert.equal(attempt.trigger, 'Import now by administrator');
      await text(alice, '#request-' + ids.prd + ' .status', 'Imported into ' + prdRoute.to + ' (return code 0: success)', 20000);
      await text(pat, '#request-' + ids.prd + ' .status', 'Imported into ' + prdRoute.to + ' (return code 0: success)', 20000);
      await waitFor('the approver gets the import result by email', async () => mailTo(approverEmail, m => m.subject === 'Transport Desk: ' + t1 + ' — result' && String(m.text).includes(prdRoute.to))[0], 30000);
    });

    await flow('Administrator watches the dashboard and the import history', async () => {
      const tiles = Object.fromEntries(await admin.locator('#overview .tile').evaluateAll(list => list.map(t => [t.querySelector('.tile-label').textContent, t.querySelector('.tile-value').textContent + ' · ' + t.querySelector('.tile-text').textContent])));
      assert.equal(tiles['Imported today'], '2 · 2 transports imported today.', JSON.stringify(tiles));
      assert(tiles['SAP systems'].startsWith('OK · All 3 systems answer.'), JSON.stringify(tiles));
      assert(tiles['Waiting for approval'].startsWith('0 · Nothing is waiting'), JSON.stringify(tiles));
      const history = admin.locator('#history article').filter({hasText: t1 + ' · Imported into ' + prdRoute.to}).first();
      await tap(history.locator('summary'));
      assert((await history.locator('ol li').count()) > 0, 'the import log is shown');
      await tap(history.getByRole('button', {name: 'Read the SAP import log'}));
      await history.locator('pre.host-log').waitFor({state: 'visible', timeout: 20000});
      await shot(admin, '08-admin-history', 'Import history: each import with its plain result, how it started and the SAP import log one tap away.');
    });

    await flow('Administrator opens transport management and sees what a transport changes', async () => {
      await tap(admin.locator('#show-transports'));
      await choose(admin.locator('#transport-assignment-form [name=transportId]'), t1);
      await text(admin, '#transport-metadata', 'ZTD_EVERYDAY_SHARED', 20000);
      await shot(admin, '09-admin-management', 'Transport management: one page, no inner scroll boxes; the chosen transport\'s objects and tasks.');
    });

    await flow('Administrator downloads the Excel and CSV reports', async () => {
      await tap(admin.locator('#show-reports'));
      await text(admin, '#report-summary', 'matching records', 20000);
      for (const [button, check] of [['#report-excel', bytes => bytes.subarray(0, 2).toString() === 'PK'], ['#report-csv', bytes => bytes.toString().includes(t1) && bytes.toString().includes(t2)]]) {
        const download = admin.waitForEvent('download');
        await tap(admin.locator(button));
        const file = await (await download).path();
        assert(check(fs.readFileSync(file)), button + ' file content');
        await text(admin, button + ' + .inline-action-feedback', 'Download started.');
      }
      await shot(admin, '10-admin-reports', 'Reports: search and status first, other filters folded away, Excel and CSV one tap each.');
    });

    // ---- No jello: on every screen, scroll through several refresh cycles; nothing moves or is rebuilt, nothing
    // is wider than the screen ----
    console.log('No jello: scrolling through refresh cycles on every screen at iPad, phone and desktop sizes');
    const probe = page => page.evaluate(() => {
      const visible = [...document.querySelectorAll('main h2, main h3, main button, main label, main .record, main .tile, main p, main li')]
        .filter(element => { const box = element.getBoundingClientRect(); return element.getClientRects().length && box.bottom > 0 && box.top < innerHeight; });
      window.__probe = visible.map(element => [element, element.getBoundingClientRect().top, element.getBoundingClientRect().left]);
      window.__sections = () => [...document.querySelectorAll('#work-view > *, #work-view section, #work-view .tile, #plan-text, #worker-status')].filter(e => e.getClientRects().length).map(e => (e.id || e.className) + ':' + Math.round(e.getBoundingClientRect().height) + (e.matches('.tile, #plan-text, #worker-status') ? ' ' + e.textContent.slice(0, 80) : ''));
      return {count: visible.length, y: scrollY, refreshes: window.tdLive?.refreshes || 0, sections: window.__sections()};
    });
    const moved = page => page.evaluate(() => {
      const out = [];
      for (const [element, top, left] of window.__probe) {
        if (!element.isConnected) { out.push('rebuilt: ' + element.tagName + ' ' + (element.textContent || '').trim().slice(0, 40)); continue; }
        const box = element.getBoundingClientRect();
        if (Math.abs(box.top - top) > 1 || Math.abs(box.left - left) > 1) out.push('moved ' + Math.round(box.top - top) + ' px: ' + element.tagName + ' ' + (element.textContent || '').trim().slice(0, 40));
      }
      if (out.length) out.push('sections: ' + [...document.querySelectorAll('#work-view section, #work-view .tiles')].filter(e => e.getClientRects().length).map(e => (e.id || e.className) + '@' + Math.round(e.getBoundingClientRect().top) + '+' + Math.round(e.getBoundingClientRect().height)).join(', '));
      // overflow-x: clip hides a too-wide element instead of widening the page, so look for cut-off elements too.
      for (const element of document.querySelectorAll('main *')) if (element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 1 && !element.closest('.report-scroll')) out.push('cut off on the right: ' + element.tagName + (element.id ? '#' + element.id : '') + ' ' + (element.textContent || '').trim().slice(0, 30));
      if (document.documentElement.scrollWidth > innerWidth) out.push('page is ' + document.documentElement.scrollWidth + ' px wide in a ' + innerWidth + ' px window');
      return [...new Set(out)].slice(-9);
    });
    const noJello = async (page, label, refreshes) => {
      await page.evaluate(() => { if (window.tdLive) window.tdLive.active = 1500; });
      const height = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      for (let cycle = 0; cycle < 3; cycle++) {
        const y = Math.round(height * (cycle + 1) / 4);
        await page.evaluate(y => window.scrollTo(0, y), y);
        await sleep(100);
        const before = await probe(page);
        await page.evaluate(() => { if (window.tdLive) window.tdLive.shifted = 0; });
        if (refreshes) await waitFor(label + ': a refresh while scrolled', async () => (await page.evaluate(() => window.tdLive.refreshes)) >= before.refreshes + 1, 15000, 200);
        else await sleep(2500);
        const after = await page.evaluate(() => scrollY), kept = await page.evaluate(() => window.tdLive?.shifted || 0);
        // Only one scroll change is allowed: TD's own, when something above the screen changed size, so that what is
        // on the screen stays exactly where it was (checked below, element by element).
        if (kept) { const now = await page.evaluate(() => window.__sections()); console.log('  ' + label + ': something above the screen changed size by ' + Math.round(kept) + ' px; what is on screen stayed in place. Changed: ' + JSON.stringify([before.sections.filter(x => !now.includes(x)), now.filter(x => !before.sections.includes(x))])); }
        assert(Math.abs(after - before.y - kept) <= 1, label + ': the scroll position jumped from ' + before.y + ' to ' + after + ' ' + JSON.stringify(await page.evaluate(() => window.tdLive.kept)) + ' ' + JSON.stringify(before.sections) + ' -> ' + JSON.stringify(await page.evaluate(() => window.__sections())));
        assert.deepEqual(await moved(page), [], label + ' (cycle ' + (cycle + 1) + ')');
        assert(before.count > 0, label + ': something is on screen');
      }
      await page.evaluate(() => { if (window.tdLive) window.tdLive.active = 5000; });
    };
    const sizes = [['iPad portrait', 810, 1080], ['iPad portrait 768', 768, 1024], ['phone', 390, 844], ['desktop', 1280, 800]];
    const screens = [
      ['requester home', alice, null, true], ['approver home', pat, null, true], ['administrator home', admin, '#show-work', true],
      ['reports', admin, '#show-reports', false], ['transport management', admin, '#show-transports', false],
      ['configure access', admin, '#show-admin', false], ['email setup', admin, '#show-email', false]];
    for (const [name, page, nav, refreshes] of screens) {
      if (nav) { await page.locator(nav).tap(); await sleep(1500); }
      for (const [size, width, height] of sizes) {
        await page.setViewportSize({width, height}); await sleep(300);
        await noJello(page, name + ' on ' + size, refreshes);
      }
      await page.setViewportSize(page === pat ? {width: 390, height: 844} : {width: 810, height: 1080});
    }
    console.log('The largest text size (A++) fits every everyday screen at iPad, phone and desktop sizes');
    for (const [name, page, nav] of [['requester home', alice, null], ['approver home', pat, null], ['administrator home', admin, '#show-work'], ['reports', admin, '#show-reports'], ['transport management', admin, '#show-transports']]) {
      if (nav) { await page.locator(nav).tap(); await sleep(1000); }
      await page.evaluate(() => { document.documentElement.dataset.text = 'extra'; });
      for (const [size, width, height] of sizes) {
        await page.setViewportSize({width, height}); await sleep(200);
        const wide = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth, [...document.querySelectorAll('main *')].filter(e => e.getClientRects().length && e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.report-scroll')).map(e => e.tagName + (e.id ? '#' + e.id : '')).slice(0, 5)]);
        assert(wide[0] <= wide[1] && !wide[2].length, name + ' with A++ on ' + size + ': ' + JSON.stringify(wide));
      }
      await page.evaluate(() => { document.documentElement.dataset.text = 'large'; });
      await page.setViewportSize(page === pat ? {width: 390, height: 844} : {width: 810, height: 1080});
    }
    await admin.locator('#show-work').tap();
    console.log('No jello while new data arrives above what the approver is reading on a phone');
    // Scroll into the middle of the requests list: the new request is added above what is read (in My Approvals
    // and at the top of the list), so nothing on screen may move.
    await pat.evaluate(() => window.scrollTo(0, document.querySelectorAll('#requests .record')[1].getBoundingClientRect().top + scrollY - 10));
    await sleep(1500);
    const anchor = await pat.evaluate(() => { const items = [...document.querySelectorAll('#work-view .record')].filter(e => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().top < innerHeight); window.__anchor = items[0]; return items[0] ? [items[0].id, items[0].getBoundingClientRect().top, document.querySelector('#review-panel').getBoundingClientRect().bottom] : null; });
    assert(anchor && anchor[0].startsWith('request-') && anchor[2] < 0, 'a request is on screen and My Approvals is above it: ' + JSON.stringify(anchor));
    await pick(alice, devRoute.id, released);
    await type(alice.locator('#request [name=reason]'), 'Release check');
    await tap(alice.locator('#request-send'));
    await text(alice, '#request-status', released + ' sent for approval.');
    await waitFor('the new request reaches My Approvals', async () => (await pat.locator('#inbox .review').count()) >= 1 && (await pat.locator('#inbox').innerText()).includes(released), 20000);
    const anchorTop = await pat.evaluate(() => window.__anchor.getBoundingClientRect().top);
    assert(Math.abs(anchorTop - anchor[1]) <= 2, 'what the approver reads stays in place (' + anchor[1] + ' -> ' + anchorTop + ') ' + JSON.stringify(await pat.evaluate(() => window.tdLive.kept)));
    await pat.setViewportSize({width: 810, height: 1080});
    await pat.evaluate(() => window.scrollTo(0, 0));
    await shot(pat, '04-approver-ipad', 'My Approvals (iPad): the new request with Approve and Deny; the decided one keeps its result.');
    await alice.evaluate(() => window.scrollTo(0, 0));
    await shot(alice, '03-requester-released', 'Requester (iPad): a transport released in SAP a moment ago is offered without reloading.');

    for (const [name, page] of [['requester', alicePhone]]) { await page.reload(); await page.locator('#requests-panel').waitFor({state: 'visible'}); await plainWords(page, name + ' after reload'); }

    await flow('Requester changes her password on a phone and sees what she types', async () => {
      const newPassword = 'Harbor!Maple-57-Lab', view = alicePhone.locator('#password-view');
      await tap(alicePhone.locator('#show-password'));
      const current = view.locator('[name=currentPassword]'), fresh = view.locator('[name=password]'), confirm = view.locator('[name=confirmPassword]');
      assert(await current.evaluate(input => document.activeElement === input), 'the current password field is ready for typing');
      assert.equal(await view.locator('.reveal-toggle').count(), 3, 'each of the three password fields has an eye');
      await type(current, 'Wrong-Password-000');
      await type(fresh, newPassword);
      await tap(view.locator('[name=password] + .reveal-toggle'));
      assert.equal(await fresh.getAttribute('type'), 'text', 'the new password shows');
      assert.equal(await fresh.inputValue(), newPassword, 'exactly as typed');
      await type(confirm, newPassword);
      await shot(alicePhone, '11-change-password-phone', 'Change password (phone): an eye in each field shows what was typed; the result stays next to the button.');
      await tap(alicePhone.locator('#password-save'));
      await text(alicePhone, '#password-status', 'The current password is incorrect.');
      assert.equal(await fresh.inputValue(), newPassword, 'a wrong current password keeps the new password typed');
      assert.equal(await fresh.getAttribute('type'), 'password', 'a sent password is hidden again');
      await type(current, alicePassword);
      await tap(alicePhone.locator('#password-save'));
      await text(alicePhone, '#sign-in', 'Password changed. Sign in with your new password.', 20000);
      assert.equal((await api(admin, '/api/setup')).body.operational, true, 'changing a password does not lock operations');
      await type(alicePhone.locator('#demo-sign-in [name=user]'), 'alice');
      await type(alicePhone.locator('#demo-sign-in [name=password]'), newPassword);
      await tap(alicePhone.locator('#demo-sign-in button:not(.reveal-toggle)'));
      await alicePhone.locator('#requests-panel').waitFor({state: 'visible', timeout: 30000});
      await plainWords(alicePhone, 'Requester home after the password change');
    });
    assert.deepEqual(errors, [], 'no script errors and no browser dialogs');
    fs.mkdirSync(early, {recursive: true});
    // One caption list for Willy: the setup wizard's lines (test-wizard-ipad) stay, the everyday lines are replaced.
    const captionFile = path.join(early, 'captions.txt');
    const wizardLines = fs.existsSync(captionFile) ? fs.readFileSync(captionFile, 'utf8').split('\n').filter(line => line && !line.startsWith('everyday-')) : [];
    fs.writeFileSync(captionFile, [...wizardLines, ...captions.sort()].join('\n') + '\n');
    fs.rmSync(path.join(early, 'captions-everyday.txt'), {force: true});
    fs.writeFileSync(path.join('test-results', 'everyday-counts.json'), JSON.stringify({engine: engineName, flows}, null, 1));
    console.log('Taps and time per flow (' + engineName + ', touch; automation, no thinking time):');
    for (const item of flows) console.log('  ' + item.name + ': ' + item.taps + ' taps, ' + item.fields + ' fields typed, ' + item.seconds + ' s');
    console.log('Screenshots: ' + early + ' (' + captions.length + ' everyday, captions.txt)');
    console.log('PASS everyday screens on an iPad and a phone');
  } catch (failure) {
    if (browser) for (const context of browser.contexts()) for (const page of context.pages()) {
      console.error('Messages on screen:', await page.locator('.feedback:not(:empty), .inline-action-feedback, #message').allTextContents().catch(() => []));
      await page.screenshot({path: path.join('test-results', 'everyday-failure-' + context.pages().indexOf(page) + '-' + browser.contexts().indexOf(context) + '.png'), fullPage: true}).catch(() => {});
    }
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
