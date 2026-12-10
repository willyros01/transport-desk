'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {error, storeRoot, read, write} = require('./model.cjs');
const file = path.join(storeRoot, 'mail-settings.json');
const vault = require('./vault.cjs');
const text = value => typeof value === 'string' ? value.trim() : '';
const addressOk = value => /^[^\s@<>,;?&]+@[^\s@<>,;?&]+\.[^\s@<>,;?&]+$/.test(value);
const hostOk = value => /^[a-z0-9.-]+$/i.test(value);
// Mailboxes that need only the address and an app password: the servers are known.
const appPassword = {
  gmail: {smtp: ['smtp.gmail.com', 587, false], imap: 'imap.gmail.com', name: 'Google app password', check: pass => /^[a-zA-Z0-9]{16}$/.test(pass) || 'Enter the 16-character Google app password.'},
  icloud: {smtp: ['smtp.mail.me.com', 587, false], imap: 'imap.mail.me.com', name: 'iCloud app-specific password', domains: /@(?:icloud\.com|me\.com|mac\.com)$/i, imapUser: address => address.split('@')[0]},
  outlook: {smtp: ['smtp-mail.outlook.com', 587, false], imap: 'outlook.office365.com', name: 'Outlook.com app password', domains: /@(?:outlook|hotmail|live|msn)\.[a-z.]+$/i},
  yahoo: {smtp: ['smtp.mail.yahoo.com', 465, true], imap: 'imap.mail.yahoo.com', name: 'Yahoo app password', domains: /@(?:yahoo|ymail|rocketmail)\.[a-z.]+$/i}
};

function settings(input) {
  const provider = input.provider;
  if (provider === 'disabled') return {provider};
  if (provider === 'microsoft') {
    const address=text(input.address),clientId=text(input.clientId);
    if(!addressOk(address)||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(clientId)) throw error(400,'Invalid Microsoft mailbox identity.');
    return {provider,address,clientId};
  }
  if (appPassword[provider]) {
    const address = text(input.address), rule = appPassword[provider];
    if (!addressOk(address) || (rule.domains && !rule.domains.test(address))) throw error(400, 'Enter the full ' + rule.name.replace(/ app.*$/, '') + ' address of the mailbox.');
    return {provider, address, ...(provider === 'icloud' ? {imapUser: text(input.imapUser)} : {})};
  }
  if (provider === 'graph') {
    const graphMailbox = text(input.graphMailbox);
    const tenantId = text(input.tenantId);
    const clientId = text(input.clientId);
    const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    if (!uuid.test(tenantId) || !uuid.test(clientId) || !addressOk(graphMailbox)) {
      throw error(400, 'Enter the Microsoft 365 mailbox, tenant ID, and application client ID.');
    }
    return {provider, graphMailbox, tenantId, clientId};
  }
  if (provider === 'workspace') {
    const workspaceMailbox = text(input.workspaceMailbox);
    const serviceAccount = text(input.serviceAccount);
    if (!addressOk(workspaceMailbox) || !addressOk(serviceAccount) || !serviceAccount.endsWith('.gserviceaccount.com')) {
      throw error(400, 'Enter the Google Workspace mailbox and service account email.');
    }
    return {provider, workspaceMailbox, serviceAccount};
  }
  if (!['custom', 'gateway'].includes(provider)) throw error(400, 'Choose an email option.');
  const fields = Object.fromEntries(['smtpHost', 'smtpFrom', 'smtpUser', 'imapHost', 'imapUser',
    'imapAddress', 'imapMailbox'].map(name => [name, text(input[name])]));
  fields.imapAddress ||= fields.smtpFrom;
  fields.imapMailbox ||= 'INBOX';
  const smtpPort = Number(input.smtpPort || 587);
  const imapPort = Number(input.imapPort || 993);
  const portOk = port => Number.isInteger(port) && port > 0 && port <= 65535;
  if (!portOk(smtpPort) || !hostOk(fields.smtpHost) || !addressOk(fields.smtpFrom) || !addressOk(fields.imapAddress) ||
      (provider === 'custom' && (!portOk(imapPort) || !hostOk(fields.imapHost) || !fields.imapUser)) ||
      Object.values(fields).some(value => value.length > 250 || /[\x00-\x1f\x7f]/.test(value))) {
    throw error(400, 'Enter valid mail server settings and a full reply address.');
  }
  return {provider, ...fields, smtpPort, imapPort, smtpSecure: input.smtpSecure === true || smtpPort === 465};
}

