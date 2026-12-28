'use strict';
// SAP BTP Cloud Transport Management (cTMS) connector (0.5.7 item 17): landscape type "SAP BTP (Cloud Transport
// Management)". It speaks only the documented cTMS REST API v2 (SAP's OpenAPI_cTMS_v2.json; see
// docs/research-hana-btp.md part A):
//   token     POST <uaa.url>/oauth/token, grant_type=client_credentials, Basic client ID + secret (service key)
//   nodes     GET <uri>/v2/nodes                      routes are the node chain the administrator chose in Setup
//   queues    GET <uri>/v2/nodes/{id}/transportRequests?status=in|re|fa   (Initial, Repeatable, Fatal = importable)
//   import    POST <uri>/v2/nodes/{id}/transportRequests/import {namedUser, transportRequests:[ids]} -> {actionId}
//   follow    GET <uri>/v2/actions/{id} until it is no longer running, then GET <uri>/v2/actions/{id}/logs
//   logs      GET <uri>/v2/nodes/{id}/transportRequests/{trId}/logs
// Forwarding to the next node is left to cTMS's own node setting (forward mode). TD never uploads or creates
// requests (they come from CI/CD pipelines or uploads) and never releases them.
// The connection (service key, optional company CA, chosen nodes, production nodes) is kept in the vault.
const {createHash} = require('node:crypto');

const TYPES = [{id: 'btp', label: 'SAP BTP (Cloud Transport Management)'}];
const IMPORTABLE = ['in', 're', 'fa'];
const CODE = {succeeded: 0, warning: 4, skipped: 4, error: 8, fatal: 12};
const sap = () => require('../sap-connection.cjs');
const fail = (status, message, extra = {}) => Object.assign(new Error(message), {status, plain: true, ...extra});
// A connection being tested in Setup is not saved yet: its calls use it directly (pending), else the vault.
const pending = new Map();
const config = landscape => pending.get(landscape.id) || sap().configuration(landscape.id);
const tokens = new Map(), nodeIds = new Map(), cache = new Map();

/** Check a pasted service key (JSON) and keep only what TD needs. */
function checkServiceKey(input) {
  let key = input;
  if (typeof input === 'string') { try { key = JSON.parse(input); } catch { throw fail(400, 'The service key is not valid JSON. Copy the whole service key from the SAP BTP cockpit and paste it again.'); } }
  const uaa = key?.uaa, https = value => { try { return new URL(value).protocol === 'https:'; } catch { return false; } };
  if (!uaa || typeof uaa.clientid !== 'string' || typeof uaa.clientsecret !== 'string' || !https(uaa.url) || !https(key.uri))
    throw fail(400, 'This is not a Cloud Transport Management service key: it needs "uri" and "uaa" with "clientid", "clientsecret" and "url" (HTTPS).');
  return {uri: key.uri.replace(/\/+$/, ''), uaa: {url: uaa.url.replace(/\/+$/, ''), clientid: uaa.clientid, clientsecret: uaa.clientsecret}};
}
const keyHash = key => createHash('sha256').update(JSON.stringify([key?.uri, key?.uaa?.url, key?.uaa?.clientid])).digest('hex').slice(0, 16);
const host = value => { try { return new URL(value).host; } catch { return String(value); } };

