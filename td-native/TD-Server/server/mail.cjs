'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash, createHmac, randomBytes, timingSafeEqual} = require('node:crypto');
const {storeRoot, write, read, requests, getRequest, decide, snapshot} = require('./model.cjs');
const {accounts, mayApprove, channel, approvalPolicy, emailSettings} = require('./access.cjs');
const {createMailConfig} = require('./mail-config.cjs');
const plain = require('./plain.cjs');
// 0.5.7: the ticket of a request, as a line in every email about it (the link is built from the current setting).
const ticketLine = record => { if (!record?.ticket) return ''; const url = require('./tickets.cjs').link(record.ticket); return 'Ticket: ' + record.ticket + (url ? ' ' + url : ''); };
const directory = path.join(storeRoot, 'approval-mail');
const lifetime = 48 * 3600_000;
const version = 3;
const invalidDemoAddress = address => address.toLowerCase().endsWith('@example.invalid');

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
}

function createMail(mode, {isOperational = () => false, publicOrigin = '', pendingOverlap = new Set()} = {}) {
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  const keyFile = path.join(directory, 'approval-link.key');
  try { fs.writeFileSync(keyFile, randomBytes(32), {flag: 'wx', mode: 0o600}); }
  catch (failure) { if (failure.code !== 'EEXIST') throw failure; }
  const key = fs.readFileSync(keyFile);
  if (key.length !== 32) throw new Error('The approval email key is invalid.');

  const config = createMailConfig();
  let mailService = null;
  const verificationFile = path.join(directory, 'commission-verification.json');
  const noticeDirectory = path.join(directory, 'notifications');
  fs.mkdirSync(noticeDirectory, {recursive: true, mode: 0o700});
  const adminDirectory = path.join(directory, 'admin-alerts');
  fs.mkdirSync(adminDirectory, {recursive: true, mode: 0o700});
  const batchDirectory = path.join(directory, 'batches');
  fs.mkdirSync(batchDirectory, {recursive: true, mode: 0o700});
  let noticeDeliveryRunning = false;

  function connectMailbox() {
    const connection = config.connection();
    mailService?.transport.close();
    if (!connection) {
      mailService = null;
      return;
    }
    const {from, replyTo, smtp, imap, graph, workspace, gatewayToken} = connection;
    const service = {from, replyTo, gatewayToken};
    service.verificationKey = createHash('sha256').update(JSON.stringify(connection)).digest('hex');
    const handleReply = reply => {
      if (service === mailService) return processReply(reply);
    };
    if (graph) {
      const client = require('./graph-mail.cjs').createGraphMail(graph, handleReply);
      service.transport = client;
      service.inbox = client;
      service.key = JSON.stringify(['graph', replyTo, graph.tenantId, graph.clientId]);
    } else if (workspace) {
      const client = require('./workspace-mail.cjs').createWorkspaceMail(workspace, handleReply);
      service.transport = client;
      service.inbox = client;
      service.key = JSON.stringify(['workspace', replyTo, workspace.serviceAccount]);
    } else {
      service.transport = require('nodemailer').createTransport({...smtp, requireTLS: !smtp.secure,
        disableFileAccess: true, disableUrlAccess: true, connectionTimeout: 8000,
        greetingTimeout: 8000, socketTimeout: 10_000});
      if (imap) {
        service.inbox = require('./inbox.cjs').createInbox(imap, handleReply);
        service.key = JSON.stringify([replyTo, imap.host, imap.port, imap.user, imap.mailbox]);
      } else {
        service.key = JSON.stringify(['gateway', replyTo]);
        service.gatewayStatus = {mailbox: replyTo, gateway: true, lastChecked: null};
      }
    }
    mailService = service;
    service.inbox?.poll();
  }

  function acceptsGateway(header) {
    if (!mailService?.gatewayToken) return false;
    const expected = Buffer.from('Bearer ' + mailService.gatewayToken);
    return header.length === expected.length && timingSafeEqual(header, expected);
  }

  async function receiveGateway(source, header) {
    const service = mailService;
    const reply = await require('./inbox.cjs').parseReply(source);
    if (service !== mailService || !acceptsGateway(header)) return;
    if (reply) await processReply(reply);
    service.gatewayStatus.lastChecked = new Date().toISOString();
  }

  // Production approvals that need a fresh company sign-in (MFA) are decided in TD only, never by email.
  function emailAllowed(record) {
    return !require('./policy.cjs').isProductionRoute(record.route) || !approvalPolicy().requirePrdMfa;
  }
  function signature(message, verb) {
    return createHmac('sha256', key).update(JSON.stringify([version, message.id, message.requestId,
      message.userId, message.role, message.to, message.expiresAt, verb])).digest('hex');
  }
  function replyLink(message, verb, replyTo) {
    const subject = 'TD-REPLY ' + verb + ' ' + message.id + '.' + signature(message, verb);
    return 'mailto:' + encodeURIComponent(replyTo).replace('%40', '@') +
      '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent('Reason: ');
  }
  // A short reference in the subject lets a plain reply ("APPROVE", "REJECT and a reason") find its request.
  // It is signed like the prefilled links, so only the emailed approver can use it, and only once.
  function reference(message) {
    return message.id.slice(0, 12) + createHmac('sha256', key).update(JSON.stringify(['reference', version, message.id,
      message.requestId, message.userId, message.role, message.to])).digest('hex').slice(0, 20);
  }
  const production = record => require('./policy.cjs').isProductionRoute(record.route);
  // What, where, who, why and when: one "Label: value" line each (the HTML email shows them as a table).
  function approvalText(record, role) {
    const lines = [];
    if (record.force?.enabled) lines.push('FORCED TRANSPORT REQUEST: this moves a transport back.');
    lines.push(record.requesterName + ' asks to import a transport into ' + (production(record) ? 'production' : record.route.to) + '.');
    lines.push('Transport: ' + record.transportId + (record.transportDescription ? ' ' + record.transportDescription : ''));
    lines.push('Route: ' + plain.routeLabel(record.route));
    lines.push('Owner: ' + (record.sapOwner || 'not known'));
    lines.push('Reason: ' + record.reason);
    if (record.ticket) lines.push(ticketLine(record));
    if (Number.isInteger(record.objectCount)) lines.push('Contents: ' + record.objectCount + (record.objectCount === 1 ? ' object' : ' objects') + (record.hanaContent?.length ? ' · HANA content: package ' + record.hanaContent.join(', ') : ''));
    lines.push('Imports: ' + (Date.parse(record.runAt) <= Date.now() ? 'at the next enabled run after approval' : 'no earlier than ' + plain.when(record.runAt) + ' once approved'));
    if (role && role !== 'Transport Approver') lines.push('Your step: ' + role);
    for (const warning of record.overlap?.warnings || []) lines.push('Warning: ' + warning.text);
    return lines.join('\n');
  }
  const rowPattern = /^(Transport|Route|Owner|Reason|Ticket|Contents|Imports|Your step): (.*)$/;
  // A ticket row is a link to the ticket (opens Jira, ServiceNow or the company's ticket system).
  const rowValue = (label, value) => { const [ticket, url] = value.split(' '); return label === 'Ticket' && /^https:\/\//.test(url || '') ? '<a href="' + escapeHtml(url) + '">' + escapeHtml(ticket) + '</a>' : escapeHtml(value); };
  function htmlBody(text) {
    const lines = text.split('\n'), rows = lines.filter(line => rowPattern.test(line)), other = lines.filter(line => !rowPattern.test(line));
    const cell = 'padding:4px 10px 4px 0;vertical-align:top';
    return other.filter(line => !line.startsWith('Warning: ')).map(line => '<p style="margin:0 0 10px">' + escapeHtml(line) + '</p>').join('') +
      '<table role="presentation" style="border:1px solid #d9dee3;border-radius:10px;border-collapse:separate;padding:10px 14px;width:100%;font-size:16px">' +
      rows.map(line => { const [, label, value] = line.match(rowPattern); return '<tr><td style="' + cell + ';color:#556b82;white-space:nowrap">' + escapeHtml(label) + '</td><td style="' + cell + '">' + rowValue(label, value) + '</td></tr>'; }).join('') + '</table>' +
      other.filter(line => line.startsWith('Warning: ')).map(line => '<p style="background:#fff8d6;border-left:4px solid #e76500;padding:10px 12px;border-radius:6px;margin:12px 0">' + escapeHtml(line.slice(9)) + '</p>').join('');
  }
  const button = (href, label, style) => '<a style="display:inline-block;width:46%;margin:12px 2% 0 0;padding:12px 0;border-radius:8px;text-align:center;font-weight:700;font-size:17px;text-decoration:none;' + style + '" href="' + escapeHtml(href) + '">' + label + '</a>';
  const wrap = inner => '<div style="font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.45;color:#1d2d3e;max-width:560px">' + inner + '</div>';
  function render(message, replyTo, reminder = '') {
    const instruction = 'Or just reply to this email:\nAPPROVE\nor REJECT and your reason';
    const footer = 'Works from any mail app: iPhone Mail, Gmail, Outlook, Yahoo. You do not need a Transport Desk account.';
    const text = [reminder, message.text, instruction, footer].filter(Boolean).join('\n\n');
    const approve = replyLink(message, 'APPROVE', replyTo), reject = replyLink(message, 'REJECT', replyTo);
    return {
      text: text + '\n\nApprove: ' + approve + '\n\nReject: ' + reject,
      html: wrap((reminder ? '<p style="padding:10px;background:#fff8d6">' + escapeHtml(reminder) + '</p>' : '') + htmlBody(message.text) +
        button(approve, 'Approve', 'background:#0064d9;color:#fff') + button(reject, 'Reject', 'border:1px solid #aa0808;color:#aa0808') +
        '<p style="background:#ebf8ff;border-radius:10px;padding:12px 14px;margin:16px 0;white-space:pre-line"><strong>Or just reply to this email:</strong>\nAPPROVE\nor REJECT and your reason</p>' +
        '<p style="color:#556b82;font-size:15px">' + escapeHtml(footer) + '</p>')
    };
  }
  function uniqueAddress(user, users) {
    return user.email && !users.some(item => item.id !== user.id && item.enabled && item.email.toLowerCase() === user.email.toLowerCase());
  }
  // Approval emails go only to approvers set to "Email" (email-only approvers always are).
  function eligible(user, record, message, users) {
    return record && user && mayApprove(user, record) && channel(user, record) === 'email' && user.email === message.to &&
      uniqueAddress(user, users) && record.route.approvers[record.approvals.length] === message.role && emailAllowed(record);
  }
  function records() {
    return fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
      .map(name => read(path.join(directory, name))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  function reconcile() {
    if (!isOperational()) return;
    const users = accounts();
    const settings = emailSettings();
    for (const record of requests()) {
      if (pendingOverlap.has(record.id) || !emailAllowed(record)) continue;
      const role = record.route.approvers[record.approvals.length];
      for (const user of users.filter(item => uniqueAddress(item, users) && channel(item, record) === 'email' && mayApprove(item, record))) {
        const id = createHash('sha256').update(JSON.stringify([version, record.id, role, user.id, user.email, 'reply'])).digest('hex');
        const file = path.join(directory, id + '.json');
        const send = mailService && !invalidDemoAddress(user.email);
        if (fs.existsSync(file)) {
          const existing = read(file);
          if (send && (existing.status === 'Preview' || existing.mailboxKey !== mailService.key)) {
            write(file, {...existing, status: 'Queued', attempts: 0, nextAttempt: null, reminder: null,
              mailboxKey: mailService.key, expiresAt: new Date(Date.now() + lifetime).toISOString()});
          }
          continue;
        }
        const message = {version, id, batch:record.requestBatch, requestId: record.id, userId: user.id, role, channel: 'reply', to: user.email,
          expiresAt: new Date(Date.now() + lifetime).toISOString(), senderName: settings.senderName,
          createdAt: new Date().toISOString(), status: send ? 'Queued' : 'Preview', mailboxKey: send ? mailService.key : null, attempts: 0};
        message.subject = 'Approve ' + record.transportId + ' into ' + record.route.to.split('/')[0] + '?' + (production(record) ? ' (Production)' : '') +
          ' [Ref TD-REPLY-' + reference(message) + ']';
        message.text = approvalText(record, role);
        write(file, message);
      }
    }
  }
  function messages() {
    return [...records().map(message => ({subject: message.subject, status: message.version === version ? message.status : 'Superseded',
      to: message.to, role: message.role, text: message.text})),
      ...notices().map(message => ({subject: message.subject, status: message.status, to: message.to, role: message.audience === 'mover' ? 'Mover failure' : message.audience === 'approver' ? 'Approver confirmation' : 'Requester notification', text: message.text})),
      ...adminAlerts().map(message => ({subject: message.subject, status: message.status, to: message.to, role: message.audience || 'Administrator alert',
        text: message.text.replace(/set-password=\S+/g, 'set-password=…')}))]; // a set-password link is for its person only
  }
  function notices() {
    return fs.readdirSync(noticeDirectory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => read(path.join(noticeDirectory, name))).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||(a.sequence||0)-(b.sequence||0));
  }
  // Confirmation emails in plain words: to the requester through the whole life of a request, and to each
  // approver after their own decision and after the import.
  const decisionEvents = ['approved', 'rejected', 'withdrawn'];
  const noticeId = (requestId, event, email) =>
    createHash('sha256').update(JSON.stringify([requestId, event, email])).digest('hex');

  function reconcileBatchDecisions(records, reachable) {
    const batches = new Map();
    for (const record of records) {
      if (!record.requestBatch) continue;
      const key = JSON.stringify([record.requesterId, record.requestBatch]);
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(record);
    }
    const batched = new Set();
    const legacy = new Map();
    for (const notice of notices()) {
      if (notice.audience !== 'requester' ||
          !decisionEvents.includes(notice.event || notice.subject.split(' — ').at(-1))) continue;
      if (!legacy.has(notice.requestId)) legacy.set(notice.requestId, []);
      legacy.get(notice.requestId).push(notice);
    }
    for (const [key, members] of batches) {
      if (members.length < 2) continue;
      for (const record of members) {
        batched.add(record.id);
        for (const notice of legacy.get(record.id) || []) {
          if (['Queued', 'Retry'].includes(notice.status))
            write(path.join(noticeDirectory, notice.id + '.json'), {...notice, status:'Superseded'});
        }
      }
      if (members.some(record => pendingOverlap.has(record.id))) continue;
      const person = reachable(members[0].requesterId);
      if (!person) continue;
      const id = createHash('sha256').update('requester-batch-decision:' + key).digest('hex');
      const file = path.join(noticeDirectory, id + '.json');
      if (fs.existsSync(file)) continue;
      const rows = members.map(record => {
        const label = record.transportId + ' (' + plain.routeLabel(record.route) + ')';
        if (record.cancellation) return {event:'withdrawn', text:label + ' — Withdrawn. ' + record.cancellation.reason};
        if (record.override) return {event:'approved', text:label + ' — Approved by emergency override.'};
        if (record.rejection) return {event:'rejected', text:label + ' — Rejected. Reason: ' + record.rejection.reason};
        if (record.approvals.length === record.route.approvers.length)
          return {event:'approved', text:label + (record.route.approvers.length ? ' — Approved by ' +
            plain.names(record.approvals.map(entry => entry.actorName)) + '.' : ' — No approval required.')};
        return null;
      });
      if (rows.some(row => !row) || members.every(record => !record.route.approvers.length)) continue;
      if (members.every((record, index) => (legacy.get(record.id) || []).some(notice => notice.status === 'Sent' &&
          notice.id === noticeId(record.id, rows[index].event, person.email)))) continue;
      write(file, {id, to:person.email, userId:person.id, audience:'requester', event:'batch-decision',
        subject:'Transport Desk: batch approval results', text:rows.map(row => row.text).join('\n'),
        sequence:2, createdAt:new Date().toISOString(), status:'Queued', attempts:0});
    }
    return batched;
  }
  function reconcileNotices() {
    if (!mailService || !isOperational()) return;
    const state = snapshot(), users = accounts();
    const reachable = id => { const person = users.find(user => user.id === id && user.enabled); return person?.email && !invalidDemoAddress(person.email) ? person : null; };
    const batched = reconcileBatchDecisions(state.requests, reachable);
    const invitations = new Map();
    for (const m of records()) if (m.status === 'Sent') {
      if (!invitations.has(m.requestId)) invitations.set(m.requestId, []);
      invitations.get(m.requestId).push(m);
    }
    for (const record of state.requests) {
      if(pendingOverlap.has(record.id)) continue;
      const label = record.transportId + (record.transportDescription ? ' (' + record.transportDescription + ')' : '');
      const where = plain.routeLabel(record.route);
      const approved = !record.cancellation && (record.override || record.approvals.length === record.route.approvers.length);
      const importAt = Date.parse(record.runAt) <= Date.now() ? 'at the next enabled run' : 'at the first enabled run on or after ' + plain.when(record.runAt);
      const result = state.attempts.find(attempt => attempt.requestId === record.id);
      const resultText = result && plain.resultText({...result, to: record.route.to}) + '.' + (result.code >= 8 ? ' Ask SAP Basis to check the import log. TD does not repeat a failed import by itself.' : '');
      const queue = [];
      const person = reachable(record.requesterId);
      const operation = state.operations?.find(item => item.requestId === record.id);
      if (person) {
        const events = [{event: 'received', text: 'TD received your request to import ' + label + ' from ' + where + '.\nReason: ' + record.reason + '\n' + (record.route.approvers.length ? 'It now waits for approval.' : 'No approval is required.')}];
        if (record.cancellation) events.push({event: 'withdrawn', text: 'Withdrawn by ' + record.cancellation.actorName + '. Reason: ' + record.cancellation.reason + '\nNothing will be imported.'});
        if (!record.cancellation && record.rejection && !record.override) events.push({event: 'rejected', text: 'Rejected by ' + record.rejection.actorName + '. Reason: ' + record.rejection.reason + '\nNothing was imported.'});
        if (approved) events.push({event: 'approved', text: (record.override ? 'Approved by emergency override.' : 'Approved by ' + plain.names(record.approvals.map(item => item.actorName)) + '.') + '\nIt imports automatically ' + importAt + '.'});
        if (result) events.push({event: 'result', text: resultText});
        for (const [sequence, event] of events.entries()) {
          if (batched.has(record.id) && decisionEvents.includes(event.event)) continue;
          queue.push({...event, sequence, to: person.email, userId:person.id, audience:'requester',
            id:noticeId(record.id, event.event, person.email), subject:'Transport Desk: ' + record.transportId + ' — ' + event.event});
        }
      }
      const decisions = record.approvals.map((entry, index) => ({entry, index, decision: 'approved'}));
      if (record.rejection) decisions.push({entry: record.rejection, index: 'rejection', decision: 'rejected'});
      for (const {entry, index, decision} of decisions) {
        const approver = reachable(entry.actorId);
        if (!approver || channel(approver, record) !== 'email') continue;
        const next = decision === 'rejected' ? (batched.has(record.id) ?
        'Nothing will be imported for this request. The requester receives the outcomes together when the batch is decided.' :
        'The requester will be notified. Nothing will be imported.') :
          approved ? 'It imports automatically ' + importAt + '. You will get the result by email.' : 'It now waits for the next approval step.';
        if (!entry.batchReceipt) queue.push({event: 'decision', sequence: 10, to: approver.email, audience: 'approver',
          id: createHash('sha256').update(JSON.stringify([record.id, 'decision', index, approver.email])).digest('hex'),
          subject: 'Transport Desk: you ' + decision + ' ' + record.transportId,
          text: 'You ' + decision + ' ' + label + ' for ' + where + (entry.reason ? '.\nYour reason: ' + entry.reason : '.') + '\n' + next});
        if (result && decision === 'approved') queue.push({event: 'result', sequence: 11, to: approver.email, audience: 'approver',
          id: createHash('sha256').update(JSON.stringify([record.id, 'approver-result', approver.email])).digest('hex'),
          subject: 'Transport Desk: ' + record.transportId + ' — result', text: label + ' (' + where + ')\n' + resultText});
      }
      // Only email approvers who were actually asked about this request and still hold that role.
      const participants = new Map();
      for (const invitation of invitations.get(record.id) || []) {
        const user = reachable(invitation.userId);
        if (user && user.email === invitation.to && channel(user, record) === 'email' &&
            user.permissions[record.route.id]?.includes(invitation.role)) participants.set(user.id, user);
      }
      const extra = (user, event, text, audience, sequence) => {
        if (!user || queue.some(n => n.to === user.email && n.event === event)) return;
        queue.push({event, sequence, to:user.email, audience, text:label+' ('+where+')\n'+text,
          id:createHash('sha256').update(JSON.stringify([record.id, event, user.email])).digest('hex'),
          subject:'Transport Desk: '+record.transportId+' — '+event});
      };
      for (const p of participants.values()) {
        if (record.cancellation) extra(p,'withdrawn',record.cancellation.reason,'approver',9);
        else if (record.override) extra(p,'override','Approved by emergency override.','approver',9);
        else if (record.rejection && record.rejection.actorId !== p.id) extra(p,'rejected',record.rejection.reason,'approver',9);
        else if (approved && !record.approvals.some(a => a.actorId === p.id)) extra(p,'approved','Approved by '+plain.names(record.approvals.map(a=>a.actorName))+'.','approver',9);
        if (result) extra(p,'result',resultText,'approver',12);
      }
      if (!result && operation && ['Dispatching','EvidenceReceived','Unknown'].includes(operation.status)) {
        const status = plain.requestStatus(record,{operation});
        extra(person,status.status,status.statusDetail,'requester',8);
        for (const p of participants.values()) extra(p,status.status,status.statusDetail,'approver',11);
      }
      if (result && ![0,4].includes(result.code)) {
        for (const mover of users.filter(u => u.permissions?.[record.route.id]?.includes('import')))
          extra(reachable(mover.id),'result',resultText,'mover',13);
      }
      for (const notice of queue) {
        const file = path.join(noticeDirectory, notice.id + '.json'); if (fs.existsSync(file)) continue;
        const batch = notice.audience === 'requester' && record.requestBatch &&
          (['received', 'result'].includes(notice.event) && notice.event);
        write(file, {id: notice.id, batch:batch ? JSON.stringify([record.requestBatch,batch]) : undefined,
          event:notice.event,
          transportId:record.transportId, userId:notice.userId, requestId: record.id, to: notice.to, audience: notice.audience, subject: notice.subject,
          text: (record.force?.enabled ? 'FORCED TRANSPORT REQUEST\n' : '') + notice.text + (record.ticket ? '\n' + ticketLine(record) : ''), sequence: notice.sequence,
          createdAt: new Date().toISOString(), status: 'Queued', attempts: 0});
      }
    }
  }
  const noticeHtml = text => '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;max-width:560px;white-space:pre-line">' +
    text.split('\n').map(line => { const found = line.match(/^Ticket: (\S+) (https:\/\/\S+)$/); return found ? 'Ticket: <a href="' + escapeHtml(found[2]) + '">' + escapeHtml(found[1]) + '</a>' : escapeHtml(line); }).join('\n') + '</div>';
  async function deliverNotices() {
    const service = mailService; if (!service || !isOperational() || noticeDeliveryRunning) return;
    noticeDeliveryRunning = true;
    try {
    for (const group of groups(notices().filter(item => ['Queued', 'Retry'].includes(item.status) && !(item.nextAttempt > Date.now())))) {
      if (service !== mailService || !isOperational()) return;
      const message = group[0];
      const batch = Boolean(message.batch && group.length > 1);
      const rows = group.map(m => batch && m.event && m.event !== 'received' ? m.transportId + ' — ' + m.event + '\n' + m.text : m.text);
      const text = rows.join('\n\n');
      const subject = !batch ? message.subject :
        message.event === 'result' ? 'Transport Desk: batch import results' : 'Transport Desk received ' + group.length + ' requests';
      let sent=false;
      try {
        await service.transport.sendMail({from:{name:'Transport Desk',address:service.from},replyTo:service.replyTo,to:message.to,
          subject,text,html:noticeHtml(text)});
        sent=true;
      } catch {}
      complete(group,noticeDirectory,sent);
    }
    } finally {
      noticeDeliveryRunning = false;
      if (mailService && isOperational() && notices().some(item => ['Queued','Retry'].includes(item.status) && !(item.nextAttempt > Date.now()))) {
        setImmediate(() => deliverNotices().catch(() => console.error('Requester notification delivery failed.')));
      }
    }
  }
  // Direct emails (administrator alerts, set-password links, answers to refused replies) go out even while
  // operations are locked or setup is not finished: they are queued and sent as soon as a mailbox works.
  function adminAlerts() {
    return fs.readdirSync(adminDirectory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => read(path.join(adminDirectory, name))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  // deviceCertificate: a first email to a person (0.5.7): TD's root certificate and the install steps are added
  // when the email is sent (device-cert.cjs), so a CA change reaches the next emails.
  function queueDirect({key: alertKey, to, subject, text, audience = 'Administrator alert', deviceCertificate = false, certificateFingerprints = null}) {
    const queued = [];
    for (const address of to) {
      const id = createHash('sha256').update(JSON.stringify(['admin-alert', alertKey, address.toLowerCase()])).digest('hex');
      const file = path.join(adminDirectory, id + '.json');
      if (fs.existsSync(file)) continue;
      write(file, {id, key: alertKey, to: address, audience, subject, text, ...(deviceCertificate ? {deviceCertificate: true} : {}), ...(certificateFingerprints ? {certificateFingerprints} : {}), createdAt: new Date().toISOString(), status: 'Queued', attempts: 0});
      queued.push(address);
    }
    deliverAdminAlerts().catch(() => console.error('Direct emails could not be delivered.'));
    return queued;
  }
  const preferences = path.join(adminDirectory, 'preferences.json');
  function options(user, changes) {
    const all = fs.existsSync(preferences) ? read(preferences) : {};
    const result = {locks:true, certificates:true, other:true, summary:true, ...Object.getOwnPropertyDescriptor(all, user.id)?.value};
    if (changes) {
      for (const name of Object.keys(result)) if (typeof changes[name] === 'boolean') result[name] = changes[name];
      write(preferences, {...all, [user.id]:result});
    }
    return result;
  }
  const dayFile = path.join(adminDirectory, 'summary-day.json');
  function daily() {
    if (!mailService) return;
    const now = new Date(), today = now.toDateString();
    if (!fs.existsSync(dayFile)) { write(dayFile, {day:today}); return; }
    if (read(dayFile).day === today) return;
    const yesterday = new Date(now); yesterday.setDate(now.getDate()-1);
    const day = yesterday.toDateString(), same = at => new Date(at).toDateString() === day;
    const activity = [...records(), ...notices(), ...adminAlerts()].filter(m => m.audience !== 'Daily summary');
    const recipients = accounts().filter(u => u.enabled && u.email && !invalidDemoAddress(u.email) &&
      (u.admin ? options(u).summary : Object.values(u.permissions || {}).some(p => p.includes('import'))));
    const count = fn => new Set(activity.filter(fn).map(m=>m.deliveryId||m.id)).size;
    queueDirect({key:'daily:'+day, to:recipients.map(u => u.email), audience:'Daily summary',
      subject:'Transport Desk email activity — '+day,
      text:[day, 'Queued: '+count(m => same(m.createdAt)), 'Sent: '+count(m => same(m.sentAt)),
        'Approval replies applied: '+activity.filter(m => same(m.answeredAt)).length,
        'Still pending or failed from that day: '+count(m => same(m.createdAt) && ['Retry','Queued','Failed'].includes(m.status))].join('\n')});
    write(dayFile, {day:today});
  }
  function notifyAdmins({key: alertKey, subject, text}) {
    const category = /^(lock|changed):/.test(alertKey) ? 'locks' : alertKey.startsWith('company-certificate:') ? 'certificates' : 'other';
    const recipients = accounts().filter(user => user.admin && options(user)[category] && user.enabled && user.email && !invalidDemoAddress(user.email)).map(user => user.email);
    return {queued: queueDirect({key: alertKey, to: recipients, subject, text}), recipients};
  }
  let adminDeliveryRunning = false;
  async function deliverAdminAlerts() {
    const service = mailService; if (!service || adminDeliveryRunning) return;
    adminDeliveryRunning = true;
    try {
      for (const message of adminAlerts().filter(item => ['Queued', 'Retry'].includes(item.status) && !(item.nextAttempt > Date.now()))) {
        if (service !== mailService) return;
        const file = path.join(adminDirectory, message.id + '.json');
        try {
          const extra = message.deviceCertificate ? require('./device-cert.cjs').forEmail(publicOrigin) : null;
          if (message.certificateFingerprints) {
            const actual = (extra?.attachments || []).map(item => new (require('node:crypto').X509Certificate)(item.content).fingerprint256);
            if (JSON.stringify(actual) !== JSON.stringify(message.certificateFingerprints)) {
              write(file, {...message,status:'Failed',error:'Certificates changed after confirmation. Send a new certificate email.'});
              continue;
            }
          }
          const text = message.text + (extra?.text || '');
          await service.transport.sendMail({from: {name: 'Transport Desk', address: service.from}, replyTo: service.replyTo, to: message.to,
            subject: message.subject, text, html: noticeHtml(text), ...(extra ? {attachments: extra.attachments} : {})});
          write(file, {...message, status: 'Sent', sentAt: new Date().toISOString(), ...(extra ? {attached: extra.attachments.map(item => item.filename)} : {})});
        } catch { const attempts = message.attempts + 1; write(file, {...message, attempts, status: attempts >= 8 ? 'Failed' : 'Retry', nextAttempt: Date.now() + Math.min(30, 2 ** attempts) * 60000}); }
      }
    } finally { adminDeliveryRunning = false; }
  }
  function send(service, message, reminder) {
    const {transport, from, replyTo} = service;
    return transport.sendMail({from: {name: message.senderName, address: from}, replyTo,
      to: message.to, subject: reminder ? 'Reason needed for ' + message.subject : message.subject, ...render(message, replyTo, reminder)});
  }

  let running = false;
  function groups(items){
    const batches=new Map();
    for(const m of items){
      const key=m.batch&&!m.reminder?JSON.stringify([m.batch,m.to,m.userId,m.audience]):m.id;
      if(!batches.has(key)) batches.set(key,[]);
      batches.get(key).push(m);
    }
    return batches.values();
  }
  function complete(group,folder,sent){
    const now=Date.now(), deliveryId=group[0].id;
    for(const m of group){
      const file=path.join(folder,m.id+'.json');
      const reminder=m.status==='Sent'&&m.reminder;
      const attempts=(reminder?reminder.attempts:m.attempts)+1;
      const nextAttempt=now+Math.min(30,2**attempts)*60000;
      if(reminder)write(file,{...m,reminder:sent||attempts>=5?null:{...reminder,attempts,nextAttempt}});
      else write(file,sent?{...m,attempts,deliveryId,status:'Sent',sentAt:new Date(now).toISOString()}:
        {...m,attempts,status:attempts>=5?'Failed':'Retry',nextAttempt});
    }
  }
  function sendGroup(service,group){
    if(group.length===1)return send(service,group[0],group[0].reminder?.text);
    const members = group.map(message => {
      const {record} = getRequest(message.requestId);
      return {messageId: message.id, transportId: record.transportId};
    });
    const counts = new Map();
    for (const item of members) counts.set(item.transportId, (counts.get(item.transportId) || 0) + 1);
    for (const item of members) item.label = counts.get(item.transportId) === 1 ? item.transportId :
      item.transportId + '/' + item.messageId.slice(0, 12).toUpperCase();
    const recipient = group[0].to;
    const id = createHash('sha256').update(JSON.stringify([service.key, recipient, members])).digest('hex');
    const manifest = {id, recipient, mailboxKey: service.key, members};
    const file = path.join(batchDirectory, id + '.json');
    if (!fs.existsSync(file)) write(file, manifest);
    const reference = '[Ref TD-REPLY-BATCH-' + id + '.' + signBatch(manifest) + ']';
    const subject = 'Review ' + group.length + ' transports' +
      (group.some(m => m.subject.includes('(Production)')) ? ' (includes production)' : '') + ' ' + reference;
    const review = publicOrigin + '/api/batch-review#' + id + '.' + signReview(manifest);
    const note = 'Open the review, choose Approve or Reject beside each transport, then click Send decisions once.';
    const rows = group.map(m => m.text);
    return service.transport.sendMail({from:{name:group[0].senderName,address:service.from},replyTo:service.replyTo,to:group[0].to,
      subject, text:[note,review,...rows].join('\n\n'),
      html:wrap('<p>'+note+'</p>'+button(review,'Review transports','background:#0064d9;color:#fff')+rows.map(htmlBody).join('<hr>'))});

  }
  async function deliver() {
    const service=mailService;
    if(!service||running||!isOperational())return;
    running=true;
    try{
      const ready=records().filter(m=>m.version===version&&m.mailboxKey===service.key&&
        (m.status==='Sent'?m.reminder&&!(m.reminder.nextAttempt>Date.now()):['Queued','Retry'].includes(m.status)&&!(m.nextAttempt>Date.now())));
      for(const candidates of groups(ready)){
        if(service!==mailService||!isOperational())break;
        const users=accounts(), pending=requests();
        const group=candidates.filter(m=>{
          if(Date.parse(m.expiresAt)>Date.now()&&eligible(users.find(u=>u.id===m.userId),pending.find(r=>r.id===m.requestId),m,users))return true;
          write(path.join(directory,m.id+'.json'),{...m,status:m.status==='Sent'?'Sent':'Superseded',reminder:null});
          return false;
        });
        if(!group.length)continue;
        let sent=false;
        try{await sendGroup(service,group);sent=true;}catch{}
        if(service!==mailService)break;
        complete(group,directory,sent);
      }
    }finally{running=false;}
  }

  function signBatch(manifest) {
    return createHmac('sha256', key).update(JSON.stringify(['batch', version, manifest])).digest('hex');
  }
  function batchMessage(item, manifest) {
    const file = path.join(directory, item.messageId + '.json');
    if (!fs.existsSync(file)) return null;
    const message = read(file);
    if (message.version !== version || message.to !== manifest.recipient || message.mailboxKey !== manifest.mailboxKey ||
        message.status !== 'Sent' || Date.parse(message.expiresAt) <= Date.now()) return null;
    try { return {file, message, record: getRequest(message.requestId).record}; }
    catch (failure) { if (failure.status !== 404) throw failure; return null; }
  }
  function signReview(manifest) {
    return createHmac('sha256', key).update(JSON.stringify(['web-batch-review', version, manifest])).digest('hex');
  }
  function batchReview(input, sessionUser, submit = false) {
    const {error} = require('./model.cjs');
    const match = typeof input.ticket === 'string' && input.ticket.match(/^([a-f0-9]{64})\.([a-f0-9]{64})$/);
    const invalid = () => error(403, 'This approval link is invalid or expired. Ask your TD administrator for help.');
    if (!match) throw invalid();
    const [, id, signature] = match;
    const file = path.join(batchDirectory, id + '.json');
    if (!fs.existsSync(file)) throw invalid();
    const manifest = read(file);
    if (mailService?.key !== manifest.mailboxKey ||
        !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(signReview(manifest), 'hex'))) throw invalid();
    const users = accounts();
    const entries = manifest.members.map(item => {
      const current = batchMessage(item, manifest);
      const approver = current && users.find(user => user.id === current.message.userId);
      if (!current || !approver?.enabled || approver.email !== manifest.recipient ||
          channel(approver, current.record) !== 'email' || !uniqueAddress(approver, users)) throw invalid();
      if (sessionUser && sessionUser.id !== approver.id)
        throw error(403, 'This invitation belongs to a different approver. Open it in a private window.');
      return {item, ...current, approver};
    });
    const receipt = createHash('sha256').update('web-batch-review:' + id).digest('hex');
    const receiptFile = path.join(batchDirectory, 'reply-' + receipt + '.json');
    const recorded = () => entries.map(({item, record}) => {
      const current = getRequest(record.id).record;
      const rejection = current.rejection?.batchReceipt === receipt ? current.rejection : null;
      const approval = current.approvals.find(entry => entry.batchReceipt === receipt);
      return rejection ? {label:item.label, decision:'Rejected', reason:rejection.reason} :
        approval ? {label:item.label, decision:'Approved'} : null;
    });
    if (fs.existsSync(receiptFile)) {
      if (!isOperational() && !read(receiptFile).done) throw error(423, 'Transport Desk is paused. Try again when operations resume.');
      applyBatch(receiptFile);
      tick();
      const results = recorded();
      if (results.some(result => !result)) throw error(409, 'Some decisions could not be recorded. Ask your TD administrator to check the batch.');
      return {results};
    }
    if (entries.some(({record,message,approver}) => !eligible(approver, record, message, users)))
      throw error(409, 'This batch has changed since the invitation was sent. Ask your TD administrator for the current batch.');
    if (!submit) return {requester:entries[0].record.requesterName, items:entries.map(({item,record}) => ({
      label:item.label, description:record.transportDescription || '', route:plain.routeLabel(record.route)
    }))};
    if (!isOperational()) throw error(423, 'Transport Desk is paused. Try again when operations resume.');
    const selections = input.decisions;
    if (!Array.isArray(selections) || selections.length !== entries.length)
      throw error(400, 'Choose Approve or Reject for every transport.');
    const selected = entries.map(({item}, index) => {
      const row = selections[index];
      if (row?.label !== item.label || !['APPROVE','REJECT'].includes(row.verb))
        throw error(400, 'Choose Approve or Reject for every transport.');
      const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
      if (reason.length > 500 || (row.verb === 'REJECT' && !reason))
        throw error(400, 'Enter a rejection reason of up to 500 characters for ' + item.label + '.');
      return {...item, verb:row.verb, reason};
    });
    write(receiptFile, {receipt, manifestId:id, selected, webReview:true, done:false});
    applyBatch(receiptFile);
    tick();
    const results = recorded();
    if (results.some(result => !result)) throw error(409, 'Some decisions could not be recorded. Ask your TD administrator to check the batch.');
    return {results};
  }
  function processBatchReply(reply) {
    if (!/^[a-f0-9]{64}$/.test(reply.id) || !/^[a-f0-9]{64}$/.test(reply.signature)) return;
    const file = path.join(batchDirectory, reply.id + '.json');
    if (!fs.existsSync(file)) return;
    const manifest = read(file);
    if (manifest.recipient.toLowerCase() !== reply.from || manifest.mailboxKey !== mailService?.key ||
        !timingSafeEqual(Buffer.from(reply.signature, 'hex'), Buffer.from(signBatch(manifest), 'hex'))) return;
    const selected = manifest.members.filter(item => Object.hasOwn(reply.decisions, item.label))
      .map(item => ({...item, ...reply.decisions[item.label]}));
    const users = accounts();
    const pendingForEmail = item => {
      const current = batchMessage(item, manifest);
      const user = current && users.find(person => person.id === current.message.userId);
      return Boolean(current && eligible(user, current.record, current.message, users));
    };
    const problems = manifest.members.filter(item => reply.issues?.[item.label] && pendingForEmail(item))
      .map(item => item.label + ' — Still pending. ' + reply.issues[item.label]);
    if (!selected.length && !problems.length) return;
    const receipt = createHash('sha256').update(JSON.stringify([manifest.id, selected])).digest('hex');
    const receiptFile = path.join(batchDirectory, 'reply-' + receipt + '.json');
    const issueKey = createHash('sha256').update(JSON.stringify([receipt, problems])).digest('hex');
    if (!selected.length) {
      queueDirect({key:'batch-errors:' + issueKey, to:[manifest.recipient], audience:'Reply refused',
        subject:'Transport Desk: batch reply needs correction', text:problems.join('\n')});
      tick();
      return;
    }
    if (!fs.existsSync(receiptFile)) {
      // Persist before acknowledging the inbound message. The receipt can be recovered after a restart.
      if (!selected.some(item => {
        const current = batchMessage(item, manifest);
        if (!current) return false;
        const user = users.find(person => person.id === current.message.userId);
        return user?.enabled && (channel(user, current.record) === 'td' || eligible(user, current.record, current.message, users));
      })) return;
      write(receiptFile, {receipt, manifestId: manifest.id, selected, problems, done: false});
    }
    if (isOperational()) applyBatch(receiptFile);
    tick();
  }
  function applyBatch(file) {
    const work = read(file);
    if (work.done || !isOperational()) return;
    const manifest = read(path.join(batchDirectory, work.manifestId + '.json'));
    if (manifest.mailboxKey !== mailService?.key) return;
    const users = accounts(), summary = [];
    for (const item of work.selected) {
      const messageFile = path.join(directory, item.messageId + '.json');
      if (!fs.existsSync(messageFile)) continue;
      const saved = read(messageFile);
      let record;
      try { ({record} = getRequest(saved.requestId)); }
      catch (failure) { if (failure.status === 404) continue; throw failure; }
      const decision = item.verb === 'APPROVE' ? 'approve' : 'reject';
      const wasRecorded = [...record.approvals, record.rejection].some(entry => entry?.batchReceipt === work.receipt);
      if (!wasRecorded) {
        const current = batchMessage(item, manifest);
        const user = users.find(person => person.id === saved.userId);
        if (current && user?.enabled && channel(user, current.record) === 'ticket') {   // 0.5.7: approves in the ticket
          queueDirect({key: 'in-ticket-batch:' + manifest.id, to: [saved.to], audience: 'Reply refused', subject: 'You approve in the ticket',
            text: 'Your email reply was not used. You approve in the ticket linked to each request; TD reads your decision from it.'});
          continue;
        }
        if (current && user?.enabled && channel(user, current.record) === 'td') {
          queueDirect({key: 'in-td-batch:' + manifest.id, to: [saved.to], audience: 'Reply refused', subject: 'You approve in Transport Desk',
            text: 'Your email reply was not used. You approve transports in Transport Desk, under My Approvals: ' + publicOrigin});
          continue;
        }
        if (!current || !eligible(user, record, saved, users)) continue;
        decide(record.id, saved.role, user, decision, 'email', item.reason, work.receipt);
      }
      if (!saved.answeredAt) write(messageFile, {...saved, answeredAt: new Date().toISOString(), answer: decision});
      summary.push(item.label + ' — ' + (decision === 'approve' ? 'Approved' : 'Rejected') + (item.reason ? ' · ' + item.reason : ''));
    }
    if (summary.length && !work.webReview) queueDirect({key: 'batch-result:' + work.receipt, to: [manifest.recipient],
      subject: 'Transport Desk: batch decisions recorded', text: [...summary, ...(work.problems || [])].join('\n')});
    write(file, {...work, done: true});
  }
  async function processReply(reply) {
    if (reply.verb === 'BATCH') return processBatchReply(reply);
    if (reply.verb === 'VERIFY') {
      if (!mailService || !fs.existsSync(verificationFile)) return;
      const pending = read(verificationFile);
      const expected = createHmac('sha256', key).update('commission:' + pending.id + ':' + pending.verificationKey).digest('hex');
      if (pending.id !== reply.id || pending.verificationKey !== mailService.verificationKey || pending.expiresAt <= Date.now() ||
          reply.from !== mailService.from.toLowerCase() || reply.signature !== expected) return;
      write(verificationFile, {...pending, receivedAt: new Date().toISOString()});
      return;
    }
    if (!['APPROVE', 'REJECT', 'DENY', 'UNCLEAR'].includes(reply.verb)) return;
    let message, file;
    if (reply.reference) {
      // A plain reply: find the approval email by its signed reference, then read APPROVE or REJECT from the reply.
      if (!/^[a-f0-9]{32}$/.test(reply.reference)) return;
      message = records().find(item => item.id.startsWith(reply.reference.slice(0, 12)) &&
        timingSafeEqual(Buffer.from(reference(item), 'hex'), Buffer.from(reply.reference, 'hex')));
      if (!message) return;
      file = path.join(directory, message.id + '.json');
    } else {
      if (reply.verb === 'UNCLEAR' || !/^[a-f0-9]{64}$/.test(reply.id || '')) return;
      file = path.join(directory, reply.id + '.json');
      if (!fs.existsSync(file)) return;
      message = read(file);
      if (!timingSafeEqual(Buffer.from(reply.signature, 'hex'), Buffer.from(signature(message, reply.verb), 'hex'))) return;
    }
    if (message.version !== version || message.to.toLowerCase() !== reply.from) return;
    const users = accounts(), user = users.find(item => item.id === message.userId);
    // An approver who now approves in TD gets a plain answer instead of a silent drop; nothing is decided by email.
    // 0.5.7: the channel of the request's landscape (the first landscape: the person's 0.5.6.5 channel).
    const requestOf = id => { try { return getRequest(id).record; } catch { return null; } };
    if (user?.enabled && channel(user, requestOf(message.requestId)) === 'td') {
      queueDirect({key: 'in-td:' + message.id, to: [message.to], audience: 'Reply refused', subject: 'You approve in Transport Desk',
        text: 'Your email reply was not used. You approve transports in Transport Desk, under My Approvals: ' + publicOrigin + '\n\nYour administrator set your approvals to "In TD", so TD no longer sends you approval emails and does not accept decisions by email.'});
      return;
    }
    if (user?.enabled && channel(user, requestOf(message.requestId)) === 'ticket') {   // 0.5.7: approves in the ticket, never by email
      let ticket = '';
      try { ticket = getRequest(message.requestId).record.ticket || ''; } catch {}
      queueDirect({key: 'in-ticket:' + message.id, to: [message.to], audience: 'Reply refused', subject: 'You approve in the ticket',
        text: 'Your email reply was not used. You approve in the ticket' + (ticket ? ' ' + ticket : '') + ': approve or reject it there and TD reads your decision from it.\n\nYour administrator set your approvals to "Ticket", so TD no longer sends you approval emails and does not accept decisions by email.'});
      return;
    }
    if (!mailService || message.mailboxKey !== mailService.key || message.status !== 'Sent' || Date.parse(message.expiresAt) <= Date.now()) return;
    let record;
    try { ({record} = getRequest(message.requestId)); }
    catch (failure) { if (failure.status === 404) return; throw failure; }
    if (!eligible(user, record, message, users)) return;
    // Mailbox cursors advance even during commissioning. Save only authenticated,
    // eligible replies. Recheck every condition, including expiry, on resume.
    if (!isOperational()) {
      if (!message.pendingReply || message.pendingReply.verb === 'UNCLEAR' ||
          (message.pendingReply.verb !== 'APPROVE' && !message.pendingReply.reason))
        write(file, {...message, pendingReply: reply});
      return;
    }
    const decision = reply.verb === 'APPROVE' ? 'approve' : 'reject';
    if (reply.verb === 'UNCLEAR' || (decision === 'reject' && !reply.reason) || reply.reason.length > 500) {
      if (!message.reminder && !(Date.now() - message.remindedAt < 60_000)) {
        write(file, {...message, remindedAt: Date.now(), reminder: {attempts: 0, text: reply.verb === 'UNCLEAR' ?
          'TD could not read your decision. Reply with the word APPROVE, or with REJECT and the reason, as the first words of your reply.' :
          'Your decision is still pending. To reject, reply with REJECT and a reason of 1 to 500 characters, for example: REJECT not tested yet.'}});
        tick();
      }
      return;
    }
    decide(record.id, message.role, user, decision, 'email', reply.reason);
    write(file, {...read(file), answeredAt: new Date().toISOString(), answer: decision});
    tick();
  }
  let draining = false;
  async function resumeReplies() {
    if (draining || !mailService || !isOperational()) return;
    draining = true;
    try {
      for (const name of fs.readdirSync(batchDirectory).filter(name => /^reply-[a-f0-9]{64}\.json$/.test(name))) {
        applyBatch(path.join(batchDirectory, name));
      }
      for (const item of records().filter(m => m.pendingReply)) {
        if (!isOperational()) break;
        await processReply(item.pendingReply);
        if (!isOperational()) break;
        const file = path.join(directory, item.id + '.json'), current = read(file);
        delete current.pendingReply;
        write(file, current);
      }
    } finally { draining = false; }
  }
  function tick() {
    resumeReplies().catch(() => console.error('Pending email decision will be retried.'));
    try { daily(); } catch { console.error('Daily mail summary will be retried.'); }
    try { reconcile(); }
    catch { console.error('Approval outbox could not be updated.'); }
    deliver().catch(() => console.error('Approval email queue could not be processed.'));
    try { reconcileNotices(); } catch { console.error('Requester notifications could not be queued.'); }
    deliverNotices().catch(() => console.error('Requester notifications could not be delivered.'));
    deliverAdminAlerts().catch(() => console.error('Administrator alerts could not be delivered.'));
  }
  connectMailbox();
  tick();
  setInterval(() => { tick(); mailService?.inbox?.poll(); }, 30_000).unref();
  return {
    verification() {
      if (!mailService) return {verified: false, detail: 'Configure the service mailbox, then send and receive the setup test message.'};
      const saved = fs.existsSync(verificationFile) ? read(verificationFile) : null;
      const verified = Boolean(saved?.receivedAt && saved?.sentAt && saved.verificationKey === mailService.verificationKey);
      return {verified, sentAt: saved?.sentAt || null, receivedAt: verified ? saved.receivedAt : null,
        detail: verified ? 'The signed setup message was sent and received through the configured mail path.' : 'Send the setup test message, then check the inbox until it is received.'};
    },
    async verifyRoundTrip(actor) {
      const service = mailService;
      if (!service) throw require('./model.cjs').error(409, 'Configure a service mailbox first.');
      const id = randomBytes(32).toString('hex');
      const signature = createHmac('sha256', key).update('commission:' + id + ':' + service.verificationKey).digest('hex');
      const pending = {id, verificationKey: service.verificationKey, createdBy: actor.id, expiresAt: Date.now() + 600000};
      write(verificationFile, pending);
      await service.transport.sendMail({from: {name: 'Transport Desk setup', address: service.from}, replyTo: service.replyTo,
        to: service.replyTo, subject: 'TD-REPLY VERIFY ' + id + '.' + signature,
        text: 'Transport Desk setup test. No action is required. This message verifies sending and receiving only.',
        html: '<p>Transport Desk setup test. No action is required.</p>'});
      if (service !== mailService) throw require('./model.cjs').error(409, 'The mail configuration changed during verification. Run the test again.');
      const current = read(verificationFile);
      if (current.id !== pending.id) throw require('./model.cjs').error(409, 'Another mail verification was started. Check the most recent test.');
      write(verificationFile, {...current, sentAt: new Date().toISOString()});
      await service.inbox?.poll();
      return this.verification();
    },
    options, messages, tick, notifyAdmins, queueDirect, adminAlerts, incoming:() => mailService?.inbox?.status() || mailService?.gatewayStatus || null,
    checkInbox: () => mailService?.inbox?.poll() || null,
    acceptsGateway, receiveGateway, batchReview,
    settings: config.publicSettings,
    saveSettings(input, verifiedMicrosoft=false) {
      config.save(input, verifiedMicrosoft);
      fs.rmSync(verificationFile, {force: true});
      connectMailbox();
      tick();
      return config.publicSettings();
    }
  };
}

module.exports = {createMail};
