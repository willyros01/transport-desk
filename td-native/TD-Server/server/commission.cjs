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
    return createHash('sha256').update(JSON.stringify({ownershipPolicy:'sap-owner-v1',settings: state.settings, backendLandscape: {entry:landscape.entry,systems:landscape.systems,routes:landscape.routes}, access: access.configuration(),
      credentialRevisions: require('./identities.cjs') && access.accounts().filter(u => u.authType === 'local')
        .map(u => [u.id, require('./identities.cjs').revision(u.id)]),
      vault: vault.open(), cert: String(cert), origin: publicOrigin, backend: backend.mode,
      issuer: process.env.TD_OIDC_ISSUER || '', client: process.env.TD_OIDC_CLIENT_ID || ''})).digest('hex');
  }
  let startupPassed = false, startupRunning = false;
  const steps = ["connection","discovery","routes","sso","people","mail","validation"];
  function operational() {
    const state = load();
    return Boolean(startupPassed && require('./licensing.cjs').status().activated && state.commissioned && state.commissioned.fingerprint === fingerprint() );
  }
  function assertOperational() {
    if (!operational()) throw error(423, 'Setup is incomplete or has changed. An administrator must finish and validate configuration before operations are allowed.');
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
    write(file, state); require('./model.cjs').refreshWorkflow(); return status();
  }
  function status() {
    const state = load();
    return {...state, wizardStep: state.wizardStep ?? 0, steps, startupRunning, startupPassed, operational: operational(), needsSetup: !operational(),
      validationCurrent: state.validatedFingerprint === fingerprint(),
      backend: {protocol:'sap-rfc'},
      ssoConfigured: auth.hasSso, mailVerification: mail.verification()};
  }
  async function validate(actor, internal = false) {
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
      const requesters = enabled.filter(u => u.authType !== 'email' && require('./ownership.cjs').valid(require('./ownership.cjs').normalize(u.sapUserId)) && access.permitted(u, route.id, 'request'));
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
      for (const target of new Set(routes.flatMap(route => [route.from, route.to]))) await backend.call({operation: 'QUEUE', target});
      pingOk = true;
    } catch {}
    check('connection', 'Backend connection', pingOk, 'RFC connectivity and target queue checks.');
    let adapterReady=false,adapterDetail='';
    try {
      const reports=[await backend.call({operation:'CAPABILITIES'})];
      for(const target of new Set(routes.flatMap(r=>[r.from,r.to])))reports.push(await backend.call({operation:'CAPABILITIES',target}));
      const pending=[...new Set(reports.flatMap(r=>r.pending))];
      const unproved=routes.filter(r=>!state.proofs?.some(p=>p.routeId===r.id&&p.fingerprint===initialFingerprint&&p.code<8));
      adapterReady=reports.every(r=>r.ready)&&!unproved.length;
      adapterDetail=adapterReady?'Standard RFC interfaces and authorized test imports verified.':[
       pending.length?'Interface checks missing: '+pending.join(', '):'Interface checks passed.',
       unproved.length?'Test import required for: '+unproved.map(r=>r.from+' → '+r.to).join(', '):''
      ].join(' ');
    }catch(e){adapterReady=false;adapterDetail=e.message;}
    check('adapter', 'Selected backend interfaces verified', adapterReady, adapterDetail);
    if (fingerprint() !== initialFingerprint) throw error(409, 'Configuration changed during validation. Run validation again.');
    state.checks = checks; state.validatedAt = new Date().toISOString(); state.validatedFingerprint = fingerprint(); state.commissioned = null;
    write(file, state); return status();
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
      if(validated.checks.some(c=>c.id!=='adapter'&&!c.passed))throw error(409,'Resolve every non-SAP validation check before running a test import.');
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
      if(result.code!==0&&result.code!==4){write(file,current);throw error(409,'Test import failed with tp return code '+result.code);}
      current.proofs ||= [];current.proofs.push({routeId:route.id,transportId:input.transportId,code:result.code,fingerprint:before,at:new Date().toISOString()});write(file,current);
      return await validate(actor,true);
    }finally{proving=false;}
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
  return {status, save, validate, prove, complete, advance, startup, operational, assertOperational,
    routeEnabled: id => load().settings.routes?.includes(id) === true};
}
module.exports = {createCommission};
