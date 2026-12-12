'use strict';
const {randomBytes} = require('node:crypto');
const {error} = require('./model.cjs');
const identities = require('./identities.cjs');
const access = require('./access.cjs');
const plain = require('./plain.cjs');
const token = () => randomBytes(32).toString('base64url');
async function createAuth(origin, accounts) {
  if (!origin.startsWith('https://')) throw new Error('Authentication requires HTTPS.');
  const provider = require('./sso-config.cjs');
  const hasSso = () => provider.settings().configured;
  const sessions = new Map(), pending = new Map();
  const callback = origin + '/auth/callback';
  let oidc, configuration;
  let configurationRevision;
  const interactiveErrors = new Set(['login_required', 'interaction_required', 'account_selection_required', 'consent_required']);
  function cookie(request, key) { return String(request.headers.cookie || '').split(';').map(p => p.trim()).find(p => p.startsWith(key + '='))?.slice(key.length + 1); }
  function setCookie(response, key, value, seconds) { response.appendHeader('Set-Cookie', key + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds); }
  function prune(store) { for (const [id, value] of store) if (value.expires <= Date.now()) store.delete(id); }
  function session(request) {
    const identity = sessions.get(cookie(request, 'td_session'));
    if (!identity || identity.expires <= Date.now()) return null;
    const user = accounts().find(u => u.id === identity.userId && u.enabled && u.revision === identity.userRevision);
    if (!user || (identity.source === 'sso' && identity.providerRevision !== provider.settings().revision) || (identity.source === 'local' && identities.revision(user.id) !== identity.passwordRevision)) return null;
    return {user, ...identity};
  }
  function signIn(request, response, user, source, claims = {}) {
    prune(sessions); sessions.delete(cookie(request, 'td_session'));
    if (sessions.size >= 2000) throw error(429, 'Too many active sessions. Try again later.');
    const id = token();
    sessions.set(id, {userId: user.id, userRevision: user.revision, passwordRevision: source === 'local' ? identities.revision(user.id) : '',
      source, providerRevision: source === 'sso' ? provider.settings().revision : '', authTime: claims.auth_time, acr: claims.acr, expires: Date.now() + 8 * 3600_000});
    setCookie(response, 'td_session', id, 8 * 3600); setCookie(response, 'td_sso_paused', '', 0);
  }
  // Only the initiating session follows a self-service role addition.
  function followRoleChange(request, previous) {
    const current = sessions.get(cookie(request, 'td_session'));
    const next = accounts().find(u => u.id === previous.id);
    if (current?.userId === previous.id && current.userRevision === previous.revision &&
        next?.enabled && next.admin && next.authType === previous.authType && next.email === previous.email &&
        next.login === previous.login && next.subject === previous.subject) current.userRevision = next.revision;
  }
  function logout(request, response) { sessions.delete(cookie(request, 'td_session')); setCookie(response, 'td_session', '', 0); setCookie(response, 'td_sso_paused', '1', 8 * 3600); }
  // The user ID is the SAP login name; people may type it in any case.
  const localAccount = id => accounts().find(u => u.authType === 'local' && u.enabled && typeof id === 'string' && u.id.toLowerCase() === id.trim().toLowerCase());
  async function loginLocal(request, response, input) {
    const user = localAccount(input.user);
    const valid = identities.verify(user ? user.id : String(input.user || ''), input.password, request.socket.remoteAddress || '');
    if (!valid || !user) throw error(401, 'Invalid user ID or password.');
    signIn(request, response, user, 'local');
  }
  // First start on one screen: licence key, administrator setup key, SAP login name (the user ID), email, one password.
  // Both keys and every field are checked before anything is saved, so a typing mistake never half-activates TD.
  async function firstStart(request, response, input) {
    if (!access.bootstrapRequired()) throw error(409, 'An administrator already exists. Sign in instead.');
    const text = key => typeof input[key] === 'string' ? input[key].trim() : '';
    const id = text('login').toUpperCase(), email = text('email');
    identities.checkBootstrap(text('setupKey'), text('licenseKey'));
    if (!/^[A-Z0-9_-]{1,12}$/.test(id)) throw error(400, 'Enter your SAP login name (up to 12 letters, digits, _ or -).');
    if (!access.addressOk(email)) throw error(400, 'Enter your email address (for example name@company.com).');
    identities.validatePassword(input.password, id);
    if (!require('./licensing.cjs').status().activated) require('./licensing.cjs').activate({key: text('licenseKey')});
    const user = await access.saveUser({id, name: plain.nameFrom(email.split('@')[0]), email, sapUserId: id, password: input.password,
      authType: 'local', admin: true, enabled: true, permissions: {}}, null, {bootstrap: true});
    identities.consumeBootstrap(); signIn(request, response, user, 'local'); return {id: user.id, name: user.name};
  }
  // A new local person sets their own password from the emailed one-time link, and is signed in.
  function setPasswordFromLink(request, response, input) {
    const links = require('./password-links.cjs');
    const userId = links.redeem(input.token, id => {
      const user = accounts().find(u => u.id === id && u.authType === 'local');
      if (!user) throw error(410, 'This account no longer exists. Ask your administrator.');
      identities.setPassword(id, input.password);
    });
    const user = accounts().find(u => u.id === userId && u.enabled);
    if (user) signIn(request, response, user, 'local');
    return {id: userId, signedIn: Boolean(user)};
  }
  function changePassword(request, response, input) {
    const identity = session(request);
    if (!identity || identity.user.authType !== 'local') throw error(403, 'Use your company identity provider to change an SSO password.');
    if (!identities.verify(identity.user.id, input.currentPassword, request.socket.remoteAddress || '')) throw error(403, 'The current password is incorrect.');
    if (!input.password || input.password !== input.confirmPassword) throw error(400, 'Enter and confirm the same new password.');
    identities.setPassword(identity.user.id, input.password); logout(request, response); return {changed: true, signInRequired: true};
  }
  async function getConfiguration() {
    if (!hasSso()) throw error(409, 'Company SSO has not been configured. Use your local account.');
    const settings = provider.settings();
    if (!settings.issuer.startsWith('https://')) throw error(409, 'The company issuer must use HTTPS.');
    if (!configuration || configurationRevision !== settings.revision) {
      try {
        oidc ??= await import('openid-client');
        configuration = await oidc.discovery(new URL(settings.issuer), settings.clientId, settings.clientSecret);
        oidc.enableNonRepudiationChecks(configuration);
        configurationRevision = settings.revision;
      } catch { throw error(502, 'Company sign-in is unavailable. Local accounts remain separate and can use local sign-in.'); }
    }
    return configuration;
  }
  async function begin(response, returnTo, {reauthenticate = false, silent = false} = {}) {
    if (silent && hasSso()) {
      try {
        const metadata = await fetch(provider.settings().issuer.replace(/\/$/, '') + '/.well-known/openid-configuration', {redirect: 'error', signal: AbortSignal.timeout(2000)});
        if (!metadata.ok) throw new Error();
      } catch { throw error(503, 'Company sign-in is unavailable. A separate local account may use local sign-in.'); }
    }
    const config = await getConfiguration(); prune(pending);
    if (pending.size >= 1000) throw error(429, 'Too many sign-in attempts.');
    const state = oidc.randomState(), nonce = oidc.randomNonce(), verifier = oidc.randomPKCECodeVerifier();
    const parameters = {redirect_uri: callback, scope: 'openid profile email', state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256'};
    if (reauthenticate) { parameters.max_age = '0'; if (provider.settings().prdAcr) parameters.acr_values = provider.settings().prdAcr; }
    else if (silent) parameters.prompt = 'none';
    pending.set(state, {nonce, verifier, returnTo, config, providerRevision: provider.settings().revision, silent: silent && !reauthenticate, expires: Date.now() + 300000});
    setCookie(response, 'td_login', state, 300);
    response.writeHead(302, {Location: oidc.buildAuthorizationUrl(config, parameters).href, 'Cache-Control': 'no-store'}).end(); return true;
  }
  async function finish(request, response, query) {
    const state = cookie(request, 'td_login'), flow = pending.get(state);
    pending.delete(state); setCookie(response, 'td_login', '', 0);
    if (!flow || flow.expires <= Date.now() || flow.providerRevision !== provider.settings().revision) throw error(401, 'Sign-in expired or company configuration changed. Start again.');
    let claims;
    try {
      const result = await oidc.authorizationCodeGrant(flow.config, new URL(callback + query), {
        pkceCodeVerifier: flow.verifier, expectedState: state, expectedNonce: flow.nonce, idTokenExpected: true});
      claims = result.claims();
    } catch (failure) {
      if (flow.silent && failure instanceof oidc.AuthorizationResponseError && interactiveErrors.has(failure.error)) {
        response.writeHead(303, {Location: '/?sso=interaction', 'Cache-Control': 'no-store'}).end(); return;
      }
      throw error(401, 'Company sign-in could not be verified.');
    }
    const user = access.resolveSso(claims);
    if (!user) { response.writeHead(303, {Location: '/?sso=interaction&reason=not-enrolled', 'Cache-Control': 'no-store'}).end(); return; }
    signIn(request, response, user, 'sso', claims);
    response.writeHead(303, {Location: flow.returnTo, 'Cache-Control': 'no-store'}).end();
  }
  function requireFreshPrd(identity) {
    const required = provider.settings().prdAcr, age = Math.floor(Date.now() / 1000) - identity.authTime;
    if (identity.source !== 'sso' || !required || identity.acr !== required || !Number.isFinite(age) || age < 0 || age > 300) throw error(403, 'This PRD policy requires a verified company session with fresh MFA.');
  }
  return {followRoleChange, get mode() { return hasSso() ? 'mixed' : 'local'; }, get hasSso() { return hasSso(); }, session, localLoginAvailable: async () => accounts().some(u => u.authType === 'local' && u.enabled),
    loginLocal, firstStart, setPasswordFromLink, changePassword, logout, begin, finish, requireFreshPrd};
}
module.exports = {createAuth, token};
