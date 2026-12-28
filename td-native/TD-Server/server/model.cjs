'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const requestDir = path.resolve(process.env.TRANSPORT_DESK_REQUEST_DIR || path.join(__dirname, 'data'));
const requestsDir = path.join(requestDir, 'requests');
const tmsFile = path.join(requestDir, 'dummy-tms.json');

// 0.5.7: several landscapes. `landscape` stays the one object every module reads: the union of all landscapes
// (entry = the first landscape's entry system; systems and routes of every landscape, each route tagged with its
// landscapeId). With one landscape it is exactly the 0.5.6.5 landscape. Each landscape's own part is in `parts`.
const landscape = {entry:null,systems:[],routes:[]};
const parts = {};
const registry = () => require('./landscapes.cjs');
function tag(layout, landscapeId) {
  return {...layout, routes: (layout.routes || []).map(route => ({...route, landscapeId}))};
}
function rebuild() {
  const order = registry().list().map(item => item.id);
  for (const id of Object.keys(parts)) if (!order.includes(id)) delete parts[id];
  const present = order.filter(id => parts[id]);
  const firstPart = parts[order[0]];
  landscape.entry = firstPart ? firstPart.entry : present.length ? parts[present[0]].entry : null;
  landscape.systems = present.length === 1 ? parts[present[0]].systems : present.flatMap(id => parts[id].systems);
  landscape.routes = present.flatMap(id => parts[id].routes);
  applyWorkflow(landscape);
  for (const id of present) parts[id].routes = landscape.routes.filter(route => route.landscapeId === id);
}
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
let migrateOnInitialize = false;
if (fs.existsSync(tmsFile)) {
  const existing = JSON.parse(fs.readFileSync(tmsFile, 'utf8'));
  if (existing.landscapes) for (const [id, layout] of Object.entries(existing.landscapes)) parts[id] = tag(layout, id);
  else if (existing.landscape) { parts[registry().firstId()] = tag(existing.landscape, registry().firstId()); migrateOnInitialize = true; }
}
rebuild();

