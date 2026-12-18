'use strict';
// Plain words for people: routes, times, return codes and the status of a request through its life.

// 0.5.7: with more than one landscape every route and system is named with its landscape ("BW · BWD/100 → BWQ/200");
// with one landscape nothing changes.
const registry = () => require('./landscapes.cjs');
function landscapeName(where) {
  try {
    if (!registry().several()) return '';
    if (typeof where === 'string' && registry().list().some(item => item.id === where)) return registry().nameOf(where);
    return registry().nameOf(require('./model.cjs').landscapeIdOf(where));
  } catch { return ''; }
}
function systemLabel(target, where = target) { const name = landscapeName(where); return name ? name + ' · ' + target : target; }
function routeLabel(route) {
  if (!route) return '';
  const name = landscapeName(route);
  return (name ? name + ' · ' : '') + route.from + ' → ' + route.to + (route.forceOnly ? ' (forced return)' : '');
}

// Route ids are internal. Show the route as DEV/100 → QAS/200 wherever a person reads it.
function routeName(id, routes = []) {
  const route = routes.find(item => item.id === id);
  return route ? routeLabel(route) : 'a route that no longer exists';
}

const formatter = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'});
function when(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatter.format(date) : '';
}

function codeMeaning(code) {
  if (code === 0) return 'return code 0: success';
  if (code === 4) return 'return code 4: imported with warnings';
  if (code === 8) return 'return code 8: errors, ask SAP Basis to check the import log';
  if (Number.isInteger(code) && code >= 12) return 'return code ' + code + ': the import stopped, ask SAP Basis to check the import log';
  return 'return code ' + code;
}

function resultText(attempt) {
  const to = attempt.landscapeId ? systemLabel(attempt.to, attempt.landscapeId) : systemLabel(attempt.to);
  if (attempt.afterImport?.status === 'failed') return attempt.afterImport.text;
  if (attempt.code === 0) return 'Imported into ' + to + ' (' + codeMeaning(0) + ')';
  if (attempt.code === 4) return 'Imported into ' + to + ' with warnings (return code 4)';
  return 'Failed in ' + to + ' (' + codeMeaning(attempt.code) + ')';
}

function names(list) {
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  return list.slice(0, -1).join(', ') + ' or ' + list.at(-1);
}

const shortTime = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit'});
const shortDate = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short'});
/** "14:30" today, "9 Dec 14:30" otherwise. */
function clock(value, now = Date.now()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const time = shortTime.format(date);
  return new Date(now).toDateString() === date.toDateString() ? time : shortDate.format(date) + ' ' + time;
}

/**
 * The status of one request in SAP words.
 * Returns {status, statusText, statusDetail, statusAt} where status is a short stable key for styling:
 * withdrawn, rejected, imported, warnings, failed, uncertain, importing, waiting, scheduled, due.
 */
