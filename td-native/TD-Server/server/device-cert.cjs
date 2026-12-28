'use strict';
/**
 * device-cert.cjs — the PUBLIC root certificate people install on their iPhone, iPad or computer so that the
 * browser trusts TD Client's HTTPS address. It is attached to the first email each person gets
 * (set-your-password link, password reset/resend, company sign-in welcome) as TD-root-certificate.crt.
 *
 * Where it comes from, in this order:
 *   1. TD Client on this computer: the caCert of its runtime.json (~/.transportdesk-client/runtime.json, usually
 *      ~/.transportdesk-client/tls/root.crt), or of the combined runtime when Server and Client run as one.
 *   2. Otherwise the file an administrator uploaded in Setup > More settings > "Certificate for people's devices".
 * Nothing is attached when TD Client's certificate comes from a public authority (devices already trust it),
 * when no certificate is known, or when the file is not a public CA certificate (a private key is never sent).
 * The file is read when each email is sent, so after a CA change the next emails carry the new file.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const {X509Certificate} = require('node:crypto');
const trust = require('./trust.cjs');

const STORE = 'devices', FILENAME = 'TD-root-certificate.crt', CONTENT_TYPE = 'application/x-x509-ca-cert';

function runtimeFiles() {
  const home = os.homedir(), files = [];
  if (process.env.TD_CLIENT_RUNTIME_DIR) files.push([path.join(process.env.TD_CLIENT_RUNTIME_DIR, 'runtime.json'), true]);
  files.push([path.join(home, '.transportdesk-client', 'runtime.json'), true]);
  // Server and Client installed as one (component "both"): the Client's certificate is in the shared runtime.
  for (const dir of [process.env.TD_RUNTIME_DIR, path.join(home, process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS' : '.transportdesk-cs')])
    if (dir) files.push([path.join(dir, 'runtime.json'), false]);
  return files;
}
function fromClient() {
  for (const [file, client] of runtimeFiles()) {
    let config;
    try { config = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (!config?.caCert || (!client && config.component !== 'both')) continue;
    try { return {source: 'client', file: config.caCert, bytes: fs.readFileSync(config.caCert)}; } catch { continue; }
  }
  return null;
}
let publicRoots;
function issuedByPublicAuthority(pem) {
  publicRoots ??= tls.rootCertificates.map(text => { try { return new X509Certificate(text); } catch { return null; } }).filter(Boolean);
  const certificates = [...pem.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)].map(match => new X509Certificate(match[0]));
  return certificates.some(certificate => publicRoots.some(root => root.fingerprint256 === certificate.fingerprint256 ||
    (certificate.checkIssued(root) && certificate.verify(root.publicKey))));
}
/** What would be attached now, and why (for the Setup screen and the mailer). */
function current() {
  const found = fromClient() || (() => { const pem = trust.load(STORE); return pem ? {source: 'upload', bytes: Buffer.from(pem)} : null; })();
  if (!found) return {attach: false, source: null, text: 'No certificate yet. Upload the root certificate of TD Client (root.crt) so people can install it on their devices.'};
  let checked;
  try { checked = trust.check(found.bytes.toString('utf8')); }
  catch (failure) { return {attach: false, source: found.source, error: true, text: 'The certificate cannot be sent: ' + failure.message}; }
  const from = found.source === 'client' ? 'TD Client on this computer' : 'uploaded by an administrator';
  if (issuedByPublicAuthority(checked.pem)) return {attach: false, source: found.source, public: true, subject: checked.subject,
    text: 'TD Client uses a certificate from a public authority (' + checked.subject + '). Devices already trust it, so nothing is attached.'};
  return {attach: true, source: found.source, subject: checked.subject, notAfter: checked.notAfter, hash: checked.hash, bytes: Buffer.from(checked.pem),
    text: 'First emails carry ' + FILENAME + ' (' + checked.subject + ', ' + from + ', valid until ' + checked.notAfter.slice(0, 10) + ').'};
}
// Only configured, public CA certificates are delivered. Never return original uploaded bytes.
const SSO_FILENAME = 'TD-lab-sign-in-root.crt';
function certificates() {
  const items = [], primary = current();
  if (primary.attach) items.push({...primary, filename: FILENAME});
  const sso = require('./sso-config.cjs').settings();
  if (sso.configured && sso.caPem) {
    const checked = trust.check(sso.caPem);
    if (!issuedByPublicAuthority(checked.pem) && !items.some(item => item.hash === checked.hash))
      items.push({...checked, filename: SSO_FILENAME, source: 'sign-in', bytes: Buffer.from(checked.pem)});
  }
  // A bundle is delivered as individual root certificates, so iOS installs each profile separately.
  const seen = new Set();
  return items.flatMap(item => {
    const blocks = item.bytes.toString('utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    return blocks.map((block, index) => {
      const certificate = new X509Certificate(block), fingerprint = certificate.fingerprint256;
      if (seen.has(fingerprint)) return null;
      seen.add(fingerprint);
      return {filename: index ? item.filename.replace('.crt', '-' + (index+1) + '.crt') : item.filename,
        source: item.source, subject: certificate.subject, fingerprint, bytes: Buffer.from(certificate.toString().trim() + '\n')};
    }).filter(Boolean);
  });
}
function status() { const {bytes, ...rest} = current(); return {...rest, uploaded: Boolean(trust.load(STORE)), filename: FILENAME,
  certificates: certificates().map(({bytes, ...item}) => item)}; }
function steps(origin) {
  return '\n\nInstall each attached public CA certificate separately. Verify each SHA-256 fingerprint with your TD administrator before trusting it.\n' +
    '1. iPhone or iPad: open one attachment in Mail or Files. Tap Allow or Close when Profile Downloaded appears.\n' +
    '2. Immediately open Settings > General > VPN & Device Management, select the downloaded profile, tap Install and confirm with your device passcode.\n' +
    '3. Open Settings > General > About > Certificate Trust Settings and enable full trust for that CA.\n' +
    '4. Repeat steps 1–3 for the next certificate, then open ' + (origin || 'the Transport Desk address') + ' in Safari.\n' +
    '5. Mac or Windows: add each verified CA to the trusted root certificates (Keychain Access or Trusted Root Certification Authorities).';
}
function forEmail(origin) {
  const items = certificates();
  if (!items.length) return null;
  return {text: steps(origin) + '\n\n' + items.map(item => item.filename + ': SHA-256 ' + item.fingerprint).join('\n'),
    attachments: items.map(item => ({filename: item.filename, contentType: CONTENT_TYPE, content: item.bytes}))};
}
function upload(pem) { trust.save(STORE, pem); return status(); }
function removeUpload() { trust.remove(STORE); return status(); }
module.exports = {current, status, certificates, forEmail, upload, removeUpload, steps, FILENAME, CONTENT_TYPE};
