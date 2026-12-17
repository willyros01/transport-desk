'use strict';
// "Post status to the ticket" (0.5.7 item 10): a short comment (Jira) or work note (ServiceNow) when a request with a
// ticket is approved, released for import (every approval in), rejected, approved by emergency override, imported or
// failed. Notes are kept in a persisted queue: posting never blocks approvals or imports; while the ticket system is
// down they wait, a note the ticket system refuses is retried a few times and then shown to administrators.
const path = require('node:path');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {storeRoot, read, write, snapshot} = require('./model.cjs');
const tickets = require('./tickets.cjs');
const plain = require('./plain.cjs');
const file = path.join(storeRoot, 'ticket-notes.json');
const MAX_TRIES = 5;

function load() { return fs.existsSync(file) ? read(file) : []; }
function store(notes) {
  // Keep every unsent note; keep the last 300 sent ones for the record.
  const sent = notes.filter(note => note.status === 'Sent');
  write(file, [...notes.filter(note => note.status !== 'Sent'), ...sent.slice(-300)].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
}

/** The status events of one request, oldest first: [{event, at, text}]. */
function events(record, attempt) {
  const label = 'Transport Desk: ' + record.transportId + (record.transportDescription ? ' (' + record.transportDescription + ')' : '') + ', ' + plain.routeLabel(record.route) + '.';
  const out = [];
  record.approvals.forEach((entry, index) => out.push({event: 'approved:' + index, at: entry.at,
    text: label + '\n' + (entry.ticket ? 'Approved in this ticket by ' + entry.ticket.login + ' (' + entry.actorName + ')' : 'Approved by ' + entry.actorName) +
      (record.route.approvers.length > 1 ? ' as ' + entry.role : '') + ' at ' + plain.when(entry.at) + '.'}));
  if (record.override) out.push({event: 'emergency', at: record.override.at,
    text: label + '\nEmergency import approved by ' + record.override.actorName + ' with the override token at ' + plain.when(record.override.at) + '. Reason: ' + record.override.reason});
  else if (!record.cancellation && !record.rejection && record.approvals.length === record.route.approvers.length) {
    const at = record.approvals.at(-1)?.at || record.createdAt;
    out.push({event: 'released', at, text: label + '\nReleased for import into ' + record.route.to + ': ' +
      (Date.parse(record.runAt) > Date.parse(at) ? 'imports at the first run on or after ' + plain.when(record.runAt) + '.' : 'imports at the next import run.')});
  }
  if (record.rejection && !record.override) out.push({event: 'rejected', at: record.rejection.at,
    text: label + '\nRejected ' + (record.rejection.ticket ? 'in this ticket by ' + record.rejection.ticket.login + ' (' + record.rejection.actorName + ')' : 'by ' + record.rejection.actorName) + '. Reason: ' + record.rejection.reason + '\nNothing will be imported.'});
  if (attempt) out.push({event: attempt.code >= 8 ? 'failed' : 'imported', at: attempt.at,
    text: label + '\n' + (attempt.code >= 8 ? 'Import into ' + record.route.to + ' failed (' + plain.codeMeaning(attempt.code) + ').' : plain.resultText({...attempt, to: record.route.to}) + '.') + ' ' + plain.when(attempt.at)});
  return out;
}

function createTicketNotes({health}) {
  let running = false;
  /** Queue the notes of every request with a ticket (only events after Post status was switched on). */
  function reconcile() {
    const value = tickets.settings();
    if (!value.postStatus || !tickets.apiReady(value)) return;
    const since = Date.parse(value.postStatusSince || 0) || 0, state = snapshot(), notes = load(), known = new Set(notes.map(note => note.id));
    const attempts = new Map(state.attempts.map(item => [item.requestId, item]));
    let added = false;
    for (const record of state.requests) {
      if (!record.ticket) continue;
      for (const item of events(record, attempts.get(record.id))) {
        if (Date.parse(item.at) < since - 1000) continue;
        const id = createHash('sha256').update(JSON.stringify([record.id, item.event])).digest('hex');
        if (known.has(id)) continue;
        notes.push({id, requestId: record.id, transportId: record.transportId, ticket: record.ticket, event: item.event.split(':')[0], text: item.text,
          createdAt: new Date().toISOString(), status: 'Queued', attempts: 0}); known.add(id); added = true;
      }
    }
    if (added) store(notes);
  }
  /** Post what is due. Returns the number of calls made; stops at the first sign the ticket system is down. */
  async function deliver({force = false} = {}) {
    if (running || !tickets.apiReady()) return 0;
    running = true;
    let calls = 0;
    try {
      const value = tickets.settings(), clock = tickets.now();
      for (const note of load().filter(item => ['Queued', 'Waiting', 'Retry'].includes(item.status) && (force || !(item.nextAttempt > clock)))) {
        calls++;
        const update = changes => { const all = load(), at = all.findIndex(item => item.id === note.id); if (at >= 0) { all[at] = {...all[at], ...changes}; store(all); } };
        try {
          await tickets.postNote(note.ticket, note.text, value);
          health.success();
          update({status: 'Sent', sentAt: new Date().toISOString(), lastError: null});
        } catch (problem) {
          if (problem.outage) { health.failure(problem); update({status: 'Waiting', lastError: problem.message}); break; }
          health.success();
          const tries = (note.attempts || 0) + 1;
          update({attempts: tries, status: tries >= MAX_TRIES ? 'Failed' : 'Retry', lastError: problem.message, nextAttempt: tickets.now() + Math.min(30, 2 ** tries) * 60_000});
          console.error('A ticket status note for ' + note.transportId + ' was not posted: ' + problem.message);
        }
      }
    } finally { running = false; }
    return calls;
  }
  function summary() {
    const notes = load();
    return {waiting: notes.filter(note => ['Queued', 'Waiting', 'Retry'].includes(note.status)).length,
      failed: notes.filter(note => note.status === 'Failed').map(note => ({transportId: note.transportId, ticket: note.ticket, event: note.event, error: note.lastError})).slice(-10),
      sent: notes.filter(note => note.status === 'Sent').length};
  }
  /** Administrators retry refused notes. */
  function retryFailed() { const notes = load(); for (const note of notes) if (note.status === 'Failed') Object.assign(note, {status: 'Retry', attempts: 0, nextAttempt: 0}); store(notes); }
  return {reconcile, deliver, summary, retryFailed, notes: load};
}
module.exports = {createTicketNotes, events};
