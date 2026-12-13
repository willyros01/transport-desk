import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import {createHmac, randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import Provider from 'oidc-provider';
import setup from './setup.cjs';

const {ACR, base32} = setup;
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const issuer = new URL(config.issuer);
const users = new Map(Object.entries(config.users).filter(([, user]) => !user.disabled));
const accounts = new Map([...users].map(([email, user]) => [user.id, {email, ...user}]));
const forms = new Map();
const usedCounters = new Map();
const attempts = new Map();
const derive = promisify(scrypt);
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const provider = new Provider(config.issuer, {
  clients: [{client_id: config.clientId, client_secret: config.clientSecret, redirect_uris: [config.callback],
    response_types: ['code'], grant_types: ['authorization_code'], token_endpoint_auth_method: 'client_secret_post'}],
  jwks: {keys: [config.jwk]},
  cookies: {keys: [config.cookieKey]},
  claims: {email: ['email','email_verified'], profile: ['name']},
  conformIdTokenClaims: false,
  features: {devInteractions: {enabled: false}, userinfo: {enabled: true}},
  pkce: {required: () => true},
  interactions: {url: (_, interaction) => '/lab-login/' + interaction.uid},
  acrValues: [ACR],
  ttl: {Interaction: 300, Session: 3600, Grant: 3600, AuthorizationCode: 60, IdToken: 300, AccessToken: 300},
  async findAccount(_, sub) {
    const user = accounts.get(sub);
    if (user) return {accountId: sub, async claims() {
      return {sub, name: user.email.split('@')[0], email: user.email, email_verified: true};
    }};
  }
});
const handler = provider.callback();
function content(response, status, body) {
  // Keep the Origin header on the same-origin form POST without sending a cross-origin referrer.
  response.writeHead(status, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(config.callback).href}; frame-ancestors 'none'`});
  response.end(body);
}
function page(response, uid, message = '') {
  if (forms.size >= 1000 && !forms.has(uid)) return content(response, 429, '<h1>Try again shortly</h1>');
  const csrf = randomBytes(24).toString('base64url');
  forms.set(uid, {csrf, expires: Date.now() + 300000});
  return content(response, 200, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Company sign-in</title><style>body{font:22px system-ui;max-width:29em;margin:6vh auto;padding:1em}label,input{display:block}input,button{font:inherit;padding:.5em;max-width:100%;box-sizing:border-box}label{margin-bottom:1em}</style>
    <h1>${escape(config.organization)}</h1><h2>Company sign-in</h2><p role="status">${escape(message)}</p>
    <form method="post"><input type="hidden" name="csrf" value="${csrf}">
    <label>Email<input name="email" type="email" autocomplete="username" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <label>Authenticator code (if enabled)<input name="otp" inputmode="numeric" autocomplete="one-time-code"></label>
    <button>Sign in</button></form></html>`);
}
function verifyOtp(user, value) {
  if (!user.otp || !/^\d{6}$/.test(value)) return false;
  const bytes = [];
  let bits = 0, word = 0;
  for (const char of user.otp) {
    word = (word << 5) | base32.indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((word >>> bits) & 255); }
  }
  const now = Math.floor(Date.now()/30000);
  for (const counter of [now-1, now, now+1]) {
    if (counter <= (usedCounters.get(user.id) || 0)) continue;
    const tick = Buffer.alloc(8);
    tick.writeBigUInt64BE(BigInt(counter));
    const hash = createHmac('sha1', Buffer.from(bytes)).update(tick).digest();
    const code = String((hash.readUInt32BE(hash[hash.length-1] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
    if (timingSafeEqual(Buffer.from(code), Buffer.from(value))) {
      usedCounters.set(user.id, counter);
      return true;
    }
  }
  return false;
}
async function readForm(request) {
  let body = '';
  for await (const block of request) {
    body += block.toString();
    if (body.length > 4096) throw Error('Request too large');
  }
  return new URLSearchParams(body);
}
async function interaction(request, response, route) {
  const {uid, prompt, grantId, session, params} = await provider.interactionDetails(request, response);
  if (route !== '/lab-login/' + uid) return content(response, 400, '<h1>Start sign-in again</h1>');
  for (const [id, form] of forms) if (form.expires <= Date.now()) forms.delete(id);
  if (prompt.name === 'consent' && request.method === 'GET') {
    const grant = (grantId && await provider.Grant.find(grantId)) ||
      new provider.Grant({accountId: session.accountId, clientId: params.client_id});
    if (prompt.details.missingOIDCScope) grant.addOIDCScope(prompt.details.missingOIDCScope.join(' '));
    if (prompt.details.missingOIDCClaims) grant.addOIDCClaims(prompt.details.missingOIDCClaims);
    return provider.interactionFinished(request, response, {consent: {grantId: await grant.save()}}, {mergeWithLastSubmission: true});
  }
  if (prompt.name !== 'login') return content(response, 400, '<h1>Unsupported sign-in request</h1>');
  if (request.method === 'GET') return page(response, uid);
  if (request.method !== 'POST' || request.headers.origin !== issuer.origin || !request.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))
    return content(response, 403, '<h1>Start sign-in again</h1>');
  const form = await readForm(request);
  const expected = forms.get(uid);
  if (!expected || form.get('csrf') !== expected.csrf) return content(response, 403, '<h1>Start sign-in again</h1>');
  forms.delete(uid);
  const address = request.socket.remoteAddress;
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
  const throttle = attempts.get(address) || {count: 0, until: now + 60000};
  if (throttle.count >= 10 || attempts.size >= 500) return content(response, 429, '<h1>Try again in one minute</h1>');
  throttle.count++;
  attempts.set(address, throttle);
  const user = users.get((form.get('email') || '').trim().toLowerCase());
  const password = form.get('password') || '';
  if (password.length > 200) return page(response, uid, 'Check your sign-in details and try again.');
  const actual = await derive(password, user?.salt || 'td-lab-unknown-user', 64);
  if (!user || !timingSafeEqual(actual, Buffer.from(user.hash, 'hex')))
    return page(response, uid, 'Check your sign-in details and try again.');
  const mfa = user.otp ? verifyOtp(user, form.get('otp') || '') : false;
  if ((user.otp || params.acr_values?.split(' ').includes(ACR)) && !mfa)
    return page(response, uid, 'Use an enrolled account and valid authenticator code.');
  return provider.interactionFinished(request, response, {login: {accountId: user.id,
    acr: mfa ? ACR : undefined, amr: mfa ? ['pwd','otp'] : ['pwd']}}, {mergeWithLastSubmission: false});
}
const server = https.createServer({key: fs.readFileSync(path.join(config.tlsDir, 'server.key')),
  cert: fs.readFileSync(path.join(config.tlsDir, 'server.crt')), minVersion: 'TLSv1.2'}, (request, response) => {
  if (request.headers.host !== issuer.host) return content(response, 400, '<h1>Use the configured issuer address</h1>');
  const route = request.url?.split('?')[0] || '';
  if (!route.startsWith('/lab-login/')) return handler(request, response);
  interaction(request, response, route).catch(() => {
    if (!response.headersSent) content(response, 400, '<h1>Start sign-in again</h1>');
    else response.end();
  });
});
server.listen(config.port, config.bind);
