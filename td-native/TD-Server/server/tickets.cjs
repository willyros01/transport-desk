'use strict';
// Ticket numbers and Jira / ServiceNow links (0.5.7 item 10). An OPERATIONS setting: it is kept in its own file,
// never in the setup decisions of commission.cjs, so saving it never pauses operations.
//   None (default) · Jira · ServiceNow · Other: a link address containing {ticket} (HTTPS only).
//   Optional CA file trusted for that address only, "Ticket required", "Post status to the ticket",
//   and the API account (Jira: account email + API token; ServiceNow: user + password; secret kept in the vault).
// Only real, documented calls are made:
//   Jira Cloud REST v3:  GET /rest/api/3/myself · GET /rest/api/3/issue/{key}?expand=changelog ·
//                        POST /rest/api/3/issue/{key}/comment (body in Atlassian Document Format)
//   ServiceNow Table API: GET /api/now/table/change_request?sysparm_query=number=… ·
//                        PATCH /api/now/table/change_request/{sys_id} {work_notes} ·
//                        GET /api/now/table/sysapproval_approver?sysparm_query=sysapproval=…
// TD contains no simulator logic: the lab answers exactly like the real products.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {createHash, X509Certificate} = require('node:crypto');
const {storeRoot, read, write, error} = require('./model.cjs');
const vault = require('./vault.cjs');

const file = path.join(storeRoot, 'tickets.json');
const SYSTEMS = ['none', 'jira', 'servicenow', 'other'];
const NAMES = {none: 'None', jira: 'Jira', servicenow: 'ServiceNow', other: 'the ticket system'};
const TICKET = /^[A-Za-z0-9._-]{1,40}$/;
const DEFAULTS = {system: 'none', link: '', ca: '', required: false, postStatus: false, postStatusSince: null, account: '',
  approvedStatus: 'Approved', rejectedStatus: 'Rejected', alertMinutes: 30, checkMinutes: 1};

// The clock of the ticket checks. Tests move it forward with TD_TEST_CLOCK: the path of a file holding an offset
// in milliseconds (never set in a real installation).
function now() {
  const source = process.env.TD_TEST_CLOCK;
  if (!source) return Date.now();
  try { const offset = Number(fs.readFileSync(source, 'utf8').trim()); return Date.now() + (Number.isFinite(offset) ? offset : 0); }
  catch { return Date.now(); }
}

function settings() {
  const saved = fs.existsSync(file) ? read(file) : {};
  return {...DEFAULTS, ...saved, system: SYSTEMS.includes(saved.system) ? saved.system : 'none'};
}
function secret() { try { return vault.open().ticketSecret || ''; } catch { return ''; } }
const name = (value = settings()) => NAMES[value.system] || 'the ticket system';
const apiSystem = value => ['jira', 'servicenow'].includes(value.system);
/** Jira or ServiceNow with an API account and its secret saved. */
function apiReady(value = settings()) { return apiSystem(value) && Boolean(value.link && value.account && secret()); }
function apiOrigin(value = settings()) { try { return new URL(value.link.replace('{ticket}', 'X')).origin; } catch { return ''; } }

function cleanTicket(input) {
  const ticket = typeof input === 'string' ? input.trim() : '';
  if (ticket && !TICKET.test(ticket)) throw error(400, 'Enter a ticket number of up to 40 letters, digits, - _ or . (for example PROJ-123 or CHG0012345).');
  return ticket;
}
function link(ticket, value = settings()) {
  if (!ticket || value.system === 'none' || !value.link) return '';
  return value.link.replaceAll('{ticket}', encodeURIComponent(ticket));
}
function certificates(pem) {
  const blocks = String(pem || '').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  if (!blocks.length) throw error(400, 'The CA file must contain a certificate in PEM format (-----BEGIN CERTIFICATE-----).');
  for (const block of blocks) {
    try { new X509Certificate(block); } catch { throw error(400, 'The CA file contains a certificate TD cannot read.'); }
  }
  return blocks.join('\n') + '\n';
}

function publicSettings(value = settings()) {
  const {ca, ...rest} = value;
  let caSubject = '';
  if (ca) try { caSubject = new X509Certificate(ca).subject.replace(/\n/g, ', '); } catch {}
  return {...rest, caInstalled: Boolean(ca), caSubject, secretSaved: Boolean(secret()), apiReady: apiReady(value), systemName: name(value), apiOrigin: apiOrigin(value)};
}

