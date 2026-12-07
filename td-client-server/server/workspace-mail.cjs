'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {JWT} = require('google-auth-library');
const {read, write, storeRoot} = require('./model.cjs');
const {parseReply, maxReplyBytes} = require('./inbox.cjs');

const apiBase = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const lifetime = 48 * 3600_000;

function createWorkspaceMail(config, processReply) {
  const {workspaceMailbox, serviceAccount, privateKey} = config;
  const auth = new JWT({email: serviceAccount, key: privateKey, subject: workspaceMailbox,
    scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send']});
  const composer = require('nodemailer').createTransport({streamTransport: true, buffer: true,
    disableFileAccess: true, disableUrlAccess: true});
  const file = path.join(storeRoot, 'approval-mail', 'workspace-' +
    createHash('sha256').update(JSON.stringify([workspaceMailbox, serviceAccount])).digest('hex') + '.json');
  const status = {mailbox: workspaceMailbox, lastChecked: null, error: null};
  let running;
  let pageToken;

  async function api(suffix, options = {}) {
    const {token} = await auth.getAccessToken();
    if (!token) throw new Error('Google Workspace did not return a token.');
    const response = await fetch(apiBase + suffix, {...options, signal: AbortSignal.timeout(15_000), redirect: 'error',
      headers: {...options.headers, Authorization: 'Bearer ' + token}});
    if (response.status === 404 && !options.method) return null;
    if (!response.ok) throw new Error('Google Workspace mail request failed.');
    return response.json();
  }

  async function sendMail(message) {
    const result = await composer.sendMail(message);
    await api('/send', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({raw: result.message.toString('base64url')})});
  }

  async function scan() {
    try {
      const cutoff = Date.now() - lifetime;
      const seen = new Map((fs.existsSync(file) ? read(file) : []).filter(([, at]) => at > cutoff));
      for (let page = 0; page < 4; page++) {
        const query = new URLSearchParams({q: 'subject:"TD-REPLY" after:' + Math.floor(cutoff / 1000), labelIds: 'INBOX', maxResults: '25'});
        if (pageToken) query.set('pageToken', pageToken);
        const result = await api('?' + query);
        for (const {id} of result.messages || []) {
          if (seen.has(id)) continue;
          const message = await api('/' + encodeURIComponent(id) + '?format=raw');
          if (message?.raw && message.raw.length <= Math.ceil(maxReplyBytes * 4 / 3)) {
            const reply = await parseReply(Buffer.from(message.raw, 'base64url'));
            if (reply) await processReply(reply);
          }
          seen.set(id, Date.now());
          write(file, [...seen]);
        }
        pageToken = result.nextPageToken;
        if (!pageToken) break;
      }
      status.lastChecked = new Date().toISOString();
      status.error = null;
    } catch {
      pageToken = null;
      status.error = 'Could not check Google Workspace. Verify the service account, delegated mailbox, and Gmail API scopes.';
    }
    return {...status};
  }

  return {
    sendMail, close() { composer.close(); },
    poll() {
      running ??= scan().finally(() => { running = null; });
      return running;
    },
    status: () => ({...status})
  };
}

module.exports = {createWorkspaceMail};
