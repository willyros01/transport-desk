'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {ImapFlow} = require('imapflow');
const {simpleParser} = require('mailparser');
const {read, write, storeRoot} = require('./model.cjs');

const maxReplyBytes = 1024 * 1024;
const replySubject = /^(?:Re:\s*)?TD-REPLY (APPROVE|DENY|VERIFY) ([a-f0-9]{64})\.([a-f0-9]{64})$/i;

function replyReason(text) {
  const lines = (text || '').trimStart().split(/\r?\n/);
  if (!/^Reason:/i.test(lines[0])) return '';
  lines[0] = lines[0].replace(/^Reason:[ \t]*/i, '');
  const end = lines.findIndex(line => /^(?:\s*>|\s*--\s*$|\s*On .+wrote:\s*$|\s*Sent from my (?:iPhone|iPad)\s*$|\s*_{5,}\s*$)/i.test(line));
  return lines.slice(0, end === -1 ? undefined : end).join('\n').trim();
}

async function parseReply(source) {
  if (!source?.length || source.length > maxReplyBytes) return null;
  let mail;
  try { mail = await simpleParser(source, {skipTextToHtml: true, skipImageLinks: true}); }
  catch { return null; }
  const subject = mail.subject?.match(replySubject);
  const from = mail.from?.value;
  if (!subject || mail.headers.has('list-id') ||
      (mail.headers.has('auto-submitted') && String(mail.headers.get('auto-submitted')).trim().toLowerCase() !== 'no') ||
      from?.length !== 1 || !from[0].address) return null;
  const [, verb, id, signature] = subject;
  return {verb: verb.toUpperCase(), id: id.toLowerCase(), signature: signature.toLowerCase(),
    from: from[0].address.toLowerCase(), reason: replyReason(mail.text)};
}

function createInbox(config, processReply) {
  const {host, port, user, password, mailbox} = config;
  const fingerprint = createHash('sha256').update(JSON.stringify([host, port, user, mailbox])).digest('hex');
  const cursorFile = path.join(storeRoot, 'approval-mail', 'inbox-' + fingerprint + '.json');
  const status = {mailbox, lastChecked: null, error: null};
  let running;

  async function scan() {
    const client = new ImapFlow({host, port, secure: true, auth: {user, pass: password}, logger: false,
      disableAutoIdle: true, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000});
    client.on('error', () => {});
    try {
      await client.connect();
      const lock = await client.getMailboxLock(mailbox, {readOnly: true});
      try {
        const uidValidity = client.mailbox.uidValidity.toString();
        const saved = fs.existsSync(cursorFile) ? read(cursorFile) : null;
        let uid = saved?.uidValidity === uidValidity ? saved.uid : 0;
        const last = client.mailbox.uidNext - 1;
        if (last <= uid) return;
        const matches = await client.search({uid: (uid + 1) + ':' + last, header: {subject: 'TD-REPLY'}}, {uid: true});
        const candidates = (matches || []).filter(number => number > uid && number <= last).sort((a, b) => a - b);
        for (const candidate of candidates.slice(0, 25)) {
          const message = await client.fetchOne(String(candidate), {envelope: true, size: true}, {uid: true});
          const subject = message?.envelope?.subject?.match(replySubject);
          if (subject && message.size <= maxReplyBytes) {
            const raw = await client.fetchOne(String(candidate), {source: true}, {uid: true});
            if (raw?.source?.length && raw.source.length <= maxReplyBytes) {
              const reply = await parseReply(raw.source);
              if (reply) await processReply(reply);
            }
          }
          uid = candidate;
          write(cursorFile, {uidValidity, uid});
        }
        if (candidates.length <= 25 && last > uid) write(cursorFile, {uidValidity, uid: last});
      } finally { lock.release(); }
    } finally { client.close(); }
  }

  async function check() {
    try {
      await scan();
      status.lastChecked = new Date().toISOString();
      status.error = null;
    } catch (failure) {
      status.error = failure.authenticationFailed ?
        'IMAP sign-in failed. Check the mailbox user and app-specific password.' :
        'Could not check IMAP. Check the server, mailbox, and TLS settings.';
    }
    return {...status};
  }

  function poll() {
    running ??= check().finally(() => { running = null; });
    return running;
  }

  return {poll, status: () => ({...status})};
}

module.exports = {createInbox, parseReply, replySubject, maxReplyBytes};
