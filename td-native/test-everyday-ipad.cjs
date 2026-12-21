// Everyday screens on an iPad and a phone (0.5.6 redesign), with touch, counted (taps, fields typed, time) per flow:
// requester ALICE sees only her own released transports, ticks several, gives one reason and taps Request Import (n),
// withdraws one and follows the status in SAP words; the email-only approver approves and rejects by email reply;
// an approver with a TD account switched to "In TD" gets no emails, has a reply refused with a plain answer and
// approves in My Approvals on a phone; the mover sees one queue per system with only approved transports in
// approval order, all selected, and Import All sends them in one call in that order with live progress; a developer
// releases a transport in the TD Simulator organizer and it appears in TD; the administrator downloads both reports.
// Every screen fits one iPad portrait screen; no sideways scrolling and no jello on a phone. iPad screenshots of each
// screen go to test-results/early-look (everyday-*.png).
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const {startLab, browserEngine, fitsEverySize, layoutProblems, sleep, gatewayToken, labPassword} = require('./test-lab.cjs');

const origin = 'https://127.0.0.1:17765', serverUrl = 'https://127.0.0.1:17766', smtpPort = 17465;
const mailAddress = 'td-lab@example.test', approverEmail = 'bruno.approver@example.test';
const adminPassword = 'Zebra!River-83-Lab', passwords = {ALICE: 'Cedar!Harbor-41-Lab', PAT: 'Willow!Creek-61-Lab', MARIA: 'Summit!Meadow-27-Lab'};
const early = path.resolve('test-results', 'early-look');
const waitFor = async (label, check, ms = 30000, step = 500) => { const until = Date.now() + ms; while (Date.now() < until) { const value = await check(); if (value) return value; await sleep(step); } throw Error('Timed out: ' + label); };

