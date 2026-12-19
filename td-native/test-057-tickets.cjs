// TD 0.5.7 tickets (items 10, 11, 20): ticket numbers with Jira / ServiceNow links, status notes posted to the ticket,
// the ticket outage alert, and approving from the ticket — against the lab ticket simulator in TD Simulator
// (pretend Jira on 8791, pretend ServiceNow on 8792). Plain-English checks; the first failure stops the test.
// Runs on GitHub with the proven 0.5.6.5 test list (td-e2e.yml). It needs the lab ports 8780, 8781, 3300-3302, 8791 and 8792.
const fs = require('node:fs'), path = require('node:path'), https = require('node:https'), assert = require('node:assert/strict');
const {startLab, browserEngine, fitsEverySize, sleep, labPassword, gatewayToken} = require('./test-lab.cjs');

const origin = 'https://127.0.0.1:23765', serverUrl = 'https://127.0.0.1:23766', smtpPort = 23465;
const mailAddress = 'td-tickets@example.test', brunoEmail = 'bruno.approver@example.test';
const adminPassword = 'Zebra!River-83-Lab', passwords = {ALICE: 'Cedar!Harbor-41-Lab', PAT: 'Willow!Creek-61-Lab', MARIA: 'Summit!Meadow-27-Lab', ADMIN2: 'Granite!Falls-52-Lab'};
const waitFor = async (label, check, ms = 30000, step = 500) => { const until = Date.now() + ms; while (Date.now() < until) { const value = await check(); if (value) return value; await sleep(step); } throw Error('Timed out: ' + label); };
const pass = text => console.log('PASS ' + text);