// 0.5.7: a request approved with the override token (Emergency import) says "Emergency" in its status.
function requestStatus(record, options = {}) {
  const status = baseStatus(record, options);
  return record.override && !record.cancellation ? {...status, emergency: true, statusText: 'Emergency · ' + status.statusText,
    statusDetail: status.statusDetail + ' Emergency import by ' + record.override.actorName + ' ' + when(record.override.at) + ': ' + record.override.reason} : status;
}
function baseStatus(record, {attempt, operation, approverNames = [], nextRunAt, now = Date.now()} = {}) {
  const to = systemLabel(record.route.to, record);
  // 0.5.7.1: approved, but SAP no longer has the transport in the import queue of its target (and no import of it).
  if (!attempt && record.queueMissing && !record.cancellation) return {status: 'missing', statusText: 'Not in the ' + to + ' import queue', statusAt: record.queueMissing.since,
    statusDetail: 'SAP no longer has ' + record.transportId + ' in the import queue of ' + to + ', and its import log shows no import of it. TD will not import it: ask SAP Basis to check it in STMS. When it is back in the queue, TD offers it again by itself.'};
  if (attempt) {
    const status = attempt.code === 0 ? 'imported' : attempt.code === 4 ? 'warnings' : 'failed';
    if (attempt.afterImport?.status === 'failed') return {status, statusText: 'Failed · Return code ' + attempt.code, statusAt: attempt.at, statusDetail: attempt.afterImport.text + ' TD does not repeat a failed import by itself.', afterImport: attempt.afterImport};
    return {status, statusText: (status === 'failed' ? 'Failed' : status === 'warnings' ? 'Imported with warnings' : 'Imported') + ' · Return code ' + attempt.code, statusAt: attempt.at,
      statusDetail: status === 'failed' ? 'Ask SAP Basis to check the import log of ' + record.transportId + ' in ' + to + '. TD does not repeat a failed import by itself.' :
        'Imported into ' + to + ' ' + when(attempt.at) + ' (' + codeMeaning(attempt.code) + ').'};
  }
  if (record.cancellation) return {status: 'withdrawn', statusText: 'Withdrawn', statusAt: record.cancellation.at,
    statusDetail: 'Withdrawn by ' + record.cancellation.actorName + ': ' + record.cancellation.reason};
  if (record.rejection && !record.override) return {status: 'rejected', statusText: 'Rejected: ' + record.rejection.reason,
    statusAt: record.rejection.at, statusDetail: 'Rejected by ' + record.rejection.actorName + '. Nothing was imported.'};
  if (operation?.status === 'Unknown') return {status: 'uncertain', statusText: 'Result uncertain', statusAt: operation.updatedAt,
    statusDetail: 'TD could not confirm whether ' + record.transportId + ' was imported into ' + to + '. Check its import log in SAP. TD will not import it again by itself.' + (operation.lastError ? ' Reason: ' + operation.lastError : '')};
  if (operation && ['Dispatching', 'EvidenceReceived'].includes(operation.status)) return {status: 'importing', statusText: 'Importing…',
    statusAt: operation.dispatchAt || operation.updatedAt, statusDetail: 'Importing ' + record.transportId + ' into ' + to + '.'};
  const needed = record.override ? 0 : record.route.approvers.length - record.approvals.length;
  if (needed > 0) return {status: 'waiting', statusText: approverNames.length ? 'Waiting for ' + names(approverNames) : 'Waiting for approval',
    statusAt: record.createdAt, statusDetail: approverNames.length ? 'Requested ' + when(record.createdAt) + '.' :
      'No one can approve this yet. An administrator must add an approver for ' + routeLabel(record.route) + '.'};
  const due = Date.parse(record.runAt) <= now;
  if(nextRunAt===null)return {status:'scheduled',statusText:'Approved · no automatic run scheduled',statusDetail:'Waiting for a schedule or manual import.',statusAt:record.runAt};
  const at = due ? nextRunAt : record.runAt;
  return {status: due ? 'due' : 'scheduled', statusText: 'Approved · imports ' + clock(at || record.runAt, now), statusAt: at || record.runAt,
    statusDetail: (operation?.lastError ? 'The last try did not start: ' + operation.lastError + ' TD tries again automatically.' : 'Into ' + to + '.')};
}

/** A display name from a login or email name: "alice.smith" -> "Alice Smith", "ALICE" -> "Alice". */
function nameFrom(text) {
  return String(text || '').split(/[._\-+\s]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1).toLowerCase()).join(' ').slice(0, 80) || 'Transport Desk user';
}

// The company sign-in button is named after the provider found in the issuer address.
const providers = [[/(^|\.)login\.microsoftonline\.com$/, 'Microsoft'], [/(^|\.)okta\.com$/, 'Okta'], [/^accounts\.google\.com$/, 'Google'],
  [/(^|\.)onelogin\.com$/, 'OneLogin'], [/(^|\.)(pingone\.com|pingidentity\.com)$/, 'Ping']];
function signInProvider(issuer) {
  let host = '';
  try { host = new URL(issuer).hostname.toLowerCase(); } catch {}
  return providers.find(([pattern]) => pattern.test(host))?.[1] || '';
}
function signInLabel(issuer) {
  const provider = signInProvider(issuer);
  return provider ? 'Sign in with ' + provider : 'Sign in with your company account';
}

module.exports = {routeLabel, systemLabel, landscapeName, routeName, when, clock, codeMeaning, resultText, requestStatus, names, nameFrom, signInProvider, signInLabel};