/**
 * Save the ticket settings. guard(next) may refuse a change (for example turning the API off while approvers
 * approve in the ticket). The secret is never returned and never logged.
 */
function save(input, actor, guard = () => {}) {
  const current = settings();
  const system = input.system;
  if (!SYSTEMS.includes(system)) throw error(400, 'Choose the ticket system: None, Jira, ServiceNow or Other.');
  const text = (key, max) => { const value = typeof input[key] === 'string' ? input[key].trim() : ''; if (value.length > max || /[\x00-\x1f]/.test(value)) throw error(400, 'Shorten the ' + key + ' entry.'); return value; };
  const next = {...current, system};
  if (system === 'none') Object.assign(next, {link: '', required: false, postStatus: false});
  else {
    const address = text('link', 500);
    let url;
    try { url = new URL(address.replace('{ticket}', 'X')); } catch { throw error(400, 'Enter the link address, for example https://your-site.atlassian.net/browse/{ticket}.'); }
    if (url.protocol !== 'https:' || url.username || url.password) throw error(400, 'The link address must start with https:// and contain no user name or password.');
    if (!address.includes('{ticket}')) throw error(400, 'The link address must contain {ticket} where the ticket number goes.');
    next.link = address;
    if (typeof input.required === 'boolean') next.required = input.required;
    next.postStatus = apiSystem(next) && input.postStatus === true;
  }
  if (input.removeCa === true) next.ca = '';
  else if (typeof input.ca === 'string' && input.ca.trim()) { if (input.ca.length > 65536) throw error(400, 'The CA file is too large.'); next.ca = certificates(input.ca); }
  if (apiSystem(next)) {
    next.account = text('account', 250);
    if (system === 'jira') {
      next.approvedStatus = text('approvedStatus', 60) || 'Approved';
      next.rejectedStatus = text('rejectedStatus', 60) || 'Rejected';
      if (next.approvedStatus.toLowerCase() === next.rejectedStatus.toLowerCase()) throw error(400, 'Choose different Jira statuses for approved and rejected.');
    }
  } else next.account = '';
  for (const [key, low, high, label] of [['alertMinutes', 10, 240, 'Email administrators when the ticket system is down for 10 to 240 minutes.'], ['checkMinutes', 1, 60, 'Check the tickets every 1 to 60 minutes.']]) {
    if (input[key] === undefined) continue;
    const value = Number(input[key]);
    if (!Number.isInteger(value) || value < low || value > high) throw error(400, label);
    next[key] = value;
  }
  if (next.postStatus && !current.postStatus) next.postStatusSince = new Date(now()).toISOString();
  if (!next.postStatus) next.postStatusSince = null;
  const newSecret = typeof input.secret === 'string' ? input.secret : '';
  if (newSecret.length > 512 || /[\r\n]/.test(newSecret)) throw error(400, 'The API token or password is too long.');
  const removeSecret = input.removeSecret === true || !apiSystem(next);
  if (next.postStatus && !next.account) throw error(400, 'Enter the API account to post status to the ticket.');
  if (next.postStatus && !newSecret && (removeSecret || !secret())) throw error(400, 'Enter the API token or password to post status to the ticket.');
  guard({...next, secretWillExist: !removeSecret && Boolean(newSecret || secret()) && Boolean(next.account)});
  next.changedBy = actor?.id || null; next.changedAt = new Date().toISOString();
  write(file, next);
  if (newSecret || removeSecret) {
    const store = vault.open();
    if (newSecret && !removeSecret) store.ticketSecret = newSecret; else delete store.ticketSecret;
    vault.save(store);
  }
  return publicSettings(next);
}