function fetcher(cfg) {
  if (cfg.ca) return require('../trust.cjs').fetchFor(cfg.ca, {timeout: 20000});
  return (url, options = {}) => fetch(url, {...options, redirect: 'manual', signal: AbortSignal.timeout(20000)});
}
function network(cfg, failure, where) {
  if (require('../trust.cjs').isTrustError(failure)) return fail(502, 'TD does not trust the certificate of ' + host(where) + '. Add the certificate (CA file) your company uses for SAP BTP, or check the address in the service key.');
  if (failure.name === 'TimeoutError' || failure.code === 'ETIMEDOUT') return fail(504, 'SAP Cloud Transport Management at ' + host(where) + ' did not answer within 20 seconds.');
  return fail(502, 'TD cannot reach SAP Cloud Transport Management at ' + host(where) + '. Check the network and the service key.');
}
async function token(landscape, cfg, fresh = false) {
  const key = cfg.serviceKey, cached = tokens.get(landscape.id);
  if (!fresh && cached && cached.hash === keyHash(key) && cached.expires > Date.now() + 60000) return cached.token;
  let response;
  try {
    response = await fetcher(cfg)(key.uaa.url + '/oauth/token', {method: 'POST', headers: {Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(key.uaa.clientid + ':' + key.uaa.clientsecret).toString('base64')}, body: 'grant_type=client_credentials'});
  } catch (failure) { throw network(cfg, failure, key.uaa.url); }
  const data = await response.json().catch(() => null);
  if (response.status === 401 || response.status === 400) throw fail(400, 'SAP BTP refused the service key (client ID or secret). Create a new service key for Cloud Transport Management and paste it again.');
  if (response.status !== 200 || !data?.access_token) throw fail(502, 'SAP BTP did not give a token for the service key (HTTP ' + response.status + ').');
  tokens.set(landscape.id, {token: data.access_token, hash: keyHash(key), expires: Date.now() + Math.max(60, Number(data.expires_in) || 600) * 1000});
  return data.access_token;
}
async function api(landscape, method, route, body, {retry = true} = {}) {
  const cfg = config(landscape);
  if (cfg.kind !== 'ctms' || !cfg.serviceKey) throw fail(409, 'Paste the Cloud Transport Management service key of landscape ' + landscape.name + ' in Setup first.');
  const where = cfg.serviceKey.uri + '/v2' + route;
  let response;
  try {
    response = await fetcher(cfg)(where, {method, headers: {Accept: 'application/json', Authorization: 'Bearer ' + await token(landscape, cfg), ...(body ? {'Content-Type': 'application/json'} : {})},
      body: body ? JSON.stringify(body) : undefined});
  } catch (failure) { if (failure.plain) throw failure; throw network(cfg, failure, where); }
  if (response.status === 401 && retry) { tokens.delete(landscape.id); return api(landscape, method, route, body, {retry: false}); }
  const text = await response.text(), data = text ? (() => { try { return JSON.parse(text); } catch { return null; } })() : null;
  if (response.status >= 200 && response.status < 300) return data;
  // Upstream bodies may contain tokens, credentials, or very large HTML error pages.
  // Keep only trusted diagnostic fields, not the raw response.
  const diagnostic = 'SAP BTP · HTTP ' + response.status + ' · ' + method + ' · ' + host(where);
  const refusal = (status, message) => fail(status, message, {diagnostic});
  if (response.status === 401) throw refusal(400, 'SAP BTP refused the service key. Check the key.');
  if (response.status === 403) throw refusal(403, 'The service key may not do this in Cloud Transport Management. Imports require the plan "standard" or "transport_operator".');
  if (response.status === 404) throw refusal(404, 'SAP BTP resource not found. Check the service key and nodes.');
  if (response.status === 423) throw refusal(409, 'Another import is running. Try again when it finishes.');
  throw refusal(502, 'SAP BTP returned an error. Check the service and try again.');
}
async function nodes(landscape) {
  const answer = await api(landscape, 'GET', '/nodes');
  const list = Array.isArray(answer?.nodes) ? answer.nodes : [];
  nodeIds.set(landscape.id, new Map(list.map(node => [node.name, node.id])));
  return list;
}
async function nodeId(landscape, name) {
  let id = nodeIds.get(landscape.id)?.get(name);
  if (id === undefined) { await nodes(landscape); id = nodeIds.get(landscape.id)?.get(name); }
  if (id === undefined) throw fail(404, 'Node ' + name + ' no longer exists in Cloud Transport Management. Check the nodes of landscape ' + landscape.name + ' in Setup.');
  return id;
}
async function requests(landscape, name, codes) {
  const id = await nodeId(landscape, name), out = [];
  for (const code of codes) out.push(...((await api(landscape, 'GET', '/nodes/' + id + '/transportRequests?status=' + code))?.transportRequests || []));
  return out.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
}
const asCatalog = tr => ({id: String(tr.id), description: tr.description || '', owner: String(tr.createdByNamedUser || '').trim(), status: 'Released',
  entries: (tr.entries || []).map(entry => ({programId: 'BTP', objectType: entry.contentType || 'MTA', name: entry.fileName || 'file ' + entry.uri}))});
function layout(landscape) {
  const cfg = config(landscape), chain = Array.isArray(cfg.nodes) ? cfg.nodes : [];
  const routes = chain.slice(1).map((to, index) => ({id: 'btp-' + landscape.id + '-' + index, from: chain[index], to, isProduction: (cfg.production || []).includes(to),
    approvers: ['Transport Approver'], layers: [], landscapeId: landscape.id}));
  return {entry: chain[0] || '', systems: chain, routes};
}
const stamp = (value = new Date().toISOString()) => value.replace(/[^0-9]/g, '').slice(0, 14);
const severe = messages => (messages || []).filter(item => ['E', 'F'].includes(item.severity)).map(item => item.message);
const rowsOf = (transportId, target, status, messages, at) => [{TRKORR: transportId, TRCLI: '', TRSTEP: 'I', RETCODE: String(CODE[status] ?? 8).padStart(4, '0'), TARSYSTEM: target,
  TRTIME: stamp(at), text: (messages || []).map(item => item.severity + ' ' + item.message).join('\n')}];
