'use strict';
// TD Simulator · pretend SAP Cloud Transport Management (lab only). Implements ONLY what Transport Desk and a CI/CD
// pipeline use, with the shapes of SAP's cTMS API v2 (OpenAPI_cTMS_v2.json, see docs/research-hana-btp.md part A):
//   POST /oauth/token (client credentials, Basic auth) · GET /v2/nodes · GET /v2/nodes/{id} · GET /v2/routes ·
//   GET /v2/nodes/{id}/transportRequests?status=in|ru|re|su|sk|wa|er|fa|de · GET .../transportRequests/{trId} ·
//   GET .../transportRequests/{trId}/logs · POST .../transportRequests/import {namedUser, transportRequests} ·
//   POST .../transportRequests/importAll {namedUser} · POST .../transportRequests/reset · GET /v2/actions/{id} ·
//   GET /v2/actions/{id}/logs · POST /v2/files/upload (multipart) · POST /v2/nodes/upload
// Errors: 401/403 {"error","error_description"}; 404/423 {"errorType","message"}. The exact error texts and the
// answer to an invalid request id are not publicly documented: the lab uses plain texts in those documented shapes.
// Rights come from the service instance plan of the key: "standard" may import; "export" may only upload.
// Lab only: GET / (a page with each node's queue and history), GET /lab/health. One lab request (102) fails in
// BTP-TEST so a failed import can be tested.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {randomBytes} = require('node:crypto');
const lab = require('./setup.cjs');

