'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {randomBytes, createCipheriv, createDecipheriv, createHash} = require('node:crypto');
const {storeRoot, read, write} = require('./model.cjs');
const vaultFile = path.join(storeRoot, 'secrets.json');

function vaultKey() {
  if (process.env.TD_VAULT_KEY) {
    const key = Buffer.from(process.env.TD_VAULT_KEY, 'base64');
    if (key.length !== 32) throw new Error('TD_VAULT_KEY must contain a base64 encoded 32-byte key.');
    return key;
  }
  if (process.platform === 'darwin' && process.env.TD_VAULT_BACKEND !== 'file') {
    const account = createHash('sha256').update(storeRoot).digest('hex');
    const service = 'com.cuberoot.transportdesk';
    // The Keychain can stop and wait for a person (for example when it is
    // locked). Never let that freeze the server: give up after 25 seconds,
    // before the client's 30-second limit, and show a clear message. Nothing
    // is saved unless the key was really read or stored.
    const keychainWait = 25000;
    const keychainBusy = 'The Mac Keychain did not answer within 25 seconds. Open Keychain Access, make sure the login keychain is unlocked, then try again. Nothing was saved.';
    const result = require('node:child_process').spawnSync('/usr/bin/security',
      ['find-generic-password', '-s', service, '-a', account, '-w'], {encoding: 'utf8', timeout: keychainWait, killSignal: 'SIGKILL'});
    if (result.error?.code === 'ETIMEDOUT' || result.signal) throw new Error(keychainBusy);
    if (result.status === 0) {
      const key = Buffer.from(result.stdout.trim(), 'base64');
      if (key.length !== 32) throw new Error('The Transport Desk Keychain key is invalid.');
      return key;
    }
    if (fs.existsSync(vaultFile)) throw new Error('Unlock the Mac login Keychain to read the saved Transport Desk connection.');
    const key = randomBytes(32);
    try {
      execFileSync('/usr/bin/security', ['add-generic-password', '-s', service, '-a', account, '-w', key.toString('base64')],
        {stdio: ['ignore', 'ignore', 'pipe'], timeout: keychainWait, killSignal: 'SIGKILL'});
    } catch (failure) {
      if (failure.code === 'ETIMEDOUT' || failure.signal) throw new Error(keychainBusy);
      throw new Error('Allow Transport Desk to save its encryption key in the Mac login Keychain.');
    }
    return key;
  }
  const keyFile = path.join(storeRoot, 'vault-key');
  if (process.platform === 'win32') {
    const command = fs.existsSync(keyFile) ?
      '$x=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($x,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))' :
      '$x=New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($x); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($x,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
    let value;
    try {
      value = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName System.Security; ' + command],
        {input: fs.existsSync(keyFile) ? fs.readFileSync(keyFile) : '', encoding: 'utf8', windowsHide: true}).trim();
    } catch { throw new Error('Windows could not unlock the Transport Desk credential key.'); }
    if (!fs.existsSync(keyFile)) {
      fs.writeFileSync(keyFile, value, {flag: 'wx', mode: 0o600});
      return vaultKey();
    }
    return Buffer.from(value, 'base64');
  }
  // Unix service deployments can supply TD_VAULT_KEY through their secret manager.
  try { fs.writeFileSync(keyFile, randomBytes(32), {flag: 'wx', mode: 0o600}); }
  catch (failure) { if (failure.code !== 'EEXIST') throw failure; }
  const key = fs.readFileSync(keyFile);
  if (key.length !== 32) throw new Error('The Transport Desk vault key is invalid.');
  return key;
}

let cachedKey;
function open() {
  if (!fs.existsSync(vaultFile)) return {};
  cachedKey ??= vaultKey();
  const data = read(vaultFile);
  const cipher = createDecipheriv('aes-256-gcm', cachedKey, Buffer.from(data.nonce, 'base64'));
  cipher.setAAD(Buffer.from('TransportDesk vault v1'));
  cipher.setAuthTag(Buffer.from(data.tag, 'base64'));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(data.content, 'base64')), cipher.final()]).toString('utf8'));
}
function seal(value, aad = 'TransportDesk vault v1') {
  cachedKey ??= vaultKey();
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cachedKey, nonce);
  cipher.setAAD(Buffer.from(aad));
  const content = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return {version: 1, nonce: nonce.toString('base64'), content: content.toString('base64'), tag: cipher.getAuthTag().toString('base64')};
}
function unseal(data, aad = 'TransportDesk vault v1') {
  cachedKey ??= vaultKey();
  const cipher = createDecipheriv('aes-256-gcm', cachedKey, Buffer.from(data.nonce, 'base64'));
  cipher.setAAD(Buffer.from(aad)); cipher.setAuthTag(Buffer.from(data.tag, 'base64'));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(data.content, 'base64')), cipher.final()]));
}
function save(value) { write(vaultFile, seal(value)); }
function prepareServiceKey() {
  if (process.platform !== 'darwin') return;
  cachedKey ??= vaultKey();
  const file = path.join(storeRoot, 'vault-key');
  if (fs.existsSync(file)) {
    if (!require('node:crypto').timingSafeEqual(fs.readFileSync(file), cachedKey)) throw new Error('The existing unattended-service key does not match the Keychain key. Nothing was overwritten.');
  } else fs.writeFileSync(file, cachedKey, {flag: 'wx', mode: 0o600});
  fs.chmodSync(file, 0o600);
  console.log('The service-owned key file is prepared for unattended operation. Keep the runtime directory private and protected in backups.');
}
function saveServiceEnvironment() {
  const current = open();
  current.serviceEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^TD_(?:SIM_|OIDC_|DIRECTORY_|RFC_|JCO_|SMTP_|IMAP_|ICLOUD_|GRAPH_|WORKSPACE_|MAIL_GATEWAY|JAVA$)/.test(key)));
  save(current);
}
module.exports = {open, save, seal, unseal, prepareServiceKey, saveServiceEnvironment};
