'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const crypto = require('node:crypto');
const {storeRoot, read, write, error} = require('./model.cjs');
const requestFile = path.join(storeRoot, 'installation-request.json');
const activationFile = path.join(storeRoot, 'activation.json');
const authorityFile = path.join(__dirname, 'license-public.json');
function machineIdentity() {
  try {
    if (process.platform === 'darwin') return execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {encoding: 'utf8', timeout: 10000}).match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)[1];
    if (process.platform === 'win32') return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_ComputerSystemProduct).UUID'], {encoding: 'utf8', windowsHide: true, timeout: 10000}).trim();
    return fs.readFileSync('/etc/machine-id', 'utf8').trim();
  } catch { throw error(503, 'A stable machine identity could not be read. Licensing is blocked; no hostname-only fallback is used.'); }
}
let machine;
function installation() {
  if (!fs.existsSync(requestFile)) write(requestFile, {version: 1, nonce: crypto.randomBytes(32).toString('base64url')});
  machine ??= machineIdentity();
  const state = read(requestFile);
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(['TD', machine, state.nonce])).digest('hex');
  return {product: 'TD', version: 1, installation: fingerprint};
}
function verifyKey(key) {
  if (typeof key !== 'string' || key.length > 8000) throw error(400, 'Enter a valid installation key.');
  const parts = key.split('.');
  if (parts.length !== 3 || parts[0] !== 'TD1' || !parts.slice(1).every(p => /^[A-Za-z0-9_-]+$/.test(p))) throw error(400, 'The installation key format is invalid.');
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[1], 'base64url')); } catch { throw error(400, 'The installation key format is invalid.'); }
  const authorities = fs.existsSync(authorityFile) ? read(authorityFile).authorities : [];
  const authority = authorities?.find(a => a.keyId === payload.keyId);
  let verified = false;
  try { verified = authority && crypto.verify(null, Buffer.from('TD1.' + parts[1]), authority.publicKey, Buffer.from(parts[2], 'base64url')); } catch {}
  if (!verified) throw error(403, 'The installation key was not signed by this package’s owner.');
  if (payload.product !== 'TD' || payload.version !== 1 || payload.installation !== installation().installation ||
      !/^[0-9a-f-]{36}$/.test(payload.licenseId || '') || !payload.issuedTo || payload.singleUse !== true ||
      !Number.isFinite(Date.parse(payload.notBefore)) ||
      (payload.expiresAt !== null && !Number.isFinite(Date.parse(payload.expiresAt))) ||
      Date.parse(payload.notBefore) > Date.now() || (payload.expiresAt !== null && Date.parse(payload.expiresAt) <= Date.now())) {
    throw error(403, 'This key is expired, not yet valid, or belongs to another installation request.');
  }
  return payload;
}
function status() {
  const request = installation();
  let payload;
  if (fs.existsSync(activationFile)) {
    try { payload = verifyKey(read(activationFile).signedKey); } catch {}
  }
  return {activated: Boolean(payload), requestCode: 'TDR1.' + Buffer.from(JSON.stringify(request)).toString('base64url'),
    ownerPrepared: fs.existsSync(authorityFile) && read(authorityFile).authorities?.length > 0,
    license: payload ? {licenseId: payload.licenseId, issuedTo: payload.issuedTo, expiresAt: payload.expiresAt} : null};
}
function assertActivated() { if (!status().activated) throw error(423, 'Activate this installation with a one-time key issued by the package owner.'); }
let failures = 0, blockedUntil = 0;
function activate(input) {
  if (Date.now() < blockedUntil) throw error(429, 'Too many invalid installation keys. Try again in one minute.');
  if (fs.existsSync(activationFile)) throw error(409, 'This installation has already consumed its activation key. It uses the saved activation record on restart.');
  let payload;
  try { payload = verifyKey(input.key); }
  catch (failure) { if (++failures >= 8) { failures = 0; blockedUntil = Date.now() + 60000; } throw failure; }
  // Exclusive create prevents two concurrent activations from consuming the same request.
  try { fs.writeFileSync(activationFile, JSON.stringify({signedKey: input.key, consumedAt: new Date().toISOString(), licenseId: payload.licenseId}), {flag: 'wx', mode: 0o600}); }
  catch (failure) { if (failure.code === 'EEXIST') throw error(409, 'The installation key has already been consumed.'); throw failure; }
  failures = 0; return status();
}
module.exports = {status, activate, assertActivated, verifyKey};
