'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const requestDir = path.resolve(process.env.TRANSPORT_DESK_REQUEST_DIR || path.join(__dirname, 'data'));
const requestsDir = path.join(requestDir, 'requests');
const tmsFile = path.join(requestDir, 'dummy-tms.json');

const landscape = {entry:null,systems:[],routes:[]};
function applyWorkflow(layout) {
  const file = path.join(requestDir, 'commissioning.json');
  const policy = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).settings?.approvalRequired || {} : {};
  layout.routes = layout.routes.map(route => ({...route, approvalRoles: route.approvalRoles || route.approvers,
    approvalRequired: policy[route.id] !== false,
    approvers: policy[route.id] === false ? [] : route.approvalRoles || route.approvers}));
  return layout;
}

const samples = [
  {id: 'DEVK900101', description: 'Pricing report update'},
  {id: 'DEVK900102', description: 'Sales configuration update'},
  {id: 'DEVK900103', description: 'Dictionary activation test'}
];
if (fs.existsSync(tmsFile)) {
  const existing = JSON.parse(fs.readFileSync(tmsFile, 'utf8'));
  if (existing.landscape) Object.assign(landscape, existing.landscape);
}
applyWorkflow(landscape);

function error(status, message) {
  return Object.assign(new Error(message), {status});
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function write(file,value){require('../shared/files.cjs').writeJSON(file,value);}

function initialize() {
  fs.mkdirSync(requestsDir, {recursive: true, mode: 0o700});
  if (!fs.existsSync(tmsFile)) {
    write(tmsFile, {
      queues: {},
      catalog: [], operations: [], attempts: []
    });
  }
}

function requests() {
  return fs.readdirSync(requestsDir).filter(name => /^[0-9a-f-]{36}\.json$/.test(name))
    .map(name => read(path.join(requestsDir, name)))
    .sort((first, second) => first.createdAt.localeCompare(second.createdAt));
}

function getRequest(id) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw error(404, 'Request not found.');
  const file = path.join(requestsDir, id + '.json');
  if (!fs.existsSync(file)) throw error(404, 'Request not found.');
  return {file, record: read(file)};
}

function submit(input, requester, scopes, requestBatch) {
  const route = landscape.routes.find(item => item.id === input.routeId);
  if (!route || !read(tmsFile).queues[route.to]?.includes(input.transportId)) {
    throw error(409, 'Choose a released transport that is in the destination queue.');
  }
  if (!scopes.includes(route.id)) throw error(403, 'You cannot request this route.');
  const transport = read(tmsFile).catalog?.find(item => item.id === input.transportId);
  if (!require('./ownership.cjs').match(requester, transport)) throw error(403, 'Only the mapped SAP transport owner or an explicitly authorized exception requester may submit this transport.');
  if (!['Released','Released (protected)'].includes(transport.status)) throw error(409,'Release the transport in SAP before submitting.');
  if (read(tmsFile).systemStatus?.[route.to]?.online!==true) throw error(409,'Destination queue is unavailable; retry after reconnection.');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 500) throw error(400, 'Enter a reason of up to 500 characters.');
  const when = input.runAt ? new Date(input.runAt) : new Date();
  if (!Number.isFinite(when.getTime())) throw error(400, 'Enter a valid run date.');
  const forced=input.force===true;
  if(Boolean(route.forceOnly)!==forced)throw error(400,route.forceOnly?'Explicitly confirm this forced transport request.':'Forced requests require a configured force-only route.');
  const completed=new Set(read(tmsFile).attempts.map(attempt=>attempt.requestId));
  if (requests().some(item => !completed.has(item.id) && item.transportId === input.transportId && item.route.to === route.to && !item.cancellation && (!item.rejection || item.override))) {
    throw error(409, 'A request already exists for this transport and target.');
  }
  // 0.5.7: an optional ticket number (checked by tickets.cjs in server.cjs; checked here again for safety).
  const ticket = typeof input.ticket === 'string' ? input.ticket.trim() : '';
  if (ticket && !/^[A-Za-z0-9._-]{1,40}$/.test(ticket)) throw error(400, 'Enter a ticket number of up to 40 letters, digits, - _ or .');
  const record = {
    ...(requestBatch?{requestBatch}:{}), ...(ticket?{ticket}:{}), id: randomUUID(), transportId: input.transportId, route, reason, requesterId: requester.id, requesterName: requester.name, transportDescription: transport.description || "", sapOwner: transport.owner, sapRequesterId: requester.sapUserId,
    createdAt: new Date().toISOString(), runAt: when.toISOString(), approvals: [], ...(forced?{force:{enabled:true,actorId:requester.id,subject:requester.subject||null,reason}}:{})
  };
  write(path.join(requestsDir, record.id + '.json'), record);
  return record;
}

