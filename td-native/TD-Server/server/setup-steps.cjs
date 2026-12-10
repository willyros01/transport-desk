'use strict';
// The work behind each setup screen (0.5.6 wizard). Every Save tests at once and answers in plain words:
//   Connect to SAP: save the connection, log on, discover systems and routes, find the other systems;
//                   then one route review (routes, approval, production protection) confirmed in one step.
//   People:         at least one requester (with an SAP user) and one independent approver.
//   Email:          save the mailbox, send the signed setup message and check that it arrives.
// The state machine and its gates live in commission.cjs; nothing here can skip a gate.
const {randomBytes} = require('node:crypto');
const {error, landscape} = require('./model.cjs');
const access = require('./access.cjs');
const plain = require('./plain.cjs');
const {labCredential, labAvailable} = require('./lab-handoff.cjs');
const sap = () => require('./sap-connection.cjs');
const pad2 = value => String(value ?? '').padStart(2, '0');
const addressOk = value => typeof value === 'string' && /^[^\s@,<>;]+@[^\s@,<>;]+\.[^\s@,<>;]+$/.test(value) && value.length <= 250;
const clientOk = value => /^\d{3}$/.test(value || '');
const loopback = host => ['127.0.0.1', 'localhost', '::1'].includes(String(host).toLowerCase());

