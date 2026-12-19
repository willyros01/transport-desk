'use strict';
// TD Simulator · ticket simulator (lab only). Implements ONLY what Transport Desk uses, with the documented shapes:
//   Jira Cloud (https://127.0.0.1:8791): GET /browse/{key} (page) · GET /rest/api/3/myself ·
//     GET /rest/api/3/issue/{key}[?expand=changelog] · POST /rest/api/3/issue/{key}/comment (Atlassian Document Format)
//     Basic auth: account email + API token. Errors: {"errorMessages":[...],"errors":{}}
//   ServiceNow (https://127.0.0.1:8792): GET /nav_to.do?uri=change_request.do?sysparm_query=number=… (page) ·
//     GET/PATCH /api/now/table/change_request · GET /api/now/table/sysapproval_approver
//     Basic auth: user + password. Results {"result":…}; errors {"error":{"message","detail"},"status":"failure"}
// Lab-only page buttons act as a chosen TD person: Approve / Reject (ServiceNow approval record) and
// Move to status … (Jira transition), so approvals in the ticket can be tested.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {randomUUID} = require('node:crypto');
const lab = require('./setup.cjs');

const root = path.resolve(process.argv[2] || path.join(require('node:os').homedir(), '.td-rfc-lab', 'tickets'));
const STATUSES = [['To Do', '10000', 'new', 'To Do'], ['In Progress', '3', 'indeterminate', 'In Progress'], ['Approved', '10001', 'indeterminate', 'In Progress'],
  ['Rejected', '10002', 'done', 'Done'], ['Done', '10003', 'done', 'Done']];
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

