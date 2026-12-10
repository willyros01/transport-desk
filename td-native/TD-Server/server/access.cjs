'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {storeRoot, landscape, write, read, error} = require('./model.cjs');
const identities = require('./identities.cjs');
const directory = require('./directory.cjs');
const accessFile = path.join(storeRoot, 'access.json');
const routeIds = landscape.routes.map(route => route.id);
const addressOk = value => typeof value === 'string' && /^[^\s@,<>;]+@[^\s@,<>;]+\.[^\s@,<>;]+$/.test(value) && value.length <= 250;
function initializeAccess() {
  if (!fs.existsSync(accessFile)) write(accessFile, {schema: 2, users: []});
  const state = read(accessFile);
  if (state.schema !== 2) {
    state.users = state.users.filter(user => !user.demo).map(user => ({...user, authType: user.emailOnly ? 'email' : 'sso'}));
    state.schema = 2;
    state.migration = 'Pre-created demonstration identities removed. Create named accounts through administration.';
    write(accessFile, state);
  }
}
function accounts() { return read(accessFile).users; }
function bootstrapRequired() { return !accounts().some(user => user.admin && user.enabled); }
function permitted(user, route, permission) { return Boolean(user?.enabled && user.permissions[route]?.includes(permission)); }
// Approvers decide either by email or in TD, never both. Email-only approvers have no TD account.
function channel(user) { return user?.authType === 'email' ? 'email' : user?.approvalChannel === 'email' ? 'email' : 'td'; }
// Eligible for the current approval step (independent of the channel).
function mayApprove(user, record) {
  const next = record.route.approvers[record.approvals.length];
  return !record.cancellation && !record.override && !record.rejection && Boolean(next) && permitted(user, record.route.id, next) &&
    user.id !== record.requesterId && !record.approvals.some(item => item.actorId === user.id);
}
// May decide in TD (My Approvals): only approvers set to "In TD".
function canReview(user, record) { return channel(user) === 'td' && mayApprove(user, record); }
function canSee(user, record) {
  return user.admin || record.requesterId === user.id || ['import', ...record.route.approvers].some(role => permitted(user, record.route.id, role));
}
function approvalPolicy(state = read(accessFile)) { return {requirePrdMfa: state.approvalPolicy?.requirePrdMfa === true}; }
function emailSettings(state = read(accessFile)) { return {subjectPrefix: state.emailSettings?.subjectPrefix || 'Approval needed for', senderName: state.emailSettings?.senderName || 'Transport Desk'}; }
function configuration() { const state = read(accessFile); return {routes: landscape.routes, users: state.users, approvalPolicy: approvalPolicy(state), emailSettings: emailSettings(state)}; }
function saveEmailSettings(input) {
  const {subjectPrefix, senderName} = input;
  if (![subjectPrefix, senderName].every(v => typeof v === 'string' && v.trim() && v.length <= 80 && !/[\x00-\x1f\x7f]/.test(v))) throw error(400, 'Enter a sender name and subject prefix of up to 80 characters.');
  const state = read(accessFile); state.emailSettings = {subjectPrefix: subjectPrefix.trim(), senderName: senderName.trim()}; write(accessFile, state); return emailSettings(state);
}
function saveApprovalPolicy(input, actor) {
  if (typeof input.requirePrdMfa !== 'boolean') throw error(400, 'Choose whether to require production MFA.');
  const provider=require('./sso-config.cjs').settings();
  if (input.requirePrdMfa && (!provider.configured||!provider.prdAcr)) throw error(400, 'Configure company SSO and its PRD MFA assurance value before enabling fresh MFA.');
  const state = read(accessFile); state.approvalPolicy = {requirePrdMfa: input.requirePrdMfa, changedBy: actor.id, changedAt: new Date().toISOString()}; write(accessFile, state); return approvalPolicy(state);
}
async function saveUser(input, actor, {bootstrap = false} = {}) {
  if (!bootstrap && !actor?.admin) throw error(403, 'Administrator access required.');
  const state = read(accessFile);
  const clean = key => typeof input[key] === 'string' ? input[key].trim() : '';
  const id = clean('id'), name = clean('name'), email = clean('email');
  const existing = state.users.find(user => user.id === id);
  const authType = input.authType;
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id) || !name || name.length > 80 || /[\x00-\x1f]/.test(name) || !addressOk(email) ||
      !['local', 'sso', 'email'].includes(authType) || typeof input.enabled !== 'boolean' || typeof input.admin !== 'boolean') {
    throw error(400, 'Enter a valid ID, name, unique email, login method, administrator choice and account status.');
  }
  if (existing && existing.authType !== authType) throw error(400, 'An account login method cannot be changed. Create a new account and disable the old identity.');
  if (input.enabled && state.users.some(user => user.id !== id && (user.enabled || user.requestedEnabled) && user.email.toLowerCase() === email.toLowerCase())) throw error(400, 'Use a different email address for each active or pending account.');
  if (authType === 'email' && input.admin) throw error(400, 'An email-only approver cannot be an administrator.');
  const permissions = {};
  for (const route of landscape.routes) {
    const values = input.permissions?.[route.id] ?? [];
    if (!Array.isArray(values) || values.some(value => !['request', 'import', ...(route.approvalRoles || route.approvers)].includes(value)) || (authType === 'email' && values.includes('request'))) throw error(400, 'Choose valid permissions. Email-only accounts cannot submit requests.');
    permissions[route.id] = [...new Set(values)];
  }
  const ownership=require('./ownership.cjs');
  const sapUserId=ownership.normalize(input.sapUserId);
  const requester=Object.values(permissions).some(values=>values.includes('request'));
  if ((sapUserId&&!ownership.valid(sapUserId))||(requester&&!sapUserId))throw error(400,'A valid SAP user ID (1–12 characters) is required for requesters.');
  if (sapUserId&&authType==='email')throw error(400,'Email-only accounts cannot own SAP requests.');
  if (sapUserId&&state.users.some(u=>u.id!==id&&ownership.normalize(u.sapUserId)===sapUserId))throw error(409,'That SAP user ID is already mapped to another account.');
  if (existing?.admin && existing.enabled && (!input.enabled || !input.admin) && !state.users.some(user => user.id !== id && user.admin && user.enabled && (user.authType === 'local' || user.verification === 'sso-verified'))) throw error(400, 'Create and verify another enabled administrator before removing the last administrator.');
  // A new local person may be invited instead: TD emails them a one-time link to set their own password.
  if (authType === 'local' && ((!existing && input.invite !== true) || input.password)) identities.validatePassword(input.password, id);
  let verified = {};
  if (authType === 'sso') {
    const provider = require('./sso-config.cjs').settings();
    if (!provider.configured) throw error(409, 'Company SSO is not configured. Use Local login for this installation or configure the provider first.');
    const login = clean('login').toLowerCase();
    if (existing && login !== existing.login) throw error(400, 'An SSO sign-in ID is immutable. Enroll a new account instead.');
    verified = existing ? {login: existing.login, subject: existing.subject, verification: existing.verification,
      directoryObjectId: existing.directoryObjectId, directoryTenant: existing.directoryTenant} : await directory.verify(login);
    verified.ssoIssuer = existing?.ssoIssuer || provider.issuer;
    verified.ssoType = existing?.ssoType || provider.type;
    if (provider.type === 'entra') verified.directoryTenant = existing?.directoryTenant || provider.tenant.toLowerCase();
    if (state.users.some(user => user.id !== id && user.authType === 'sso' && user.ssoIssuer === verified.ssoIssuer && user.login === verified.login)) throw error(400, 'That SSO identity is already enrolled.');
  }
  if (JSON.stringify(read(accessFile))!==JSON.stringify(state)) throw error(409, "Accounts changed during verification. Retry the edit.");
  const enabled = authType === 'sso' && verified.verification === 'pending-sso' ? false : input.enabled;
  const approvalChannel = authType === 'email' ? 'email' : input.approvalChannel === 'email' ? 'email' : input.approvalChannel === 'td' ? 'td' : existing?.approvalChannel || 'td';
  const user = {id, sapUserId, name: verified.name || name, email: verified.email || email, authType, emailOnly: authType === 'email', approvalChannel,
    ...verified, requestedEnabled: input.enabled, enabled, permissions, admin: input.admin,
    revision: require('node:crypto').randomUUID(), updatedBy: actor?.id || 'first-administrator', updatedAt: new Date().toISOString()};
  if (bootstrap && (existing || !input.admin || !input.enabled || authType !== 'local' || !bootstrapRequired())) throw error(409, 'First setup creates one enabled local administrator. Add verified company identities after signing in.');
  if (authType === 'local' && input.password) identities.setPassword(id, input.password);
  const index = state.users.findIndex(item => item.id === id);
  if (index < 0) state.users.push(user); else state.users[index] = user;
  write(accessFile, state); return user;
}
function resolveSso(claims) {
  if (!claims?.sub) return null;
  const state = read(accessFile);
  const provider = require('./sso-config.cjs').settings();
  const user = state.users.find(item => {
    if (item.authType !== 'sso' || !item.requestedEnabled || item.ssoIssuer !== provider.issuer) return false;
    if (item.subject) return item.subject === claims.sub;
    if (item.verification === 'directory-verified') return claims.oid === item.directoryObjectId && typeof claims.tid === 'string' && claims.tid.toLowerCase() === item.directoryTenant;
    if (item.verification !== 'pending-sso') return false;
    if (item.ssoType === 'entra') return typeof claims.oid === 'string' && typeof claims.tid === 'string' && claims.tid.toLowerCase() === item.directoryTenant && typeof claims.preferred_username === 'string' && claims.preferred_username.toLowerCase() === item.login;
    return claims.email_verified === true && typeof claims.email === 'string' && claims.email.toLowerCase() === item.login;
  });
  if (!user) return null;
  if (user.subject && user.verification === 'sso-verified') return user;
  user.subject = claims.sub; user.verification = 'sso-verified'; user.enabled = user.requestedEnabled;
  if (typeof claims.name === 'string' && claims.name.length <= 80) user.name = claims.name;
  user.revision = require('node:crypto').randomUUID(); write(accessFile, state); return user;
}
module.exports = {initializeAccess, accounts, addressOk, bootstrapRequired, permitted, channel, mayApprove, canReview, canSee, configuration, saveUser,
  approvalPolicy, saveApprovalPolicy, emailSettings, saveEmailSettings, resolveSso};
Object.defineProperty(module.exports, 'routeIds', {get: () => landscape.routes.map(route => route.id)});