function error(status, message) {
  return Object.assign(new Error(message), {status});
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function write(file,value){require('../shared/files.cjs').writeJSON(file,value); if (path.dirname(file) === requestsDir) requestCache = null;}

function initialize() {
  fs.mkdirSync(requestsDir, {recursive: true, mode: 0o700});
  if (!fs.existsSync(tmsFile)) {
    write(tmsFile, {
      queues: {},
      catalog: [], operations: [], attempts: []
    });
  }
  registry().list();
  // Upgrade from 0.5.6.5 (backup already taken by landscapes.cjs): the one landscape becomes the first landscape.
  if (migrateOnInitialize) {
    const state = read(tmsFile), first = registry().firstId();
    state.landscapes = {[first]: parts[first]};
    for (const item of state.catalog || []) item.landscapeId ||= first;
    write(tmsFile, state); migrateOnInitialize = false;
  }
}
// Which landscape a request, route, target system or transport belongs to (old records: the first landscape).
function landscapeIdOf(item) {
  const first = registry().firstId();
  if (!item) return first;
  if (typeof item === 'string') {
    const owner = Object.keys(parts).find(id => parts[id].systems.includes(item));   // e.g. a SAP BTP node name
    if (owner) return owner;
    if (/^[A-Z][A-Z0-9]{2}\/\d{3}$/.test(item)) return Object.keys(parts).find(id => parts[id].systems.includes(item)) || first;
    return landscape.routes.find(route => route.id === item)?.landscapeId || first;
  }
  const route = item.route || item;
  return route.landscapeId || landscape.routes.find(entry => entry.id === route.id)?.landscapeId ||
    (route.to ? landscapeIdOf(route.to) : first);
}
function landscapeSystems() { return Object.fromEntries(Object.entries(parts).map(([id, part]) => [id, part.systems])); }
function landscapePart(id) { return parts[id] || null; }
function catalogLandscape(transportId) {
  try { return read(tmsFile).catalog?.find(item => item.id === transportId)?.landscapeId; } catch { return undefined; }
}

// Reuse parsed records between polling cycles. Atomic file replacement changes the directory
// metadata; periodic rescan also detects out-of-band edits. Return copies to callers.
let requestCache = null;
function requests() {
  const stat = fs.statSync(requestsDir, {bigint:true}), stamp = String(stat.ino) + ':' + stat.mtimeNs + ':' + stat.ctimeNs;
  if (!requestCache || requestCache.stamp !== stamp || Date.now() - requestCache.at > 5000) {
    const records = fs.readdirSync(requestsDir).filter(name => /^[0-9a-f-]{36}\.json$/.test(name))
      .map(name => read(path.join(requestsDir, name)))
      .sort((first, second) => first.createdAt.localeCompare(second.createdAt));
    requestCache = {stamp, at:Date.now(), records};
  }
  return structuredClone(requestCache.records);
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
  // The requester's SAP user in this landscape (defaults to their main SAP user).
  requester = {...requester, sapUserId: require('./access.cjs').sapUserFor(requester, route.landscapeId)};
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
  const workflow = require('./access.cjs').requestWorkflow(requester, route);
  if (workflow?.channel === 'ticket' && !ticket) throw error(400, 'Enter the ticket number for this ticket-only request.');
  const record = {
    ...(workflow ? {approvalWorkflow:workflow} : {}), ...(requestBatch?{requestBatch}:{}), ...(ticket?{ticket}:{}), id: randomUUID(), transportId: input.transportId, route, reason, requesterId: requester.id, requesterName: requester.name, transportDescription: transport.description || "", sapOwner: transport.owner, sapRequesterId: requester.sapUserId,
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
  if (record.approvalWorkflow) {
    const channel = via === 'app' ? 'td' : via === 'email' ? 'email' : via === 'ticket' ? 'ticket' : '';
    if (!require('./access.cjs').mayApprove(user, record) || channel !== record.approvalWorkflow.channel)
      throw error(403, 'This approval does not match the saved requester workflow.');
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
  const attempt = {requestId: id, transportId, from: route.from, to: route.to, entry: parts[landscapeIdOf(record)]?.entry ?? landscape.entry, connectionMode, trigger, at, code, result,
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

function syncBackend({landscapeId, landscape: next, catalog, queues, systemStatus, requiresAssignment = true}) {
  const state = read(tmsFile);
  landscapeId ||= registry().firstId();
  if (!next || !Array.isArray(next.systems) || !Array.isArray(next.routes) || !Array.isArray(catalog)) throw error(502, 'The backend returned an invalid landscape.');
  const expected = new Set(next.systems);
  // ABAP systems are SID/client; other landscape types name their systems their own way (SAP BTP: node names).
  const abapType = (() => { try { return require('./connectors/index.cjs').forLandscape(registry().get(landscapeId)).setup === 'abap-rfc'; } catch { return true; } })();
  const systemName = abapType ? /^[A-Z][A-Z0-9]{2}\/\d{3}$/ : /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  if (next.systems.some(s => !systemName.test(s)) || next.routes.some(r => !expected.has(r.from) || !expected.has(r.to) || !Array.isArray(r.approvers))) throw error(502, 'The backend landscape contains invalid systems or routes.');
  // Landscapes never share an SAP system: each has its own transport domain.
  const clash = Object.entries(parts).find(([id, part]) => id !== landscapeId && part.systems.some(system => expected.has(system)));
  if (clash) throw error(409, 'SAP system ' + clash[1].systems.find(system => expected.has(system)) + ' already belongs to landscape ' + registry().nameOf(clash[0]) + '. Each landscape needs its own SAP systems.');
  const previous = parts[landscapeId]?.systems || [];
  parts[landscapeId] = tag(next, landscapeId); rebuild();
  // SAP's catalog read gives no release time, so TD keeps when it first saw each transport released.
  const seen = state.releasedSeen || {}, now = new Date().toISOString();
  for (const item of catalog) if (/^Released/.test(item.status || '') && !seen[item.id]) seen[item.id] = now;
  state.releasedSeen = seen;
  const first = registry().firstId(), mine = item => (item.landscapeId || first) === landscapeId;
  state.landscape = {...landscape}; state.landscapes = {...parts};
  state.catalog = [...(state.catalog || []).filter(item => !mine(item)), ...catalog.map(item => ({...item, landscapeId, requiresAssignment, ...(seen[item.id] ? {releasedAt: seen[item.id]} : {})}))];
  const keep = (map = {}) => Object.fromEntries(Object.entries(map).filter(([system]) => !previous.includes(system) && !expected.has(system) && Object.values(parts).some(part => part.systems.includes(system))));
  state.queues = {...keep(state.queues), ...queues}; state.systemStatus = {...keep(state.systemStatus), ...systemStatus};
  write(tmsFile, state);
}
// A landscape that did not answer: its systems show as offline; its last known queues stay.
function markOffline(landscapeId, message) {
  const part = parts[landscapeId]; if (!part) return;
  const state = read(tmsFile); state.systemStatus ||= {};
  for (const system of part.systems) state.systemStatus[system] = {online: false, error: message};
  write(tmsFile, state);
}
// A removed landscape: its systems, routes, queues and catalog leave TD; its history stays in the requests.
function dropLandscape(landscapeId) {
  const part = parts[landscapeId]; delete parts[landscapeId]; rebuild();
  const state = read(tmsFile), systems = part?.systems || [];
  state.landscapes = {...parts}; state.landscape = {...landscape};
  state.catalog = (state.catalog || []).filter(item => item.landscapeId !== landscapeId);
  for (const key of ['queues', 'systemStatus']) state[key] = Object.fromEntries(Object.entries(state[key] || {}).filter(([system]) => !systems.includes(system)));
  write(tmsFile, state);
}
function refreshWorkflow() {
  rebuild();
  const state = read(tmsFile); state.landscape = {...landscape}; state.landscapes = {...parts}; write(tmsFile, state);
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
    entry: parts[landscapeIdOf(record)]?.entry ?? landscape.entry, ...(job.landscapeId ? {landscapeId: job.landscapeId} : {}), ...(job.message ? {message: job.message} : {}), ...(job.afterImport ? {afterImport: job.afterImport} : {}), connectionMode, trigger, at: job.finishedAt, code: job.code,
    result: job.code === 0 ? 'Imported' : job.code === 4 ? 'Imported with warnings' : 'Failed', steps: job.steps};
  state.attempts.push(attempt); Object.assign(operation, {status: 'Completed', code: job.code, jobId: job.jobId}); write(tmsFile, state); return attempt;
}

module.exports = {initialize, requests, getRequest, submit, decide, prepareImport, importRequest, snapshot, error,
  storeRoot: requestDir, landscape, read, write};
// 0.5.7.1: an approved request whose transport TD found already imported in SAP's import log of its target (TD did not
// get the result back from that import call). Recorded once, like any other import result, with SAP's return code.
function recordFound(requestId, {code, steps, message, trigger, connectionMode, landscapeId}) {
  const state = read(tmsFile), {record} = getRequest(requestId);
  const existing = state.attempts.find(item => item.requestId === requestId); if (existing) return existing;
  if (!Number.isInteger(code) || code < 0 || !Array.isArray(steps)) throw error(500, 'Invalid import result.');
  const attempt = {requestId, operationId: randomUUID(), transportId: record.transportId, from: record.route.from, to: record.route.to,
    entry: parts[landscapeIdOf(record)]?.entry ?? landscape.entry, ...(landscapeId ? {landscapeId} : {}), ...(message ? {message} : {}), connectionMode, trigger,
    at: new Date().toISOString(), code, result: code === 0 ? 'Imported' : code === 4 ? 'Imported with warnings' : 'Failed', steps};
  state.attempts.push(attempt); write(tmsFile, state); return attempt;
}
module.exports.recordFound = recordFound;
Object.assign(module.exports, {syncBackend, operationFor, beginOperation, updateOperation, finishOperation, refreshWorkflow,
  landscapeIdOf, landscapeSystems, landscapePart, catalogLandscape, markOffline, dropLandscape, rebuild});
module.exports.cancel=cancel;
// Informational fields only (object count, overlap warnings); never approvals, route or schedule.
function annotate(id, fields) {
  const {file, record} = getRequest(id);
  for (const key of Object.keys(fields)) if (!['objectCount', 'hanaContent', 'overlap', 'ticketCheck', 'queueMissing'].includes(key)) throw error(500, 'Unsupported request annotation.');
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
