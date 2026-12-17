'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, scryptSync, timingSafeEqual} = require('node:crypto');
const {storeRoot, read, write, error, getRequest, snapshot} = require('./model.cjs');
const file = path.join(storeRoot, 'override-token.json');
let blockedUntil = 0;
let failures = 0;

function configure(input, user) {
  if (!user.admin) throw error(403, 'Administrator access required.');
  if (typeof input.token !== 'string' || input.token.length < 16 || input.token.length > 256 || /[\r\n]/.test(input.token)) {
    throw error(400, 'Use an override token of 16 to 256 characters.');
  }
  const salt = randomBytes(16);
  write(file, {salt: salt.toString('hex'), hash: scryptSync(input.token, salt, 32).toString('hex'),
    changedBy: user.id, changedAt: new Date().toISOString()});
  return {configured: true};
}

// 0.5.7: {emergency: true} when used from the transports screen (Emergency import); the record is then marked so.
function approve(input, user, {emergency = false} = {}) {
  if (Date.now() < blockedUntil) throw error(429, 'Too many invalid override attempts. Try again in one minute.');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 500) throw error(400, 'Enter a mandatory override reason of up to 500 characters.');
  if (!fs.existsSync(file)) throw error(409, 'The server administrator must configure the override token first.');
  const saved = read(file);
  const candidate = typeof input.token === 'string' && input.token.length <= 256 ? input.token : '';
  if (!timingSafeEqual(scryptSync(candidate, Buffer.from(saved.salt, 'hex'), 32), Buffer.from(saved.hash, 'hex'))) {
    if (++failures >= 8) { blockedUntil = Date.now() + 60_000; failures = 0; }
    throw error(403, 'Invalid override token.');
  }
  failures = 0;
  const {record, file: requestFile} = getRequest(input.id);
  if (record.cancellation) throw error(409, 'A withdrawn request cannot be approved. Submit a new request.');
  if (snapshot().attempts.some(item => item.requestId === record.id)) throw error(409, 'This request already has an import result.');
  if (record.override) return record;
  if (snapshot().requests.some(item => item.id !== record.id && item.createdAt>record.createdAt && !snapshot().attempts.some(attempt=>attempt.requestId===item.id) && item.transportId === record.transportId &&
      item.route.to === record.route.to && !item.cancellation && (!item.rejection || item.override))) {
    throw error(409, 'A newer request exists for this transport and target. Override that request instead.');
  }
  record.override = {actorId: user.id, actorName: user.name, subject: user.subject || null,
    reason, at: new Date().toISOString(), via: 'token', skippedRoles: record.route.approvers.slice(record.approvals.length), ...(emergency ? {emergency: true} : {})};
  write(requestFile, record);
  return record;
}
module.exports = {configure, approve, configured: () => fs.existsSync(file)};