const root = path.resolve(process.argv[2] || path.join(require('node:os').homedir(), '.td-rfc-lab', 'ctms'));
const CODES = {in: 'initial', ru: 'running', re: 'repeat', su: 'succeeded', sk: 'skipped', wa: 'warning', er: 'error', fa: 'fatal', de: 'deleted'};
const IMPORTABLE = ['initial', 'repeat', 'fatal'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

(async () => {
  const config = await lab.prepare(root);
  const dataFile = path.join(root, 'data.json');
  let data = lab.read(dataFile);
  const save = () => lab.write(dataFile, data);
  const tokens = new Map();   // access token -> {key, expires}
  const send = (response, status, body, type = 'application/json;charset=UTF-8') => {
    response.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
    response.end(status === 204 ? undefined : type.startsWith('application/json') ? JSON.stringify(body) : body);
  };
  const unauthorized = (response, status = 401, text = 'Full authentication is required to access this resource') => send(response, status, {error: 'unauthorized', error_description: text});
  const tmsError = (response, status, errorType, message) => send(response, status, {errorType, message});
  async function body(request, limit = 1024 * 1024) {
    const parts = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > limit) throw Error('too large'); parts.push(chunk); }
    return Buffer.concat(parts);
  }
  const now = () => new Date().toISOString();
  const nodeById = id => data.nodes.find(node => String(node.id) === String(id));
  const nodeByName = name => data.nodes.find(node => node.name === name);
  const entriesAt = nodeId => data.queue.filter(entry => entry.nodeId === nodeId).sort((a, b) => a.position - b.position);
  const view = entry => ({id: entry.id, status: entry.status, archived: false, isTest: false, position: entry.position, createdAt: entry.createdAt, queuedAt: entry.queuedAt,
    createdBy: entry.createdBy, createdByNamedUser: entry.createdByNamedUser, description: entry.description, origin: entry.origin,
    entries: entry.entries.map(({id, storageType, contentType, uri}) => ({id, storageType, contentType, uri}))});
  const message = (severity, messageId, text) => ({id: data.next.message++, messageId, severity, message: text, createdAt: now()});

  function forward(entry, node) {
    const route = data.routes.find(item => item.sourceNodeId === node.id);
    if (!route) return;
    const target = nodeById(route.targetNodeId);
    const existing = data.queue.find(item => item.id === entry.id && item.nodeId === target.id);
    if (existing) { if (existing.status !== 'initial') Object.assign(existing, {status: 'repeat', position: Math.max(0, ...entriesAt(target.id).map(item => item.position)) + 1}); return; }
    data.queue.push({...entry, nodeId: target.id, status: 'initial', logs: [], queuedAt: now(), position: Math.max(0, ...entriesAt(target.id).map(item => item.position)) + 1});
  }
  // An import action: running first, then each request in queue order (not in the order given), like the service.
  function startImport(node, ids, namedUser, key) {
    const chosen = entriesAt(node.id).filter(entry => ids.includes(entry.id));
    const action = {id: data.next.action++, type: 'I', status: 'running', startedAt: now(), endedAt: null, triggeredBy: config.keys[key].clientid, triggeredByNamedUser: namedUser || '',
      nodeName: node.name, transportRequests: chosen.map(entry => ({id: entry.id, status: 'running', entities: entry.entries.map(item => ({id: item.id, fileName: item.fileName, uri: item.uri, status: 'running'}))})), logs: []};
    for (const entry of chosen) entry.status = 'running';
    data.actions.push(action); save();
    setTimeout(() => {
      for (const entry of chosen) {
        const failed = entry.labFailIn === node.name, file = entry.entries[0]?.fileName || 'content';
        const messages = [message('I', 'TRANSPORTREQUEST_START', 'Import of transport request ' + entry.id + ' started'), message('I', 'DEPLOYMENT_STARTED', 'Deployment of ' + file + ' to destination ' + (node.targets[0]?.destinationName || node.name) + ' started')];
        if (failed) messages.push(message('E', 'DEPLOYMENT_FAILED', 'Deployment of ' + file + ' failed: service binding "leave-db" could not be created in the target space (lab)'));
        else messages.push(message('I', 'DEPLOYMENT_FINISHED', 'Deployment of ' + file + ' finished successfully'));
        messages.push(message(failed ? 'E' : 'I', 'TRANSPORTREQUEST_END', 'Import of transport request ' + entry.id + ' finished with status ' + (failed ? 'Error' : 'Succeeded')));
        entry.status = failed ? 'error' : 'succeeded';
        entry.logs = [...(entry.logs || []), {actionId: action.id, actionType: 'I', status: entry.status, actionStartedAt: action.startedAt, actionTriggeredBy: action.triggeredBy,
          actionTriggeredByNamedUser: action.triggeredByNamedUser, messages, entities: []}];
        action.logs.push({transportRequestId: entry.id, status: entry.status, messages, entities: []});
        const item = action.transportRequests.find(tr => tr.id === entry.id);
        item.status = entry.status; for (const entity of item.entities) entity.status = entry.status;
        if (node.forwardMode === 'POST_IMPORT' || (['AUTO', 'ON_SUCCESS'].includes(node.forwardMode) && !failed)) forward(entry, node);
      }
      action.status = action.transportRequests.some(item => item.status === 'error') ? 'error' : 'succeeded';
      action.endedAt = now(); save();
    }, 1500);
    return action;
  }
  function multipart(raw, type) {
    const boundary = /boundary=([^;]+)/.exec(type || '')?.[1];
    if (!boundary) return null;
    const out = {};
    for (const part of raw.toString('latin1').split('--' + boundary)) {
      const name = /name="([^"]+)"/.exec(part)?.[1];
      if (!name) continue;
      const value = part.slice(part.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '');
      out[name] = name === 'file' ? {fileName: /filename="([^"]+)"/.exec(part)?.[1] || 'upload.mtar', size: value.length} : value;
    }
    return out;
  }
  function labPage() {
    const rows = data.nodes.map(node => {
      const list = entriesAt(node.id).map(entry => '<li><b>' + entry.id + '</b> ' + escape(entry.description) + ' · ' + escape(entry.createdByNamedUser) + ' · <span class="st">' + escape(entry.status) + '</span>' +
        (entry.logs?.length ? '<br><span class="meta">' + escape(entry.logs.at(-1).messages.filter(item => item.severity === 'E').map(item => item.message).join(' ') || 'Last import ' + entry.logs.at(-1).status) + '</span>' : '') + '</li>').join('');
      return '<div class="card"><h2>' + escape(node.name) + '</h2><p class="meta">' + escape(node.description) + ' · forward mode ' + escape(node.forwardMode) + '</p><ol>' + (list || '<li class="meta">No transport requests</li>') + '</ol></div>';
    }).join('');
    return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cloud Transport Management · TD Simulator lab</title>' +
      '<style>body{font:16px/1.45 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1d2d3e;background:#f5f6f7;margin:0}header{background:#fff;border-bottom:1px solid #d9dee3;padding:10px 16px;font-weight:700}' +
      'main{max-width:760px;margin:0 auto;padding:16px}.card{background:#fff;border:1px solid #d9dee3;border-radius:12px;padding:14px 16px;margin:0 0 12px}h2{font-size:1.15em;margin:0}.meta{color:#556b82}' +
      '.st{display:inline-block;border-radius:6px;padding:0 8px;background:#ebf8ff;color:#0064d9;font-weight:600}ol{padding-left:1.2em;margin:6px 0}li{margin:6px 0}</style>' +
      '<header>Cloud Transport Management · TD Simulator lab</header><main>' + rows + '</main></html>';
  }

  async function handle(request, response) {
    const url = new URL(request.url, 'https://' + lab.HOST + ':' + config.port);
    if (request.method === 'GET' && url.pathname === '/') return send(response, 200, labPage(), 'text/html;charset=UTF-8');
    if (request.method === 'GET' && url.pathname === '/lab/health') return send(response, 200, {ok: true});
    if (request.method === 'POST' && url.pathname.replace(/\/$/, '') === '/oauth/token') {
      const raw = (await body(request, 8192)).toString('utf8'), form = new URLSearchParams(raw);
      const grant = form.get('grant_type') || url.searchParams.get('grant_type');
      const match = /^Basic ([A-Za-z0-9+/=]+)$/.exec(request.headers.authorization || '');
      const [id, secret] = match ? Buffer.from(match[1], 'base64').toString('utf8').split(':') : [form.get('client_id'), form.get('client_secret')];
      const key = Object.keys(config.keys).find(name => config.keys[name].clientid === id && config.keys[name].clientsecret === secret);
      if (grant !== 'client_credentials') return send(response, 400, {error: 'unsupported_grant_type', error_description: 'Unsupported grant type'});
      if (!key) return unauthorized(response, 401, 'Bad credentials');
      const token = randomBytes(32).toString('base64url');
      tokens.set(token, {key, expires: Date.now() + 3600_000});
      return send(response, 200, {access_token: token, token_type: 'bearer', expires_in: 3599, scope: 'alm-ts!t1.' + config.keys[key].plan, jti: randomBytes(8).toString('hex')});
    }
    if (!url.pathname.startsWith('/v2/')) return tmsError(response, 404, 'NotFound', 'Not found');
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization || '')?.[1], session = bearer && tokens.get(bearer);
    if (!session || session.expires < Date.now()) return unauthorized(response);
    const plan = config.keys[session.key].plan, mayImport = ['standard', 'transport_operator'].includes(plan), mayUpload = ['standard', 'export'].includes(plan);
    const parts = url.pathname.split('/').filter(Boolean).slice(1);   // after "v2"
    if (request.method === 'GET') {
      if (parts.length === 1 && parts[0] === 'nodes') return send(response, 200, {nodes: data.nodes.map(({labFailIn, ...node}) => node)});
      if (parts.length === 1 && parts[0] === 'routes') return send(response, 200, {routes: data.routes});
      if (parts[0] === 'actions' && parts[1]) {
        const action = data.actions.find(item => String(item.id) === parts[1]);
        if (!action) return tmsError(response, 404, 'NotFound', 'Transport action ' + parts[1] + ' does not exist');
        const {logs, ...rest} = action;
        return parts[2] === 'logs' ? send(response, 200, {logs}) : send(response, 200, rest);
      }
      if (parts[0] === 'nodes' && parts[1]) {
        const node = nodeById(parts[1]);
        if (!node) return tmsError(response, 404, 'NotFound', 'Node ' + parts[1] + ' does not exist');
        if (parts.length === 2) return send(response, 200, node);
        if (parts[2] === 'transportRequests' && parts.length === 3) {
          const code = url.searchParams.get('status');
          if (!code) return tmsError(response, 400, 'BadRequest', 'Parameter status is required');
          const wanted = code.split(',').map(item => CODES[item.trim()]).filter(Boolean);
          return send(response, 200, {transportRequests: entriesAt(node.id).filter(entry => wanted.includes(entry.status)).map(view)});
        }
        if (parts[2] === 'transportRequests' && parts[3]) {
          const entry = entriesAt(node.id).find(item => String(item.id) === parts[3]);
          if (!entry) return tmsError(response, 404, 'NotFound', 'Transport request ' + parts[3] + ' is not in the queue of node ' + node.name);
          if (parts[4] === 'logs') return send(response, 200, {logs: entry.logs || []});
          return send(response, 200, {...view(entry), entries: entry.entries.map(item => ({...item, objectsMetadata: [{name: item.fileName, type: 'MTA'}]}))});
        }
      }
      return tmsError(response, 404, 'NotFound', 'Not found');
    }
    if (request.method !== 'POST') return tmsError(response, 405, 'MethodNotAllowed', 'Method not allowed');
    if (parts[0] === 'files' && parts[1] === 'upload') {
      if (!mayUpload) return unauthorized(response, 403, 'Access is denied');
      const form = multipart(await body(request), request.headers['content-type']);
      if (!form?.file) return send(response, 400, {errorType: 'TsBadRequestException', message: 'Parameter file is missing'});
      const file = {fileId: data.next.file++, fileName: form.file.fileName, namedUser: form.namedUser || ''};
      data.files.push(file); save();
      return send(response, 201, {fileId: file.fileId, fileName: file.fileName});
    }
    let input = {};
    try { const raw = await body(request, 64 * 1024); input = raw.length ? JSON.parse(raw.toString('utf8')) : {}; }
    catch { return send(response, 400, {errorType: 'TsBadRequestException', message: 'The request body is not valid JSON'}); }
    if (parts[0] === 'nodes' && parts[1] === 'upload') {
      if (!mayUpload) return unauthorized(response, 403, 'Access is denied');
      const node = nodeByName(input.nodeName), files = (input.entries || []).map(item => data.files.find(file => String(file.fileId) === String(item.uri)));
      if (!node) return tmsError(response, 404, 'NotFound', 'Node ' + input.nodeName + ' does not exist');
      if (!node.uploadAllowed) return tmsError(response, 422, 'UploadNotAllowed', 'Upload is not allowed to node ' + node.name);
      if (!files.length || files.some(file => !file)) return tmsError(response, 404, 'NotFound', 'File not found');
      const id = data.next.request++, at = now();
      const entry = {id, status: 'initial', archived: false, isTest: false, createdAt: at, queuedAt: at, createdBy: config.keys[session.key].clientid, createdByNamedUser: input.namedUser || '',
        description: input.description || '', origin: node.name, entries: files.map(file => ({id: data.next.file++, storageType: 'FILE', contentType: input.contentType || 'MTA', uri: String(file.fileId), fileName: file.fileName}))};
      const queueEntries = [];
      for (const route of data.routes.filter(item => item.sourceNodeId === node.id)) {
        const target = nodeById(route.targetNodeId), position = Math.max(0, ...entriesAt(target.id).map(item => item.position)) + 1;
        data.queue.push({...entry, nodeId: target.id, position, logs: []});
        queueEntries.push({nodeId: target.id, nodeName: target.name, queueId: data.next.message++});
      }
      save();
      return send(response, 200, {transportRequestId: id, transportRequestDescription: entry.description, queueEntries});
    }
    if (parts[0] === 'nodes' && parts[2] === 'transportRequests' && ['import', 'importAll', 'reset'].includes(parts[3])) {
      if (!mayImport) return unauthorized(response, 403, 'Access is denied');
      const node = nodeById(parts[1]);
      if (!node) return tmsError(response, 404, 'NotFound', 'Node ' + parts[1] + ' does not exist');
      if (parts[3] === 'reset') {
        const ids = (input.transportRequests || []).map(Number);
        for (const entry of entriesAt(node.id).filter(item => ids.includes(item.id) && ['error', 'succeeded', 'skipped'].includes(item.status))) entry.status = 'repeat';
        save(); return send(response, 204);
      }
      if (data.actions.some(action => action.nodeName === node.name && action.status === 'running')) return tmsError(response, 423, 'Locked', 'Another import is running for node ' + node.name);
      const importable = entriesAt(node.id).filter(entry => IMPORTABLE.includes(entry.status));
      let ids;
      if (parts[3] === 'importAll') ids = importable.map(entry => entry.id);
      else {
        ids = (input.transportRequests || []).map(Number);
        if (!ids.length) return send(response, 400, {errorType: 'TsBadRequestException', message: 'Parameter transportRequests is missing'});
        const missing = ids.find(id => !importable.some(entry => entry.id === id));
        if (missing !== undefined) return tmsError(response, 404, 'NotFound', 'Transport request ' + missing + ' cannot be imported from the queue of node ' + node.name);
      }
      if (!ids.length) return tmsError(response, 404, 'NotFound', 'No transport requests to import in node ' + node.name);
      const action = startImport(node, ids, input.namedUser, session.key);
      return send(response, 200, {actionId: action.id, monitoringURL: '/v2/actions/' + action.id});
    }
    return tmsError(response, 404, 'NotFound', 'Not found');
  }

  const tls = {key: fs.readFileSync(path.join(config.tlsDir, 'server.key')), cert: fs.readFileSync(path.join(config.tlsDir, 'server.crt')), minVersion: 'TLSv1.2'};
  https.createServer(tls, (request, response) => handle(request, response).catch(() => { if (!response.headersSent) tmsError(response, 500, 'TsInternalServerErrorException', 'The application has encountered an unexpected error.'); }))
    .listen(config.port, lab.HOST, () => console.log('Lab Cloud Transport Management answering on https://' + lab.HOST + ':' + config.port));
})().catch(error => { console.error('Lab Cloud Transport Management could not start: ' + error.message); process.exit(1); });