(async () => {
  const config = await lab.prepare(root);
  const dataFile = path.join(root, 'data.json');
  let data = lab.read(dataFile);
  const save = () => lab.write(dataFile, data);
  const apiCalls = {jira: 0, servicenow: 0};   // lab-only counter (GET /lab/stats), so a test can see that TD made no calls
  // 0.5.7.3: the people are the real TD people (read again on every page and call, so people added in TD appear at once);
  // TD itself calls the APIs with the one technical API account.
  const asPerson = p => ({key: p.identity, name: p.name, email: p.identity, accountId: '712020:' + lab.sysId('jira-' + p.identity).slice(0, 24),
    userSysId: lab.sysId('user-' + p.identity), serviceNowUser: p.identity});
  const tdPeople = () => lab.tdPeople().map(asPerson);
  const apiPerson = {key: 'api', ...config.api};
  const everyone = () => [...tdPeople(), apiPerson];
  const nameOf = identity => tdPeople().find(item => item.key === identity)?.name || identity;
  const tls = {key: fs.readFileSync(path.join(config.tlsDir, 'server.key')), cert: fs.readFileSync(path.join(config.tlsDir, 'server.crt')), minVersion: 'TLSv1.2'};

  function send(response, status, body, type = 'application/json;charset=UTF-8') {
    response.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
    response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  }
  async function readBody(request) {
    let text = '';
    for await (const chunk of request) { text += chunk; if (text.length > 256 * 1024) throw Error('too large'); }
    return text;
  }
  function basic(request) {
    const match = /^Basic ([A-Za-z0-9+/=]+)$/.exec(request.headers.authorization || '');
    if (!match) return null;
    const decoded = Buffer.from(match[1], 'base64').toString('utf8'), at = decoded.indexOf(':');
    return at < 0 ? null : {user: decoded.slice(0, at), secret: decoded.slice(at + 1)};
  }
  const page = (title, body) => '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(title) + '</title>' +
    '<style>body{font:16px/1.45 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1d2d3e;background:#f5f6f7;margin:0}header{background:#fff;border-bottom:1px solid #d9dee3;padding:10px 16px;font-weight:700}' +
    'main{max-width:760px;margin:0 auto;padding:16px}.card{background:#fff;border:1px solid #d9dee3;border-radius:12px;padding:14px 16px;margin:0 0 12px}h1{font-size:1.3em;margin:0 0 4px}.meta{color:#556b82;font-size:.9em}' +
    '.st{display:inline-block;border-radius:6px;padding:2px 8px;background:#ebf8ff;color:#0064d9;font-weight:600}ol{padding-left:1.2em;margin:6px 0}li{margin:4px 0;white-space:pre-line}form{display:flex;flex-wrap:wrap;gap:8px;align-items:center}' +
    'select,button{font:inherit;min-height:44px;padding:6px 12px;border-radius:8px;border:1px solid #89919a;background:#fff}button{background:#0064d9;color:#fff;border-color:#0064d9}button.reject{background:#fff;color:#aa0808;border-color:#aa0808}</style>' +
    '<header>' + escape(title.split(' · ')[0]) + ' · TD Simulator lab</header><main>' + body + '</main></html>';
  const noPeople = '<p class="meta">No TD people found on this computer. Add people in Transport Desk first (TD Server keeps them in ' + escape(lab.tdDataFile()) + ').</p>';
  const peopleOptions = (selected, blank) => (blank ? '<option value="">' + escape(blank) + '</option>' : '') +
    tdPeople().map(person => '<option value="' + escape(person.key) + '"' + (person.key === selected ? ' selected' : '') + '>' + escape(person.name) + ' (' + escape(person.key) + ')</option>').join('');
  const personSelect = selected => tdPeople().length ? '<label>Act as <select name="person">' + peopleOptions(selected) + '</select></label>' : noPeople;
  const assignedTo = ticket => ticket.assignee ? escape(nameOf(ticket.assignee)) : 'Unassigned';
  // 0.5.7.3: more lab tickets on demand (the list page has "Add 5 lab tickets"), so the lab never runs out.
  const TITLES = ['Pricing report update', 'Sales configuration update', 'Dictionary activation test', 'Purchase order layout', 'Month-end close fix',
    'Credit limit check', 'Invoice output form', 'Delivery block rule', 'Tax code mapping', 'Vendor master field', 'Payment run variant',
    'Material type setting', 'Cost center report', 'Goods receipt message', 'Billing document split', 'Sales order workflow'];
  const title = () => TITLES[Math.floor(Math.random() * TITLES.length)];
  const generateForm = async request => { const form = new URLSearchParams(await readBody(request)), assignee = String(form.get('assignee') || '').toLowerCase();
    return {count: Math.min(50, Math.max(1, Number(form.get('count')) || 5)), assignee: tdPeople().some(person => person.key === assignee) ? assignee : ''}; };
  const addForm = action => '<form method="post" action="' + action + '"><input type="hidden" name="count" value="5"><label>Assigned to <select name="assignee">' +
    peopleOptions('', 'Unassigned') + '</select></label><button>Add 5 lab tickets</button></form>';
  const adfText = doc => (doc?.content || []).map(block => (block.content || []).map(item => item.text || '').join('')).join('\n');

  // ---- Jira Cloud ---------------------------------------------------------------------------------------------
  const jiraBase = 'https://127.0.0.1:' + config.jiraPort;
  const jiraUser = person => ({self: jiraBase + '/rest/api/3/user?accountId=' + encodeURIComponent(person.accountId), accountId: person.accountId, emailAddress: person.email,
    avatarUrls: {}, displayName: person.name, active: true, timeZone: 'Etc/UTC', accountType: 'atlassian'});
  const statusJson = name => { const [, id, key, category] = STATUSES.find(item => item[0] === name) || STATUSES[0];
    return {self: jiraBase + '/rest/api/3/status/' + id, description: '', iconUrl: '', name, id, statusCategory: {self: jiraBase + '/rest/api/3/statuscategory/' + key, id: 1, key, colorName: 'blue-gray', name: category}}; };
  const jiraError = (response, status, message) => send(response, status, {errorMessages: [message], errors: {}});
  const issueOf = key => data.jira.issues.find(issue => issue.key.toLowerCase() === String(key).toLowerCase());
  function issueJson(issue, expand) {
    const out = {expand: 'renderedFields,names,schema,operations,editmeta,changelog,versionedRepresentations', id: issue.id, self: jiraBase + '/rest/api/3/issue/' + issue.id, key: issue.key,
      fields: {summary: issue.summary, status: statusJson(issue.status), assignee: issue.assignee ? jiraUser(asPerson({identity: issue.assignee, name: nameOf(issue.assignee)})) : null, created: issue.created, updated: issue.histories.at(-1)?.created || issue.created}};
    if (expand.includes('changelog')) out.changelog = {startAt: 0, maxResults: issue.histories.length, total: issue.histories.length, histories: issue.histories};
    return out;
  }
  function jiraPage(issue) {
    const moves = issue.histories.map(history => escape(history.author.displayName) + ' moved it to ' + escape(history.items[0].toString) + ' · ' + escape(history.created.slice(0, 16).replace('T', ' ')) + ' UTC');
    const comments = issue.comments.map(comment => escape(adfText(comment.body)) + '\n<span class="meta">' + escape(comment.author.displayName) + ' · ' + escape(comment.created.slice(0, 16).replace('T', ' ')) + ' UTC</span>');
    return page(issue.key + ' · Jira', '<div class="card"><p class="meta">' + escape(issue.key) + '</p><h1>' + escape(issue.summary) + '</h1><p>Status <span class="st" id="status">' + escape(issue.status) + '</span> · Assigned to ' + assignedTo(issue) + '</p></div>' +
      '<div class="card"><b>Approvals (status changes)</b><ol id="approvals">' + (moves.map(item => '<li>' + item + '</li>').join('') || '<li class="meta">None yet</li>') + '</ol></div>' +
      '<div class="card"><b>Comments</b><ol id="comments">' + (comments.map(item => '<li>' + item + '</li>').join('') || '<li class="meta">None yet</li>') + '</ol></div>' +
      '<div class="card"><b>Lab</b><form method="post" action="/lab/jira/' + encodeURIComponent(issue.key) + '">' + personSelect(issue.assignee) +
      '<label>Move to status <select name="status">' + STATUSES.map(([name]) => '<option>' + name + '</option>').join('') + '</select></label><button>Move</button></form></div>');
  }
  async function jira(request, response) {
    const url = new URL(request.url, jiraBase);
    let match;
    if (request.method === 'GET' && url.pathname === '/') return send(response, 200, page('Jira', '<div class="card"><h1>Lab tickets</h1><ol>' + data.jira.issues.map(issue => '<li><a href="/browse/' + issue.key + '">' + issue.key + '</a> ' + escape(issue.summary) + ' <span class="st">' + escape(issue.status) + '</span> <span class="meta">' + assignedTo(issue) + '</span></li>').join('') + '</ol>' + addForm('/lab/jira-generate') + '</div>'), 'text/html; charset=utf-8');
    if (request.method === 'POST' && url.pathname === '/lab/jira-generate') {
      const {count, assignee} = await generateForm(request);
      let last = Math.max(100, ...data.jira.issues.map(issue => Number(issue.key.split('-')[1]) || 0));
      for (let i = 0; i < count; i++) { last++; data.jira.issues.push({id: String(10000 + last), key: 'LAB-' + last, summary: title(), status: 'To Do', assignee, created: lab.jiraTime(), histories: [], comments: []}); }
      save(); console.log('Lab Jira: added ' + count + ' lab tickets (up to LAB-' + last + ').');
      response.writeHead(303, {Location: '/'}).end(); return;
    }
    if (request.method === 'GET' && (match = /^\/browse\/([^/]+)$/.exec(url.pathname))) {
      const issue = issueOf(decodeURIComponent(match[1]));
      return issue ? send(response, 200, jiraPage(issue), 'text/html; charset=utf-8') : send(response, 404, page('Jira', '<div class="card"><h1>Issue does not exist</h1></div>'), 'text/html; charset=utf-8');
    }
    if (request.method === 'POST' && (match = /^\/lab\/jira\/([^/]+)$/.exec(url.pathname))) {
      const form = new URLSearchParams(await readBody(request)), issue = issueOf(decodeURIComponent(match[1])), person = tdPeople().find(item => item.key === form.get('person'));
      const status = STATUSES.find(item => item[0] === form.get('status'));
      if (!issue || !person || !status) return send(response, 400, page('Jira', '<div class="card">Choose a TD person and a status.</div>'), 'text/html; charset=utf-8');
      const from = STATUSES.find(item => item[0] === issue.status);
      issue.histories.push({id: String(20000 + data.jira.issues.reduce((n, item) => n + item.histories.length, 0)), author: jiraUser(person), created: lab.jiraTime(),
        items: [{field: 'status', fieldtype: 'jira', fieldId: 'status', from: from[1], fromString: from[0], to: status[1], toString: status[0]}]});
      issue.status = status[0]; save();
      console.log('Lab Jira: ' + person.name + ' moved ' + issue.key + ' to ' + status[0] + '.');
      response.writeHead(303, {Location: '/browse/' + encodeURIComponent(issue.key)}).end(); return;
    }
    if (request.method === 'GET' && url.pathname === '/lab/stats') return send(response, 200, apiCalls);
    if (!url.pathname.startsWith('/rest/api/3/')) return jiraError(response, 404, 'Not found.');
    apiCalls.jira++;
    const login = basic(request), person = login && login.user.toLowerCase() === apiPerson.email && login.secret === apiPerson.jiraToken ? apiPerson : null;
    if (!person) return jiraError(response, 401, 'Client must be authenticated to access this resource.');
    if (request.method === 'GET' && url.pathname === '/rest/api/3/myself') return send(response, 200, jiraUser(person));
    if ((match = /^\/rest\/api\/3\/issue\/([^/]+)(\/comment)?$/.exec(url.pathname))) {
      const issue = issueOf(decodeURIComponent(match[1]));
      if (!issue) return jiraError(response, 404, 'Issue does not exist or you do not have permission to see it.');
      if (!match[2] && request.method === 'GET') return send(response, 200, issueJson(issue, (url.searchParams.get('expand') || '').split(',')));
      if (match[2] && request.method === 'POST') {
        let input;
        try { input = JSON.parse(await readBody(request)); } catch { return send(response, 400, {errorMessages: ['Unexpected character in the request body.'], errors: {}}); }
        if (input?.body?.type !== 'doc' || input.body.version !== 1 || !Array.isArray(input.body.content) || !adfText(input.body).trim())
          return send(response, 400, {errorMessages: [], errors: {comment: 'Comment body is not valid!'}});
        const created = lab.jiraTime(), id = String(30000 + issue.comments.length + data.jira.issues.indexOf(issue) * 1000);
        const comment = {self: jiraBase + '/rest/api/3/issue/' + issue.id + '/comment/' + id, id, author: jiraUser(person), body: input.body, updateAuthor: jiraUser(person), created, updated: created, jsdPublic: true};
        issue.comments.push(comment); save();
        console.log('Lab Jira: comment on ' + issue.key + ' by ' + person.name + '.');
        return send(response, 201, comment);
      }
    }
    return jiraError(response, 404, 'Not found.');
  }

  // ---- ServiceNow -----------------------------------------------------------------------------------------------
  const snBase = 'https://127.0.0.1:' + config.serviceNowPort;
  const snError = (response, status, message, detail) => send(response, status, {error: {message, detail}, status: 'failure'});
  const changeOf = number => data.servicenow.changes.find(change => change.number.toLowerCase() === String(number).toLowerCase());
  const reference = (table, value) => value ? {link: snBase + '/api/now/table/' + table + '/' + value, value} : '';
  const userRecord = id => { const person = everyone().find(item => item.userSysId === id); return person ? {sys_id: person.userSysId, user_name: person.serviceNowUser, name: person.name, email: person.email} : {}; };
  function changeRow(change) {
    return {sys_id: change.sys_id, number: change.number, short_description: change.short_description, state: change.state, approval: change.approval, type: 'normal',
      sys_created_on: change.sys_created_on, sys_updated_on: change.sys_updated_on, work_notes: ''};
  }
  function approvalRow(row) {
    return {sys_id: row.sys_id, sysapproval: reference('task', row.sysapproval), document_id: reference('change_request', row.sysapproval), source_table: 'change_request',
      approver: reference('sys_user', row.approver), state: row.state, comments: '', sys_created_on: row.sys_created_on, sys_updated_on: row.sys_updated_on};
  }
  // sysparm_fields with dot-walking: "approver.user_name" is returned as its own flat key.
  function pick(row, fields, references) {
    if (!fields) return row;
    const out = {};
    for (const field of fields.split(',').map(item => item.trim()).filter(Boolean)) {
      const [head, tail] = field.split('.');
      if (tail && references[head]) out[field] = references[head](row)?.[tail] ?? '';
      else if (!tail) out[field] = row[field] ?? '';
    }
    return out;
  }
  function filter(rows, query) {
    const terms = String(query || '').split('^').filter(Boolean).map(term => { const at = term.indexOf('='); return at < 0 ? null : [term.slice(0, at), term.slice(at + 1)]; });
    if (terms.some(term => !term)) return [];
    return rows.filter(row => terms.every(([field, value]) => String(typeof row[field] === 'object' && row[field] ? row[field].value : row[field] ?? '') === value));
  }
  function snPage(change) {
    const approvals = data.servicenow.approvals.filter(row => row.sysapproval === change.sys_id)
      .map(row => escape(userRecord(row.approver).name) + ' · ' + escape(row.state) + ' · ' + escape(row.sys_updated_on) + ' UTC');
    const notes = change.work_notes.map(note => escape(note.value) + '\n<span class="meta">' + escape(note.by) + ' · ' + escape(note.at) + ' UTC</span>');
    return page(change.number + ' · ServiceNow', '<div class="card"><p class="meta">Change request ' + escape(change.number) + '</p><h1>' + escape(change.short_description) + '</h1><p>Approval <span class="st" id="status">' + escape(change.approval) + '</span></p></div>' +
      '<div class="card"><b>Approvals</b><ol id="approvals">' + (approvals.map(item => '<li>' + item + '</li>').join('') || '<li class="meta">None yet</li>') + '</ol></div>' +
      '<div class="card"><b>Work notes</b><ol id="comments">' + (notes.map(item => '<li>' + item + '</li>').join('') || '<li class="meta">None yet</li>') + '</ol></div>' +
      '<div class="card"><b>Lab</b><form method="post" action="/lab/servicenow/' + encodeURIComponent(change.number) + '">' + personSelect(change.assignee) +
      '<button name="decision" value="approved">Approve</button><button name="decision" value="rejected" class="reject">Reject</button></form></div>');
  }
  async function servicenow(request, response) {
    const url = new URL(request.url, snBase);
    let match;
    if (request.method === 'GET' && url.pathname === '/') return send(response, 200, page('ServiceNow', '<div class="card"><h1>Lab change requests</h1><ol>' + data.servicenow.changes.map(change => '<li><a href="/nav_to.do?uri=' + encodeURIComponent('change_request.do?sysparm_query=number=' + change.number) + '">' + change.number + '</a> ' + escape(change.short_description) + ' <span class="st">' + escape(change.approval) + '</span> <span class="meta">' + assignedTo(change) + '</span></li>').join('') + '</ol>' + addForm('/lab/servicenow-generate') + '</div>'), 'text/html; charset=utf-8');
    if (request.method === 'POST' && url.pathname === '/lab/servicenow-generate') {
      const {count, assignee} = await generateForm(request);
      let last = Math.max(30000, ...data.servicenow.changes.map(change => Number(change.number.slice(3)) || 0));
      for (let i = 0; i < count; i++) {
        last++; const now = lab.serviceNowTime();
        data.servicenow.changes.push({sys_id: lab.sysId('change-' + last), number: 'CHG' + String(last).padStart(7, '0'), short_description: title(), state: '-3', approval: 'requested', assignee,
          sys_created_on: now, sys_updated_on: now, work_notes: []});
      }
      save(); console.log('Lab ServiceNow: added ' + count + ' change requests (up to CHG' + String(last).padStart(7, '0') + ').');
      response.writeHead(303, {Location: '/'}).end(); return;
    }
    if (request.method === 'GET' && url.pathname === '/nav_to.do') {
      const target = new URL(url.searchParams.get('uri') || '', snBase), number = (target.searchParams.get('sysparm_query') || '').replace(/^number=/, '');
      const change = target.pathname === '/change_request.do' && changeOf(number);
      return change ? send(response, 200, snPage(change), 'text/html; charset=utf-8') : send(response, 404, page('ServiceNow', '<div class="card"><h1>Record not found</h1></div>'), 'text/html; charset=utf-8');
    }
    if (request.method === 'POST' && (match = /^\/lab\/servicenow\/([^/]+)$/.exec(url.pathname))) {
      const form = new URLSearchParams(await readBody(request)), change = changeOf(decodeURIComponent(match[1])), person = tdPeople().find(item => item.key === form.get('person'));
      const decision = form.get('decision');
      if (!change || !person || !['approved', 'rejected'].includes(decision)) return send(response, 400, page('ServiceNow', '<div class="card">Choose a TD person and a decision.</div>'), 'text/html; charset=utf-8');
      const at = lab.serviceNowTime();
      let row = data.servicenow.approvals.find(item => item.sysapproval === change.sys_id && item.approver === person.userSysId);
      if (!row) data.servicenow.approvals.push(row = {sys_id: lab.sysId('approval-' + randomUUID()), sysapproval: change.sys_id, approver: person.userSysId, state: 'requested', sys_created_on: at});
      Object.assign(row, {state: decision, sys_updated_on: at});
      change.approval = data.servicenow.approvals.some(item => item.sysapproval === change.sys_id && item.state === 'rejected') ? 'rejected' : 'approved';
      change.sys_updated_on = at; save();
      console.log('Lab ServiceNow: ' + person.name + ' ' + decision + ' ' + change.number + '.');
      const back = '/nav_to.do?uri=' + encodeURIComponent('change_request.do?sysparm_query=number=' + change.number);
      response.writeHead(303, {Location: back}).end(); return;
    }
    if (request.method === 'GET' && url.pathname === '/lab/stats') return send(response, 200, apiCalls);
    if (!url.pathname.startsWith('/api/now/')) return snError(response, 404, 'Requested URI does not represent any resource', null);
    apiCalls.servicenow++;
    const login = basic(request), person = login && login.user === apiPerson.serviceNowUser && login.secret === apiPerson.serviceNowPassword ? apiPerson : null;
    if (!person) return snError(response, 401, 'User Not Authenticated', 'Required to provide Auth information');
    const limit = Number(url.searchParams.get('sysparm_limit')) || 10000, fields = url.searchParams.get('sysparm_fields');
    if (request.method === 'GET' && url.pathname === '/api/now/table/change_request')
      return send(response, 200, {result: filter(data.servicenow.changes.map(changeRow), url.searchParams.get('sysparm_query')).slice(0, limit).map(row => pick(row, fields, {}))});
    if (request.method === 'GET' && url.pathname === '/api/now/table/sysapproval_approver')
      return send(response, 200, {result: filter(data.servicenow.approvals.map(approvalRow), url.searchParams.get('sysparm_query')).slice(0, limit)
        .map(row => pick(row, fields, {approver: item => userRecord(item.approver.value), sysapproval: item => changeRow(data.servicenow.changes.find(change => change.sys_id === item.sysapproval.value) || {})}))});
    if ((match = /^\/api\/now\/table\/change_request\/([0-9a-f]{32})$/.exec(url.pathname))) {
      const change = data.servicenow.changes.find(item => item.sys_id === match[1]);
      if (!change) return snError(response, 404, 'No Record found', "Record doesn't exist or ACL restricts the record retrieval");
      if (request.method === 'GET') return send(response, 200, {result: pick(changeRow(change), fields, {})});
      if (['PATCH', 'PUT'].includes(request.method)) {
        let input;
        try { input = JSON.parse(await readBody(request)); } catch { return snError(response, 400, 'Exception while reading request', 'The payload is not valid JSON.'); }
        if (typeof input?.work_notes === 'string' && input.work_notes.trim()) change.work_notes.push({value: input.work_notes, by: person.name, at: lab.serviceNowTime()});
        change.sys_updated_on = lab.serviceNowTime(); save();
        console.log('Lab ServiceNow: work note on ' + change.number + ' by ' + person.name + '.');
        return send(response, 200, {result: changeRow(change)});
      }
    }
    return snError(response, 400, 'Invalid table or method', null);
  }

  const serve = (handler, port, label) => new Promise((resolve, reject) => {
    const server = https.createServer(tls, (request, response) => handler(request, response).catch(() => { if (!response.headersSent) send(response, 500, {errorMessages: ['Internal server error.'], errors: {}}); }));
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { console.log('Lab ' + label + ' answering at https://127.0.0.1:' + port); resolve(server); });
  });
  await serve(jira, config.jiraPort, 'Jira');
  await serve(servicenow, config.serviceNowPort, 'ServiceNow');
  console.log('Lab ticket CA certificate (trust it for these addresses in TD Setup): ' + path.join(config.tlsDir, 'root.crt'));
  console.log('Lab ticket API account for TD: Jira ' + apiPerson.email + ' / API token ' + apiPerson.jiraToken + ' · ServiceNow ' + apiPerson.serviceNowUser + ' / password ' + apiPerson.serviceNowPassword);
  console.log('Lab tickets use the TD people in ' + lab.tdDataFile() + ' (' + lab.tdPeople().length + ' now).');
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => process.exit(0));
})().catch(error => { console.error('Lab tickets could not start: ' + error.message); process.exit(1); });
