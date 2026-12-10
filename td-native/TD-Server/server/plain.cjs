'use strict';
// Plain words for people: routes, times, return codes and the status of a request through its life.

function routeLabel(route) {
  if (!route) return '';
  return route.from + ' → ' + route.to + (route.forceOnly ? ' (forced return)' : '');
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
  if (attempt.code === 0) return 'Imported into ' + attempt.to + ' (' + codeMeaning(0) + ')';
  if (attempt.code === 4) return 'Imported into ' + attempt.to + ' with warnings (return code 4)';
  return 'Failed in ' + attempt.to + ' (' + codeMeaning(attempt.code) + ')';
}

function names(list) {
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  return list.slice(0, -1).join(', ') + ' or ' + list.at(-1);
}

/**
 * The status of one request in plain words.
 * Returns {status, statusText, statusDetail, statusAt} where status is a short stable key for styling:
 * withdrawn, denied, imported, warnings, failed, uncertain, importing, waiting, scheduled, due.
 */
function requestStatus(record, {attempt, operation, approverNames = [], nextRunAt, now = Date.now()} = {}) {
  const to = record.route.to;
  if (attempt) {
    const status = attempt.code === 0 ? 'imported' : attempt.code === 4 ? 'warnings' : 'failed';
    return {status, statusText: resultText(attempt), statusAt: attempt.at,
      statusDetail: status === 'failed' ? 'Ask SAP Basis to check the import log of ' + record.transportId + ' in ' + to + '. TD does not repeat a failed import by itself.' :
        'Finished ' + when(attempt.at) + '.'};
  }
  if (record.cancellation) return {status: 'withdrawn', statusText: 'Withdrawn', statusAt: record.cancellation.at,
    statusDetail: 'Withdrawn by ' + record.cancellation.actorName + ': ' + record.cancellation.reason};
  if (record.rejection && !record.override) return {status: 'denied', statusText: 'Denied by ' + record.rejection.actorName + ': ' + record.rejection.reason,
    statusAt: record.rejection.at, statusDetail: 'Nothing was imported. The requester can ask again after fixing the reason given.'};
  if (operation?.status === 'Unknown') return {status: 'uncertain', statusText: 'Import result uncertain', statusAt: operation.updatedAt,
    statusDetail: 'TD could not confirm whether ' + record.transportId + ' was imported into ' + to + '. Check its import log in SAP. TD will not import it again by itself.' + (operation.lastError ? ' Reason: ' + operation.lastError : '')};
  if (operation && ['Dispatching', 'EvidenceReceived'].includes(operation.status)) return {status: 'importing', statusText: 'Importing now',
    statusAt: operation.dispatchAt || operation.updatedAt, statusDetail: 'Importing ' + record.transportId + ' into ' + to + '.'};
  const needed = record.override ? 0 : record.route.approvers.length - record.approvals.length;
  if (needed > 0) return {status: 'waiting', statusText: approverNames.length ? 'Waiting for approval by ' + names(approverNames) : 'Waiting for approval',
    statusAt: record.createdAt, statusDetail: approverNames.length ? 'Requested ' + when(record.createdAt) + '.' :
      'No one can approve this yet. An administrator must give someone the approver role for ' + routeLabel(record.route) + '.'};
  const due = Date.parse(record.runAt) <= now;
  const at = due ? nextRunAt : record.runAt;
  return {status: due ? 'due' : 'scheduled', statusText: 'Approved — imports automatically at ' + when(at || record.runAt), statusAt: at || record.runAt,
    statusDetail: (operation?.lastError ? 'The last try did not start: ' + operation.lastError + ' TD tries again automatically.' : 'Into ' + to + '.')};
}

module.exports = {routeLabel, routeName, when, codeMeaning, resultText, requestStatus, names};