function connect(config, secrets) {
  const {smtpPassword, imapPassword, gatewayToken, clientSecret, privateKey} = secrets;
  if (config.provider === 'disabled') return null;
  if (config.provider === 'graph') {
    if (!clientSecret) throw error(400, 'Enter the Microsoft 365 application client secret.');
    return {from: config.graphMailbox, replyTo: config.graphMailbox, graph: {...config, clientSecret}};
  }
  if (config.provider === 'workspace') {
    try {
      if (require('node:crypto').createPrivateKey(privateKey).asymmetricKeyType !== 'rsa') throw new Error();
    } catch { throw error(400, 'Enter the RSA private key from the Google Workspace service account.'); }
    return {from: config.workspaceMailbox, replyTo: config.workspaceMailbox, workspace: {...config, privateKey}};
  }
  if (config.provider === 'microsoft') {
    if(!secrets.refreshToken)throw error(400,'Complete Microsoft sign-in first.');
    return {from:config.address,replyTo:config.address,graph:{graphMailbox:config.address,tenantId:'common',clientId:config.clientId,delegated:true,refreshToken:secrets.refreshToken}};
  }
  if (appPassword[config.provider]) {
    const rule = appPassword[config.provider], address = config.address, pass = String(imapPassword || '').replace(/\s/g, '');
    if (!pass) throw error(400, 'Enter the ' + rule.name + ' (not the normal password of the mailbox).');
    const problem = rule.check?.(pass);
    if (typeof problem === 'string') throw error(400, problem);
    const [host, port, secure] = rule.smtp;
    return {from: address, replyTo: address, smtp: {host, port, secure, auth: {user: address, pass}},
      imap: {host: rule.imap, port: 993, user: config.imapUser || rule.imapUser?.(address) || address, password: pass, mailbox: 'INBOX'}};
  }
  if (Boolean(config.smtpUser) !== Boolean(smtpPassword)) throw error(400, 'Enter both SMTP login values if needed.');
  if (config.provider === 'custom' && !imapPassword) throw error(400, 'Enter the inbox password.');
  if (config.provider === 'gateway' && !/^[A-Za-z0-9_-]{43,256}$/.test(gatewayToken || '')) {
    throw error(400, 'Enter a gateway bearer token with at least 43 URL-safe characters.');
  }
  return {
    from: config.smtpFrom, replyTo: config.imapAddress,
    smtp: {host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure,
      auth: config.smtpUser ? {user: config.smtpUser, pass: smtpPassword} : undefined},
    ...(config.provider === 'gateway' ? {gatewayToken} : {
      imap: {host: config.imapHost, port: config.imapPort, user: config.imapUser, password: imapPassword, mailbox: config.imapMailbox}
    })
  };
}

function createMailConfig() {
  const env = process.env;
  let config = fs.existsSync(file) ? read(file) : {provider: 'disabled'};
  const stored = vault.open();
  let storedMail = stored.mail;
  if (storedMail) config = storedMail.config;
  let active = storedMail ? connect(config, storedMail.secrets) : null;
  const managed = Boolean(env.TD_ICLOUD_ADDRESS || env.TD_ICLOUD_APP_PASSWORD || env.TD_SMTP_HOST || env.TD_IMAP_HOST || env.TD_MAIL_GATEWAY_TOKEN || env.TD_GRAPH_TENANT_ID || env.TD_WORKSPACE_SERVICE_ACCOUNT);
  if (managed) {
    config = env.TD_ICLOUD_ADDRESS || env.TD_ICLOUD_APP_PASSWORD ?
      settings({provider: 'icloud', address: env.TD_ICLOUD_ADDRESS, imapUser: env.TD_IMAP_USER}) :
      env.TD_GRAPH_TENANT_ID ? settings({provider: 'graph', graphMailbox: env.TD_GRAPH_MAILBOX,
        tenantId: env.TD_GRAPH_TENANT_ID, clientId: env.TD_GRAPH_CLIENT_ID}) :
      env.TD_WORKSPACE_SERVICE_ACCOUNT ? settings({provider: 'workspace', workspaceMailbox: env.TD_WORKSPACE_MAILBOX,
        serviceAccount: env.TD_WORKSPACE_SERVICE_ACCOUNT}) :
      settings({provider: env.TD_MAIL_GATEWAY_TOKEN ? 'gateway' : 'custom', smtpHost: env.TD_SMTP_HOST, smtpPort: env.TD_SMTP_PORT, smtpFrom: env.TD_SMTP_FROM,
        smtpUser: env.TD_SMTP_USER, smtpSecure: env.TD_SMTP_SECURE === '1', imapHost: env.TD_IMAP_HOST,
        imapPort: env.TD_IMAP_PORT, imapUser: env.TD_IMAP_USER, imapMailbox: env.TD_IMAP_MAILBOX, imapAddress: env.TD_IMAP_ADDRESS});
    active = connect(config, {smtpPassword: env.TD_SMTP_PASSWORD, imapPassword: env.TD_ICLOUD_APP_PASSWORD || env.TD_IMAP_PASSWORD,
      gatewayToken: env.TD_MAIL_GATEWAY_TOKEN, clientSecret: env.TD_GRAPH_CLIENT_SECRET, privateKey: env.TD_WORKSPACE_PRIVATE_KEY});
  }
  return {
    publicSettings: () => ({...config, connected: Boolean(active), managed, savedCredentials: Boolean(storedMail)}),
    connection: () => active,
    save(input,verifiedMicrosoft=false) {
      if(input.provider==='microsoft'&&!verifiedMicrosoft)throw error(400,'Use Microsoft sign-in to connect this mailbox.');
      if (managed) throw error(409, 'Email settings for this installation are managed by the server.');
      const next = settings(input);
      const provided = Object.fromEntries(['smtpPassword', 'imapPassword', 'gatewayToken', 'clientSecret', 'privateKey', 'refreshToken']
        .map(name => [name, typeof input[name] === 'string' ? input[name] : '']));
      const previous = vault.open().mail;
      const same = previous && JSON.stringify(previous.config) === JSON.stringify(next);
      const secrets = Object.fromEntries(Object.entries(provided).map(([key, value]) =>
        [key, value || (same ? previous.secrets[key] : '') || '']));
      const connection = connect(next, secrets);
      const current = vault.open();
      if (next.provider === 'disabled') delete current.mail;
      else current.mail = {config: next, secrets};
      vault.save(current);
      storedMail = current.mail;
      write(file, next);
      config = next;
      active = connection;
    }
  };
}

module.exports = {createMailConfig, appPassword};
