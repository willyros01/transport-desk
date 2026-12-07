'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash, X509Certificate} = require('node:crypto');
const {storeRoot, read, write, error, landscape} = require('./model.cjs');
const access = require('./access.cjs');
const vault = require('./vault.cjs');
const file = path.join(storeRoot, 'commissioning.json');

function createCommission({mail, auth, publicOrigin, serverOrigin, cert, backend}) {
  const load = () => fs.existsSync(file) ? read(file) : {schema: 1, settings: {}, checks: [], commissioned: null};
  function fingerprint() {
    const state = load();
    let backendLandscape = null;
    if (backend.mode === 'pseudo') { try { const current=require('../simulator/transport-area.cjs').readLandscape(); backendLandscape={systems:current.systems,routes:current.routes,transportDirectory:require('../simulator/transport-area.cjs').area()}; } catch { backendLandscape='not-configured'; } }
    return createHash('sha256').update(JSON.stringify({settings: state.settings, backendLandscape, access: access.configuration(),
      credentialRevisions: require('./identities.cjs') && access.accounts().filter(u => u.authType === 'local')
        .map(u => [u.id, require('./identities.cjs').revision(u.id)]),
      vault: vault.open(), cert: String(cert), origin: publicOrigin, backend: backend.mode,
      issuer: process.env.TD_OIDC_ISSUER || '', client: process.env.TD_OIDC_CLIENT_ID || ''})).digest('hex');
  }
  let startupPassed = false, startupRunning = false;
  const steps = ["mode","connection","routes","sso","people","mail","validation"];
  function operational() {
    const state = load();
    return Boolean(startupPassed && require('./licensing.cjs').status().activated && state.commissioned && state.commissioned.fingerprint === fingerprint() &&
      ((state.settings.mode === 'simulation' && ['mock', 'pseudo'].includes(backend.mode)) || (state.settings.mode === 'sap' && backend.mode === 'sap')));
  }
  function assertOperational() {
    if (!operational()) throw error(423, 'Setup is incomplete or has changed. An administrator must finish and validate configuration before operations are allowed.');
  }
  function save(input, actor) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (!['simulation', 'sap'].includes(input.mode) || !Array.isArray(input.routes) || !input.routes.length ||
        input.routes.some(id => !landscape.routes.some(route => route.id === id))) throw error(400, 'Choose an operating mode and at least one valid route.');
    const state = load();
    if (state.settings.mode !== input.mode || state.wizardStep !== 2) throw error(409, "Complete mode and connection steps first.");
    const approvalRequired = {};
    for (const route of landscape.routes) {
      const required = input.approvalRequired?.[route.id] ?? true;
      if (typeof required !== 'boolean') throw error(400, 'Choose whether approval is required for each route.');
      approvalRequired[route.id] = required;
    }
    state.settings = {mode: input.mode, routes: [...new Set(input.routes)], approvalRequired, emailRequired: true};
    state.commissioned = null; state.checks = []; state.changedBy = actor.id; state.changedAt = new Date().toISOString();
    write(file, state); require('./model.cjs').refreshWorkflow(); return status();
  }
  function status() {
    const state = load();
    return {...state, wizardStep: state.wizardStep ?? 0, steps, startupRunning, startupPassed, operational: operational(), needsSetup: !operational(),
      validationCurrent: state.validatedFingerprint === fingerprint(),
      backend: {mode: backend.mode, protocol: backend.mode === 'pseudo' ? 'td-pseudo-sap-tls-json' : backend.mode === 'mock' ? 'tcp-json-simulation' : 'sap-rfc'},
      ssoConfigured: auth.hasSso, mailVerification: mail.verification(),
      supportedModes: [{id: 'simulation', label: 'Simulated SAP operations (TCP/JSON; not SAP RFC)'},
        {id: 'sap', label: 'SAP RFC through the installed Transport Desk gateway'}]};
  }
  async function validate(actor, internal = false) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    if (!internal && load().wizardStep !== 6) throw error(409, "Finish the preceding wizard steps first.");
    const checks = [];
    const check = (id, label, passed, detail) => checks.push({id, label, passed: Boolean(passed), detail});
    const state = load();
    const initialFingerprint = fingerprint();
    check('license', 'Installation license activated', require('./licensing.cjs').status().activated, 'A valid owner-issued key must have been consumed for this installation.');
    check('mode', 'Operating mode and routes', ['simulation', 'sap'].includes(state.settings.mode) && state.settings.routes?.length, 'Choose the back end and enable only the routes you will use.');
    const probe = path.join(storeRoot, '.write-check');
    let writable = false;
    try { fs.writeFileSync(probe, 'ok', {flag: 'wx', mode: 0o600}); fs.unlinkSync(probe); writable = process.platform === 'win32' || (fs.statSync(storeRoot).mode & 0o077) === 0; } catch {}
    check('storage', 'Private server storage', writable, 'The worker must write to a private data directory; no shared database is needed.');
    let tlsOk = false;
    try { const certificate = new X509Certificate(cert); const host = new URL(serverOrigin || publicOrigin).hostname;
      tlsOk = Date.parse(certificate.validFrom) <= Date.now() && Date.parse(certificate.validTo) > Date.now() &&
        Boolean(require('node:net').isIP(host) ? certificate.checkIP(host) : certificate.checkHost(host)); } catch {}
    check('tls', 'HTTPS certificate matches the server address', tlsOk, 'Certificate validity and host matching are checked. Company/device trust must also be configured.');
    check('admin', 'Named administrator exists', !access.bootstrapRequired(), 'No demonstration identities are created.');
    const enabled = access.accounts().filter(u => u.enabled);
    const routes = landscape.routes.filter(r => state.settings.routes?.includes(r.id));
    const missing = [];
    for (const route of routes) {
      const requesters = enabled.filter(u => u.authType !== 'email' && access.permitted(u, route.id, 'request'));
      if (!requesters.length) missing.push(route.id + ': requester');
      for (const role of route.approvers) if (!enabled.some(u => u.email && !u.email.endsWith('@example.invalid') &&
          access.permitted(u, route.id, role) && requesters.some(r => r.id !== u.id))) missing.push(route.id + ': ' + role);
    }
    check('people', 'Requesters and approvers assigned', routes.length && !missing.length, missing.length ? 'Missing eligible accounts: ' + missing.join(', ') : 'Each enabled route has a requester and independent approver coverage.');
    const sso=require('./sso-config.cjs').settings();
    const needsMfa=routes.some(route=>require('./policy.cjs').isProductionRoute(route)&&route.approvers.length>0)&&access.approvalPolicy().requirePrdMfa;
    const mfaCoverage=routes.filter(route=>require('./policy.cjs').isProductionRoute(route)).every(route=>route.approvers.every(role=>enabled.some(user=>user.authType==='sso'&&user.verification==='sso-verified'&&access.permitted(user,route.id,role))));
    check('policy', 'Approval channel and MFA are compatible', !needsMfa||(sso.configured&&sso.prdAcr&&mfaCoverage),
      needsMfa?'PRD MFA requires a configured assurance value and a verified SSO approver for every required role. Email then notifies the approver to sign in.':'Email-only production decisions are permitted by the current policy.');
    const verification = mail.verification();
    check('mail', 'Sending and receiving verified', verification.verified, verification.detail);
    let pingOk = false;
    try {
      await backend.call({operation: 'PING'});
      if (['pseudo','sap'].includes(backend.mode)) for (const target of new Set(routes.flatMap(route => [route.from, route.to]))) await backend.call({operation: 'QUEUE', target});
      pingOk = true;
    } catch {}
    check('connection', 'Backend connection', pingOk, backend.mode === 'sap' ? 'Genuine SAP RFC ping is separate from TMS import validation.' : 'Network simulation only. This is not genuine SAP RFC.');
    let adapterReady = state.settings.mode === 'simulation' && ['mock','pseudo'].includes(backend.mode);
    let adapterDetail = 'The selected standalone simulated backend is implemented.';
    if(state.settings.mode==='simulation'&&backend.mode==='pseudo'){try{const systems=require('../simulator/transport-area.cjs').readLandscape().systems;for(const target of systems){const result=await backend.call({operation:'GATEWAY_STATUS',target});if(!result.ready)throw new Error('Gateway code and policy transports are not installed on '+target);}adapterDetail='Simulated ABAP gateway and route-policy transports verified on every host (not ABAP execution).';}catch(e){adapterReady=false;adapterDetail=e.message;}}
    if (state.settings.mode === 'sap') {
      try { const capabilities = await backend.call({operation:'CAPABILITIES'}); adapterReady = capabilities.ready === true; for(const target of new Set(routes.map(route=>route.to))){const targetCapabilities=await backend.call({operation:'CAPABILITIES',target});adapterReady=adapterReady&&targetCapabilities.ready===true;} adapterDetail = 'SAP gateway ' + capabilities.gatewayVersion + ', SAP_BASIS ' + capabilities.sapBasis + ': required interfaces passed the SAP-side checks. This check is not a production import acceptance test.'; }
      catch (failure) { adapterReady = false; adapterDetail = failure.message; }
    }
    check('adapter', 'Selected backend interfaces verified', adapterReady, adapterDetail);
    if (fingerprint() !== initialFingerprint) throw error(409, 'Configuration changed during validation. Run validation again.');
    state.checks = checks; state.validatedAt = new Date().toISOString(); state.validatedFingerprint = fingerprint(); state.commissioned = null;
    write(file, state); return status();
  }
  function complete(actor, internal = false) {
    if (!actor?.admin) throw error(403, 'Administrator access required.');
    const state = load();
    if (!internal && state.wizardStep !== 6) throw error(409, "Finish the wizard first.");
    if (state.checks.length !== 10 || state.checks.some(check => !check.passed) || state.validatedFingerprint !== fingerprint()) throw error(409, 'Run validation and resolve every failed check before enabling operations.');
    state.commissioned = {by: actor.id, at: new Date().toISOString(), fingerprint: fingerprint()}; state.wizardStep = 6; write(file, state); startupPassed = true; return status();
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
        if (!['simulation','sap'].includes(input.mode)) throw error(400, 'Select Simulation or Real SAP.');
        if (state.settings.mode !== input.mode) state.settings = {mode:input.mode, routes:[]};
      } else if (step === 1) {
        await backend.call({operation:'PING'});
        if(backend.mode==='pseudo')for(const target of require('../simulator/transport-area.cjs').readLandscape().systems){const result=await backend.call({operation:'GATEWAY_STATUS',target});if(!result.ready)throw error(409,'Deploy gateway code and configuration transports to '+target+' first.');}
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
    state.commissioned = null; state.checks = []; state.validatedFingerprint = null;
    write(file,state); startupPassed = false; return status();
  }
  async function startup() {
    const prior = load().commissioned;
    if (!prior || prior.fingerprint !== fingerprint()) return status();
    startupRunning = true; startupPassed = false;
    try {
      const actor = {admin:true,id:prior.by};
      await mail.verifyRoundTrip(actor);
      for(let i=0;i<12&&!mail.verification().verified;i++){await new Promise(r=>setTimeout(r,1000));await mail.checkInbox();}
      const result = await validate(actor,true);
      if (result.checks.every(c=>c.passed)) complete(actor,true);
    } catch (e) { console.error('Startup validation failed:', e.message); }
    finally { startupRunning = false; }
    return status();
  }
  return {status, save, validate, complete, advance, startup, operational, assertOperational,
    routeEnabled: id => load().settings.routes?.includes(id) === true};
}
module.exports = {createCommission};
