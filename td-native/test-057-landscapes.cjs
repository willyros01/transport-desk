const guide = require('./guide-captures.cjs');
// TD 0.5.7 landscapes (items 3, 7, 12, 13, 14), live against the TD Simulator with its BW landscape switched on:
// a data folder made by TD 0.5.6.5 (baseline commit d135ab5) is upgraded in place: everything kept, no pause, one ERP
// landscape; a BW landscape is added in Setup (operations pause once, one confirmation resumes); BW gets its own
// requester roles, email approver and mover; a BW transport moves BWD -> BWQ -> BWP; a person without a BW role never
// sees BW transports and the server refuses them; the BW after-import failure and a return code 4 are shown plainly;
// reports and emails name the landscape; switching BW off in the simulator affects only BW; a BW schedule override
// imports at its own next run, shown per queue, and schedule changes never pause operations.
// Stops at the first failure. Run from td-native: node test-057-landscapes.cjs
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {startLab, browserEngine, layoutProblems, fitsEverySize, sleep, labPassword, gatewayToken} = require('./test-lab.cjs');

const origin = 'https://127.0.0.1:16765', serverUrl = 'https://127.0.0.1:16766', smtpPort = 16465;
const mailAddress = 'td-lab@example.test', approverEmail = 'bruno.approver@example.test', bwApprover = 'bw.approver@example.test';
const adminPassword = 'Zebra!River-83-Lab', passwords = {ALICE: 'Cedar!Harbor-41-Lab', KEN: 'Granite!Ridge-55-Lab', MARIA: 'Summit!Meadow-27-Lab', HANS: 'Willow!Canyon-62-Lab'};
const BASELINE = 'd135ab593c9d3aaf0ed2483a0b3d8ce755571d02';
const waitFor = async (label, check, ms = 30000, step = 500) => { const until = Date.now() + ms; let last; while (Date.now() < until) { last = await check(); if (last) return last; await sleep(step); } throw Error('Timed out: ' + label); };
const step = text => console.log(text);

