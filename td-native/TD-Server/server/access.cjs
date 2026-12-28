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
// 0.5.7: the channel is set per landscape. `where` is a landscape id, a request or a route; without it (or for the
// first landscape) the person's 0.5.6.5 channel applies. Channel values are a string enum ('email', 'td'; more later).
const landscapeOf = where => !where ? null : typeof where === 'string' ? where : require('./model.cjs').landscapeIdOf(where);
// "ticket" (0.5.7): the decision is taken only in the linked Jira issue or ServiceNow change.
function channel(user, where) {
  const id = landscapeOf(where), own = id && !require('./landscapes.cjs').isFirst(id) ? user?.landscapeChannels?.[id] : null;
  const value = own || user?.approvalChannel;
  if (value === 'ticket') return 'ticket';
  if (user?.authType === 'email') return 'email';
  return value === 'email' ? 'email' : 'td';
}
const CHANNELS = ['email', 'td', 'ticket'];
// The requester's chosen method restricts (never expands) the existing approver permissions.
function requestWorkflow(requester, route, users = accounts()) {
  const method = requester?.requestApprovalChannel;
  if (!CHANNELS.includes(method) || !route.approvers.length) return null;
  if (method === 'ticket' && !require('./tickets.cjs').apiReady()) throw error(409, 'Configure the ticket API before submitting a ticket-only request.');
  if (method !== 'td' && approvalPolicy().requirePrdMfa && require('./policy.cjs').isProductionRoute(route))
    throw error(409, 'Production approvals require fresh MFA in TD.');
  const eligible = Object.fromEntries(route.approvers.map(role => [role, users.filter(user => user.id !== requester.id &&
    permitted(user, route.id, role) && channel(user, route) === method).map(user => user.id)]));
  // Verify distinct approvers can cover sequential levels; one person may not approve twice.
  const assignments = new Map();
  function assign(role, seen) {
    for (const id of eligible[role]) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (!assignments.has(id) || assign(assignments.get(id), seen)) { assignments.set(id, role); return true; }
    }
    return false;
  }
  if (!route.approvers.every(role => assign(role, new Set()))) throw error(409, 'No complete ' + method + ' approval path is configured for this requester and route. Ask your administrator.');
  return {channel: method, eligible};
}

