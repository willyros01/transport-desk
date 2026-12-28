'use strict';
// People (setup step 2 and the People menu): one line per person.
//   With company sign-in (SSO): the company login (email) mapped to an SAP user.
//   Without it: the user ID IS the SAP login name; TD emails the new person a one-time link to set their own password.
// Roles: Requester (needs an SAP user), Mover (imports approved transports), Approver, Administrator.
// Approvers are "Email only" (no TD account, decide by email reply) or "Email + TD account" with one channel switch:
// Email (approval emails, no approvals in TD) or In TD (My Approvals, no emails at all). Never both.
const {error, landscape} = require('./model.cjs');
const access = require('./access.cjs');
const identities = require('./identities.cjs');
const links = require('./password-links.cjs');
const plain = require('./plain.cjs');
const ssoSettings = () => require('./sso-config.cjs').settings();
const ROLES = ['requester', 'approver-email', 'approver-ticket', 'approver-td', 'mover', 'admin'];
// 0.5.7: "Approver · ticket" approves only in the linked Jira issue or ServiceNow change (no TD account needed).
const ticketRules = () => require('./ticket-approvals.cjs');
const text = value => typeof value === 'string' ? value.trim() : '';
const idFrom = value => String(value || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 30) || 'person';
const isApprover = user => Object.values(user.permissions || {}).flat().some(value => !['request', 'import'].includes(value));

const registry = () => require('./landscapes.cjs');
const landscapeIdOf = route => route.landscapeId || registry().firstId();