(async () => {
  let lab, browser; const errors = [];
  // TD Server 0.5.6.5 exactly as Willy runs it (the baseline commit), with this checkout's installed modules.
  const baseline = fs.mkdtempSync(path.join(os.tmpdir(), 'td-baseline-0565-'));
  // GitHub checks out only the newest commit: fetch the baseline commit when it is missing.
  execFileSync('sh', ['-c', 'git -C "$0" cat-file -e ' + BASELINE + '^{commit} 2>/dev/null || git -C "$0" fetch --quiet --depth=1 origin ' + BASELINE, path.resolve(__dirname, '..')]);
  execFileSync('sh', ['-c', 'git -C "$1" archive ' + BASELINE + ' td-native/TD-Server td-native/desktop/service.cjs | tar -x -C "$0"', baseline, path.resolve(__dirname, '..')]);
  const baselineServer = path.join(baseline, 'td-native', 'TD-Server');
  for (const part of ['server', 'shared']) fs.cpSync(path.join('TD-Server', part, 'node_modules'), path.join(baselineServer, part, 'node_modules'), {recursive: true});
  try {
    step('TD 0.5.7 landscapes: upgrade, BW landscape, per-landscape roles and schedule');
    lab = await startLab({name: 'landscapes', origin, serverUrl, smtpPort, mailAddress, generate: 20, serverSource: baselineServer,
      serverServiceSource: path.join(baseline, 'td-native', 'desktop', 'service.cjs'),
      env: {TD_SCHEDULER_MS: '3000', TD_LAB_BW: '1'}});
    const engine = await browserEngine(); browser = engine.browser;
    const {ipad, phone} = engine;
    const open = async kind => { const context = await browser.newContext(kind); const page = await context.newPage(); page.on('pageerror', failure => errors.push(failure.message)); return page; };
    const api = (page, route, data) => page.evaluate(async ({route, data}) => { const r = await fetch(route, {method: data === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}); return {status: r.status, body: await r.json().catch(() => ({}))}; }, {route, data});
    const ok = async (page, route, data) => { const result = await api(page, route, data); assert(result.status < 300, route + ': ' + result.status + ' ' + JSON.stringify(result.body)); return result.body; };
    const signInWithLink = async (page, id) => {
      const mail = await lab.waitForMail(id.toLowerCase() + '@example.test', message => message.subject === 'Transport Desk: set your password');
      await page.goto(mail.text.match(/https:\/\/\S+\?set-password=\S+/)[0]);
      await page.locator('#set-password-form [name=password]').fill(passwords[id]);
      await page.locator('#set-password-save').click();
      await page.locator('#transports[data-ready="1"]').waitFor({state: 'visible', timeout: 30000});
    };
    // A change to a person's roles or SAP user ends their TD session (as in 0.5.6.5): they sign in again.
    const signInAgain = async (page, user, password) => {
      await page.goto(origin);
      // Still signed in (nothing about this person changed since): nothing to do.
      const shown = await Promise.race([page.locator('#transports[data-ready="1"]').waitFor({state: 'visible', timeout: 30000}).then(() => 'signed in', () => null),
        page.locator('#local-sign-in [name=user]').waitFor({state: 'visible', timeout: 30000}).then(() => 'sign-in form', () => null)]);
      if (shown === 'signed in') return;
      await page.locator('#local-sign-in [name=user]').fill(user); await page.locator('#local-sign-in [name=password]').fill(password);
      await page.locator('#sign-in-button').click();
      await page.locator('#transports[data-ready="1"]').waitFor({state: 'visible', timeout: 30000});
    };
    const usedMails = new Set();   // each approval email is answered once: a later request waits for its own email
    const approveByEmail = async (address, transportId) => {
      const mail = await lab.waitForMail(address, message => !usedMails.has(message) && message.subject?.includes(transportId) && /TD-REPLY APPROVE/.test(decodeURIComponent(String(message.text))));
      usedMails.add(mail);
      const subject = decodeURIComponent(String(mail.text)).match(/TD-REPLY APPROVE [a-f0-9]{64}\.[a-f0-9]{64}/i)[0];
      assert.equal(await lab.incoming(subject, address, 'approved'), 202);
      return mail;
    };

    // ---------------------------------------------------------------------------------------------------------
    step('01 TD 0.5.6.5 is set up as a company would: ERP DEV -> QAS -> PRD, people, mailbox, test imports, schedule');
    const admin = await open(ipad);
    await admin.goto(origin);
    await ok(admin, '/auth/first-start', {licenseKey: lab.keys.license, setupKey: lab.keys.admin, login: 'WROSALES', email: 'admin@example.test', password: adminPassword});
    const found = await ok(admin, '/api/setup/connect', {sid: 'DEV', client: '100', sysnr: '00', host: '127.0.0.1', user: 'TDLAB', password: labPassword});
    await ok(admin, '/api/setup/routes', {routes: found.review.routes.map(route => ({key: route.key, use: true, approval: true, production: route.production})), systems: [{key: 'PRD', client: '300'}]});
    for (const person of [{role: 'requester', login: 'ALICE', email: 'alice@example.test'}, {role: 'approver-email', email: approverEmail},
      {role: 'approver-td', login: 'PAT', email: 'pat@example.test'}, {role: 'mover', login: 'MARIA', email: 'maria@example.test'}]) await ok(admin, '/api/admin/people', person);
    await ok(admin, '/api/admin/people/channel', {id: 'PAT', channel: 'td'});
    assert((await ok(admin, '/api/setup/people', {})).ok, 'people complete');
    await ok(admin, '/api/setup/mail', {provider: 'gateway', address: mailAddress, smtpHost: '127.0.0.1', smtpPort: String(smtpPort), smtpSecure: true, smtpFrom: mailAddress, imapAddress: mailAddress, smtpUser: '', smtpPassword: '', gatewayToken});
    await waitFor('the setup test email arrives', async () => (await ok(admin, '/api/setup/mail-check', {})).verification.verified, 60000, 1000);
    await ok(admin, '/api/setup/validate', {});
    const proposal = (await ok(admin, '/api/setup/details')).finish;
    await ok(admin, '/api/setup/prove', {transportId: proposal.transportId, routeIds: proposal.pending, confirm: true});
    await waitFor('the test imports finish', async () => !(await ok(admin, '/api/setup')).proofRun?.running, 240000, 1000);
    await ok(admin, '/api/setup/validate', {}); await ok(admin, '/api/setup/complete', {});
    assert((await ok(admin, '/api/setup')).operational, '0.5.6.5 is operational');
    // The schedule: one run a day at 03:17 (so nothing is imported automatically while this test runs).
    const schedule0 = await ok(admin, '/api/schedule');
    await ok(admin, '/api/schedule', {revision: schedule0.revision, enabled: true, mode: 'times', minutes: 15, times: ['03:17'], days: [0, 1, 2, 3, 4, 5, 6], date: ''});
    const before = {setup: await ok(admin, '/api/setup'), people: await ok(admin, '/api/admin/people'), sap: await ok(admin, '/api/admin/sap-setup'),
      schedule: await ok(admin, '/api/schedule'), session: await ok(admin, '/api/session')};
    const commissioned = before.setup.commissioned;

    // ---------------------------------------------------------------------------------------------------------
    step('02 Upgrade carry-over: TD 0.5.7 starts on the same data folder: licence, administrator, SAP connection, routes, people, mailbox, history and schedule kept; no pause; one ERP landscape');
    const app = path.join(lab.worker, 'application');
    lab.service(lab.worker, 'stop');
    const licence = fs.readFileSync(path.join(app, 'server', 'license-public.json'));
    fs.rmSync(app, {recursive: true, force: true});
    fs.cpSync('TD-Server', app, {recursive: true});
    fs.copyFileSync('desktop/service.cjs', path.join(lab.worker, 'service.cjs'));
    fs.writeFileSync(path.join(app, 'server', 'license-public.json'), licence);
    assert(lab.service(lab.worker, 'start').running, 'TD Server 0.5.7 runs');
    const dataRoot = path.join(lab.home, '.transportdesk-cs', 'data');
    await admin.reload();
    if (!(await ok(admin, '/api/session')).user) {
      await admin.locator('#local-sign-in [name=user]').fill('WROSALES'); await admin.locator('#local-sign-in [name=password]').fill(adminPassword);
      await admin.locator('#sign-in-button').click();
      await waitFor('the administrator is signed in again', async () => (await api(admin, '/api/session')).body.user, 20000);
    }
    const upgraded = await waitFor('operations are available after the upgrade (startup checks)', async () => { const s = await ok(admin, '/api/setup'); return s.operational && s; }, 240000, 1000);
    assert.equal(upgraded.commissioned.fingerprint, commissioned.fingerprint, 'the confirmed setup is the same: the upgrade does not pause operations');
    assert.equal(upgraded.lastLock, null, 'operations never paused');
    assert((await ok(admin, '/api/session')).licensing.activated, 'the licence is kept');
    const details0 = await ok(admin, '/api/setup/details');
    assert.deepEqual(details0.landscapes.map(item => [item.id, item.name, item.typeLabel, item.systems.join('>')]), [['erp', 'ERP', 'ERP (R/3 / S/4HANA)', 'DEV>QAS>PRD']], 'one ERP landscape');
    const sapAfter = await ok(admin, '/api/admin/sap-setup');
    assert.deepEqual({...sapAfter}, {...before.sap}, 'the SAP connection, routes and system addresses are kept');
    const peopleAfter = await ok(admin, '/api/admin/people');
    const brief = list => list.people.map(p => [p.id, p.email, p.sapUserId, p.roles.join(','), p.channel]).sort();
    assert.deepEqual(brief(peopleAfter), brief(before.people), 'people, SAP user IDs, emails, roles and approval channels are kept');
    const scheduleAfter = await ok(admin, '/api/schedule');
    assert.deepEqual([scheduleAfter.mode, scheduleAfter.times, scheduleAfter.revision], [before.schedule.mode, before.schedule.times, before.schedule.revision], 'the schedule is kept as the default schedule');
    assert.deepEqual(scheduleAfter.landscapes.map(item => item.override), [false], 'no landscape overrides after the upgrade');
    assert(fs.existsSync(path.join(dataRoot, 'backup-before-0.5.7', 'dummy-tms.json')) && fs.existsSync(path.join(dataRoot, 'landscapes.json')), 'the old state files are backed up and the landscape list is written');
    assert((await ok(admin, '/api/admin/transports')).routes.every(route => !/^ERP · /.test(route.label)), 'one landscape: no landscape names on screen');
    const testImports = JSON.parse(fs.readFileSync(path.join(dataRoot, 'commissioning.json'), 'utf8')).proofs.length;
    assert(testImports >= 2, 'the transport history (test imports) is kept');

    // ---------------------------------------------------------------------------------------------------------
    step('03 Setup: add a BW landscape BWD -> BWQ -> BWP (operations pause once, the pause message names BW)');
    const lockMails = () => lab.mailTo('admin@example.test', message => /Transport Desk is locked/.test(message.subject || '')).length;
    const locksBefore = lockMails();
    await admin.locator('#menu button[data-view=setup]').click();
    await admin.locator('#steps li button').first().waitFor();
    await admin.locator('#steps li button').first().click();
    await admin.locator('#setup-title').getByText('Connect to SAP', {exact: true}).waitFor({timeout: 30000});
    await admin.locator('#landscapes-card summary').click();
    await admin.locator('#landscape-rows .row').first().waitFor();
    await fitsEverySize(admin, 'Setup: the list of SAP landscapes with one landscape', ipad.viewport);
    await admin.locator('#add-landscape-form [name=name]').fill('BW');
    await admin.locator('#add-landscape-form [name=type]').selectOption('bw');
    await admin.locator('#add-landscape-button').click();
    await admin.locator('#landscapes-status.ok').waitFor({timeout: 30000});
    await waitFor('two landscapes listed', async () => (await admin.locator('#landscape-rows .row').count()) === 2);
    await fitsEverySize(admin, 'Setup: the list of SAP landscapes with two landscapes', ipad.viewport);
    const paused = await ok(admin, '/api/setup');
    assert.equal(paused.operational, false, 'adding a landscape pauses operations');
    assert.match(paused.lockReason, /The SAP landscapes changed \(BW was added\)/, 'the pause message says plainly which landscape: ' + paused.lockReason);
    await admin.locator('#landscape-rows').getByText('BW / BW/4HANA').waitFor();
    const form = admin.locator('#sap-form');
    await form.waitFor({state: 'visible'});
    assert.equal(await form.locator('[name=sid]').inputValue(), '', 'the new landscape starts with an empty connection');
    for (const [key, value] of Object.entries({sid: 'BWD', client: '100', sysnr: '03', host: '127.0.0.1', user: 'TDLAB', password: labPassword})) await form.locator('[name=' + key + ']').fill(value);
    await admin.locator('#sap-save').click();
    await admin.locator('#route-review').waitFor({state: 'visible', timeout: 90000});
    await admin.locator('#review-systems input[name="BWP:client"]').fill('300');
    await admin.locator('#routes-confirm').click();
    await admin.locator('#setup-title').getByText('People', {exact: true}).waitFor({timeout: 90000});
    const details1 = await ok(admin, '/api/setup/details?landscape=bw');
    assert.deepEqual(details1.landscapes.map(item => [item.name, item.systems.join('>'), item.connected]), [['ERP', 'DEV>QAS>PRD', true], ['BW', 'BWD>BWQ>BWP', true]], 'two landscapes, each with its systems');
    assert.deepEqual(details1.landscapes[1].production, ['BWP'], 'production protection on the route into BWP');
    // Each landscape keeps its own connection.
    assert.equal((await ok(admin, '/api/admin/sap-setup')).sid, 'DEV', 'the ERP connection is unchanged');

    // ---------------------------------------------------------------------------------------------------------
    step('04 People per landscape: ALICE requests in ERP and BW, an email-only approver and a mover (KEN) only for BW; PAT and MARIA stay ERP-only');
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'ALICE', landscapeId: 'bw', roles: ['Requester']});
    await ok(admin, '/api/admin/people', {role: 'approver-email', email: bwApprover, landscapeId: 'bw'});
    const withKen = await ok(admin, '/api/admin/people', {role: 'mover', login: 'KEN', email: 'ken@example.test', landscapeId: 'bw'});
    const tags = id => withKen.people.find(p => p.id === id)?.tags || [];
    assert.deepEqual(tags('ALICE'), ['ERP: Requester', 'BW: Requester'], 'ALICE: ' + tags('ALICE'));
    assert.deepEqual(tags('PAT'), ['ERP: Approver (in TD)'], 'PAT: ' + tags('PAT'));
    assert.deepEqual(tags('KEN'), ['BW: Mover'], 'KEN: ' + tags('KEN'));
    const bwApproverId = withKen.people.find(p => p.email === bwApprover).id;
    assert.deepEqual(tags(bwApproverId), ['BW: Approver (email)'], 'BW approver: ' + tags(bwApproverId));
    // The People were added through the API: a fresh load of the setup screen shows them with their tags.
    await admin.reload();
    await admin.locator('#menu button[data-view=people]').waitFor({state: 'visible', timeout: 30000});
    await admin.locator('#menu button[data-view=people]').click();
    await admin.locator('#people-rows').getByText('BW: Approver (email)').waitFor({timeout: 30000});
    assert((await ok(admin, '/api/setup/people', {})).ok, 'every BW route has a requester and an independent approver');
    await waitFor('Email is confirmed and Finish opens', async () => (await ok(admin, '/api/setup/mail-check', {})).verification.verified, 60000, 1000);
    await ok(admin, '/api/setup/validate', {});
    const bwProposal = (await ok(admin, '/api/setup/details')).finish;
    assert.deepEqual(bwProposal.routes.filter(r => !r.proven).map(r => r.label), ['BW · BWD/100 → BWQ/200', 'BW · BWQ/200 → BWP/300'], 'only the new BW routes need a test import: ' + JSON.stringify(bwProposal.routes));
    assert.equal(bwProposal.transportId, 'BWDK900009');
    await ok(admin, '/api/setup/prove', {transportId: bwProposal.transportId, routeIds: bwProposal.pending, confirm: true});
    await waitFor('the BW test imports finish', async () => !(await ok(admin, '/api/setup')).proofRun?.running, 240000, 1000);
    assert.deepEqual((await ok(admin, '/api/setup')).proofRun.routes.map(r => r.status), ['passed', 'passed'], 'BW test imports passed');
    await ok(admin, '/api/setup/validate', {});
    await ok(admin, '/api/setup/complete', {});
    assert((await ok(admin, '/api/setup')).operational, 'one confirmation resumes operations');
    assert.equal(lockMails() - locksBefore, 1, 'the administrators were told once that operations paused');

    // ---------------------------------------------------------------------------------------------------------
    step('05 Separate queues per landscape and target, with landscape chips that fit an iPad and a phone');
    await admin.locator('#menu button[data-view=transports]').click();
    await admin.locator('#transports[data-ready="1"]').waitFor();
    const queueNames = await admin.locator('#queues .qname').allTextContents();
    assert.deepEqual(queueNames, ['ERP · QAS', 'ERP · PRD', 'BW · BWQ', 'BW · BWP'], 'one queue per landscape and target: ' + queueNames);
    assert.deepEqual(await admin.locator('#landscape-chips .chip').allTextContents(), ['All', 'ERP', 'BW']);
    await admin.locator('#landscape-chips .chip', {hasText: 'BW'}).click();
    await waitFor('only BW queues', async () => JSON.stringify(await admin.locator('#queues .qname').allTextContents()) === JSON.stringify(['BW · BWQ', 'BW · BWP']));
    await fitsEverySize(admin, 'Transports with BW chosen (administrator)', ipad.viewport);
    await admin.locator('#landscape-chips .chip', {hasText: 'All'}).click();
    await waitFor('all four queues again', async () => (await admin.locator('#queues .qname').count()) === 4);
    await guide.shot(admin, 'm-landscape-queues');
    const alice = await open(phone);
    await signInWithLink(alice, 'ALICE');
    assert.deepEqual(await alice.locator('#landscape-chips .chip').allTextContents(), ['All', 'ERP', 'BW'], 'ALICE belongs to both landscapes');
    assert.deepEqual(await layoutProblems(alice, false), [], 'requester screen with chips on a phone');
    const aliceDev = await ok(alice, '/api/dev');
    const bwOffer = aliceDev.releasedMine.filter(item => item.landscapeId === 'bw').map(item => item.transportId).sort();
    assert.deepEqual(bwOffer, ['BWDK900001', 'BWDK900005', 'BWDK900006'], 'ALICE is offered only her own released BW transports: ' + bwOffer);
    assert(aliceDev.releasedMine.some(item => item.landscapeId === 'erp'), 'and her ERP transports');
    await alice.locator('#landscape-chips .chip', {hasText: 'BW'}).tap();
    await waitFor('only BW transports listed', async () => (await alice.locator('#released-rows .row').allTextContents()).every(text => text.includes('BWDK')));
    assert.deepEqual(await layoutProblems(alice, false), [], 'requester screen with BW chosen on a phone');

    // ---------------------------------------------------------------------------------------------------------
    step('06 A BW transport moves BWD -> BWQ -> BWP with its own email approver and its own mover');
    const routes = (await ok(admin, '/api/admin/transports')).routes;
    const bwFirst = routes.find(route => route.from === 'BWD/100'), bwSecond = routes.find(route => route.from === 'BWQ/200' && !route.forceOnly);
    assert.equal(bwFirst.label, 'BW · BWD/100 → BWQ/200', 'routes are named with their landscape');
    const ken = await open(ipad);
    await signInWithLink(ken, 'KEN');
    assert.equal(await ken.locator('#landscape-chips').isVisible(), false, 'KEN belongs to one landscape: no chips');
    const request1 = await ok(alice, '/api/requests', {routeId: bwFirst.id, transportId: 'BWDK900001', reason: 'BW sales model'});
    const bwMail = await approveByEmail(bwApprover, 'BWDK900001');
    assert(String(bwMail.text).includes('Route: BW · BWD/100 → BWQ/200'), 'the approval email names the landscape');
    assert.equal(lab.mailTo(approverEmail, m => m.subject?.includes('BWDK900001')).length, 0, 'the ERP approver gets no BW approval email');
    let kenView = await waitFor('KEN sees the approved BW transport', async () => { const d = await ok(ken, '/api/dev'); return d.importQueues.find(q => q.target === 'BWQ/200')?.transports.length && d; });
    assert.deepEqual(kenView.importQueues.map(q => q.target), ['BWQ/200', 'BWP/300'], 'KEN sees only the BW queues');
    await ken.reload(); await ken.locator('#transports[data-ready="1"]').waitFor();
    await ken.locator('#queues .queue', {hasText: 'BWQ'}).getByText('Next import run:').first().waitFor();
    await ok(ken, '/api/import', {target: 'BWQ/200', requestIds: [request1.id]});
    let attempt = (await ok(ken, '/api/dev')).attempts.find(a => a.requestId === request1.id);
    assert.equal(attempt?.code, 0, 'imported into BWQ');
    await waitFor('BWDK900001 waits in the BWP queue', async () => (await ok(alice, '/api/dev')).releasedMine.some(item => item.transportId === 'BWDK900001' && item.routeId === bwSecond.id), 30000, 1000);
    const request2 = await ok(alice, '/api/requests', {routeId: bwSecond.id, transportId: 'BWDK900001', reason: 'BW sales model to production'});
    await approveByEmail(bwApprover, 'BWDK900001');
    await waitFor('approved into BWP', async () => (await ok(ken, '/api/dev')).importQueues.find(q => q.target === 'BWP/300')?.transports.length);
    await ok(ken, '/api/import', {target: 'BWP/300', requestIds: [request2.id]});
    attempt = (await ok(ken, '/api/dev')).attempts.find(a => a.requestId === request2.id);
    assert.equal(attempt?.code, 0, 'imported into BWP');
    assert.match(attempt.resultText, /Imported into BW · BWP\/300/, 'the result names the landscape');

    // ---------------------------------------------------------------------------------------------------------
    step('07 A person without a BW role never sees BW transports, and the server refuses them');
    const maria = await open(ipad);
    await signInWithLink(maria, 'MARIA');
    const mariaView = await ok(maria, '/api/dev');
    assert.deepEqual(mariaView.importQueues.map(q => q.target), ['QAS/200', 'PRD/300'], 'MARIA (ERP mover) sees only ERP queues');
    assert(!mariaView.requests.some(r => r.transportId.startsWith('BWDK')), 'no BW requests for MARIA');
    assert.equal(await maria.locator('#landscape-chips').isVisible(), false, 'MARIA belongs to one landscape: no chips');
    assert.equal((await api(maria, '/api/import', {target: 'BWQ/200', requestIds: [request1.id]})).status, 403, 'the server refuses a BW import by an ERP mover');
    assert.equal((await api(maria, '/api/transport-log?request=' + request1.id)).status, 403, 'and a BW import log');
    assert.equal((await api(alice, '/api/import', {target: 'BWQ/200', requestIds: [request1.id]})).status, 403, 'a requester cannot import');
    const kenRequest = await api(ken, '/api/requests', {routeId: bwFirst.id, transportId: 'BWDK900005', reason: 'not my role'});
    assert.equal(kenRequest.status, 403, 'a BW mover without the requester role cannot request');
    assert(!(await ok(maria, '/api/reports')).rows.some(row => String(row[0]).startsWith('BWDK')), 'reports show MARIA no BW transports');

    // ---------------------------------------------------------------------------------------------------------
    step('07b SAP HANA content inside normal ABAP transports (HTA): shown plainly; a failed HANA deployment in QAS shows the plain HANA message with the import-log extract');
    await ok(admin, '/api/admin/people', {role: 'requester', login: 'HANS', email: 'hans@example.test'});
    assert((await ok(admin, '/api/setup')).operational, 'adding a requester never pauses operations');
    const hans = await open(ipad);
    await signInWithLink(hans, 'HANS');
    const erpFirst = routes.find(route => route.from === 'DEV/100' && !route.forceOnly);
    const hanaOf = async id => (await ok(admin, '/api/dev')).requests.find(record => record.id === id);
    const h1 = await ok(hans, '/api/requests', {routeId: erpFirst.id, transportId: 'DEVK090110', reason: 'HANA sales views'});
    const h1Mail = await approveByEmail(approverEmail, 'DEVK090110');
    assert(String(h1Mail.text).includes('HANA content: package ZLAB.SALES'), 'the approval email names the HANA package');
    assert.deepEqual((await hanaOf(h1.id)).hanaContent, ['ZLAB.SALES'], 'the request records its HANA content');
    const h2 = await ok(hans, '/api/requests', {routeId: erpFirst.id, transportId: 'DEVK090111', reason: 'HANA finance views'});
    await approveByEmail(approverEmail, 'DEVK090111');
    await waitFor('both HANA requests are approved into QAS', async () => { const q = (await ok(maria, '/api/dev')).importQueues.find(item => item.target === 'QAS/200'); return q && [h1.id, h2.id].every(id => q.transports.some(t => t.requestId === id)); });
    await ok(maria, '/api/import', {target: 'QAS/200', requestIds: [h1.id, h2.id]});
    const hanaView = await ok(maria, '/api/dev');
    assert.equal(hanaView.attempts.find(a => a.requestId === h1.id)?.code, 0, 'the HANA sales views were imported and deployed');
    const hanaFailed = hanaView.attempts.find(a => a.requestId === h2.id);
    assert.equal(hanaFailed?.code, 8, 'the HANA finance views failed in QAS');
    assert.equal(hanaFailed.afterImport?.text, 'HANA deployment step failed in QAS — ask SAP Basis to check the HANA deployment log.');
    assert(hanaFailed.afterImport.extract.some(line => /^Step R \(SAP HANA deployment\) in QAS\/200: return code 8$/.test(line)), 'import-log extract: ' + hanaFailed.afterImport.extract.join(' | '));
    const failedRecord = hanaView.requests.find(record => record.id === h2.id);
    assert.equal(failedRecord.statusText, 'Failed · Return code 8');
    assert(failedRecord.statusDetail.startsWith('HANA deployment step failed in QAS'), failedRecord.statusDetail);

    // ---------------------------------------------------------------------------------------------------------
    step('07c Approved transports that left the SAP import queue are never silent: one imported in SAP (found in its import log) is recorded with SAP\'s result; one that is simply gone is shown plainly, left out of every import, and the administrators and movers are emailed');
    // Change SAP's state the way it would change outside a finished TD import (the lab state file, written atomically).
    const sapState = change => { const value = JSON.parse(fs.readFileSync(lab.stateFile, 'utf8')); change(value); const temp = lab.stateFile + '.tmp'; fs.writeFileSync(temp, JSON.stringify(value)); fs.renameSync(temp, lab.stateFile); };
    await signInAgain(alice, 'alice', passwords.ALICE);
    const aliceErpNow = async () => (await ok(alice, '/api/dev')).releasedMine.filter(item => item.routeId === erpFirst.id).map(item => item.transportId);
    for (let round = 0; round < 5 && (await aliceErpNow()).length < 2; round++) { await lab.call('generate', {count: 20}); await sleep(1500); }
    const aliceErp = await aliceErpNow();
    assert(aliceErp.length >= 2, 'ALICE has two released ERP transports waiting for QAS: ' + aliceErp);
    const [gone, foundId] = aliceErp.slice(-2);
    const goneRequest = await ok(alice, '/api/requests', {routeId: erpFirst.id, transportId: gone, reason: 'Queue check gone'});
    await approveByEmail(approverEmail, gone);
    const foundRequest = await ok(alice, '/api/requests', {routeId: erpFirst.id, transportId: foundId, reason: 'Queue check found'});
    await approveByEmail(approverEmail, foundId);
    await waitFor('both are approved and waiting for QAS', async () => { const q = (await ok(maria, '/api/dev')).importQueues.find(item => item.target === 'QAS/200'); return q && [goneRequest.id, foundRequest.id].every(id => q.transports.some(t => t.requestId === id)); });
    const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
    sapState(value => {
      value.queues.QAS = value.queues.QAS.filter(row => ![gone, foundId].includes(row.TRKORR));
      value.logs = [...(value.logs || []), ...['P', 'L', 'I', 'G'].map(code => ({TRKORR: foundId, TRCLI: '200', TRSTEP: code, RETCODE: '0000', TARSYSTEM: 'QAS', TRTIME: stamp}))];
      value.queues.PRD = [...(value.queues.PRD || []), {TRKORR: foundId, TARCLI: '300', AS4TEXT: 'Queue check found'}];
    });
    const seen = await waitFor('TD finds both changes in SAP', async () => {
      const view = await ok(maria, '/api/dev');
      const goneRecord = view.requests.find(record => record.id === goneRequest.id), foundAttempt = view.attempts.find(item => item.requestId === foundRequest.id);
      return goneRecord?.status === 'missing' && foundAttempt && {view, goneRecord, foundAttempt};
    }, 150000, 2000);
    assert.equal(seen.foundAttempt.code, 0, 'the transport imported in SAP is recorded with SAP\'s return code');
    assert.equal(seen.foundAttempt.trigger, 'Found imported in SAP import log');
    assert.equal(seen.goneRecord.statusText, 'Not in the ERP · QAS/200 import queue');
    const goneRow = seen.view.importQueues.find(item => item.target === 'QAS/200')?.transports.find(t => t.requestId === goneRequest.id);
    assert(goneRow && goneRow.missing && !goneRow.due, 'the gone transport is shown, but not offered for import');
    const goneRefused = await api(maria, '/api/import', {target: 'QAS/200', requestIds: [goneRequest.id]});
    assert.equal(goneRefused.status, 409, 'Import refuses the gone transport plainly');
    for (const address of ['admin@example.test', 'maria@example.test'])
      await lab.waitForMail(address, message => message.subject === 'Transport Desk: ' + gone + ' is no longer in the ERP · QAS/200 import queue', 30000);
    assert.equal(lab.mailTo(approverEmail, message => message.subject?.includes('is no longer in the')).length, 0, 'only administrators and movers get it');
    await maria.reload(); await maria.locator('#transports[data-ready="1"]').waitFor();
    await maria.locator('#queues .row', {hasText: gone}).getByText('Not in the ERP · QAS/200 import queue').waitFor({timeout: 30000});
    assert(await maria.locator('#queues .row', {hasText: gone}).locator('input').isDisabled(), 'its tick box cannot be ticked');
    assert(await maria.locator('#queues .row', {hasText: gone}).getByRole('button', {name: 'Add back to queue'}).isHidden(), 'a mover does not get Add back to queue');
    // An administrator puts it back with one tap on the row; it is importable again at once.
    await admin.locator('#menu button[data-view=transports]').click(); await admin.reload(); await admin.locator('#transports[data-ready="1"]').waitFor();
    const goneLine = admin.locator('#queues .row', {hasText: gone});
    await goneLine.getByRole('button', {name: 'Add back to queue'}).click();
    await goneLine.getByText('Added back to the queue.').waitFor({timeout: 30000});
    await waitFor('the transport is approved and importable again', async () => {
      const row = (await ok(admin, '/api/dev')).importQueues.find(item => item.target === 'QAS/200')?.transports.find(t => t.requestId === goneRequest.id);
      return row && !row.missing && row.due;
    }, 60000, 1000);
    assert(JSON.parse(fs.readFileSync(lab.stateFile, 'utf8')).queues.QAS.some(row => row.TRKORR === gone), 'it is back in the SAP import queue of QAS');
    const changes = JSON.parse(fs.readFileSync(path.join(dataRoot, 'queue-changes.json'), 'utf8'));
    assert(changes.some(change => change.transportId === gone && change.status === 'Completed' && /Added back from the Transports screen/.test(change.reason)), 'the change is recorded with its reason');

    // ---------------------------------------------------------------------------------------------------------
    step('08 BW after-import failure (missing source system mapping in BWQ) shows the plain BW message with the import-log extract; return code 4 is "imported with warnings"');
    // ALICE's SAP user in BW is set per landscape: first CAROL (owner of BWDK900003), then DAN (owner of BWDK900004).
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'ALICE', landscapeId: 'bw', roles: ['Requester'], sapUserId: 'CAROL'});
    await signInAgain(alice, 'alice', passwords.ALICE);
    assert((await ok(admin, '/api/setup')).operational, 'a requester\'s SAP user per landscape never pauses operations');
    const offered = (await ok(alice, '/api/dev')).releasedMine.filter(item => item.landscapeId === 'bw').map(item => item.transportId);
    assert.deepEqual(offered, ['BWDK900003'], 'with SAP user CAROL in BW, ALICE is offered CAROL\'s BW transport: ' + offered);
    assert((await ok(alice, '/api/dev')).releasedMine.some(item => item.landscapeId === 'erp'), 'her ERP SAP user stays ALICE');
    const failing = await ok(alice, '/api/requests', {routeId: bwFirst.id, transportId: 'BWDK900003', reason: 'Finance provider'});
    await approveByEmail(bwApprover, 'BWDK900003');
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'ALICE', landscapeId: 'bw', roles: ['Requester'], sapUserId: 'DAN'});
    await signInAgain(alice, 'alice', passwords.ALICE);
    const warning = await ok(alice, '/api/requests', {routeId: bwFirst.id, transportId: 'BWDK900004', reason: 'Inventory cube'});
    await approveByEmail(bwApprover, 'BWDK900004');
    await waitFor('both approved into BWQ', async () => (await ok(ken, '/api/dev')).importQueues.find(q => q.target === 'BWQ/200')?.transports.length === 2);
    await ken.reload(); await ken.locator('#transports[data-ready="1"]').waitFor();
    const bwq = ken.locator('#queues .queue', {hasText: 'BWQ'});
    if (await bwq.locator('.qbody').isHidden()) await bwq.locator('.qhead').click();
    await bwq.getByRole('button', {name: 'Import All'}).click();
    await bwq.getByText('BW after-import step failed in BWQ — ask SAP Basis to check the source system mapping and the import log.').waitFor({timeout: 60000});
    const after = await ok(ken, '/api/dev');
    const failed = after.requests.find(r => r.id === failing.id), warned = after.requests.find(r => r.id === warning.id);
    assert.equal(failed.statusText, 'Failed · Return code 8');
    assert.match(failed.statusDetail, /^BW after-import step failed in BWQ — ask SAP Basis to check the source system mapping and the import log\./);
    const failedAttempt = after.attempts.find(a => a.requestId === failing.id);
    assert(failedAttempt.afterImport.extract.some(line => /^Step R .*BWQ\/200: return code 8$/.test(line)), 'import-log extract: ' + failedAttempt.afterImport.extract.join(' | '));
    assert(failedAttempt.afterImport.extract.some(line => /RS_AFTER_IMPORT/.test(line)), 'the extract names RS_AFTER_IMPORT');
    assert.equal(warned.statusText, 'Imported with warnings · Return code 4');
    await ken.setViewportSize(phone.viewport); assert.deepEqual(await layoutProblems(ken, false), [], 'the mover screen with the BW message on a phone'); await ken.setViewportSize(ipad.viewport);
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'ALICE', landscapeId: 'bw', roles: ['Requester'], sapUserId: ''});
    await signInAgain(alice, 'alice', passwords.ALICE);

    // ---------------------------------------------------------------------------------------------------------
    step('09 Reports and emails name the landscape');
    if (guide.enabled) {
      await admin.locator('#menu button[data-view=transports]').click();
      await admin.locator('#transports[data-ready="1"]').waitFor();
      if (!(await admin.locator('#processed').getAttribute('open') !== null)) await admin.locator('#processed > summary').click();
      await guide.shot(admin, 'm-processed', '#processed');
    }
    const report = await ok(admin, '/api/reports?search=BWDK900003');
    assert(report.rows.some(row => row[4] === 'BW · BWD/100' && row[5] === 'BW · BWQ/200'), 'the register names the landscape: ' + JSON.stringify(report.rows[0]?.slice(0, 6)));
    const resultMail = await lab.waitForMail('alice@example.test', m => m.subject?.includes('BWDK900003') && /BW/.test(String(m.text)), 60000);
    assert(/BW/.test(String(resultMail.text)), 'the requester\'s email names the landscape');

    // ---------------------------------------------------------------------------------------------------------
    step('10 BW switched off in the simulator affects only BW');
    assert.equal((await (await lab.call('bw', {enabled: false})).json()).enabled, false);
    const offline = await waitFor('BW systems show as not answering', async () => { const d = await ok(admin, '/api/dev'); return d.importQueues.find(q => q.target === 'BWQ/200')?.online === false && d; }, 30000, 1000);
    assert(offline.importQueues.filter(q => ['QAS/200', 'PRD/300'].includes(q.target)).every(q => q.online), 'ERP queues still answer');
    assert.equal(offline.connectionMode, 'sap', 'TD still talks to SAP');
    assert(offline.releasedMine !== undefined && (await ok(alice, '/api/dev')).releasedMine.some(item => item.landscapeId === 'erp'), 'ERP requests can still be made');
    assert((await ok(admin, '/api/setup')).operational, 'operations continue');
    assert.equal((await (await lab.call('bw', {enabled: true})).json()).enabled, true);
    await waitFor('BW answers again', async () => (await ok(admin, '/api/dev')).importQueues.find(q => q.target === 'BWQ/200')?.online === true, 30000, 1000);

    // ---------------------------------------------------------------------------------------------------------
    step('11 Per-landscape schedule: BW gets its own run every minute; it imports at BW\'s next run, shown per queue; schedule changes never pause operations');
    const defaultNext = (await ok(admin, '/api/schedule')).next;
    const withOverride = await ok(ken, '/api/schedule', {landscapeId: 'bw', revision: 0, enabled: true, mode: 'minutes', minutes: 1, times: [], days: [0, 1, 2, 3, 4, 5, 6], date: ''});
    const bwRun = withOverride.landscapes.find(item => item.landscapeId === 'bw');
    assert(bwRun.override && bwRun.next && Date.parse(bwRun.next) - Date.now() <= 61000, 'BW runs within a minute');
    assert.equal(withOverride.landscapes.find(item => item.landscapeId === 'erp').next, defaultNext, 'ERP keeps the default schedule');
    assert((await ok(admin, '/api/setup')).operational, 'saving a schedule never pauses operations');
    const queues = (await ok(admin, '/api/dev')).importQueues;
    assert.equal(queues.find(q => q.target === 'BWQ/200').nextRunAt, bwRun.next, 'BW queue shows BW\'s next run');
    assert.equal(queues.find(q => q.target === 'QAS/200').nextRunAt, defaultNext, 'ERP queue shows the default next run');
    assert.equal((await api(maria, '/api/schedule', {landscapeId: 'bw', revision: 0, enabled: true, mode: 'minutes', minutes: 5, times: [], days: [0, 1, 2, 3, 4, 5, 6], date: ''})).status, 403, 'an ERP mover cannot change the BW schedule');
    const scheduled = await ok(alice, '/api/requests', {routeId: bwFirst.id, transportId: 'BWDK900005', reason: 'Scheduled BW import'});
    await approveByEmail(bwApprover, 'BWDK900005');
    const auto = await waitFor('BWDK900005 imports at BW\'s next run', async () => (await ok(admin, '/api/dev')).attempts.find(a => a.requestId === scheduled.id), 150000, 2000);
    assert.equal(auto.trigger, 'Scheduled', 'imported by the BW schedule');
    assert(Date.parse(auto.at) >= Date.parse(bwRun.next) - 1000, 'not before BW\'s scheduled run');
    const back = await ok(ken, '/api/schedule', {landscapeId: 'bw', useDefault: true, revision: 0, enabled: true, mode: 'minutes', minutes: 1, times: [], days: [0], date: ''});
    assert.equal(back.landscapes.find(item => item.landscapeId === 'bw').override, false, 'BW follows the default schedule again');
    assert((await ok(admin, '/api/setup')).operational, 'still operational');
    await admin.locator('#menu button[data-view=schedule]').click();
    await admin.locator('#schedule-landscape').waitFor();
    await fitsEverySize(admin, 'Schedule with the landscape choice', ipad.viewport);
    await guide.shot(admin, 'm-schedule', '#schedule');

    // ---------------------------------------------------------------------------------------------------------
    step('12 SAP BTP (Cloud Transport Management): landscape added with the lab service key and CA; wrong key and wrong CA refused plainly; an export-only key cannot import; queues read from cTMS; an uploaded lab app is requested, approved and imported with the right namedUser; a failure in BTP-TEST shows the cTMS log; cTMS off affects only BTP; the service key never appears in logs');
    const ctmsRoot = path.join(lab.tmp, 'ctms'), ctms = require('./TD-Simulator/ctms/setup.cjs');
    await ctms.action(ctmsRoot, 'ctms-switch', {enabled: true});
    const lab_ = await waitFor('the lab Cloud Transport Management answers', async () => { const s = await ctms.status(ctmsRoot); return s.answering && s; }, 30000, 500);
    const operatorKey = JSON.parse(lab_.serviceKey), exportKey = JSON.parse(lab_.exportOnlyKey), btpCa = fs.readFileSync(lab_.ca, 'utf8');
    const otherCa = fs.readFileSync((await require('./TD-Simulator/tickets/setup.cjs').prepare(path.join(lab.tmp, 'tickets'))) && path.join(lab.tmp, 'tickets', 'tls', 'root.crt'), 'utf8');
    // Add the landscape in Setup (the screen shows the SAP BTP connection form, not the RFC form).
    await admin.locator('#menu button[data-view=setup]').click();
    await admin.locator('#steps li button').first().click();
    await admin.locator('#setup-title').getByText('Connect to SAP', {exact: true}).waitFor({timeout: 30000});
    if (!(await admin.locator('#landscapes-card').evaluate(card => card.open))) await admin.locator('#landscapes-card summary').click();
    await admin.locator('#add-landscape-form [name=name]').fill('BTP');
    await admin.locator('#add-landscape-form [name=type]').selectOption('btp');
    await admin.locator('#add-landscape-button').click();
    await admin.locator('#landscapes-status.ok').waitFor({timeout: 30000});
    await admin.locator('#btp-form').waitFor({state: 'visible', timeout: 30000});
    assert(await admin.locator('#sap-form').isHidden(), 'a BTP landscape shows its own connection form, not the SAP RFC form');
    assert(await admin.locator('#btp-form [name=serviceKey] + .reveal-toggle').isVisible(), 'the service key field has the eye button');
    assert.match((await ok(admin, '/api/setup')).lockReason, /BTP was added/, 'adding the BTP landscape pauses operations once and says so');
    const btpConnect = body => api(admin, '/api/setup/btp', {landscapeId: 'btp', ...body});
    let refused = await btpConnect({serviceKey: JSON.stringify({...operatorKey, uaa: {...operatorKey.uaa, clientsecret: 'wrong-secret'}}), ca: btpCa});
    assert(refused.status === 400 && /refused the service key/.test(refused.body.error), 'a wrong service key is refused plainly: ' + JSON.stringify(refused.body));
    refused = await btpConnect({serviceKey: JSON.stringify(operatorKey)});
    assert(refused.status >= 400 && /does not trust the certificate/.test(refused.body.error), 'no CA file: refused plainly: ' + JSON.stringify(refused.body));
    refused = await btpConnect({serviceKey: JSON.stringify(operatorKey), ca: otherCa});
    assert(refused.status >= 400 && /does not trust the certificate/.test(refused.body.error), 'a wrong CA file is refused plainly: ' + JSON.stringify(refused.body));
    assert.equal((await btpConnect({serviceKey: '{"not": "a key"}', ca: btpCa})).status, 400, 'something that is not a service key is refused');
    // First with the export-only key: TD can read the nodes, but SAP refuses the import (its instance plan has no import right).
    const connected = await ok(admin, '/api/setup/btp', {landscapeId: 'btp', serviceKey: JSON.stringify(exportKey), ca: btpCa});
    assert.deepEqual(connected.nodes.map(node => node.name + ' ' + node.forwardMode), ['BTP-DEV AUTO', 'BTP-TEST ON_SUCCESS', 'BTP-PROD MANUAL'], 'nodes in delivery order with cTMS forward modes');
    assert(!JSON.stringify(connected).includes(exportKey.uaa.clientsecret), 'the service key is never sent back');
    await ok(admin, '/api/setup/btp/routes', {landscapeId: 'btp', nodes: ['BTP-DEV', 'BTP-TEST', 'BTP-PROD'], production: ['BTP-PROD']});
    const btpRoutes = (await ok(admin, '/api/admin/transports')).routes.filter(route => route.landscapeId === 'btp' || /^BTP · /.test(route.label));
    const btpFirst = btpRoutes.find(route => route.from === 'BTP-DEV'), btpSecond = btpRoutes.find(route => route.from === 'BTP-TEST');
    assert(btpFirst && btpSecond, 'two BTP routes: ' + JSON.stringify(btpRoutes.map(route => route.label)));
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'ALICE', landscapeId: 'btp', roles: ['Requester']});
    const btpApprover = 'btp.approver@example.test';
    await ok(admin, '/api/admin/people', {role: 'approver-email', email: btpApprover, landscapeId: 'btp'});
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'KEN', landscapeId: 'btp', roles: ['Mover']});
    assert((await ok(admin, '/api/setup/people', {})).ok, 'BTP routes have a requester and an approver');
    await waitFor('Email is confirmed and Finish opens', async () => (await ok(admin, '/api/setup/mail-check', {})).verification.verified, 60000, 1000);
    await ok(admin, '/api/setup/validate', {});
    let btpProposal = (await ok(admin, '/api/setup/details')).finish;
    assert.deepEqual(btpProposal.pending, [btpFirst.id, btpSecond.id], 'only the BTP routes need test imports');
    await ok(admin, '/api/setup/prove', {transportId: '101', routeIds: btpProposal.pending, confirm: true});
    await waitFor('the export-only test import ends', async () => !(await ok(admin, '/api/setup')).proofRun?.running, 120000, 1000);
    const deniedRun = (await ok(admin, '/api/setup')).proofRun;
    assert.equal(deniedRun.routes[0].status, 'failed', 'the export-only key cannot import');
    assert.match(deniedRun.routes[0].text, /may not do this in Cloud Transport Management.*"standard" or "transport_operator"/, 'plain reason: ' + deniedRun.routes[0].text);
    // Then the key of a service instance that may import (a setup change: the routes are confirmed again).
    await ok(admin, '/api/setup/wizard', {to: 0});
    await ok(admin, '/api/setup/btp', {landscapeId: 'btp', serviceKey: JSON.stringify(operatorKey)});
    await ok(admin, '/api/setup/btp/routes', {landscapeId: 'btp', nodes: ['BTP-DEV', 'BTP-TEST', 'BTP-PROD'], production: ['BTP-PROD']});
    assert((await ok(admin, '/api/setup/people', {})).ok);
    await waitFor('Email is confirmed and Finish opens again', async () => (await ok(admin, '/api/setup/mail-check', {})).verification.verified, 60000, 1000);
    await ok(admin, '/api/setup/validate', {});
    btpProposal = (await ok(admin, '/api/setup/details')).finish;
    assert(btpProposal.transports.some(item => item.id === '103'), 'the queue of BTP-TEST is read from cTMS: ' + JSON.stringify(btpProposal.transports));
    await ok(admin, '/api/setup/prove', {transportId: '103', routeIds: btpProposal.pending, confirm: true});
    await waitFor('the BTP test imports finish', async () => !(await ok(admin, '/api/setup')).proofRun?.running, 120000, 1000);
    assert.deepEqual((await ok(admin, '/api/setup')).proofRun.routes.map(r => r.status), ['passed', 'passed'], 'test imports into BTP-TEST and (after cTMS forwarded it) BTP-PROD: ' + JSON.stringify((await ok(admin, '/api/setup')).proofRun.routes));
    await ok(admin, '/api/setup/validate', {}); await ok(admin, '/api/setup/complete', {});
    assert((await ok(admin, '/api/setup')).operational, 'one confirmation resumes operations');
    // A CI/CD pipeline uploads an app; ALICE requests it, the BTP approver approves by email, KEN imports it.
    const uploaded = (await ctms.action(ctmsRoot, 'ctms-upload', {namedUser: 'ALICE', name: 'td-test-app'})).uploaded, appId = String(uploaded.transportRequestId);
    await signInAgain(alice, 'alice', passwords.ALICE);
    await waitFor('the uploaded app is offered to ALICE', async () => (await ok(alice, '/api/dev')).releasedMine.some(item => item.transportId === appId && item.routeId === btpFirst.id), 60000, 1000);
    const btpRequest = await ok(alice, '/api/requests', {routeId: btpFirst.id, transportId: appId, reason: 'New test app'});
    const btpMail = await approveByEmail(btpApprover, appId);
    assert(String(btpMail.text).includes('BTP · BTP-DEV → BTP-TEST'), 'the approval email names the BTP route');
    await signInAgain(ken, 'ken', passwords.KEN);
    await waitFor('KEN sees the approved BTP request', async () => (await ok(ken, '/api/dev')).importQueues.find(q => q.target === 'BTP-TEST')?.transports.some(t => t.requestId === btpRequest.id), 60000, 1000);
    await ok(ken, '/api/import', {target: 'BTP-TEST', requestIds: [btpRequest.id]});
    const btpAttempt = (await ok(ken, '/api/dev')).attempts.find(a => a.requestId === btpRequest.id);
    assert.equal(btpAttempt?.code, 0, 'imported into BTP-TEST: ' + JSON.stringify(btpAttempt));
    const actions = JSON.parse(fs.readFileSync(path.join(ctmsRoot, 'data.json'), 'utf8')).actions;
    assert.equal(actions.find(action => action.transportRequests.some(tr => String(tr.id) === appId))?.triggeredByNamedUser, 'KEN', 'cTMS records KEN (his BTP user) as the named user of the import');
    // A failed deployment in BTP-TEST (lab request 102 of BOB): the plain result with the cTMS log text.
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'ALICE', landscapeId: 'btp', roles: ['Requester'], sapUserId: 'BOB'});
    await signInAgain(alice, 'alice', passwords.ALICE);
    const btpFail = await ok(alice, '/api/requests', {routeId: btpFirst.id, transportId: '102', reason: 'Leave request app'});
    await approveByEmail(btpApprover, '102');
    await waitFor('the failing BTP request is approved', async () => (await ok(ken, '/api/dev')).importQueues.find(q => q.target === 'BTP-TEST')?.transports.some(t => t.requestId === btpFail.id), 60000, 1000);
    await ok(ken, '/api/import', {target: 'BTP-TEST', requestIds: [btpFail.id]});
    const failView = await ok(ken, '/api/dev'), failAttempt = failView.attempts.find(a => a.requestId === btpFail.id);
    assert.equal(failAttempt?.code, 8, 'the deployment error is a failed import');
    assert.match(failAttempt.afterImport?.text || '', /^Import failed in BTP-TEST — Cloud Transport Management says: Deployment of leave-request_2\.1\.0\.mtar failed/, 'plain result: ' + failAttempt.afterImport?.text);
    assert(failView.requests.find(r => r.id === btpFail.id).statusText.startsWith('Failed'), 'shown as failed');
    await ok(admin, '/api/admin/people/landscape-roles', {id: 'ALICE', landscapeId: 'btp', roles: ['Requester'], sapUserId: ''});
    // cTMS switched off: only BTP is affected.
    await ctms.action(ctmsRoot, 'ctms-switch', {enabled: false});
    const btpDown = await waitFor('BTP queues show as not answering', async () => { const d = await ok(admin, '/api/dev'); return d.importQueues.find(q => q.target === 'BTP-TEST')?.online === false && d; }, 60000, 1000);
    assert(btpDown.importQueues.filter(q => ['QAS/200', 'BWQ/200'].includes(q.target)).every(q => q.online), 'ERP and BW queues still answer');
    assert((await ok(admin, '/api/setup')).operational, 'operations continue');
    // The service key secret is never written in clear anywhere TD writes (the vault is encrypted).
    const secret = operatorKey.uaa.clientsecret, files = [];
    const walk = dir => { for (const entry of fs.readdirSync(dir, {withFileTypes: true})) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else if (entry.isFile()) files.push(full); } };
    walk(path.join(lab.home, '.transportdesk-cs'));
    const leaks = files.filter(file => fs.statSync(file).size < 20_000_000 && fs.readFileSync(file).includes(secret));
    assert.deepEqual(leaks, [], 'the service key secret is in no TD log or data file');

    assert.deepEqual(errors, [], 'no browser errors');
    console.log('PASS TD 0.5.7 landscapes: upgrade without pause, BW landscape, roles per landscape enforced by the server, BW messages and per-landscape schedule');
  } catch (failure) {
    console.error(failure);
    if (lab?.tmp) try { console.error('Server log tail:\n' + execFileSync('sh', ['-c', 'tail -40 "$0"/home/.transportdesk-cs/*.log 2>/dev/null || true', lab.tmp], {encoding: 'utf8'})); } catch {}
    process.exitCode = 1;
  } finally {
    await lab?.stop(browser);
    fs.rmSync(baseline, {recursive: true, force: true});
  }
})();

