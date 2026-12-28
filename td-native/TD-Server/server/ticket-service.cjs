'use strict';
// The ticket work of TD Server (0.5.7 items 10 and 20), wired into server.cjs with a few small hooks:
// settings, test connection, status notes, ticket approvals and the outage alert, checked every minute.
const tickets = require('./tickets.cjs');
const access = require('./access.cjs');
const model = require('./model.cjs');
const rules = require('./ticket-approvals.cjs');
const {createTicketNotes} = require('./ticket-notes.cjs');
const {createTicketHealth, history, record} = require('./ticket-alert.cjs');

function createTicketService({mail, isOperational}) {
  let approvals, notes;
  const health = createTicketHealth({mail, affected: () => ({notes: notes.summary().waiting, approvals: approvals.waiting().length})});
  notes = createTicketNotes({health});
  approvals = createTicketApprovals();
  function createTicketApprovals() { return rules.createTicketApprovals({mail, isOperational, health}); }
  /** Calls are made only with API credentials AND something that needs them (Post status or ticket approvers). */
  const inUse = () => { const value = tickets.settings(); return tickets.apiReady(value) && (value.postStatus || rules.ticketApprovers().length > 0); };

  let running = false, lastCycle = 0;
  async function cycle({force = false} = {}) {
    if (running) return;
    if (!inUse()) { health.reset(); return; }
    const period = Number(process.env.TD_TICKET_CHECK_MS) || tickets.settings().checkMinutes * 60_000;
    if (!force && Date.now() - lastCycle < period - 500) return;
    running = true; lastCycle = Date.now();
    try {
      health.begin();
      const wasDown = health.status().down;
      notes.reconcile();
      let calls = await approvals.check();
      calls += await notes.deliver();
      if (!calls) {   // idle: one light Test connection call keeps the outage alert honest
        const result = await tickets.testConnection();
        if (result.ok) health.success(); else if (result.kind !== 'ticket') health.failure(Object.assign(new Error(result.text), {outage: true}));
      }
      const outcome = health.finish();
      if (wasDown && outcome.recovered) { await notes.deliver({force: true}); await approvals.check(); }
    } catch (problem) { console.error('Ticket check failed:', problem.message); }
    finally { running = false; }
  }
  const tick = Number(process.env.TD_TICKET_TICK_MS) || 5000;
  setInterval(() => cycle().catch(() => {}), Math.min(tick, Number(process.env.TD_TICKET_CHECK_MS) || tick)).unref();

  function adminStatus() {
    return {settings: tickets.publicSettings(), health: health.status(), notes: notes.summary(), history: history(),
      inUse: inUse(), ticketApprovers: rules.ticketApprovers().map(user => user.name), waitingApprovals: approvals.waiting().length};
  }
  function save(input, actor) {
    const before = tickets.settings();
    const saved = tickets.save(input, actor, rules.assertSettings);
    if (before.system !== saved.system || before.link !== saved.link || before.postStatus !== saved.postStatus)
      record('Ticket system set to ' + (saved.system === 'none' ? 'None' : saved.systemName + (saved.apiReady ? '' : ' (links only)')) + (saved.postStatus ? ', Post status on' : '') + ' by ' + actor.name + '.');
    if (!inUse()) health.reset();
    mail.tick();
    lastCycle = 0;
    return adminStatus();
  }
  async function test(input) {
    if (!input || !input.system) return tickets.testConnection();
    const merged = {...tickets.settings(), ...Object.fromEntries(['system', 'link', 'account', 'approvedStatus', 'rejectedStatus'].filter(key => typeof input[key] === 'string').map(key => [key, input[key].trim()]))};
    if (typeof input.ca === 'string' && input.ca.trim()) merged.ca = input.ca;
    if (input.removeCa === true) merged.ca = '';
    if (typeof input.secret === 'string' && input.secret) merged.secret = input.secret;
    return tickets.testConnection(merged);
  }
  /** What the request form needs (every signed-in person). */
  function forRequests(user) {
    const value = tickets.settings();
    return {system: value.system, systemName: tickets.name(value), required: value.system !== 'none' && value.required, routesNeedingTicket: user?.requestApprovalChannel === 'ticket' ? model.landscape.routes.filter(route => route.approvers.length).map(route => route.id) :
      user?.requestApprovalChannel ? [] : rules.routesNeedingTicket()};
  }
  /** Check the ticket of a new request: valid, and present when required or when an approver approves in the ticket. */
  function checkRequest(input, routeId, user) {
    const ticket = tickets.cleanTicket(input.ticket), value = tickets.settings();
    if (user?.requestApprovalChannel === 'ticket' && (!tickets.apiReady() || !ticket)) throw model.error(400, 'Enter a ticket number and configure the ticket API for this requester.');
    if (value.system === 'none') return '';
    if (!ticket && value.required) throw model.error(400, 'Enter the ticket number: your administrator made it required.');
    if (!ticket && !user?.requestApprovalChannel && rules.routesNeedingTicket().includes(routeId)) throw model.error(400, 'Enter the ticket number: an approver of this route approves in the ticket.');
    return ticket;
  }
  function changeTicket(input, user) {
    const {record: current} = model.getRequest(input.id);
    const ticket = tickets.cleanTicket(input.ticket), value = tickets.settings();
    if (!ticket && (current.approvalWorkflow?.channel === 'ticket' || (value.system !== 'none' && (value.required || (!current.approvalWorkflow && rules.routesNeedingTicket().includes(current.route.id)))))) throw model.error(400, 'This request needs a ticket number.');
    const saved = model.setTicket(input.id, ticket, user);
    mail.tick();
    return saved;
  }
  /** Approvers who approve in the ticket are refused in TD with a plain answer. */
  function refuseInTd(user, record) {
    if (access.channel(user, record) === 'ticket' && access.mayApprove(user, record))
      throw model.error(403, 'You approve in the ticket' + (record.ticket ? ' ' + record.ticket : '') + ': approve or reject it there. TD reads your decision from the ticket.');
  }
  const banner = user => user?.admin ? health.status().banner : '';
  return {cycle, adminStatus, save, test, forRequests, checkRequest, changeTicket, refuseInTd, banner, retry: () => { notes.retryFailed(); lastCycle = 0; return adminStatus(); },
    link: tickets.link, approvals, notes, health};
}
module.exports = {createTicketService};