function namedUserOf(landscape, request) {
  if (typeof request.namedUser === 'string' && request.namedUser) return request.namedUser;
  const actor = request.actorId && require('../access.cjs').accounts().find(user => user.id === request.actorId);
  return actor ? require('../access.cjs').sapUserFor(actor, landscape.id) : undefined;
}
// One import call for one node, followed until cTMS says it finished; the result of each request from the action log.
async function importInto(landscape, target, transportIds, request) {
  const id = await nodeId(landscape, target), namedUser = namedUserOf(landscape, request);
  let started;
  try { started = await api(landscape, 'POST', '/nodes/' + id + '/transportRequests/import', {...(namedUser ? {namedUser} : {}), transportRequests: transportIds.map(Number)}); }
  catch (failure) { throw Object.assign(failure, {notDispatched: true}); }   // cTMS refused the call: nothing was started
  const until = Date.now() + 15 * 60_000;
  let action;
  for (;;) {
    action = await api(landscape, 'GET', '/actions/' + started.actionId);
    if (!['running', 'initial'].includes(action?.status) || Date.now() > until) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const logs = (await api(landscape, 'GET', '/actions/' + started.actionId + '/logs').catch(() => null))?.logs || [];
  const order = (action?.transportRequests || []).map(item => String(item.id));
  return {actionId: started.actionId, order: order.length ? order : transportIds, requests: transportIds.map(transportId => {
    const item = action?.transportRequests?.find(entry => String(entry.id) === transportId), log = logs.find(entry => String(entry.transportRequestId) === transportId);
    const status = item?.status || log?.status;
    if (!(status in CODE)) return {transportId, uncertain: true};
    return {transportId, code: CODE[status], steps: rowsOf(transportId, target, status, log?.messages, action?.endedAt), message: severe(log?.messages).join(' ')};
  })};
}
async function call(landscape, r) {
  switch (r.operation) {
    case 'PING': await nodes(landscape); return {};
    case 'LANDSCAPE': return {landscape: layout(landscape)};
    case 'CATALOG': {
      const seen = new Map();
      for (const name of layout(landscape).systems.slice(1)) for (const tr of await requests(landscape, name, ['in', 're', 'fa', 'su', 'wa', 'er'])) if (!seen.has(String(tr.id))) seen.set(String(tr.id), asCatalog(tr));
      cache.set(landscape.id, seen);
      return {requests: [...seen.values()].map(({entries, ...item}) => item)};
    }
    case 'QUEUE': return {queue: (await requests(landscape, r.target, IMPORTABLE)).map(tr => ({id: String(tr.id), description: tr.description || ''})), target: r.target};
    case 'DETAIL': {
      for (const name of layout(landscape).systems.slice(1)) {
        const found = (await requests(landscape, name, ['in', 're', 'fa', 'su', 'wa', 'er'])).find(tr => String(tr.id) === r.transportId);
        if (found) { const item = asCatalog(found); return {request: {id: item.id, description: item.description, owner: item.owner, status: found.status, objects: item.entries, tasks: [], dependencies: []}}; }
      }
      throw fail(404, 'Transport request ' + r.transportId + ' is not in a queue of landscape ' + landscape.name + '.');
    }
    case 'OBJECTS': return {objects: Object.fromEntries((r.transportIds || []).map(id => [id, cache.get(landscape.id)?.get(id)?.entries || []]))};
    case 'IMPORTED': {
      const done = new Set((await requests(landscape, r.target, ['su', 'wa'])).map(tr => String(tr.id)));
      return {imported: (r.transportIds || []).filter(id => done.has(id))};
    }
    case 'IMPORT_BATCH': return importInto(landscape, r.target, r.transportIds, r);
    case 'IMPORT': {
      const result = await importInto(landscape, r.target, [r.transportId], r), one = result.requests[0];
      if (one.uncertain) throw fail(502, 'Cloud Transport Management gave no result for transport request ' + r.transportId + '. Check its log in Cloud Transport Management.');
      return {code: one.code, steps: one.steps, message: one.message};
    }
    case 'LOG': {
      const id = await nodeId(landscape, r.target);
      const logs = (await api(landscape, 'GET', '/nodes/' + id + '/transportRequests/' + encodeURIComponent(r.transportId) + '/logs'))?.logs || [];
      return {rows: logs.flatMap(entry => rowsOf(r.transportId, r.target, entry.status, entry.messages, entry.actionStartedAt))};
    }
    case 'CAPABILITIES': await nodes(landscape); return {ready: true, checks: {LANDSCAPE: true, CATALOG: true, QUEUE: true, IMPORT: true}, pending: []};
    case 'ADD_QUEUE': throw fail(409, 'In SAP BTP, requests reach a node by upload or forwarding in Cloud Transport Management, not from TD.');
    default: throw fail(409, 'SAP BTP landscapes do not support ' + r.operation + '.');
  }
}
function stepText(row) { return {message: 'Import into ' + row.TARSYSTEM + (row.text ? ' · ' + row.text.split('\n').filter(Boolean).at(-1) : ''), code: Number(row.RETCODE)}; }
function afterImport(landscape, attempt) {
  if (!attempt || !Number.isInteger(attempt.code) || attempt.code < 8) return null;
  const where = String(attempt.to || '');
  const extract = (attempt.evidenceSteps || []).flatMap(row => String(row.text || '').split('\n').filter(Boolean));
  return {status: 'failed', text: 'Import failed in ' + where + ' — Cloud Transport Management says: ' + (attempt.message || 'see the import log') + '.', extract};
}
/** Setup: test a service key (and CA) before it is saved, and list the nodes with their forward mode. */
async function test(landscape, cfg) {
  const probe = {...landscape, id: landscape.id + ':test'};
  tokens.delete(probe.id); nodeIds.delete(probe.id); pending.set(probe.id, {kind: 'ctms', ...cfg});
  try {
    const list = await nodes(probe), routes = (await api(probe, 'GET', '/routes').catch(() => null))?.routes || [];
    // Shown in delivery order along cTMS's own transport routes (sources first), then any other nodes.
    const ordered = [], next = id => routes.find(route => route.sourceNodeId === id)?.targetNodeId;
    for (const start of list.filter(node => routes.some(route => route.sourceNodeId === node.id) && !routes.some(route => route.targetNodeId === node.id)))
      for (let id = start.id; id !== undefined && !ordered.some(node => node.id === id); id = next(id)) { const found = list.find(node => node.id === id); if (found) ordered.push(found); }
    return [...ordered, ...list.filter(node => !ordered.includes(node))].map(node => ({id: node.id, name: node.name, description: node.description || '', forwardMode: node.forwardMode || '', uploadAllowed: node.uploadAllowed === true, virtual: node.virtual === true}));
  } finally { pending.delete(probe.id); tokens.delete(probe.id); nodeIds.delete(probe.id); }
}

module.exports = {kind: 'ctms', setup: 'ctms', types: TYPES, call, stepText, afterImport, release: null, checkServiceKey, keyHash, test,
  // The common connector interface (connectors/index.cjs), each through call().
  ping: landscape => call(landscape, {operation: 'PING'}),
  layout: landscape => layout(landscape),
  catalog: async landscape => (await call(landscape, {operation: 'CATALOG'})).requests,
  queue: async (landscape, target) => (await call(landscape, {operation: 'QUEUE', target})).queue,
  details: (landscape, transportId) => call(landscape, {operation: 'DETAIL', transportId}),
  objects: (landscape, transportIds) => call(landscape, {operation: 'OBJECTS', transportIds}),
  imported: (landscape, target, transportIds) => call(landscape, {operation: 'IMPORTED', target, transportIds}),
  importBatch: (landscape, target, transportIds, operationIds) => call(landscape, {operation: 'IMPORT_BATCH', target, transportIds, operationIds}),
  importOne: (landscape, target, transportId, operationId, extra = {}) => call(landscape, {...extra, operation: 'IMPORT', target, transportId, operationId}),
  progress: (landscape, target, operationId, transportId) => call(landscape, {operation: 'LOG', target, operationId, transportId}),
  log: (landscape, target, operationId, transportId) => call(landscape, {operation: 'LOG', target, operationId, transportId}),
  capabilities: landscape => call(landscape, {operation: 'CAPABILITIES'}),
  addQueue: landscape => call(landscape, {operation: 'ADD_QUEUE'})};