// ---- HTTPS calls (CA trusted for this address only) -----------------------------------------------------------
const agents = new Map();
function agentFor(origin, ca) {
  const key = origin + ' ' + (ca ? createHash('sha256').update(ca).digest('hex') : 'system');
  if (!agents.has(key)) agents.set(key, new https.Agent(ca ? {ca, keepAlive: false} : {keepAlive: false}));
  return agents.get(key);
}
const CERTIFICATE_CODES = /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|ALTNAME|ERR_TLS/;
/** A failure in plain words; outage = the system cannot be used (unreachable, timeouts, 5xx, certificate, sign-in). */
function failure(value, kind, text, status) { return Object.assign(new Error(text), {ticketKind: kind, outage: kind !== 'ticket', status}); }
function request(value, method, route, body, {secretOverride, timeout = 10_000} = {}) {
  const origin = apiOrigin(value), host = origin ? new URL(origin).host : '', system = name(value);
  const password = secretOverride ?? secret();
  return new Promise((resolve, reject) => {
    if (!origin) return reject(failure(value, 'setup', 'Enter the link address of ' + system + ' first.'));
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const call = https.request(origin + route, {method, agent: agentFor(origin, value.ca), headers: {
      Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(value.account + ':' + password).toString('base64'),
      ...(payload ? {'Content-Type': 'application/json', 'Content-Length': payload.length} : {})}}, response => {
      const parts = []; let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size > 2_000_000) call.destroy(Object.assign(new Error('too large'), {code: 'ETOOBIG'})); else parts.push(chunk); });
      response.on('end', () => {
        let data = null;
        try { data = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {}
        const status = response.statusCode;
        if (status >= 200 && status < 300) return resolve({status, data});
        const detail = data?.errorMessages?.[0] || data?.error?.message || '';
        if (status === 401) return reject(failure(value, 'auth', system + ' at ' + host + ' refused the sign-in of ' + value.account + '. Check the account and the ' + (value.system === 'jira' ? 'API token' : 'password') + '.', status));
        if (status >= 500 || status === 429) return reject(failure(value, 'server', system + ' at ' + host + ' answered with an error (HTTP ' + status + ')' + (detail ? ': ' + detail : '') + '.', status));
        if (status === 404) return reject(failure(value, 'ticket', detail || 'Not found.', status));
        if (status === 403) return reject(failure(value, 'ticket', 'The account ' + value.account + ' may not do this in ' + system + (detail ? ': ' + detail : '.'), status));
        reject(failure(value, 'ticket', system + ' refused the request (HTTP ' + status + ')' + (detail ? ': ' + detail : '') + '.', status));
      });
    });
    call.setTimeout(timeout, () => call.destroy(Object.assign(new Error('timeout'), {code: 'ETIMEDOUT'})));
    call.on('error', problem => {
      const code = String(problem.code || '');
      if (code === 'ETIMEDOUT') return reject(failure(value, 'timeout', system + ' at ' + host + ' did not answer within ' + Math.round(timeout / 1000) + ' seconds.'));
      if (code === 'ECONNREFUSED') return reject(failure(value, 'unreachable', 'TD cannot reach ' + system + ' at ' + host + ': the connection was refused.'));
      if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return reject(failure(value, 'unreachable', 'TD cannot find ' + host + '. Check the link address and the network.'));
      if (CERTIFICATE_CODES.test(code)) return reject(failure(value, 'certificate', 'TD does not trust the certificate of ' + host + '. Add the ticket service certificate (CA file) your company uses for it.'));
      reject(failure(value, 'unreachable', 'TD cannot reach ' + system + ' at ' + host + ' (' + (code || 'network error') + ').'));
    });
    call.end(payload || undefined);
  });
}

/** Test connection: Jira GET /rest/api/3/myself; ServiceNow a light GET on change_request (sysparm_limit=1). */
async function testConnection(input) {
  const value = input || settings();
  if (!apiSystem(value)) return {ok: true, text: value.system === 'none' ? 'No ticket system is set up.' : 'Links only: TD makes no calls to ' + name(value) + '.'};
  if (!value.account || !(value.secret || secret())) return {ok: false, text: 'Enter the API account and its ' + (value.system === 'jira' ? 'API token' : 'password') + ' first.'};
  const options = value.secret ? {secretOverride: value.secret} : {};
  const host = new URL(apiOrigin(value) || 'https://invalid').host;
  try {
    if (value.system === 'jira') {
      const {data} = await request(value, 'GET', '/rest/api/3/myself', undefined, options);
      return {ok: true, text: 'Connected to Jira at ' + host + ' as ' + (data?.displayName || data?.emailAddress || value.account) + '.'};
    }
    await request(value, 'GET', '/api/now/table/change_request?sysparm_limit=1&sysparm_fields=sys_id', undefined, options);
    return {ok: true, text: 'Connected to ServiceNow at ' + host + ' as ' + value.account + '.'};
  } catch (problem) {
    return {ok: false, text: problem.ticketKind === 'ticket' ? name(value) + ' at ' + host + ': ' + problem.message : problem.message, kind: problem.ticketKind};
  }
}

