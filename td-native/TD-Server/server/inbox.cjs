'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {ImapFlow} = require('imapflow');
const {simpleParser} = require('mailparser');
const {read, write, storeRoot} = require('./model.cjs');

const maxReplyBytes = 1024 * 1024;
// Two reply forms: the prefilled Approve/Reject email (verb in the subject), and a plain reply to the
// approval email itself (reference in the subject, APPROVE or REJECT (DENY also counts) as the first words of the reply).
// Mail apps add reply prefixes in many languages (Re:, RE:, AW:, SV:, Antw:, R:) and sometimes repeat them.
const replyPrefix = String.raw`^(?:(?:re|aw|sv|antw|vs|r|odp|tr|wg)\s*(?:\[\d+\])?\s*:\s*)*`;
const signedSubject = new RegExp(replyPrefix + String.raw`TD-REPLY (APPROVE|REJECT|DENY|VERIFY) ([a-f0-9]{64})\.([a-f0-9]{64})\s*$`, 'i');
const batchSubject = /\[Ref\s+TD-REPLY-BATCH-([a-f0-9]{64})\.([a-f0-9]{64})\](?:\s*\[(?:external|extern)\])?\s*$/i;
const referenceSubject = /\[Ref\s+TD-REPLY-([a-f0-9]{32})\](?:\s*\[(?:external|extern)\])?\s*$/i;
// Mobile clients may fold long signed values across MIME header lines.
function normalizeSubject(subject) {
  return String(subject || '').trim().replace(/^\[(?:external|extern)\]\s*/i, '')
    .replace(/(TD-REPLY\s+(?:APPROVE|REJECT|DENY|VERIFY)\s+)([a-f0-9.\s]+)$/i,
      (_,prefix,token) => prefix.replace(/\s+/g,' ') + token.replace(/\s/g,''))
    .replace(/(TD-REPLY-BATCH-)([a-f0-9.\s]+)\]/i, (_,prefix,token) => prefix + token.replace(/\s/g,'') + ']')
    .replace(/(TD-REPLY-)([a-f0-9\s]+)\]/i, (_,prefix,token) => prefix + token.replace(/\s/g,'') + ']');
}
const replySubject = {test: subject => batchSubject.test(normalizeSubject(subject)) || signedSubject.test(normalizeSubject(subject)) || referenceSubject.test(normalizeSubject(subject))};

