'use strict';
// ABAP transport connector: SAP's normal transport system (TMS / tp) through standard RFC, exactly as TD 0.5.6.5.
// Serves every ABAP-based landscape type. Each landscape has its own RFC connection (sap-connection.cjs).
const sap = () => require('../sap-connection.cjs');

const TYPES = [
  {id: 'erp', label: 'ERP (R/3 / S/4HANA)'},
  {id: 'bw', label: 'BW / BW/4HANA'},
  {id: 'crm', label: 'CRM'},
  {id: 'srm', label: 'SRM'},
  {id: 'grc', label: 'GRC'},
  {id: 'solman', label: 'Solution Manager'},
  {id: 'abap', label: 'Other ABAP'}
];

const run = (landscape, request, options = {}) => sap().call(request, {...options, landscapeId: landscape.id});

// tp import steps (TPALOG TRSTEP) in SAP's words. Unknown letters are shown as they are.
const STEP_NAMES = {P: 'test import', L: 'command file import', H: 'dictionary import', A: 'dictionary activation', I: 'main import',
  T: 'table entries import', M: 'enqueue activation', R: 'execution of reports after put (after-import methods)', G: 'generation', V: 'version update', X: 'import of application-defined objects'};

function stepText(row) { return {message: row.TRSTEP + ' ' + row.TRTIME + ' ' + row.TARSYSTEM, code: Number(row.RETCODE)}; }

// BW / BW/4HANA: BW objects carry the after-import method RS_AFTER_IMPORT, which activates them in the target
// system and needs the source-system mapping there (conversion of logical system names). When the import ends with
// return code 8 or higher in that step, say so plainly and show the import-log rows that TD received.
function afterImport(landscape, attempt) {
  if (!attempt || !Number.isInteger(attempt.code)) return null;
  const rows = attempt.evidenceSteps || [];
  // SAP HANA content (HTA / HTA for HDI) is deployed into SAP HANA during the import: a request with HANA content
  // whose post-import step ended with return code 8 or more failed in that deployment.
  if (attempt.hanaContent?.length && attempt.code >= 8 && rows.some(row => row.TRSTEP === 'R' && Number(row.RETCODE) >= 8)) {
    const where = String(attempt.to || '').split('/')[0];
    const extract = rows.map(row => 'Step ' + row.TRSTEP + ' (' + (row.TRSTEP === 'R' ? 'SAP HANA deployment' : STEP_NAMES[row.TRSTEP] || 'import step') + ') in ' + row.TARSYSTEM + (row.TRCLI ? '/' + row.TRCLI : '') + ': return code ' + Number(row.RETCODE));
    if (attempt.message) extract.push('SAP: ' + attempt.message);
    return {status: 'failed', text: 'HANA deployment step failed in ' + where + ' — ask SAP Basis to check the HANA deployment log.', extract};
  }
  if (landscape.type !== 'bw') return null;
  const lines = rows.map(row => 'Step ' + row.TRSTEP + ' (' + (STEP_NAMES[row.TRSTEP] || 'import step') + ') in ' + row.TARSYSTEM + (row.TRCLI ? '/' + row.TRCLI : '') + ': return code ' + Number(row.RETCODE));
  if (attempt.message) lines.push('SAP: ' + attempt.message);
  const system = String(attempt.to || '').split('/')[0];
  if (attempt.code >= 8) {
    const afterStep = rows.some(row => row.TRSTEP === 'R' && Number(row.RETCODE) >= 8) || /RS_AFTER_IMPORT/i.test(attempt.message || '');
    if (!afterStep) return null;
    return {status: 'failed', text: 'BW after-import step failed in ' + system + ' — ask SAP Basis to check the source system mapping and the import log.', extract: lines};
  }
  if (attempt.code === 4) return {status: 'warnings', text: 'Imported with warnings into ' + system + '.', extract: lines};
  return null;
}

module.exports = {
  kind: 'abap', setup: 'abap-rfc', types: TYPES, stepText, afterImport, release: null,
  call: (landscape, request) => run(landscape, request),
  ping: landscape => run(landscape, {operation: 'PING'}),
  layout: async landscape => (await run(landscape, {operation: 'LANDSCAPE'})).landscape,
  catalog: async landscape => (await run(landscape, {operation: 'CATALOG'})).requests,
  queue: async (landscape, target) => (await run(landscape, {operation: 'QUEUE', target})).queue,
  details: (landscape, transportId) => run(landscape, {operation: 'DETAIL', transportId}),
  objects: (landscape, transportIds) => run(landscape, {operation: 'OBJECTS', transportIds}),
  imported: (landscape, target, transportIds) => run(landscape, {operation: 'IMPORTED', target, transportIds}),
  importBatch: (landscape, target, transportIds, operationIds) => run(landscape, {operation: 'IMPORT_BATCH', target, transportIds, operationIds}),
  importOne: (landscape, target, transportId, operationId, extra = {}) => run(landscape, {...extra, operation: 'IMPORT', target, transportId, operationId}),
  progress: (landscape, target, operationId, transportId) => run(landscape, {operation: 'LOG', target, operationId, transportId}),
  log: (landscape, target, operationId, transportId) => run(landscape, {operation: 'LOG', target, operationId, transportId}),
  capabilities: (landscape, target) => run(landscape, target ? {operation: 'CAPABILITIES', target} : {operation: 'CAPABILITIES'}),
  addQueue: (landscape, input) => run(landscape, {operation: 'ADD_QUEUE', transportId: input.transportId, target: input.target, from: input.from, force: input.force, reason: input.reason, actorId: input.actorId}),
  // Setup helpers for the RFC form (only ABAP landscapes have them).
  discover: landscape => run(landscape, {operation: 'DISCOVER'})
};