function decide(id, expectedRole, user, decision, via = 'app', reason = '', batchReceipt = '', extra = null) {
  const {file, record} = getRequest(id);
  const role = record.route.approvers[record.approvals.length];
  if (record.cancellation || record.override || record.rejection || !role || role !== expectedRole) throw error(409, 'The current approval step changed. Refresh and try again.');
  if (typeof reason !== 'string' || reason.trim().length > 500 || (decision === 'reject' && !reason.trim())) {
    throw error(400, 'A denial requires a reason. Use up to 500 characters.');
  }
  const entry = {role, actorId: user.id, actorName: user.name, at: new Date().toISOString(), via};
  if (reason.trim()) entry.reason = reason.trim();
  if (batchReceipt) entry.batchReceipt = batchReceipt;
  if (extra?.ticket) entry.ticket = extra.ticket; // 0.5.7: approved or rejected in the linked ticket
  if (decision === 'reject') record.rejection = entry;
  else record.approvals.push(entry);
  write(file, record);
  return record;
}

function prepareImport(id) {
  const {record} = getRequest(id);
  const state = read(tmsFile);
  const existing = state.attempts.find(item => item.requestId === id);
  if (existing) return {existing};
  if (record.cancellation) throw error(409, 'This request was withdrawn.');
  const actors = new Set(record.approvals.map(item => item.actorId));
  if (!record.override && (record.rejection || !record.requesterId || actors.size !== record.route.approvers.length ||
      actors.has(undefined) || actors.has(record.requesterId) ||
      !record.route.approvers.every((role, index) => record.approvals[index]?.role === role))) {
    throw error(409, 'Required approvals are missing.');
  }
  if (Date.parse(record.runAt) > Date.now()) throw error(409, 'The scheduled time has not arrived.');
  const {transportId, route} = record;
  if (!state.queues[route.to].includes(transportId)) throw error(409, 'Transport is absent from the target queue.');

  return {record, state};
}
function cancel(id, user, reason) {
  const {record, file} = getRequest(id);
  if (!user.admin && user.id !== record.requesterId) throw error(403, 'Only the requester or an administrator can withdraw this request.');
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw error(400, 'Enter a withdrawal reason of 1–500 characters.');
  const state=read(tmsFile);
  if (state.attempts.some(item=>item.requestId===id) || state.operations?.some(item=>item.requestId===id && item.status!=='Prepared')) throw error(409, 'An import has started or may have started. Reconcile its result; workflow withdrawal cannot cancel SAP execution.');
  if (!record.cancellation) { record.cancellation={actorId:user.id,actorName:user.name,reason:reason.trim(),at:new Date().toISOString()};write(file,record); }
  return record;
}

function importRequest(id, trigger, code, connectionMode) {
  const {record, state, existing} = prepareImport(id);
  if (existing) return existing;
  if (![0, 4, 8].includes(code)) throw error(502, 'Unexpected return code from the SAP lab.');
  const {transportId, route} = record;
  const at = new Date().toISOString();
  const result = code === 0 ? 'Imported' : code === 4 ? 'Imported with warnings' : 'Failed';
  const attempt = {requestId: id, transportId, from: route.from, to: route.to, entry: landscape.entry, connectionMode, trigger, at, code, result,
    steps: [
      {at, message: 'DEV returned a simulated import result (' + connectionMode + ').', code: 0},
      {at, message: 'TMS checked the route and target import queue.', code: 0},
      {at, message: code === 8 ? 'Simulated dictionary activation failed.' :
        code === 4 ? 'Simulated import completed with a warning.' : 'Simulated import completed.', code}
    ]
  };
  if (code < 8) {
    state.queues[route.to] = state.queues[route.to].filter(item => item !== transportId);
    const next = landscape.routes.find(item => item.from === route.to);
    if (next) state.queues[next.to].push(transportId);
  }
  state.attempts.push(attempt);
  write(tmsFile, state);
  return attempt;
}

function snapshot() {
  const state = read(tmsFile);
  return {landscape, samples: state.catalog || [], operations: state.operations || [],
    ...state, requests: requests()};
}