// Where the person's own words end: a quoted original, a reply header, a separator or a phone signature.
const endOfReply = /^(?:\s*>|\s*--\s*$|\s*On\s.+wrote:\s*$|\s*On\s.+\d.+(?:wrote:?|<[^>]*)\s*$|\s*Le .+a écrit\s*:|\s*Am .+schrieb.*:|\s*-{2,}\s*Original Message\s*-{2,}|\s*-{5,}|\s*_{5,}\s*$|\s*\*?From:\*?\s|\s*Sent:\s|\s*Sent from (?:my )?|\s*Sent with |\s*Get Outlook for |\s*Download Outlook |\s*Yahoo Mail:)/i;
function ownWords(text) {
  const lines = String(text || '').replace(/ /g, ' ').split(/\r?\n/);
  const end = lines.findIndex(line => endOfReply.test(line));
  return lines.slice(0, end === -1 ? undefined : end);
}
function replyReason(text) {
  const lines = (text || '').trimStart().split(/\r?\n/);
  if (!/^Reason:/i.test(lines[0])) return '';
  lines[0] = lines[0].replace(/^Reason:[ \t]*/i, '');
  const end = lines.findIndex(line => endOfReply.test(line));
  return lines.slice(0, end === -1 ? undefined : end).join('\n').trim();
}
/** A plain reply: the first words decide (APPROVE, or REJECT/DENY); the reason is the rest of that paragraph. */
function plainDecision(text) {
  const lines = ownWords(text);
  const first = lines.findIndex(line => line.trim());
  if (first < 0) return null;
  const match = lines[first].trim().replace(/^[*_"'\s]+/, '').match(/^(approved?|deny|denied|reject(?:ed)?)\b[\s*_:.,;!\-–—]*(.*)$/i);
  if (!match) return null;
  const verb = /^appr/i.test(match[1]) ? 'APPROVE' : 'REJECT';
  const reason = [match[2]];
  let index = first + 1;
  if (!match[2].trim()) while (index < lines.length && !lines[index].trim()) index++;
  for (; index < lines.length && lines[index].trim(); index++) reason.push(lines[index]);
  return {verb, reason: reason.join('\n').replace(/^Reason:\s*/i, '').replace(/[*_]+$/, '').trim()};
}

async function parseReply(source) {
  if (!source?.length || source.length > maxReplyBytes) return null;
  let mail;
  try { mail = await simpleParser(source, {skipTextToHtml: true, skipImageLinks: true}); }
  catch { return null; }
  const subjectText = normalizeSubject(mail.subject);
  const signed = subjectText.match(signedSubject), referenced = !signed && subjectText.match(referenceSubject);
  const batch = subjectText.match(batchSubject);
  const from = mail.from?.value;
  if ((!signed && !referenced && !batch) || mail.headers.has('list-id') ||
      (mail.headers.has('auto-submitted') && String(mail.headers.get('auto-submitted')).trim().toLowerCase() !== 'no') ||
      from?.length !== 1 || !from[0].address) return null;
  // mailparser also turns HTML-only replies into text (quoted parts become "> " lines).
  if (batch) {
    const decisions = Object.create(null), issues = Object.create(null);
    const seen = new Set();
    for (const line of ownWords(mail.text)) {
      if (/^\s*TD batch reply template\b/i.test(line)) break;
      const match = line.trim().match(/^([A-Z0-9]{3}K\d{6}(?:\/[a-f0-9]{12})?)\s+(.+)$/i);
      if (!match) continue;
      const id = match[1].toUpperCase(), decision = match[2].trim();
      if (/^DECISION$/i.test(decision)) continue;
      if (seen.has(id)) {
        delete decisions[id];
        issues[id] = 'Use exactly one decision line for this transport.';
        continue;
      }
      seen.add(id);
      const words = decision.match(/^(approved?|reject(?:ed)?|deny|denied)\b[\s:.,;!\-–—]*(.*)$/i);
      if (!words) { issues[id] = 'Use APPROVE or REJECT followed by a reason.'; continue; }
      const verb = /^appr/i.test(words[1]) ? 'APPROVE' : 'REJECT';
      const reason = words[2].replace(/^Reason:\s*/i, '').trim();
      if (reason.length > 500) issues[id] = 'Use up to 500 characters for the reason.';
      else if (verb === 'REJECT' && !reason) issues[id] = 'REJECT requires a reason.';
      else decisions[id] = {verb, reason};
    }
    return {verb: 'BATCH', id: batch[1].toLowerCase(), signature: batch[2].toLowerCase(),
      from: from[0].address.toLowerCase(), decisions, issues};
  }
  if (referenced) {
    const decision = plainDecision(mail.text);
    return {verb: decision?.verb || 'UNCLEAR', reference: referenced[1].toLowerCase(), from: from[0].address.toLowerCase(), reason: decision?.reason || ''};
  }
  const [, verb, id, signature] = signed;
  return {verb: verb.toUpperCase(), id: id.toLowerCase(), signature: signature.toLowerCase(),
    from: from[0].address.toLowerCase(), reason: replyReason(mail.text)};
}

function createInbox(config, processReply, Client = ImapFlow) {
  const {host, port, user, password, mailbox} = config;
  const fingerprint = createHash('sha256').update(JSON.stringify([host, port, user, mailbox])).digest('hex');
  const cursorFile = path.join(storeRoot, 'approval-mail', 'inbox-' + fingerprint + '.json');
  const status = {mailbox, lastChecked: null, error: null};
  let running;

  async function scan() {
    const client = new Client({host, port, secure: true, auth: {user, pass: password}, logger: false,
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
        // Some servers do not index encoded subjects. Inspect new envelopes locally
        // after the first scan. Fetch bodies only for recognized reply formats.
        const query = {uid: (uid + 1) + ':' + last};
        if (saved?.uidValidity !== uidValidity) query.header = {subject: 'TD-REPLY'};
        const matches = await client.search(query, {uid:true});
        if (!Array.isArray(matches)) throw new Error('Mailbox search incomplete');
        const candidates = (matches || []).filter(number => number > uid && number <= last).sort((a, b) => a - b);
        for (const candidate of candidates.slice(0, 25)) {
          const message = await client.fetchOne(String(candidate), {envelope: true, size: true}, {uid: true});
          if (!message) {
            const remaining = await client.search({uid:String(candidate)}, {uid:true});
            if (!Array.isArray(remaining) || remaining.includes(candidate)) throw new Error('Envelope temporarily unavailable');
          }
          if (replySubject.test(message?.envelope?.subject) && message.size <= maxReplyBytes) {
            const raw = await client.fetchOne(String(candidate), {source: true}, {uid: true});
            if (!raw?.source?.length) throw new Error('Incomplete reply');
            if (raw.source.length <= maxReplyBytes) {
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

module.exports = {createInbox, parseReply, replySubject, maxReplyBytes, plainDecision, replyReason};
