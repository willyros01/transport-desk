'use strict';
/*
 * TRANSPORT CONNECTORS (0.5.7)
 * ============================
 * Every SAP landscape in TD has a type ("ERP (R/3 / S/4HANA)", "BW / BW/4HANA", ...). Each type is served by one
 * transport connector: the only code that knows how that kind of system moves transports. Everything else in TD
 * (screens, approvals, schedule, emergency import, tickets, reports, emails) works the same for every type,
 * because it only uses the interface below.
 *
 * Adding a connector (for example SAP HANA CTS+ or SAP BTP Cloud Transport Management):
 *   1. Create connectors/<kind>.cjs exporting an object with the fields and methods below.
 *   2. Add it to the CONNECTORS list at the bottom of this file. Nothing in server.cjs, model.cjs or the screens
 *      has to change; the new types appear in Setup ("Add landscape") automatically.
 *   3. The connector must follow the real product's documented behaviour (never invent an SAP function,
 *      endpoint or field) and must contain no simulator-specific logic.
 *
 * The connector object:
 *   kind                 short id, e.g. 'abap', 'cts-plus', 'ctms'
 *   types                [{id, label}] landscape types it serves, e.g. [{id: 'bw', label: 'BW / BW/4HANA'}]
 *   setup                'abap-rfc' (Setup uses the RFC form: SID, host, system number, client, user) or the
 *                        connector's own setup kind (the HANA/BTP agent adds its form for its kind)
 *
 *   Every method receives `landscape` = {id, name, type} (the TD landscape) and returns a Promise.
 *   Shapes are the ones TD already uses for ABAP, so all screens keep working:
 *   ping(landscape)                                  -> {} (throws a plain error naming the system when it fails)
 *   layout(landscape)                                -> {entry, systems: ['SID/CLI'], routes: [{id, from, to, isProduction,
 *                                                       forceOnly?, approvers: ['Transport Approver'], layers}]}
 *                                                       route ids must be unique across all landscapes
 *   catalog(landscape)                               -> [{id, description, owner, status: 'Released'|'Modifiable'|...}]
 *   queue(landscape, target)                         -> [{id, description}]   the import queue of one target system
 *   details(landscape, transportId)                  -> {request: {id, description, owner, status, objects, tasks, dependencies}}
 *   objects(landscape, transportIds)                 -> {objects: {[transportId]: [{programId, objectType, name}]}}
 *   imported(landscape, target, transportIds)        -> {imported: [transportId]}   (already imported into target)
 *   importBatch(landscape, target, transportIds, operationIds)
 *                                                    -> {order: [transportId], requests: [{transportId, code, steps,
 *                                                       message, uncertain?}]}   ONE call, in the order given (approval
 *                                                       order); a request without proof is {transportId, uncertain: true}
 *                                                       and is never sent again automatically
 *   importOne(landscape, target, transportId, operationId, extra)
 *                                                    -> {code, steps, message}  (setup test import)
 *   progress(landscape, target, operationId, transportId)
 *                                                    -> {rows}   what the target system logged so far for this import
 *   log(landscape, target, operationId, transportId) -> {rows}   the import log rows of a finished import
 *   capabilities(landscape, target?)                 -> {ready, checks: {name: boolean}, pending: [name]}
 *   addQueue(landscape, {transportId, target, from, force, reason, actorId}) -> {transportId, target, alreadyQueued}
 *   release                                          optional; null when TD must not release (ABAP: the owner releases
 *                                                    in SAP; TD never creates or releases transports, decision D-001)
 *   stepText(row)                                    -> {message, code}  one import log row in plain words
 *   afterImport(landscape, attempt)                  -> null or {status: 'failed'|'warnings', text, extract: [lines]}
 *                                                    a plain explanation of a type-specific outcome (BW after-import)
 */
const abap = require('./abap.cjs');
const ctms = require('./ctms.cjs');   // SAP BTP Cloud Transport Management (0.5.7)

const CONNECTORS = [abap, ctms];

function types() { return CONNECTORS.flatMap(connector => connector.types.map(type => ({...type, connector: connector.kind, setup: connector.setup}))); }
function forType(type) {
  const connector = CONNECTORS.find(item => item.types.some(entry => entry.id === type));
  if (!connector) throw Object.assign(new Error('No transport connector for landscape type ' + type + '.'), {status: 409});
  return connector;
}
function forLandscape(landscape) { return forType(landscape.type); }

// Which landscape an operation belongs to: the one named, else the one owning the target system or the transport's
// source system, else the first landscape. Used by the operation-style calls kept from 0.5.6.5.
function landscapeFor(request = {}, landscapeId) {
  const registry = require('../landscapes.cjs'), model = require('../model.cjs');
  if (landscapeId) return registry.get(landscapeId);
  const systems = model.landscapeSystems ? model.landscapeSystems() : {};
  const bySystem = system => Object.entries(systems).find(([, list]) => list.includes(system))?.[0];
  const bySid = sid => Object.entries(systems).find(([, list]) => list.some(item => item.split('/')[0] === sid))?.[0];
  let id = request.target ? bySystem(request.target) || bySid(request.target.split('/')[0]) : undefined;
  const transport = request.transportId || request.transportIds?.[0];
  if (!id && transport) id = model.catalogLandscape?.(transport) || bySid(transport.slice(0, 3));
  if (!id) {
    // Not yet discovered: the landscape whose connection names this SID.
    const sid = (request.target || transport || '').slice(0, 3);
    if (sid) id = registry.list().find(item => require('../sap-connection.cjs').configuration(item.id).sid === sid ||
      Object.keys(require('../sap-connection.cjs').configuration(item.id).destinations || {}).some(key => key.startsWith(sid + '/')))?.id;
  }
  return registry.get(id && registry.list().some(item => item.id === id) ? id : undefined);
}

// Operation-style call ({operation: 'QUEUE', target, ...}) mapped onto the connector interface.
async function call(request, {landscapeId} = {}) {
  const landscape = landscapeFor(request, landscapeId), connector = forLandscape(landscape);
  if (connector.call) return connector.call(landscape, request);
  const r = request;
  switch (r.operation) {
    case 'PING': return connector.ping(landscape);
    case 'LANDSCAPE': return {landscape: await connector.layout(landscape)};
    case 'CATALOG': return {requests: await connector.catalog(landscape)};
    case 'QUEUE': return {queue: await connector.queue(landscape, r.target), target: r.target};
    case 'DETAIL': return connector.details(landscape, r.transportId);
    case 'OBJECTS': return connector.objects(landscape, r.transportIds);
    case 'IMPORTED': return connector.imported(landscape, r.target, r.transportIds);
    case 'IMPORT_BATCH': return connector.importBatch(landscape, r.target, r.transportIds, r.operationIds);
    case 'IMPORT': return connector.importOne(landscape, r.target, r.transportId, r.operationId, r);
    case 'LOG': return connector.log(landscape, r.target, r.operationId, r.transportId);
    case 'CAPABILITIES': return connector.capabilities(landscape, r.target);
    case 'ADD_QUEUE': return connector.addQueue(landscape, r);
    default: throw Object.assign(new Error('This landscape type does not support ' + r.operation + '.'), {status: 409});
  }
}

module.exports = {types, forType, forLandscape, landscapeFor, call, CONNECTORS};
