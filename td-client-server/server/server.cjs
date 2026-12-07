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
const {createCommission} = require('./commission.cjs');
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

async function body(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) {
    throw model.error(415, 'Send application/json.');
  }
  const source = await rawBody(request, 8192);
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
  const mail = createMail(auth.mode, {isOperational: () => commission?.operational() === true, publicOrigin});
  const rfc = await connect();
  commission = createCommission({mail, auth, publicOrigin, serverOrigin, cert: tls.cert, backend: rfc});
  let importTail = Promise.resolve();
  const scheduler = {running: false, lastRun: null, lastError: null};


  async function callDev(operation, fields = {}) {
    try {
      return await rfc.call({operation, ...fields});
    } catch (error) {
      throw Object.assign(model.error(502, (error.code ? error.code + ' · ' : '') + error.message), {code: error.code});
    }
  }

  let refreshInFlight=null, lastRefresh=0;
  async function refreshBackend(force=true) {
    if (!['pseudo','sap'].includes(rfc.mode)) return;
    if(refreshInFlight)return refreshInFlight;
    if(!force&&Date.now()-lastRefresh<5000)return;
    const identity=backendIdentity();
    refreshInFlight=(async()=>{
    const {landscape} = await callDev('LANDSCAPE');
    const {requests: catalog} = await callDev('CATALOG');
    const prior = model.snapshot(), queues = {}, systemStatus = {};
    await Promise.all(landscape.systems.map(async target => {
      try { const result = await callDev('QUEUE', {target}); queues[target] = result.queue.map(record => record.id); systemStatus[target] = {online: true}; }
      catch (failure) { queues[target] = prior.queues[target] || []; systemStatus[target] = {online: false, error: failure.message}; }
    }));
    if(identity!==backendIdentity())throw model.error(409,'The backend changed during discovery. Refresh the configured connection.');
    model.syncBackend({landscape, catalog, queues, systemStatus, requiresAssignment: rfc.mode === 'pseudo'});
    lastRefresh=Date.now();
    })();
    try{return await refreshInFlight;}finally{refreshInFlight=null;}
  }

  function backendIdentity() {
    const cfg=rfc.mode==='sap'?require('./sap-connection.cjs').configuration():{root:require('../simulator/common.cjs').root()};
    return require('node:crypto').createHash('sha256').update(JSON.stringify({mode:rfc.mode,sid:cfg.sid,host:cfg.host,sysnr:cfg.sysnr,client:cfg.client,root:cfg.root})).digest('hex');
  }
  async function asynchronousImport(id, trigger) {
    let operation = model.operationFor(id);
    if (!operation) operation = model.beginOperation(id, backendIdentity());
    const existing = model.snapshot().attempts.find(item => item.requestId === id); if (existing) return existing;
    if(operation.backendIdentity!==backendIdentity())throw model.error(409,'This operation belongs to a different or older backend configuration. Reconcile its original SAP operation before changing the connection.');
    let job;
    try {
      if (operation.status !== 'Prepared') {
        try { ({job} = await callDev('STATUS', {target: operation.target, operationId: operation.operationId})); }
        catch (failure) {
          if (failure.code !== 'OPERATION_NOT_FOUND' || operation.status === 'Running') throw failure;
          // Confirmed absence permits dispatch with the SAME persistent operation ID.
        }
      }
      if (!job) {
        model.updateOperation(operation.operationId, {status: 'Dispatching'});
        const {record}=model.getRequest(id);
        ({job} = await callDev('IMPORT', {target: operation.target, transportId: operation.transportId, operationId: operation.operationId, actorId: record.override?.actorId || record.approvals.at(-1)?.actorId || record.requesterId, reason: record.override?.reason || record.force?.reason || record.reason,force:record.force?.enabled===true}));
      }
      model.updateOperation(operation.operationId, {status: job.status, jobId: job.jobId, steps: job.steps, lastError: null});
      if (job.status === 'Completed') return model.finishOperation(id, job, trigger, rfc.mode);
      return {transportId: operation.transportId, result: 'Import running', code: null, operationId: operation.operationId};
    } catch (failure) {
      model.updateOperation(operation.operationId, {status: 'Unknown', lastError: failure.message});
      throw failure;
    }
  }

  function importThroughDev(id, trigger) {
    const work = importTail.then(async () => {
      if(['pseudo','sap'].includes(rfc.mode))await refreshBackend();
      commission.assertOperational();
      const {record: submitted} = model.getRequest(id);
      const currentRoute = model.landscape.routes.find(route => route.id === submitted.route.id);
      if (!commission.routeEnabled(submitted.route.id) || !currentRoute || currentRoute.from !== submitted.route.from || currentRoute.to !== submitted.route.to) throw model.error(409, 'This route is disabled or its target changed. The request must be reviewed before import.');
      if (!submitted.override && JSON.stringify(currentRoute.approvers) !== JSON.stringify(submitted.route.approvers)) throw model.error(409, 'Approval requirements changed after submission. Review this request explicitly before import.');
      if (['pseudo','sap'].includes(rfc.mode)) { const result = await asynchronousImport(id, trigger); mail.tick(); return result; }
      const {record, existing} = model.prepareImport(id);
      if (existing) return existing;
      const reply = await callDev('IMPORT', {transportId: record.transportId, target: record.route.to});
      const result = model.importRequest(id, trigger, reply.code, rfc.mode); mail.tick(); return result;
    });
    importTail = work.catch(() => {});
    return work;
  }

  async function runWorker() {
    if (!commission.operational()) return {code: 0, output: 'Operations locked: complete installation activation and configuration.'};
    if (scheduler.running) return {code: 0, output: 'A scheduler cycle is already running.'};
    scheduler.running = true;
    const output = [];
    let code = 0;
    try {
      const processed = new Set(model.snapshot().attempts.map(item => item.requestId));
      for (const record of model.requests()) {
        if (record.cancellation || processed.has(record.id) || Date.parse(record.runAt) > Date.now() ||
            (!record.override && (record.rejection ||
            !record.route.approvers.every((role, index) => record.approvals[index]?.role === role)))) continue;
        try {
          const result = await importThroughDev(record.id, 'Scheduled');
          output.push(result.transportId + ' · ' + result.result + (result.code === null ? '' : ' · RC ' + result.code));
          if (result.code >= 8) code = 1;
        } catch (failure) { code = 1; output.push(failure.message); }
      }
      scheduler.lastError = code ? output.join('\n') : null;
      return {code, output: output.join('\n') || 'No approved transports are due.'};
    } finally {
      scheduler.lastRun = new Date().toISOString();
      scheduler.running = false;
    }
  }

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
        return json(response, 200, {service: 'td-server', publicOrigin, version: '0.3.2', simulator: ['mock','pseudo'].includes(rfc.mode), operational: commission.operational()});
      }
      if (method === 'GET' && route === '/auth/silent') {
        try { await auth.begin(response, returnTo, {silent: true}); }
        catch {
          response.writeHead(303, {Location: '/?sso=interaction'}).end();
        }
        return;
      }
      if (method === 'GET' && route === '/auth/login') {
        if (!await auth.begin(response, returnTo, {reauthenticate: url.searchParams.has('verify')})) {
          response.writeHead(303, {Location: returnTo, 'Cache-Control': 'no-store'}).end();
        }
        return;
      }
      if (method === 'GET' && route === '/auth/callback') return await auth.finish(request, response, url.search);
      if (method === 'GET' && route === '/api/session') {
        const user = auth.session(request)?.user;
        return json(response, 200,
          {mode: auth.mode, localLoginAvailable: !user && await auth.localLoginAvailable(),
            ssoConfigured: auth.hasSso, bootstrapRequired: access.bootstrapRequired(), licensing: licensing.status(),
            user: user ? {id: user.id, name: user.name, admin: user.admin, authType: user.authType, permissions: user.permissions} : null});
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
      const data = method === 'POST' ? await body(request) : null;
      if (method === 'POST' && route === '/api/license/activate') return json(response, 200, licensing.activate(data));
      licensing.assertActivated();
      if (method === 'POST' && route === '/auth/bootstrap') return json(response, 201, await auth.bootstrap(request, response, data));
      if (method === 'POST' && route === '/auth/local') {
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
          return json(response, 200, await importThroughDev(data.id, 'Scheduled'));
        }
        throw model.error(403, 'The worker account has no user permissions.');
      }
      const identity = auth.session(request);
      const user = identity?.user;
      if (!user) throw model.error(401, 'Sign in to continue.');
      if (method === 'POST' && route === '/auth/password') return json(response, 200, auth.changePassword(request, response, data));
      if (method === 'GET' && route === '/api/setup') return json(response, 200, user.admin ? commission.status() : {operational: commission.operational(), needsSetup: !commission.operational(), startupRunning: commission.status().startupRunning});
      if (route.startsWith('/api/setup/')) {
        if (!user.admin) throw model.error(403, 'Administrator access required.');
        if (method === 'POST' && route === '/api/setup/wizard') { if(data.step===1&&!data.back) await refreshBackend(); return json(response, 200, await commission.advance(data,user)); }
        if (method === 'POST' && route === '/api/setup/settings') return json(response, 200, commission.save(data, user));
        if (method === 'POST' && route === '/api/setup/validate') return json(response, 200, await commission.validate(user));
        if (method === 'POST' && route === '/api/setup/complete') return json(response, 200, commission.complete(user));
        if (method === 'POST' && route === '/api/setup/mail-test') return json(response, 200, await mail.verifyRoundTrip(user));
        if (route === '/api/setup/simulator-landscape') {
          if (rfc.mode !== 'pseudo') throw model.error(409, 'This configuration belongs to the standalone simulated SAP landscape.');
          if (method === 'POST') {
            const {landscape} = await callDev('SET_LANDSCAPE', {landscape: data});
            await require('../simulator/gateway-deployment.cjs').deploy();
            await refreshBackend();
            return json(response, 200, {landscape});
          }
          if (method === 'GET') return json(response, 200, await callDev('LANDSCAPE'));
        }
        if (method === 'POST' && route === '/api/setup/discover') { if(rfc.mode==='pseudo')await require('../simulator/gateway-deployment.cjs').deploy(); await refreshBackend(); return json(response, 200, {...commission.status(), landscape: model.landscape}); }
        if (method === 'POST' && route === '/api/setup/start-hosts') {
          if (rfc.mode !== 'pseudo') throw model.error(409, 'This action requires the standalone pseudo-SAP backend.');
          const control = require('../simulator/control.cjs');
          let systems = []; try { systems = Object.values(require('../simulator/common.cjs').domain().systems); } catch {}
          for (const role of ['DEV', 'QAS', 'PRD']) await control.start(systems.find(system => system.role === role)?.sid || role, role);
          const deployment=await require('../simulator/gateway-deployment.cjs').deploy();
          await refreshBackend(); return json(response, 200, {...commission.status(),deployment});
        }
        throw model.error(404, 'Setup endpoint not found.');
      }
      if (!route.startsWith('/api/admin')) commission.assertOperational();

      if (method === 'GET' && route === '/api/dev') {
        if (['pseudo','sap'].includes(rfc.mode)) { try { await refreshBackend(false); } catch {} }
        const state = model.snapshot();
        const visible = state.requests.filter(record => access.canSee(user, record));
        const allowed = model.landscape.routes.filter(item => commission.routeEnabled(item.id) && access.permitted(user, item.id, 'request'));
        let connectionMode = rfc.mode;
        if(['pseudo','sap'].includes(rfc.mode)){if(Object.values(state.systemStatus||{}).length&&!Object.values(state.systemStatus||{}).some(item=>item.online))connectionMode='offline';}
        else {try { await callDev('PING'); } catch { connectionMode = 'offline'; }}
        return json(response, 200, {
          ...state, connectionMode,
          requests: visible.map(record => ({...record, canReview: access.canReview(user, record)})),
          attempts: state.attempts.filter(attempt => visible.some(record => record.id === attempt.requestId)),
          operations: (state.operations || []).filter(operation => visible.some(record => record.id === operation.requestId)),
          occupied: state.requests.filter(record => !state.attempts.some(attempt=>attempt.requestId===record.id)&&!record.cancellation && (!record.rejection || record.override)).map(({transportId, route}) => ({transportId, to: route.to})),
          requestRoutes: allowed, approvalPolicy: access.approvalPolicy(), scheduler, overrideConfigured: override.configured()
        });
      }
      if (method === 'GET' && route === '/api/transport-log') {
        const id = url.searchParams.get('request');
        const {record} = model.getRequest(id);
        if (!access.canSee(user, record)) throw model.error(403, 'You cannot view this transport request.');
        const operation = model.operationFor(id);
        if (!operation) throw model.error(404, 'This request has no backend import operation yet.');
        return json(response, 200, await callDev('LOG', {target: operation.target, operationId: operation.operationId}));
      }
      if (method === 'POST' && route === '/api/requests') {
        if (['pseudo','sap'].includes(rfc.mode)) await refreshBackend();
        if (!commission.routeEnabled(data.routeId)) throw model.error(403, 'This route is not enabled for this installation.');
        const scopes = access.routeIds.filter(id => access.permitted(user, id, 'request'));
        const record = model.submit(data, user, scopes);
        mail.tick();
        return json(response, 201, record);
      }
      if (method === 'POST' && route === '/api/approve') {
        const {record} = model.getRequest(data.id);
        if (!access.canReview(user, record)) throw model.error(403, 'You are not eligible for this approval step.');
        if (!['approve', 'reject'].includes(data.decision)) throw model.error(400, 'Choose approve or reject.');
        if (require('./policy.cjs').isProductionRoute(record.route) && data.decision === 'approve' && access.approvalPolicy().requirePrdMfa) {
          auth.requireFreshPrd(identity);
        }
        const updated = model.decide(data.id, data.role, user, data.decision, 'app', data.reason);
        mail.tick();
        return json(response, 200, updated);
      }
      if (method === 'POST' && route === '/api/cancel') { const record=model.cancel(data.id,user,data.reason);mail.tick();return json(response,200,record); }
      if (method === 'POST' && route === '/api/override') {
        const approved = override.approve(data, user);
        mail.tick();
        return json(response, 200, approved);
      }
      if (!user.admin) throw model.error(403, 'Administrator access required.');
      if (method === 'GET' && route === '/api/admin/transports') {
        if (!['pseudo','sap'].includes(rfc.mode)) throw model.error(409, 'Choose a transport backend first.');
        if(rfc.mode==='pseudo')await callDev('SET_USERS', {users: access.accounts().map(({id,name,enabled,authType}) => ({id,name,enabled,authType}))});
        return json(response, 200, {catalog: (await callDev('CATALOG')).requests, simulation:rfc.mode==='pseudo',
          users: access.accounts().filter(item => item.enabled && item.authType !== 'email'),
          routes:model.landscape.routes,requestRoutes:model.landscape.routes.filter(route=>route.from.startsWith(model.landscape.entry+'/'))});
      }
      if (method === 'POST' && route === '/api/admin/add-queue') {
        await refreshBackend();commission.assertOperational();
        const selected=model.landscape.routes.find(item=>item.id===data.routeId);
        if(!selected||!commission.routeEnabled(selected.id))throw model.error(400,'Choose an enabled transport route.');
        const forced=data.force===true,reason=typeof data.reason==='string'?data.reason.trim():'';
        if(!/^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}$/.test(data.transportId||'')||!reason||reason.length>500||forced!==Boolean(selected.forceOnly))throw model.error(400,'Enter a valid transport, a reason and the explicit force option required by this route.');
        const change={id:randomUUID(),at:new Date().toISOString(),actorId:user.id,subject:user.subject||null,transportId:data.transportId,route:selected,force:forced,reason,status:'Prepared'};
        const auditFile=path.join(model.storeRoot,'queue-changes.json');const storeChange=()=>{const rows=fs.existsSync(auditFile)?model.read(auditFile):[];const at=rows.findIndex(row=>row.id===change.id);if(at<0)rows.push(change);else rows[at]=change;model.write(auditFile,rows);};storeChange();
        try{const result=await callDev('ADD_QUEUE',{transportId:data.transportId,target:selected.to,from:selected.from,force:forced,reason,actorId:user.id});change.status='Completed';storeChange();await refreshBackend();return json(response,200,result);}
        catch(failure){change.status='Unknown';change.error=failure.message;storeChange();throw failure;}
      }
      if (method === 'GET' && route === '/api/admin/transport-detail') {
        if(rfc.mode==='sap')return json(response,200,await callDev('DETAIL',{transportId:url.searchParams.get('transport')}));
        const {requests}=await callDev('CATALOG');const record=requests.find(item=>item.id===url.searchParams.get('transport'));
        if(!record)throw model.error(404,'Transport not found.');return json(response,200,{request:record});
      }
      if (method === 'POST' && route === '/api/admin/release-transport') {
        commission.assertOperational();
        if (!['pseudo','sap'].includes(rfc.mode)) throw model.error(409, 'Choose a transport backend first.');
        const result = await callDev('RELEASE', {transportId: data.transportId, actorId: user.id,reason: typeof data.reason==='string'?data.reason:'Release requested by '+user.id});
        await refreshBackend(); return json(response, 200, result);
      }
      if (method === 'POST' && route === '/api/admin/transport-assignment') {
        if (rfc.mode !== 'pseudo') throw model.error(409, 'This operation requires the standalone pseudo-SAP host.');
        const users = access.accounts().filter(item => item.enabled && item.authType !== 'email');
        if (!users.some(item => item.id === data.creatorId) || !users.some(item => item.id === data.requesterId && model.landscape.routes.some(route=>route.from.startsWith(model.landscape.entry+'/')&&access.permitted(item,route.id,'request')))) throw model.error(400, 'Choose an enabled creator and a requester authorized for the development route.');
        await callDev('SET_USERS', {users: users.map(({id,name,enabled,authType}) => ({id,name,enabled,authType}))});
        const result = await callDev('ASSIGN', {transportId: data.transportId, creatorId: data.creatorId, requesterId: data.requesterId, actorId: user.id});
        await refreshBackend(); return json(response, 200, result);
      }
      if (method === 'GET' && route === '/api/admin') {
        return json(response, 200, {...access.configuration(), ssoConfigured: auth.hasSso, ssoSetup: require('./sso-config.cjs').publicSettings(), messages: mail.messages(), incoming: mail.incoming(), mailSetup: mail.settings(), overrideConfigured: override.configured()});
      }
      if (method === 'POST' && route === '/api/admin/sso-setup') return json(response, 200, await require('./sso-config.cjs').save(data));
      if (method === 'GET' && route === '/api/admin/sap-setup') return json(response, 200, require('./sap-connection.cjs').publicSettings());
      if (method === 'POST' && route === '/api/admin/sap-setup') return json(response, 200, require('./sap-connection.cjs').save(data));
      if (method === 'POST' && route === '/api/admin/test-sap') return json(response, 200, await require('./sap-connection.cjs').ping());
      if (method === 'POST' && route === '/api/admin/directory-check') return json(response, 200, await require('./directory.cjs').verify(data.login));
      if (method === 'POST' && route === '/api/admin/override-token') return json(response, 200, override.configure(data, user));
      if (method === 'POST' && route === '/api/admin/mail-setup') return json(response, 200, mail.saveSettings(data));
      if (method === 'POST' && route === '/api/admin/check-inbox') return json(response, 200, await mail.checkInbox());
      if (method === 'POST' && route === '/api/admin/approval-policy') {
        const policy = access.saveApprovalPolicy(data, user);
        mail.tick();
        return json(response, 200, policy);
      }
      if (method === 'POST' && route === '/api/admin/email-settings') return json(response, 200, access.saveEmailSettings(data));
      if (method === 'POST' && route === '/api/admin/users') {
        if (data.password && data.password !== data.confirmPassword) throw model.error(400, 'Enter and confirm the same password.');
        const saved = await access.saveUser(data, user);
        if (rfc.mode === 'pseudo') callDev('SET_USERS', {users: access.accounts().map(({id,name,enabled,authType}) => ({id,name,enabled,authType}))}).catch(() => {});
        mail.tick();
        return json(response, 200, saved);
      }
      if (method === 'POST' && route === '/api/dev/import') {
        return json(response, 200, await importThroughDev(data.id, 'Manual'));
      }
      if (method === 'POST' && route === '/api/run-worker') return json(response, 200, await runWorker());
      throw model.error(404, 'Endpoint not found.');
    } catch (err) {
      if (!err.status) console.error(err.message);
      if (!response.destroyed && !response.headersSent) json(response, err.status || 500, {error: err.status ? err.message : 'Simulator operation failed.'});
    }
  });
  web.once('error', error => { console.error(error.message); process.exit(1); });
  const interval = Number(process.env.TD_SCHEDULER_MS || 10_000);
  if (!Number.isInteger(interval) || interval < 1000) throw new Error('Use a scheduler interval of at least 1000 milliseconds.');
  setInterval(() => runWorker().catch(() => { scheduler.lastError = 'The scheduler cycle failed.'; }), interval).unref();
  web.requestTimeout = 30_000;
  web.headersTimeout = 15_000;
  web.listen(port, process.env.TD_SERVER_BIND || '127.0.0.1', () => {
    console.log('TD server 0.3.2 listening at ' + serverOrigin);
    commission.startup().catch(e => console.error('Startup check:',e.message));
    console.log('Automatic scheduler runs every ' + interval / 1000 + ' seconds.');
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    web.close();
    setTimeout(() => process.exit(0), 300).unref();
  });
}

start().catch(error => { console.error(error.message); process.exit(1); });
