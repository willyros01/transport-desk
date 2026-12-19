'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const https = require('node:https');
const {randomBytes, randomUUID, generateKeyPairSync, scryptSync} = require('node:crypto');

const ACR = 'urn:transportdesk:lab:mfa';
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
function write(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, {force: true}); }
}
function config(root, previous, input) {
  const organization = String(input.organization || '').trim();
  const issuer = new URL(input.issuer);
  const callback = new URL(input.callback);
  for (const url of [issuer, callback]) {
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw Error('Enter HTTPS addresses without credentials, queries or fragments.');
  }
  if (!organization || organization.length > 120 || /[\x00-\x1f]/.test(organization))
    throw Error('Enter the licensed organization name.');
  if (issuer.pathname !== '/' || callback.pathname !== '/auth/callback')
    throw Error('Use a provider origin and the exact TD callback ending in /auth/callback.');
  if (previous && previous.issuer !== issuer.origin)
    throw Error('The issuer is already registered. Keep this address so enrolled identities remain valid.');
  const bind = String(input.bind || '127.0.0.1').trim();
  if (net.isIP(bind) !== 4 || ['0.0.0.0','255.255.255.255'].includes(bind))
    throw Error('Enter a specific IPv4 address for the Simulator listener.');
  const port = Number(issuer.port || 443);
  if (port < 1024) throw Error('Use an issuer port from 1024 to 65535.');
  const generated = previous || {};
  const users = {...generated.users};
  const email = String(input.email || '').trim().toLowerCase();
  const password = String(input.password || '');
  if (email || password) {
    if (email.length > 250 || !/^[a-z0-9][a-z0-9._+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(email) ||
        password.length < 12 || password.length > 200)
      throw Error('Enter a full email address and a lab password of 12 to 200 characters.');
    const existing = users[email];
    const salt = randomBytes(16).toString('hex');
    const secret = input.mfa === true ? existing?.otp || Array.from(randomBytes(32), b => base32[b & 31]).join('') : '';
    users[email] = {id: existing?.id || randomUUID(), salt, hash: scryptSync(password, salt, 64).toString('hex'), otp: secret, disabled: existing?.disabled || false};
  }
  if (!Object.keys(users).length) throw Error('Create a lab account before saving the provider.');
  const jwk = generated.jwk || {...generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey.export({format: 'jwk'}), kid: randomUUID(), alg: 'RS256', use: 'sig'};
  return {organization, issuer: issuer.origin, callback: callback.href, bind, port, users, jwk,
    clientId: generated.clientId || 'td-' + randomBytes(12).toString('hex'),
    clientSecret: generated.clientSecret || randomBytes(32).toString('base64url'),
    cookieKey: generated.cookieKey || randomBytes(32).toString('base64url'), enabled: generated.enabled || false,
    tlsDir: path.join(root, 'tls')};
}
function summary(c) {
  if (!c) return {configured: false, enabled: false};
  return {configured: true, enabled: c.enabled, organization: c.organization,
    issuer: c.issuer, callback: c.callback, bind: c.bind, clientId: c.clientId, type: 'OpenID Connect',
    ca: path.join(c.tlsDir, 'root.crt'), acr: ACR, users: Object.entries(c.users).map(([email, user]) => ({email, disabled: Boolean(user.disabled)}))};
}
async function ready(c) {
  if (!c?.enabled) return false;
  try {
    return await new Promise(resolve => {
      const url = new URL(c.issuer);
      const request = https.get({hostname: c.bind, port: c.port, servername: net.isIP(url.hostname) ? undefined : url.hostname,
        headers: {Host: url.host}, path: '/.well-known/openid-configuration',
        ca: fs.readFileSync(path.join(c.tlsDir, 'root.crt')),
        checkServerIdentity: (_, peer) => require('node:tls').checkServerIdentity(url.hostname, peer)}, response => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { data += chunk; if (data.length > 128 * 1024) request.destroy(); });
        response.on('end', () => {
          try { resolve(response.statusCode === 200 && JSON.parse(data).issuer === c.issuer); }
          catch { resolve(false); }
        });
      });
      request.setTimeout(1200, () => request.destroy());
      request.on('error', () => resolve(false));
    });
  } catch { return false; }
}
// Key URI format of Google Authenticator (otpauth://totp/<issuer>:<account>?secret=..&issuer=..), as the
// provider checks codes: HMAC-SHA1, 6 digits, 30 seconds.
function otpUri(issuer, email, secret) {
  const label = encodeURIComponent(issuer || 'TD Lab sign-in');
  return 'otpauth://totp/' + label + ':' + encodeURIComponent(email) + '?secret=' + secret + '&issuer=' + label + '&algorithm=SHA1&digits=6&period=30';
}
async function action(root, command, input) {
  const file = path.join(root, 'config.json');
  let c = read(file);
  if (command === 'sso-status') return {...summary(c), ready: await ready(c)};
  if (command === 'sso-setup') {
    const next = config(root, c, input);
    const helper = path.join(__dirname, 'shared', 'certificates.cjs');
    const {ensureCertificates} = require(fs.existsSync(helper) ? helper : '../../TD-Server/shared/certificates.cjs');
    const hostname = new URL(next.issuer).hostname;
    await ensureCertificates({directory: next.tlsDir, hostname, names: [hostname], caName: 'TD Simulator Lab SSO CA'});
    write(file, next);
    return {...summary(next), ready: false};
  }
  if (!c) throw Error('Save SSO setup first.');
  if (command === 'sso-switch') {
    if (typeof input.enabled !== 'boolean') throw Error('Choose On or Off.');
    c = {...c, enabled: input.enabled};
    write(file, c);
    if (input.enabled) {   // the browser opens the lab sign-in page without a warning
      const helper = path.join(__dirname, 'shared', 'certificates.cjs');
      require(fs.existsSync(helper) ? helper : '../../TD-Server/shared/certificates.cjs').trustOnMac(c.tlsDir);
    }
    return {...summary(c), ready: false};
  }
  if (command === 'sso-rotate' || command === 'sso-end-sessions' || command === 'sso-user') {
    if (command === 'sso-rotate') c.clientSecret = randomBytes(32).toString('base64url');
    if (command === 'sso-end-sessions') c.cookieKey = randomBytes(32).toString('base64url');
    if (command === 'sso-user') {
      const email = String(input.email || '').trim().toLowerCase();
      if (!Object.hasOwn(c.users,email) || typeof input.disabled !== 'boolean') throw Error('Choose a lab account.');
      c.users[email].disabled = input.disabled;
    }
    write(file,c);
    return {...summary(c), ready: false};
  }
  if (command === 'sso-secret') {
    const email = String(input.email || '').trim().toLowerCase();
    const otp = Object.hasOwn(c.users, email) ? c.users[email].otp : '';
    return {clientSecret: c.clientSecret, otp, otpUri: otp ? otpUri(c.organization, email, otp) : ''};
  }
  throw Error('Unknown SSO setup action.');
}
module.exports = {action, ACR, base32, otpUri};