// The person's SAP user in a landscape: its own SAP user ID there, else the main SAP user ID.
function sapUserFor(user, where) {
  const id = landscapeOf(where);
  return (id && user?.landscapeSapUsers?.[id]) || user?.sapUserId || '';
}
// The landscapes in which a person has any role (administrators: all).
function landscapesOf(user) {
  const ids = new Set(landscape.routes.filter(route => (user?.permissions?.[route.id] || []).length).map(route => route.landscapeId));
  return require('./landscapes.cjs').list().map(item => item.id).filter(id => user?.admin || ids.has(id));
}
// Eligible for the current approval step (independent of the channel).
function mayApprove(user, record) {
  const next = record.route.approvers[record.approvals.length];
  if (record.approvalWorkflow && (!record.approvalWorkflow.eligible[next]?.includes(user?.id) || channel(user, record) !== record.approvalWorkflow.channel)) return false;
  return !record.cancellation && !record.override && !record.rejection && Boolean(next) && permitted(user, record.route.id, next) &&
    user.id !== record.requesterId && !record.approvals.some(item => item.actorId === user.id);
}
// May decide in TD (My Approvals): only approvers set to "In TD".
function canReview(user, record) { return channel(user, record) === 'td' && mayApprove(user, record); }
function canSee(user, record) {
  return user.admin || record.requesterId === user.id || ['import', ...record.route.approvers].some(role => permitted(user, record.route.id, role));
}
function approvalPolicy(state = read(accessFile)) { return {requirePrdMfa: state.approvalPolicy?.requirePrdMfa === true}; }
function emailSettings(state = read(accessFile)) { return {senderName: state.emailSettings?.senderName || 'Transport Desk'}; }
function configuration() { const state = read(accessFile); return {routes: landscape.routes, users: state.users, approvalPolicy: approvalPolicy(state), emailSettings: emailSettings(state)}; }
function saveApprovalPolicy(input, actor) {
  if (typeof input.requirePrdMfa !== 'boolean') throw error(400, 'Choose whether to require production MFA.');
  const provider=require('./sso-config.cjs').settings();
  if (input.requirePrdMfa && (!provider.configured||!provider.prdAcr)) throw error(400, 'Configure company SSO and its PRD MFA assurance value before enabling fresh MFA.');
  const state = read(accessFile); state.approvalPolicy = {requirePrdMfa: input.requirePrdMfa, changedBy: actor.id, changedAt: new Date().toISOString()}; write(accessFile, state); return approvalPolicy(state);
}
function enrollment(user) { return user.authType === 'sso' ? user : user.ssoLink; }
function checkSsoUnique(users, id, candidate) {
  if (users.some(user => {
    const other = enrollment(user);
    return user.id !== id && other?.ssoIssuer === candidate.ssoIssuer &&
      (other.login === candidate.login || (candidate.directoryObjectId && other.directoryObjectId === candidate.directoryObjectId &&
        other.directoryTenant === candidate.directoryTenant));
  })) throw error(409, 'That SSO identity is already enrolled.');
}
async function verifyEnrollment(login, provider) {
  const verified = await directory.verify(login);
  return {...verified, ssoIssuer: provider.issuer, ssoType: provider.type,
    directoryTenant: provider.type === 'entra' ? provider.tenant.toLowerCase() : verified.directoryTenant};
}
async function linkSso(input, actor) {
  if (!actor?.admin) throw error(403, 'Administrator access required.');
  const provider = require('./sso-config.cjs');
  const settings = provider.settings();
  if (!settings.configured) throw error(409, 'Configure company sign-in before linking an account.');
  const state = read(accessFile);
  const user = state.users.find(item => item.id === input.id && item.authType === 'local' && item.enabled);
  if (!user || user.ssoLink) throw error(409, 'Choose an active local user without an SSO link.');
  const login = typeof input.login === 'string' ? input.login.trim().toLowerCase() : '';
  if (!addressOk(login)) throw error(400, 'Enter the full company sign-in address.');
  const verified = await verifyEnrollment(login, settings);
  if (JSON.stringify(read(accessFile)) !== JSON.stringify(state) || provider.settings().revision !== settings.revision)
    throw error(409, 'People or company sign-in changed. Refresh People and try again.');
  checkSsoUnique(state.users, user.id, verified);
  const {name, email, ...identity} = verified;
  user.ssoLink = {...identity, linkedBy: actor.id, linkedAt: new Date().toISOString()};
  write(accessFile, state);
  return user;
}
function unlinkSso(id, actor) {
  if (!actor?.admin) throw error(403, 'Administrator access required.');
  const state = read(accessFile);
  const user = state.users.find(item => item.id === id && item.authType === 'local' && item.ssoLink);
  if (!user) throw error(409, 'Choose an existing local account with a company sign-in link.');
  delete user.ssoLink;
  user.revision = require('node:crypto').randomUUID();
  user.updatedBy = actor.id;
  user.updatedAt = new Date().toISOString();
  write(accessFile, state);
  return user;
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
      directoryObjectId: existing.directoryObjectId, directoryTenant: existing.directoryTenant,
      ssoIssuer: existing.ssoIssuer || provider.issuer, ssoType: existing.ssoType || provider.type} : await verifyEnrollment(login, provider);
    if (provider.type === 'entra' && !verified.directoryTenant) verified.directoryTenant = provider.tenant.toLowerCase();
    checkSsoUnique(state.users, id, verified);
  }
  if (JSON.stringify(read(accessFile))!==JSON.stringify(state)) throw error(409, "Accounts changed during verification. Retry the edit.");
  const enabled = authType === 'sso' && verified.verification === 'pending-sso' ? false : input.enabled;
  const approvalChannel = input.approvalChannel === 'ticket' ? 'ticket' : authType === 'email' ? 'email' : input.approvalChannel === 'email' ? 'email' : input.approvalChannel === 'td' ? 'td' : existing?.approvalChannel || 'td';
  // Per landscape (not the first): SAP user ID and approval channel. Empty values are left out.
  const known = new Set(require('./landscapes.cjs').list().map(item => item.id));
  const perLandscape = (value, check, fallback = {}) => {
    const source = value === undefined ? fallback : value;
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw error(400, 'Choose valid per-landscape settings.');
    return Object.fromEntries(Object.entries(source).filter(([key, item]) => known.has(key) && !require('./landscapes.cjs').isFirst(key) && item).map(([key, item]) => [key, check(item, key)]));
  };
  const landscapeSapUsers = perLandscape(input.landscapeSapUsers, item => { const v = ownership.normalize(item); if (!ownership.valid(v) || authType === 'email') throw error(400, 'Enter a valid SAP user ID (1–12 characters) for each landscape.'); return v; }, existing?.landscapeSapUsers);
  const landscapeChannels = authType === 'email' ? {} : perLandscape(input.landscapeChannels, item => { if (!CHANNELS.includes(item)) throw error(400, 'Choose Email, In TD or Ticket.'); return item; }, existing?.landscapeChannels);
  // 0.5.7: the login of this person in the ticket system (ServiceNow user name or Jira account email); empty = email.
  const ticketLogin = typeof input.ticketLogin === 'string' ? input.ticketLogin.trim() : existing?.ticketLogin || '';
  if (ticketLogin.length > 250 || /[\x00-\x1f\s]/.test(ticketLogin)) throw error(400, 'Enter the ticket login without spaces (up to 250 characters).');
  const requestApprovalChannel = input.requestApprovalChannel ?? (requester ? existing?.requestApprovalChannel : '') ?? '';
  if (requestApprovalChannel !== '' && !CHANNELS.includes(requestApprovalChannel)) throw error(400, 'Choose a valid requester approval method.');
  if (requestApprovalChannel && (!requester || authType === 'email')) throw error(400, 'Only a requester can select an approval workflow.');
  if (requestApprovalChannel === 'ticket' && !require('./tickets.cjs').apiReady()) throw error(409, 'Configure the ticket API first.');
  const user = {id, sapUserId, requestApprovalChannel, name: verified.name || name, authType, emailOnly: authType === 'email', approvalChannel,
    ...(Object.keys(landscapeSapUsers).length ? {landscapeSapUsers} : {}), ...(Object.keys(landscapeChannels).length ? {landscapeChannels} : {}),
    ...verified, ...(existing?.ssoLink ? {ssoLink: existing.ssoLink} : {}), ...(ticketLogin ? {ticketLogin} : {}), email, requestedEnabled: input.enabled, enabled, permissions, admin: input.admin,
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
  const eligible = state.users.filter(user => enrollment(user)?.ssoIssuer === provider.issuer &&
    (user.authType === 'local' ? user.enabled : user.requestedEnabled));
  const bound = state.users.filter(user => enrollment(user)?.ssoIssuer === provider.issuer && enrollment(user).subject === claims.sub);
  if (bound.length) return bound.length === 1 && eligible.includes(bound[0]) ? bound[0] : null;
  const matches = eligible.filter(user => {
    const identity = enrollment(user);
    if (identity.subject) return false;
    const correctTenant = typeof claims.tid === 'string' && claims.tid.toLowerCase() === identity.directoryTenant;
    if (identity.verification === 'directory-verified') return correctTenant && claims.oid === identity.directoryObjectId;
    if (identity.verification !== 'pending-sso') return false;
    if (identity.ssoType === 'entra') return correctTenant && typeof claims.oid === 'string' && typeof claims.preferred_username === 'string' && claims.preferred_username.toLowerCase() === identity.login;
    return claims.email_verified === true && typeof claims.email === 'string' && claims.email.toLowerCase() === identity.login;
  });
  if (matches.length !== 1) return null;
  const [user] = matches;
  const identity = enrollment(user);
  identity.subject = claims.sub;
  identity.verification = 'sso-verified';
  if (user.authType === 'local') { write(accessFile, state); return user; }
  user.enabled = user.requestedEnabled;
  if (typeof claims.name === 'string' && claims.name.length <= 80) user.name = claims.name;
  user.revision = require('node:crypto').randomUUID(); write(accessFile, state); return user;
}
module.exports = {requestWorkflow, initializeAccess, accounts, addressOk, bootstrapRequired, permitted, channel, sapUserFor, landscapesOf, CHANNELS, mayApprove, canReview, canSee, configuration, saveUser,
  approvalPolicy, saveApprovalPolicy, emailSettings, resolveSso, linkSso, unlinkSso};
Object.defineProperty(module.exports, 'routeIds', {get: () => landscape.routes.map(route => route.id)});