(async () => {
  let lab, browser; const errors = [];
  try {
    console.log('Tickets: Jira and ServiceNow links, status notes, outage alert and approvals in the ticket');
    const clockFile = path.join(require('node:os').tmpdir(), 'td-057-clock-' + process.pid);
    fs.writeFileSync(clockFile, '0');
    const advance = minutes => fs.writeFileSync(clockFile, String(Number(fs.readFileSync(clockFile, 'utf8')) + minutes * 60_000));
    lab = await startLab({name: 'tickets', origin, serverUrl, smtpPort, mailAddress, generate: 120,
      env: {TD_SCHEDULER_MS: '600000', TD_TICKET_CHECK_MS: '1500', TD_TICKET_TICK_MS: '500', TD_TEST_CLOCK: clockFile}});
    const ticketsRoot = path.join(lab.tmp, 'tickets'), simulator = require('./TD-Simulator/tickets/setup.cjs');
    const switchTickets = async enabled => {
      const status = await simulator.action(ticketsRoot, 'tickets-switch', {enabled});
      await waitFor('the ticket simulator is ' + (enabled ? 'answering' : 'closed'), async () => (await simulator.status(ticketsRoot)).answering === enabled, 30000);
      return status;
    };
    const sim = await switchTickets(true);
    const ca = fs.readFileSync(sim.ca, 'utf8'), apiAccount = sim.api;   // 0.5.7.3: one technical API account; the people are the TD people
    const labGet = (port, route) => new Promise((resolve, reject) => https.get({host: '127.0.0.1', port, path: route, ca}, response => { let text = ''; response.on('data', c => { text += c; }); response.on('end', () => resolve({status: response.statusCode, text})); }).on('error', reject));
    const apiCalls = async () => { const [j, s] = await Promise.all([labGet(8791, '/lab/stats'), labGet(8792, '/lab/stats')]); return JSON.parse(j.text).jira + JSON.parse(s.text).servicenow; };
    const jiraPage = async key => (await labGet(8791, '/browse/' + key)).text;
    const snPage = async number => (await labGet(8792, '/nav_to.do?uri=' + encodeURIComponent('change_request.do?sysparm_query=number=' + number))).text;
    const labAct = (port, route, form) => new Promise((resolve, reject) => { const body = new URLSearchParams(form).toString();
      const request = https.request({host: '127.0.0.1', port, path: route, method: 'POST', ca, headers: {'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body)}}, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
      request.on('error', reject); request.end(body); });
    pass('the ticket simulator answers on Jira 8791 and ServiceNow 8792 with its own lab CA');
    await labAct(8791, '/lab/jira-generate', {count: '5'}); await labAct(8792, '/lab/servicenow-generate', {count: '5'});
    const jiraList = (await labGet(8791, '/')).text, snList = (await labGet(8792, '/')).text;
    assert(jiraList.includes('LAB-110') && jiraList.includes('Add 5 lab tickets') && /LAB-110<\/a>[^<]*<span class="st">To Do/.test(jiraList), 'Jira list: 5 more lab tickets, LAB-106 to LAB-110, To Do');
    assert(snList.includes('CHG0030010') && snList.includes('Add 5 lab tickets'), 'ServiceNow list: 5 more change requests, up to CHG0030010');
    assert((await jiraPage('LAB-110')).includes('LAB-110') && (await snPage('CHG0030010')).includes('CHG0030010'), 'the new lab tickets open like the others');
    pass('the lab ticket lists show every ticket with its status, and Add 5 lab tickets adds more in Jira and ServiceNow');

    const engine = await browserEngine(); browser = engine.browser;
    const {ipad, phone} = engine;
    const open = async kind => { const context = await browser.newContext(kind); const page = await context.newPage(); page.on('pageerror', failure => errors.push(failure.message)); page.on('dialog', dialog => { errors.push('dialog: ' + dialog.message()); dialog.dismiss(); }); return page; };
    const api = (page, route, data) => page.evaluate(async ({route, data}) => { const r = await fetch(route, {method: data === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}); return {status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text()}; }, {route, data});
    const ok = async (page, route, data) => { const result = await api(page, route, data); assert(result.status < 300, route + ': ' + JSON.stringify(result.body)); return result.body; };

    // ---- Setup through the setup endpoints (the setup screens have their own test) ----
    const admin = await open(ipad);
    await admin.goto(origin);
    await ok(admin, '/auth/first-start', {licenseKey: lab.keys.license, setupKey: lab.keys.admin, login: 'WROSALES', email: 'admin@example.test', password: adminPassword});
    const found = await ok(admin, '/api/setup/connect', {sid: 'DEV', client: '100', sysnr: '00', host: '127.0.0.1', user: 'TDLAB', password: labPassword});
    await ok(admin, '/api/setup/routes', {routes: found.review.routes.map(route => ({key: route.key, use: true, approval: true, production: route.production})), systems: [{key: 'PRD', client: '300'}]});
    for (const who of [{role: 'requester', login: 'ALICE', email: 'alice@example.test'}, {role: 'approver-email', email: brunoEmail},
      {role: 'approver-td', login: 'PAT', email: 'pat@example.test'}, {role: 'mover', login: 'MARIA', email: 'maria@example.test'},
      {role: 'admin', login: 'ADMIN2', email: 'admin2@example.test'}]) await ok(admin, '/api/admin/people', who);
    assert((await ok(admin, '/api/setup/people', {})).ok, 'people complete');
    await ok(admin, '/api/setup/mail', {provider: 'gateway', address: mailAddress, smtpHost: '127.0.0.1', smtpPort: String(smtpPort), smtpSecure: true, smtpFrom: mailAddress, imapAddress: mailAddress, smtpUser: '', smtpPassword: '', gatewayToken});
    await waitFor('the setup test email arrives', async () => (await ok(admin, '/api/setup/mail-check', {})).verification.verified, 60000, 1000);
    await ok(admin, '/api/setup/validate', {});
    const proposal = (await ok(admin, '/api/setup/details')).finish;
    await ok(admin, '/api/setup/prove', {transportId: proposal.transportId, routeIds: proposal.pending, confirm: true});
    await waitFor('the test import finishes', async () => !(await ok(admin, '/api/setup')).proofRun?.running, 240000, 1000);
    const confirm = async () => { await ok(admin, '/api/setup/validate', {}); await ok(admin, '/api/setup/complete', {}); assert((await ok(admin, '/api/setup')).operational, 'operations run'); };
    await confirm();
    const routes = (await ok(admin, '/api/admin/transports')).routes, devRoute = routes.find(route => route.from.startsWith('DEV/'));
    const signIn = async (kind, id) => {
      const page = await open(kind);
      const mail = await lab.waitForMail(id.toLowerCase() + '@example.test', message => message.subject === 'Transport Desk: set your password');
      await page.goto(mail.text.match(/https:\/\/\S+\?set-password=\S+/)[0]);
      await page.locator('#set-password-form [name=password]').fill(passwords[id]);
      await page.locator('#set-password-save').click();
      await page.locator('#transports[data-ready="1"]').waitFor({state: 'visible', timeout: 30000});
      return page;
    };
    const alice = await signIn(ipad, 'ALICE'), maria = await signIn(ipad, 'MARIA'), pat = await signIn(phone, 'PAT');
    const catalog = (await ok(admin, '/api/admin/transports'));
    const queue = catalog.queues[devRoute.to].filter(id => id !== proposal.transportId);
    const free = catalog.catalog.filter(item => item.owner === 'ALICE' && /^Released/.test(item.status) && queue.includes(item.id)).map(item => item.id);
    assert(free.length >= 9, 'ALICE has enough released transports waiting for QAS: ' + free.length);
    const request = (page, transportId, ticket, reason = 'Ticket test') => api(page, '/api/requests', {routeId: devRoute.id, transportId, reason, ...(ticket !== undefined ? {ticket} : {})});
    const recordOf = async (page, transportId) => (await ok(page, '/api/dev')).requests.find(item => item.transportId === transportId);
    const tickets = await ok(admin, '/api/admin/tickets');
    assert.equal(tickets.settings.system, 'none', 'no ticket system by default');
    const pathsBefore = (await ok(alice, '/api/dev')).tickets;
    assert.equal(pathsBefore.system, 'none');
    await alice.reload(); await alice.locator('#transports[data-ready="1"]').waitFor();
    assert(await alice.locator('#ticket-field').isHidden(), 'without a ticket system the request form has no ticket field');
    pass('None (the default after setup): no ticket field and no calls');

    // ---- Links only ----
    const jiraLink = sim.jiraLink, snLink = sim.serviceNowLink;
    const callsAtStart = await apiCalls();
    let saved = await ok(admin, '/api/admin/tickets', {system: 'jira', link: jiraLink});
    assert.equal(saved.settings.apiReady, false); assert.equal(saved.inUse, false);
    assert((await ok(admin, '/api/setup')).operational, 'saving the ticket setting never pauses operations');
    await alice.reload(); await alice.locator('#transports[data-ready="1"]').waitFor();
    assert(await alice.locator('#ticket-field').isVisible(), 'the request form asks for a ticket');
    const [t1, t2, t3, t4, t5, t6, t7, t8, t9] = free.slice(-9);
    const bad = await request(alice, t1, 'bad ticket!');
    assert.equal(bad.status, 400); assert.match(bad.body.error, /ticket number of up to 40/);
    assert.equal((await request(alice, t1, 'X'.repeat(41))).status, 400, 'a ticket longer than 40 characters is refused');
    pass('an invalid ticket number is refused with a plain reason');
    await ok(admin, '/api/admin/tickets', {system: 'jira', link: jiraLink, required: true});
    const missing = await request(alice, t1, '');
    assert.equal(missing.status, 400); assert.match(missing.body.error, /made it required/);
    await alice.reload(); await alice.locator('#transports[data-ready="1"]').waitFor();
    if (await alice.locator('#released .more-rows').isVisible()) await alice.locator('#released .more-rows').click();
    await alice.locator('#released-rows .row', {hasText: t1}).locator('input').check();
    await alice.locator('#request-form [name=reason]').fill('Ticket test');
    await alice.locator('#request-send').click();
    await alice.locator('#request-status.error').getByText('Enter the ticket number').waitFor();
    pass('Ticket required: a request without a ticket cannot be sent and the form says why');
    await alice.locator('#request-form [name=ticket]').fill('LAB-101');
    await alice.locator('#request-send').click();
    await alice.locator('#request-status.ok').getByText('Requested ' + t1).waitFor({timeout: 30000});
    let r1 = await recordOf(alice, t1);
    assert.equal(r1.ticket, 'LAB-101'); assert.equal(r1.ticketUrl, jiraLink.replace('{ticket}', 'LAB-101'));
    const link = alice.locator('#request-rows .row', {hasText: t1}).locator('.ticket-ref a');
    await link.waitFor();
    assert.equal(await link.getAttribute('target'), '_blank');
    const [jiraTab] = await Promise.all([alice.context().waitForEvent('page'), link.click()]);
    await jiraTab.waitForLoadState();
    assert.equal(jiraTab.url(), 'https://127.0.0.1:8791/browse/LAB-101');
    assert.match(await jiraTab.locator('h1').textContent(), /Pricing report update/);
    await jiraTab.close();
    // The normal screen (the list was opened with Show all above): a fresh load shows the usual first rows.
    await alice.reload(); await alice.locator('#transports[data-ready="1"]').waitFor();
    await alice.locator('#request-rows .ticket-ref a').first().waitFor();
    await fitsEverySize(alice, 'Requester with a ticket field and a ticket link', ipad.viewport);
    pass('the ticket shows as a link on the requester screen and opens the right Jira page in a new tab; the screen fits an iPad and a phone');
    await sleep(3000);
    assert.equal(await apiCalls(), callsAtStart, 'a links-only setup makes no calls to the ticket system');
    pass('links only: TD never calls the ticket system');
    // The requester changes the ticket until it is approved.
    const changed = await ok(alice, '/api/requests/ticket', {id: r1.id, ticket: 'LAB-105'});
    assert.equal(changed.ticket, 'LAB-105');
    await ok(alice, '/api/requests/ticket', {id: r1.id, ticket: 'LAB-101'});
    assert.equal((await api(maria, '/api/requests/ticket', {id: r1.id, ticket: 'LAB-102'})).status, 403, 'only the requester changes the ticket');
    pass('the requester can change the ticket until approval; nobody else can');
    const approvalMail = await lab.waitForMail(brunoEmail, message => message.subject?.startsWith('Approve ' + t1));
    assert.match(approvalMail.text, /Ticket: LAB-101 https:\/\/127\.0\.0\.1:8791\/browse\/LAB-101/);
    assert.match(approvalMail.html, /<a href="https:\/\/127\.0\.0\.1:8791\/browse\/LAB-101">LAB-101<\/a>/);
    const received = await lab.waitForMail('alice@example.test', message => message.subject === 'Transport Desk: ' + t1 + ' — received');
    assert.match(received.text, /Ticket: LAB-101 https:\/\/127\.0\.0\.1:8791\/browse\/LAB-101/);
    pass('the ticket and its link are in the approval email and the requester email');

    // ---- Post status with the API: Test connection good and bad ----
    let test = await ok(admin, '/api/admin/tickets/test', {system: 'jira', link: jiraLink, account: apiAccount.jiraEmail, secret: 'wrong-token', ca});
    assert.equal(test.ok, false); assert.match(test.text, /refused the sign-in/);
    test = await ok(admin, '/api/admin/tickets/test', {system: 'jira', link: jiraLink, account: apiAccount.jiraEmail, secret: apiAccount.jiraToken});
    assert.equal(test.ok, false); assert.match(test.text, /does not trust the certificate/);
    test = await ok(admin, '/api/admin/tickets/test', {system: 'jira', link: jiraLink, account: apiAccount.jiraEmail, secret: apiAccount.jiraToken, ca});
    assert.equal(test.ok, true, test.text); assert.match(test.text, /Connected to Jira at 127\.0\.0\.1:8791 as Transport Desk \(API account\)/);
    pass('Test connection: wrong password and missing CA are named plainly; the right values connect');
    const token = apiAccount.jiraToken;
    saved = await ok(admin, '/api/admin/tickets', {system: 'jira', link: jiraLink, required: false, postStatus: true, account: apiAccount.jiraEmail, secret: token, ca, alertMinutes: 10});
    assert.equal(saved.settings.apiReady, true); assert.equal(saved.settings.caInstalled, true); assert.equal(saved.settings.secretSaved, true);
    assert(!JSON.stringify(saved).includes(token), 'the token never comes back to the browser');
    assert((await ok(admin, '/api/setup')).operational, 'Post status never pauses operations');

    // Approve t1 by email reply: TD posts "approved" and "released" notes, the mover imports, TD posts "imported".
    assert.equal(await lab.incoming('Re: ' + approvalMail.subject, brunoEmail, 'APPROVE'), 202);
    await waitFor('t1 is approved', async () => (await recordOf(alice, t1)).approvals.length === 1);
    await waitFor('approval and release notes on LAB-101', async () => /Approved by Bruno Approver/.test(await jiraPage('LAB-101')) && /Released for import into QAS\/200/.test(await jiraPage('LAB-101')), 30000);
    const queueRow = maria.locator('#queues .row', {hasText: t1});
    await maria.reload(); await queueRow.waitFor({timeout: 30000});
    assert.equal(await queueRow.locator('.ticket-ref a').getAttribute('href'), 'https://127.0.0.1:8791/browse/LAB-101', 'the mover sees the ticket link');
    const imported = await ok(maria, '/api/import', {target: devRoute.to, requestIds: [r1.id]});
    assert.equal(imported.results[0].error, undefined, JSON.stringify(imported));
    await waitFor('import note on LAB-101', async () => /Imported into QAS\/200/.test(await jiraPage('LAB-101')), 30000);
    pass('status comments appear on the Jira ticket page: approved, released for import, imported');
    const result = await lab.waitForMail('alice@example.test', message => message.subject === 'Transport Desk: ' + t1 + ' — result');
    assert.match(result.text, /Ticket: LAB-101/);
    const approved = await lab.waitForMail('alice@example.test', message => message.subject === 'Transport Desk: ' + t1 + ' — approved');
    assert.match(approved.text, /Ticket: LAB-101/);
    pass('the ticket is in the approval and import result emails');

    // Reports, search, filter and CSV.
    const report = await ok(admin, '/api/reports?ticket=LAB-101');
    assert.equal(report.rows.length, 1);
    const at = name => report.columns.indexOf(name);
    assert.equal(report.rows[0][at('Ticket')], 'LAB-101'); assert.equal(report.rows[0][at('Ticket link')], 'https://127.0.0.1:8791/browse/LAB-101');
    assert.equal((await ok(admin, '/api/reports?search=lab-101')).rows.length, 1, 'search finds the ticket');
    const csv = await api(admin, '/api/reports?format=csv&ticket=LAB-101');
    assert.match(csv.body, /"Ticket","Ticket link"/); assert.match(csv.body, /"LAB-101","https:\/\/127\.0\.0\.1:8791\/browse\/LAB-101"/);
    await admin.goto(origin); await admin.locator('#menu').waitFor({state: 'visible'});
    await admin.locator('#menu [data-view=reports]').click();
    await admin.locator('#report-filters [name=search]').fill('LAB-101');
    await admin.locator('#report-show').click();
    await admin.locator('#report-rows .ticket-ref a', {hasText: 'LAB-101'}).waitFor();
    await fitsEverySize(admin, 'Reports with a ticket', ipad.viewport);
    pass('Reports: ticket column, link, search, filter and CSV export');

    // ---- Simulator OFF: approvals and imports continue; notes wait; outage alert once ----
    const adminMails = () => lab.messages.filter(message => /ticket system|Jira is not answering|Jira answers again/i.test(message.subject || ''));
    await switchTickets(false);
    assert.equal((await request(alice, t2, 'LAB-102')).status, 201);
    const mail2 = await lab.waitForMail(brunoEmail, message => message.subject?.startsWith('Approve ' + t2));
    assert.equal(await lab.incoming('Re: ' + mail2.subject, brunoEmail, 'APPROVE'), 202);
    const r2 = await waitFor('t2 is approved while Jira is off', async () => { const record = await recordOf(alice, t2); return record.approvals.length === 1 && record; });
    const imported2 = await ok(maria, '/api/import', {target: devRoute.to, requestIds: [r2.id]});
    assert.equal(imported2.results[0].error, undefined, 'the import is not blocked by the ticket system');
    await waitFor('status notes wait', async () => (await ok(admin, '/api/admin/tickets')).notes.waiting >= 3, 30000);
    pass('ticket simulator OFF never blocks approval or import; the status notes wait');
    await sleep(4000);
    assert.equal(adminMails().length, 0, 'a short outage sends nothing');
    advance(11);
    await waitFor('the outage alert', async () => adminMails().length >= 2, 30000);
    await sleep(4000);
    const down = adminMails();
    assert.deepEqual(down.map(m => m.to.value[0].address).sort(), ['admin2@example.test', 'admin@example.test'], 'exactly one email to every administrator and no one else');
    assert.match(down[0].subject, /Jira is not answering/);
    assert.match(down[0].text, /https:\/\/127\.0\.0\.1:8791 since .+ \(TD Server time\)/);
    assert.match(down[0].text, /Last error: TD cannot reach Jira at 127\.0\.0\.1:8791: the connection was refused\./);
    assert.match(down[0].text, /Status notes waiting to be posted to tickets: [1-9]/);
    assert.match(down[0].text, /nothing is approved automatically/);
    assert.match(down[0].text, /Imports and all other approvals continue/);
    const adminDev = await ok(admin, '/api/dev'), aliceDev = await ok(alice, '/api/dev');
    assert.match(adminDev.ticketAlert, /Jira is not answering since/); assert.equal(aliceDev.ticketAlert, '', 'only administrators see the banner');
    await admin.locator('#menu [data-view=transports]').click();
    await admin.locator('#ticket-alert').getByText('Jira is not answering since').waitFor();
    advance(30); await sleep(4000);
    assert.equal(adminMails().length, 2, 'no repeats during one outage');
    assert((await ok(admin, '/api/setup')).operational, 'the outage never pauses operations');
    pass('outage longer than the alert time: exactly ONE email to every administrator with system, since-time, last error and what is affected; admin banner; no repeats');
    await switchTickets(true);
    await waitFor('the back-up email', async () => adminMails().length >= 4, 30000);
    await sleep(3000);
    const up = adminMails().slice(2);
    assert.equal(up.length, 2); assert.match(up[0].subject, /Jira answers again/); assert.match(up[0].text, /answers again after 4\d minutes/);
    await waitFor('the waiting notes are posted', async () => /Imported into QAS\/200/.test(await jiraPage('LAB-102')), 30000);
    assert.equal((await ok(admin, '/api/admin/tickets')).notes.waiting, 0);
    assert.equal((await ok(admin, '/api/dev')).ticketAlert, '');
    pass('back ON: exactly ONE back-up email per administrator and the waiting notes are posted');
    await switchTickets(false); await sleep(4000); advance(5); await sleep(3000); await switchTickets(true); await sleep(4000);
    assert.equal(adminMails().length, 4, 'a short outage sends nothing');
    pass('a shorter outage sends nothing');

    // ---- Approve from the ticket (Jira) ----
    const added = await ok(admin, '/api/admin/people', {role: 'approver-ticket', email: 'carol@lab.test'});
    assert.equal(added.people.find(p => p.email === 'carol@lab.test').channel, 'ticket');
    const patRow = (await ok(admin, '/api/admin/people')).people.find(p => p.id === 'PAT');
    await ok(admin, '/api/admin/people/channel', {id: patRow.id, channel: 'ticket'});
    await confirm();
    assert.equal((await request(alice, t3, '')).status, 400, 'a request needing a ticket approver must carry a ticket');
    assert.match((await request(alice, t3, '')).body.error, /approves in the ticket/);
    pass('missing ticket number blocked when an approver approves in the ticket');
    assert.equal((await request(alice, t3, 'LAB-103')).status, 201);
    const r3 = await recordOf(alice, t3);
    await lab.waitForMail(brunoEmail, message => message.subject?.startsWith('Approve ' + t3));
    await sleep(2000);
    assert.equal(lab.mailTo('carol@lab.test').length, 0, 'the ticket approver gets no emails');
    assert.equal(lab.mailTo('pat@example.test', message => message.subject?.startsWith('Approve ' + t3)).length, 0, 'PAT approves in the ticket: no approval email for this request');
    // A change of PAT's approval channel ends PAT's session (as for any role change): PAT signs in again.
    await pat.goto(origin);
    await pat.locator('#local-sign-in [name=user]').fill('PAT');
    await pat.locator('#local-sign-in [name=password]').fill(passwords.PAT);
    await pat.locator('#sign-in-button').click();
    await pat.locator('#transports[data-ready="1"]').waitFor({state: 'visible', timeout: 30000});
    const patDev = await ok(pat, '/api/dev'), patCard = patDev.requests.find(item => item.id === r3.id);
    assert.equal(patCard.canReview, false); assert.equal(patCard.ticketWaiting, true);
    await pat.reload(); await pat.locator('#approval-cards .card', {hasText: t3}).waitFor();
    assert(await pat.locator('#approval-cards .card', {hasText: t3}).locator('.actions').isHidden(), 'no Approve/Reject buttons for a ticket approver');
    await pat.locator('#approval-cards .card', {hasText: t3}).getByText('Approve or reject in ticket LAB-103').waitFor();
    await fitsEverySize(pat, 'My Approvals of a ticket approver', phone.viewport);
    const refused = await api(pat, '/api/approve', {id: r3.id, role: r3.route.approvers[0], decision: 'approve', reason: ''});
    assert.equal(refused.status, 403); assert.match(refused.body.error, /You approve in the ticket LAB-103/);
    pass('the ticket approver gets no emails and no TD buttons; their TD button is refused plainly');
    // MARIA is a TD person but not an approver of this route: her approval is ignored and shown plainly.
    assert.equal(await labAct(8791, '/lab/jira/LAB-103', {person: 'maria@example.test', status: 'Approved'}), 303);
    await waitFor('the unmapped approval is shown as ignored', async () => (await ok(admin, '/api/dev')).requests.find(item => item.id === r3.id).ticketCheck?.ignored?.some(text => /maria@example\.test approved in the ticket .*not counted/.test(text)), 30000);
    assert.equal((await recordOf(alice, t3)).approvals.length, 0, 'an approval by an unmapped person is ignored');
    pass('approval by an unmapped person is ignored and shown plainly');
    // carol (a TD approver who approves in the ticket) approves through the simulator page's lab buttons: she is in its Act as list.
    const jiraWindow = await open(ipad);
    await jiraWindow.goto('https://127.0.0.1:8791/browse/LAB-103');
    await jiraWindow.locator('select[name=person]').selectOption('carol@lab.test');
    await jiraWindow.locator('select[name=status]').selectOption('In Progress');
    await jiraWindow.getByRole('button', {name: 'Move'}).click();
    await jiraWindow.locator('#status', {hasText: 'In Progress'}).waitFor();
    await jiraWindow.locator('select[name=person]').selectOption('carol@lab.test');
    await jiraWindow.locator('select[name=status]').selectOption('Approved');
    await jiraWindow.getByRole('button', {name: 'Move'}).click();
    const done3 = await waitFor('approved in the ticket', async () => { const record = await recordOf(alice, t3); return record.approvals.length === 1 && record; }, 30000);
    assert.equal(done3.approvals[0].via, 'ticket'); assert.equal(done3.approvals[0].actorName, 'Carol');
    assert.match(done3.approvals[0].reason, /^Approved in ticket LAB-103 by carol@lab\.test at /);
    await waitFor('approval comment on LAB-103', async () => /Approved in this ticket by carol@lab\.test/.test(await jiraPage('LAB-103')), 30000);
    const reportRow = (await ok(admin, '/api/reports?ticket=LAB-103')).rows[0];
    assert.equal(reportRow[at('Approval channel')], 'ticket'); assert.match(reportRow[at('Approval notes')], /Approved in ticket LAB-103 by carol@lab\.test/);
    pass('approve from the Jira ticket (lab button): recorded as approved in ticket, in Reports and posted back');
    assert.equal((await request(alice, t4, 'LAB-104')).status, 201);
    const r4 = await recordOf(alice, t4);
    await labAct(8791, '/lab/jira/LAB-104', {person: 'carol@lab.test', status: 'Rejected'});
    const done4 = await waitFor('rejected in the ticket', async () => { const record = await recordOf(alice, t4); return record.rejection && record; }, 30000);
    assert.match(done4.rejection.reason, /^Rejected in ticket LAB-104 by carol@lab\.test/);
    const rejectedMail = await lab.waitForMail('alice@example.test', message => message.subject === 'Transport Desk: ' + t4 + ' — rejected');
    assert.match(rejectedMail.text, /Rejected in ticket LAB-104/);
    pass('reject from the Jira ticket: rejected in TD and the requester is emailed');

    // ---- Ticket system down: ticket approvals wait, others continue ----
    await switchTickets(false);
    assert.equal((await request(alice, t5, 'LAB-105')).status, 201);
    const r5 = await recordOf(alice, t5);
    assert.equal((await request(alice, t6, 'LAB-102')).status, 201);
    const mail6 = await lab.waitForMail(brunoEmail, message => message.subject?.startsWith('Approve ' + t6));
    assert.equal(await lab.incoming('Re: ' + mail6.subject, brunoEmail, 'APPROVE'), 202);
    await waitFor('the email approval continues', async () => (await recordOf(alice, t6)).approvals.length === 1);
    await sleep(4000);
    assert.equal((await recordOf(alice, t5)).approvals.length, 0, 'nothing is approved automatically while the ticket system is down');
    pass('ticket simulator OFF: ticket approvals wait, other approvals continue');
    await switchTickets(true);

    // ---- Email reply refused for a ticket approver ----
    const mail5 = await lab.waitForMail(brunoEmail, message => message.subject?.startsWith('Approve ' + t5));
    const brunoRow = (await ok(admin, '/api/admin/people')).people.find(p => p.email === brunoEmail);
    await ok(admin, '/api/admin/people/channel', {id: brunoRow.id, channel: 'ticket'});
    await confirm();
    assert.equal(await lab.incoming('Re: ' + mail5.subject, brunoEmail, 'APPROVE'), 202);
    await lab.waitForMail(brunoEmail, message => message.subject === 'You approve in the ticket');
    assert.equal((await recordOf(alice, t5)).approvals.length, 0, 'the email reply did not approve');
    pass('an email reply from a ticket approver is refused plainly');
    await ok(admin, '/api/admin/people/channel', {id: brunoRow.id, channel: 'email'});
    await confirm();

    // ---- Production MFA rule ----
    const mfa = await api(admin, '/api/admin/approval-policy', {requirePrdMfa: true});
    assert.equal(mfa.status, 409); assert.match(mfa.body.error, /approve production in the ticket/);
    const dataDir = path.join(lab.home, '.transportdesk-cs', 'data'), accessFile = path.join(dataDir, 'access.json');
    const accessState = JSON.parse(fs.readFileSync(accessFile, 'utf8'));
    await ok(admin, '/api/admin/people/channel', {id: patRow.id, channel: 'td'});
    fs.writeFileSync(accessFile, JSON.stringify({...JSON.parse(fs.readFileSync(accessFile, 'utf8')), approvalPolicy: {requirePrdMfa: true}}));
    const blocked = await api(admin, '/api/admin/people/channel', {id: patRow.id, channel: 'ticket'});
    assert.equal(blocked.status, 409); assert.match(blocked.body.error, /fresh company sign-in \(MFA\)/);
    fs.writeFileSync(accessFile, JSON.stringify({...JSON.parse(fs.readFileSync(accessFile, 'utf8')), approvalPolicy: accessState.approvalPolicy || {requirePrdMfa: false}}));
    await ok(admin, '/api/admin/people/channel', {id: patRow.id, channel: 'ticket'});
    await confirm();
    pass('the MFA rule blocks the Ticket channel for production routes unless it is turned off');

    // ---- ServiceNow ----
    const snPassword = apiAccount.serviceNowPassword, snUser = apiAccount.serviceNowUser;
    test = await ok(admin, '/api/admin/tickets/test', {system: 'servicenow', link: snLink, account: snUser, secret: 'wrong', ca});
    assert.equal(test.ok, false); assert.match(test.text, /ServiceNow at 127\.0\.0\.1:8792 refused the sign-in of transport\.desk/);
    saved = await ok(admin, '/api/admin/tickets', {system: 'servicenow', link: snLink, postStatus: true, account: snUser, secret: snPassword, ca, alertMinutes: 10});
    test = await ok(admin, '/api/admin/tickets/test', {});
    assert.equal(test.ok, true, test.text); assert.match(test.text, /Connected to ServiceNow at 127\.0\.0\.1:8792 as transport\.desk/);
    const elena = await ok(admin, '/api/admin/people', {role: 'approver-ticket', email: 'elena@lab.test'});
    const elenaRow = elena.people.find(p => p.email === 'elena@lab.test');
    await ok(admin, '/api/admin/people/edit', {id: elenaRow.id, email: 'elena@lab.test', sapUserId: '', roles: ['Approver'], ticketLogin: 'elena@lab.test'});
    assert.equal((await ok(admin, '/api/admin/people')).people.find(p => p.id === elenaRow.id).ticketLogin, 'elena@lab.test');
    await confirm();
    assert.equal((await request(alice, t7, 'CHG0030001')).status, 201);
    const r7 = await recordOf(alice, t7);
    assert.equal(r7.ticketUrl, 'https://127.0.0.1:8792/nav_to.do?uri=change_request.do?sysparm_query=number=CHG0030001');
    const snTab = await open(ipad);
    await snTab.goto(r7.ticketUrl);
    assert.match(await snTab.locator('h1').textContent(), /Pricing report update/);
    pass('the link opens the right ServiceNow change');
    await snTab.locator('select[name=person]').selectOption('maria@example.test');
    await snTab.getByRole('button', {name: 'Approve'}).click();
    await waitFor('MARIA is ignored', async () => (await ok(admin, '/api/dev')).requests.find(item => item.id === r7.id).ticketCheck?.ignored?.some(text => /^maria@example\.test approved/.test(text)), 30000);
    await snTab.locator('select[name=person]').selectOption('elena@lab.test');
    await snTab.getByRole('button', {name: 'Approve'}).click();
    const done7 = await waitFor('approved in ServiceNow', async () => { const record = await recordOf(alice, t7); return record.approvals.length === 1 && record; }, 30000);
    assert.match(done7.approvals[0].reason, /^Approved in ticket CHG0030001 by elena@lab\.test at /);
    await waitFor('work notes on CHG0030001', async () => /Approved in this ticket by elena@lab\.test/.test(await snPage('CHG0030001')) && /Released for import into QAS\/200/.test(await snPage('CHG0030001')), 30000);
    await snTab.reload();
    await snTab.locator('#comments').getByText('Approved in this ticket by elena@lab.test').waitFor();
    pass('approve from the ServiceNow change (lab button): approved in TD and the work notes appear on the change page');
    assert.equal((await request(alice, t8, 'CHG0030002')).status, 201);
    const r8 = await recordOf(alice, t8);
    await snTab.goto(r8.ticketUrl);
    await snTab.locator('select[name=person]').selectOption('elena@lab.test');
    await snTab.getByRole('button', {name: 'Reject'}).click();
    await waitFor('rejected in ServiceNow', async () => (await recordOf(alice, t8)).rejection?.reason?.startsWith('Rejected in ticket CHG0030002 by elena@lab.test'), 30000);
    pass('reject from the ServiceNow change');

    // ---- Credentials never in logs, messages or the browser ----
    const secrets = [token, snPassword];
    const texts = [fs.readFileSync(path.join(lab.home, '.transportdesk-cs', 'server.log'), 'utf8')];
    for (const name of ['desktop-launch.log']) try { texts.push(fs.readFileSync(path.join(lab.home, '.transportdesk-cs', name), 'utf8')); } catch {}
    texts.push(JSON.stringify(await ok(admin, '/api/admin')), JSON.stringify(await ok(admin, '/api/admin/tickets')), ...lab.messages.map(message => message.text + message.html));
    for (const name of fs.readdirSync(dataDir)) if (/\.json$/.test(name) && name !== 'secrets.json') texts.push(fs.readFileSync(path.join(dataDir, name), 'utf8'));
    for (const secret of secrets) assert(!texts.some(text => text.includes(secret)), 'a ticket credential is never in logs, emails, data files or answers');
    pass('credentials never in logs, emails, data files or browser answers');

    // ---- iPad and phone ----
    for (const [label, kind] of [['iPad', ipad], ['phone', phone]]) {
      const page = alice;
      await page.setViewportSize(kind.viewport);
      await page.reload(); await page.locator('#transports[data-ready="1"]').waitFor();
      assert(await page.locator('#ticket-field').isVisible(), label + ': ticket field');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, label + ': no sideways scrolling');
      await page.locator('#request-rows .ticket-ref a').first().waitFor();
    }
    await alice.setViewportSize(ipad.viewport);
    await maria.reload(); await maria.locator('#transports[data-ready="1"]').waitFor();
    await fitsEverySize(maria, 'Mover with ticket links', ipad.viewport);
    await admin.locator('#menu [data-view=setup]').click();
    await admin.locator('#setup-more > summary').click();
    await admin.locator('#ticket-form [name=system]').waitFor();
    // More settings loads the saved ticket settings after it opens: wait for them.
    await waitFor('the Setup ticket form shows the saved ServiceNow settings', async () => await admin.locator('#ticket-form [name=system]').inputValue() === 'servicenow', 20000);
    assert(await admin.locator('#ticket-form [name=secret] + .reveal-toggle').isVisible(), 'the password field has the eye button');
    await admin.locator('#ticket-test').tap();
    await admin.locator('#ticket-status.ok').getByText('Connected to ServiceNow').waitFor({timeout: 20000});
    pass('iPad and phone: the ticket field, links and Setup ticket form work and fit; one tap tests the connection');
    // Switch back to None: TD stops checking.
    const ticketPeople = (await ok(admin, '/api/admin/people')).people.filter(p => p.channel === 'ticket');
    const refusedOff = await api(admin, '/api/admin/tickets', {system: 'none'});
    assert.equal(refusedOff.status, 409, 'TD refuses to remove the ticket API while people approve in the ticket');
    for (const p of ticketPeople) await ok(admin, '/api/admin/people/channel', {id: p.id, channel: 'email'});
    await ok(admin, '/api/admin/tickets', {system: 'none'});
    const calls = await apiCalls(); await sleep(4000);
    assert.equal(await apiCalls(), calls, 'None: TD never checks the ticket system');
    pass('ticket system None: no more checks');
    assert.deepEqual(errors, [], 'no browser errors');
    console.log('ALL TICKET CHECKS PASSED');
  } catch (failure) {
    console.error('FAIL ' + (failure.stack || failure.message));
    process.exitCode = 1;
  } finally {
    if (lab) await lab.stop(browser);
  }
})();