function createSetupSteps({commission, refreshBackend, mail}) {
  const step = () => commission.wizard().step;
  const requireScreen = (index, label) => { if (step() !== index) throw error(409, 'Open "' + label + '" first.'); };
  const requireAdmin = actor => { if (!actor?.admin) throw error(403, 'Administrator access required.'); };

  // ---- Connect to SAP -------------------------------------------------------------------------------------
  // Where another SAP system of the landscape answers. Saved addresses and the TD Simulator hand-off are tried
  // first; on this computer (127.0.0.1) the usual system numbers are tried too. A system only counts when it
  // answers as the expected SID and client, so a guess can never connect TD to the wrong system. On a company
  // network TD does not guess (a guessed logon could count against the RFC user's failed-logon limit).
  async function locate(system, cfg, known = []) {
    const target = system.sid + '/' + system.client;
    if (!clientOk(system.client)) return {...system, host: system.host || cfg.host, sysnr: system.sysnr || '', port: system.port || '', reachable: false, needs: 'client',
      message: 'Enter the client of ' + system.sid + ' (three digits).'};
    const tries = [...known.filter(item => item && item.host && item.sysnr)];
    if (!tries.length && loopback(cfg.host)) {
      for (let number = 0; number < 10; number++) {
        const sysnr = pad2(number);
        if (sysnr === cfg.sysnr) continue;
        tries.push({host: cfg.host, sysnr, port: cfg.port && cfg.port === '33' + cfg.sysnr ? '33' + sysnr : ''});
      }
    }
    if (!tries.length) return {...system, host: system.host || cfg.host, sysnr: system.sysnr || '', port: system.port || '', reachable: false, needs: 'address',
      message: 'Enter the address of SAP system ' + target + '.'};
    const results = await Promise.all(tries.map(item => sap().probe({...system, ...item}, 12000).then(() => true, failure => failure.message)));
    const found = results.findIndex(result => result === true);
    if (found >= 0) return {...system, host: tries[found].host, sysnr: pad2(tries[found].sysnr), port: String(tries[found].port || ''), reachable: true, needs: '', message: ''};
    const explicit = known.length ? results[0] : 'TD could not find SAP system ' + target + ' on ' + cfg.host + '. Enter its address.';
    return {...system, host: tries[0].host, sysnr: known.length ? pad2(tries[0].sysnr) : '', port: known.length ? String(tries[0].port || '') : '', reachable: false, needs: 'address', message: explicit};
  }

  function reviewRoutes(candidates, cfg, clientsOf) {
    const only = sid => { const list = clientsOf(sid); return list.length === 1 ? list[0] : ''; };
    return candidates.map(candidate => {
      const sourceClient = candidate.sourceClient || only(candidate.from), targetClient = candidate.targetClient || only(candidate.to);
      // Item 5: production protection is pre-set only for a route into the last system of the chain.
      const last = !candidates.some(other => other.from === candidate.to);
      return {key: candidate.key, from: candidate.from, to: candidate.to, sourceClient, targetClient, fixedSource: Boolean(candidate.sourceClient), fixedTarget: Boolean(candidate.targetClient),
        production: last, approval: true, allowReturn: false, use: true};
    });
  }

  async function connect(input, actor) {
    requireAdmin(actor); requireScreen(0, 'Connect to SAP');
    let fields, labSystems = null;
    if (input.lab === true) {
      let handoff;
      try { handoff = await labCredential(); }
      catch (failure) { throw error(409, failure.message + ' Start it in the TD Simulator window, or enter the SAP connection yourself.'); }
      labSystems = handoff.systems.map(item => ({sid: String(item.sid), client: String(item.client), host: String(item.host), sysnr: pad2(item.sysnr), port: String(item.port || '')}));
      const entry = labSystems.find(item => item.sid === 'DEV') || labSystems[0];
      if (!entry) throw error(409, 'TD Simulator did not report its SAP systems. Restart it in the TD Simulator window.');
      // The lab password goes straight into the encrypted SAP settings; it is never sent back or logged.
      fields = {...entry, user: handoff.user, password: handoff.password};
    } else {
      fields = Object.fromEntries(['sid', 'host', 'sysnr', 'client', 'port', 'user', 'password', 'sncPartner', 'sncName', 'sncLib'].map(key => [key, typeof input[key] === 'string' ? input[key] : '']));
      fields.snc = input.snc === true;
      if (/^\d$/.test(fields.sysnr.trim())) fields.sysnr = pad2(fields.sysnr.trim());
    }
    sap().save(fields);
    commission.saveReview(null); // a changed connection is tested again and its routes reviewed again
    try { await sap().ping(); }
    catch (failure) { throw error(failure.status === 400 ? 400 : 502, failure.message); }
    const found = await sap().call({operation: 'DISCOVER'});
    const candidates = require('./route-discovery.cjs').candidates(found);
    if (!candidates.length) throw error(409, 'SAP answered, but no transport routes were found in its transport management (STMS). Ask SAP Basis to check the transport routes.');
    const cfg = sap().configuration();
    const clientsOf = sid => sid === cfg.sid ? [cfg.client] : [...new Set([
      ...candidates.filter(item => item.from === sid && item.sourceClient).map(item => item.sourceClient),
      ...candidates.filter(item => item.to === sid && item.targetClient).map(item => item.targetClient),
      ...(labSystems || []).filter(item => item.sid === sid).map(item => item.client)])];
    const routes = reviewRoutes(candidates, cfg, clientsOf);
    const sids = [...new Set(candidates.flatMap(item => [item.from, item.to]))].filter(sid => sid !== cfg.sid);
    const systems = await Promise.all(sids.flatMap(sid => {
      const clients = clientsOf(sid);
      return (clients.length ? clients : ['']).map(client => {
        const known = [cfg.destinations?.[sid + '/' + client], ...(labSystems || []).filter(item => item.sid === sid && item.client === client)].filter(Boolean);
        return locate({key: sid + (client ? '/' + client : ''), sid, client}, cfg, known);
      });
    }));
    const review = {entry: cfg.sid + '/' + cfg.client, lab: Boolean(labSystems), systems, routes, at: new Date().toISOString()};
    commission.saveReview(review);
    return {review, connection: sap().publicSettings()};
  }

  async function confirmRoutes(input, actor) {
    requireAdmin(actor); requireScreen(0, 'Connect to SAP');
    const review = commission.status().sapReview;
    if (!review) throw error(409, 'Save the SAP connection first.');
    const cfg = sap().configuration();
    const choice = new Map((Array.isArray(input.routes) ? input.routes : []).map(item => [item?.key, item]));
    const typed = new Map((Array.isArray(input.systems) ? input.systems : []).map(item => [item?.key, item]));
    const text = value => typeof value === 'string' ? value.trim() : '';
    // Systems: what the person typed wins over what TD found.
    const systems = review.systems.map(system => {
      const entry = typed.get(system.key) || {};
      const client = text(entry.client) || system.client, host = text(entry.host) || system.host, sysnr = text(entry.sysnr) ? pad2(text(entry.sysnr)) : system.sysnr, port = entry.port !== undefined ? text(entry.port) : system.port;
      const changed = client !== system.client || host !== system.host || sysnr !== system.sysnr || port !== system.port;
      return {...system, client, host, sysnr, port, changed};
    });
    const systemOf = sid => sid === cfg.sid ? {client: cfg.client} : systems.find(item => item.sid === sid);
    const routes = review.routes.map(route => {
      const chosen = choice.get(route.key) || {};
      return {...route, use: chosen.use !== false, production: typeof chosen.production === 'boolean' ? chosen.production : route.production,
        approval: typeof chosen.approval === 'boolean' ? chosen.approval : route.approval, allowReturn: chosen.allowReturn === true,
        sourceClient: route.sourceClient || systemOf(route.from)?.client || '', targetClient: route.targetClient || systemOf(route.to)?.client || ''};
    });
    const used = routes.filter(route => route.use);
    const keep = ok => { commission.saveReview({...review, systems: systems.map(({changed, ...item}) => item), routes: routes.map(route => ({...route}))}); return ok; };
    if (!used.length) throw error(400, 'Choose at least one route.');
    const needed = systems.filter(system => used.some(route => route.from === system.sid || route.to === system.sid));
    const checked = await Promise.all(needed.map(system => {
      if (!clientOk(system.client)) return {...system, reachable: false, needs: 'client', message: 'Enter the client of ' + system.sid + ' (three digits).'};
      if (!system.host || !/^\d{2}$/.test(system.sysnr)) return locate(system, cfg, []);
      return sap().probe(system, 15000).then(() => ({...system, reachable: true, needs: '', message: ''}), failure => ({...system, reachable: false, needs: 'address', message: failure.message}));
    }));
    for (const item of checked) Object.assign(systems.find(system => system.key === item.key), item);
    const failing = checked.filter(item => !item.reachable);
    if (failing.length) {
      keep();
      return {ok: false, message: failing.map(item => item.message).join(' '), review: commission.status().sapReview};
    }
    const missingClient = used.find(route => !clientOk(route.sourceClient) || !clientOk(route.targetClient));
    if (missingClient) throw error(400, 'Enter the clients for ' + missingClient.from + ' → ' + missingClient.to + '.');
    keep();
    const mappings = used.map(route => ({key: route.key, sourceClient: route.sourceClient, targetClient: route.targetClient, isProduction: route.production === true, allowReturn: route.allowReturn === true}));
    const destinations = needed.map(system => ({target: system.sid + '/' + system.client, host: system.host, sysnr: system.sysnr, port: system.port || '', sncPartner: ''}));
    await sap().saveMappings(mappings, destinations);
    await refreshBackend();
    const capabilities = await sap().call({operation: 'CAPABILITIES'});
    if (!capabilities.checks?.LANDSCAPE || !capabilities.checks?.CATALOG || !capabilities.checks?.QUEUE || !landscape.routes.length)
      throw error(409, 'SAP answered, but TD cannot read the transport landscape, catalog or import queues with user ' + cfg.user + '. Ask SAP Basis to check the RFC authorizations.' + (capabilities.pending?.length ? ' Missing: ' + capabilities.pending.join(', ') + '.' : ''));
    const approvalRequired = {};
    for (const route of landscape.routes) {
      const base = used.find(item => route.from === item.from + '/' + item.sourceClient && route.to === item.to + '/' + item.targetClient);
      approvalRequired[route.id] = route.forceOnly ? true : base ? base.approval !== false : true;
    }
    return {ok: true, status: commission.confirmRoutes({routeIds: landscape.routes.map(route => route.id), approvalRequired}, actor)};
  }

  // ---- People ---------------------------------------------------------------------------------------------
  // SAP users found as transport owners in the catalog (E070 AS4USER), most released transports first.
  function sapUsers() {
    const counts = new Map();
    for (const item of require('./model.cjs').snapshot().samples || []) {
      const owner = String(item.owner || '').trim().toUpperCase();
      if (!owner) continue;
      const entry = counts.get(owner) || {user: owner, released: 0, total: 0};
      entry.total++; if (/^Released/.test(item.status || '')) entry.released++;
      counts.set(owner, entry);
    }
    return [...counts.values()].sort((a, b) => b.released - a.released || a.user.localeCompare(b.user));
  }
  const idFrom = (value, fallback) => String(value || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 30) || fallback;
  function freeId(base, same) {
    const users = access.accounts();
    for (let n = 1; n < 100; n++) {
      const id = n === 1 ? base : base + '-' + n, existing = users.find(user => user.id === id);
      if (!existing || same(existing)) return {id, existing};
    }
    throw error(409, 'Choose another name.');
  }
  function labPassword() {
    const words = ['Cedar', 'Harbor', 'Maple', 'River', 'Summit', 'Willow', 'Comet', 'Meadow'];
    const pick = () => words[randomBytes(1)[0] % words.length];
    return pick() + '-' + pick() + '-' + (1000 + randomBytes(2).readUInt16BE(0) % 9000) + '-Lab';
  }
  async function people(input, actor) {
    requireAdmin(actor); requireScreen(1, 'People');
    const routes = landscape.routes.filter(route => commission.routeEnabled(route.id));
    if (!routes.length) throw error(409, 'Confirm the transport routes on "Connect to SAP" first.');
    const text = value => typeof value === 'string' ? value.trim() : '';
    let requester = input.requester && Object.values(input.requester).some(value => text(value)) ? input.requester : null;
    let approver = input.approver && Object.values(input.approver).some(value => text(value)) ? input.approver : null;
    let generated = null;
    if (input.lab === true) {
      const email = text(input.approverEmail).toLowerCase();
      if (!addressOk(email)) throw error(400, 'Enter the approver\'s email address (for example name@company.com).');
      const [local, domain] = email.split('@');
      generated = labPassword();
      requester = {name: 'Alice (lab requester)', email: local.split('+')[0] + '+alice@' + domain, sapUserId: 'ALICE', id: 'alice', password: generated, signIn: 'local'};
      approver = {name: 'Lab approver', email};
    }
    if (!requester && !approver) {
      const checks = commission.peopleChecks();
      if (checks.people.passed && checks.admin.passed && checks.policy.passed) return {ok: true, status: commission.next(1, actor)};
      throw error(400, 'Add a requester and an approver.');
    }
    // Plain checks first, so nothing is half saved because of a typing mistake.
    if (requester) {
      for (const key of ['name', 'email', 'sapUserId', 'password']) requester[key] = text(requester[key]);
      if (!requester.name) throw error(400, 'Enter the requester\'s name.');
      if (!addressOk(requester.email)) throw error(400, 'Enter a valid email address for ' + requester.name + ' (for example name@company.com).');
      if (!/^[A-Z0-9_./-]{1,12}$/.test(requester.sapUserId.toUpperCase())) throw error(400, 'Choose the SAP user of ' + requester.name + '.');
    }
    if (approver) {
      for (const key of ['name', 'email']) approver[key] = text(approver[key]);
      if (!approver.name) throw error(400, 'Enter the approver\'s name.');
      if (!addressOk(approver.email)) throw error(400, 'Enter a valid email address for ' + approver.name + ' (for example name@company.com).');
    }
    if (requester && approver && requester.email.toLowerCase() === approver.email.toLowerCase()) throw error(400, 'The approver needs a different email address from the requester.');
    const sso = require('./sso-config.cjs').settings().configured;
    const saved = [];
    if (requester) {
      const sapUserId = requester.sapUserId.toUpperCase();
      const {id, existing} = freeId(requester.id || idFrom(sapUserId, 'requester'), user => String(user.sapUserId || '').toUpperCase() === sapUserId);
      const signIn = requester.signIn === 'sso' && sso ? 'sso' : existing?.authType || 'local';
      if (signIn === 'local' && (!existing || requester.password)) {
        if (requester.password.length < 12 || (id.length >= 3 && requester.password.toLowerCase().includes(id))) throw error(400, 'Use a sign-in password of at least 12 characters for ' + requester.name + ' that does not contain "' + id + '".');
      }
      await access.saveUser({id, name: requester.name, email: requester.email, authType: signIn, login: signIn === 'sso' ? requester.email : '', sapUserId, enabled: true, admin: existing?.admin === true,
        password: signIn === 'local' ? requester.password : '', permissions: Object.fromEntries(routes.map(route => [route.id, ['request']]))}, actor);
      saved.push(requester.name + ' (requester, SAP user ' + sapUserId + (signIn === 'local' ? ', signs in as ' + id : '') + ')');
    }
    if (approver) {
      const email = approver.email.toLowerCase();
      const {id, existing} = freeId(idFrom(email.split('@')[0], 'approver'), user => String(user.email || '').toLowerCase() === email);
      await access.saveUser({id, name: approver.name, email: approver.email, authType: existing?.authType || 'email', login: existing?.login || '', sapUserId: existing?.sapUserId || '', enabled: true, admin: existing?.admin === true,
        password: '', permissions: Object.fromEntries(routes.map(route => [route.id, [...(existing?.permissions?.[route.id] || []).filter(value => value === 'request'), ...route.approvers]]))}, actor);
      saved.push(approver.name + ' (approver by email)');
    }
    commission.watch(); mail.tick();
    const checks = commission.peopleChecks();
    const result = {saved, generated: generated ? {user: 'alice', password: generated} : null};
    if (checks.admin.passed && checks.people.passed && checks.policy.passed) return {ok: true, ...result, status: commission.next(1, actor)};
    const missing = checks.people.missing.length ? 'Still needed: ' + checks.people.missing.join(', ') + '.' : !checks.policy.passed ? checks.policy.detail : checks.admin.detail;
    return {ok: false, ...result, message: 'Saved ' + saved.join(' and ') + '. ' + missing, status: commission.status()};
  }

  // ---- Email ----------------------------------------------------------------------------------------------
  function mailFailure(failure) {
    if (failure.status) return failure;
    const settings = mail.settings(), host = settings.smtpHost || {gmail: 'smtp.gmail.com', icloud: 'smtp.mail.me.com'}[settings.provider] || 'the mail server';
    const code = failure.code || failure.responseCode;
    if (code === 'EAUTH' || failure.responseCode === 535) return error(502, 'The mail server ' + host + ' refused the sign-in. Check the email address and the app password.');
    if (['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ECONNREFUSED', 'EDNS', 'ENOTFOUND'].includes(code)) return error(502, 'Cannot reach the mail server ' + host + '. Check the server name, port and network.');
    if (code === 'EENVELOPE') return error(502, 'The mail server did not accept the address ' + (settings.address || settings.smtpFrom || '') + '.');
    return error(502, 'The test email could not be sent: ' + String(failure.message || 'unknown reason').slice(0, 200));
  }
  async function sendTest(actor) {
    try { return await mail.verifyRoundTrip(actor); }
    catch (failure) { throw mailFailure(failure); }
  }
  async function saveMail(input, actor) {
    requireAdmin(actor); requireScreen(2, 'Email');
    mail.saveSettings(input);
    await sendTest(actor);
    return mailStatus(actor);
  }
  async function mailStatus(actor) {
    requireAdmin(actor);
    let inbox = null;
    if (!mail.verification().verified) { try { inbox = await mail.checkInbox(); } catch {} }
    const verification = mail.verification();
    const status = verification.verified && step() === 2 ? commission.next(2, actor) : null;
    return {verification, inboxError: inbox?.error || mail.incoming()?.error || null, settings: mail.settings(), status};
  }

  // ---- What each screen shows ----------------------------------------------------------------------------
  async function details(actor) {
    requireAdmin(actor);
    const state = commission.status();
    const view = state.wizard;
    const out = {lab: {available: await labAvailable()}, connection: sap().publicSettings(), review: state.sapReview || null};
    const accounts = access.accounts();
    out.people = {sapUsers: sapUsers(), sso: require('./sso-config.cjs').publicSettings(), checks: commission.peopleChecks(),
      accounts: accounts.map(user => ({id: user.id, name: user.name, email: user.email, authType: user.authType, admin: user.admin === true, enabled: user.enabled === true,
        sapUserId: user.sapUserId || '', requester: Object.values(user.permissions || {}).some(values => values.includes('request')),
        approver: Object.values(user.permissions || {}).some(values => values.some(value => value !== 'request'))}))};
    out.mail = {settings: mail.settings(), verification: mail.verification(), inboxError: mail.incoming()?.error || null};
    if (view.step === 3) {
      try { await refreshBackend(false); } catch {}
      out.finish = commission.proofProposal();
    }
    return out;
  }

  return {connect, confirmRoutes, people, saveMail, sendTest, mailStatus, details, routeLabel: plain.routeLabel};
}
module.exports = {createSetupSteps};