(async () => {
  let lab, browser; const errors = [], captions = [], flows = [];
  try {
    console.log('Everyday screens on an iPad and a phone');
    // Seed 57 generates eight released ALICE requests among the 80 fresh records,
    // enough for the four-transport scenario even after the commissioning import.
    // The automatic import runs every 10 minutes here, so approved transports wait for the mover.
    lab = await startLab({name: 'everyday', origin, serverUrl, smtpPort, mailAddress, generate: 30, fixtureSeed: 57, env: {TD_SCHEDULER_MS: '600000'}});
    const engine = await browserEngine();
    browser = engine.browser;
    console.log('Browser: ' + engine.engineName);
    const {ipad, phone} = engine;
    const open = async kind => { const context = await browser.newContext(kind); const page = await context.newPage(); page.on('pageerror', failure => errors.push(failure.message)); page.on('dialog', dialog => { errors.push('A browser dialog appeared: ' + dialog.message()); dialog.dismiss(); }); return page; };
    const api = (page, route, data) => page.evaluate(async ({route, data}) => { const r = await fetch(route, {method: data === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}); return {status: r.status, body: await r.json()}; }, {route, data});
    const ok = async (page, route, data) => { const result = await api(page, route, data); assert(result.status < 300, route + ': ' + JSON.stringify(result.body)); return result.body; };

    // ---- Setup through the same endpoints the setup screens use (the setup screens have their own test) ----
    const admin = await open(ipad);
    await admin.goto(origin);
    await ok(admin, '/auth/first-start', {licenseKey: lab.keys.license, setupKey: lab.keys.admin, login: 'WROSALES', email: 'admin@example.test', password: adminPassword});
    const found = await ok(admin, '/api/setup/connect', {sid: 'DEV', client: '100', sysnr: '00', host: '127.0.0.1', user: 'TDLAB', password: labPassword});
    await ok(admin, '/api/setup/routes', {routes: found.review.routes.map(route => ({key: route.key, use: true, approval: true, production: route.production})), systems: [{key: 'PRD', client: '300'}]});
    for (const person of [{role: 'requester', login: 'ALICE', email: 'alice@example.test'}, {role: 'approver-email', email: approverEmail},
      {role: 'approver-td', login: 'PAT', email: 'pat@example.test'}, {role: 'mover', login: 'MARIA', email: 'maria@example.test'}]) await ok(admin, '/api/admin/people', person);
    assert((await ok(admin, '/api/setup/people', {})).ok, 'people complete');
    await ok(admin, '/api/setup/mail', {provider: 'gateway', address: mailAddress, smtpHost: '127.0.0.1', smtpPort: String(smtpPort), smtpSecure: true, smtpFrom: mailAddress, imapAddress: mailAddress, smtpUser: '', smtpPassword: '', gatewayToken});
    await waitFor('the setup test email arrives', async () => (await ok(admin, '/api/setup/mail-check', {})).verification.verified, 60000, 1000);
    await ok(admin, '/api/setup/validate', {});
    const proposal = (await ok(admin, '/api/setup/details')).finish;
    await ok(admin, '/api/setup/prove', {transportId: proposal.transportId, routeIds: proposal.pending, confirm: true});
    await waitFor('the test import finishes', async () => !(await ok(admin, '/api/setup')).proofRun?.running, 240000, 1000);
    const confirm = async () => { await ok(admin, '/api/setup/validate', {}); await ok(admin, '/api/setup/complete', {}); };
    await confirm();
    await admin.reload(); await admin.locator('#menu').waitFor({state: 'visible'});
    const routes = (await ok(admin, '/api/admin/transports')).routes, devRoute = routes.find(route => route.from.startsWith('DEV/')), prdRoute = routes.find(route => route.from.startsWith('QAS/'));
    // Everyone sets their own password from the emailed link (the administrator never types it).
    const signInWithLink = async (page, id) => {
      const mail = await lab.waitForMail(id.toLowerCase() + '@example.test', message => message.subject === 'Transport Desk: set your password');
      await page.goto(mail.text.match(/https:\/\/\S+\?set-password=\S+/)[0]);
      await page.locator('#set-password-form [name=password]').fill(passwords[id]);
      await page.locator('#set-password-save').tap();
      await page.locator('#transports[data-ready="1"]').waitFor({state: 'visible', timeout: 30000});
    };

    // ---- Counting: every tap and typed field of a flow goes through these; a tap must work the first time ----
    let count = {taps: 0, fields: 0};
    const tap = async (locator, timeout = 15000) => { await locator.waitFor({state: 'visible', timeout}); await locator.tap({timeout: 5000}); count.taps++; };
    const type = async (locator, text) => { await locator.waitFor({state: 'visible'}); await locator.tap(); count.taps++; await locator.press('ControlOrMeta+a'); await locator.page().keyboard.type(text); count.fields++; };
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
    // Plain words: no route ids, no "RC", no scheduler jargon, no Deny/Denied (SAP says Reject).
    const plainWords = async (page, label) => {
      const body = await page.locator('body').innerText();
      for (const [pattern, what] of [[/route-[0-9a-f]{6}/, 'an internal route id'], [/\bRC \d/, 'a return code abbreviation'], [/scheduler cycle|worker/i, 'scheduler jargon'], [/\bDen(y|ied)\b/, 'Deny instead of Reject']])
        assert(!pattern.test(body), label + ' shows ' + what);
    };
    const row = (page, list, id) => page.locator(list + ' > .row', {hasText: id});

    console.log('Show password: tap the eye, the password shows unchanged, tap again it hides, typing goes on (iPad and phone)');
    for (const [size, kind] of [['iPad', ipad], ['phone', phone]]) {
      const page = await open(kind);
      await page.goto(origin);
      const field = page.locator('#local-sign-in [name=password]'), eye = page.locator('#local-sign-in .reveal-toggle'), send = page.locator('#sign-in-button');
      await field.tap(); await page.keyboard.type('Cedar-42');
      const before = {field: await field.boundingBox(), send: await send.boundingBox()};
      assert.equal(await field.getAttribute('type'), 'password', size + ': hidden by default');
      assert.equal(await eye.getAttribute('type'), 'button', size + ': the eye never sends the form');
      const target = await eye.boundingBox();
      assert(target.width >= 40 && target.height >= 40, size + ': the eye is a comfortable touch target');
      await eye.tap();
      assert.equal(await field.getAttribute('type'), 'text', size + ': the password shows');
      assert.equal(await field.inputValue(), 'Cedar-42', size + ': the value is unchanged');
      assert(await field.evaluate(input => document.activeElement === input), size + ': the field keeps the focus');
      assert.deepEqual({field: await field.boundingBox(), send: await send.boundingBox()}, before, size + ': nothing moves');
      await page.keyboard.type('-Lab');
      assert.equal(await field.inputValue(), 'Cedar-42-Lab', size + ': typing goes on at the cursor');
      if (size === 'iPad') await shot(page, '00-password-eye', 'Every password field has an eye: tap to see what you typed, tap again to hide it.');
      await eye.tap();
      assert.equal(await field.getAttribute('type'), 'password', size + ': hidden again');
      await page.context().close();
    }

    const alice = await open(ipad), alicePhone = await open(phone), pat = await open(phone), maria = await open(ipad);
    const transports = await ok(admin, '/api/admin/transports'), qas = transports.queues[devRoute.to].filter(id => id !== proposal.transportId);
    const aliceOwn = transports.catalog.filter(item => item.owner === 'ALICE' && /^Released/.test(item.status)).map(item => item.id).filter(id => qas.includes(id)).sort((a, b) => qas.indexOf(a) - qas.indexOf(b));
    assert(aliceOwn.length >= 4, 'ALICE has at least four released transports waiting for QAS: ' + aliceOwn.join(', '));
    const [tA, tB, tD, tC] = aliceOwn.slice(-4);
    const ids = {};

    await flow('Requester sets her password from the link and sees only the transports she created in SAP', async () => {
      await signInWithLink(alice, 'ALICE');
      await plainWords(alice, 'Requester home');
      const listed = (await ok(alice, '/api/dev')).releasedMine.map(item => item.transportId).sort();
      const othersInQueue = qas.filter(id => transports.catalog.find(item => item.id === id)?.owner !== 'ALICE');
      assert(othersInQueue.length > 0 && listed.every(id => aliceOwn.includes(id)), 'only her own transports are offered (owner = her SAP user)');
      assert.deepEqual(listed, [...aliceOwn].sort(), 'every released transport of hers waiting for QAS is offered');
      assert.equal(await alice.locator('#released .count').textContent(), aliceOwn.length + ' ready');
      assert(await alice.locator('#requester-note').isVisible(), 'the screen says only her own transports are listed');
      await fitsEverySize(alice, 'Requester home', ipad.viewport);
    });

    await flow('Requester ticks three transports, gives one reason and taps Request Import (3)', async () => {
      if (await alice.locator('#released .more-rows').isVisible()) await tap(alice.locator('#released .more-rows'));
      for (const id of [tA, tB, tD]) await tap(row(alice, '#released-rows', id).locator('input'));
      assert.equal(await alice.locator('#request-send').textContent(), 'Request Import (3)');
      await type(alice.locator('#request-form [name=reason]'), 'Fix for incident INC-4471');
      await shot(alice, '01-requester-ask', 'Requester (screen 5): only transports she created in SAP; tick, one reason, Request Import (n).');
      await tap(alice.locator('#request-send'));
      await text(alice, '#request-status', 'Requested ' + [tA, tB, tD].join(', '));
      const mine = (await ok(alice, '/api/dev')).requests;
      for (const [key, id] of [['tA', tA], ['tB', tB], ['tD', tD]]) ids[key] = mine.find(record => record.transportId === id).id;
      await text(alice, '#request-rows', 'Waiting for ');
      const adminPeople = await ok(admin, '/api/admin/people');
      const adminAccount = adminPeople.people.find(person => person.id === 'WROSALES');
      assert.deepEqual(adminAccount.roles, ['Administrator'], 'the administrator has no Approver role');
      const adminView = (await ok(admin, '/api/dev')).requests.find(record => record.id === ids.tA);
      assert(adminView, 'the administrator can view the pending request');
      assert.equal(adminView.canReview, false, 'viewing a request does not grant approval');
      assert(!adminView.statusText.toLowerCase().includes(adminAccount.name.toLowerCase()), 'the administrator is not named in the approver list');
      const denied = await api(admin, '/api/approve', {id: ids.tA,
        role: 'Transport Approver', decision: 'approve'});
      assert.equal(denied.status, 403, 'the server refuses an approval by an administrator without the role');
      assert(await alice.locator('#request-send').isVisible() && await alice.locator('#request-status').isVisible(), 'the message stays next to its button');
    });

    let approvalMail, patMail;
    const batch = recipient => lab.waitForMail(recipient, message => message.subject?.startsWith('Review 3 transports [Ref TD-REPLY-BATCH-'), 30000);
    function transportBlock(mail, transportId) {
      const block = String(mail.text).split('Transport: ' + transportId)[1]?.split('\nTransport: ')[0];
      assert(block, 'the consolidated email includes ' + transportId);
      return block;
    }
    await flow('Approvers receive one consolidated email that fits a phone', async () => {
      approvalMail = await batch(approverEmail);
      patMail = await batch('pat@example.test');
      for (const [recipient, mail] of [[approverEmail, approvalMail], ['pat@example.test', patMail]]) {
        assert.equal(lab.mailTo(recipient, m => m.subject?.startsWith('Review 3 transports')).length, 1);
        for (const id of [tA, tB, tD]) transportBlock(mail, id);
        assert(/https:\/\/\S+\/api\/batch-review#[a-f0-9.]+/.test(String(mail.text)), 'the email has one Review link for the whole batch');
      }
      const body = String(approvalMail.text);
      for (const line of ['asks to import a transport into QAS/200', 'Route: ' + devRoute.from + ' → ' + devRoute.to, 'Owner: ALICE', 'Reason: Fix for incident INC-4471', 'Contents: ', 'Imports: ', 'Open the review, choose Approve or Reject beside each transport, then click Send decisions once.'])
        assert(body.includes(line), 'the approval email says: ' + line + '\n' + body);
      const email = await open(phone);
      await email.setContent(approvalMail.html);
      assert.deepEqual(await layoutProblems(email, false), [], 'the approval email fits a phone without sideways scrolling');
      fs.mkdirSync(early, {recursive: true}); await email.screenshot({path: path.join(early, 'everyday-02-approval-email-phone.png'), fullPage: true}); captions.push('everyday-02-approval-email-phone.png: One consolidated approval email with one Review button for the whole batch.');
      await email.context().close();
    });

    await flow('The administrator switches PAT to In TD: operations pause once, one confirmation resumes', async () => {
      await admin.locator('#menu button[data-view=people]').tap();
      const patRow = row(admin, '#people-rows', 'PAT');
      await patRow.getByLabel('Approves by').selectOption('td');
      await waitFor('PAT approves in TD', async () => (await ok(admin,'/api/admin/people')).people.find(person=>person.id==='PAT').channel==='td');
      await fitsEverySize(admin, 'People', ipad.viewport);
      await shot(admin, '03-people-switch', 'People: the approver with a TD account has one switch: Email or In TD (never both).');
      assert(!(await ok(admin, '/api/setup')).operational, 'a changed approval channel pauses operations');
      const recovery = admin.getByRole('button', {name:'Review and resume'});
      await recovery.waitFor();
      await admin.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const bounds = await recovery.boundingBox();
      assert(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 1180, 'review button stays on screen while scrolled');
      await recovery.tap();
      await admin.getByRole('button', {name:'Confirm changes and resume', exact:true}).waitFor();
      await admin.locator('#setup-start').tap({timeout:20000});
      await waitFor('one confirmation resumes operations', async () => {
        const failure = await admin.locator('#start-status.error').textContent({timeout:500}).catch(()=>'');
        assert(!failure, failure);
        return (await ok(admin, '/api/setup')).operational;
      });
      await recovery.waitFor({state:'hidden'});
      await admin.locator('#menu button[data-view=people]').tap();
      await admin.locator('[data-people-sort="Approver"]').tap();
      assert.equal(await admin.locator('#people-rows > .row').first().locator('td[aria-label="Approver"]').textContent(), '✓');
      const heading = admin.locator('#people-directory > summary');
      await heading.tap();
      assert(!await admin.locator('#people-rows').isVisible());
      await heading.tap();
      await admin.locator('#people > details > summary').tap();
      await admin.locator('#mail-options input[name=certificates]').uncheck();
      await admin.locator('#mail-options button').tap();
      await text(admin,'#mail-options','Email choices saved.');
      assert.equal((await ok(admin,'/api/admin/mail-options')).certificates,false);
      assert((await ok(admin, '/api/setup')).operational, 'one confirmation resumes');
    });

    await flow('An In TD approver gets no emails; an email reply from them is refused with a plain answer', async () => {
      assert.equal(await lab.incoming('Re: ' + patMail.subject, 'pat@example.test', tA + ' APPROVE'), 202);
      const answer = await lab.waitForMail('pat@example.test', message => message.subject === 'You approve in Transport Desk', 20000);
      assert(answer.text.includes('My Approvals'), 'the answer says where to approve');
      assert.equal((await ok(admin, '/api/dev')).requests.find(record => record.id === ids.tA).approvals.length, 0, 'nothing was decided by the refused reply');
      // A new request after the switch: Bruno gets an email, PAT none.
      await tap(row(alice, '#released-rows', tC).locator('input'));
      await type(alice.locator('#request-form [name=reason]'), 'Billing correction');
      await tap(alice.locator('#request-send'));
      await text(alice, '#request-status', 'Requested ' + tC);
      ids.tC = (await ok(alice, '/api/dev')).requests.find(record => record.transportId === tC).id;
      await lab.waitForMail(approverEmail, message => message.subject?.startsWith('Approve ' + tC));
      await sleep(2000);
      assert.equal(lab.mailTo('pat@example.test', message => message.subject?.startsWith('Approve ' + tC)).length, 0, 'an In TD approver gets no approval emails');
    });

    await flow('Requester withdraws a request on a phone', async () => {
      await alicePhone.goto(origin);
      await type(alicePhone.locator('#local-sign-in [name=user]'), 'alice');
      await type(alicePhone.locator('#local-sign-in [name=password]'), passwords.ALICE);
      await tap(alicePhone.locator('#sign-in-button'));
      const withdraw = row(alicePhone, '#request-rows', tC).getByRole('button', {name: 'Withdraw'});
      await tap(withdraw);
      await tap(row(alicePhone, '#request-rows', tC).getByRole('button', {name: 'Confirm withdraw'}));
      await text(alicePhone, '#request-rows', 'Withdrawn');
      assert.deepEqual(await layoutProblems(alicePhone, false), [], 'requester screen on a phone');
    });

    await flow('One batch reply approves one transport and rejects another', async () => {
      const subject = 'Re: ' + approvalMail.subject;
      const decisions = [tB + ' APPROVE', tD + ' REJECT not ready before the month end',
        tA + ' REJECT', '> ' + tA + ' APPROVE'].join('\r\n');
      assert.equal(await lab.incoming(subject, 'Bruno <' + approverEmail + '>', decisions), 202);
      await text(alice, '#request-rows', 'Rejected: not ready before the month end', 20000);
      await text(alice, '#request-rows', 'Approved · imports ', 20000);
      const receipt = await lab.waitForMail(approverEmail, message => message.subject === 'Transport Desk: batch decisions recorded');
      assert(receipt.text.includes(tB + ' — Approved') && receipt.text.includes(tD + ' — Rejected'));
      assert(!receipt.text.includes(tA + ' — Approved') && !receipt.text.includes(tA + ' — Rejected'), 'invalid and quoted decisions stay pending');
      assert.equal(await lab.incoming(subject, approverEmail, decisions), 202);
      const state = (await ok(admin, '/api/dev')).requests;
      assert.equal(state.find(record => record.id === ids.tA).approvals.length, 0);
      assert.equal(state.find(record => record.id === ids.tB).approvals.length, 1);
      assert.equal(state.find(record => record.id === ids.tD).rejection.reason, 'not ready before the month end');
      assert.equal(lab.mailTo(approverEmail, m => m.subject === receipt.subject).length, 1, 'replay sends no second receipt');
      assert.equal(lab.mailTo(approverEmail, m => m.subject === 'Transport Desk: you rejected ' + tD ||
        m.subject === 'Transport Desk: you approved ' + tB).length, 0, 'individual receipts are suppressed');
      await sleep(1100); // tB is approved before tA
    });

    await flow('In TD approver approves in My Approvals on a phone; Reject needs a reason', async () => {
      await signInWithLink(pat, 'PAT');
      await plainWords(pat, 'My Approvals');
      assert.equal(await pat.locator('#work-title').textContent(), 'My Approvals');
      const card = pat.locator('#approval-cards > .approval', {hasText: tA});
      const says = await card.innerText();
      for (const part of [tA, 'Route', devRoute.from + ' → ' + devRoute.to, 'Requested by', 'Alice', 'Reason', 'Fix for incident INC-4471', 'Contents', 'Imports', 'Next automatic import']) assert(says.includes(part), 'My Approvals shows: ' + part + '\n' + says);
      assert.equal(await pat.locator('#approval-cards > .approval', {hasText: tC}).count(), 0, 'a withdrawn request is not offered');
      await card.getByRole('button', {name: 'Reject'}).tap();
      await text(pat, '#approval-cards', 'Write why you reject it, then tap Reject again.');
      assert.equal((await ok(pat, '/api/dev')).requests.find(record => record.id === ids.tA).rejection, undefined, 'nothing was rejected');
      await shot(pat, '04-approver-phone', 'My Approvals (screen 6) on a phone, only for approvers set to In TD: what, where, who, why, when; Reject asks for a reason.');
      const refreshing = pat.evaluate(() => refreshWork());
      await tap(card.getByRole('button', {name: 'Approve'}));
      await refreshing;
      await text(pat, '#approval-cards', 'Approved. It imports at the next automatic import.');
      await pat.locator('#reviewed > summary').tap();
      await pat.locator('#reviewed details summary',{hasText:tA}).tap();
      await text(pat,'#reviewed','Fix for incident INC-4471');
      assert.equal(await card.count(),0,'a decided transport leaves the pending queue');
      const emailOnly = await api(alice, '/api/approve', {id: ids.tA, role: 'Transport Approver', decision: 'approve'});
      assert.equal(emailOnly.status, 403, 'the requester cannot approve');
    });

    await flow('Mover: one queue per system, only approved, in approval order, all selected; Import All with live progress', async () => {
      await signInWithLink(maria, 'MARIA');
      await plainWords(maria, 'Mover home');
      assert.equal(await maria.locator('#work-title').textContent(), 'Approved transports');
      const queues = await maria.locator('#queues > .queue').evaluateAll(list => list.map(queue => queue.querySelector('.qname').textContent + ' ' + queue.querySelector('.count').textContent));
      assert.deepEqual(queues, ['QAS 2 approved', 'PRD None approved'], 'one queue per target system in delivery order: ' + queues);
      const qasQueue = maria.locator('#queues > .queue').first();
      const listed = await qasQueue.locator('.rows > .row .tid').allTextContents();
      assert.deepEqual(listed, [tB, tA], 'only the approved transports, in the order they were approved (not the queue order ' + tA + ', ' + tB + ')');
      assert(await qasQueue.locator('.bar input').isChecked() && (await qasQueue.locator('.rows input').evaluateAll(list => list.every(box => box.checked))), 'all selected by default');
      assert.equal(await qasQueue.locator('.bar button').textContent(), 'Import All');
      await fitsEverySize(maria, 'Mover home', ipad.viewport);
      await shot(maria, '05-mover', 'Mover: one collapsed queue per system; only approved transports, in approval order, all selected; Import All.');
      await tap(qasQueue.locator('.rows > .row', {hasText: tA}).locator('input'));
      assert.equal(await qasQueue.locator('.bar button').textContent(), 'Import Selected (1)', 'unticking one names the rest');
      await tap(qasQueue.locator('.rows > .row', {hasText: tA}).locator('input'));
      await tap(qasQueue.locator('.bar button', {hasText: 'Import All'}));
      await qasQueue.locator('.rows > .row', {hasText: tB}).getByText('Imported · Return code 0').waitFor({timeout: 120000});
      await qasQueue.locator('.rows > .row', {hasText: tA}).getByText('Imported · Return code 0').waitFor({timeout: 30000});
      await shot(maria, '06-mover-imported', 'Mover after Import All: each transport shows its result in SAP words.');
      const operations = (await ok(maria, '/api/dev')).operations.filter(item => [ids.tA, ids.tB].includes(item.requestId));
      assert.equal(new Set(operations.map(item => item.batchId)).size, 1, 'one SAP import call for both');
      assert.deepEqual(operations.sort((a, b) => a.batchOrder - b.batchOrder).map(item => item.transportId), [tB, tA], 'sent to SAP in approval order');
      const attempt = (await ok(maria, '/api/dev')).attempts.find(item => item.requestId === ids.tA);
      assert.equal(attempt.trigger, 'Import All by Maria');
      await text(alice, '#request-rows', 'Imported · Return code 0', 30000);
      await maria.locator('#processed > summary').tap();
      await maria.locator('#processed details summary',{hasText:tA}).tap();
      await text(maria,'#processed','RC 0');
      const historyRow = maria.locator('#processed details[data-key]', {hasText:tA});
      const log = historyRow.locator('.transport-log');
      await log.locator('summary').tap();
      const sapEntry = log.locator('tbody tr').first();
      await sapEntry.waitFor();
      assert.match((await sapEntry.locator('td').allTextContents()).at(-1), /^0+$/);
      await log.locator('summary').tap();
      await text(pat,'#reviewed','RC 0',30000);
      await alice.evaluate(() => window.scrollTo(0, 0));
      for (const more of await alice.locator('.more-rows', {hasText: 'Show fewer'}).all()) await more.tap(); // back to the normal state
      await fitsEverySize(alice, 'Requester with results', ipad.viewport);
      await shot(alice, '07-requester-status', 'Requester: My requests in SAP words: Imported · Return code 0, Rejected with the reason, Withdrawn.');
    });

    let released;
    await flow('Developer releases a transport in the TD Simulator organizer and it appears in TD', async () => {
      const organizerPassword = lab.simOut.match(/Organizer login ALICE: (\S+)/)?.[1];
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
      const offered = await waitFor('TD offers the released transport', async () => { const mine = (await ok(alice, '/api/dev')).releasedMine; return mine.some(item => item.transportId === released) && mine.length; }, 40000);
      await waitFor('ALICE\'s screen shows it without reloading', async () => (await alice.locator('#released .count').textContent()) === offered + ' ready', 20000);
      console.log('  appeared in TD ' + Math.round((Date.now() - seen) / 100) / 10 + ' s after the release');
    });

    await flow('Requester asks to move an imported transport on to PRD', async () => {
      await waitFor('the transport waits for PRD', async () => (await ok(alice, '/api/dev')).releasedMine.some(item => item.transportId === tA && item.routeId === prdRoute.id), 30000);
      const next = alice.locator('#released-rows > .row', {hasText: tA});
      await next.getByText('next: ' + prdRoute.from + ' → ' + prdRoute.to).waitFor();
      await tap(next.locator('input'));
      await type(alice.locator('#request-form [name=reason]'), 'Tested in QAS, ready for production');
      await tap(alice.locator('#request-send'));
      await text(alice, '#request-status', 'Requested ' + tA);
      const mail = await lab.waitForMail(approverEmail, message => message.subject?.startsWith('Approve ' + tA + ' into PRD? (Production)'));
      assert(String(mail.text).includes('into production'), 'the email says it goes into production');
    });

    await flow('Administrator downloads the Excel and CSV reports', async () => {
      await tap(admin.locator('#menu button[data-view=reports]'));
      await text(admin, '#report-page', 'Page 1 of', 20000);
      for (const [button, check] of [['#report-excel', bytes => bytes.subarray(0, 2).toString() === 'PK'], ['#report-csv', bytes => bytes.toString().includes(tA) && bytes.toString().includes('Rejected')]]) {
        const download = admin.waitForEvent('download');
        await tap(admin.locator(button));
        assert(check(fs.readFileSync(await (await download).path())), button + ' file content');
        await text(admin, '#report-status', 'Download started.');
      }
      await fitsEverySize(admin, 'Reports', ipad.viewport);
      await shot(admin, '08-reports', 'Reports: search and status, Excel and CSV one tap each; one line per request.');
    });

    // ---- No jello: on a phone, scroll through refresh cycles; nothing on screen moves or is rebuilt ----
    console.log('No jello: scrolling through refresh cycles on the everyday screens of a phone');
    const noJello = async (page, label) => {
      await page.setViewportSize({width: 390, height: 844});
      await page.evaluate(() => { window.tdLive.active = 1500; });
      const height = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      await page.evaluate(y => window.scrollTo(0, y), Math.round(height / 2));
      const settled = await page.evaluate(() => window.tdLive.refreshes);
      await waitFor(label + ': the data is current', async () => (await page.evaluate(() => window.tdLive.refreshes)) > settled, 20000, 200);
      const before = await page.evaluate(() => {
        window.tdLive.shifted = 0;
        window.__probe = [...document.querySelectorAll('main .row, main h1, main button, main .card')].filter(element => element.getClientRects().length && element.getBoundingClientRect().bottom > 0 && element.getBoundingClientRect().top < innerHeight)
          .map(element => [element, element.getBoundingClientRect().top]);
        return {y: scrollY, refreshes: window.tdLive.refreshes, count: window.__probe.length};
      });
      await waitFor(label + ': two refreshes while scrolled', async () => (await page.evaluate(() => window.tdLive.refreshes)) >= before.refreshes + 2, 20000, 200);
      const moved = await page.evaluate(() => window.__probe.filter(([element, top]) => !element.isConnected || Math.abs(element.getBoundingClientRect().top - top) > 1).map(([element]) => element.tagName + ' ' + (element.textContent || '').trim().slice(0, 30)));
      assert(before.count > 0, label + ': something is on screen');
      assert.deepEqual(moved, [], label + ': nothing moves or is rebuilt');
      // Only TD's own scroll is allowed: when something above the screen changed size, what is on screen stays put.
      const [y, shifted] = await page.evaluate(() => [scrollY, window.tdLive.shifted]);
      assert(Math.abs(y - before.y - shifted) <= 1, label + ': the scroll position jumped from ' + before.y + ' to ' + y);
      assert.deepEqual(await layoutProblems(page, false), [], label);
      await page.evaluate(() => { window.tdLive.active = 5000; });
    };
    await noJello(alicePhone, 'Requester on a phone');
    await noJello(pat, 'My Approvals on a phone');
    console.log('The largest text size (A++) fits every everyday screen without sideways scrolling');
    for (const [label, page] of [['requester', alice], ['approver', pat], ['mover', maria], ['reports', admin]]) {
      await page.evaluate(() => { document.documentElement.dataset.text = 'extra'; });
      for (const size of [{width: 820, height: 1180}, {width: 390, height: 844}]) { await page.setViewportSize(size); assert.deepEqual(await layoutProblems(page, false), [], label + ' with A++ at ' + size.width); }
      await page.evaluate(() => { document.documentElement.dataset.text = 'normal'; });
    }

    await flow('Requester changes her password on a phone; it does not pause anything', async () => {
      const newPassword = 'Harbor!Maple-57-Lab', view = alicePhone.locator('#password-view');
      await tap(alicePhone.locator('#avatar'));
      await tap(alicePhone.locator('#change-password'));
      await type(view.locator('[name=currentPassword]'), 'Wrong-Password-000');
      await type(view.locator('[name=password]'), newPassword);
      await tap(view.locator('[name=password] + .reveal-toggle'));
      assert.equal(await view.locator('[name=password]').inputValue(), newPassword, 'exactly as typed');
      await shot(alicePhone, '09-change-password-phone', 'Change password (phone): the current and the new password, each with an eye.');
      await tap(alicePhone.locator('#password-save'));
      await text(alicePhone, '#password-status', 'The current password is incorrect.');
      assert.equal(await view.locator('[name=password]').inputValue(), newPassword, 'a wrong current password keeps the new password typed');
      await type(view.locator('[name=currentPassword]'), passwords.ALICE);
      await tap(alicePhone.locator('#password-save'));
      await text(alicePhone, '#sign-in', 'Password changed. Sign in with your new password.', 20000);
      assert((await ok(admin, '/api/setup')).operational, 'changing a password does not pause operations');
    });
    assert.deepEqual(errors, [], 'no script errors and no browser dialogs');
    // One caption list for Willy: the setup lines (test-wizard-ipad) stay, the everyday lines are replaced.
    const captionFile = path.join(early, 'captions.txt');
    const wizardLines = fs.existsSync(captionFile) ? fs.readFileSync(captionFile, 'utf8').split('\n').filter(line => line && !line.startsWith('everyday-')) : [];
    fs.writeFileSync(captionFile, [...wizardLines, ...captions.sort()].join('\n') + '\n');
    fs.writeFileSync(path.join('test-results', 'everyday-counts.json'), JSON.stringify({engine: engine.engineName, flows}, null, 1));
    console.log('Taps and time per flow (' + engine.engineName + ', touch; automation, no thinking time):');
    for (const item of flows) console.log('  ' + item.name + ': ' + item.taps + ' taps, ' + item.fields + ' fields typed, ' + item.seconds + ' s');
    console.log('PASS everyday screens on an iPad and a phone');
  } catch (failure) {
    if (browser) for (const [c, context] of browser.contexts().entries()) for (const [p, page] of context.pages().entries()) {
      console.error('Messages on screen:', await page.locator('.status:not(:empty):visible, #banner:visible').allTextContents().catch(() => []));
      await page.screenshot({path: path.join('test-results', 'everyday-failure-' + c + '-' + p + '.png'), fullPage: true}).catch(() => {});
    }
    throw failure;
  } finally {
    if (lab) await lab.stop(browser);
  }
})().catch(failure => { console.error(failure); process.exitCode = 1; });

