'use strict';

const {error} = require('./model.cjs');
let cached;
function settings() {
  const cfg = require('./sso-config.cjs').settings();
  if (cfg.type === 'entra' && cfg.directoryClientId && cfg.directoryClientSecret) return {provider: 'entra', tenant: cfg.tenant, client: cfg.directoryClientId, secret: cfg.directoryClientSecret};
  return {provider: process.env.TD_DIRECTORY_PROVIDER || '', tenant: process.env.TD_DIRECTORY_TENANT_ID || '',
    client: process.env.TD_DIRECTORY_CLIENT_ID || '', secret: process.env.TD_DIRECTORY_CLIENT_SECRET || ''};
}
async function verify(login) {
  if (typeof login !== 'string' || login.length > 250 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login)) {
    throw error(400, 'Enter the full company sign-in ID, such as name@company.example.');
  }
  const cfg = settings();
  if (!cfg.provider) return {login: login.toLowerCase(), verification: 'pending-sso'};
  if (cfg.provider !== 'entra' || !/^[a-f0-9-]{36}$/i.test(cfg.tenant) || !cfg.client || !cfg.secret) {
    throw error(409, 'The server directory connector is incomplete. The account has not been verified.');
  }
  try {
    if (!cached || cached.expires <= Date.now()) {
      const reply = await fetch('https://login.microsoftonline.com/' + cfg.tenant + '/oauth2/v2.0/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({grant_type: 'client_credentials', client_id: cfg.client,
          client_secret: cfg.secret, scope: 'https://graph.microsoft.com/.default'})});
      if (!reply.ok) throw new Error();
      const result = await reply.json();
      if (!result.access_token) throw new Error();
      cached = {token: result.access_token, expires: Date.now() + Math.max(0, Number(result.expires_in) - 60) * 1000};
    }
    const reply = await fetch('https://graph.microsoft.com/v1.0/users/' + encodeURIComponent(login) +
      '?$select=id,userPrincipalName,displayName,mail,accountEnabled', {
      redirect: 'error', signal: AbortSignal.timeout(10000), headers: {Authorization: 'Bearer ' + cached.token}});
    if (reply.status === 404) throw error(400, 'That user ID does not exist in the configured company directory.');
    if (!reply.ok) throw new Error();
    const user = await reply.json();
    if (user.accountEnabled !== true) throw error(400, 'That company account is disabled.');
    if (!user.id || !user.userPrincipalName) throw new Error();
    return {verification: 'directory-verified', login: user.userPrincipalName.toLowerCase(),
      directoryObjectId: user.id, directoryTenant: cfg.tenant.toLowerCase(),
      name: user.displayName, email: user.mail || user.userPrincipalName};
  } catch (failure) {
    if (failure.status) throw failure;
    throw error(502, 'Company directory verification failed. Check directory permissions, tenant and application credentials. The account was not activated.');
  }
}
module.exports = {verify, settings};
