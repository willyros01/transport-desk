'use strict';
// TD Simulator · pretend SAP Cloud Transport Management (lab only, 0.5.7 item 17) on https://127.0.0.1:8793, HTTPS
// from the simulator's own lab CA. This file prepares the lab (CA, two lab service keys, nodes, a route and sample
// MTA transport requests) and answers the Simulator window (on/off, light, service key, "Upload a lab app").
// The switch is remembered in config.json; off = port closed (a realistic outage).
//
// Two lab service keys, like two service instances in a real BTP subaccount (rights come from the instance plan):
//   operator    plan "standard": read, import, reset, forward, upload
//   exportOnly  plan "export":   upload/export only; import is refused with 403 like the real service
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {randomBytes, randomUUID} = require('node:crypto');

const PORT = 8793, HOST = '127.0.0.1';
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
function write(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try { fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', {mode: 0o600, flag: 'wx'}); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, {force: true}); }
}
function certificatesHelper() {
  for (const candidate of [path.join(__dirname, '..', 'sso', 'shared', 'certificates.cjs'), path.join(__dirname, '..', '..', 'TD-Server', 'shared', 'certificates.cjs')])
    if (fs.existsSync(candidate)) return require(candidate);
  throw Error('The certificate helper of TD Simulator is missing.');
}
const base = port => 'https://' + HOST + ':' + port;
// A service key in the shape of a real cTMS service key: uaa {clientid, clientsecret, url} and uri.
const serviceKey = (config, key) => ({uaa: {clientid: config.keys[key].clientid, clientsecret: config.keys[key].clientsecret, url: base(config.port), identityzone: 'td-lab',
  tenantid: 'td-lab', tenantmode: 'dedicated', xsappname: 'alm-ts-td-lab'}, uri: base(config.port), endpoints: {}, plan: config.keys[key].plan});

function seed() {
  const at = new Date().toISOString();
  const tr = (id, description, owner, file, node, extra = {}) => ({id, nodeId: node, status: 'initial', position: id - 100, archived: false, isTest: false, createdAt: at, queuedAt: at,
    createdBy: 'td-lab-pipeline', createdByNamedUser: owner, description, origin: 'BTP-DEV', entries: [{id: id * 10, storageType: 'FILE', contentType: 'MTA', uri: String(id * 10), fileName: file}], ...extra});
  return {
    nodes: [
      {id: 1, name: 'BTP-DEV', description: 'Development (upload node)', uploadAllowed: true, forwardMode: 'AUTO', importDisabled: false, importDisabledReason: '', virtual: true, autoImport: false, notificationEnabled: false, targets: []},
      {id: 2, name: 'BTP-TEST', description: 'Test subaccount', uploadAllowed: false, forwardMode: 'ON_SUCCESS', importDisabled: false, importDisabledReason: '', virtual: false, autoImport: false, notificationEnabled: false,
        targets: [{contentType: 'MTA', destinationName: 'LAB_TEST_CF', importOptions: {strategy: 'default'}}]},
      {id: 3, name: 'BTP-PROD', description: 'Production subaccount', uploadAllowed: false, forwardMode: 'MANUAL', importDisabled: false, importDisabledReason: '', virtual: false, autoImport: false, notificationEnabled: false,
        targets: [{contentType: 'MTA', destinationName: 'LAB_PROD_CF', importOptions: {strategy: 'default'}}]}],
    routes: [{id: 1, name: 'DEV-TO-TEST', description: 'Development to test', sourceNodeId: 1, targetNodeId: 2}, {id: 2, name: 'TEST-TO-PROD', description: 'Test to production', sourceNodeId: 2, targetNodeId: 3}],
    // Queue entries: one per (request, node). A request moves on by forwarding (node forward mode).
    queue: [tr(101, 'Sales order app 1.4.0', 'ALICE', 'sales-orders_1.4.0.mtar', 2), tr(102, 'Leave request app 2.1.0', 'BOB', 'leave-request_2.1.0.mtar', 2, {labFailIn: 'BTP-TEST'}),
      tr(103, 'Supplier portal 0.9.2', 'CAROL', 'supplier-portal_0.9.2.mtar', 2)],
    files: [], actions: [], next: {request: 104, file: 2000, action: 500, message: 9000}
  };
}
/** CA, lab service keys, nodes and requests; kept across restarts. */
async function prepare(root) {
  fs.mkdirSync(root, {recursive: true, mode: 0o700});
  const configFile = path.join(root, 'config.json'), dataFile = path.join(root, 'data.json'), tlsDir = path.join(root, 'tls');
  await certificatesHelper().ensureCertificates({directory: tlsDir, hostname: HOST, names: [HOST, 'localhost'], ips: [HOST], caName: 'TD Simulator Lab Cloud Transport Management CA'});
  const config = read(configFile) || {enabled: false};
  config.port ||= PORT; config.tlsDir = tlsDir;
  config.keys ||= {
    operator: {plan: 'standard', clientid: 'sb-td-lab-ctms!b' + randomBytes(3).toString('hex'), clientsecret: randomBytes(24).toString('base64url')},
    exportOnly: {plan: 'export', clientid: 'sb-td-lab-ctms-export!b' + randomBytes(3).toString('hex'), clientsecret: randomBytes(24).toString('base64url')}};
  write(configFile, config);
  for (const key of Object.keys(config.keys)) write(path.join(root, 'service-key-' + (key === 'operator' ? 'import' : 'export-only') + '.json'), serviceKey(config, key));
  if (!fs.existsSync(dataFile)) write(dataFile, seed());
  return config;
}
function call(config, method, route, {token, body, form} = {}) {
  const ca = fs.readFileSync(path.join(config.tlsDir, 'root.crt'));
  return new Promise((resolve, reject) => {
    const payload = form ? Buffer.from(form) : body === undefined ? null : Buffer.isBuffer(body.buffer) ? body.buffer : Buffer.from(JSON.stringify(body));
    const headers = {Accept: 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {}), ...(form ? {'Content-Type': 'application/x-www-form-urlencoded'} : {}),
      ...(body?.contentType ? {'Content-Type': body.contentType} : payload && !form ? {'Content-Type': 'application/json'} : {}), ...(payload ? {'Content-Length': payload.length} : {})};
    if (form) headers.Authorization = 'Basic ' + Buffer.from(config.keys.operator.clientid + ':' + config.keys.operator.clientsecret).toString('base64');
    const request = https.request({host: HOST, port: config.port, path: route, method, ca, headers, timeout: 5000}, response => {
      let text = ''; response.setEncoding('utf8'); response.on('data', chunk => { text += chunk; });
      response.on('end', () => { try { resolve({status: response.statusCode, data: text ? JSON.parse(text) : null}); } catch { resolve({status: response.statusCode, data: text}); } });
    });
    request.on('timeout', () => request.destroy(Object.assign(new Error('timeout'), {code: 'ETIMEDOUT'})));
    request.on('error', reject);
    request.end(payload || undefined);
  });
}
async function status(root) {
  const config = read(path.join(root, 'config.json'));
  if (!config?.keys) return {configured: false, enabled: Boolean(config?.enabled), answering: false};
  let answering = false;
  try { answering = (await call(config, 'GET', '/lab/health')).status === 200; } catch {}
  return {configured: true, enabled: config.enabled === true, answering, url: base(config.port), ca: path.join(config.tlsDir, 'root.crt'),
    serviceKeyFile: path.join(root, 'service-key-import.json'), exportOnlyKeyFile: path.join(root, 'service-key-export-only.json'),
    serviceKey: JSON.stringify(serviceKey(config, 'operator'), null, 2), exportOnlyKey: JSON.stringify(serviceKey(config, 'exportOnly'), null, 2)};
}
// "Upload a lab app": what a CI/CD pipeline does with the real API: get a token, POST /v2/files/upload (multipart),
// then POST /v2/nodes/upload to the upload node BTP-DEV; the request then waits in the queue of BTP-TEST.
async function uploadApp(root, {namedUser = 'ALICE', name} = {}) {
  const config = read(path.join(root, 'config.json'));
  const tokenAnswer = await call(config, 'POST', '/oauth/token', {form: 'grant_type=client_credentials'});
  if (tokenAnswer.status !== 200) throw Error('The lab Cloud Transport Management did not give a token (HTTP ' + tokenAnswer.status + ').');
  const token = tokenAnswer.data.access_token, version = '1.0.' + Math.floor(Date.now() / 1000) % 1000, fileName = (name || 'lab-app') + '_' + version + '.mtar';
  const boundary = '----tdlab' + randomBytes(8).toString('hex');
  const multipart = Buffer.concat([Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="namedUser"\r\n\r\n' + namedUser + '\r\n--' + boundary +
    '\r\nContent-Disposition: form-data; name="file"; filename="' + fileName + '"\r\nContent-Type: application/octet-stream\r\n\r\n'), Buffer.from('PK lab MTA archive ' + fileName), Buffer.from('\r\n--' + boundary + '--\r\n')]);
  const file = await call(config, 'POST', '/v2/files/upload', {token, body: {buffer: multipart, contentType: 'multipart/form-data; boundary=' + boundary}});
  if (file.status !== 201) throw Error('File upload failed (HTTP ' + file.status + ').');
  const upload = await call(config, 'POST', '/v2/nodes/upload', {token, body: {nodeName: 'BTP-DEV', contentType: 'MTA', storageType: 'FILE', entries: [{uri: String(file.data.fileId)}],
    description: (name || 'Lab app') + ' ' + version, namedUser}});
  if (upload.status !== 200) throw Error('Node upload failed (HTTP ' + upload.status + ').');
  return upload.data;
}
async function action(root, command, input = {}) {
  if (command === 'ctms-status') { if (!read(path.join(root, 'config.json'))?.keys) await prepare(root); return status(root); }
  if (command === 'ctms-switch') {
    if (typeof input.enabled !== 'boolean') throw Error('Choose On or Off.');
    const config = await prepare(root);
    write(path.join(root, 'config.json'), {...config, enabled: input.enabled});
    if (input.enabled) certificatesHelper().trustOnMac(path.join(root, 'tls'));   // browser opens the node queues page without a warning
    return status(root);
  }
  if (command === 'ctms-upload') return {uploaded: await uploadApp(root, input), ...(await status(root))};
  throw Error('Unknown Cloud Transport Management simulator action.');
}
module.exports = {prepare, status, action, read, write, serviceKey, uploadApp, PORT, HOST};
