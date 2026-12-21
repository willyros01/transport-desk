'use strict';

const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const upstream = new URL(process.env.TD_SERVER_URL || 'https://127.0.0.1:8766');
if (upstream.protocol !== 'https:' || upstream.username || upstream.password || upstream.pathname !== '/') {
  throw new Error('TD_SERVER_URL must be an HTTPS origin.');
}
const publicOrigin = new URL(process.env.TD_PUBLIC_ORIGIN || 'https://localhost:8765');
if (publicOrigin.protocol !== 'https:') throw new Error('TD_PUBLIC_ORIGIN must use HTTPS.');
const allowedHosts=new Set();
function updateAliases(fallback){
 allowedHosts.clear();allowedHosts.add(publicOrigin.host);
 if(process.env.TD_NETWORK_MODE==='automatic'){
  for(const name of [fallback,'127.0.0.1','localhost'].filter(Boolean)){
   const alias=new URL(publicOrigin.origin);alias.hostname=name;allowedHosts.add(alias.host);
  }
 }
}
updateAliases(process.env.TD_NETWORK_FALLBACK);
const caFile=Object.hasOwn(process.env,'TD_SERVER_CA_CERT')?process.env.TD_SERVER_CA_CERT:process.env.TD_CA_CERT;
const ca=caFile?fs.readFileSync(caFile):undefined;
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/landscapes.js', ['landscapes.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/td-approved-logo.png', ['td-approved-logo.png', 'image/png']],
  // SAP's 72 typeface (Apache License 2.0, see fonts/LICENSE-72-font.txt and fonts/NOTICE.txt).
  ['/fonts/72-Regular.woff2', ['fonts/72-Regular.woff2', 'font/woff2']],
  ['/fonts/72-Bold.woff2', ['fonts/72-Bold.woff2', 'font/woff2']]
]);
const server = https.createServer({
  key: fs.readFileSync(process.env.TD_TLS_KEY), cert: fs.readFileSync(process.env.TD_TLS_CERT), minVersion: 'TLSv1.2'
}, (request, response) => {
  if (!allowedHosts.has(request.headers.host) || !request.url?.startsWith('/') || request.url.startsWith('//') || request.url.includes('\\')) {
    response.writeHead(400).end('Use the configured client address.');
    return;
  }
  const pathname = new URL(request.url, publicOrigin).pathname;
  if (request.method === 'GET' && assets.has(pathname)) {
    // Visiting / also lets the service discover an existing SSO session.
    const params = new URL(request.url, publicOrigin).searchParams;
    if (pathname !== '/' || params.has('sso') || params.has('local') || params.has('set-password')) {
      return serve(pathname, response);
    }
    const check = https.request(new URL('/api/session', upstream), {
      ca, headers: {Host: upstream.host, Cookie: request.headers.cookie || ''}, timeout: 10_000
    }, result => {
      const chunks = [];
      result.on('data', part => chunks.push(part));
      result.on('end', () => {
        try {
          const session = JSON.parse(Buffer.concat(chunks));
          const paused = String(request.headers.cookie || '').includes('td_sso_paused=1');
          if (!session.user && session.ssoAvailable && session.licensing?.activated && !session.bootstrapRequired && !paused) {
            response.writeHead(303, {Location: '/auth/silent', 'Cache-Control': 'no-store'}).end();
          } else serve('/', response);
        } catch { response.writeHead(502).end('Could not read the TD server response.'); }
      });
    });
    check.on('timeout', () => check.destroy());
    check.on('error', () => response.writeHead(502).end('TD server unavailable.'));
    check.end();
    return;
  }
  if (!pathname.startsWith('/api/') && !pathname.startsWith('/auth/')) {
    response.writeHead(404).end('Page not found.');
    return;
  }
  const headers = {...request.headers, host: upstream.host};
  // An IP fallback is an explicitly permitted local origin, not a general CSRF bypass.
  if(request.method==='POST'&&request.headers.host!==publicOrigin.host){
    if(request.headers.origin!=='https://'+request.headers.host)return response.writeHead(403).end('The request origin was rejected.');
    headers.origin=publicOrigin.origin;
  }
  delete headers.connection;
  const proxy = https.request(new URL(request.url, upstream), {
    method: request.method, ca, headers, timeout: 30_000
  }, result => {
    response.writeHead(result.statusCode, result.headers);
    result.pipe(response);
  });
  proxy.on('timeout', () => proxy.destroy());
  proxy.on('error', () => {
    if (!response.headersSent) response.writeHead(502).end('TD server unavailable.');
    else response.destroy();
  });
  request.on('aborted', () => proxy.destroy());
  response.on('close', () => { if (!response.writableEnded) proxy.destroy(); });
  request.pipe(proxy);
});

function serve(pathname, response) {
  const [file, contentType] = assets.get(pathname);
  response.writeHead(200, {'Content-Type': contentType, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
  response.end(fs.readFileSync(path.join(__dirname, file)));
}
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
const connections = new Set();
server.on('connection', socket => {
  connections.add(socket);
  socket.once('close', () => connections.delete(socket));
});
// Renew a TD-made certificate (same local CA) at start and once a day when fewer than 30 days remain;
// the new certificate is loaded without a restart. Company certificates are left alone.
async function renewCertificate() {
  try {
    const result = await require('../shared/certificates.cjs').renewIfDue({key: process.env.TD_TLS_KEY, cert: process.env.TD_TLS_CERT, days: Number(process.env.TD_CERT_RENEW_DAYS || 30)});
    if (result.renewed) {
      server.setSecureContext({key: fs.readFileSync(process.env.TD_TLS_KEY), cert: fs.readFileSync(process.env.TD_TLS_CERT), minVersion: 'TLSv1.2'});
      console.log('HTTPS certificate renewed with the same local CA; valid until ' + result.validTo + '.');
    }
  } catch (failure) { console.error('Certificate renewal check failed: ' + failure.message); }
}
setInterval(renewCertificate, Number(process.env.TD_CERT_CHECK_MS || 86_400_000)).unref();
renewCertificate().finally(() => server.listen(Number(process.env.TD_CLIENT_PORT || publicOrigin.port || 443), process.env.TD_CLIENT_BIND || '0.0.0.0',
  () => console.log('TD client 0.5.7.5 at ' + publicOrigin.origin)));
function shutdown() {
  // A connection waiting for its first TLS bytes can otherwise outlive a stop.
  const drain = setTimeout(() => {
    for (const socket of connections) socket.destroy();
  }, 5000);
  drain.unref();
  server.close(() => {
    clearTimeout(drain);
    process.exit(0);
  });
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, shutdown);
process.on('message', message=>{
 if(message?.type==='network-restart')shutdown();
 if(message?.type==='network-refresh'){
  try{server.setSecureContext({key:fs.readFileSync(process.env.TD_TLS_KEY),cert:fs.readFileSync(process.env.TD_TLS_CERT),minVersion:'TLSv1.2'});updateAliases(message.fallback);}
  catch(error){console.error('Could not reload the network certificate: '+error.message);}
 }
});
