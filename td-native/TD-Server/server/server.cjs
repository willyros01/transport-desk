'use strict';

const http = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const model = require('./model.cjs');
const {connect} = require('./rfc.cjs');
const {createAuth, token} = require('./auth.cjs');
const access = require('./access.cjs');
const {createMail} = require('./mail.cjs');
const {timingSafeEqual,randomUUID} = require('node:crypto');

const override = require('./override.cjs');
const licensing = require('./licensing.cjs');
const backup = require('./backup.cjs');
const {createCommission} = require('./commission.cjs');
const plain = require('./plain.cjs');
const landscapes = require('./landscapes.cjs');
const connectors = require('./connectors/index.cjs');
const port = Number(process.env.TD_SERVER_PORT || 8766);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid TD_SERVER_PORT.');
const address = 'https://127.0.0.1:' + port;
const publicOrigin = new URL(process.env.TD_PUBLIC_ORIGIN || 'https://localhost:8765').origin;
const serverOrigin = new URL(process.env.TD_SERVER_ORIGIN || address).origin;
if (!serverOrigin.startsWith('https://')) throw new Error('TD_SERVER_ORIGIN must use HTTPS.');
if (!publicOrigin.startsWith('https://')) throw new Error('The client address must use HTTPS.');
const authMode = process.env.TD_AUTH_MODE || 'local';
const tls = {key: fs.readFileSync(process.env.TD_TLS_KEY), cert: fs.readFileSync(process.env.TD_TLS_CERT), minVersion: 'TLSv1.2'};
const workerToken = process.env.TD_WORKER_TOKEN || token();
if (!/^[A-Za-z0-9_-]{32,256}$/.test(workerToken)) throw new Error('TD_WORKER_TOKEN must be a long random token.');
const workerHeader = Buffer.from('Bearer ' + workerToken);

function json(response, status, data) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  response.end(JSON.stringify(data));
}

async function rawBody(request, limit) {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > limit) throw model.error(413, 'Request body is too large.');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function body(request, limit = 8192) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) {
    throw model.error(415, 'Send application/json.');
  }
  const source = await rawBody(request, limit);
  try {
    const data = JSON.parse(source.toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw model.error(400, 'Expected a JSON object.');
  }
}