function createPeople({commission, mail, publicOrigin}) {
  const routes = () => landscape.routes.filter(route => commission.routeEnabled(route.id));
  // 0.5.7: roles are set per landscape. `landscapeId` limits a grant to that landscape's routes; without it every
  // enabled route gets the role (one landscape: exactly 0.5.6.5).
  const routesOf = landscapeId => routes().filter(route => !landscapeId || landscapeIdOf(route) === landscapeId);
  // Every enabled route: what this role adds to a person's permissions.
  function grant(permissions = {}, role, landscapeId) {
    const out = {...permissions};
    for (const route of routesOf(landscapeId)) {
      const values = new Set(out[route.id] || []);
      if (role === 'requester') values.add('request');
      if (role === 'mover') values.add('import');
      if (role.startsWith('approver')) for (const value of route.approvalRoles || route.approvers) values.add(value);
      out[route.id] = [...values];
    }
    return out;
  }
  function freeId(base, same) {
    for (let n = 1; n < 100; n++) {
      const id = n === 1 ? base : base + '-' + n, existing = access.accounts().find(user => user.id === id);
      if (!existing || same(existing)) return id;
    }
    throw error(409, 'Too many people with this name.');
  }
  // Saves a person from their current record plus changes (saveUser checks every rule again).
  function update(user, changes, actor) {
    return access.saveUser({id: user.id, name: user.name, email: user.email, authType: user.authType, login: user.login || '', sapUserId: user.sapUserId || '',
      enabled: user.requestedEnabled ?? user.enabled, admin: user.admin === true, permissions: user.permissions || {}, approvalChannel: user.approvalChannel,
      landscapeSapUsers: user.landscapeSapUsers || {}, landscapeChannels: user.landscapeChannels || {}, ticketLogin: user.ticketLogin || '', ...changes}, actor);
  }
  // A link for a person who already has a password is a reset: the old password works until the link is used.
  function sendLink(user, reset = false) {
    const link = links.issue(user.id);
    mail.queueDirect({key: 'password-link:' + link.token, to: [user.email], audience: 'Set-password link', deviceCertificate: true, subject: reset ? 'Transport Desk: reset your password' : 'Transport Desk: set your password',
      text: 'Hello ' + user.name + ',\n\n' + (reset ? 'Your administrator sent you a link to choose a new Transport Desk password.' : 'You have a Transport Desk account.') + ' Your user ID is ' + user.id + ' (your SAP login name).\n\n' +
        'Set your password with this link. It works once and expires on ' + plain.when(link.expiresAt) + ':\n' + publicOrigin + '/?set-password=' + link.token +
        '\n\nAfterwards you sign in at ' + publicOrigin + ' with your user ID and your password.'});
  }
  // Company sign-in (0.5.7): a short welcome with TD's address when the person is added (their first email).
  function sendWelcome(user) {
    mail.queueDirect({key: 'welcome:' + user.id + ':' + (user.login || user.email), to: [user.email], audience: 'Welcome', deviceCertificate: true,
      subject: 'Transport Desk: your access', text: 'Hello ' + user.name + ',\n\nYou have a Transport Desk account. Open ' + publicOrigin +
        ' and tap the company sign-in button. Sign in with your company login ' + (user.login || user.email) + '; there is no separate TD password.'});
  }
  const settled = result => { commission.watch(); mail.tick(); return result; };

  /** Who the person is, from the add row: {role, login, sapUser, email}. */
  function identity(input, role) {
    const provider = ssoSettings();
    if (role === 'approver-email' || role === 'approver-ticket') {
      const email = text(input.email || input.login).toLowerCase();
      if (!access.addressOk(email)) throw error(400, 'Enter the approver\'s email address (for example name@company.com).');
      return {authType: 'email', email, id: freeId(idFrom(email.split('@')[0]), user => user.authType === 'email' && user.email.toLowerCase() === email), name: plain.nameFrom(email.split('@')[0])};
    }
    if (provider.configured) {
      const login = text(input.login).toLowerCase();
      if (!access.addressOk(login)) throw error(400, 'Enter the company login (for example name@company.com).');
      const existing = access.accounts().find(user => (user.authType === 'sso' && user.ssoIssuer === provider.issuer && user.login === login) ||
        (user.ssoLink && user.ssoLink.ssoIssuer === provider.issuer && user.ssoLink.login === login));
      const email = text(input.email) || existing?.email || login;
      if (!access.addressOk(email)) throw error(400, 'Enter a valid notification email or leave it blank.');
      return {authType: existing?.authType || 'sso', login, email, sapUserId: existing?.ssoLink ? existing.sapUserId : text(input.sapUser).toUpperCase(), name: plain.nameFrom(login.split('@')[0]),
        id: existing?.id || freeId(idFrom(login.split('@')[0]), () => false)};
    }
    const id = text(input.login).toUpperCase(), email = text(input.email);
    if (!/^[A-Z0-9_-]{1,12}$/.test(id)) throw error(400, 'Enter the SAP login name (up to 12 letters, digits, _ or -). It becomes the user ID.');
    if (!access.addressOk(email)) throw error(400, 'Enter the email address of ' + id + ' (for example name@company.com).');
    return {authType: 'local', id, email, sapUserId: id, name: plain.nameFrom(id)};
  }
  const configuredMode = () => ssoSettings().configured ? 'sso' : 'local';
  async function add(input, actor, mode = configuredMode()) {
    const role = input.role;
    if (!ROLES.includes(role)) throw error(400, 'Choose a role.');
    // With several landscapes a role is given in one landscape (default: the first landscape).
    const landscapeId = registry().several() ? registry().get(typeof input.landscapeId === 'string' && input.landscapeId ? input.landscapeId : undefined).id : undefined;
    if (!routesOf(landscapeId).length && role !== 'admin') throw error(409, 'Confirm the transport routes on "Connect to SAP" first.');
    const who = identity(input, role);
    if (role === 'requester' && !who.sapUserId) throw error(400, 'Enter the SAP user of the requester: TD lists only the transports this SAP user created.');
    const users = access.accounts();
    const existing = users.find(user => user.id === who.id);
    if (role === 'approver-ticket') ticketRules().assertTicketChannel(grant(existing?.permissions, role));
    if (users.some(user => user.id !== who.id && (user.enabled || user.requestedEnabled) &&
        user.email.toLowerCase() === who.email.toLowerCase()))
      throw error(409, 'That email belongs to an existing person. Open their Actions to edit their profile or approval method.');
    if (existing && existing.authType !== who.authType) throw error(409, who.id + ' already exists with another sign-in. Use another login.');
    const landscapeChannels = {...(existing?.landscapeChannels || {})};
    let approvalChannel = role === 'approver-td' && !(existing && isApprover(existing)) ? 'email' : existing?.approvalChannel;
    if (landscapeId && !registry().isFirst(landscapeId) && role.startsWith('approver') && existing && isApprover(existing)) {
      // Already an approver elsewhere: the channel of this landscape is chosen on its own (email, as for a new approver).
      approvalChannel = existing.approvalChannel;
      if (!isApproverIn(existing, landscapeId)) landscapeChannels[landscapeId] = 'email';
    }
    // The person's SAP user in a landscape other than the first can differ from their main SAP user.
    const landscapeSapUsers = {...(existing?.landscapeSapUsers || {})};
    if (landscapeId && !registry().isFirst(landscapeId) && text(input.landscapeSapUser)) landscapeSapUsers[landscapeId] = text(input.landscapeSapUser).toUpperCase();
    const user = await access.saveUser({...who, name: existing?.name || who.name, sapUserId: who.sapUserId || existing?.sapUserId || '', enabled: true,
      admin: existing?.admin === true || role === 'admin', permissions: role === 'admin' ? existing?.permissions || {} : grant(existing?.permissions, role, landscapeId),
      approvalChannel: role === 'approver-ticket' && (!landscapeId || registry().isFirst(landscapeId)) ? 'ticket' : approvalChannel,
      landscapeChannels: role === 'approver-ticket' && landscapeId && !registry().isFirst(landscapeId) ? {...landscapeChannels, [landscapeId]: 'ticket'} : landscapeChannels,
      landscapeSapUsers, invite: true}, actor);
    const invitationQueued = user.authType === 'local' && !existing?.enabled && !identities.hasPassword(user.id);
    if (invitationQueued) sendLink(user);
    if (user.authType === 'sso' && !existing) sendWelcome(user);
    return settled({added: user.id, invitationQueued, ...list(actor, mode)});
  }
  async function extend(input, actor, mode = configuredMode()) {
    const target = person(input.id);
    if (!actor.admin || !list(actor, mode).missingRoutes.includes(target.id)) throw error(409, 'Refresh People and check the assigned roles.');
    let permissions = target.permissions;
    // Only within the landscapes where the person already has the role.
    for (const id of landscapeIds()) {
      const values = routesOf(id).flatMap(route => permissions[route.id] || []);
      if (values.includes('request')) permissions = grant(permissions, 'requester', id);
      if (values.some(value => !['request', 'import'].includes(value))) permissions = grant(permissions, 'approver-td', id);
    }
    await update(target, {permissions}, actor);
    return settled({...list(actor, mode), added:target.id});
  }
  function person(id) {
    const user = access.accounts().find(item => item.id === id);
    if (!user) throw error(404, 'That person no longer exists.');
    return user;
  }
  async function setChannel({id, channel, landscapeId}, actor, mode = configuredMode()) {
    const user = person(id);
    if (!access.CHANNELS.includes(channel)) throw error(400, 'Choose Email, In TD or Ticket.');
    if (landscapeId && !registry().isFirst(landscapeId)) {
      registry().get(landscapeId);
      if (!isApproverIn(user, landscapeId)) throw error(409, user.name + ' is no approver in ' + registry().nameOf(landscapeId) + '.');
      if (user.authType === 'email' && channel === 'td') throw error(409, user.name + ' has no TD account as approver.');
      if (channel === 'ticket') ticketRules().assertTicketChannel(user.permissions);
      await update(user, {landscapeChannels: {...(user.landscapeChannels || {}), [landscapeId]: channel}}, actor);
      return settled(list(actor, mode));
    }
    if (!isApprover(user)) throw error(409, user.name + ' is not an approver.');
    if (user.authType === 'email' && channel === 'td') throw error(409, user.name + ' has no TD account as approver.');
    if (channel === 'ticket') ticketRules().assertTicketChannel(user.permissions);
    await update(user, {approvalChannel: channel}, actor);
    return settled(list(actor, mode));
  }
  // Roles of one person in one landscape: Requester, Approver (with its channel), Mover, or nothing; optional SAP user.
  async function setLandscapeRoles(input, actor, mode = configuredMode()) {
    const user = person(input.id), landscapeId = registry().get(input.landscapeId).id, first = registry().isFirst(landscapeId);
    const roles = Array.isArray(input.roles) ? input.roles : null;
    const allowed = user.authType === 'email' ? ['Approver'] : ['Requester', 'Approver', 'Mover'];
    if (!roles || roles.some(role => !allowed.includes(role))) throw error(400, 'Select valid roles for this landscape.');
    if (!routesOf(landscapeId).length && roles.length) throw error(409, 'Confirm the transport routes of ' + registry().nameOf(landscapeId) + ' first.');
    const permissions = {...user.permissions};
    for (const route of landscape.routes.filter(route => landscapeIdOf(route) === landscapeId)) delete permissions[route.id];
    let next = permissions;
    if (roles.includes('Requester')) next = grant(next, 'requester', landscapeId);
    if (roles.includes('Approver')) next = grant(next, 'approver-td', landscapeId);
    if (roles.includes('Mover')) next = grant(next, 'mover', landscapeId);
    const changes = {permissions: next};
    if (input.channel !== undefined && roles.includes('Approver') && user.authType !== 'email') {
      if (!access.CHANNELS.includes(input.channel)) throw error(400, 'Choose Email or In TD.');
      if (first) changes.approvalChannel = input.channel;
      else changes.landscapeChannels = {...(user.landscapeChannels || {}), [landscapeId]: input.channel};
    } else if (!first && roles.includes('Approver') && !isApproverIn(user, landscapeId) && user.authType !== 'email')
      changes.landscapeChannels = {...(user.landscapeChannels || {}), [landscapeId]: 'email'};
    if (!first && input.sapUserId !== undefined) {
      const value = text(input.sapUserId).toUpperCase(), others = {...(user.landscapeSapUsers || {})};
      if (value) others[landscapeId] = value; else delete others[landscapeId];
      changes.landscapeSapUsers = others;
    }
    await update(user, changes, actor);
    return settled(list(actor, mode));
  }
  async function remove({id}, actor, mode = configuredMode()) {
    if (id === actor.id) throw error(409, 'You cannot remove yourself.');
    await update(person(id), {enabled: false}, actor);
    return settled(list(actor, mode));
  }
  function resend({id}, actor, mode = configuredMode()) {
    const user = person(id);
    if (user.authType !== 'local') throw error(409, user.name + ' signs in with company sign-in or by email; there is no TD password to set.');
    sendLink(user, identities.hasPassword(user.id));
    return settled(list(actor, mode));
  }
  const landscapeIds = () => registry().list().map(item => item.id);
  const isApproverIn = (user, landscapeId) => landscape.routes.some(route => landscapeIdOf(route) === landscapeId && (user.permissions?.[route.id] || []).some(value => !['request', 'import'].includes(value)));
  // Short role tags per landscape: "ERP: Requester", "BW: Approver (email)", "BW: Mover".
  function landscapeRoles(user) {
    return registry().list().map(item => {
      const values = landscape.routes.filter(route => landscapeIdOf(route) === item.id).flatMap(route => user.permissions?.[route.id] || []);
      const roles = [values.includes('request') && 'Requester', values.some(value => !['request', 'import'].includes(value)) && 'Approver', values.includes('import') && 'Mover'].filter(Boolean);
      const channel = access.channel(user, item.id);
      return {landscapeId: item.id, name: item.name, roles, channel, sapUserId: access.sapUserFor(user, item.id), ownSapUser: Boolean(user.landscapeSapUsers?.[item.id]),
        tags: roles.map(role => item.name + ': ' + role + (role === 'Approver' ? ' (' + (channel === 'td' ? 'in TD' : channel) + ')' : ''))};
    });
  }
  const roleNames = user => {
    const values = Object.values(user.permissions || {}).flat();
    return [user.admin && 'Administrator', values.includes('request') && 'Requester',
      isApprover(user) && 'Approver', values.includes('import') && 'Mover'].filter(Boolean);
  };
  async function editProfile(input, actor, mode) {
    const user = person(input.id);
    const selected = input.roles;
    const allowed = user.authType === 'email' ? ['Approver'] : ['Administrator', 'Requester', 'Approver', 'Mover'];
    if (!Array.isArray(selected) || !selected.length || selected.some(role => !allowed.includes(role)))
      throw error(400, 'Select valid roles for this person.');
    // 0.5.7: an administrator may change any person's email, also their own and also one that came from the
    // company login (and set it back). Only removing one's own administrator role needs another administrator.
    if (user.id === actor.id && !selected.includes('Administrator'))
      throw error(409, 'Ask another administrator to remove your own administrator role.');
    const email = text(input.email);
    if (!access.addressOk(email)) throw error(400, 'Enter a valid email address (for example name@company.com).');
    const rolesToGrant = {Requester:'requester', Approver:'approver-td', Mover:'mover'};
    const previous = roleNames(user);
    // With several landscapes, a role added here is given in the first landscape; per-landscape roles are set in
    // the person's landscape rows (setLandscapeRoles).
    let permissions = Object.fromEntries(Object.entries(user.permissions).map(([route, values]) => [route,
      values.filter(value => selected.includes(value === 'request' ? 'Requester' : value === 'import' ? 'Mover' : 'Approver'))]));
    for (const role of selected) {
      if (rolesToGrant[role] && !previous.includes(role)) permissions = grant(permissions, rolesToGrant[role], registry().several() ? registry().firstId() : undefined);
    }
    await update(user, {email, sapUserId:text(input.sapUserId), admin:selected.includes('Administrator'), permissions,
      requestApprovalChannel:selected.includes('Requester') ? input.requestApprovalChannel ?? user.requestApprovalChannel ?? '' : '',
      ...(typeof input.ticketLogin === 'string' ? {ticketLogin: text(input.ticketLogin)} : {})}, actor);
    return settled(list(actor, mode));
  }
  async function restore({id}, actor, mode) {
    const user = person(id);
    if (user.enabled || user.requestedEnabled) throw error(409, 'That person is already active or awaiting sign-in.');
    await update(user, {enabled:true}, actor);
    return settled(list(actor, mode));
  }
  function unlinkSso({id}, actor, mode) {
    access.unlinkSso(id, actor);
    return settled(list(actor, mode));
  }
  async function linkSso(input, actor, mode = configuredMode()) {
    const linked = await access.linkSso(input, actor);
    return {...list(actor, mode), linked: linked.id, awaitingSignIn: linked.ssoLink.verification === 'pending-sso'};
  }
  function list(actor, mode = configuredMode()) {
    const settings = ssoSettings();
    let host = '';
    try { host = new URL(settings.issuer).host; } catch {}
    const users = access.accounts();
    const people = users.filter(user => (user.enabled || user.requestedEnabled) &&
      (user.authType === 'email' || (mode === 'sso'
        ? (user.authType === 'sso' && user.ssoIssuer === settings.issuer) || (user.ssoLink && user.ssoLink.ssoIssuer === settings.issuer)
        : user.authType === 'local'))).map(user => {
      const perLandscape = landscapeRoles(user);
      return {id: user.id, name: user.name, email: user.email, login: mode === 'sso' ? user.ssoLink?.login || user.login || '' : '', authType: user.authType, sapUserId: user.sapUserId || '', self: user.id === actor?.id,
        requestApprovalChannel: user.requestApprovalChannel || '', roles: roleNames(user), linkedSso: Boolean(user.ssoLink),
        ...(registry().several() ? {landscapes: perLandscape, tags: [...(user.admin ? ['Administrator'] : []), ...perLandscape.flatMap(item => item.tags)]} : {}),
        channel: access.channel(user), ticketLogin: user.ticketLogin || '', pendingSignIn: mode === 'sso' && (user.ssoLink ? !user.ssoLink.subject : user.authType === 'sso' && !user.enabled),
        passwordSet: user.authType !== 'local' || identities.hasPassword(user.id), linkPending: links.pending(user.id)};
    });
    const linkable = mode === 'sso' ? users.filter(user => user.authType === 'local' && user.enabled && !user.ssoLink)
      .map(user => user.id).sort((a,b) => a.localeCompare(b)) : [];
    const removed = users.filter(user => !user.enabled && !user.requestedEnabled)
      .map(user => ({id:user.id, name:user.name, email:user.email, linkedSso:Boolean(user.ssoLink)}));
    return {mode, linkable, removed, sso: {configured: settings.configured, managed: settings.managed, type: settings.type, issuer: settings.issuer || '', tenant: settings.tenant || '', clientId: settings.clientId || '',
      prdAcr: settings.prdAcr || '', provider: plain.signInProvider(settings.issuer) || 'Company sign-in', host, button: plain.signInLabel(settings.issuer),
      ...(({ca, caMissing}) => ({ca, caMissing}))(require('./sso-config.cjs').publicSettings())},
    missingRoutes: people.filter(person => {
      const user = users.find(u => u.id === person.id);
      // Per landscape: a role the person has in a landscape is missing on one of that landscape's enabled routes.
      return landscapeIds().some(id => {
        const own = routesOf(id).flatMap(route => user.permissions?.[route.id] || []);
        const several = registry().several();
        const requester = several ? own.includes('request') : person.roles.includes('Requester'), approver = several ? own.some(value => !['request', 'import'].includes(value)) : person.roles.includes('Approver');
        return routesOf(id).some(route => {
          const values = user.permissions?.[route.id] || [];
          return (requester && !values.includes('request')) || (approver && route.approvers.some(role => !values.includes(role)));
        });
      });
    }).map(person => person.id),
    people, checks: commission.peopleChecks(), policy: access.approvalPolicy(), ticketChannel: ticketRules().ticketChannelOffered(),
    ...(registry().several() ? {landscapes: registry().list().map(item => ({id: item.id, name: item.name, typeLabel: item.typeLabel, ready: routesOf(item.id).length > 0}))} : {})};
  }
  return {extend, list, add, setChannel, setLandscapeRoles, remove, resend, linkSso, unlinkSso, editProfile, restore};
}
module.exports = {createPeople};
