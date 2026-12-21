'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash, X509Certificate} = require('node:crypto');
const {storeRoot, read, write, error, landscape} = require('./model.cjs');
const access = require('./access.cjs');
const vault = require('./vault.cjs');
const plain = require('./plain.cjs');
const landscapes = require('./landscapes.cjs');
const file = path.join(storeRoot, 'commissioning.json');
const alertsFile = path.join(storeRoot, 'lock-alerts.json');
const fingerprintVersion = 2;
const envMs = (name, fallback) => { const value = Number(process.env[name]); return Number.isFinite(value) && value >= 100 ? value : fallback; };

function createCommission({mail, auth, publicOrigin, serverOrigin, certificate, legacyCertificate, backend, beforeStartupAttempt = async () => {}}) {
  // Wizard screens (0.5.6): 0 Connect to SAP, 1 People, 2 Email, 3 Finish. A 0.5.5 wizardStep (0-6) is carried over:
  // connection/discovery/routes -> Connect to SAP, company sign-in/users -> People, email -> Email, final validation -> Finish.
  const legacySteps = [0, 0, 0, 1, 1, 2, 3];
  const load = () => {
    const state = fs.existsSync(file) ? read(file) : {schema: 1, settings: {}, checks: [], commissioned: null};
    state.settings ||= {}; state.checks ||= [];
    if (state.wizardVersion !== 2) {
      if (Number.isInteger(state.wizardStep)) state.wizardStep = legacySteps[Math.max(0, Math.min(6, state.wizardStep))];
      state.wizardVersion = 2;
    }
    if (!Number.isInteger(state.wizardStep)) state.wizardStep = 0;
    return state;
  };
  const certificateBytes = () => typeof certificate === 'function' ? certificate() : certificate;

  // Only real setup decisions. Passwords, password revisions, tokens, secrets and SSO
  // subject/verification/revision fields change in everyday use and must never lock operations.
  function decisions() {
    const state = load();
    const sap = require('./sap-connection.cjs').configuration();
    const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value?.[key] ?? null]));
    const sso = require('./sso-config.cjs').settings();
    const {connected, managed, savedCredentials, ...mailbox} = mail.settings();
    // 0.5.7: the landscape list and each further landscape's connection. Left out for the 0.5.6.5 default (one
    // landscape "ERP"), so an upgrade keeps the confirmed setup and never pauses operations.
    const several = landscapes.decisions();
    const sapOf = id => { const cfg = require('./sap-connection.cjs').configuration(id);
      if (cfg.kind === 'ctms') return {kind: 'ctms', key: require('./connectors/ctms.cjs').keyHash(cfg.serviceKey), caHash: cfg.caHash || null, nodes: cfg.nodes || [], production: cfg.production || []};
      return {...pick(cfg, ['sid', 'host', 'sysnr', 'client', 'port', 'user', 'connectionType', 'snc', 'sncPartner', 'sncName', 'sncLib', 'gatewayService', 'programId']), routeMappings: cfg.routeMappings || [], destinations: cfg.destinations || {}}; };
    return {
      ...(several ? {landscapes: several.map(item => landscapes.isFirst(item.id) ? item : {...item, sap: sapOf(item.id)})} : {}),
      ownershipPolicy: 'sap-owner-v1',
      sap: {...pick(sap, ['sid', 'host', 'sysnr', 'client', 'port', 'user', 'connectionType', 'snc', 'sncPartner', 'sncName', 'sncLib', 'gatewayService', 'programId']),
        routeMappings: sap.routeMappings || [], destinations: sap.destinations || {}},
      routes: {enabled: [...(state.settings.routes || [])].sort(), approvalRequired: state.settings.approvalRequired || {}, emailRequired: state.settings.emailRequired ?? null,
        entry: landscape.entry, systems: landscape.systems, landscape: landscape.routes.map(route => pick(route, ['id', 'from', 'to', 'isProduction', 'forceOnly', 'approvers']))},
      policy: access.approvalPolicy(),
      users: governingUsers(),
      mail: mailbox,
      // The sign-in service CA file is an identity decision (like the issuer); absent, the decision is as in 0.5.6.5.
      sso: {...pick(sso, ['type', 'issuer', 'clientId', 'tenant', 'prdAcr']), ...(sso.caHash ? {caHash: sso.caHash} : {})},
      origins: {publicOrigin, serverOrigin}, backend: backend.mode
    };
  }
  // People whose role is a setup decision: administrators, approvers and movers, with their approval channel.
  // Requesters are left out on purpose: adding a requester never pauses operations (every request is still approved).
  function governingUsers() {
    const decisive = permissions => Object.fromEntries(Object.entries(permissions || {}).map(([route, values]) => [route, values.filter(value => value !== 'request')]).filter(([, values]) => values.length));
    return access.accounts().map(user => ({id: user.id, admin: user.admin === true, enabled: (user.requestedEnabled ?? user.enabled) === true, authType: user.authType,
      email: String(user.email || '').toLowerCase(), sapUserId: user.sapUserId || '', channel: access.channel(user), permissions: decisive(user.permissions),
      // 0.5.7 per-landscape channel (not the first landscape); only present when set, so 0.5.6.5 people hash as before.
      ...(user.landscapeChannels && Object.keys(user.landscapeChannels).length ? {channels: user.landscapeChannels} : {})}))
      .filter(user => user.admin || Object.keys(user.permissions).length).sort((a, b) => a.id.localeCompare(b.id));
  }
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  function fingerprint() { return hash(decisions()); }
  // The 0.5.5 fingerprint, kept only to carry an existing commissioning over without locking it.
  function legacyFingerprint() {
    const state = load();
    return createHash('sha256').update(JSON.stringify({ownershipPolicy:'sap-owner-v1',settings: state.settings, backendLandscape: {entry:landscape.entry,systems:landscape.systems,routes:landscape.routes}, access: access.configuration(),
      credentialRevisions: access.accounts().filter(u => u.authType === 'local').map(u => [u.id, require('./identities.cjs').revision(u.id)]),
      vault: vault.open(), cert: String(legacyCertificate || certificateBytes()), origin: publicOrigin, backend: backend.mode,
      issuer: process.env.TD_OIDC_ISSUER || '', client: process.env.TD_OIDC_CLIENT_ID || ''})).digest('hex');
  }
  function migrateLegacy() {
    const state = load();
    if (!state.commissioned || state.commissioned.fingerprintVersion === fingerprintVersion) return;
    const legacy = legacyFingerprint();
    if (state.commissioned.fingerprint !== legacy) return;
    const current = fingerprint();
    for (const proof of state.proofs || []) if (proof.fingerprint === legacy) {
      const route = landscape.routes.find(item => item.id === proof.routeId);
      Object.assign(proof, {fingerprint: current}, route ? {routeKey: routeKey(route)} : {});
    }
    if (state.validatedFingerprint === legacy) state.validatedFingerprint = current;
    state.commissioned = {...state.commissioned, fingerprint: current, fingerprintVersion, decisions: decisions(), migratedAt: new Date().toISOString()};
    write(file, state);
  }
  // The certificate is checked live (validity and host coverage), not by its bytes, so a renewal never locks.
  function certificateCheck() {
    try {
      const cert = new X509Certificate(certificateBytes()), host = new URL(serverOrigin || publicOrigin).hostname;
      if (Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now()) return {ok: false, detail: 'The HTTPS certificate of TD Server has expired (valid until ' + plain.when(cert.validTo) + ').'};
      if (!(require('node:net').isIP(host) ? cert.checkIP(host) : cert.checkHost(host))) return {ok: false, detail: 'The HTTPS certificate of TD Server does not cover the server address ' + host + '.'};
      return {ok: true, validTo: cert.validTo};
    } catch { return {ok: false, detail: 'The HTTPS certificate of TD Server could not be read.'}; }
  }

  let startupPassed = false, startupRunning = false;
  const startup = {attempts: 0, firstAttemptAt: null, lastAttemptAt: null, nextAttemptAt: null, lastFailure: null, alertedAt: null, timer: null};
  const steps = ['sap', 'people', 'mail', 'finish'];
  const stepLabels = ['Connect to SAP', 'People', 'Email', 'Finish'];
  const FINISH = 3;
  function operational() {
    if(require('./backup.cjs').isPending())return false;
    const state = load();
    return Boolean(startupPassed && require('./licensing.cjs').status().activated && state.commissioned && state.commissioned.fingerprint === fingerprint() && certificateCheck().ok);
  }
  function assertOperational() {
    if (!operational()) throw error(423, 'Operations are locked. ' + (lockReason().reason || 'An administrator must finish and validate setup before operations are allowed.'));
  }
  // What changed, in plain words, between the validated setup and now.
  function changes(before, after) {
    if (!before) return ['The setup was confirmed by an older version of TD and has changed since.'];
    const out = [];
    const same = key => JSON.stringify(before[key]) === JSON.stringify(after[key]);
    if (!same('landscapes')) {
      const names = list => (list || [{id: landscapes.first().id, name: landscapes.first().name, type: landscapes.first().type}]);
      const old = names(before.landscapes), now = names(after.landscapes), what = [];
      for (const item of now) {
        const was = old.find(entry => entry.id === item.id);
        if (!was) what.push(item.name + ' was added');
        else if (was.name !== item.name || was.type !== item.type) what.push(was.name + ' was renamed or changed type');
        else if (JSON.stringify(was.sap) !== JSON.stringify(item.sap)) what.push('the SAP connection or routes of ' + item.name + ' changed');
      }
      for (const item of old) if (!now.some(entry => entry.id === item.id)) what.push(item.name + ' was removed');
      out.push('The SAP landscapes changed (' + (what.join(', ') || 'details changed') + ').');
    }
    if (!same('sap')) {
      const fields = ['sid', 'host', 'sysnr', 'client', 'port', 'user', 'snc', 'sncPartner', 'sncName', 'sncLib'].filter(key => JSON.stringify(before.sap?.[key]) !== JSON.stringify(after.sap?.[key]));
      const names = {sid: 'system ID', host: 'host', sysnr: 'system number', client: 'client', port: 'port', user: 'RFC user', snc: 'SNC setting', sncPartner: 'SNC partner', sncName: 'SNC name', sncLib: 'SNC library'};
      out.push(fields.length ? 'The SAP connection changed (' + fields.map(key => names[key]).join(', ') + ').' : 'The SAP route mappings or system addresses changed.');
    }
    if (!same('routes')) out.push('The transport routes or their approval settings changed.');
    if (!same('policy')) out.push('The approval rules changed.');
    if (!same('users')) {
      const routes = after.routes?.landscape || [];
      const ids = [...new Set([...(before.users || []), ...(after.users || [])].map(user => user.id))];
      const described = ids.map(id => {
        const old = before.users?.find(user => user.id === id), now = after.users?.find(user => user.id === id);
        if (!old) return id + ' was added';
        if (!now) return id + ' was removed';
        if (JSON.stringify(old) === JSON.stringify(now)) return null;
        const what = [];
        if (old.enabled !== now.enabled) what.push(now.enabled ? 'enabled' : 'disabled');
        if (old.admin !== now.admin) what.push(now.admin ? 'made administrator' : 'no longer administrator');
        if (old.email !== now.email) what.push('email changed');
        if (old.sapUserId !== now.sapUserId) what.push('SAP user changed');
        if (old.channel !== now.channel) what.push('now approves ' + (now.channel === 'td' ? 'in TD' : now.channel === 'ticket' ? 'in the ticket' : 'by email'));
        const routeIds = [...new Set([...Object.keys(old.permissions || {}), ...Object.keys(now.permissions || {})])]
          .filter(route => JSON.stringify(old.permissions?.[route] || []) !== JSON.stringify(now.permissions?.[route] || []));
        if (routeIds.length) what.push('roles changed for ' + routeIds.map(route => plain.routeName(route, routes)).join(', '));
        return id + ': ' + (what.join(', ') || 'changed');
      }).filter(Boolean);
      out.push('People changed (' + described.join('; ') + ').');
    }
    if (!same('mail')) out.push('The service mailbox changed.');
    if (!same('sso')) out.push('The company sign-in (SSO) settings changed.');
    if (!same('origins')) out.push('The TD address changed.');
    if (!same('ownershipPolicy') || !same('backend')) out.push('The TD version changed how transports are checked.');
    return out.length ? out : ['The setup changed.'];
  }
  /** Why operations are locked, in plain words. {locked, reason, details[], since} */
  function lockReason() {
    const state = load();
    if (operational()) return {locked: false, reason: '', details: []};
    if (!require('./licensing.cjs').status().activated) return {locked: true, reason: 'The installation license is not active.', details: []};
    if (!state.commissioned) return {locked: true, reason: 'Setup has not been completed.', details: []};
    const cert = certificateCheck();
    if (state.commissioned.fingerprint !== fingerprint()) {
      const details = changes(state.commissioned.decisions, decisions());
      return {locked: true, changed: true, reason: 'Operations are paused because the setup changed: ' + details.join(' ') + ' An administrator confirms the change under Setup.', details};
    }
    if (!cert.ok) return {locked: true, reason: cert.detail + ' Run Confirm configuration in the TD Server window to make a new one.', details: [cert.detail]};
    if (startupRunning) return {locked: true, reason: 'TD is checking SAP and email after a restart.', details: []};
    if (!startupPassed) return {locked: true, reason: 'TD could not confirm SAP and email after a restart' + (startup.lastFailure ? ': ' + startup.lastFailure : '.') +
      (startup.nextAttemptAt ? ' It tries again automatically at ' + plain.when(startup.nextAttemptAt) + '.' : ''), details: startup.lastFailure ? [startup.lastFailure] : []};
    return {locked: true, reason: 'Operations are locked.', details: []};
  }
  // Email every enabled administrator once per lock, through the configured mailbox.
  let wasOperational = false, lastLock = null;
  function alertLock(reason, alertKey, subject = 'Transport Desk is locked') {
    lastLock = {at: new Date().toISOString(), reason: reason.reason, details: reason.details, notified: []};
    try {
      const sent = mail.notifyAdmins({key: alertKey, subject,
        text: 'Transport Desk has stopped imports and approvals.\n\nWhy: ' + reason.reason +
          '\n\nWhat to do: sign in to Transport Desk as an administrator (' + publicOrigin + '), check the change, then open Setup and press Confirm changes and resume. Nothing is imported while TD is locked.'});
      lastLock.notified = sent.queued;
    } catch (failure) { console.error('Administrator alert could not be queued:', failure.message); }
    return lastLock;
  }
  function watch() {
    let now;
    try { now = operational(); } catch { now = false; }
    if (wasOperational && !now) alertLock(lockReason(), 'lock:' + Date.now());
    wasOperational = now;
    return now;
  }

  // The SAP connection as set up (no password): a verified connection stays verified until one of these changes.
  function sapIdentity(landscapeId) {
    const sap = require('./sap-connection.cjs').configuration(landscapeId);
    if (sap.kind === 'ctms') return hash(['ctms', require('./connectors/ctms.cjs').keyHash(sap.serviceKey), sap.caHash || null, sap.nodes || [], sap.production || []]);   // SAP BTP
    return hash(['sid', 'host', 'sysnr', 'client', 'port', 'user', 'snc', 'sncPartner', 'sncName', 'sncLib', 'routeMappings', 'destinations'].map(key => sap[key] ?? null));
  }
  // Routes and approval rules confirmed in the single route review of "Connect to SAP" (W1). Called only after
  // every chosen SAP system answered and its route mappings were saved.
  // 0.5.7: per landscape. The routes and approval rules of the other landscapes are kept as they are.
  function confirmRoutes({routeIds, approvalRequired: chosen = {}}, actor, landscapeId) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    const state = load();
    if (state.wizardStep !== 0) throw error(409, 'Open "Connect to SAP" first.');
    const id = landscapeId || landscapes.firstId(), mine = route => (route.landscapeId || landscapes.firstId()) === id;
    if (!Array.isArray(routeIds) || !routeIds.length || routeIds.some(routeId => !landscape.routes.some(route => route.id === routeId && mine(route)))) throw error(400, 'Choose at least one route.');
    const approvalRequired = {}, before = state.settings.approvalRequired || {};
    for (const route of landscape.routes) {
      if (!mine(route)) { if (before[route.id] !== undefined) approvalRequired[route.id] = before[route.id]; continue; }
      const required = chosen[route.id] ?? true;
      if (typeof required !== 'boolean') throw error(400, 'Choose whether approval is required for each route.');
      if (route.forceOnly && !required) throw error(400, 'A forced return always needs approval by an independent approver.');
      approvalRequired[route.id] = required;
    }
    const others = (state.settings.routes || []).filter(routeId => landscape.routes.some(route => route.id === routeId && !mine(route)));
    state.settings = {routes: [...new Set([...others, ...routeIds])], approvalRequired, emailRequired: true};
    if (landscapes.isFirst(id)) { state.sapVerified = sapIdentity(); state.sapVerifiedAt = new Date().toISOString(); }
    else { state.landscapeVerified = {...state.landscapeVerified, [id]: sapIdentity(id)}; }
    state.checks = []; state.validatedFingerprint = null; state.changedBy = actor.id; state.changedAt = new Date().toISOString();
    state.wizardStep = 1;
    write(file, state); require('./model.cjs').refreshWorkflow(); watch(); return status();
  }
  // What a "Save" on Connect to SAP found (systems and routes to review). No password is kept here.
  function saveReview(review, landscapeId) {
    const state = load();
    if (landscapes.isFirst(landscapeId)) { state.sapReview = review; state.sapVerified = null; }
    else { state.sapReviews = {...state.sapReviews, [landscapeId]: review}; if (state.landscapeVerified) delete state.landscapeVerified[landscapeId]; }
    write(file, state);
  }
  // A landscape removed in Setup: its review, verification and routes leave the setup state.
  function forgetLandscape(landscapeId) {
    const state = load();
    if (state.sapReviews) delete state.sapReviews[landscapeId];
    if (state.landscapeVerified) delete state.landscapeVerified[landscapeId];
    const gone = new Set(landscape.routes.filter(route => route.landscapeId === landscapeId).map(route => route.id));
    state.settings.routes = (state.settings.routes || []).filter(id => !gone.has(id));
    state.settings.approvalRequired = Object.fromEntries(Object.entries(state.settings.approvalRequired || {}).filter(([id]) => !gone.has(id)));
    write(file, state); watch();
  }
  // Every landscape is connected, its routes confirmed for the connection as it is now.
  function landscapeReady(id, state = load()) {
    if (landscapes.isFirst(id)) return Boolean(state.sapVerified && state.sapVerified === sapIdentity());
    return Boolean(state.landscapeVerified?.[id] && state.landscapeVerified[id] === sapIdentity(id) && (state.settings.routes || []).some(routeId => landscape.routes.some(route => route.id === routeId && route.landscapeId === id)));
  }
  function sapReady(state = load()) {
    const enabled = state.settings.routes || [];
    return Boolean(landscapes.list().every(item => landscapeReady(item.id, state)) && enabled.length && enabled.every(id => landscape.routes.some(route => route.id === id)));
  }
  const enabledRoutes = (state = load()) => landscape.routes.filter(route => state.settings.routes?.includes(route.id));
  // People gate: a named administrator, and for every enabled route a requester with an SAP user and an
  // independent approver with a real email; production MFA policy compatible with the sign-in method.
  function peopleChecks(state = load()) {
    const enabled = access.accounts().filter(u => u.enabled);
    const routes = enabledRoutes(state);
    const missing = [];
    for (const route of routes) {
      const requesters = enabled.filter(u => u.authType !== 'email' && require('./ownership.cjs').valid(require('./ownership.cjs').normalize(u.sapUserId)) && access.permitted(u, route.id, 'request'));
      if (!requesters.length) missing.push(plain.routeLabel(route) + ': requester');
      for (const role of route.approvers) if (requesters.length && !enabled.some(u => u.email && !u.email.endsWith('@example.invalid') &&
          access.permitted(u, route.id, role) && requesters.some(r => r.id !== u.id))) missing.push(plain.routeLabel(route) + ': ' + role);
    }
    const sso = require('./sso-config.cjs').settings();
    const needsMfa = routes.some(route => require('./policy.cjs').isProductionRoute(route) && route.approvers.length > 0) && access.approvalPolicy().requirePrdMfa;
    const mfaCoverage = routes.filter(route => require('./policy.cjs').isProductionRoute(route)).every(route => route.approvers.every(role => enabled.some(user => user.authType === 'sso' && user.verification === 'sso-verified' && access.channel(user) === 'td' && access.permitted(user, route.id, role))));
    return {
      admin: {passed: !access.bootstrapRequired(), detail: 'No demonstration identities are created.'},
      people: {passed: Boolean(routes.length && !missing.length), missing,
        detail: missing.length ? 'Missing eligible accounts: ' + missing.join(', ') : routes.length ? 'Each enabled route has a requester and independent approver coverage.' : 'Confirm the transport routes first.'},
      policy: {passed: !needsMfa || Boolean(sso.configured && sso.prdAcr && mfaCoverage),
        detail: needsMfa ? 'Production approvals need a fresh company sign-in (MFA): set the MFA assurance value and add an approver with company sign-in who approves in TD.' : 'Production approvals by email are allowed.'}
    };
  }
  const peopleReady = state => { const c = peopleChecks(state); return c.admin.passed && c.people.passed && c.policy.passed; };
  // Each screen is done when its server-side gate passes; a screen can be opened when every earlier one is done.
  function wizard(state = load()) {
    const done = [sapReady(state), false, false, Boolean(state.commissioned && state.commissioned.fingerprint === fingerprint())];
    done[1] = done[0] && peopleReady(state);
    done[2] = mail.verification().verified;
    let reachable = 0;
    while (reachable < FINISH && done[reachable]) reachable++;
    return {step: Math.min(state.wizardStep ?? 0, reachable), reachable,
      screens: stepLabels.map((label, index) => ({key: steps[index], label, done: done[index], reachable: index <= reachable}))};
  }
  // Opening a setup screen only changes which screen is shown: it never locks operations. Operations pause only
  // when a real setup decision is saved (the fingerprint below then differs from the confirmed one).
  function navigate(to, actor) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (!Number.isInteger(to) || to < 0 || to > FINISH) throw error(400, 'Choose a setup screen.');
    const state = load(), view = wizard(state);
    if (to > view.reachable) throw error(409, 'Finish "' + stepLabels[view.reachable] + '" first.');
    state.wizardStep = to;
    write(file, state); return status();
  }
  const restartPending = (state = load()) => Boolean(state.commissioned && state.commissioned.fingerprint === fingerprint() && !startupPassed);
  function status() {
    const state = load(), current = fingerprint(), lock = lockReason(), view = wizard(state);
    return {...state, wizardStep: view.step, steps, wizard: view, proofRun, restartPending: restartPending(state), startupRunning, startupPassed, operational: !lock.locked, needsSetup: lock.locked,
      lockReason: lock.reason, lockDetails: lock.details, lastLock,
      startup: {attempts: startup.attempts, firstAttemptAt: startup.firstAttemptAt, lastAttemptAt: startup.lastAttemptAt, nextAttemptAt: startup.nextAttemptAt, lastFailure: startup.lastFailure, alertedAt: startup.alertedAt},
      certificate: certificateCheck(),
      validationCurrent: state.validatedFingerprint === current,
      backend: {protocol:'sap-rfc'},
      ssoConfigured: auth.hasSso, mailVerification: mail.verification()};
  }
  // Ask each SAP system in turn; the first failure is returned in plain words naming the system and address.
  async function sapProblem(routes) {
    try {
      await backend.call({operation: 'PING'});
      for (const item of landscapes.list().slice(1)) if (routes.some(route => route.landscapeId === item.id)) await backend.call({operation: 'PING'}, {landscapeId: item.id});
      for (const target of new Set(routes.flatMap(route => [route.from, route.to]))) await backend.call({operation: 'QUEUE', target});
      return null;
    } catch (failure) { return failure.message; }
  }
  async function validate(actor, internal = false, {persist = true} = {}) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (!internal && load().wizardStep !== FINISH) throw error(409, 'Finish the earlier setup screens first.');
    if (!internal && startupRunning) throw error(409, 'TD is checking SAP and email after a restart. Wait a moment.');
    // A validated setup only waiting for its startup checks is retried, never reopened by an automatic check run.
    if (!internal && restartPending()) { await startupAttempt(); return status(); }
    const checks = [];
    const check = (id, label, passed, detail) => checks.push({id, label, passed: Boolean(passed), detail});
    const state = load();
    const initialFingerprint = fingerprint();
    check('license', 'Installation license activated', require('./licensing.cjs').status().activated, 'A valid owner-issued key must have been consumed for this installation.');
    check('mode', 'Discovered routes', state.settings.routes?.length && state.settings.routes.every(id=>landscape.routes.some(r=>r.id===id)), 'Enable only discovered routes.');
    const probe = path.join(storeRoot, '.write-check');
    let writable = false;
    try { fs.writeFileSync(probe, 'ok', {flag: 'wx', mode: 0o600}); fs.unlinkSync(probe); writable = process.platform === 'win32' || (fs.statSync(storeRoot).mode & 0o077) === 0; } catch {}
    check('storage', 'Private server storage', writable, 'The worker must write to a private data directory; no shared database is needed.');
    const tls = certificateCheck();
    check('tls', 'HTTPS certificate matches the server address', tls.ok, tls.ok ? 'Certificate validity and host matching are checked. Company/device trust must also be configured.' : tls.detail);
    const routes = enabledRoutes(state), people = peopleChecks(state);
    check('admin', 'Named administrator exists', people.admin.passed, people.admin.detail);
    check('people', 'Requesters and approvers assigned', people.people.passed, people.people.detail);
    check('policy', 'Approval channel and MFA are compatible', people.policy.passed, people.policy.detail);
    const verification = mail.verification();
    check('mail', 'Sending and receiving verified', verification.verified, verification.detail);
    const sapFailure = await sapProblem(routes);
    check('connection', 'Backend connection', !sapFailure, sapFailure || 'Every SAP system answered and its import queue could be read.');
    let adapterReady=false,adapterDetail='';
    try {
      const reports=[await backend.call({operation:'CAPABILITIES'})];
      for(const target of new Set(routes.flatMap(r=>[r.from,r.to])))reports.push(await backend.call({operation:'CAPABILITIES',target}));
      const pending=[...new Set(reports.flatMap(r=>r.pending))];
      const unproved=routes.filter(r=>!proven(state,r));
      adapterReady=reports.every(r=>r.ready)&&!unproved.length;
      adapterDetail=adapterReady?'Standard RFC interfaces and authorized test imports verified.':[
       pending.length?'Interface checks missing: '+pending.join(', '):'Interface checks passed.',
       unproved.length?'Test import required for: '+unproved.map(r=>plain.routeLabel(r)).join(', '):''
      ].join(' ');
    }catch(e){adapterReady=false;adapterDetail=e.message;}
    check('adapter', 'Selected backend interfaces verified', adapterReady, adapterDetail);
    if (fingerprint() !== initialFingerprint) throw error(409, 'Configuration changed during validation. Run validation again.');
    if (!persist) return {checks, fingerprint: initialFingerprint};
    // Write only the results onto the current state: a screen change made while SAP was being asked must survive.
    const fresh = load();
    if (fresh.wizardStep !== state.wizardStep) return status();
    fresh.checks = checks; fresh.validatedAt = new Date().toISOString(); fresh.validatedFingerprint = fingerprint();
    write(file, fresh); watch(); return status();
  }
  // Commissioning test imports (W4). One explicit authorization names the transport and every route; the routes
  // run in delivery order (DEV -> QAS, then QAS -> PRD), each recorded as a proof for the current setup.
  let proving = false, proofRun = null;
  function deliveryOrder(routes) {
    const entries = new Set([landscape.entry, ...landscapes.list().map(item => require('./model.cjs').landscapePart(item.id)?.entry).filter(Boolean)]);
    const depth = new Map(landscape.systems.filter(system => entries.has(system.split('/')[0])).map(system => [system, 0]));
    for (let changed = true; changed;) {
      changed = false;
      for (const route of landscape.routes) if (!route.forceOnly && depth.has(route.from) && !depth.has(route.to)) { depth.set(route.to, depth.get(route.from) + 1); changed = true; }
    }
    const rank = route => (route.forceOnly ? 1000 : 0) + (depth.get(route.from) ?? 500);
    return [...routes].sort((a, b) => rank(a) - rank(b) || plain.routeLabel(a).localeCompare(plain.routeLabel(b)));
  }
  // A test import proves one route for one SAP connection: it stays valid until that route or the SAP connection
  // changes, so a change elsewhere (people, mailbox) never asks for the test imports again.
  const routeKey = route => hash([sapIdentity(landscapes.isFirst(route.landscapeId) ? undefined : route.landscapeId), route.id, route.from, route.to, Boolean(route.forceOnly)]);
  const proven = (state, route) => Boolean(state.proofs?.some(p => p.routeId === route.id && p.routeKey === routeKey(route) && p.code < 8));
  // A released transport waiting in the target queue of the first route still to prove (lab: DEVK900101).
  // The administrator's own released transports come first.
  function proofProposal(actor) {
    const state = load(), ordered = deliveryOrder(enabledRoutes(state));
    // One test transport proves the routes of one landscape; the next landscape's routes are proposed afterwards.
    const unproven = ordered.filter(route => !proven(state, route)), pending = unproven.filter(route => route.landscapeId === unproven[0]?.landscapeId);
    const out = {routes: ordered.map(route => ({id: route.id, label: plain.routeLabel(route), to: route.to, proven: proven(state, route)})), pending: pending.map(route => route.id), transports: [], transportId: ''};
    if (!pending.length) return out;
    const snapshot = require('./model.cjs').snapshot(), first = pending[0];
    const released = new Map((snapshot.samples || []).filter(item => /^Released/.test(item.status || '')).map(item => [item.id, item]));
    const tried = new Set((state.testAttempts || []).filter(item => item.routeId === first.id).map(item => item.transportId));
    out.transports = (snapshot.queues?.[first.to] || []).filter(id => released.has(id) && !tried.has(id))
      .map(id => ({id, description: released.get(id).description || '', owner: released.get(id).owner || ''}))
      .sort((a, b) => Number(b.owner === actor?.sapUserId) - Number(a.owner === actor?.sapUserId));
    const previous = [...(state.proofs || [])].reverse().find(p => p.routeId === first.id)?.transportId;
    out.transportId = out.transports.some(item => item.id === previous) ? previous : out.transports[0]?.id || '';
    return out;
  }
  async function proveRoute(route, transportId, actor) {
    const validated = await validate(actor, true, {persist: false});
    const failing = validated.checks.filter(c => c.id !== 'adapter' && !c.passed);
    if (failing.length) throw error(409, 'Test imports run only when every other check passes. Failing: ' + failing.map(c => c.label + ' (' + c.detail + ')').join('; '));
    const before = fingerprint(), cap = await backend.call({operation: 'CAPABILITIES', target: route.to});
    if (!cap.ready) throw error(409, 'SAP system ' + route.to + ' is missing interfaces TD needs: ' + cap.pending.join(', ') + '. Ask SAP Basis to check the RFC authorizations.');
    const state = load(); state.testAttempts ||= [];
    if (state.testAttempts.some(p => p.routeId === route.id && p.transportId === transportId)) throw error(409, 'A test import of ' + transportId + ' on ' + plain.routeLabel(route) + ' was already tried. TD does not repeat it; choose another released transport.');
    const id = require('node:crypto').randomUUID();
    state.testAttempts.push({id, routeId: route.id, transportId, actor: actor.id, at: new Date().toISOString(), status: 'Dispatching'}); write(file, state);
    if (route.forceOnly) await backend.call({operation: 'ADD_QUEUE', target: route.to, transportId, force: true, actorId: actor.id, reason: 'Authorized commissioning forced return test'});
    const result = await backend.call({operation: 'IMPORT', target: route.to, transportId, operationId: id, actorId: actor.id, reason: 'Authorized commissioning test', force: route.forceOnly === true});
    const current = load(), attempt = current.testAttempts.find(p => p.id === id);
    Object.assign(attempt, {status: 'Completed', code: result.code, steps: result.steps});
    if (before !== fingerprint()) { write(file, current); throw error(409, 'The setup changed during the test. Review the test log before commissioning.'); }
    if (result.code !== 0 && result.code !== 4) { write(file, current); throw error(409, 'Test import into ' + route.to + ' failed (' + plain.codeMeaning(result.code) + ').'); }
    current.proofs ||= []; current.proofs.push({routeId: route.id, routeKey: routeKey(route), transportId, code: result.code, fingerprint: before, at: new Date().toISOString()}); write(file, current);
    return result;
  }
  function authorizedRoutes(input) {
    const state = load();
    if (!/^([A-Z][A-Z0-9]{2}K[A-Z0-9]{6}|\d{1,12})$/.test(input.transportId || ''))   // ABAP request or SAP BTP request number
    throw error(400, 'Choose a released transport for the test imports.');
    if (input.confirm !== true) throw error(400, 'Tick the authorization for the test imports first.');
    const ids = Array.isArray(input.routeIds) ? input.routeIds : [input.routeId];
    if (!ids.length || ids.length > 20 || new Set(ids).size !== ids.length) throw error(400, 'Choose the routes to test.');
    const routes = ids.map(id => landscape.routes.find(route => route.id === id && state.settings.routes?.includes(route.id)));
    if (routes.some(route => !route)) throw error(400, 'Choose enabled routes.');
    return deliveryOrder(routes);
  }
  // Single-route test import (kept for scripts): waits for the result.
  async function prove(input, actor) {
    if (!actor?.admin || load().wizardStep !== FINISH) throw error(403, 'Only an administrator on the Finish screen may run a test import.');
    if (proving || startupRunning) throw error(409, 'A setup test is already running.');
    const [route] = authorizedRoutes({...input, routeIds: undefined});
    proving = true;
    try { await proveRoute(route, input.transportId, actor); return await validate(actor, true); }
    finally { proving = false; }
  }
  // One authorization for all routes; runs in the background and reports per route in status().proofRun.
  function provePlan(input, actor) {
    if (!actor?.admin || load().wizardStep !== FINISH) throw error(403, 'Only an administrator on the Finish screen may run the test imports.');
    if (proving || startupRunning) throw error(409, 'A setup test is already running.');
    const routes = authorizedRoutes(input);
    proving = true;
    proofRun = {transportId: input.transportId, by: actor.id, at: new Date().toISOString(), running: true, result: '',
      routes: routes.map(route => ({routeId: route.id, label: plain.routeLabel(route), status: 'waiting', text: 'Waiting'}))};
    const run = proofRun;
    (async () => {
      let failed = false;
      for (const [index, route] of routes.entries()) {
        const item = run.routes[index];
        if (failed) { item.status = 'skipped'; item.text = 'Not run because the route before it failed.'; continue; }
        item.status = 'importing'; item.text = 'Importing ' + input.transportId + ' into ' + route.to + '…';
        try {
          const result = await proveRoute(route, input.transportId, actor);
          item.status = 'passed'; item.code = result.code; item.text = 'Imported into ' + route.to + ' (' + plain.codeMeaning(result.code) + ').';
        } catch (failure) { failed = true; item.status = 'failed'; item.text = failure.message; }
      }
      try { await validate(actor, true); } catch (failure) { console.error('Validation after the test imports failed:', failure.message); }
      run.result = failed ? 'A test import failed. Nothing after it was imported.' : 'All test imports passed.';
    })().catch(failure => { run.result = failure.message; }).finally(() => { run.running = false; run.finishedAt = new Date().toISOString(); proving = false; });
    return status();
  }
  async function complete(actor, internal = false) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (!internal && load().wizardStep !== FINISH) throw error(409, 'Finish the setup screens first.');
    if (proving) throw error(409, 'Wait for the test imports to finish.');
    // The checks run again here, so nothing that changed since they were shown can slip through.
    if (!internal) await validate(actor, true);
    const state = load();
    if (state.checks.length !== 10 || state.checks.some(check => !check.passed) || state.validatedFingerprint !== fingerprint()) throw error(409, 'Resolve every failed check before enabling operations: ' + state.checks.filter(check => !check.passed).map(check => check.label).join(', ') + '.');
    const current = fingerprint();
    state.commissioned = {by: actor.id, at: new Date().toISOString(), fingerprint: current, fingerprintVersion, decisions: decisions()}; state.wizardStep = FINISH; write(file, state); startupPassed = true;
    clearTimeout(startup.timer); startup.nextAttemptAt = null; startup.lastFailure = null;
    wasOperational = operational(); return status();
  }
  // After a screen's own Save succeeded: open the next screen (navigate checks the gates).
  function next(from, actor) { return load().wizardStep === from ? navigate(from + 1, actor) : status(); }

  // After a restart: check SAP first (fast, plain message naming the system), then the email round trip
  // (up to 3 minutes), then the full validation. Retry every 5 minutes, then every 15 minutes after an hour,
  // and tell the administrators by email if TD is still locked after 30 minutes.
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  function scheduleStartup() {
    clearTimeout(startup.timer);
    const elapsed = Date.now() - Date.parse(startup.firstAttemptAt);
    const delay = elapsed < envMs('TD_STARTUP_SLOW_AFTER_MS', 3_600_000) ? envMs('TD_STARTUP_RETRY_MS', 300_000) : envMs('TD_STARTUP_SLOW_RETRY_MS', 900_000);
    startup.nextAttemptAt = new Date(Date.now() + delay).toISOString();
    startup.timer = setTimeout(() => startupAttempt().catch(failure => console.error('Startup check failed:', failure.message)), delay);
    startup.timer.unref?.();
  }
  function alertIfLongLocked() {
    if (startup.alertedAt || Date.now() - Date.parse(startup.firstAttemptAt) < envMs('TD_STARTUP_ALERT_MS', 1_800_000)) return;
    startup.alertedAt = new Date().toISOString();
    alertLock(lockReason(), 'startup:' + startup.firstAttemptAt + ':' + process.pid, 'Transport Desk is still locked after a restart');
  }
  async function startupAttempt() {
    clearTimeout(startup.timer); startup.timer = null;
    try { migrateLegacy(); } catch (failure) { console.error('Setup migration check failed:', failure.message); }
    const prior = load().commissioned;
    if (!prior || startupPassed || startupRunning) { if (!prior) startup.nextAttemptAt = null; return status(); }
    startup.attempts++; startup.firstAttemptAt ||= new Date().toISOString(); startup.lastAttemptAt = new Date().toISOString(); startup.nextAttemptAt = null;
    const restoredFile=path.join(storeRoot,'restored.json');
    if(fs.existsSync(restoredFile)&&prior.decisions&&prior.fingerprint!==fingerprint()){
      const current=decisions(),previous=prior.decisions;
      if(hash({...previous,origins:current.origins})===hash(current)){
        const state=load();state.commissioned={...prior,decisions:current,fingerprint:fingerprint()};
        for(const proof of state.proofs||[])if(proof.fingerprint===prior.fingerprint)proof.fingerprint=state.commissioned.fingerprint;
        if(state.validatedFingerprint===prior.fingerprint)state.validatedFingerprint=state.commissioned.fingerprint;
        write(file,state);prior.fingerprint=state.commissioned.fingerprint;
      }
    }
    if (prior.fingerprint !== fingerprint()) {
      const reason = lockReason();
      startup.lastFailure = 'The setup changed after it was validated.';
      // The same change is reported once, also across restarts.
      alertLock(reason, 'changed:' + prior.fingerprint + '>' + fingerprint());
      scheduleStartup();
      return status();
    }
    startupRunning = true;
    try {
      const actor = {admin: true, id: prior.by};
      try { await beforeStartupAttempt(); } catch {}
      const sapFailure = await sapProblem(landscape.routes.filter(route => load().settings.routes?.includes(route.id)));
      if (sapFailure) throw error(503, sapFailure);
      await mail.verifyRoundTrip(actor);
      const wait = envMs('TD_STARTUP_MAIL_WAIT_MS', 180_000), deadline = Date.now() + wait;
      while (!mail.verification().verified && Date.now() < deadline) { await sleep(Math.min(2000, wait)); await mail.checkInbox(); }
      if (!mail.verification().verified) throw error(503, 'The test email to the service mailbox did not arrive within ' + Math.round(wait / 60000 * 10) / 10 + ' minutes. Check the mailbox settings and that the mail server is reachable.');
      const result = await validate(actor, true, {persist: false});
      const failed = result.checks.filter(check => !check.passed);
      if (failed.length) throw error(503, failed.map(check => check.label + ': ' + check.detail).join(' '));
      if (result.fingerprint !== load().commissioned?.fingerprint) throw error(409, 'The setup changed during the startup checks: ' + changes(load().commissioned?.decisions, decisions()).join(' '));
      startupPassed = true; startup.lastFailure = null; fs.rmSync(path.join(storeRoot,'restored.json'),{force:true});
      console.log('Startup checks passed; operations are available.');
    } catch (failure) {
      startup.lastFailure = failure.message;
      console.error('Startup check failed:', failure.message);
    } finally { startupRunning = false; }
    if (!startupPassed) { scheduleStartup(); alertIfLongLocked(); }
    else wasOperational = operational();
    return status();
  }
  const watcher = setInterval(watch, envMs('TD_LOCK_WATCH_MS', 5000));
  watcher.unref?.();
  return {status, validate, prove, provePlan, proofProposal, complete, navigate, next, confirmRoutes, saveReview, forgetLandscape, landscapeReady, peopleChecks, wizard,
    startup: startupAttempt, operational, assertOperational, lockReason, watch, decisions,
    routeEnabled: id => load().settings.routes?.includes(id) === true};
}
module.exports = {createCommission};