async function start() {
  require('./runtime.cjs').lockServer();
  model.initialize();
  access.initializeAccess(authMode);
  const auth = await createAuth(publicOrigin, access.accounts);
  let commission;
  const pendingOverlap = new Set();
  const mail = createMail(auth.mode, {pendingOverlap, isOperational: () => commission?.operational() === true, publicOrigin});
  const rfc = await connect();
  // Item 3: renew a TD-made certificate at start when fewer than 30 days remain (same local CA).
  let secureServer = null, certificateStatus = null;
  const certificates = require('../shared/certificates.cjs');
  async function renewCertificate() {
    try {
      const result = await certificates.renewIfDue({key: process.env.TD_TLS_KEY, cert: process.env.TD_TLS_CERT, days: Number(process.env.TD_CERT_RENEW_DAYS || 30)});
      if (result.renewed) {
        tls.key = fs.readFileSync(process.env.TD_TLS_KEY); tls.cert = fs.readFileSync(process.env.TD_TLS_CERT);
        // Hot reload: new connections get the renewed certificate; nothing has to restart.
        secureServer?.setSecureContext({key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2'});
        console.log('HTTPS certificate renewed with the same local CA; valid until ' + result.validTo + '.');
      }
      certificateStatus = {...result, checkedAt: new Date().toISOString()};
      return result;
    } catch (failure) {
      console.error('Certificate renewal check failed:', failure.message);
      certificateStatus = {error: failure.message, checkedAt: new Date().toISOString()};
      return null;
    }
  }
  // A company certificate is never replaced; administrators are told by email 30 days before it expires.
  function companyCertificateWarning(result) {
    if (!result?.company || result.daysLeft >= Number(process.env.TD_CERT_RENEW_DAYS || 30)) return;
    mail.notifyAdmins({key: 'company-certificate:' + result.validTo, subject: 'Transport Desk: the company HTTPS certificate expires soon',
      text: 'The company-supplied HTTPS certificate of TD Server expires on ' + plain.when(result.validTo) + ' (' + Math.max(0, result.daysLeft) + ' days left).\n\n' +
        'TD does not replace company certificates. Ask your certificate team for a renewed certificate and key, then install them with Confirm configuration in the TD Server window.'});
  }
  const startCertificate = tls.cert;
  const renewal = await renewCertificate();
  commission = createCommission({mail, auth, publicOrigin, serverOrigin, certificate: () => tls.cert, legacyCertificate: startCertificate, backend: rfc,
    beforeStartupAttempt: () => refreshBackend(true)});
  const setupSteps = require('./setup-steps.cjs').createSetupSteps({commission, refreshBackend: force => refreshBackend(force), mail});
  const people = require('./people.cjs').createPeople({commission, mail, publicOrigin});
  // 0.5.7 tickets: links, status notes, approvals in the ticket and the outage alert (ticket-service.cjs).
  const ticketService = require('./ticket-service.cjs').createTicketService({mail, isOperational: () => commission.operational()});
  const releaseInTd = require('./release.cjs');
  const releases = releaseInTd.createRelease({callDev: (operation, fields) => callDev(operation, fields), refreshBackend: force => refreshBackend(force)});
  let importTail = Promise.resolve(), networkShuttingDown=false;
  const interval = Number(process.env.TD_SCHEDULER_MS || 10_000);
  if (!Number.isInteger(interval) || interval < 1000) throw new Error('Use a scheduler interval of at least 1000 milliseconds.');
  const schedule = require('./schedule.cjs').createSet(model,interval);
  const scheduler = {running: false, lastRun: null, lastError: null};
  if (renewal?.company) companyCertificateWarning(renewal);


  function plainFailure(error) {
    // Plain SAP errors already name the system and address; keep internal codes out of the text.
    const message = error.plain ? error.message : (error.code ? error.code + ' · ' : '') + error.message;
    return Object.assign(model.error(502, message), {code: error.code, notDispatched: error.notDispatched === true, sapError: error.sapError});
  }
  // Operation-style call; the connector of the landscape that owns the target or transport answers it.
  async function callDev(operation, fields = {}, landscapeId) {
    try {
      return await rfc.call({operation, ...fields}, landscapeId ? {landscapeId} : undefined);
    } catch (error) { throw plainFailure(error); }
  }

  // Every landscape is read with its own connector. With one landscape this is exactly 0.5.6.5; with several, a
  // landscape that does not answer shows its systems as offline and the others go on working.
  let refreshInFlight=null, lastRefresh=0;
  async function refreshBackend(force=true) {
    if(refreshInFlight)return refreshInFlight;
    if(!force&&Date.now()-lastRefresh<5000)return;
    const identity=allIdentities();
    refreshInFlight=(async()=>{
    const all = landscapes.list().filter((item, index) => index === 0 || require('./sap-connection.cjs').configuration(item.id).routeMappings?.length || (connectors.forLandscape(item).setup !== 'abap-rfc' && require('./sap-connection.cjs').configuration(item.id).nodes?.length));
    const failures = [];
    for (const item of all) {
      try {
        const connector = connectors.forLandscape(item), ask = async task => { try { return await task(); } catch (error) { throw plainFailure(error); } };
        const landscape = await ask(() => connector.layout(item));
        const catalog = await ask(() => connector.catalog(item));
        const prior = model.snapshot(), queues = {}, systemStatus = {};
        await Promise.all(landscape.systems.map(async target => {
          try { const queue = await ask(() => connector.queue(item, target)); queues[target] = queue.map(record => record.id); systemStatus[target] = {online: true}; }
          catch (failure) { queues[target] = prior.queues[target] || []; systemStatus[target] = {online: false, error: failure.message}; }
        }));
        if(identity!==allIdentities())throw model.error(409,'The backend changed during discovery. Refresh the configured connection.');
        model.syncBackend({landscapeId: item.id, landscape, catalog, queues, systemStatus, requiresAssignment: true});
      } catch (failure) { failures.push([item, failure]); }
    }
    if (failures.length === all.length) throw failures[0][1];
    for (const [item, failure] of failures) model.markOffline(item.id, failure.message);
    lastRefresh=Date.now();
    })();
    try{return await refreshInFlight;}finally{refreshInFlight=null;}
  }

  // The SAP connection an import operation was prepared for (per landscape; the first landscape as in 0.5.6.5).
  function backendIdentity(landscapeId) {
    const cfg=require('./sap-connection.cjs').configuration(landscapeId);
    return require('node:crypto').createHash('sha256').update(JSON.stringify({sid:cfg.sid,host:cfg.host,sysnr:cfg.sysnr,client:cfg.client,port:cfg.port,destinations:cfg.destinations,user:cfg.user,snc:cfg.snc,sncPartner:cfg.sncPartner})).digest('hex');
  }
  const allIdentities = () => landscapes.list().map(item => backendIdentity(item.id)).join(':');

  // Approved, due, not yet imported and not withdrawn: what the next scheduler run will import.
  function approved(record) {
    return !record.cancellation && (record.override || (!record.rejection && record.route.approvers.every((role, index) => record.approvals[index]?.role === role)));
  }
  function dueRequests(now = Date.now()) {
    const state = model.snapshot(), processed = new Set(state.attempts.map(item => item.requestId));
    const operations = new Map((state.operations || []).map(item => [item.requestId, item]));
    return state.requests.filter(record => !pendingOverlap.has(record.id) && !processed.has(record.id) && approved(record) && !record.queueMissing && Date.parse(record.runAt) <= now &&
      (!operations.has(record.id) || ['Prepared', 'EvidenceReceived'].includes(operations.get(record.id).status)));
  }
  // When a request was approved (its last approval, an override, or its creation when no approval is needed).
  const approvedAt = record => record.override?.at || record.approvals.at(-1)?.at || record.createdAt;
  const byApproval = (a, b) => approvedAt(a).localeCompare(approvedAt(b)) || a.createdAt.localeCompare(b.createdAt);
  // Group by target, each group in the order the transports were approved. TD does not re-sort them by queue:
  // they go to SAP together and SAP's transport system (STMS/tp) decides the import order.
  function importGroups(records) {
    const groups = new Map();
    for (const record of [...records].sort(byApproval)) {
      if (!groups.has(record.route.to)) groups.set(record.route.to, []);
      groups.get(record.route.to).push(record);
    }
    return groups;
  }
  function checkStillValid(record) {
    const currentRoute = model.landscape.routes.find(route => route.id === record.route.id);
    if (!commission.routeEnabled(record.route.id) || !currentRoute || currentRoute.from !== record.route.from || currentRoute.to !== record.route.to || Boolean(currentRoute.forceOnly)!==Boolean(record.route.forceOnly)) throw model.error(409, record.transportId + ': this route is disabled or its target changed. The request must be reviewed before import.');
    if (!record.override && JSON.stringify(currentRoute.approvers) !== JSON.stringify(record.route.approvers)) throw model.error(409, record.transportId + ': approval requirements changed after submission. Review this request before import.');
  }

  // Import several approved transports for ONE target in one CTS call, in approval order. Each operation is
  // recorded Prepared → Dispatching before the call; anything uncertain becomes Unknown and is never sent again.
  async function importBatch(target, records, trigger, actor) {
    const results = [], toSend = [], landscapeId = model.landscapeIdOf(target);
    for (const record of records) {
      try {
        checkStillValid(record);
        let operation = model.operationFor(record.id) || model.beginOperation(record.id, backendIdentity(landscapeId));
        if (operation.backendIdentity !== backendIdentity(landscapeId)) throw model.error(409, record.transportId + ': this operation belongs to a different or older SAP connection. Reconcile its original SAP operation before changing the connection.');
        if (operation.status === 'EvidenceReceived') { results.push(finish(record, operation, trigger)); continue; }
        if (operation.status !== 'Prepared') throw model.error(409, record.transportId + ': the import result is uncertain. Check it in SAP; TD never sends it again automatically.');
        toSend.push({record, operation});
      } catch (failure) { results.push({transportId: record.transportId, requestId: record.id, error: failure.message}); }
    }
    if (!toSend.length) return results;
    const batchId = randomUUID(), at = new Date().toISOString(), technicalUser = require('./sap-connection.cjs').configuration(landscapeId).user;
    for (const [index, item] of toSend.entries()) {
      item.operation = model.updateOperation(item.operation.operationId, {status: 'Dispatching', batchId, batchOrder: index, batchSize: toSend.length,
        initiator: actor ? actor.name + ' (' + actor.id + ')' : 'Transport Desk scheduler', technicalUser, dispatchAt: at, lastError: null});
    }
    mail.tick();
    let evidence;
    try {
      evidence = await callDev('IMPORT_BATCH', {target, transportIds: toSend.map(item => item.record.transportId), operationIds: toSend.map(item => item.operation.operationId), ...(actor ? {actorId: actor.id} : {})}, landscapeId);
    } catch (failure) {
      for (const item of toSend) {
        // Only when the SAP bridge proves the import call never started may the operation be tried again.
        model.updateOperation(item.operation.operationId, failure.notDispatched ? {status: 'Prepared', lastError: failure.message} : {status: 'Unknown', lastError: failure.message});
        results.push({transportId: item.record.transportId, requestId: item.record.id, error: failure.message, retry: failure.notDispatched === true});
      }
      return results;
    }
    for (const item of toSend) {
      const proof = evidence.requests.find(row => row.transportId === item.record.transportId);
      if (!proof || proof.uncertain) {
        model.updateOperation(item.operation.operationId, {status: 'Unknown', lastError: 'SAP gave no import evidence for this transport.'});
        results.push({transportId: item.record.transportId, requestId: item.record.id, error: item.record.transportId + ': the import result could not be confirmed. Check its import log in SAP; TD will not send it again.'});
        continue;
      }
      const operation = model.updateOperation(item.operation.operationId, {status: 'EvidenceReceived', evidence: {...proof, batchOrder: evidence.order.indexOf(item.record.transportId), batchSize: evidence.order.length}});
      try { results.push(finish(item.record, operation, trigger)); }
      catch (failure) { model.updateOperation(operation.operationId, {status: 'Unknown', lastError: failure.message}); results.push({transportId: item.record.transportId, requestId: item.record.id, error: failure.message}); }
    }
    return results;
  }
  function finish(record, operation, trigger) {
    const evidence = operation.evidence, landscape = landscapes.get(landscapes.list().some(item => item.id === model.landscapeIdOf(record)) ? model.landscapeIdOf(record) : undefined);
    const connector = connectors.forLandscape(landscape);
    // Type-specific plain explanation (BW after-import step), from the import evidence SAP returned.
    const explained = connector.afterImport?.(landscape, {code: evidence.code, to: operation.target, evidenceSteps: evidence.steps, message: evidence.message, hanaContent: record.hanaContent || []}) || null;
    const job = {operationId: operation.operationId, transportId: operation.transportId, target: operation.target, jobId: operation.operationId, status: 'Completed', code: evidence.code,
      finishedAt: new Date().toISOString(), steps: evidence.steps.map(row => (connector.stepText || (r => ({message: r.TRSTEP + ' ' + r.TRTIME + ' ' + r.TARSYSTEM, code: Number(r.RETCODE)})))(row)),
      ...(landscapes.several() ? {landscapeId: landscape.id} : {}), ...(explained ? {afterImport: explained, message: evidence.message || ''} : {})};
    const attempt = model.finishOperation(record.id, job, trigger, rfc.mode);
    return {...attempt, batchOrder: evidence.batchOrder, batchSize: evidence.batchSize};
  }

  function serialized(task) {
    const work = importTail.then(task);
    importTail = work.catch(() => {});
    return work;
  }

  // 0.5.7.1: TD compares SAP's import queues with its approved requests. An approved transport that is no longer in the
  // import queue of its target is checked in SAP's import log of that target: imported there -> TD records SAP's
  // result (TD did not get it back from that import call); not imported -> shown plainly as "not in the queue",
  // left out of every import, and the administrators and movers are emailed once. Nothing is silent any more.
  let lastReconcile = 0;
  const importPeople = route => access.accounts().filter(user => user.enabled && user.email && user.authType !== 'email' && (user.admin || (route ? access.permitted(user, route.id, 'import') : model.landscape.routes.some(item => access.permitted(user, item.id, 'import'))))).map(user => user.email);
  async function reconcileQueues(force = false) {
    if (!commission.operational() || scheduler.running || (!force && Date.now() - lastReconcile < 60_000)) return;
    lastReconcile = Date.now();
    try { await refreshBackend(false); } catch { return; }   // SAP's queues as they are now (also when nobody has TD open)
    const state = model.snapshot(), processed = new Set(state.attempts.map(item => item.requestId));
    const busy = new Set((state.operations || []).filter(item => item.status !== 'Prepared').map(item => item.requestId));
    const known = target => state.systemStatus?.[target]?.online === true && Array.isArray(state.queues?.[target]);
    for (const record of state.requests.filter(item => item.queueMissing && known(item.route.to) && state.queues[item.route.to].includes(item.transportId)))
      model.annotate(record.id, {queueMissing: null});   // back in the queue: importable again
    const missing = state.requests.filter(record => approved(record) && !processed.has(record.id) && !busy.has(record.id) && !record.queueMissing &&
      known(record.route.to) && !state.queues[record.route.to].includes(record.transportId));
    const byTarget = new Map();
    for (const record of missing) byTarget.set(record.route.to, [...(byTarget.get(record.route.to) || []), record]);
    for (const [target, list] of byTarget) {
      const landscapeId = model.landscapeIdOf(target), landscape = landscapes.get(landscapes.list().some(item => item.id === landscapeId) ? landscapeId : undefined);
      const connector = connectors.forLandscape(landscape);
      let imported;
      try { imported = new Set((await callDev('IMPORTED', {target, transportIds: list.map(record => record.transportId)}, landscapeId)).imported); }
      catch (failure) { console.error('TD could not check the import log of ' + target + ':', failure.message); continue; }
      for (const record of list) {
        if (imported.has(record.transportId)) {
          let rows = [];
          try { rows = (await callDev('LOG', {target, transportId: record.transportId, operationId: randomUUID()}, landscapeId)).rows || []; } catch {}
          const codes = rows.map(row => Number(row.RETCODE)).filter(Number.isInteger), code = codes.length ? Math.max(...codes) : 0;
          const step = connector.stepText || (row => ({message: row.TRSTEP + ' ' + row.TRTIME + ' ' + row.TARSYSTEM, code: Number(row.RETCODE)}));
          model.recordFound(record.id, {code, steps: rows.map(step), connectionMode: rfc.mode, landscapeId: landscapes.several() ? landscape.id : undefined, trigger: 'Found imported in SAP import log',
            message: record.transportId + ' was found imported in the import log of ' + target + ' (TD had not received the result of that import).'});
        } else {
          model.annotate(record.id, {queueMissing: {target, since: new Date().toISOString()}});
          const where = plain.systemLabel(target, record);
          mail.queueDirect({key: 'queue-missing:' + record.id, to: importPeople(record.route), audience: 'Import problem',
            subject: 'Transport Desk: ' + record.transportId + ' is no longer in the ' + where + ' import queue',
            text: record.transportId + (record.transportDescription ? ' (' + record.transportDescription + ')' : '') + ' was approved for ' + where + ', but it is no longer in the import queue of ' + where +
              ' in SAP, and SAP\'s import log shows no import of it into ' + where + '.\nTD will not import it. Ask SAP Basis to check the transport in STMS (transport management) of ' + where.split(' · ').at(-1) +
              '. When it is back in the import queue, TD offers it again by itself.\nRequested by: ' + record.requesterName + (record.ticket ? '\nTicket: ' + record.ticket : '')});
        }
      }
      mail.tick();
    }
  }
  // An import run that did not import everything (or could not run) is never silent: the screen shows it and the
  // administrators and movers are emailed once per problem.
  function reportRunProblem(text) {
    scheduler.lastError = text; scheduler.lastErrorAt = new Date().toISOString();
    mail.queueDirect({key: 'run-problem:' + require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 16) + ':' + new Date().toISOString().slice(0, 10), to: importPeople(), audience: 'Import problem',
      subject: 'Transport Desk: the scheduled import did not import everything', text: text + '\n\nOpen Transport Desk > Transports to see the reason next to each transport.'});
    mail.tick();
  }
  // Approved, due transports that waited past a scheduled run of their landscape without being imported (TD Server was
  // stopped, the computer asleep, or SAP did not answer): their landscapes are run now, at most every 5 minutes.
  let lastCatchUp = 0;
  function overdueLandscapes(now = Date.now()) {
    if (now - lastCatchUp < 300_000) return [];
    return [...new Set(dueRequests(now).filter(record => {
      const previous = schedule.previousFor(model.landscapeIdOf(record));
      return previous && Date.parse(previous) >= Math.max(Date.parse(approvedAt(record)), Date.parse(record.runAt) || 0);
    }).map(record => model.landscapeIdOf(record)))];
  }
  // The automatic import run (every interval): every approved, due transport, one call per target.
  async function runWorker() {
    if(networkShuttingDown)return {code:0,output:'Network settings changing.',results:[]};
    if (!commission.operational()) return {code: 0, output: 'Operations are locked: ' + commission.lockReason().reason, results: []};
    if (scheduler.running) return {code: 0, output: 'An import run is already in progress.', results: []};
    // 0.5.7: each landscape follows its own schedule (the default unless it has an override).
    const dueLandscapes = landscapes.list().map(item => item.id).filter(id => schedule.due(id));
    // 0.5.7.1: a scheduled run TD missed (TD Server stopped, the computer asleep) is made up at once.
    const missed = dueLandscapes.length ? [] : overdueLandscapes();
    if (!dueLandscapes.length && !missed.length) return;
    if (missed.length) lastCatchUp = Date.now();
    const runFor = [...dueLandscapes, ...missed], trigger = dueLandscapes.length ? 'Scheduled' : 'Scheduled (missed run made up)';
    const revision = schedule.revision;
    scheduler.running = true;
    try {
      return await serialized(async () => {
        await refreshBackend();
        commission.assertOperational();
        if (schedule.revision !== revision) return;
        const outcome = await importGroupsNow(importGroups(dueRequests().filter(record => runFor.includes(model.landscapeIdOf(record)))), trigger, undefined, revision);
        if (outcome.code) reportRunProblem(outcome.output); else { scheduler.lastError = null; scheduler.lastErrorAt = null; }
        return outcome;
      });
    } finally {
      scheduler.lastRun = new Date().toISOString();
      if(schedule.revision === revision) for (const id of dueLandscapes) schedule.advance(id);
      scheduler.running = false;
    }
  }
  async function importGroupsNow(groups, trigger, actor, revision) {
    const output = [], all = [];
    let code = 0;
    for (const [target, list] of groups) {
      if (revision !== undefined && revision !== schedule.revision) break;
      for (const result of await importBatch(target, list, trigger, actor)) {
        all.push(result);
        if (result.error) { if (!result.retry) code = 1; output.push(result.error); }
        else { output.push(result.transportId + ' · ' + plain.resultText({...result, to: target})); if (result.code >= 8) code = 1; }
      }
    }
    mail.tick();
    return {code, output: output.join('\n') || 'No approved transports are due.', results: all};
  }
  // 0.5.7: "In TD" when the person approves in TD in at least one landscape where they are an approver.
  function inTdSomewhere(user) {
    if (!landscapes.several()) return access.channel(user);
    const approverIn = id => model.landscape.routes.some(route => route.landscapeId === id && (user.permissions?.[route.id] || []).some(value => !['request', 'import'].includes(value)));
    return landscapes.list().some(item => approverIn(item.id) && access.channel(user, item.id) === 'td') ? 'td' : access.channel(user);
  }
  const mayImport = (user, record) => user.admin || access.permitted(user, record.route.id, 'import');
  // 0.5.7 Emergency import (transports screen): administrators, and movers of that route once the override token
  // is configured. Requesters and approvers never. Every server-side override rule stays in override.cjs.
  const mayEmergency = (user, record) => user.admin || (override.configured() && access.permitted(user, record.route.id, 'import'));
  async function emergencyImport(user, input) {
    const {record} = model.getRequest(input.id);
    if (!mayEmergency(user, record)) throw model.error(403, 'Only administrators and movers may use an emergency import.');
    if (!commission.routeEnabled(record.route.id)) throw model.error(409, record.transportId + ': this route is disabled. Nothing was imported.');
    const approvedRecord = override.approve({...input, id: record.id}, user, {emergency: true});
    mail.tick();
    let result = null, failure = null;
    // Imported at once, through the same path as Import All for this one request.
    try { result = await importOne(record.id, 'Emergency import by ' + user.name, user); } catch (error) { failure = error; }
    const target = record.route.to, production = require('./policy.cjs').isProductionRoute(record.route);
    const resultText = failure ? 'Not imported yet: ' + failure.message : plain.resultText({...result, to: target});
    const people = access.accounts(), requester = people.find(item => item.id === record.requesterId && item.enabled && item.email);
    const to = [...new Set([...people.filter(item => item.admin && item.enabled && item.email).map(item => item.email), ...(requester ? [requester.email] : [])])];
    mail.queueDirect({key: 'emergency:' + record.id, to, audience: 'Emergency import', subject: 'Transport Desk: emergency import of ' + record.transportId + ' into ' + target,
      text: 'Emergency import of ' + record.transportId + (record.transportDescription ? ' (' + record.transportDescription + ')' : '') + ' into ' + target + (production ? ' (production)' : '') +
        ' without the normal approvals.\nBy: ' + user.name + ' (' + user.id + ')\nWhen: ' + plain.when(approvedRecord.override.at) + '\nWhy: ' + approvedRecord.override.reason +
        '\nRequested by: ' + record.requesterName + '\nSkipped approvals: ' + (approvedRecord.override.skippedRoles.join(', ') || 'none') + '\nResult: ' + resultText});
    mail.tick();
    return {requestId: record.id, transportId: record.transportId, target, imported: Boolean(result && !failure), code: result?.code ?? null, resultText, error: failure ? failure.message : null};
  }
  // Import All / Import Selected (movers and administrators): the chosen approved transports of one target go to SAP
  // together in ONE call, in the order they were approved. Anything no longer approved and due is refused by name.
  async function importChosen(user, input) {
    const target = input.target, ids = Array.isArray(input.requestIds) ? input.requestIds : [];
    if (typeof target !== 'string' || !(/^[A-Z][A-Z0-9]{2}\/\d{3}$/.test(target) || model.landscape.routes.some(route => route.to === target)) || !ids.length || ids.length > 50 || new Set(ids).size !== ids.length) throw model.error(400, 'Choose the transports to import.');
    // Who may import is decided first, before anything about the transports is looked up or reported.
    if (!user.admin && !model.landscape.routes.some(route => route.to === target && access.permitted(user, route.id, 'import'))) throw model.error(403, 'You may not import transports into ' + target + '.');
    return serialized(async () => {
      await refreshBackend();
      commission.assertOperational();
      // The automatic import may have taken some of them meanwhile: those are reported as they finished.
      const due = new Map(dueRequests().map(record => [record.id, record])), finished = new Map(model.snapshot().attempts.map(item => [item.requestId, item]));
      const theirs = id => { const record = due.get(id) || model.snapshot().requests.find(item => item.id === id); return !record || mayImport(user, record); };
      if (!ids.every(theirs)) throw model.error(403, 'You may not import these transports into ' + target + '.');
      const records = ids.filter(id => !finished.has(id)).map(id => due.get(id) || (() => { throw model.error(409, 'One of the chosen transports is no longer approved and waiting. Look at the list again.'); })());
      if (records.some(record => record.route.to !== target || !mayImport(user, record))) throw model.error(403, 'You may not import these transports into ' + target + '.');
      const outcome = records.length ? await importGroupsNow(importGroups(records), records.length > 1 ? 'Import All by ' + user.name : 'Import by ' + user.name, user) : {code: 0, output: '', results: []};
      outcome.results.push(...ids.filter(id => finished.has(id)).map(id => finished.get(id)));
      return outcome;
    });
  }

  // What the next import run will do, in plain words, grouped by target in queue order.
  function importPlan(user) {
    if (landscapes.several()) return importPlanSeveral(user);
    const state = model.snapshot(), next = schedule.upcoming;
    const pending = state.requests.filter(record => approved(record) && !state.attempts.some(item => item.requestId === record.id) &&
      !(state.operations || []).some(item => item.requestId === record.id && !['Prepared', 'EvidenceReceived'].includes(item.status)) &&
      (user.admin || access.canSee(user, record)));
    if(!next) return {nextRunAt:null,nextRun:[],later:pending.map(r=>({requestId:r.id,transportId:r.transportId,target:r.route.to,runAt:r.runAt})),running:scheduler.running,text:schedule.status().enabled?'No future automatic imports scheduled.':'Automatic imports suspended.'};
    const groups = importGroups(pending.filter(record => Date.parse(record.runAt) <= Date.parse(next)));
    const later = pending.filter(record => Date.parse(record.runAt) > Date.parse(next)).sort((a, b) => a.runAt.localeCompare(b.runAt));
    return {
      nextRunAt: next, nextRunText: plain.when(next), nextRunClock: plain.clock(next), intervalSeconds: interval / 1000, running: scheduler.running,
      nextRun: [...groups].map(([target, list]) => ({target, transports: list.map(record => ({requestId: record.id, transportId: record.transportId, route: plain.routeLabel(record.route)}))})),
      later: later.map(record => ({requestId: record.id, transportId: record.transportId, target: record.route.to, route: plain.routeLabel(record.route), runAt: record.runAt, runAtText: plain.when(record.runAt)})),
      text: groups.size ? 'Next import run at ' + plain.when(next) + ': ' + [...groups].map(([target, list]) => list.map(record => record.transportId).join(', ') + ' into ' + target).join('; ') + '.' :
        later.length ? 'Nothing is due at the next run (' + plain.when(next) + '). Next scheduled: ' + later[0].transportId + ' into ' + later[0].target + ' at ' + plain.when(later[0].runAt) + '.' :
        'Nothing approved is waiting to be imported. TD checks every ' + interval / 1000 + ' seconds.'
    };
  }
  // Several landscapes: every transport waits for the next run of its own landscape's schedule.
  function importPlanSeveral(user) {
    const state = model.snapshot(), nextOf = record => schedule.upcomingFor(model.landscapeIdOf(record));
    const pending = state.requests.filter(record => approved(record) && !state.attempts.some(item => item.requestId === record.id) &&
      !(state.operations || []).some(item => item.requestId === record.id && !['Prepared', 'EvidenceReceived'].includes(item.status)) &&
      (user.admin || access.canSee(user, record)));
    const due = pending.filter(record => nextOf(record) && Date.parse(record.runAt) <= Date.parse(nextOf(record)));
    const later = pending.filter(record => !due.includes(record)).sort((a, b) => a.runAt.localeCompare(b.runAt));
    const groups = importGroups(due), runs = landscapes.list().map(item => ({landscapeId: item.id, name: item.name, nextRunAt: schedule.upcomingFor(item.id), nextRunText: plain.when(schedule.upcomingFor(item.id))}));
    const next = runs.map(item => item.nextRunAt).filter(Boolean).sort()[0] || null;
    return {nextRunAt: next, nextRunText: plain.when(next), nextRunClock: plain.clock(next), intervalSeconds: interval / 1000, running: scheduler.running, landscapes: runs,
      nextRun: [...groups].map(([target, list]) => ({target, label: plain.systemLabel(target), nextRunAt: nextOf(list[0]), transports: list.map(record => ({requestId: record.id, transportId: record.transportId, route: plain.routeLabel(record.route)}))})),
      later: later.map(record => ({requestId: record.id, transportId: record.transportId, target: record.route.to, route: plain.routeLabel(record.route), runAt: record.runAt, runAtText: plain.when(record.runAt)})),
      text: groups.size ? [...groups].map(([target, list]) => 'Next import run into ' + plain.systemLabel(target) + ' at ' + plain.when(nextOf(list[0])) + ': ' + list.map(record => record.transportId).join(', ') + '.').join(' ') :
        later.length ? 'Nothing is due at the next run. Next scheduled: ' + later[0].transportId + ' into ' + plain.systemLabel(later[0].route.to) + ' at ' + plain.when(later[0].runAt) + '.' :
        'Nothing approved is waiting to be imported.'};
  }
  function importOne(id, trigger, actor) {
    return serialized(async () => {
      await refreshBackend();
      commission.assertOperational();
      const {record} = model.getRequest(id);
      const existing = model.snapshot().attempts.find(item => item.requestId === id);
      if (existing) return existing;
      if(trigger==='Scheduled' && (schedule.custom || !schedule.due())) throw model.error(409,'Schedule changed.');
      const [result] = await importBatch(record.route.to, [record], trigger, actor);
      mail.tick();
      if (result.error) throw model.error(409, result.error);
      return result;
    });
  }

  // Item 7: warn (never block) when this transport changes objects that are also in
  //  - an older transport still waiting ahead of it in the same import queue, or
  //  - a newer transport already imported into the target.
  const objectKey = item => item.programId + ' ' + item.objectType + ' ' + item.name;
  async function overlapFor(transportId, target) {
    const state = model.snapshot(), queue = state.queues?.[target] || [];
    const position = queue.indexOf(transportId);
    const ahead = position > 0 ? queue.slice(0, position) : [];
    const newer = (state.catalog || []).map(item => item.id)
      .filter(id => id !== transportId && id.slice(0, 4) === transportId.slice(0, 4) && id.length === transportId.length && id > transportId && !queue.includes(id));
    const candidates = [...new Set([...ahead, ...newer])].slice(0, 299);
    const {objects} = await callDev('OBJECTS', {transportIds: [transportId, ...candidates]});
    const mine = new Map((objects[transportId] || []).map(item => [objectKey(item), item]));
    const shared = id => (objects[id] || []).filter(item => mine.has(objectKey(item))).map(item => item.name);
    const warnings = [];
    for (const id of ahead) {
      const names = [...new Set(shared(id))];
      if (names.length) warnings.push({kind: 'older-waiting', transportId: id, objects: names.slice(0, 20),
        text: 'Older transport ' + id + ' also changes ' + names.slice(0, 5).join(', ') + (names.length > 5 ? ' and ' + (names.length - 5) + ' more' : '') +
          ' and is still waiting in the ' + target + ' queue. If it is imported after this one, it will overwrite these changes.'});
    }
    const overlappingNewer = newer.filter(id => shared(id).length);
    if (overlappingNewer.length) {
      const {imported} = await callDev('IMPORTED', {target, transportIds: overlappingNewer});
      for (const id of imported) {
        const names = [...new Set(shared(id))];
        warnings.push({kind: 'newer-imported', transportId: id, objects: names.slice(0, 20),
          text: 'Newer transport ' + id + ' also changes ' + names.slice(0, 5).join(', ') + (names.length > 5 ? ' and ' + (names.length - 5) + ' more' : '') +
            ' and is already imported into ' + target + '. Importing this older transport would overwrite the newer version.'});
      }
    }
    // SAP HANA content inside the ABAP request (HTA / HTA for HDI): its packages (R3TR HOTA) and ABAP-managed HDI containers (R3TR AMHC).
    const hanaContent = [...new Set([...mine.values()].filter(item => ['HOTA', 'AMHC'].includes(item.objectType)).map(item => item.name))].slice(0, 20);
    return {checkedAt: new Date().toISOString(), objectCount: mine.size, hanaContent, warnings};
  }
  async function checkOverlap(record) {
    try {
      const result = await overlapFor(record.transportId, record.route.to);
      return model.annotate(record.id, {objectCount: result.objectCount, ...(result.hanaContent.length ? {hanaContent: result.hanaContent} : {}), overlap: {checkedAt: result.checkedAt, warnings: result.warnings}});
    } catch (failure) {
      return model.annotate(record.id, {overlap: {checkedAt: new Date().toISOString(), warnings: [], error: 'TD could not check for overlapping objects: ' + failure.message}});
    }
  }

  // Plain status for each request and a few useful numbers for the dashboard.
  function describe(records, state, users) {
    const attempts = new Map(state.attempts.map(item => [item.requestId, item])), operations = new Map((state.operations || []).map(item => [item.requestId, item]));
    return records.map(record => ({...record, routeLabel: plain.routeLabel(record.route), ticketUrl: ticketService.link(record.ticket), ...(landscapes.several() ? {landscapeId: model.landscapeIdOf(record), landscape: plain.landscapeName(record)} : {}),
      ...plain.requestStatus(record, {attempt: attempts.get(record.id), operation: operations.get(record.id),
      approverNames: users.filter(user => access.mayApprove(user, record)).map(user => user.name), nextRunAt: schedule.upcomingFor(model.landscapeIdOf(record))})}));
  }
  // Mover view: one import queue per target system the user may import into, with ONLY the approved transports
  // that are not imported yet, in the order they were approved.
  function importQueues(user, state, described) {
    const targets = [...new Set(model.landscape.routes.filter(route => commission.routeEnabled(route.id) && (user.admin || access.permitted(user, route.id, 'import'))).map(route => route.to))];
    const attempted = new Set(state.attempts.map(item => item.requestId));
    const operations = new Map((state.operations || []).map(item => [item.requestId, item]));
    const waiting = described.filter(record => approved(record) && !attempted.has(record.id) && mayImport(user, record)).sort(byApproval);
    // Delivery order: landscape by landscape, the entry system, then each system its route delivers to (DEV, QAS, PRD).
    const chain = [];
    for (const item of landscapes.list()) {
      const part = model.landscapePart(item.id); if (!part) continue;
      const own = [part.systems.find(system => system === part.entry || system.startsWith(part.entry + '/'))];
      for (let next; (next = part.routes.find(route => !route.forceOnly && route.from === own.at(-1) && !own.includes(route.to)));) own.push(next.to);
      chain.push(...own);
    }
    const order = target => { const at = chain.indexOf(target); return at < 0 ? chain.length : at; };
    const several = landscapes.several();
    return targets.sort((a, b) => order(a) - order(b)).map(target => ({
      target, sid: target.split('/')[0], client: target.split('/')[1], online: state.systemStatus?.[target]?.online !== false,
      // 0.5.7: the queue's landscape and the next run of that landscape's schedule.
      landscapeId: model.landscapeIdOf(target), ...(several ? {landscape: landscapes.nameOf(model.landscapeIdOf(target)), label: plain.systemLabel(target)} : {}),
      nextRunAt: schedule.upcomingFor(model.landscapeIdOf(target)), nextRunClock: plain.clock(schedule.upcomingFor(model.landscapeIdOf(target))),
      production: model.landscape.routes.some(route => route.to === target && require('./policy.cjs').isProductionRoute(route)),
      transports: waiting.filter(record => record.route.to === target).map(record => ({
        requestId: record.id, routeId: record.route.id, transportId: record.transportId, description: record.transportDescription || '', requesterName: record.requesterName, ticket: record.ticket || '', ticketUrl: record.ticketUrl || '',
        routeLabel: record.routeLabel, approvedAt: approvedAt(record), approvedClock: plain.clock(approvedAt(record)), approvedBy: (record.override || record.approvals.at(-1))?.actorName || '',
        due: Date.parse(record.runAt) <= Date.now() && record.status !== 'missing', missing: record.status === 'missing', runAtClock: plain.clock(record.runAt), status: record.status, statusText: record.statusText,
        operation: operations.get(record.id)?.status || null}))}));
  }
  // What a requester may ask to import: their own released transports (owner = their SAP user) waiting in the
  // import queue of the next route and not requested yet.
  function releasedMine(user, state, own, fresh) {
    const attempted = new Set(state.attempts.map(item => item.requestId));
    const busy = new Set(state.requests.filter(record => !attempted.has(record.id) && !record.cancellation && (!record.rejection || record.override)).map(record => record.transportId + '>' + record.route.to));
    const released = new Map(own.filter(item => /^Released/.test(item.status || '')).map(item => [item.id, item]));
    const routes = model.landscape.routes.filter(route => commission.routeEnabled(route.id) && access.permitted(user, route.id, 'request'));
    return routes.flatMap(route => (fresh && state.systemStatus?.[route.to]?.online === true ? state.queues[route.to] || [] : [])
      .filter(id => released.has(id) && !busy.has(id + '>' + route.to))
      .map(id => ({transportId: id, description: released.get(id).description || '', releasedAt: released.get(id).releasedAt || null,
        releasedClock: plain.clock(released.get(id).releasedAt), routeId: route.id, routeLabel: plain.routeLabel(route), forceOnly: Boolean(route.forceOnly), landscapeId: model.landscapeIdOf(route)})));
  }
  let backupBusy=false;
  const web = http.createServer(tls, async (request, response) => {
    try {
      const raw = request.url;
      if (!raw?.startsWith('/') || raw.startsWith('//') || raw.includes('\\') ||
          ![new URL(serverOrigin).host, new URL(publicOrigin).host].includes(request.headers.host)) {
        throw model.error(403, 'Use the configured Transport Desk address.');
      }
      const url = new URL(raw, publicOrigin);
      const route = url.pathname;
      const method = request.method;
      const header = Buffer.from(String(request.headers.authorization || ''));
      const worker = header.length === workerHeader.length && timingSafeEqual(header, workerHeader);
      const returnTo = /^[a-f0-9-]{36}$/.test(url.searchParams.get('request') || '')
        ? '/?request=' + url.searchParams.get('request') : '/';
      if (method === 'GET' && route === '/') {
        response.writeHead(303, {Location: publicOrigin, 'Cache-Control': 'no-store'}).end();
        return;
      }
      if (method === 'GET' && route === '/api/health') {
        return json(response, 200, {service: 'td-server', publicOrigin, version: '0.5.7.8', operational: commission.operational(), restorePending: backup.isPending()});
      }
      if (backup.isPending() && route !== '/api/session') throw model.error(423, 'Restore is waiting. Stop TD Server and TD Simulator, then start TD Server to apply it.');
      if (method === 'GET' && route === '/auth/silent') {
        try {
          if (!await auth.begin(response, returnTo, {silent: true}))
            response.writeHead(303, {Location: returnTo + (returnTo.includes('?') ? '&' : '?') + 'local=1&sso=unavailable', 'Cache-Control': 'no-store'}).end();
        }
        catch {
          response.writeHead(303, {Location: '/?sso=interaction'}).end();
        }
        return;
      }
      if (method === 'GET' && route === '/auth/login') {
        if (!await auth.begin(response, returnTo, {reauthenticate: url.searchParams.has('verify')})) {
          response.writeHead(303, {Location: returnTo + (returnTo.includes('?') ? '&' : '?') + 'local=1&sso=unavailable', 'Cache-Control': 'no-store'}).end();
        }
        return;
      }
      if (method === 'GET' && route === '/auth/callback') return await auth.finish(request, response, url.search);
      if (method === 'GET' && route === '/api/session') {
        const user = auth.session(request)?.user;
        return json(response, 200,
          {mode: auth.mode, localLoginAvailable: !user && await auth.localLoginAvailable(),
            ssoAvailable: !user && await auth.ssoAvailable(), ssoConfigured: auth.hasSso, ssoButton: auth.hasSso ? plain.signInLabel(require('./sso-config.cjs').settings().issuer) : '',
            bootstrapRequired: access.bootstrapRequired(), licensing: licensing.status(), restorePending: backup.isPending(),
            user: user ? {id: user.id, name: user.name, admin: user.admin, authType: user.authType, sapUserId: user.sapUserId, permissions: user.permissions, approvalChannel: inTdSomewhere(user)} : null});
      }
      const reviewAssets = {'/api/batch-review':['batch-review.html','text/html'],
        '/api/batch-review.js':['batch-review.js','application/javascript'],
        '/api/batch-review.css':['batch-review.css','text/css']};
      if (method === 'GET' && Object.hasOwn(reviewAssets, route)) {
        const [file, type] = reviewAssets[route];
        response.writeHead(200, {'Content-Type':type + '; charset=utf-8', 'Cache-Control':'no-store',
          'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
          'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
        return response.end(fs.readFileSync(path.join(__dirname, file)));
      }
      if (method === 'POST' && route === '/api/mail/incoming') {
        if (!mail.acceptsGateway(header)) throw model.error(401, 'Mail gateway authorization failed.');
        if (!/^message\/rfc822(?:;|$)/i.test(request.headers['content-type'] || '')) {
          throw model.error(415, 'Send message/rfc822.');
        }
        await mail.receiveGateway(await rawBody(request, 1024 * 1024), header);
        return json(response, 202, {accepted: true});
      }
      if (method === 'POST' && !worker && request.headers.origin !== publicOrigin) {
        throw model.error(403, 'The request origin was rejected.');
      }
      if (route.startsWith('/api/admin/backup/')) {
        licensing.assertActivated();
        const actor=auth.session(request)?.user;
        if(!actor)throw model.error(401,'Sign in to continue.');
        if(!actor.admin)throw model.error(403,'Administrator access required.');
      }
      // Certificate files (0.5.7: sign-in service CA, certificate for people's devices, ticket service CA) need a larger body.
      const data = method === 'POST' ? await body(request, route.startsWith('/api/admin/backup/') ? Math.ceil(backup.LIMIT*4/3)+65536 : route.startsWith('/api/admin/tickets') ? 131072 : ['/api/admin/sso-setup', '/api/admin/device-certificate'].includes(route) ? 65536 : 8192) : null;
      if (method === 'POST' && route === '/auth/first-start') return json(response, 201, await auth.firstStart(request, response, data));
      licensing.assertActivated();
      if (method === 'POST' && ['/api/batch-review', '/api/batch-review/submit'].includes(route)) {
        if (worker) throw model.error(403, 'Open the invitation in your browser.');
        return json(response, 200, mail.batchReview(data, auth.session(request)?.user, route.endsWith('/submit')));
      }
      if (method === 'POST' && route === '/auth/set-password') return json(response, 200, auth.setPasswordFromLink(request, response, data));
      if (method === 'POST' && route === '/auth/local') {
        if (await auth.ssoAvailable()) throw model.error(403, 'Company sign-in is available. Sign in with your company account.');
        await auth.loginLocal(request, response, data);
        return json(response, 200, {ok: true});
      }
      if (method === 'POST' && route === '/auth/logout') {
        auth.logout(request, response);
        return json(response, 200, {ok: true});
      }
      if (worker) {
        commission.assertOperational();
        if (method === 'GET' && route === '/api/worker/jobs') {
          await callDev('PING');
          return json(response, 200, {attempts: model.snapshot().attempts});
        }
        if (method === 'POST' && route === '/api/worker/import') {
          if(schedule.custom || !schedule.due()) throw model.error(409,'Automatic imports are controlled by Schedule.');
          return json(response, 200, await importOne(data.id, 'Scheduled'));
        }
        throw model.error(403, 'The worker account has no user permissions.');
      }
      const identity = auth.session(request);
      const user = identity?.user;
      if (!user) throw model.error(401, 'Sign in to continue.');
      // 0.5.7.6: before a backup, say whether TD Simulator is running (its data is included only then).
      if (method === 'GET' && route === '/api/admin/backup/status') {
        if (!user.admin) throw model.error(403, 'Administrator access required.');
        return json(response, 200, {simulatorRunning: await backup.simulatorRunning(), version: backup.version, checkpoint: backup.checkpoint()});
      }
      if (method === 'POST' && route.startsWith('/api/admin/backup/')) {
        if (!user.admin) throw model.error(403, 'Administrator access required.');
        if (backupBusy) throw model.error(409, 'Another backup operation is running.');
        const idle=()=>{if(scheduler.running||pendingOverlap.size||refreshInFlight||model.snapshot().operations?.some(o=>o.status==='Dispatching'))throw model.error(409,'Wait until SAP activity has finished, then try again.');};
        backupBusy=true;
        try {
          if(route.endsWith('/export')) { idle();const made=await backup.create(data.mode,data.password,idle);return json(response,200,{...made,savedAs:backup.save(made.archive,data.mode)}); }
          const p=backup.decode(data.archive,data.password);
          if(route.endsWith('/validate')) return json(response,200,backup.authorize(p));
          if(route.endsWith('/restore')) {
            if(data.confirm!==true)throw model.error(400,'Confirm replacement of the current environment.');
            idle();return json(response,200,{...backup.stage(p),restorePending:true});
          }
          throw model.error(404,'Backup endpoint not found.');
        } finally {backupBusy=false;}
      }
      if (method === 'POST' && route === '/auth/password') return json(response, 200, auth.changePassword(request, response, data));
      if (method === 'GET' && route === '/api/setup') {
        if (user.admin) return json(response, 200, {...commission.status(), certificateRenewal: certificateStatus});
        const operational = commission.operational();
        return json(response, 200, {operational, needsSetup: !operational, startupRunning: commission.status().startupRunning,
          lockReason: operational ? '' : 'Transport Desk is locked until an administrator checks the setup. The administrators have been told by email.'});
      }
      if (route.startsWith('/api/setup/')) {
        if (!user.admin) throw model.error(403, 'Administrator access required.');
        // Setup screens (0.5.6.5): every Save tests at once; the gates are kept in commission.cjs.
        if (method === 'GET' && route === '/api/setup/details') return json(response, 200, await setupSteps.details(user, url.searchParams.get('landscape') || undefined));
        if (method === 'POST' && route === '/api/setup/landscapes') { const result = setupSteps.addLandscape(data, user); commission.navigate(0, user); return json(response, 200, {...result, status: commission.status()}); }
        if (method === 'POST' && route === '/api/setup/landscapes/remove') return json(response, 200, setupSteps.removeLandscape(data, user));
        if (method === 'POST' && route === '/api/setup/landscapes/rename') return json(response, 200, setupSteps.renameLandscape(data, user));
        if (method === 'POST' && route === '/api/setup/wizard') return json(response, 200, commission.navigate(data.to, user));
        if (method === 'POST' && route === '/api/setup/connect') return json(response, 200, await setupSteps.connect(data, user));
        if (method === 'POST' && route === '/api/setup/routes') return json(response, 200, await setupSteps.confirmRoutes(data, user));
        if (method === 'POST' && route === '/api/setup/rfc-user-check') {
          if (!user.admin) throw model.error(403,'Administrator access required.');
          const id=landscapes.get(data.landscapeId || undefined).id;
          return json(response, 200, await require('./sap-connection.cjs').verifyRfcUser(id,data.target));
        }
        if (method === 'POST' && route === '/api/setup/btp') return json(response, 200, await setupSteps.btpConnect(data, user));
        if (method === 'POST' && route === '/api/setup/btp/routes') return json(response, 200, await setupSteps.btpRoutes(data, user));
        if (method === 'POST' && route === '/api/setup/people') return json(response, 200, setupSteps.people(user));
        if (method === 'POST' && route === '/api/setup/mail') return json(response, 200, await setupSteps.saveMail(data, user));
        if (method === 'POST' && route === '/api/setup/mail-test') { await setupSteps.sendTest(user); return json(response, 200, await setupSteps.mailStatus(user)); }
        if (method === 'POST' && route === '/api/setup/mail-check') return json(response, 200, await setupSteps.mailStatus(user));
        if (method === 'POST' && route === '/api/setup/validate') return json(response, 200, await commission.validate(user));
        if (method === 'POST' && route === '/api/setup/prove') return json(response, 200, Array.isArray(data.routeIds) ? commission.provePlan(data, user) : await commission.prove(data, user));
        if (method === 'POST' && route === '/api/setup/complete') return json(response, 200, await commission.complete(user));
        throw model.error(404, 'Setup endpoint not found.');
      }
      if (!route.startsWith('/api/admin')) commission.assertOperational();

      if(route==='/api/schedule' && ['GET','POST'].includes(method)){
        if(!user.admin && !access.routeIds.some(id=>access.permitted(user,id,'import'))) throw model.error(403,'Only administrators and movers can schedule imports.');
        // A landscape's own schedule: administrators and that landscape's movers. Never pauses operations.
        if(method==='POST' && data.landscapeId && !user.admin && !model.landscape.routes.some(item=>item.landscapeId===data.landscapeId && access.permitted(user,item.id,'import'))) throw model.error(403,'Only administrators and movers of this landscape can change its schedule.');
        return json(response,200,method==='GET'?schedule.status():schedule.save(data,user));
      }
      if (method === 'GET' && route === '/api/reports') {
        const report=require('./reports.cjs'),query=Object.fromEntries(url.searchParams);
        const rows=report.records(model.snapshot(),user,query);
        if(query.format==='csv'||query.format==='xlsx'){
          const payload=report[query.format](rows);
          response.writeHead(200,{'Content-Type':query.format==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename="TD-Transport-Register.'+query.format+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
          return response.end(payload);
        }
        const size=Math.max(5,Math.min(100,parseInt(query.pageSize,10)||100)),page=Math.max(1,Math.min(Math.ceil(rows.length/size)||1,parseInt(query.page,10)||1));
        return json(response,200,{columns:report.columns,rows:rows.slice((page-1)*size,page*size),total:rows.length,page,pageSize:size});
      }
      if (method === 'GET' && route === '/api/dev') {
        let fresh = true; try { await refreshBackend(false); } catch { fresh = false; }
        const state = model.snapshot();
        const own = state.samples.filter(item => require('./ownership.cjs').match(user, item));
        const visible = state.requests.filter(record => access.canSee(user, record));
        const described = describe(visible, state, access.accounts());
        const systems = Object.values(state.systemStatus || {});
        return json(response, 200, {
          connectionMode: fresh && (!systems.length || systems.some(item => item.online)) ? 'sap' : 'offline',
          releasedMine: releasedMine(user, state, own, fresh),
          releaseAllowed: releaseInTd.settings().allowed, modifiableMine: fresh ? releaseInTd.modifiableMine(user, state.samples) : [],
          requests: described.map(record => ({...record, canReview: access.canReview(user, record),
            ticketWaiting: access.channel(user, record) === 'ticket' && access.mayApprove(user, record),
            ticketEditable: record.requesterId === user.id && !record.override && !record.cancellation && !record.rejection && record.approvals.length < record.route.approvers.length,
            emergencyImport: record.status === 'waiting' && commission.routeEnabled(record.route.id) && mayEmergency(user, record),
            processed: mayImport(user, record) && ['imported','warnings','failed','uncertain'].includes(record.status),
            reviewed: record.approvals.some(entry => entry.actorId === user.id) || record.rejection?.actorId === user.id})),
          importQueues: importQueues(user, state, described), importPlan: importPlan(user),
          attempts: state.attempts.filter(attempt => visible.some(record => record.id === attempt.requestId)).map(attempt => ({...attempt, resultText: plain.resultText(attempt), atText: plain.when(attempt.at)})),
          operations: (state.operations || []).filter(operation => visible.some(record => record.id === operation.requestId)),
          attention: user.admin ? described.filter(record => ['failed', 'uncertain'].includes(record.status) && Date.now() - Date.parse(record.statusAt) < 86_400_000)
            .map(record => ({transportId: record.transportId, statusText: record.statusText, statusDetail: record.statusDetail, landscapeId: record.landscapeId})) : [],
          approvalPolicy: access.approvalPolicy(), overrideConfigured: override.configured(),
          importProblem: scheduler.lastError && (user.admin || model.landscape.routes.some(item => access.permitted(user, item.id, 'import'))) ? {text: scheduler.lastError, at: scheduler.lastErrorAt} : null,
          // 0.5.7: the landscapes this person belongs to (administrators: all), for the landscape chips.
          tickets: ticketService.forRequests(user), ticketAlert: ticketService.banner(user),
          landscapes: landscapes.several() ? landscapes.list().filter(item => access.landscapesOf(user).includes(item.id)).map(item => ({id: item.id, name: item.name})) : []
        });
      }
      if (method === 'GET' && route === '/api/transport-log') {
        const id = url.searchParams.get('request');
        const {record} = model.getRequest(id);
        if (!access.canSee(user, record)) throw model.error(403, 'You cannot view this transport request.');
        const operation = model.operationFor(id);
        if (!operation) throw model.error(404, 'This request has no backend import operation yet.');
        const proof=operation.evidence;
        const log=proof?.steps?.length?{rows:proof.steps}:await callDev('LOG',{target:operation.target,operationId:operation.operationId,transportId:operation.transportId});
        return json(response,200,{...log,source:proof?.steps?.length?'This import':'Target history',initiator:operation.initiator,dispatch:operation.dispatchAt,
          position:proof?.batchOrder!==undefined?proof.batchOrder+1:operation.batchOrder===undefined?null:operation.batchOrder+1,count:proof?.batchSize??operation.batchSize,code:proof?.code,message:proof?.message});
      }
      if(method==='POST' && route==='/api/requests/batch'){
        if(!Array.isArray(data.items)||!data.items.length||data.items.length>100) throw model.error(400,'Select 1–100 transports.');
        await refreshBackend();
        commission.assertOperational();
        const scopes=access.routeIds.filter(id=>access.permitted(user,id,'request'));
        const batch=randomUUID(), submitted=[], results=[];
        for(const item of data.items){
          try{
            if(!item || !commission.routeEnabled(item.routeId)) throw model.error(403,'Route unavailable.');
            const ticket=ticketService.checkRequest({ticket:data.ticket},item.routeId,user);
            const record=model.submit({...item,reason:data.reason,runAt:data.runAt,ticket},user,scopes,batch);
            submitted.push(record);
            pendingOverlap.add(record.id);
            results.push({id:record.id});
          }catch(e){results.push({error:e.status?e.message:'Could not save request.'});}
        }
        // A long SAP object scan must not exceed the client proxy's 30-second timeout.
        async function checkBatch(){
          try{for(const record of submitted) await checkOverlap(record);}
          finally{for(const record of submitted) pendingOverlap.delete(record.id);mail.tick();}
        }
        checkBatch().catch(()=>console.error('Batch overlap check incomplete.'));
        return json(response,201,{results});
      }
      if (method === 'POST' && route === '/api/requests') {
        await refreshBackend();
        if (!commission.routeEnabled(data.routeId)) throw model.error(403, 'This route is not enabled for this installation.');
        const scopes = access.routeIds.filter(id => access.permitted(user, id, 'request'));
        const submitted = model.submit({...data, ticket: ticketService.checkRequest(data, data.routeId,user)}, user, scopes);
        // The overlap check never blocks: if SAP cannot be asked, the request says so and continues.
        pendingOverlap.add(submitted.id);
        let record;
        try { record = await checkOverlap(submitted); }
        finally { pendingOverlap.delete(submitted.id); }
        mail.tick();
        return json(response, 201, record);
      }
      if (method === 'POST' && route === '/api/approve') {
        const {record} = model.getRequest(data.id);
        ticketService.refuseInTd(user, record);
        if (access.mayApprove(user, record) && access.channel(user, record) === 'email') throw model.error(403, 'You approve by email: reply APPROVE or REJECT to the approval email.');
        if (!access.canReview(user, record)) throw model.error(403, 'You are not eligible for this approval step.');
        if (!['approve', 'reject'].includes(data.decision)) throw model.error(400, 'Choose Approve or Reject.');
        if (require('./policy.cjs').isProductionRoute(record.route) && data.decision === 'approve' && access.approvalPolicy().requirePrdMfa) {
          auth.requireFreshPrd(identity);
        }
        const updated = model.decide(data.id, data.role, user, data.decision, 'app', data.reason);
        mail.tick();
        return json(response, 200, updated);
      }
      if (method === 'POST' && route === '/api/import') return json(response, 200, await importChosen(user, data));
      if (method === 'POST' && route === '/api/requests/ticket') return json(response, 200, ticketService.changeTicket(data, user));
      if (method === 'POST' && route === '/api/cancel') { const record=model.cancel(data.id,user,data.reason);mail.tick();return json(response,200,record); }
      if (method === 'POST' && route === '/api/release') return json(response, 200, await releases.release(user, data));
      if (method === 'POST' && route === '/api/emergency-import') return json(response, 200, await emergencyImport(user, data));
      if (method === 'POST' && route === '/api/override') {
        const approved = override.approve(data, user);
        mail.tick();
        return json(response, 200, approved);
      }
      if (!user.admin) throw model.error(403, 'Administrator access required.');
      if (route === '/api/admin/mail-options' && ['GET','POST'].includes(method))
        return json(response, 200, mail.options(user, data));
      if (route === '/api/admin/people' || route.startsWith('/api/admin/people/')) {
        const mode = await auth.ssoAvailable() ? 'sso' : 'local';
        if (method === 'GET' && route === '/api/admin/people') return json(response, 200, people.list(user, mode));
        if (method === 'POST') {
          if (route === '/api/admin/people' || route === '/api/admin/people/extend') {
            const result = await (route.endsWith('/extend') ? people.extend : people.add)(data, user, mode);
            if (result.added === user.id) auth.followRoleChange(request, user);
            return json(response, 200, result);
          }
          if (route === '/api/admin/people/channel') {
            const updated = await people.setChannel(data, user, mode);
            if (data.id === user.id) auth.followRoleChange(request, user);
            return json(response, 200, {...updated, changed:data.id});
          }
          if (route === '/api/admin/people/landscape-roles') {
            const updated = await people.setLandscapeRoles(data, user, mode);
            if (data.id === user.id) auth.followRoleChange(request, user);
            return json(response, 200, {...updated, changed: data.id});
          }
          if (route === '/api/admin/people/edit') {
            const updated = await people.editProfile(data, user, mode);
            if (data.id === user.id) auth.followRoleChange(request, user);
            return json(response, 200, updated);
          }
          if (route === '/api/admin/people/restore') return json(response, 200, await people.restore(data, user, mode));
          if (route === '/api/admin/people/unlink-sso') {
            if (data.id === user.id && identity.source === 'sso')
              throw model.error(409, 'Ask another administrator to unlink your current company sign-in.');
            const updated = people.unlinkSso(data, user, mode);
            if (data.id === user.id) auth.followRoleChange(request, user);
            return json(response, 200, updated);
          }
          if (route === '/api/admin/people/link-sso') return json(response, 200, await people.linkSso(data, user, mode));
          if (route === '/api/admin/people/remove') return json(response, 200, await people.remove(data, user, mode));
          if (route === '/api/admin/people/resend') return json(response, 200, people.resend(data, user, mode));
        }
      }
      if (method === 'GET' && route === '/api/admin/transports') {
        return json(response, 200, {catalog: (await callDev('CATALOG')).requests, queues: model.snapshot().queues,
          users: access.accounts().filter(item => item.enabled && item.authType !== 'email'),
          routes:model.landscape.routes.map(item=>({...item,label:plain.routeLabel(item)})),requestRoutes:model.landscape.routes.filter(route=>route.from.startsWith(model.landscape.entry+'/'))});
      }
      if (method === 'POST' && route === '/api/admin/add-queue') {
        await refreshBackend();commission.assertOperational();
        const selected=model.landscape.routes.find(item=>item.id===data.routeId);
        if(!selected||!commission.routeEnabled(selected.id))throw model.error(400,'Choose an enabled transport route.');
        const forced=data.force===true,reason=typeof data.reason==='string'?data.reason.trim():'';
        if(!/^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}$/.test(data.transportId||'')||!reason||reason.length>500||forced!==Boolean(selected.forceOnly))throw model.error(400,'Enter a valid transport, a reason and the explicit force option required by this route.');
        const change={id:randomUUID(),at:new Date().toISOString(),actorId:user.id,subject:user.subject||null,transportId:data.transportId,route:selected,force:forced,reason,status:'Prepared'};
        const auditFile=path.join(model.storeRoot,'queue-changes.json');const storeChange=()=>{const rows=fs.existsSync(auditFile)?model.read(auditFile):[];const at=rows.findIndex(row=>row.id===change.id);if(at<0)rows.push(change);else rows[at]=change;model.write(auditFile,rows);};storeChange();
        try{const result=await callDev('ADD_QUEUE',{transportId:data.transportId,target:selected.to,from:selected.from,force:forced,reason,actorId:user.id});change.status='Completed';storeChange();await refreshBackend();await reconcileQueues(true).catch(()=>{});return json(response,200,result);}   // 0.5.7.3: back in the queue → importable at once
        catch(failure){change.status='Unknown';change.error=failure.message;storeChange();throw failure;}
      }
      if (method === 'GET' && route === '/api/admin/transport-detail') {
        return json(response,200,await callDev('DETAIL',{transportId:url.searchParams.get('transport')}));
      }
      if (method === 'POST' && route === '/api/admin/release-transport') {
        if (!releaseInTd.settings().allowed) throw model.error(403,'Release in SAP as the transport owner. TD does not release transports.');
        return json(response, 200, await releases.release(user, data));
      }
      // 0.5.7 operations setting (never pauses operations): requesters may release their own transports in TD.
      if (method === 'POST' && route === '/api/admin/release-setting') return json(response, 200, releaseInTd.save(data, user));
      if (method === 'POST' && route === '/api/admin/ownership-exception') {
        commission.assertOperational();
        const {request:transport}=await callDev('DETAIL',{transportId:data.transportId});
        const requester=access.accounts().find(u=>u.id===data.requesterId);
        return json(response,200,require('./ownership.cjs').record({transport,requester,actor:user,reason:typeof data.reason==='string'?data.reason:'',revoke:data.revoke===true}));
      }
      if (method === 'GET' && route === '/api/admin') {
        return json(response, 200, {...access.configuration(), ssoConfigured: auth.hasSso, ssoSetup: require('./sso-config.cjs').publicSettings(), messages: mail.messages(), incoming: mail.incoming(), mailSetup: mail.settings(), overrideConfigured: override.configured(), releaseSetting: releaseInTd.settings()});
      }
      if (method === 'POST' && route === '/api/admin/sso-setup') return json(response, 200, await require('./sso-config.cjs').save(data));
      if (method === 'GET' && route === '/api/admin/sap-setup') return json(response, 200, require('./sap-connection.cjs').publicSettings());
      if (method === 'POST' && route === '/api/admin/sap-setup') return json(response, 200, require('./sap-connection.cjs').save(data));
      if (method === 'POST' && route === '/api/admin/test-sap') return json(response, 200, await require('./sap-connection.cjs').ping());
      if (method === 'POST' && route === '/api/admin/override-token') return json(response, 200, override.configure(data, user));
      // 0.5.7 operations setting (never pauses operations): the certificate people install on their devices.
      if (method === 'GET' && route === '/api/admin/device-certificates/download') {
        const items = require('./device-cert.cjs').certificates();
        return json(response, 200, items.map(({bytes, ...item}) => ({...item, pem: bytes.toString('utf8')})));
      }
      if (method === 'POST' && route === '/api/admin/device-certificates/send') {
        const person = access.accounts().find(item => item.id === data.id && (item.enabled || item.requestedEnabled) && item.authType !== 'email');
        if (!person || !access.addressOk(person.email)) throw model.error(400, 'Choose an active person with a device sign-in.');
        const items = require('./device-cert.cjs').certificates();
        if (!items.length) throw model.error(409, 'No private CA certificates are currently configured.');
        if (data.confirm !== true || data.email !== person.email || JSON.stringify(data.fingerprints) !== JSON.stringify(items.map(item => item.fingerprint)))
          throw model.error(409, 'Confirm the current recipient and certificate fingerprints before sending.');
        const queued = mail.queueDirect({key: 'certificates:' + require('node:crypto').randomUUID(), to: [person.email], subject: 'Transport Desk: device certificates',
          text: 'Hello ' + person.name + ',\nYour administrator ' + user.name + ' sent current TD public CA certificates. No password reset was requested.',
          audience: 'Device certificates (sent by ' + user.id + ')', deviceCertificate: true, certificateFingerprints:items.map(item => item.fingerprint)});
        mail.tick();
        return json(response, 200, {queued, to: person.email, filenames: items.map(item => item.filename)});
      }
      if (method === 'GET' && route === '/api/admin/device-certificate') return json(response, 200, require('./device-cert.cjs').status());
      if (method === 'POST' && route === '/api/admin/device-certificate') return json(response, 200, data.remove === true ? require('./device-cert.cjs').removeUpload() : require('./device-cert.cjs').upload(data.pem));
      if (method === 'POST' && route === '/api/admin/microsoft-start') return json(response,200,await require('./microsoft-quick.cjs').begin(user.id,data));
      if (method === 'POST' && route === '/api/admin/microsoft-finish') return json(response,200,await require('./microsoft-quick.cjs').finish(user.id,input=>mail.saveSettings(input,true)));
      if (method === 'POST' && route === '/api/admin/mail-setup') return json(response, 200, mail.saveSettings(data));
      if (method === 'POST' && route === '/api/admin/check-inbox') return json(response, 200, await mail.checkInbox());
      if (method === 'GET' && route === '/api/admin/tickets') return json(response, 200, ticketService.adminStatus());
      if (method === 'POST' && route === '/api/admin/tickets') return json(response, 200, ticketService.save(data, user));
      if (method === 'POST' && route === '/api/admin/tickets/test') return json(response, 200, await ticketService.test(data));
      if (method === 'POST' && route === '/api/admin/tickets/retry') return json(response, 200, ticketService.retry());
      if (method === 'POST' && route === '/api/admin/approval-policy') {
        require('./ticket-approvals.cjs').assertPolicy(data);
        const policy = access.saveApprovalPolicy(data, user);
        commission.watch(); mail.tick();
        return json(response, 200, policy);
      }
      if (method === 'POST' && route === '/api/admin/users') {
        if (data.password && data.password !== data.confirmPassword) throw model.error(400, 'Enter and confirm the same password.');
        const saved = await access.saveUser(data, user);
        commission.watch(); mail.tick();
        return json(response, 200, saved);
      }
      throw model.error(404, 'Endpoint not found.');
    } catch (err) {
      if (!err.status) console.error(err.message);
      if (!response.destroyed && !response.headersSent) json(response, err.status || 500, {error: err.status ? err.message : 'Simulator operation failed.', ...(err.diagnostic ? {diagnostic:err.diagnostic} : {})});
    }
  });
  web.once('error', error => { console.error(error.message); process.exit(1); });
  secureServer = web;

  setInterval(() => runWorker().catch(failure => reportRunProblem('The scheduled import run could not run: ' + failure.message)), interval).unref();
  setInterval(() => !networkShuttingDown && reconcileQueues().catch(failure => console.error('Queue check failed:', failure.message)), 15_000).unref();
  // Once a day: renew the certificate if due (hot reload) and warn about an expiring company certificate.
  setInterval(() => renewCertificate().then(companyCertificateWarning), Number(process.env.TD_CERT_CHECK_MS || 86_400_000)).unref();
  web.requestTimeout = 30_000;
  web.headersTimeout = 15_000;
  web.listen(port, process.env.TD_SERVER_BIND || '127.0.0.1', () => {
    console.log('TD server 0.5.7.8 listening at ' + serverOrigin);
    // A failed SAP refresh must not stop the startup checks: they retry on their own schedule.
    (async()=>{if(require('./sap-connection.cjs').configuration().host)await refreshBackend().catch(e=>console.error('SAP refresh at start:',e.message));await commission.startup();})().catch(e=>console.error('Startup check:',e.message));
    console.log('Next automatic import:',schedule.upcoming||'none');
  });
  // The launcher uses IPC (also on Windows) to change addresses without interrupting an SAP import.
  process.on('message', async message=>{
    if(message?.type==='network-refresh'){
      try{tls.key=fs.readFileSync(process.env.TD_TLS_KEY);tls.cert=fs.readFileSync(process.env.TD_TLS_CERT);web.setSecureContext(tls);}
      catch(error){console.error('Could not reload the network certificate: '+error.message);}
    }
    if(message?.type==='network-restart'&&!networkShuttingDown){
      networkShuttingDown=true;
      const drained=new Promise(resolve=>web.close(resolve));
      await drained;
      while(scheduler.running)await new Promise(resolve=>setTimeout(resolve,200));
      await importTail;
      process.exit(0);
    }
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    web.close();
    setTimeout(() => process.exit(0), 300).unref();
  });
}

start().catch(error => { console.error(error.message); process.exit(1); });
