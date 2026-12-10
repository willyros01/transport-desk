'use strict';
// TD Simulator lab hand-off (W5). Works only when TD Server and a running TD Simulator are on the same
// computer: the control token is read from this server user's home and the simulator answers only
// 127.0.0.1 callers that present it. The lab password is passed straight into the encrypted SAP
// settings (vault); it is never returned to a browser, logged or written to a plain file.
// Copied from td-native/desktop/simulator.cjs labCredential(); keep the two in step.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const controlUrl = 'http://127.0.0.1:8781';
const tokenFile = (home = os.homedir()) => path.join(home, '.td-rfc-lab', 'desktop-control-token');

async function labCredential({home = os.homedir(), timeoutMs = 3000} = {}) {
  let secret;
  try { secret = fs.readFileSync(tokenFile(home), 'utf8').trim(); }
  catch { throw Error('TD Simulator has not been started on this computer.'); }
  let response;
  try { response = await fetch(controlUrl + '/lab-credential', {method: 'POST', headers: {Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json'}, body: '{}', signal: AbortSignal.timeout(timeoutMs)}); }
  catch { throw Error('TD Simulator is not running or not answering on this computer.'); }
  if (!response.ok) throw Error('TD Simulator refused the request (status ' + response.status + ').');
  const body = await response.json();
  if (typeof body.user !== 'string' || typeof body.password !== 'string' || !Array.isArray(body.systems)) throw Error('TD Simulator gave an unexpected answer.');
  return {user: body.user, password: body.password, systems: body.systems};
}

// Cheap check for the setup screen: is a TD Simulator running on this computer? (No password involved.)
let cached = {at: 0, value: false};
async function labAvailable({home = os.homedir()} = {}) {
  if (Date.now() - cached.at < 5000) return cached.value;
  let value = false;
  try {
    const secret = fs.readFileSync(tokenFile(home), 'utf8').trim();
    const response = await fetch(controlUrl + '/status', {headers: {Authorization: 'Bearer ' + secret}, signal: AbortSignal.timeout(1500)});
    value = response.ok;
  } catch {}
  cached = {at: Date.now(), value};
  return value;
}

module.exports = {labCredential, labAvailable};
