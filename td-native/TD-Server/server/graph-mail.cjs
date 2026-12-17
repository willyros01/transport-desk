'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {read, write, storeRoot} = require('./model.cjs');
const {parseReply, replySubject, maxReplyBytes} = require('./inbox.cjs');

const graphBase = 'https://graph.microsoft.com';
function createGraphMail(config, processReply) {
  const {graphMailbox, tenantId, clientId, clientSecret} = config;
  const userPath = config.delegated ? '/v1.0/me' : '/v1.0/users/' + encodeURIComponent(graphMailbox);
  let refreshToken=config.refreshToken;
  const deltaPath = userPath + '/mailFolders/inbox/messages/delta';
  const file = path.join(storeRoot, 'approval-mail', 'graph-' +
    createHash('sha256').update(JSON.stringify([tenantId, clientId, graphMailbox])).digest('hex') + '.json');
  const status = {mailbox: graphMailbox, lastChecked: null, error: null};
  let accessToken;
  let tokenExpires = 0;
  let running;
  let throttledUntil = 0;

  async function token() {
    if (tokenExpires > Date.now()) return accessToken;
    const response = await fetch('https://login.microsoftonline.com/' + tenantId + '/oauth2/v2.0/token', {
      method: 'POST', signal: AbortSignal.timeout(10_000), redirect: 'error',
      body: new URLSearchParams(config.delegated?{client_id:clientId,refresh_token:refreshToken,grant_type:'refresh_token',scope:require('./microsoft-quick.cjs').scope}:{client_id: clientId, client_secret: clientSecret,grant_type: 'client_credentials', scope: graphBase + '/.default'})
    });
    if (!response.ok) throw new Error('Microsoft Graph authorization failed.');
    const data = await response.json();
    if (!data.access_token) throw new Error('Microsoft Graph did not return a token.');
    if(config.delegated&&data.refresh_token&&data.refresh_token!==refreshToken){
      const vault=require('./vault.cjs'),current=vault.open();
      if(current.mail?.config.provider==='microsoft'&&current.mail.config.address===graphMailbox&&current.mail.config.clientId===clientId&&current.mail.secrets.refreshToken===refreshToken){current.mail.secrets.refreshToken=data.refresh_token;vault.save(current);}
      refreshToken=data.refresh_token;
    }
    accessToken = data.access_token;
    tokenExpires = Date.now() + Math.max(0, Number(data.expires_in) - 60) * 1000;
    return accessToken;
  }

  async function api(endpoint, options = {}) {
    const url = new URL(endpoint, graphBase);
    if (url.origin !== graphBase || url.username || url.password) throw new Error('Invalid Microsoft Graph URL.');
    const response = await fetch(url, {method: options.method || 'GET', body: options.body,
      signal: AbortSignal.timeout(15_000), redirect: 'error',
      headers: {Authorization: 'Bearer ' + await token(), Prefer: 'IdType="ImmutableId", odata.maxpagesize=25',
        ...options.headers}});
    if (response.status === 401) tokenExpires = 0;
    if (response.status === 429) {
      throttledUntil = Date.now() + Math.max(30, Number(response.headers.get('retry-after')) || 30) * 1000;
    }
    return response;
  }

  async function sendMail(message) {
    const response = await api(userPath + '/sendMail', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({message: {
        subject: message.subject, body: {contentType: 'HTML', content: message.html},
        toRecipients: [{emailAddress: {address: message.to}}],
        replyTo: [{emailAddress: {address: message.replyTo}}],
        // Microsoft Graph fileAttachment (base64 contentBytes), e.g. TD's root certificate in a first email.
        ...(message.attachments?.length ? {attachments: message.attachments.map(item => ({'@odata.type': '#microsoft.graph.fileAttachment',
          name: item.filename, contentType: item.contentType, contentBytes: Buffer.from(item.content).toString('base64')}))} : {})
      }, saveToSentItems: true})});
    if (response.status !== 202) throw new Error('Microsoft Graph did not accept the message.');
  }

  async function processItem(item) {
    if (!item.id || item['@removed'] || !replySubject.test(item.subject || '')) return;
    const response = await api(userPath + '/messages/' + encodeURIComponent(item.id) + '/$value');
    if (response.status === 404) return;
    if (!response.ok || !response.body) throw new Error('Could not read the Microsoft Graph message.');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxReplyBytes) { await reader.cancel(); return; }
      chunks.push(value);
    }
    const reply = await parseReply(Buffer.concat(chunks));
    if (reply) await processReply(reply);
  }

  async function scan() {
    if (throttledUntil > Date.now()) return {...status};
    try {
      let cursor = fs.existsSync(file) ? read(file).cursor : null;
      const cutoff = new Date(Date.now() - 48 * 3600_000).toISOString();
      const start = deltaPath + '?' + new URLSearchParams({'$select': 'id,subject',
        '$filter': 'receivedDateTime ge ' + cutoff, changeType: 'created'});
      for (let page = 0; page < 4; page++) {
        const response = await api(cursor || start);
        if (response.status === 410 && cursor) {
          fs.rmSync(file, {force: true});
          cursor = null;
          continue;
        }
        if (!response.ok) throw new Error('Could not check the Microsoft Graph inbox.');
        const result = await response.json();
        for (const item of result.value) await processItem(item);
        cursor = result['@odata.nextLink'] || result['@odata.deltaLink'];
        if (!cursor) throw new Error('Missing Microsoft Graph inbox cursor.');
        write(file, {cursor});
        if (!result['@odata.nextLink']) break;
      }
      status.lastChecked = new Date().toISOString();
      status.error = null;
    } catch {
      status.error = 'Could not check Microsoft Graph. Verify the app credentials and the mailbox permissions.';
    }
    return {...status};
  }

  return {
    sendMail, close() {},
    poll() {
      running ??= scan().finally(() => { running = null; });
      return running;
    },
    status: () => ({...status})
  };
}

module.exports = {createGraphMail};