function syncBackend({landscape: next, catalog, queues, systemStatus, requiresAssignment = true}) {
  const state = read(tmsFile);
  if (!next || !Array.isArray(next.systems) || !Array.isArray(next.routes) || !Array.isArray(catalog)) throw error(502, 'The backend returned an invalid landscape.');
  const expected = new Set(next.systems);
  if (next.systems.some(s => !/^[A-Z][A-Z0-9]{2}\/\d{3}$/.test(s)) || next.routes.some(r => !expected.has(r.from) || !expected.has(r.to) || !Array.isArray(r.approvers))) throw error(502, 'The backend landscape contains invalid systems or routes.');
  next = applyWorkflow(next);
  // SAP's catalog read gives no release time, so TD keeps when it first saw each transport released.
  const seen = state.releasedSeen || {}, now = new Date().toISOString();
  for (const item of catalog) if (/^Released/.test(item.status || '') && !seen[item.id]) seen[item.id] = now;
  state.releasedSeen = seen;
  state.landscape = next; state.catalog = catalog.map(item => ({...item, requiresAssignment, ...(seen[item.id] ? {releasedAt: seen[item.id]} : {})}));
  state.queues = queues; state.systemStatus = systemStatus;
  write(tmsFile, state); Object.assign(landscape, next);
}
function refreshWorkflow() {
  applyWorkflow(landscape);
  const state = read(tmsFile); state.landscape = landscape; write(tmsFile, state);
}
function operationFor(requestId) { return read(tmsFile).operations?.find(item => item.requestId === requestId); }
function beginOperation(requestId, backendIdentity) {
  const prior = operationFor(requestId); if (prior) return prior;
  const {record} = prepareImport(requestId), state = read(tmsFile);
  const operation = {operationId: randomUUID(), requestId, transportId: record.transportId, target: record.route.to,
    backendIdentity, status: 'Prepared', createdAt: new Date().toISOString()};
  state.operations ||= []; state.operations.push(operation); write(tmsFile, state); return operation;
}
function updateOperation(operationId, changes) {
  const state = read(tmsFile), operation = state.operations?.find(item => item.operationId === operationId);
  if (!operation) throw error(404, 'Operation record not found.');
  Object.assign(operation, changes, {updatedAt: new Date().toISOString()}); write(tmsFile, state); return operation;
}
function finishOperation(requestId, job, trigger, connectionMode) {
  const state = read(tmsFile), {record} = getRequest(requestId);
  const existing = state.attempts.find(item => item.requestId === requestId); if (existing) return existing;
  const operation = state.operations?.find(item => item.requestId === requestId);
  if (!operation || operation.operationId !== job.operationId || job.transportId !== record.transportId || job.target !== record.route.to || job.status !== 'Completed' || (!Number.isInteger(job.code) || job.code < 0 || job.code > 9999) || !Array.isArray(job.steps)) throw error(502, 'The backend returned an inconsistent operation result.');
  const attempt = {requestId, operationId: operation.operationId, transportId: record.transportId, from: record.route.from, to: record.route.to,
    entry: landscape.entry, connectionMode, trigger, at: job.finishedAt, code: job.code,
    result: job.code === 0 ? 'Imported' : job.code === 4 ? 'Imported with warnings' : 'Failed', steps: job.steps};
  state.attempts.push(attempt); Object.assign(operation, {status: 'Completed', code: job.code, jobId: job.jobId}); write(tmsFile, state); return attempt;
}

module.exports = {initialize, requests, getRequest, submit, decide, prepareImport, importRequest, snapshot, error,
  storeRoot: requestDir, landscape, read, write};
Object.assign(module.exports, {syncBackend, operationFor, beginOperation, updateOperation, finishOperation, refreshWorkflow});
module.exports.cancel=cancel;
// Informational fields only (object count, overlap warnings); never approvals, route or schedule.
function annotate(id, fields) {
  const {file, record} = getRequest(id);
  for (const key of Object.keys(fields)) if (!['objectCount', 'overlap', 'ticketCheck'].includes(key)) throw error(500, 'Unsupported request annotation.');
  Object.assign(record, fields); write(file, record); return record;
}
module.exports.annotate=annotate;
// 0.5.7: the requester changes the ticket number until the request is approved (not after a decision ended it).
function setTicket(id, ticket, user) {
  const {file, record} = getRequest(id);
  if (user.id !== record.requesterId) throw error(403, 'Only the requester can change the ticket of this request.');
  const done = record.override || record.cancellation || record.rejection || record.approvals.length >= record.route.approvers.length;
  if (done) throw error(409, 'The ticket can be changed only until the request is approved.');
  if (ticket) record.ticket = ticket; else delete record.ticket;
  record.ticketChangedAt = new Date().toISOString();
  write(file, record); return record;
}
module.exports.setTicket=setTicket;
