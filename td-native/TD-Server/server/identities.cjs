'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, scryptSync, timingSafeEqual, createHash} = require('node:crypto');
const {storeRoot, read, write, error} = require('./model.cjs');
const file = path.join(storeRoot, 'local-identities.json');
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest();
let bootstrapToken;
const attempts = new Map();

function state() { return fs.existsSync(file) ? read(file) : {version: 1, users: {}}; }
function validatePassword(password, userId = '') {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256 ||
      /[\x00-\x1f\x7f]/.test(password) || password.toLowerCase().includes(userId.toLowerCase()) && userId.length >= 3) {
    throw error(400, 'Use a password of 12–256 characters that does not contain the user ID.');
  }
}
function setPassword(userId, password) {
  validatePassword(password, userId);
  const saved = state();
  const salt = randomBytes(16);
  saved.users[userId] = {salt: salt.toString('hex'), hash: scryptSync(password, salt, 32).toString('hex'),
    revision: token(), changedAt: new Date().toISOString()};
  write(file, saved);
}
function revision(userId) { return state().users[userId]?.revision || ''; }
function throttle(key) {
  const record = attempts.get(key);
  if (record?.until > Date.now()) throw error(429, 'Too many unsuccessful attempts. Try again in one minute.');
}
function failure(key) {
  const record = attempts.get(key) || {count: 0, until: 0};
  if (++record.count >= 8) { record.count = 0; record.until = Date.now() + 60_000; }
  attempts.set(key, record);
  if (attempts.size > 2000) for (const [id, value] of attempts) if (value.until < Date.now()) attempts.delete(id);
}
function verify(userId, password, remote = '') {
  const key = 'login:' + remote + ':' + String(userId).slice(0, 40);
  throttle(key); throttle('login:' + remote);
  const found = state().users[userId];
  const candidate = typeof password === 'string' && password.length <= 256 ? password : '';
  // Unknown IDs still do the expensive hash to reduce account enumeration.
  const actual = scryptSync(candidate, found ? Buffer.from(found.salt, 'hex') : Buffer.alloc(16), 32);
  if (!found || !timingSafeEqual(actual, Buffer.from(found.hash, 'hex'))) {
    failure(key); failure('login:' + remote); return false;
  }
  attempts.delete(key); attempts.delete('login:' + remote); return true;
}
function beginBootstrap(accounts) {
  if (accounts().some(user => user.admin && user.enabled && !user.demo)) return;
  bootstrapToken = token();
  console.log('First administrator setup key: ' + bootstrapToken);
  console.log('Open the client, create your administrator and enter this one-use key. No users are pre-created.');
}
function checkBootstrap(candidate) {
  throttle('bootstrap');
  if (!bootstrapToken || typeof candidate !== 'string' || candidate.length > 256 ||
      !timingSafeEqual(digest(candidate), digest(bootstrapToken))) {
    failure('bootstrap'); throw error(403, 'The first-administrator setup key is invalid or has already been used.');
  }
}
function consumeBootstrap() { bootstrapToken = undefined; attempts.delete('bootstrap'); }
module.exports = {setPassword, validatePassword, verify, revision, beginBootstrap, checkBootstrap, consumeBootstrap};
