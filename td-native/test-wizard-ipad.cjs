// First start and setup on an iPad (0.5.6 redesign): the lab is set up through the same company screens as a real
// company (no lab button, no lab values on screen), from the first start to "Start using Transport Desk", counted
// (screens, fields typed, taps, time) against the 0.5.5 wizard. Then: each screen fits one iPad portrait screen,
// the set-password link of a new local person, setup reopened without locking, a real decision pausing operations
// and its one confirmation, wrong values with plain messages that keep the entries, mailbox detection, a failed
// check first, and iPad screenshots of every screen (test-results/early-look, not committed).
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const {startLab, browserEngine, fitsEverySize, noLabValues, sleep, gatewayToken, labPassword} = require('./test-lab.cjs');

const origin = 'https://127.0.0.1:19765', serverUrl = 'https://127.0.0.1:19766', smtpPort = 19465;
const adminPassword = 'Zebra!River-83-Lab', mailAddress = 'td-lab@example.test', approverEmail = 'willy.approver@example.test';
const smtpUser = 'td-lab', smtpSecret = 'Right-Mailbox-Password-1', alicePassword = 'River-Sets-Her-Own-77';
const early = path.resolve('test-results', 'early-look');

// The 0.5.5 wizard for the same setup (DEV/100 -> QAS/200 -> PRD/300, one requester, one email approver, a mail
// gateway mailbox), counted from its screens and the steps test-e2e-live.cjs took through it. One entry per screen;
// fields are text fields typed; taps are buttons, checkboxes, links and list choices (a list choice is two taps).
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
  let lab, browser; const errors = [], captions = [];
  try {
    console.log('First start and setup on an iPad: the lab through the company screens, from the first start to Start using Transport Desk');
    for (const file of fs.existsSync(early) ? fs.readdirSync(early) : []) if (/^\d\d-/.test(file)) fs.rmSync(path.join(early, file)); // this test's own screenshots
    lab = await startLab({name: 'wizard', origin, serverUrl, smtpPort, mailAddress, smtpSecret});
    const engine = await browserEngine();
    browser = engine.browser;
    console.log('Browser: ' + engine.engineName);
    const ipad = engine.ipad;
    const context = await browser.newContext(ipad);
    const page = await context.newPage();
    page.on('pageerror', failure => errors.push(failure.message));
    page.on('dialog', dialog => { errors.push('A browser dialog appeared: ' + dialog.message()); dialog.dismiss(); });
    const api = (route, data) => page.evaluate(async ({route, data}) => { const r = await fetch(route, {method: data === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}); return {status: r.status, body: await r.json()}; }, {route, data});

    // ---- Counting helpers: every tap and typed field goes through these; a tap must work the first time ----
    const count = {taps: 0, fields: 0, screens: new Set()};
    const tap = async (locator, what) => { await locator.waitFor({state: 'visible', timeout: 15000}); await locator.tap({timeout: 5000}); count.taps++; if (what) console.log('  tap: ' + what); };
    const type = async (locator, text) => { await locator.waitFor({state: 'visible'}); await locator.tap(); await locator.press('ControlOrMeta+a'); await page.keyboard.type(text); count.fields++; };
    const choose = async (locator, value) => { await locator.selectOption(value); count.taps += 2; };
    const screen = async title => { await page.locator('#setup-title').getByText(title, {exact: true}).waitFor({timeout: 30000}); count.screens.add(title); };
    const status = (selector, text, timeout = 60000) => page.locator(selector).getByText(text, {exact: false}).waitFor({timeout, state: 'visible'});
    const shot = async (name, caption) => {
      fs.mkdirSync(early, {recursive: true});
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.screenshot({path: path.join(early, name + '.png'), fullPage: true, animations: 'disabled'});
      captions.push(name + '.png: ' + caption);
    };
    const checkScreen = async (label, {labFree = false} = {}) => {
      if (labFree) await noLabValues(page, label);
      await fitsEverySize(page, label, ipad.viewport);
    };

    console.log('First start is one screen: licence key, administrator setup key, SAP login name, email, one password');
    await page.goto(origin);
    await page.locator('#first-start').waitFor({state: 'visible'});
    const fields = await page.locator('#first-start-form input').evaluateAll(inputs => inputs.filter(input => input.getClientRects().length).map(input => input.name));
    assert.deepEqual(fields, ['licenseKey', 'setupKey', 'login', 'email', 'password'], 'one screen with one password field (no confirmation field)');
    assert(await page.locator('#first-start-form [name=password] + .reveal-toggle').isVisible(), 'the password has an eye');
    await checkScreen('First start', {labFree: true});
    await shot('01-first-start', 'First start: the two keys, your SAP login name (your user ID), email and one password, on one screen.');
    console.log('A wrong administrator key gives a plain message, keeps the entries and activates nothing');
    const first = page.locator('#first-start-form');
    await first.locator('[name=licenseKey]').fill(lab.keys.license);
    await first.locator('[name=setupKey]').fill(lab.keys.admin.slice(0, -4) + 'AAAA');
    await first.locator('[name=login]').fill('wrosales');
    await first.locator('[name=email]').fill('admin@example.test');
    await first.locator('[name=password]').fill(adminPassword);
    await page.locator('#first-start-save').tap();
    await status('#first-start-status', 'not signed by the trusted TD Owner');
    assert.equal(await first.locator('[name=login]').inputValue(), 'wrosales', 'entries kept');
    assert.equal((await api('/api/session')).body.licensing.activated, false, 'nothing is activated by a failed first start');
    await first.locator('[name=setupKey]').fill(lab.keys.admin);
    await page.locator('#first-start-save').tap();
    await page.locator('#setup-title').getByText('Connect to SAP', {exact: true}).waitFor({timeout: 30000});
    const created = (await api('/api/session')).body.user;
    assert.equal(created.id, 'WROSALES', 'the SAP login name is the user ID');
    assert(created.admin, 'the first person is the administrator');
    await page.locator('#avatar').tap(); await page.locator('#sign-out').tap();
    await page.locator('#sign-in').waitFor({state: 'visible'});
    await checkScreen('Sign in', {labFree: true});
    await shot('02-sign-in', 'Sign in without company sign-in: SAP login name and password.');

    // ---- The measured run ----
    const started = Date.now();
    await type(page.locator('#local-sign-in [name=user]'), 'wrosales');
    await type(page.locator('#local-sign-in [name=password]'), adminPassword);
    await tap(page.locator('#sign-in-button'), 'Sign in (the user ID in any case)');

    console.log('Step 1 Connect to SAP: the company form; Save and test logs on and finds every system and route');
    await screen('Connect to SAP');
    assert.equal(await page.locator('#steps li').count(), 4, 'four steps');
    assert.equal(await page.locator('#menu').isVisible(), false, 'no menu before the first setup is finished');
    await checkScreen('Connect to SAP', {labFree: true});
    await shot('03-connect', 'Step 1 Connect to SAP: the RFC user\'s values from SAP Basis; port and SNC folded under More settings.');
    const sap = page.locator('#sap-form');
    for (const [name, value] of [['sid', 'DEV'], ['client', '100'], ['sysnr', '00'], ['host', '127.0.0.1'], ['user', 'TDLAB'], ['password', labPassword]]) await type(sap.locator('[name=' + name + ']'), value);
    await tap(page.locator('#sap-save'), 'Save and test');
    await page.locator('#route-review').waitFor({state: 'visible', timeout: 60000});
    assert.equal(await page.locator('#systems-line').textContent(), '✓ DEV/100 · QAS/200 answer', 'QAS is found by itself');
    assert((await page.locator('#review-systems').textContent()).includes('Enter the client of PRD'), 'SAP does not tell the client of PRD: it is asked, nothing else');
    const routeRows = await page.locator('#review-routes > .row').evaluateAll(rows => rows.map(row => [row.querySelector('b').textContent, row.querySelector('input[name$=":use"]').checked, row.querySelector('input[name$=":production"]').checked, row.querySelector('summary').textContent]));
    assert.deepEqual(routeRows, [['DEV/100 → QAS/200', true, false, 'Approval needed'], ['QAS/200 → PRD', true, true, 'Approval needed · production protection']], 'every route ticked; production protection only into the last system: ' + JSON.stringify(routeRows));
    assert(await page.locator('#sap-done').isVisible() && !await sap.isVisible(), 'the connection folds into one line');
    assert.equal((await api('/api/admin/sap-setup')).body.password, undefined, 'the SAP password is never sent to the browser');
    await checkScreen('Route review');
    await shot('04-routes', 'Step 1 after Save and test: the connection folds to one line; every route ticked; production protection only into production.');
    await type(page.locator('#review-systems input[name="PRD:client"]'), '300');
    await tap(page.locator('#routes-confirm'), 'Confirm routes');

    console.log('Step 2 People: requester ALICE (SAP login name) and an email-only approver');
    await screen('People');
    await noLabValues(page, 'People (empty)');
    assert.equal(await page.locator('#signin-choice [aria-checked=true]').textContent(), 'Local password', 'local sign-in until company sign-in is set up');
    const add = page.locator('#add-person');
    await type(add.locator('[name=login]'), 'ALICE');
    await type(add.locator('[name=second]'), 'alice@example.test');
    await tap(page.locator('#add-person-button'), 'Add person (requester)');
    await status('#add-person-status', 'TD emails a link to set the password.');
    await choose(add.locator('[name=role]'), 'approver-email');
    assert.equal(await page.locator('#add-second').isVisible(), false, 'an email-only approver needs only an email address');
    await type(add.locator('[name=login]'), approverEmail);
    await tap(page.locator('#add-person-button'), 'Add person (approver, email only)');
    await status('#add-person-status', 'Added ' + approverEmail);
    const peopleRows = await page.locator('#people-rows > .row').allInnerTexts();
    assert(peopleRows.some(text => text.includes('ALICE') && text.includes('alice@example.test') && text.includes('✓')), 'ALICE is listed with email and role: ' + peopleRows.join(' | '));
    assert(peopleRows.some(text => text.includes(approverEmail) && text.includes('Email only') && text.includes('✓')), 'the approver is email only: ' + peopleRows.join(' | '));
    await checkScreen('People');
    await shot('05-people', 'Step 2 People (local password): the user ID is the SAP login name; each new person gets a link to set a password; the approver needs only an email.');
    await tap(page.locator('#people-continue'), 'Continue');

    console.log('Step 3 Email: a company address shows the mail server fields; Save sends a test email and waits for it');
    await screen('Email');
    await noLabValues(page, 'Email (empty)');
    const mail = page.locator('#mail-form');
    await type(mail.locator('[name=address]'), mailAddress);
    assert.equal(await page.locator('#mail-kind [aria-checked=true]').textContent(), 'Other mail server', 'a company domain offers Microsoft 365, Google Workspace or another mail server');
    await type(mail.locator('[name=smtpHost]'), '127.0.0.1');
    await type(mail.locator('[name=smtpPort]'), String(smtpPort));
    await tap(mail.locator('[name=smtpSecure]'), 'TLS from the start');
    await type(mail.locator('[name=smtpUser]'), smtpUser);
    await type(mail.locator('[name=smtpPassword]'), smtpSecret);
    await choose(mail.locator('[name=receive]'), 'gateway');
    await type(mail.locator('[name=gatewayToken]'), gatewayToken);
    await checkScreen('Email (mail server)');
    await shot('06-email-server', 'Step 3 Email: a company address shows only the mail server fields; one button saves and sends a test email.');
    await tap(page.locator('#mail-save'), 'Save and send test email');
    await status('#mail-status', '✓ Test email sent and received', 180000);

    console.log('Step 4 Finish: checks run by themselves; the test import is proposed; one authorization; Start');
    await screen('Finish');
    await status('#checks-line', '9 of 10 setup checks passed', 120000);
    assert.equal(await page.locator('#proof-id').textContent(), 'DEVK900101', 'TD proposes a released transport waiting in the first queue');
    assert.equal(await page.locator('#proof-authorization').textContent(), 'I authorize this test import of DEVK900101 into QAS/200 and PRD/300.');
    await checkScreen('Finish');
    await shot('07-finish-authorize', 'Step 4 Finish: the checks ran by themselves; one tick authorizes the test import along both routes in delivery order.');
    await tap(page.locator('#proof-confirm'), 'Authorize the test import');
    await status('#proof-status', 'Every route was proven', 240000);
    const lines = await page.locator('#proof-routes > .row').allInnerTexts();
    assert(lines[0].startsWith('DEV/100 → QAS/200') && lines[0].includes('Imported · Return code 0') && lines[1].startsWith('QAS/200 → PRD/300') && lines[1].includes('Imported · Return code 0'), 'each route proven in delivery order: ' + lines.join(' | '));
    await status('#checks-line', '✓ All 10 setup checks passed', 60000);
    assert(!await page.locator('#checks-passed').isVisible(), 'passed checks fold into one line');
    await checkScreen('Finish, all passed');
    await shot('08-finish-ready', 'Step 4 Finish: all ten checks passed (folded to one line), both routes imported with return code 0; one button starts.');
    await tap(page.locator('#setup-start'), 'Start using Transport Desk');
    await page.locator('#transports').waitFor({state: 'visible', timeout: 60000});
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    assert((await api('/api/setup')).body.operational, 'operations enabled');
    assert(await page.locator('#menu').isVisible(), 'the menu appears for the administrator');
    assert.deepEqual(await page.locator('#menu button').allTextContents(), ['Transports', 'Schedule', 'People', 'Reports', 'Backup & Restore', 'Setup']);
    const now = {screens: count.screens.size, fields: count.fields, taps: count.taps};
    console.log('Measured on ' + engine.engineName + ' (iPad gen 7, touch): ' + now.screens + ' screens, ' + now.fields + ' fields typed, ' + now.taps + ' taps, ' + seconds + ' s (automation, no thinking time)');
    console.log('0.5.5 for the same setup: ' + oldTotals.screens + ' screens, ' + oldTotals.fields + ' fields typed, ' + oldTotals.taps + ' taps (counted from its screens and test-e2e-live steps)');
    for (const [what, fieldCount, taps] of OLD) console.log('  0.5.5 ' + what + ': ' + fieldCount + ' fields, ' + taps + ' taps');
    console.log('  (Mailbox here is a company mail server with a login and a gateway: 6 fields. A Gmail or iCloud mailbox needs 2: address and app password.)');
    assert(now.screens <= 4 && now.screens * 2 <= oldTotals.screens, 'far fewer screens');
    assert(now.fields * 2 <= oldTotals.fields, 'far fewer fields typed');
    assert(now.taps * 3 <= oldTotals.taps, 'far fewer taps');
    fs.mkdirSync('test-results', {recursive: true});
    fs.writeFileSync(path.join('test-results', 'wizard-counts.json'), JSON.stringify({engine: engine.engineName, now: {...now, seconds}, old: oldTotals, oldDetail: OLD}, null, 1));
    await checkScreen('Approved transports (administrator)');
    await shot('09-menu-transports', 'Top menu for administrators: Transports · Schedule · People · Reports · Backup & Restore · Setup; the administrator lands on the approved transports.');

    await page.locator('#menu button[data-view=backup]').tap();
    await page.locator('#backup').waitFor({state: 'visible'});
    assert(await page.getByRole('button',{name:'Export Configuration',exact:true}).isVisible());
    assert(await page.getByRole('button',{name:'Export Complete Environment',exact:true}).isVisible());
    assert(await page.locator('#backup-confirm').isDisabled(), 'restore must be validated first');
    await page.locator('#menu button[data-view=transports]').tap();
    await page.locator('#transports').waitFor({state: 'visible'});
    console.log('PASS Backup & Restore opens from the administrator menu and offers both backup modes; Restore requires validation');

    console.log('The new local person gets a one-time, signed link and sets their own password');
    const linkMail = await lab.waitForMail('alice@example.test', message => message.subject === 'Transport Desk: set your password');
    const link = linkMail.text.match(/https:\/\/\S+\?set-password=\S+/)[0];
    assert(linkMail.text.includes('Your user ID is ALICE'), 'the email names the user ID');
    const alice = await (await browser.newContext(ipad)).newPage();
    alice.on('pageerror', failure => errors.push(failure.message));
    await alice.goto(link);
    await alice.locator('#set-password').waitFor({state: 'visible'});
    await fitsEverySize(alice, 'Set your password', ipad.viewport);
    await alice.locator('#set-password-form [name=password]').fill(alicePassword);
    await alice.screenshot({path: path.join(early, '10-set-password.png'), animations: 'disabled'}); captions.push('10-set-password.png: A new person sets their own password from the emailed one-time link.');
    await alice.locator('#set-password-save').tap();
    await alice.locator('#released').waitFor({state: 'visible', timeout: 30000});
    assert.equal(await alice.locator('#work-title').textContent(), 'Transports', 'ALICE is signed in on her transports');
    assert.equal(await alice.locator('#menu button[data-view=backup]').isVisible(), false, 'non-administrators cannot see Backup & Restore');
    await alice.goto(link);
    await alice.locator('#set-password-form [name=password]').fill('Another-Password-123');
    await alice.locator('#set-password-save').tap();
    await alice.locator('#set-password-status').getByText('expired or was already used').waitFor();
    await alice.context().close();

    console.log('Setup opened again from the menu: every step done, nothing locked by looking');
    await tap(page.locator('#menu button[data-view=setup]'));
    await page.locator('#setup').waitFor({state: 'visible'});
    assert.deepEqual(await page.locator('#steps li').evaluateAll(items => items.map(item => item.className)), ['done', 'done', 'done', 'cur'], 'the four steps are done');
    for (const index of [0, 1, 2, 3]) {
      await page.locator('#steps li').nth(index).locator('button').tap();
      await page.locator('#setup-title').getByText(['Connect to SAP', 'People', 'Email', 'Finish'][index], {exact: true}).waitFor();
      assert((await api('/api/setup')).body.operational, 'opening ' + (index + 1) + ' does not lock operations');
    }

    console.log('Adding a requester does not pause operations; adding an approver who approves in TD does, and one confirmation resumes');
    await page.locator('#menu button[data-view=people]').tap();
    await page.locator('#people').waitFor({state: 'visible'});
    await page.locator('#add-person-panel > summary').tap();
    await add.locator('[name=role]').selectOption('requester');
    await add.locator('[name=login]').fill('CAROL'); await add.locator('[name=second]').fill('carol@example.test');
    await page.locator('#add-person-button').tap();
    await status('#add-person-status', 'Added CAROL');
    assert((await api('/api/setup')).body.operational, 'a new requester does not pause operations');
    await add.locator('[name=role]').selectOption('approver-td');
    await add.locator('[name=login]').fill('ELENA'); await add.locator('[name=second]').fill('elena@example.test');
    await page.locator('#add-person-button').tap();
    await status('#add-person-status', 'Added ELENA');
    const elena = page.locator('#people-rows > .row', {hasText: 'ELENA'});
    assert.equal(await elena.getByLabel('Approves by').inputValue(), 'email', 'a new approver with a TD account approves by email until switched');
    await elena.getByLabel('Approves by').selectOption('td');
    assert.equal(await elena.getByLabel('Approves by').inputValue(), 'td');
    const paused = (await api('/api/setup')).body;
    assert(!paused.operational && paused.lockReason.includes('ELENA was added'), 'a new approver pauses operations and says why: ' + paused.lockReason);
    await page.locator('#banner').getByText('Operations are paused because the setup changed').waitFor();
    await checkScreen('People with the approver switch');
    await shot('11-people-switch', 'People: an approver with a TD account has one switch, Email or In TD; a saved change pauses operations and says so.');
    await page.locator('#banner-action').tap();
    await page.locator('#setup-title').getByText('Finish', {exact: true}).waitFor();
    await status('#checks-line', '✓ All 10 setup checks passed', 120000);
    assert((await page.locator('#change-summary').textContent()).includes('ELENA was added'), 'Finish names the change');
    assert((await page.locator('#proof-status').textContent()).includes('Every route was proven'), 'the routes are not imported again for a change of people');
    assert.equal(await page.locator('#setup-start').textContent(), 'Confirm changes and resume');
    await shot('12-confirm-change', 'After a saved change: Finish names what changed, re-runs only the checks (no new test import) and asks for one confirmation.');
    await page.locator('#setup-start').tap();
    await page.locator('#transports').waitFor({state: 'visible', timeout: 60000});
    assert((await api('/api/setup')).body.operational, 'one confirmation resumes operations');

    console.log('A wrong SAP password gives a plain message next to the button and keeps the entries');
    await page.locator('#menu button[data-view=setup]').tap();
    await page.locator('#steps li').nth(0).locator('button').tap();
    await screen('Connect to SAP');
    await page.locator('#sap-change').tap();
    await sap.locator('[name=password]').tap(); await page.keyboard.type('Wrong-Lab-Password-1');
    await page.locator('#sap-save').tap(); // right after typing: the first tap must work
    await status('#sap-status', 'Logon failed for user TDLAB on DEV/100: wrong password or user locked.');
    assert(!(await page.locator('#sap-status').textContent()).includes('Wrong-Lab-Password-1'), 'the password is never shown');
    assert.deepEqual(await sap.evaluate(form => ['sid', 'host', 'sysnr', 'client', 'user', 'password'].map(name => form.elements[name].value)), ['DEV', '127.0.0.1', '00', '100', 'TDLAB', 'Wrong-Lab-Password-1'], 'every entry kept, the password too');
    await shot('13-connect-wrong-password', 'Connect to SAP: a wrong password says so plainly next to the button; everything typed stays.');
    await sap.locator('[name=password]').fill(labPassword);
    await page.locator('#sap-save').tap();
    await page.locator('#route-review').waitFor({state: 'visible', timeout: 60000});
    assert.equal(await page.locator('#systems-line').textContent(), '✓ DEV/100 · QAS/200 · PRD/300 answer', 'saved addresses are used: every system answers');
    await page.locator('#routes-confirm').tap();
    await screen('People');
    assert((await api('/api/setup')).body.operational, 'saving the same SAP connection again does not pause operations');

    console.log('A wrong mailbox password gives a plain message and keeps the entries');
    await page.locator('#steps li').nth(2).locator('button').tap();
    await screen('Email');
    assert.equal(await mail.locator('[name=address]').inputValue(), mailAddress, 'the saved mailbox is shown');
    await mail.locator('[name=smtpPassword]').tap(); await page.keyboard.type('Wrong-Mailbox-Password');
    await mail.locator('[name=gatewayToken]').tap(); await page.keyboard.type(gatewayToken);
    await page.locator('#mail-save').tap();
    await status('#mail-status', 'The mail server 127.0.0.1 refused the sign-in. Check the email address and the password.');
    assert.equal(await mail.locator('[name=smtpPassword]').inputValue(), 'Wrong-Mailbox-Password', 'the mailbox password stays until it is saved successfully');
    await mail.locator('[name=smtpPassword]').fill(smtpSecret);
    await page.locator('#mail-save').tap();
    await status('#mail-status', '✓ Test email sent and received', 180000);
    await screen('Finish');
    await status('#checks-line', '✓ All 10 setup checks passed', 120000);
    assert((await page.locator('#proof-status').textContent()).includes('Every route was proven'), 'a new mailbox password does not repeat the test import');

    console.log('Email detects Gmail, iCloud, Outlook.com and Yahoo from the address and links to the app-password page');
    await page.locator('#steps li').nth(2).locator('button').tap();
    await screen('Email');
    const address = mail.locator('[name=address]');
    for (const [typed, label, href] of [['transport.desk@gmail.com', 'Gmail app password', 'https://myaccount.google.com/apppasswords'], ['transport.desk@icloud.com', 'iCloud app-specific password', 'https://support.apple.com/102654'],
      ['transport.desk@outlook.com', 'Outlook.com app password', 'microsoft.com'], ['transport.desk@yahoo.com', 'Yahoo app password', 'yahoo.com']]) {
      await address.fill(''); await address.tap(); await page.keyboard.type(typed);
      assert.equal(await page.locator('#mail-app-label').textContent(), label);
      assert(await page.locator('#mail-app-password').isVisible() && !await page.locator('#mail-server').isVisible(), 'only the app password is asked for ' + typed);
      assert((await page.locator('#mail-found a').getAttribute('href')).includes(href), 'link for ' + typed);
      if (typed.includes('gmail')) { await page.locator('#mail-app-password input').fill('abcdabcdabcdabcd'); await checkScreen('Email (Gmail)'); await shot('14-email-gmail', 'Email: a Gmail address asks only for an app password, with a link to where it is made.'); await page.locator('#mail-app-password input').fill(''); }
    }
    await address.fill(''); await address.tap(); await page.keyboard.type('transport.desk@company.com');
    await page.locator('#mail-kind button', {hasText: 'Microsoft 365'}).tap();
    assert.equal(await page.locator('#mail-save').textContent(), 'Sign in with Microsoft', 'Microsoft 365 uses the Microsoft sign-in');
    await shot('15-email-microsoft', 'Email: for a company mailbox on Microsoft 365, one Sign in with Microsoft.');
    await address.fill(''); await address.tap(); await page.keyboard.type(mailAddress);
    await page.locator('#steps li').nth(3).locator('button').tap();
    await screen('Finish');
    await status('#checks-line', '✓ All 10 setup checks passed', 120000);

    console.log('A failed check comes first, says what to do and jumps to the right step');
    await lab.stopSimulator();
    await page.locator('#steps li').nth(2).locator('button').tap(); await screen('Email');
    await page.locator('#steps li').nth(3).locator('button').tap(); await screen('Finish');
    await status('#checks-line', 'need attention', 120000);
    const firstFailed = await page.locator('#checks-failed li').first().textContent();
    assert(firstFailed.includes('Backend connection') && firstFailed.includes('Cannot reach SAP system DEV at 127.0.0.1:3300'), 'the failed check comes first in plain words: ' + firstFailed);
    await checkScreen('Finish with a failed check');
    await shot('16-finish-failed-check', 'Finish: a failed check comes first, in plain words, with a button to the step that fixes it.');
    await lab.startSimulator();
    await page.locator('#checks-failed li').first().getByRole('button', {name: 'Go to Connect to SAP'}).tap();
    await screen('Connect to SAP');
    await page.locator('#steps li').nth(3).locator('button').tap();
    await screen('Finish');
    await status('#checks-line', '✓ All 10 setup checks passed', 120000);
    assert.deepEqual(errors, [], 'no script errors on the page');
    // One caption list for Willy: the everyday screens' lines (test-everyday-ipad) stay, the setup lines are replaced.
    const captionFile = path.join(early, 'captions.txt');
    const everydayLines = fs.existsSync(captionFile) ? fs.readFileSync(captionFile, 'utf8').split('\n').filter(line => /^(everyday|onboarding)-/.test(line)) : [];
    fs.writeFileSync(captionFile, [...captions, ...everydayLines].join('\n') + '\n');
    console.log('Screenshots: ' + early + ' (' + captions.length + ' with captions.txt)');
    console.log('PASS first start and setup on an iPad');
  } catch (failure) {
    if (browser) for (const context of browser.contexts()) for (const page of context.pages()) {
      console.error('Messages on screen:', await page.locator('.status:not(:empty):visible, #banner:visible').allTextContents().catch(() => []));
      await page.screenshot({path: path.join('test-results', 'wizard-failure.png'), fullPage: true}).catch(() => {});
    }
    throw failure;
  } finally {
    if (lab) await lab.stop(browser);
  }
})().catch(failure => { console.error(failure); process.exitCode = 1; });
