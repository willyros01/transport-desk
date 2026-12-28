'use strict';
// The work behind each setup screen (0.5.6 wizard). Every Save tests at once and answers in plain words:
//   Connect to SAP: save the connection, log on, discover systems and routes, find the other systems;
//                   then one route review (routes, approval, production protection) confirmed in one step.
//   People:         at least one requester (with an SAP user) and one independent approver (people.cjs adds them).
//   Email:          save the mailbox, send the signed setup message and check that it arrives.
// The state machine and its gates live in commission.cjs; nothing here can skip a gate.
const {error, landscape} = require('./model.cjs');
const sap = () => require('./sap-connection.cjs');
const pad2 = value => String(value ?? '').padStart(2, '0');
const clientOk = value => /^\d{3}$/.test(value || '');
const loopback = host => ['127.0.0.1', 'localhost', '::1'].includes(String(host).toLowerCase());

function createSetupSteps({commission, refreshBackend, mail}) {
  const step = () => commission.wizard().step;
  const requireScreen = (index, label) => { if (step() !== index) throw error(409, 'Open "' + label + '" first.'); };
  const requireAdmin = actor => { if (!actor?.admin) throw error(403, 'Administrator access required.'); };

  // ---- Connect to SAP -------------------------------------------------------------------------------------
  // Where another SAP system of the landscape answers. Saved addresses are tried first; on this computer (127.0.0.1) the usual system numbers are tried too. A system only counts when it
  // answers as the expected SID and client, so a guess can never connect TD to the wrong system. On a company
  // network TD does not guess (a guessed logon could count against the RFC user's failed-logon limit).
  async function locate(system, cfg, known = [], landscapeId) {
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
    const results = await Promise.all(tries.map(item => sap().probe({...system, ...item}, 12000, landscapeId).then(() => true, failure => failure.message)));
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

  // 0.5.7: input.landscapeId chooses the landscape (default: the first landscape, as in 0.5.6.5).
  const landscapeOf = input => { const id = typeof input?.landscapeId === 'string' && input.landscapeId ? input.landscapeId : undefined; return landscapes().get(id).id; };
  const landscapes = () => require('./landscapes.cjs');
  const reviewOf = id => landscapes().isFirst(id) ? commission.status().sapReview : commission.status().sapReviews?.[id];
  async function connect(input, actor) {
    requireAdmin(actor); requireScreen(0, 'Connect to SAP');
    const landscapeId = landscapeOf(input), connector = require('./connectors/index.cjs').forLandscape(landscapes().get(landscapeId));
    if (connector.setup !== 'abap-rfc') throw error(409, 'This landscape type is set up with its own connection screen.');
    const fields = Object.fromEntries(['sid', 'host', 'sysnr', 'client', 'port', 'user', 'password', 'sncPartner', 'sncName', 'sncLib'].map(key => [key, typeof input[key] === 'string' ? input[key].trim() : '']));
    fields.sid = fields.sid.toUpperCase(); fields.snc = input.snc === true;
    if (/^\d$/.test(fields.sysnr)) fields.sysnr = pad2(fields.sysnr);
    // Landscapes never share SAP systems: each has its own transport domain.
    for (const other of landscapes().list()) if (other.id !== landscapeId && sap().configuration(other.id).sid === fields.sid)
      throw error(409, 'SAP system ' + fields.sid + ' already belongs to landscape ' + other.name + '. Enter the first system of this landscape (for example its development system).');
    sap().save(fields, landscapeId);
    commission.saveReview(null, landscapeId); // a changed connection is tested again and its routes reviewed again
    try { await sap().ping(landscapeId); }
    catch (failure) { throw error(failure.status === 400 ? 400 : 502, failure.message); }
    const found = await sap().call({operation: 'DISCOVER'}, {landscapeId});
    const candidates = require('./route-discovery.cjs').candidates(found);
    if (!candidates.length) throw error(409, 'SAP answered, but no transport routes were found in its transport management (STMS). Ask SAP Basis to check the transport routes.');
    const taken = new Map(landscapes().list().filter(other => other.id !== landscapeId).flatMap(other => (require('./model.cjs').landscapePart(other.id)?.systems || []).map(system => [system.split('/')[0], other.name])));
    const shared = [...new Set(candidates.flatMap(item => [item.from, item.to]))].find(sid => taken.has(sid));
    if (shared) throw error(409, 'SAP system ' + shared + ' already belongs to landscape ' + taken.get(shared) + '. Each landscape needs its own SAP systems (its own transport domain).');
    const cfg = sap().configuration(landscapeId);
    const clientsOf = sid => sid === cfg.sid ? [cfg.client] : [...new Set([
      ...candidates.filter(item => item.from === sid && item.sourceClient).map(item => item.sourceClient),
      ...candidates.filter(item => item.to === sid && item.targetClient).map(item => item.targetClient),
      ...Object.keys(cfg.destinations || {}).filter(key => key.startsWith(sid + '/')).map(key => key.split('/')[1])])]; // confirmed before
    const routes = reviewRoutes(candidates, cfg, clientsOf);
    const sids = [...new Set(candidates.flatMap(item => [item.from, item.to]))].filter(sid => sid !== cfg.sid);
    const systems = await Promise.all(sids.flatMap(sid => {
      const clients = clientsOf(sid);
      return (clients.length ? clients : ['']).map(client => {
        const known = [cfg.destinations?.[sid + '/' + client]].filter(Boolean);
        return locate({key: sid + (client ? '/' + client : ''), sid, client}, cfg, known, landscapeId);
      });
    }));
    const review = {entry: cfg.sid + '/' + cfg.client, systems, routes, at: new Date().toISOString(), landscapeId};
    commission.saveReview(review, landscapeId);
    return {review, connection: sap().publicSettings(landscapeId), landscapeId};
  }

  async function confirmRoutes(input, actor) {
    requireAdmin(actor); requireScreen(0, 'Connect to SAP');
    const landscapeId = landscapeOf(input);
    const review = reviewOf(landscapeId);
    if (!review) throw error(409, 'Save the SAP connection first.');
    const cfg = sap().configuration(landscapeId);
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
    const keep = ok => { commission.saveReview({...review, systems: systems.map(({changed, ...item}) => item), routes: routes.map(route => ({...route}))}, landscapeId); return ok; };
    if (!used.length) throw error(400, 'Choose at least one route.');
    const needed = systems.filter(system => used.some(route => route.from === system.sid || route.to === system.sid));
    const checked = await Promise.all(needed.map(system => {
      if (!clientOk(system.client)) return {...system, reachable: false, needs: 'client', message: 'Enter the client of ' + system.sid + ' (three digits).'};
      if (!system.host || !/^\d{2}$/.test(system.sysnr)) return locate(system, cfg, [], landscapeId);
      return sap().probe(system, 15000, landscapeId).then(() => ({...system, reachable: true, needs: '', message: ''}), failure => ({...system, reachable: false, needs: 'address', message: failure.message}));
    }));
    for (const item of checked) Object.assign(systems.find(system => system.key === item.key), item);
    const failing = checked.filter(item => !item.reachable);
    if (failing.length) {
      keep();
      return {ok: false, message: failing.map(item => item.message).join(' '), review: reviewOf(landscapeId)};
    }
    const missingClient = used.find(route => !clientOk(route.sourceClient) || !clientOk(route.targetClient));
    if (missingClient) throw error(400, 'Enter the clients for ' + missingClient.from + ' → ' + missingClient.to + '.');
    keep();
    const mappings = used.map(route => ({key: route.key, sourceClient: route.sourceClient, targetClient: route.targetClient, isProduction: route.production === true, allowReturn: route.allowReturn === true}));
    const destinations = needed.map(system => ({target: system.sid + '/' + system.client, host: system.host, sysnr: system.sysnr, port: system.port || '', sncPartner: ''}));
    await sap().saveMappings(mappings, destinations, landscapeId);
    await refreshBackend();
    const capabilities = await sap().call({operation: 'CAPABILITIES'}, {landscapeId});
    const mine = landscape.routes.filter(route => route.landscapeId === landscapeId);
    if (!capabilities.checks?.LANDSCAPE || !capabilities.checks?.CATALOG || !capabilities.checks?.QUEUE || !mine.length)
      throw error(409, 'SAP answered, but TD cannot read the transport landscape, catalog or import queues with user ' + cfg.user + '. Ask SAP Basis to check the RFC authorizations.' + (capabilities.pending?.length ? ' Missing: ' + capabilities.pending.join(', ') + '.' : ''));
    const approvalRequired = {};
    for (const route of mine) {
      const base = used.find(item => route.from === item.from + '/' + item.sourceClient && route.to === item.to + '/' + item.targetClient);
      approvalRequired[route.id] = route.forceOnly ? true : base ? base.approval !== false : true;
    }
    return {ok: true, status: commission.confirmRoutes({routeIds: mine.map(route => route.id), approvalRequired}, actor, landscapeId)};
  }

  // ---- People ---------------------------------------------------------------------------------------------
  // People are added one by one (people.cjs); Continue only checks the gate: a requester and an independent approver.
  function people(actor) {
    requireAdmin(actor); requireScreen(1, 'People');
    if (!landscape.routes.some(route => commission.routeEnabled(route.id))) throw error(409, 'Confirm the transport routes on "Connect to SAP" first.');
    const checks = commission.peopleChecks();
    if (checks.admin.passed && checks.people.passed && checks.policy.passed) return {ok: true, status: commission.next(1, actor)};
    const missing = checks.people.missing.length ? 'Still needed: ' + checks.people.missing.join(', ') + '.' : !checks.policy.passed ? checks.policy.detail : checks.admin.detail;
    return {ok: false, message: missing, status: commission.status()};
  }

  // ---- Email ----------------------------------------------------------------------------------------------
  function mailFailure(failure) {
    if (failure.status) return failure;
    const settings = mail.settings(), host = settings.smtpHost || require('./mail-config.cjs').appPassword[settings.provider]?.smtp[0] || 'the mail server';
    const code = failure.code || failure.responseCode;
    if (code === 'EAUTH' || failure.responseCode === 535) return error(502, 'The mail server ' + host + ' refused the sign-in. Check the email address and the password.');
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
  // Setup list of landscapes: name, type, systems in delivery order, connected or not.
  function landscapeList() {
    const status = commission.status();
    return landscapes().list().map(item => {
      const part = require('./model.cjs').landscapePart(item.id), cfg = sap().configuration(item.id);
      const routes = (part?.routes || []).filter(route => commission.routeEnabled(route.id) && !route.forceOnly);
      const chain = [part?.systems.find(system => system === part.entry || system.startsWith(part.entry + '/'))].filter(Boolean);
      for (let next; (next = routes.find(route => route.from === chain.at(-1) && !chain.includes(route.to)));) chain.push(next.to);
      return {id: item.id, name: item.name, type: item.type, typeLabel: item.typeLabel, first: landscapes().isFirst(item.id),
        systems: chain.map(system => system.split('/')[0]), production: routes.filter(route => route.isProduction).map(route => route.to.split('/')[0]),
        connected: commission.landscapeReady(item.id), host: cfg.host || '', entry: cfg.sid ? cfg.sid + '/' + cfg.client : '',
        reviewed: Boolean(landscapes().isFirst(item.id) ? status.sapReview : status.sapReviews?.[item.id])};
    });
  }
  async function details(actor, landscapeId) {
    requireAdmin(actor);
    const id = landscapes().list().some(item => item.id === landscapeId) ? landscapeId : landscapes().firstId();
    const out = {landscapeId: id, landscapes: landscapeList(), types: landscapes().types(), connection: sap().publicSettings(id), review: reviewOf(id) || null, rfcUserPlan:sap().rfcUserPlan(id),
      mail: {settings: mail.settings(), verification: mail.verification(), inboxError: mail.incoming()?.error || null}};
    if (commission.wizard().step === 3) {
      try { await refreshBackend(false); } catch {}
      out.finish = commission.proofProposal(actor);
    }
    return out;
  }

  // Add, rename or remove a landscape (Setup "Connect to SAP"). Each is a setup decision: operations pause until
  // an administrator confirms the setup again (only real changes; opening the list never pauses anything).
  function addLandscape(input, actor) {
    requireAdmin(actor);
    const record = landscapes().add(input, actor);
    commission.watch();
    return {added: record.id, landscapes: landscapeList(), status: commission.status()};
  }
  function removeLandscape(input, actor) {
    requireAdmin(actor);
    const id = landscapeOf(input);
    landscapes().remove(id, actor);
    commission.forgetLandscape(id);
    require('./model.cjs').dropLandscape(id);
    sap().forget(id);
    commission.watch();
    return {removed: id, landscapes: landscapeList(), status: commission.status()};
  }
  function renameLandscape(input, actor) {
    requireAdmin(actor);
    landscapes().rename(landscapeOf(input), input, actor);
    commission.watch();
    return {landscapes: landscapeList(), status: commission.status()};
  }
  // ---- SAP BTP (Cloud Transport Management) landscapes: service key, optional CA file, nodes in delivery order ----
  async function btpConnect(input, actor) {
    requireAdmin(actor); requireScreen(0, 'Connect to SAP');
    const landscapeId = landscapeOf(input), item = landscapes().get(landscapeId), connector = require('./connectors/index.cjs').forLandscape(item);
    if (connector.setup !== 'ctms') throw error(409, 'This landscape is set up with the SAP connection form.');
    const previous = sap().configuration(landscapeId);
    const serviceKey = input.serviceKey ? connector.checkServiceKey(input.serviceKey) : previous.serviceKey;
    if (!serviceKey) throw error(400, 'Paste the service key of your Cloud Transport Management instance.');
    let ca = previous.ca || '', caHash = previous.caHash || null;
    if (typeof input.ca === 'string' && input.ca.trim()) { const checked = require('./trust.cjs').check(input.ca); ca = checked.pem; caHash = checked.hash; }
    if (input.removeCa === true) { ca = ''; caHash = null; }
    const nodes = await connector.test(item, {serviceKey, ca});   // a wrong key, a wrong CA or no access is refused plainly; nothing is saved then
    sap().store({kind: 'ctms', serviceKey, ca, caHash, user: serviceKey.uaa.clientid, nodes: previous.nodes || [], production: previous.production || []}, landscapeId);
    commission.saveReview({kind: 'ctms', nodes, at: new Date().toISOString(), landscapeId}, landscapeId);
    return {ok: true, nodes, connection: sap().publicSettings(landscapeId), landscapeId};
  }
  async function btpRoutes(input, actor) {
    requireAdmin(actor); requireScreen(0, 'Connect to SAP');
    const landscapeId = landscapeOf(input), cfg = sap().configuration(landscapeId), review = reviewOf(landscapeId);
    if (cfg.kind !== 'ctms' || !Array.isArray(review?.nodes)) throw error(409, 'Test the service key first.');
    const names = review.nodes.map(node => node.name), chain = Array.isArray(input.nodes) ? input.nodes.filter(name => typeof name === 'string') : [];
    if (chain.length < 2 || new Set(chain).size !== chain.length || chain.some(name => !names.includes(name)))
      throw error(400, 'Choose at least two nodes in delivery order, for example the upload node, then test, then production.');
    const production = (Array.isArray(input.production) ? input.production : []).filter(name => chain.slice(1).includes(name));
    sap().store({...cfg, nodes: chain, production}, landscapeId);
    const item = landscapes().get(landscapeId), connector = require('./connectors/index.cjs').forLandscape(item);
    try { await connector.catalog(item); for (const name of chain) await connector.queue(item, name); }   // the queues answer with this key
    catch (failure) { throw error(failure.status === 400 ? 400 : 409, failure.message); }
    await refreshBackend();
    let mine = landscape.routes.filter(route => route.landscapeId === landscapeId);
    if (!mine.length) { await refreshBackend(); mine = landscape.routes.filter(route => route.landscapeId === landscapeId); }   // a refresh already under way began before these nodes were saved
    if (!mine.length) throw error(409, 'TD could not read the import queues of these nodes with the service key. Check the key and try again.');
    return {ok: true, status: commission.confirmRoutes({routeIds: mine.map(route => route.id), approvalRequired: Object.fromEntries(mine.map(route => [route.id, true]))}, actor, landscapeId)};
  }
  return {btpConnect, btpRoutes, connect, confirmRoutes, people, saveMail, sendTest, mailStatus, details, landscapeList, addLandscape, removeLandscape, renameLandscape};
}
module.exports = {createSetupSteps};
