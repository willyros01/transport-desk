'use strict';
// TD Simulator · ticket simulator (lab only, 0.5.7 item 11): a pretend Jira on https://127.0.0.1:8791 and a pretend
// ServiceNow on https://127.0.0.1:8792, HTTPS from the simulator's own lab CA. This file prepares the lab (CA,
// the API account TD uses, the ready-made tickets) and answers the Simulator window (on/off, light, credentials).
// The switch is remembered in config.json; off = both ports closed (a realistic outage).
// 0.5.7.3: the people in the lab tickets are the real TD people, read from TD Server's people list on this computer
// (company sign-in people by their sign-in email, local people by their TD email). There are no made-up lab people;
// only one technical API account, the way a company gives TD a service account in Jira or ServiceNow.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {randomBytes, randomUUID, createHash} = require('node:crypto');

const JIRA_PORT = 8791, SERVICENOW_PORT = 8792, HOST = '127.0.0.1';
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
function write(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try { fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', {mode: 0o600, flag: 'wx'}); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, {force: true}); }
}
const sysId = seed => createHash('sha256').update(seed).digest('hex').slice(0, 32);
// TD Server's people list on this computer (TD_LAB_TD_DATA = TD Server's data folder, for tests).
function tdDataFile() {
  const os = require('node:os');
  const folder = process.env.TD_LAB_TD_DATA || path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS' : '.transportdesk-cs', 'data');
  return path.join(folder, 'access.json');
}
/** Enabled TD people with an email: {identity, name}. Only names and emails are read, never passwords. */
function tdPeople() {
  let users = [];
  try { users = JSON.parse(fs.readFileSync(tdDataFile(), 'utf8')).users || []; } catch { return []; }
  const seen = new Set(), out = [];
  for (const user of users) {
    if (!user?.enabled) continue;
    const identity = String(user.login || user.ssoLink?.login || user.email || '').trim().toLowerCase();
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    out.push({identity, name: String(user.name || user.id || identity)});
  }
  return out;
}
const serviceNowTime = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const jiraTime = (ms = Date.now()) => new Date(ms).toISOString().replace('Z', '+0000');

function certificatesHelper() {
  for (const candidate of [path.join(__dirname, '..', 'sso', 'shared', 'certificates.cjs'), path.join(__dirname, '..', '..', 'TD-Server', 'shared', 'certificates.cjs')])
    if (fs.existsSync(candidate)) return require(candidate);
  throw Error('The certificate helper of TD Simulator is missing.');
}
function seed() {
  const created = Date.now();
  const summaries = ['Pricing report update', 'Sales configuration update', 'Dictionary activation test', 'Purchase order layout', 'Month-end close fix'];
  return {
    jira: {issues: summaries.map((summary, index) => ({id: String(10101 + index), key: 'LAB-' + (101 + index), summary, status: 'To Do', created: jiraTime(created), histories: [], comments: []}))},
    servicenow: {
      changes: summaries.map((summary, index) => ({sys_id: sysId('change-' + index), number: 'CHG003000' + (index + 1), short_description: summary, state: '-3', approval: 'requested',
        sys_created_on: serviceNowTime(created), sys_updated_on: serviceNowTime(created), work_notes: []})),
      approvals: []}
  };
}
/** CA, lab people, credentials and tickets; kept across restarts. */
async function prepare(root) {
  fs.mkdirSync(root, {recursive: true, mode: 0o700});
  const configFile = path.join(root, 'config.json'), dataFile = path.join(root, 'data.json'), tlsDir = path.join(root, 'tls');
  await certificatesHelper().ensureCertificates({directory: tlsDir, hostname: HOST, names: [HOST, 'localhost'], ips: [HOST], caName: 'TD Simulator Lab Tickets CA'});
  const config = read(configFile) || {enabled: false};
  delete config.people;   // 0.5.7.2 and older: made-up lab people (no longer used)
  config.api ||= {name: 'Transport Desk (API account)', email: 'transport-desk@lab.test', accountId: '712020:' + randomUUID(), userSysId: sysId('user-transport-desk-api'),
    jiraToken: 'ATATT3x' + randomBytes(24).toString('base64url'), serviceNowUser: 'transport.desk', serviceNowPassword: randomBytes(12).toString('base64url')};
  config.jiraPort ||= JIRA_PORT; config.serviceNowPort ||= SERVICENOW_PORT; config.tlsDir = tlsDir;
  write(configFile, config);
  if (!fs.existsSync(dataFile)) write(dataFile, seed());
  return config;
}
function probe(port, ca) {
  return new Promise(resolve => {
    const request = https.get({host: HOST, port, path: '/', ca, timeout: 1200}, response => { response.resume(); resolve(response.statusCode < 500); });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}
async function status(root) {
  const config = read(path.join(root, 'config.json'));
  if (!config?.api) return {configured: false, enabled: Boolean(config?.enabled), answering: false};
  const caFile = path.join(config.tlsDir, 'root.crt'), ca = fs.existsSync(caFile) ? fs.readFileSync(caFile) : undefined;
  const [jira, servicenow] = await Promise.all([probe(config.jiraPort, ca), probe(config.serviceNowPort, ca)]);
  return {configured: true, enabled: config.enabled === true, answering: jira && servicenow, jira: {url: 'https://' + HOST + ':' + config.jiraPort, answering: jira},
    servicenow: {url: 'https://' + HOST + ':' + config.serviceNowPort, answering: servicenow}, ca: caFile,
    jiraLink: 'https://' + HOST + ':' + config.jiraPort + '/browse/{ticket}',
    serviceNowLink: 'https://' + HOST + ':' + config.serviceNowPort + '/nav_to.do?uri=change_request.do?sysparm_query=number={ticket}',
    api: {jiraEmail: config.api.email, jiraToken: config.api.jiraToken, serviceNowUser: config.api.serviceNowUser, serviceNowPassword: config.api.serviceNowPassword},
    tdPeople: tdPeople(), tdData: tdDataFile()};
}
async function action(root, command, input = {}) {
  if (command === 'tickets-status') { if (!read(path.join(root, 'config.json'))?.api) await prepare(root); return status(root); }
  if (command === 'tickets-switch') {
    if (typeof input.enabled !== 'boolean') throw Error('Choose On or Off.');
    const config = await prepare(root);
    write(path.join(root, 'config.json'), {...config, enabled: input.enabled});
    if (input.enabled) certificatesHelper().trustOnMac(config.tlsDir);   // browser opens the lab pages without a warning
    return status(root);
  }
  throw Error('Unknown ticket simulator action.');
}
module.exports = {prepare, status, action, read, write, tdPeople, tdDataFile, serviceNowTime, jiraTime, sysId};
