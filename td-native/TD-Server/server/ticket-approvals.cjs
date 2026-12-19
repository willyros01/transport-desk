'use strict';
// Approve from the ticket (0.5.7 item 20). An approver's channel is Email, In TD or Ticket, never more than one.
// With Ticket, TD sends no approval emails, shows no Approve/Reject buttons and refuses email replies, batch replies
// and TD buttons from that person; the decision is read from the linked ticket with the documented APIs:
//   ServiceNow: sysapproval_approver records of the change (approver.user_name, state approved/rejected, sys_updated_on)
//   Jira: the issue changelog (author.emailAddress / accountId moving the status to the admin's approved / rejected status)
// A decision counts only when the mapped person made it AFTER the TD request was created. Nothing is ever approved
// automatically: when the ticket system cannot be read, these approvals wait and everything else continues.
const {landscape, error, requests, decide, annotate} = require('./model.cjs');
const access = require('./access.cjs');
const tickets = require('./tickets.cjs');
const plain = require('./plain.cjs');
const policy = () => require('./policy.cjs');

const isApproverRole = value => !['request', 'import'].includes(value);
/** Ticket is offered only when a ticket system with API credentials is set up. */
function ticketChannelOffered() { return tickets.apiReady(); }
/** Production routes whose approvals need a fresh TD MFA: a ticket approval cannot prove it. */
function mfaRoutes(permissions = {}) {
  if (!access.approvalPolicy().requirePrdMfa) return [];
  return landscape.routes.filter(route => policy().isProductionRoute(route) && (permissions[route.id] || []).some(isApproverRole));
}
function assertTicketChannel(permissions) {
  if (!tickets.apiReady()) throw error(409, 'Set up a ticket system with an API account under Setup > More settings > Ticket system first.');
  const blocked = mfaRoutes(permissions);
  if (blocked.length) throw error(409, 'Production approvals need a fresh company sign-in (MFA), which a ticket approval cannot prove (' +
    blocked.map(plain.routeLabel).join(', ') + '). Turn that rule off under Setup > More settings first, or keep this approver on In TD.');
}
const ticketApprovers = (users = access.accounts()) => users.filter(user => (user.enabled || user.requestedEnabled) && (access.channel(user) === 'ticket' || Object.values(user.landscapeChannels || {}).includes('ticket')));
/** Refuse to turn the MFA rule on while ticket approvers approve production routes. */
function assertPolicy(input) {
  if (input.requirePrdMfa !== true) return;
  const blocked = ticketApprovers().filter(user => landscape.routes.some(route => policy().isProductionRoute(route) && access.channel(user, route) === 'ticket' && (user.permissions?.[route.id] || []).some(isApproverRole)));
  if (blocked.length) throw error(409, 'These approvers approve production in the ticket, which cannot prove a fresh MFA: ' + blocked.map(user => user.name).join(', ') + '. Switch them to In TD first.');
}
/** Refuse to remove the ticket API while people approve in the ticket. */
function assertSettings(next) {
  const people = ticketApprovers();
  if (!people.length) return;
  if (!['jira', 'servicenow'].includes(next.system) || !next.secretWillExist) throw error(409, 'These approvers approve in the ticket: ' + people.map(user => user.name).join(', ') + '. Switch them to Email or In TD in People first.');
}
/** The routes whose requests must carry a ticket: an approver of that route approves in the ticket. */
function routesNeedingTicket() {
  const people = ticketApprovers().filter(user => user.enabled !== false || user.requestedEnabled);
  return landscape.routes.filter(route => people.some(user => access.channel(user, route) === 'ticket' && route.approvers.some(role => user.permissions?.[route.id]?.includes(role)))).map(route => route.id);
}
// Record what the last check saw, writing the request only when that changed.
function note(record, value) {
  const {checkedAt, ...rest} = record.ticketCheck || {};
  if (JSON.stringify(rest) === JSON.stringify(value)) return;
  annotate(record.id, {ticketCheck: {checkedAt: new Date(tickets.now()).toISOString(), ...value}});
}
const matches = (user, decision) => {
  // 0.5.7.3: without a Ticket login, a person is known in the ticket system by their company sign-in email (as with SSO in
  // Jira and ServiceNow), otherwise by their TD email. ServiceNow approvals match by user name or by email.
  const login = String(user.ticketLogin || user.login || user.ssoLink?.login || user.email || '').toLowerCase();
  return Boolean(login) && (decision.login === login || (decision.email && decision.email === login) || (decision.accountId && decision.accountId.toLowerCase() === login));
};

function createTicketApprovals({mail, isOperational, health}) {
  /** Requests waiting for a ticket approver right now: [{record, role, approvers}]. */
  function waiting(all = requests(), users = access.accounts()) {
    return all.filter(record => record.ticket && !record.cancellation && !record.override && !record.rejection && record.approvals.length < record.route.approvers.length)
      .map(record => ({record, role: record.route.approvers[record.approvals.length], approvers: users.filter(user => access.channel(user, record) === 'ticket' && access.mayApprove(user, record))}))
      .filter(item => item.approvers.length);
  }
  /** One check of every linked ticket. Returns how many calls were made. */
  async function check() {
    if (!tickets.apiReady() || !isOperational()) return 0;
    const value = tickets.settings(), cache = new Map();
    let calls = 0, decided = false;
    for (const {record, role, approvers} of waiting()) {
      if (policy().isProductionRoute(record.route) && access.approvalPolicy().requirePrdMfa) {
        note(record, {ignored: [], note: 'Waits: production approvals need a fresh MFA in TD.'});
        continue;
      }
      let found;
      try {
        if (!cache.has(record.ticket)) { calls++; cache.set(record.ticket, await tickets.ticketDecisions(record.ticket, value)); }
        found = cache.get(record.ticket);
        health.success();
      } catch (problem) {
        if (problem.outage) { health.failure(problem); return calls; }   // the ticket system is down: everything waits
        health.success();
        note(record, {ignored: [], error: problem.message});
        continue;
      }
      // Ticket systems keep decision times to the second (ServiceNow sys_updated_on): a decision in the same second
      // as the request counts as after it.
      const after = Math.floor(Date.parse(record.createdAt) / 1000) * 1000 - 1, ignored = [];
      let applied = null;
      for (const item of found.decisions) {
        if (item.at <= after) continue;
        const person = approvers.find(user => matches(user, item));
        const who = item.login || item.accountId || 'someone';
        if (!person) { ignored.push(who + ' ' + item.decision + ' in the ticket ' + plain.when(item.at) + '; not counted (not a TD ticket approver for this step).'); continue; }
        applied = {person, item};
        break;
      }
      if (applied) {
        const {person, item} = applied, at = new Date(item.at).toISOString(), who = item.login || item.accountId;
        const text = (item.decision === 'approved' ? 'Approved' : 'Rejected') + ' in ticket ' + record.ticket + ' by ' + who + ' at ' + plain.when(at);
        try {
          decide(record.id, role, person, item.decision === 'approved' ? 'approve' : 'reject', 'ticket', text, '', {ticket: {number: record.ticket, login: who, at}});
          decided = true;
        } catch (problem) { if (problem.status !== 409) throw problem; }
      }
      if (!applied) note(record, {ignored: ignored.slice(-5), ticketStatus: found.status});
    }
    if (decided) mail.tick();
    return calls;
  }
  return {check, waiting};
}

module.exports = {createTicketApprovals, assertTicketChannel, assertPolicy, assertSettings, ticketChannelOffered, routesNeedingTicket, mfaRoutes, ticketApprovers};
