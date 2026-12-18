'use strict';
/**
 * trust.cjs — trust a company certificate authority (CA) for ONE outgoing HTTPS service of TD Server.
 *
 * Use it when a company service (company sign-in, ticket system, SAP BTP, …) has an HTTPS certificate issued by
 * a company CA that the operating system of the TD Server computer does not trust. TD then trusts that CA only
 * for the calls made with the function returned by fetchFor(); HTTPS stays mandatory and the host name of the
 * certificate is still checked. Nothing is added to the operating system or to Node's global trust.
 *
 * API (all synchronous except the returned fetch):
 *   check(pem)          -> {pem, hash, subject, notAfter, count}
 *                          Accepts only PEM "CERTIFICATE" blocks of CA certificates (normalized PEM, sha256 hash).
 *                          Refuses private keys, other PEM blocks, unreadable, non-CA and expired certificates
 *                          with a plain 400 error that tells the person what to choose instead.
 *   describe(pem)       -> {subject, notAfter, hash, count} for screens (no PEM content)
 *   save(name, pem)     -> check(pem) result; stores <TD data>/trust/<name>.pem (file 0600, folder 0700)
 *   load(name)          -> stored PEM or '' ; remove(name) deletes it
 *   fetchFor(pem, {timeout}) -> a fetch-compatible function (Request/URL/string, {method, headers, body, signal})
 *                          that only speaks HTTPS, never follows redirects (like redirect: 'manual'), and trusts
 *                          the given CA(s) plus Node's default roots. Use it as openid-client's customFetch, or
 *                          directly as `fetch` for a ticket system or SAP BTP client.
 *   httpsOptions(pem)   -> {ca, minVersion} for node:https / node:tls requests
 *   isTrustError(error) -> true when a failure (or one of its causes) was a certificate verification failure
 *   names               -> the store names in use (keep them unique per service: 'sso-issuer', 'tickets', 'btp')
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const {X509Certificate, createHash} = require('node:crypto');
const {storeRoot, error} = require('./model.cjs');

const directory = path.join(storeRoot, 'trust');
const NAME = /^[a-z][a-z0-9-]{0,40}$/;
const TRUST_CODES = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED', 'CERT_SIGNATURE_FAILURE',
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_REJECTED']);

function check(text) {
  if (typeof text !== 'string' || !text.trim()) throw error(400, 'Choose the CA certificate file (.crt, .pem or .cer in Base-64 / PEM format).');
  if (text.length > 256 * 1024) throw error(400, 'The certificate file is too large. Choose only the CA certificate.');
  const labels = [...text.matchAll(/-----BEGIN ([^-\r\n]+)-----/g)].map(match => match[1].trim());
  if (!labels.length) throw error(400, 'This is not a PEM certificate file. Export the CA certificate as Base-64 (PEM) and try again.');
  if (labels.some(label => /PRIVATE KEY/.test(label))) throw error(400, 'This file contains a private key. Never share a private key: choose the public CA certificate only.');
  if (labels.some(label => label !== 'CERTIFICATE')) throw error(400, 'The file must contain only certificates (BEGIN CERTIFICATE blocks).');
  const blocks = [...text.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)].map(match => match[0]);
  if (blocks.length !== labels.length || blocks.length > 10) throw error(400, 'The certificate file is damaged or holds too many certificates.');
  let certificates;
  try { certificates = blocks.map(block => new X509Certificate(block)); }
  catch { throw error(400, 'The certificate could not be read. Export the CA certificate as Base-64 (PEM) and try again.'); }
  if (certificates.some(certificate => !certificate.ca)) throw error(400, 'This is a server certificate, not a CA certificate. Choose the certificate of the authority (CA) that signed it.');
  const expired = certificates.find(certificate => Date.parse(certificate.validTo) <= Date.now());
  if (expired) throw error(400, 'This CA certificate expired on ' + new Date(expired.validTo).toISOString().slice(0, 10) + '. Choose the current CA certificate.');
  const pem = certificates.map(certificate => certificate.toString().trim() + '\n').join('');
  const subject = certificates[0].subject.split('\n').find(line => line.startsWith('CN='))?.slice(3) || certificates[0].subject.replace(/\n/g, ', ');
  return {pem, hash: createHash('sha256').update(pem).digest('hex'), subject, notAfter: new Date(certificates[0].validTo).toISOString(), count: certificates.length};
}
function describe(pem) { if (!pem) return null; const {subject, notAfter, hash, count} = check(pem); return {subject, notAfter, hash, count}; }

function file(name) {
  if (!NAME.test(name)) throw new Error('Invalid trust store name.');
  return path.join(directory, name + '.pem');
}
function save(name, pem) {
  const checked = check(pem);
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  try { fs.chmodSync(directory, 0o700); } catch {}
  const target = file(name), temp = target + '.' + process.pid + '.' + Date.now() + '.tmp';
  try {
    fs.writeFileSync(temp, checked.pem, {mode: 0o600, flag: 'wx'});
    fs.renameSync(temp, target);
  } finally { fs.rmSync(temp, {force: true}); }
  return checked;
}
function load(name) { try { return fs.readFileSync(file(name), 'utf8'); } catch (failure) { if (failure.code === 'ENOENT') return ''; throw failure; } }
function remove(name) { fs.rmSync(file(name), {force: true}); }

function roots() {
  try { return tls.getCACertificates('default'); } catch { return tls.rootCertificates; }
}
function httpsOptions(pem) { return {ca: [check(pem).pem, ...roots()], minVersion: 'TLSv1.2'}; }

function fetchFor(pem, {timeout = 15000, maxBytes = 5 * 1024 * 1024} = {}) {
  const {ca, minVersion} = httpsOptions(pem);
  return async function trustedFetch(input, init = {}) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.protocol !== 'https:') throw new TypeError('Transport Desk uses HTTPS only for this service.');
    const method = String(init.method || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
    const headers = new Headers(init.headers || (typeof input === 'object' && !(input instanceof URL) ? input.headers : undefined));
    let body = init.body;
    if (body instanceof URLSearchParams) {
      if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
      body = body.toString();
    } else if (body != null && typeof body !== 'string' && !(body instanceof Uint8Array)) body = Buffer.from(await new Response(body).arrayBuffer());
    return new Promise((resolve, reject) => {
      const request = https.request(url, {method, headers: Object.fromEntries(headers), ca, minVersion, timeout,
        servername: net.isIP(url.hostname) ? undefined : url.hostname, agent: false}, response => {
        const chunks = [];
        let size = 0;
        response.on('data', chunk => { size += chunk.length; if (size > maxBytes) request.destroy(new Error('The response is too large.')); else chunks.push(chunk); });
        response.on('error', reject);
        response.on('end', () => {
          const replyHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) if (value != null) for (const item of [].concat(value)) replyHeaders.append(key, item);
          const status = response.statusCode, empty = [204, 205, 304].includes(status) || method === 'HEAD';
          try {
            const reply = new Response(empty ? null : Buffer.concat(chunks), {status, statusText: response.statusMessage || '', headers: replyHeaders});
            Object.defineProperty(reply, 'url', {value: url.href});
            resolve(reply);
          } catch (failure) { reject(failure); }
        });
      });
      request.on('timeout', () => request.destroy(Object.assign(new Error('The service did not answer in time.'), {code: 'ETIMEDOUT'})));
      request.on('error', reject);
      const signal = init.signal;
      if (signal) {
        if (signal.aborted) request.destroy(signal.reason);
        else signal.addEventListener('abort', () => request.destroy(signal.reason), {once: true});
      }
      request.end(body);
    });
  };
}
function isTrustError(failure) {
  for (let item = failure, depth = 0; item && depth < 6; item = item.cause, depth++) if (TRUST_CODES.has(item.code)) return true;
  return false;
}
module.exports = {check, describe, save, load, remove, fetchFor, httpsOptions, isTrustError, names: ['sso-issuer', 'devices']};
