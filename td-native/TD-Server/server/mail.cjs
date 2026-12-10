'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash, createHmac, randomBytes, timingSafeEqual} = require('node:crypto');
const {storeRoot, write, read, requests, getRequest, decide, snapshot} = require('./model.cjs');
const {accounts, canReview, approvalPolicy, emailSettings} = require('./access.cjs');
const {createMailConfig} = require('./mail-config.cjs');
const plain = require('./plain.cjs');
const directory = path.join(storeRoot, 'approval-mail');
const lifetime = 48 * 3600_000;
const version = 3;
const invalidDemoAddress = address => address.toLowerCase().endsWith('@example.invalid');

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
}

function createMail(mode, {isOperational = () => false, publicOrigin = ''} = {}) {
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
  // A short reference in the subject lets a plain reply ("APPROVE", "DENY and a reason") find its request.
  // It is signed like the prefilled links, so only the emailed approver can use it, and only once.
  function reference(message) {
    return message.id.slice(0, 12) + createHmac('sha256', key).update(JSON.stringify(['reference', version, message.id,
      message.requestId, message.userId, message.role, message.to])).digest('hex').slice(0, 20);
  }
  function approvalText(record, role) {
    const lines = [];
    if (record.force?.enabled) lines.push('FORCED TRANSPORT REQUEST: this moves a transport back.');
    lines.push(record.transportId + (record.transportDescription ? ' — ' + record.transportDescription : ''));
    lines.push('Where: ' + plain.routeLabel(record.route));
    lines.push('SAP owner: ' + (record.sapOwner || 'not known') + (Number.isInteger(record.objectCount) ? ' · ' + record.objectCount + (record.objectCount === 1 ? ' object' : ' objects') : ''));
    lines.push('Asked by: ' + record.requesterName);
    lines.push('Why: ' + record.reason);
    lines.push('When: ' + (Date.parse(record.runAt) <= Date.now() ? 'imports automatically right after approval' : 'imports automatically at ' + plain.when(record.runAt) + ' once approved'));
    if (role && role !== 'Transport Approver') lines.push('Your step: ' + role);
    for (const warning of record.overlap?.warnings || []) lines.push('Warning: ' + warning.text);
    return lines.join('\n');
  }
  function htmlBody(text) {
    const [heading, ...rest] = text.split('\n');
    const rows = rest.map(line => {
      const match = line.match(/^(Where|SAP owner|Asked by|Why|When|Your step): (.*)$/);
      if (match) return '<tr><td style="padding:6px 12px 6px 0;color:#555;vertical-align:top;white-space:nowrap">' + escapeHtml(match[1]) +
        '</td><td style="padding:6px 0;vertical-align:top">' + escapeHtml(match[2]) + '</td></tr>';
      if (line.startsWith('Warning: ')) return '<tr><td colspan="2" style="padding:10px;margin:8px 0;background:#fff4ce;border-left:4px solid #b7791f">' +
        '<strong>Warning:</strong> ' + escapeHtml(line.slice(9)) + '</td></tr>';
      return line ? '<tr><td colspan="2" style="padding:6px 0">' + escapeHtml(line) + '</td></tr>' : '';
    }).join('');
    return '<p style="font-size:19px;margin:0 0 12px"><strong>' + escapeHtml(heading) + '</strong></p>' +
      '<table role="presentation" style="border-collapse:collapse;width:100%;font-size:16px">' + rows + '</table>';
  }
  const button = (href, label, color) => '<a style="display:block;margin:10px 0;padding:14px;border-radius:8px;background:' + color +
    ';color:#fff;text-align:center;font-size:17px;text-decoration:none" href="' + escapeHtml(href) + '">' + label + '</a>';
  function render(message, replyTo, reminder = '') {
    const wrap = inner => '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;max-width:560px">' + inner + '</div>';
    if (message.channel === 'mfa') {
      const target = publicOrigin + '/auth/login?verify=1&request=' + encodeURIComponent(message.requestId);
      return {text: message.text + '\n\nThis decision needs a fresh company sign-in with MFA. Open Transport Desk to decide: ' + target,
        html: wrap(htmlBody(message.text) + '<p>This decision needs a fresh company sign-in with MFA.</p>' + button(target, 'Open Transport Desk to decide', '#185d3b'))};
    }
    const simple = /\[Ref TD-REPLY-[a-f0-9]{32}\]$/.test(message.subject || '');
    const instruction = simple ?
      'To approve: reply to this email with the word APPROVE.\nTo deny: reply with DENY and the reason, for example: DENY not tested in QAS yet.\nKeep the subject line as it is. Only a reply from ' + message.to + ' counts.' :
      'Choose Approve or Deny to open a prefilled email. Keep the subject unchanged, type after Reason:, and send it. A reason is optional for Approve and required for Deny.';
    const text = [reminder, message.text, instruction].filter(Boolean).join('\n\n');
    const approve = replyLink(message, 'APPROVE', replyTo);
    const deny = replyLink(message, 'DENY', replyTo);
    return {
      text: text + '\n\n' + (simple ? 'Or use a prefilled email:\n' : '') + 'Approve: ' + approve + '\n\nDeny: ' + deny,
      html: wrap((reminder ? '<p style="padding:10px;background:#fff4ce">' + escapeHtml(reminder) + '</p>' : '') + htmlBody(message.text) +
        '<p style="margin-top:18px;white-space:pre-line">' + escapeHtml(instruction) + '</p>' +
        (simple ? '<p style="color:#555;margin-bottom:0">Or use a prefilled email:</p>' : '') +
        button(approve, 'Approve', '#185d3b') + button(deny, 'Deny', '#952a30'))
    };
  }
  function uniqueAddress(user, users) {
    return user.email && !users.some(item => item.id !== user.id && item.enabled && item.email.toLowerCase() === user.email.toLowerCase());
  }
  function eligible(user, record, message, users) {
    return record && user && canReview(user, record) && user.email === message.to &&
      uniqueAddress(user, users) && record.route.approvers[record.approvals.length] === message.role &&
      (message.channel === 'mfa' ? !emailAllowed(record) && user.authType === 'sso' && user.verification === 'sso-verified' : emailAllowed(record));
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
      const channel = emailAllowed(record) ? 'reply' : 'mfa';
      const role = record.route.approvers[record.approvals.length];
      for (const user of users.filter(item => uniqueAddress(item, users) && canReview(item, record) && (channel === 'reply' || item.authType === 'sso' && item.verification === 'sso-verified'))) {
        const id = createHash('sha256').update(JSON.stringify([version, record.id, role, user.id, user.email, channel])).digest('hex');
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
        const message = {version, id, requestId: record.id, userId: user.id, role, channel, to: user.email,
          expiresAt: new Date(Date.now() + lifetime).toISOString(), senderName: settings.senderName,
          createdAt: new Date().toISOString(), status: send ? 'Queued' : 'Preview', mailboxKey: send ? mailService.key : null, attempts: 0};
        message.subject = settings.subjectPrefix + ' ' + record.transportId + ' (' + plain.routeLabel(record.route) + ')' +
          (channel === 'reply' ? ' [Ref TD-REPLY-' + reference(message) + ']' : '');
        message.text = approvalText(record, role);
        write(file, message);
      }
    }
  }
  function messages() {
    return [...records().map(message => ({subject: message.subject, status: message.version === version ? message.status : 'Superseded',
      to: message.to, role: message.role, text: message.text})),
      ...notices().map(message => ({subject: message.subject, status: message.status, to: message.to, role: message.audience === 'approver' ? 'Approver confirmation' : 'Requester notification', text: message.text})),
      ...adminAlerts().map(message => ({subject: message.subject, status: message.status, to: message.to, role: 'Administrator alert', text: message.text}))];
  }
  function notices() {
    return fs.readdirSync(noticeDirectory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => read(path.join(noticeDirectory, name))).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||(a.sequence||0)-(b.sequence||0));
  }
  // Confirmation emails in plain words: to the requester through the whole life of a request, and to each
  // approver after their own decision and after the import.
  function reconcileNotices() {
    if (!mailService || !isOperational()) return;
    const state = snapshot(), users = accounts();
    const reachable = id => { const person = users.find(user => user.id === id && user.enabled); return person?.email && !invalidDemoAddress(person.email) ? person : null; };
    for (const record of state.requests) {
      const label = record.transportId + (record.transportDescription ? ' (' + record.transportDescription + ')' : '');
      const where = plain.routeLabel(record.route);
      const approved = !record.cancellation && (record.override || record.approvals.length === record.route.approvers.length);
      const importAt = Date.parse(record.runAt) <= Date.now() ? 'right away' : 'at ' + plain.when(record.runAt);
      const result = state.attempts.find(attempt => attempt.requestId === record.id);
      const resultText = result && plain.resultText({...result, to: record.route.to}) + '.' + (result.code >= 8 ? ' Ask SAP Basis to check the import log. TD does not repeat a failed import by itself.' : '');
      const queue = [];
      const person = reachable(record.requesterId);
      if (person) {
        const events = [{event: 'received', text: 'TD received your request to import ' + label + ' from ' + where + '.\nReason: ' + record.reason + '\nIt now waits for approval.'}];
        if (record.cancellation) events.push({event: 'withdrawn', text: 'Withdrawn by ' + record.cancellation.actorName + '. Reason: ' + record.cancellation.reason + '\nNothing will be imported.'});
        if (!record.cancellation && record.rejection && !record.override) events.push({event: 'denied', text: 'Denied by ' + record.rejection.actorName + '. Reason: ' + record.rejection.reason + '\nNothing was imported.'});
        if (approved) events.push({event: 'approved', text: (record.override ? 'Approved by emergency override.' : 'Approved by ' + plain.names(record.approvals.map(item => item.actorName)) + '.') + '\nIt imports automatically ' + importAt + '.'});
        if (result) events.push({event: 'result', text: resultText});
        for (const [sequence, event] of events.entries()) queue.push({...event, sequence, to: person.email, audience: 'requester',
          id: createHash('sha256').update(JSON.stringify([record.id, event.event, person.email])).digest('hex'),
          subject: 'Transport Desk: ' + record.transportId + ' — ' + event.event});
      }
      const decisions = record.approvals.map((entry, index) => ({entry, index, decision: 'approved'}));
      if (record.rejection) decisions.push({entry: record.rejection, index: 'rejection', decision: 'denied'});
      for (const {entry, index, decision} of decisions) {
        const approver = reachable(entry.actorId);
        if (!approver) continue;
        const next = decision === 'denied' ? 'The requester has been told. Nothing will be imported.' :
          approved ? 'It imports automatically ' + importAt + '. You will get the result by email.' : 'It now waits for the next approval step.';
        queue.push({event: 'decision', sequence: 10, to: approver.email, audience: 'approver',
          id: createHash('sha256').update(JSON.stringify([record.id, 'decision', index, approver.email])).digest('hex'),
          subject: 'Transport Desk: you ' + decision + ' ' + record.transportId,
          text: 'You ' + decision + ' ' + label + ' for ' + where + (entry.reason ? '.\nYour reason: ' + entry.reason : '.') + '\n' + next});
        if (result && decision === 'approved') queue.push({event: 'result', sequence: 11, to: approver.email, audience: 'approver',
          id: createHash('sha256').update(JSON.stringify([record.id, 'approver-result', approver.email])).digest('hex'),
          subject: 'Transport Desk: ' + record.transportId + ' — result', text: label + ' (' + where + ')\n' + resultText});
      }
      for (const notice of queue) {
        const file = path.join(noticeDirectory, notice.id + '.json'); if (fs.existsSync(file)) continue;
        write(file, {id: notice.id, requestId: record.id, to: notice.to, audience: notice.audience, subject: notice.subject,
          text: (record.force?.enabled ? 'FORCED TRANSPORT REQUEST\n' : '') + notice.text, sequence: notice.sequence,
          createdAt: new Date().toISOString(), status: 'Queued', attempts: 0});
      }
    }
  }
  const noticeHtml = text => '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;max-width:560px;white-space:pre-line">' + escapeHtml(text) + '</div>';
  async function deliverNotices() {
    const service = mailService; if (!service || !isOperational() || noticeDeliveryRunning) return;
    noticeDeliveryRunning = true;
    try {
    for (const message of notices().filter(item => ['Queued', 'Retry'].includes(item.status) && !(item.nextAttempt > Date.now()))) {
      if (service !== mailService || !isOperational()) return;
      const file = path.join(noticeDirectory, message.id + '.json');
      try {
        await service.transport.sendMail({from: {name: 'Transport Desk', address: service.from}, replyTo: service.replyTo, to: message.to,
          subject: message.subject, text: message.text, html: noticeHtml(message.text)});
        write(file, {...message, status: 'Sent', sentAt: new Date().toISOString()});
      } catch { const attempts = message.attempts + 1; write(file, {...message, attempts, status: attempts >= 5 ? 'Failed' : 'Retry', nextAttempt: Date.now() + Math.min(30, 2 ** attempts) * 60000}); }
    }
    } finally {
      noticeDeliveryRunning = false;
      if (mailService && isOperational() && notices().some(item => ['Queued','Retry'].includes(item.status) && !(item.nextAttempt > Date.now()))) {
        setImmediate(() => deliverNotices().catch(() => console.error('Requester notification delivery failed.')));
      }
    }
  }
  // Administrator alerts go out even while operations are locked: they say why TD is locked or what needs attention.
  function adminAlerts() {
    return fs.readdirSync(adminDirectory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => read(path.join(adminDirectory, name))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  function notifyAdmins({key: alertKey, subject, text}) {
    const recipients = accounts().filter(user => user.admin && user.enabled && user.email && !invalidDemoAddress(user.email));
    const queued = [];
    for (const user of recipients) {
      const id = createHash('sha256').update(JSON.stringify(['admin-alert', alertKey, user.email.toLowerCase()])).digest('hex');
      const file = path.join(adminDirectory, id + '.json');
      if (fs.existsSync(file)) continue;
      write(file, {id, key: alertKey, to: user.email, subject, text, createdAt: new Date().toISOString(), status: 'Queued', attempts: 0});
      queued.push(user.email);
    }
    deliverAdminAlerts().catch(() => console.error('Administrator alerts could not be delivered.'));
    return {queued, recipients: recipients.map(user => user.email)};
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
          await service.transport.sendMail({from: {name: 'Transport Desk', address: service.from}, replyTo: service.replyTo, to: message.to,
            subject: message.subject, text: message.text, html: noticeHtml(message.text)});
          write(file, {...message, status: 'Sent', sentAt: new Date().toISOString()});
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
  async function deliver() {
    const service = mailService;
    if (!service || running || !isOperational()) return;
    running = true;
    try {
      const users = accounts();
      const pending = requests();
      for (const message of records()) {
        if (service !== mailService) break;
        if (message.version !== version || message.mailboxKey !== service.key) continue;
        const reminder = message.status === 'Sent' && message.reminder;
        if (!reminder && !['Queued', 'Retry'].includes(message.status)) continue;
        if ((reminder ? reminder.nextAttempt : message.nextAttempt) > Date.now()) continue;
        const file = path.join(directory, message.id + '.json');
        const record = pending.find(item => item.id === message.requestId);
        const user = users.find(item => item.id === message.userId);
        if (Date.parse(message.expiresAt) <= Date.now() || !eligible(user, record, message, users)) {
          write(file, {...message, status: reminder ? message.status : 'Superseded', reminder: null});
          continue;
        }
        try {
          await send(service, message, reminder?.text);
          if (service !== mailService) break;
          write(file, {...message, attempts: message.attempts + (reminder ? 0 : 1), status: 'Sent', reminder: null});
        } catch {
          if (service !== mailService) break;
          const attempts = (reminder ? reminder.attempts : message.attempts) + 1;
          const nextAttempt = Date.now() + Math.min(30, 2 ** attempts) * 60_000;
          write(file, reminder ?
            {...message, reminder: attempts >= 5 ? null : {...reminder, attempts, nextAttempt}} :
            {...message, attempts, status: attempts >= 5 ? 'Failed' : 'Retry', nextAttempt});
        }
      }
    } finally { running = false; }
  }

  async function processReply(reply) {
    if (reply.verb === 'VERIFY') {
      if (!mailService || !fs.existsSync(verificationFile)) return;
      const pending = read(verificationFile);
      const expected = createHmac('sha256', key).update('commission:' + pending.id + ':' + pending.verificationKey).digest('hex');
      if (pending.id !== reply.id || pending.verificationKey !== mailService.verificationKey || pending.expiresAt <= Date.now() ||
          reply.from !== mailService.from.toLowerCase() || reply.signature !== expected) return;
      write(verificationFile, {...pending, receivedAt: new Date().toISOString()});
      return;
    }
    if (!isOperational() || !['APPROVE', 'DENY', 'UNCLEAR'].includes(reply.verb)) return;
    let message, file;
    if (reply.reference) {
      // A plain reply: find the approval email by its signed reference, then read APPROVE or DENY from the reply.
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
    if (message.channel === 'mfa') return;
    if (message.version !== version || message.mailboxKey !== mailService.key || message.status !== 'Sent' || Date.parse(message.expiresAt) <= Date.now() ||
        message.to.toLowerCase() !== reply.from) return;
    let record;
    try { ({record} = getRequest(message.requestId)); }
    catch (failure) { if (failure.status === 404) return; throw failure; }
    const users = accounts();
    const user = users.find(item => item.id === message.userId);
    if (!eligible(user, record, message, users)) return;
    const decision = reply.verb === 'APPROVE' ? 'approve' : 'reject';
    if (reply.verb === 'UNCLEAR' || (decision === 'reject' && !reply.reason) || reply.reason.length > 500) {
      if (!message.reminder && !(Date.now() - message.remindedAt < 60_000)) {
        write(file, {...message, remindedAt: Date.now(), reminder: {attempts: 0, text: reply.verb === 'UNCLEAR' ?
          'TD could not read your decision. Reply with the word APPROVE, or with DENY and the reason, as the first words of your reply.' :
          'Your decision is still pending. To deny, reply with DENY and a reason of 1 to 500 characters, for example: DENY not tested yet.'}});
        tick();
      }
      return;
    }
    decide(record.id, message.role, user, decision, 'email', reply.reason);
    write(file, {...read(file), answeredAt: new Date().toISOString(), answer: decision});
    tick();
  }
  function tick() {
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
    messages, tick, notifyAdmins, adminAlerts, incoming:() => mailService?.inbox?.status() || mailService?.gatewayStatus || null,
    checkInbox: () => mailService?.inbox?.poll() || null,
    acceptsGateway, receiveGateway,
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