// ---- Status notes ------------------------------------------------------------------------------------------
const adf = text => ({type: 'doc', version: 1, content: text.split('\n').filter(Boolean).map(line => ({type: 'paragraph', content: [{type: 'text', text: line}]}))});
async function serviceNowChange(value, number) {
  const query = encodeURIComponent('number=' + number);
  const {data} = await request(value, 'GET', '/api/now/table/change_request?sysparm_query=' + query + '&sysparm_fields=sys_id,number,state,approval&sysparm_limit=1');
  const record = Array.isArray(data?.result) ? data.result[0] : null;
  if (!record?.sys_id) throw failure(value, 'ticket', 'Change ' + number + ' was not found in ServiceNow.', 404);
  return record;
}
async function postNote(ticket, text, value = settings()) {
  if (value.system === 'jira') {
    try { await request(value, 'POST', '/rest/api/3/issue/' + encodeURIComponent(ticket) + '/comment', {body: adf(text)}); }
    catch (problem) { if (problem.status === 404) throw failure(value, 'ticket', 'Issue ' + ticket + ' was not found in Jira (or the account may not see it).', 404); throw problem; }
    return;
  }
  if (value.system === 'servicenow') {
    const change = await serviceNowChange(value, ticket);
    await request(value, 'PATCH', '/api/now/table/change_request/' + encodeURIComponent(change.sys_id), {work_notes: text});
    return;
  }
  throw failure(value, 'setup', 'No ticket system with an API account is set up.');
}

// ---- Approvals in the ticket ---------------------------------------------------------------------------------
const jiraTime = value => Date.parse(String(value || '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
const serviceNowTime = value => Date.parse(String(value || '').replace(' ', 'T') + 'Z');
/** Decisions recorded in the ticket: [{login, accountId, decision: 'approved'|'rejected', at (ms)}], oldest first. */
async function ticketDecisions(ticket, value = settings()) {
  if (value.system === 'jira') {
    let data;
    try { ({data} = await request(value, 'GET', '/rest/api/3/issue/' + encodeURIComponent(ticket) + '?expand=changelog&fields=status,summary')); }
    catch (problem) { if (problem.status === 404) throw failure(value, 'ticket', 'Issue ' + ticket + ' was not found in Jira (or the account may not see it).', 404); throw problem; }
    const out = [];
    for (const history of data?.changelog?.histories || []) for (const item of history.items || []) {
      if (item.field !== 'status') continue;
      const to = String(item.toString || '').toLowerCase();
      const decision = to === value.approvedStatus.toLowerCase() ? 'approved' : to === value.rejectedStatus.toLowerCase() ? 'rejected' : '';
      if (decision) out.push({login: String(history.author?.emailAddress || '').toLowerCase(), accountId: String(history.author?.accountId || ''),
        name: history.author?.displayName || '', decision, at: jiraTime(history.created)});
    }
    return {status: data?.fields?.status?.name || '', decisions: out.filter(item => Number.isFinite(item.at)).sort((a, b) => a.at - b.at)};
  }
  if (value.system === 'servicenow') {
    const change = await serviceNowChange(value, ticket);
    const query = encodeURIComponent('sysapproval=' + change.sys_id);
    const {data} = await request(value, 'GET', '/api/now/table/sysapproval_approver?sysparm_query=' + query + '&sysparm_fields=approver.user_name,approver.email,state,sys_updated_on');
    const decisions = (Array.isArray(data?.result) ? data.result : []).filter(row => ['approved', 'rejected'].includes(row.state))
      .map(row => ({login: String(row['approver.user_name'] || '').toLowerCase(), email: String(row['approver.email'] || '').toLowerCase(), accountId: '', name: '', decision: row.state, at: serviceNowTime(row.sys_updated_on)}))
      .filter(item => Number.isFinite(item.at)).sort((a, b) => a.at - b.at);
    return {status: change.approval || '', decisions};
  }
  throw failure(value, 'setup', 'No ticket system with an API account is set up.');
}

module.exports = {now, settings, publicSettings, save, apiReady, apiOrigin, name, cleanTicket, link, TICKET,
  testConnection, postNote, ticketDecisions, request};
