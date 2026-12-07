'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash, createHmac, randomBytes, timingSafeEqual} = require('node:crypto');
const {storeRoot, write, read, requests, getRequest, decide, snapshot} = require('./model.cjs');
const {accounts, canReview, approvalPolicy, emailSettings} = require('./access.cjs');
const {createMailConfig} = require('./mail-config.cjs');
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
  function render(message, replyTo, reminder = '') {
    if (message.channel === 'mfa') {
      const target = publicOrigin + '/auth/login?verify=1&request=' + encodeURIComponent(message.requestId);
      return {text: message.text + '\n\nFresh company MFA is required. Review in Transport Desk: ' + target,
        html: '<p style="white-space:pre-line">' + escapeHtml(message.text) + '</p><p><a href="' + escapeHtml(target) + '">Review with company MFA</a></p>'};
    }
    const instruction = 'Choose Approve or Deny to open a prefilled email. Keep the subject unchanged, type after Reason:, and send it. A reason is optional for Approve and required for Deny.';
    const text = [reminder, message.text, instruction].filter(Boolean).join('\n\n');
    const approve = replyLink(message, 'APPROVE', replyTo);
    const deny = replyLink(message, 'DENY', replyTo);
    return {
      text: text + '\n\nApprove: ' + approve + '\n\nDeny: ' + deny,
      html: '<p style="white-space:pre-line">' + escapeHtml(text) + '</p>' +
        '<p><a style="display:inline-block;padding:12px;background:#185d3b;color:#fff" href="' +
        escapeHtml(approve) + '">Approve</a> &nbsp; ' +
        '<a style="display:inline-block;padding:12px;background:#952a30;color:#fff" href="' +
        escapeHtml(deny) + '">Deny</a></p>'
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
        write(file, {version, id, requestId: record.id, userId: user.id, role, channel, to: user.email,
          expiresAt: new Date(Date.now() + lifetime).toISOString(),
          senderName: settings.senderName, subject: settings.subjectPrefix + ' ' + record.transportId,
          text: (record.force?.enabled?'FORCED TRANSPORT REQUEST\n':'') + record.transportId + ' to ' + record.route.to + ' is waiting for your ' + role + ' decision.\n' +
            'Requested by ' + record.requesterName + '\nRequest reason: ' + record.reason,
          createdAt: new Date().toISOString(), status: send ? 'Queued' : 'Preview', mailboxKey: send ? mailService.key : null, attempts: 0});
      }
    }
  }
  function messages() {
    return [...records().map(message => ({subject: message.subject, status: message.version === version ? message.status : 'Superseded',
      to: message.to, role: message.role, text: message.text})), ...notices().map(message => ({subject: message.subject, status: message.status, to: message.to, role: 'Requester notification', text: message.text}))];
  }
  function notices() {
    return fs.readdirSync(noticeDirectory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => read(path.join(noticeDirectory, name))).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||(a.sequence||0)-(b.sequence||0));
  }
  function reconcileNotices() {
    if (!mailService || !isOperational()) return;
    const state = snapshot(), users = accounts();
    for (const record of state.requests) {
      const person = users.find(user => user.id === record.requesterId && user.enabled);
      if (!person?.email || invalidDemoAddress(person.email)) continue;
      const events = [{event: 'received', text: 'Your request has been received.'}];
      if (record.cancellation) events.push({event:'withdrawn',text:'Withdrawn by '+record.cancellation.actorName+'. Reason: '+record.cancellation.reason});
      if (!record.cancellation && record.rejection && !record.override) events.push({event: 'denied', text: 'Denied by ' + record.rejection.actorName + '. Reason: ' + record.rejection.reason});
      if (!record.cancellation && (record.override || record.approvals.length === record.route.approvers.length)) events.push({event: 'approved', text: 'Your request is approved and queued for its scheduled time.'});
      const result = state.attempts.find(attempt => attempt.requestId === record.id);
      if (result) events.push({event: 'result', text: result.result + '. Return code ' + result.code + '.'});
      for (const [sequence,event] of events.entries()) {
        const id = createHash('sha256').update(JSON.stringify([record.id, event.event, person.email])).digest('hex');
        const file = path.join(noticeDirectory, id + '.json'); if (fs.existsSync(file)) continue;
        write(file, {id, requestId: record.id, to: person.email, subject: 'Transport Desk: ' + record.transportId + ' — ' + event.event,
          text: (record.force?.enabled?'FORCED TRANSPORT REQUEST\n':'') + record.transportId + ' to ' + record.route.to + '\n' + event.text, sequence, createdAt: new Date().toISOString(), status: 'Queued', attempts: 0});
      }
    }
  }
  async function deliverNotices() {
    const service = mailService; if (!service || !isOperational() || noticeDeliveryRunning) return;
    noticeDeliveryRunning = true;
    try {
    for (const message of notices().filter(item => ['Queued', 'Retry'].includes(item.status) && !(item.nextAttempt > Date.now()))) {
      if (service !== mailService || !isOperational()) return;
      const file = path.join(noticeDirectory, message.id + '.json');
      try {
        await service.transport.sendMail({from: {name: 'Transport Desk', address: service.from}, replyTo: service.replyTo, to: message.to,
          subject: message.subject, text: message.text, html: '<p style="white-space:pre-line">' + escapeHtml(message.text) + '</p>'});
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
    if (!isOperational() || !['APPROVE', 'DENY'].includes(reply.verb)) return;
    const file = path.join(directory, reply.id + '.json');
    if (!fs.existsSync(file)) return;
    const message = read(file);
    if (message.channel === 'mfa') return;
    if (message.version !== version || message.mailboxKey !== mailService.key || message.status !== 'Sent' || Date.parse(message.expiresAt) <= Date.now() ||
        message.to.toLowerCase() !== reply.from ||
        !timingSafeEqual(Buffer.from(reply.signature, 'hex'), Buffer.from(signature(message, reply.verb), 'hex'))) return;
    let record;
    try { ({record} = getRequest(message.requestId)); }
    catch (failure) { if (failure.status === 404) return; throw failure; }
    const users = accounts();
    const user = users.find(item => item.id === message.userId);
    if (!eligible(user, record, message, users)) return;
    const decision = reply.verb === 'APPROVE' ? 'approve' : 'reject';
    if ((decision === 'reject' && !reply.reason) || reply.reason.length > 500) {
      if (!message.reminder && !(Date.now() - message.remindedAt < 60_000)) {
        write(file, {...message, remindedAt: Date.now(), reminder: {attempts: 0, text:
          'Your decision is still pending. Please resend it with a reason of 1 to 500 characters after Reason:.'}});
        tick();
      }
      return;
    }
    decide(record.id, message.role, user, decision, 'email', reply.reason);
    tick();
  }

  function tick() {
    try { reconcile(); }
    catch { console.error('Approval outbox could not be updated.'); }
    deliver().catch(() => console.error('Approval email queue could not be processed.'));
    try { reconcileNotices(); } catch { console.error('Requester notifications could not be queued.'); }
    deliverNotices().catch(() => console.error('Requester notifications could not be delivered.'));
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
    messages, tick, incoming: () => mailService?.inbox?.status() || mailService?.gatewayStatus || null,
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
