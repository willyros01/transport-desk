'use strict';
// Ticket outage alert (0.5.7 item 10). Only when a ticket system is enabled with API credentials and something uses
// them (Post status, or approvers who approve in the ticket): a links-only setup makes no calls at all.
// Every check either uses the normal calls or, when idle, the light Test connection call. When the ticket system has
// not answered once (timeouts, refused, 5xx, certificate or sign-in errors) for the alert time, ALL administrators get
// ONE email; when it answers again, ONE "back up" email. A short outage sends nothing. Never pauses operations.
const fs = require('node:fs');
const path = require('node:path');
const {storeRoot, read, write} = require('./model.cjs');
const tickets = require('./tickets.cjs');
const plain = require('./plain.cjs');
const file = path.join(storeRoot, 'ticket-health.json');
const eventsFile = path.join(storeRoot, 'ticket-events.json');

function duration(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return minutes + (minutes === 1 ? ' minute' : ' minutes');
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours + (hours === 1 ? ' hour' : ' hours') + (rest ? ' ' + rest + (rest === 1 ? ' minute' : ' minutes') : '');
}
/** Ticket history (outages, alerts, recoveries) shown under Setup > Ticket system. */
function record(text) {
  const rows = fs.existsSync(eventsFile) ? read(eventsFile) : [];
  rows.push({at: new Date(tickets.now()).toISOString(), text});
  write(eventsFile, rows.slice(-100));
}
const history = () => (fs.existsSync(eventsFile) ? read(eventsFile) : []).slice(-20).reverse().map(row => ({...row, atText: plain.when(row.at)}));

function createTicketHealth({mail, affected}) {
  const load = () => fs.existsSync(file) ? read(file) : {downSince: null, lastError: null, lastSuccessAt: null, alertedAt: null};
  const save = state => write(file, state);
  // Within one check cycle: did any call succeed, and the last failure.
  let cycle = {success: false, failure: null};
  function success() { cycle.success = true; }
  function failure(problem) { if (problem?.outage) cycle.failure = problem; }
  function begin() { cycle = {success: false, failure: null}; }
  const target = () => { const value = tickets.settings(); return tickets.name(value) + ' at ' + (tickets.apiOrigin(value) || value.link); };
  /** Evaluate the cycle: start, keep or end an outage, and send the one alert / one back-up email. */
  function finish() {
    const state = load(), clock = tickets.now(), value = tickets.settings();
    if (cycle.success) {
      if (state.downSince) {
        const lasted = clock - Date.parse(state.downSince);
        if (state.alertedAt) {
          const what = affected();
          mail.notifyAdmins({key: 'ticket-up:' + state.downSince, subject: 'Transport Desk: ' + tickets.name(value) + ' answers again',
            text: target() + ' answers again after ' + duration(lasted) + ' (down since ' + plain.when(state.downSince) + ', TD Server time).\n\n' +
              'TD now posts the waiting status notes (' + what.notes + ') and reads the waiting ticket approvals (' + what.approvals + ').'});
          record(tickets.name(value) + ' answers again after ' + duration(lasted) + '. Administrators were emailed.');
        } else record(tickets.name(value) + ' did not answer for ' + duration(lasted) + ' and answers again (shorter than the alert time, no email).');
      }
      save({downSince: null, lastError: null, lastSuccessAt: new Date(clock).toISOString(), alertedAt: null});
      return {up: true, recovered: Boolean(state.downSince)};
    }
    if (!cycle.failure) return {up: !state.downSince};
    const next = {...state, lastError: cycle.failure.message, lastErrorAt: new Date(clock).toISOString()};
    if (!next.downSince) { next.downSince = new Date(clock).toISOString(); record(tickets.name(value) + ' does not answer: ' + cycle.failure.message); }
    if (!next.alertedAt && clock - Date.parse(next.downSince) >= value.alertMinutes * 60_000) {
      const what = affected();
      const sent = mail.notifyAdmins({key: 'ticket-down:' + next.downSince, subject: 'Transport Desk: ' + tickets.name(value) + ' is not answering',
        text: 'TD cannot use ' + target() + ' since ' + plain.when(next.downSince) + ' (TD Server time).\n\nLast error: ' + cycle.failure.message + '\n\n' +
          'What is affected:\n- Status notes waiting to be posted to tickets: ' + what.notes + '\n- Approvals waiting for a decision in the ticket: ' + what.approvals +
          ' (nothing is approved automatically)\n\nImports and all other approvals continue. TD keeps checking every minute and emails you once when ' + tickets.name(value) + ' answers again.'});
      next.alertedAt = new Date(clock).toISOString();
      record('Administrators were emailed: ' + tickets.name(value) + ' has not answered for ' + duration(clock - Date.parse(next.downSince)) + ' (' + sent.recipients.length + ' recipients).');
    }
    save(next);
    return {up: false};
  }
  /** Ticket system switched off or credentials removed: no checks, no alerts, nothing pending. */
  function reset() { const state = load(); if (state.downSince || state.lastError) save({downSince: null, lastError: null, lastSuccessAt: state.lastSuccessAt || null, alertedAt: null}); }
  function status() {
    const state = load();
    return {...state, down: Boolean(state.downSince), downSinceText: state.downSince ? plain.when(state.downSince) : '',
      banner: state.downSince ? tickets.name() + ' is not answering since ' + plain.when(state.downSince) + '. Status notes and ticket approvals wait; imports and other approvals continue. Last error: ' + state.lastError : ''};
  }
  return {begin, success, failure, finish, reset, status, history};
}
module.exports = {createTicketHealth, history, record, duration};
