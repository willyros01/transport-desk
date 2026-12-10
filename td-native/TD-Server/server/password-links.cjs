'use strict';
// One-time links that let a new local person set their own password (the administrator never types it).
// A link is a random id plus an HMAC signature over the id, the user and the expiry; it works once and expires.
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, createHmac, timingSafeEqual} = require('node:crypto');
const {storeRoot, read, write, error} = require('./model.cjs');
const file = path.join(storeRoot, 'password-links.json');
const keyFile = path.join(storeRoot, 'password-link.key');
const lifetime = 7 * 24 * 3600_000;

function key() {
  try { fs.writeFileSync(keyFile, randomBytes(32), {flag: 'wx', mode: 0o600}); }
  catch (failure) { if (failure.code !== 'EEXIST') throw failure; }
  return fs.readFileSync(keyFile);
}
const sign = row => createHmac('sha256', key()).update(JSON.stringify([row.id, row.userId, row.expiresAt])).digest('base64url');
const rows = () => fs.existsSync(file) ? read(file) : [];
const open = (row, now = Date.now()) => !row.usedAt && Date.parse(row.expiresAt) > now;

/** A new link for this person; it replaces any earlier link. */
function issue(userId) {
  const row = {id: randomBytes(18).toString('base64url'), userId, expiresAt: new Date(Date.now() + lifetime).toISOString(), createdAt: new Date().toISOString()};
  write(file, [...rows().filter(item => item.userId !== userId && open(item)), row]);
  return {token: row.id + '.' + sign(row), expiresAt: row.expiresAt};
}
function find(token) {
  const [id, signature = ''] = String(token || '').split('.');
  const row = rows().find(item => item.id === id);
  const expected = row ? Buffer.from(sign(row)) : null, given = Buffer.from(signature);
  if (!row || !open(row) || expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw error(410, 'This link has expired or was already used. Ask your administrator to send a new one.');
  }
  return row;
}
/** Uses the link once: returns the user id after the password was saved by `save`. */
function redeem(token, save) {
  const row = find(token);
  save(row.userId);
  write(file, rows().map(item => item.id === row.id ? {...item, usedAt: new Date().toISOString()} : item));
  return row.userId;
}
const pending = userId => rows().some(item => item.userId === userId && open(item));
module.exports = {issue, find, redeem, pending};
