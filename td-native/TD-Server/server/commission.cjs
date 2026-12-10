'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash, X509Certificate} = require('node:crypto');
const {storeRoot, read, write, error, landscape} = require('./model.cjs');
const access = require('./access.cjs');
const vault = require('./vault.cjs');
const plain = require('./plain.cjs');
const file = path.join(storeRoot, 'commissioning.json');
const alertsFile = path.join(storeRoot, 'lock-alerts.json');
const fingerprintVersion = 2;
const envMs = (name, fallback) => { const value = Number(process.env[name]); return Number.isFinite(value) && value >= 100 ? value : fallback; };

function createCommission({mail, auth, publicOrigin, serverOrigin, certificate, legacyCertificate, backend, beforeStartupAttempt = async () => {}}) {
  const load = () => fs.existsSync(file) ? read(file) : {schema: 1, settings: {}, checks: [], commissioned: null};
  const certificateBytes = () => typeof certificate === 'function' ? certificate() : certificate;

  // Only real setup decisions. Passwords, password revisions, tokens, secrets and SSO
  // subject/verification/revision fields change in everyday use and must never lock operations.
  function decisions() {
    const state = load();
    const sap = require('./sap-connection.cjs').configuration();
    const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value?.[key] ?? null]));
    const sso = require('./sso-config.cjs').settings();
    const {connected, managed, savedCredentials, ...mailbox} = mail.settings();
    return {
      ownershipPolicy: 'sap-owner-v1',
      sap: {...pick(sap, ['sid', 'host', 'sysnr', 'client', 'port', 'user', 'connectionType', 'snc', 'sncPartner', 'sncName', 'sncLib', 'gatewayService', 'programId']),
        routeMappings: sap.routeMappings || [], destinations: sap.destinations || {}},
      routes: {enabled: [...(state.settings.routes || [])].sort(), approvalRequired: state.settings.approvalRequired || {}, emailRequired: state.settings.emailRequired ?? null,
        entry: landscape.entry, systems: landscape.systems, landscape: landscape.routes.map(route => pick(route, ['id', 'from', 'to', 'isProduction', 'forceOnly', 'approvers']))},
      policy: access.approvalPolicy(),
      users: access.accounts().map(user => ({id: user.id, admin: user.admin === true, enabled: (user.requestedEnabled ?? user.enabled) === true,
        authType: user.authType, email: String(user.email || '').toLowerCase(), sapUserId: user.sapUserId || '', permissions: user.permissions || {}}))
        .sort((a, b) => a.id.localeCompare(b.id)),
      mail: mailbox,
      sso: pick(sso, ['type', 'issuer', 'clientId', 'tenant', 'prdAcr']),
      origins: {publicOrigin, serverOrigin}, backend: backend.mode
    };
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
    for (const proof of state.proofs || []) if (proof.fingerprint === legacy) proof.fingerprint = current;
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
  const steps = ["connection","discovery","routes","sso","people","mail","validation"];
  function operational() {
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
        if (!old) return 'account ' + id + ' was added';
        if (!now) return 'account ' + id + ' was removed';
        if (JSON.stringify(old) === JSON.stringify(now)) return null;
        const what = [];
        if (old.enabled !== now.enabled) what.push(now.enabled ? 'enabled' : 'disabled');
        if (old.admin !== now.admin) what.push(now.admin ? 'made administrator' : 'no longer administrator');
        if (old.email !== now.email) what.push('email changed');
        if (old.sapUserId !== now.sapUserId) what.push('SAP user changed');
        const routeIds = [...new Set([...Object.keys(old.permissions || {}), ...Object.keys(now.permissions || {})])]
          .filter(route => JSON.stringify(old.permissions?.[route] || []) !== JSON.stringify(now.permissions?.[route] || []));
        if (routeIds.length) what.push('roles changed for ' + routeIds.map(route => plain.routeName(route, routes)).join(', '));
        return 'account ' + id + ': ' + (what.join(', ') || 'changed');
      }).filter(Boolean);
      out.push('User accounts changed (' + described.join('; ') + ').');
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
    if (!state.commissioned) {
      const by = state.changedBy || state.reopenedBy;
      return {locked: true, reason: by ? 'Setup was reopened by ' + by + (state.changedAt ? ' on ' + plain.when(state.changedAt) : '') + '. Finish setup to resume operations.' : 'Setup has not been completed.', details: []};
    }
    const cert = certificateCheck();
    if (state.commissioned.fingerprint !== fingerprint()) {
      const details = changes(state.commissioned.decisions, decisions());
      return {locked: true, reason: 'The setup changed after it was validated: ' + details.join(' ') + ' An administrator must review it and validate setup again.', details};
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
          '\n\nWhat to do: sign in to Transport Desk as an administrator (' + publicOrigin + '), check the change, and validate setup again. Nothing is imported while TD is locked.'});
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

  function save(input, actor) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (!Array.isArray(input.routes) || !input.routes.length ||
        input.routes.some(id => !landscape.routes.some(route => route.id === id))) throw error(400, 'Choose at least one valid discovered route.');
    const state = load();
    if (state.wizardStep !== 2) throw error(409, "Complete connection and discovery first.");
    const approvalRequired = {};
    for (const route of landscape.routes) {
      const required = input.approvalRequired?.[route.id] ?? true;
      if (route.forceOnly && !required) throw error(400,'Forced return requires independent approval.');
      if (typeof required !== 'boolean') throw error(400, 'Choose whether approval is required for each route.');
      approvalRequired[route.id] = required;
    }
    state.settings = {routes: [...new Set(input.routes)], approvalRequired, emailRequired: true};
    state.commissioned = null; state.checks = []; state.changedBy = actor.id; state.changedAt = new Date().toISOString();
    write(file, state); require('./model.cjs').refreshWorkflow(); watch(); return status();
  }
  function status() {
    const state = load(), current = fingerprint(), lock = lockReason();
    return {...state, wizardStep: state.wizardStep ?? 0, steps, startupRunning, startupPassed, operational: !lock.locked, needsSetup: lock.locked,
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
      for (const target of new Set(routes.flatMap(route => [route.from, route.to]))) await backend.call({operation: 'QUEUE', target});
      return null;
    } catch (failure) { return failure.message; }
  }
  async function validate(actor, internal = false, {persist = true} = {}) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (!internal && load().wizardStep !== 6) throw error(409, "Finish the preceding wizard steps first.");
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
    check('admin', 'Named administrator exists', !access.bootstrapRequired(), 'No demonstration identities are created.');
    const enabled = access.accounts().filter(u => u.enabled);
    const routes = landscape.routes.filter(r => state.settings.routes?.includes(r.id));
    const missing = [];
    for (const route of routes) {
      const requesters = enabled.filter(u => u.authType !== 'email' && require('./ownership.cjs').valid(require('./ownership.cjs').normalize(u.sapUserId)) && access.permitted(u, route.id, 'request'));
      if (!requesters.length) missing.push(plain.routeLabel(route) + ': requester');
      for (const role of route.approvers) if (!enabled.some(u => u.email && !u.email.endsWith('@example.invalid') &&
          access.permitted(u, route.id, role) && requesters.some(r => r.id !== u.id))) missing.push(plain.routeLabel(route) + ': ' + role);
    }
    check('people', 'Requesters and approvers assigned', routes.length && !missing.length, missing.length ? 'Missing eligible accounts: ' + missing.join(', ') : 'Each enabled route has a requester and independent approver coverage.');
    const sso=require('./sso-config.cjs').settings();
    const needsMfa=routes.some(route=>require('./policy.cjs').isProductionRoute(route)&&route.approvers.length>0)&&access.approvalPolicy().requirePrdMfa;
    const mfaCoverage=routes.filter(route=>require('./policy.cjs').isProductionRoute(route)).every(route=>route.approvers.every(role=>enabled.some(user=>user.authType==='sso'&&user.verification==='sso-verified'&&access.permitted(user,route.id,role))));
    check('policy', 'Approval channel and MFA are compatible', !needsMfa||(sso.configured&&sso.prdAcr&&mfaCoverage),
      needsMfa?'PRD MFA requires a configured assurance value and a verified SSO approver for every required role. Email then notifies the approver to sign in.':'Email-only production decisions are permitted by the current policy.');
    const verification = mail.verification();
    check('mail', 'Sending and receiving verified', verification.verified, verification.detail);
    const sapFailure = await sapProblem(routes);
    check('connection', 'Backend connection', !sapFailure, sapFailure || 'Every SAP system answered and its import queue could be read.');
    let adapterReady=false,adapterDetail='';
    try {
      const reports=[await backend.call({operation:'CAPABILITIES'})];
      for(const target of new Set(routes.flatMap(r=>[r.from,r.to])))reports.push(await backend.call({operation:'CAPABILITIES',target}));
      const pending=[...new Set(reports.flatMap(r=>r.pending))];
      const unproved=routes.filter(r=>!state.proofs?.some(p=>p.routeId===r.id&&p.fingerprint===initialFingerprint&&p.code<8));
      adapterReady=reports.every(r=>r.ready)&&!unproved.length;
      adapterDetail=adapterReady?'Standard RFC interfaces and authorized test imports verified.':[
       pending.length?'Interface checks missing: '+pending.join(', '):'Interface checks passed.',
       unproved.length?'Test import required for: '+unproved.map(r=>plain.routeLabel(r)).join(', '):''
      ].join(' ');
    }catch(e){adapterReady=false;adapterDetail=e.message;}
    check('adapter', 'Selected backend interfaces verified', adapterReady, adapterDetail);
    if (fingerprint() !== initialFingerprint) throw error(409, 'Configuration changed during validation. Run validation again.');
    if (!persist) return {checks, fingerprint: initialFingerprint};
    state.checks = checks; state.validatedAt = new Date().toISOString(); state.validatedFingerprint = fingerprint(); state.commissioned = null;
    write(file, state); watch(); return status();
  }
  let proving=false;
  async function prove(input,actor){
    if(!actor?.admin||load().wizardStep!==6)throw error(403,'Only an administrator at final setup may perform the test import.');
    if(proving||startupRunning)throw error(409,'A setup test is already running.');
    if(input.confirm!==true||!/^([A-Z][A-Z0-9]{2}K[A-Z0-9]{6})$/.test(input.transportId||''))throw error(400,'Explicitly authorize a dedicated released test transport and enter its ID.');
    const route=landscape.routes.find(r=>r.id===input.routeId&&load().settings.routes?.includes(r.id));
    if(!route)throw error(400,'Choose an enabled route.');
    proving=true;
    try{
      const validated=await validate(actor,true);
      if(validated.checks.some(c=>c.id!=='adapter'&&!c.passed))throw error(409,'Resolve every non-SAP validation check before running a test import: '+validated.checks.filter(c=>c.id!=='adapter'&&!c.passed).map(c=>c.label+' — '+c.detail).join(' '));
      const before=fingerprint(),cap=await backend.call({operation:'CAPABILITIES',target:route.to});
      if(!cap.ready)throw error(409,'Resolve target RFC interface checks first: '+cap.pending.join(', '));
      const state=load();state.testAttempts ||= [];
      if(state.testAttempts.some(p=>p.routeId===route.id&&p.transportId===input.transportId))throw error(409,'Test request already attempted. Do not repeat an uncertain mutation.');
      const id=require('node:crypto').randomUUID();
      state.testAttempts.push({id,routeId:route.id,transportId:input.transportId,actor:actor.id,at:new Date().toISOString(),status:'Dispatching'});write(file,state);
      if(route.forceOnly)await backend.call({operation:'ADD_QUEUE',target:route.to,transportId:input.transportId,force:true,actorId:actor.id,reason:'Authorized commissioning forced return test'});
      const result=await backend.call({operation:'IMPORT',target:route.to,transportId:input.transportId,operationId:id,actorId:actor.id,reason:'Authorized commissioning test',force:route.forceOnly===true});
      const current=load(),attempt=current.testAttempts.find(p=>p.id===id);
      Object.assign(attempt,{status:'Completed',code:result.code,steps:result.steps});
      if(before!==fingerprint()) {write(file,current);throw error(409,'Configuration changed during test. Review the test log before commissioning.');}
      if(result.code!==0&&result.code!==4){write(file,current);throw error(409,'Test import into '+route.to+' failed ('+plain.codeMeaning(result.code)+').');}
      current.proofs ||= [];current.proofs.push({routeId:route.id,transportId:input.transportId,code:result.code,fingerprint:before,at:new Date().toISOString()});write(file,current);
      return await validate(actor,true);
    }finally{proving=false;}
  }
  function complete(actor, internal = false) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    const state = load();
    if (!internal && state.wizardStep !== 6) throw error(409, "Finish the wizard first.");
    if (state.checks.length !== 10 || state.checks.some(check => !check.passed) || state.validatedFingerprint !== fingerprint()) throw error(409, 'Run validation and resolve every failed check before enabling operations.');
    const current = fingerprint();
    state.commissioned = {by: actor.id, at: new Date().toISOString(), fingerprint: current, fingerprintVersion, decisions: decisions()}; state.wizardStep = 6; write(file, state); startupPassed = true;
    clearTimeout(startup.timer); startup.nextAttemptAt = null; startup.lastFailure = null;
    wasOperational = operational(); return status();
  }
  async function advance(input, actor) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (startupRunning) throw error(409, 'Startup checks are running.');
    const state = load(), step = state.wizardStep ?? 0;
    if (input.step !== step) throw error(409, 'Reload the current wizard step.');
    if (input.back === true) {
      state.wizardStep = Math.max(0, step - 1);
    } else {
      if (step === 0) {
        await backend.call({operation:'PING'});
        delete state.settings.mode;
      } else if (step === 1) {
        const result=await backend.call({operation:'CAPABILITIES'});
        if(!result.checks?.LANDSCAPE||!result.checks?.CATALOG||!result.checks?.QUEUE||!landscape.routes.length)throw error(409,'Discover a working SAP landscape before continuing.');
      } else if (step === 2) {
        if (!state.settings.routes?.length) throw error(409,'Save at least one enabled transport route.');
      } else if (step === 3) {
        if (input.confirm !== true) throw error(400,'Confirm the sign-in configuration.');
      } else if (step === 4 || step === 5) {
        const result = await validate(actor, true);
        const ids = step === 4 ? ['admin','people','policy'] : ['mail'];
        const failures = result.checks.filter(c => ids.includes(c.id) && !c.passed);
        if (failures.length) throw error(409, failures.map(c=>c.detail).join(' '));
      } else throw error(409,'Run final validation and complete setup.');
      state.wizardStep = step + 1;
    }
    const reload = load();
    state.commissioned = null; state.checks = []; state.validatedFingerprint = null;
    if (reload.proofs) state.proofs = reload.proofs;
    state.reopenedBy = actor.id; state.changedAt = new Date().toISOString();
    write(file,state); startupPassed = false; watch(); return status();
  }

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
      if (result.fingerprint !== load().commissioned?.fingerprint) throw error(409, 'The setup changed during the startup checks.');
      startupPassed = true; startup.lastFailure = null;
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
  return {status, save, validate, prove, complete, advance, startup: startupAttempt, operational, assertOperational, lockReason, watch, decisions,
    routeEnabled: id => load().settings.routes?.includes(id) === true};
}
module.exports = {createCommission};
