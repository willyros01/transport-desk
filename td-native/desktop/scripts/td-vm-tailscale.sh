#!/bin/bash
# Transport Desk 0.5.7.7: make a restored TD on a Linux VM work over Tailscale, in one go.
#
# Run it on the VM as the account that uses TD (not root), right after TD Server > Full Restore and BEFORE the first
# Start. It uses the installed TD apps' own code (no settings typed in windows) and changes:
#   1. TD Server:  browser address https://<Tailscale address>:8765 (certificate renewed for it, same local CA)
#   2. TD Client:  the same browser address, listening on all networks, pointing at TD Server (127.0.0.1:8766)
#   3. Lab sign-in (TD Simulator): its address https://<Tailscale address>:<port>, listening on the Tailscale address,
#      certificate renewed for it, TD's return address <browser address>/auth/callback
#   4. TD Server's saved sign-in settings: the same new lab sign-in address (only if they pointed at the lab sign-in)
#   5. The people who sign in with the lab sign-in: their accounts follow the new lab sign-in address
#      (a copy of the people file is kept as access.json.before-<date>)
#   6. Linux trust (asks for this account's password once, sudo): TD's certificate and the lab sign-in certificate are
#      added to the VM's trusted list, readable by every account (644). The whole VM then trusts these two certificates.
#   7. Starts TD Simulator, TD Server and TD Client, and checks over Tailscale that TD and the lab sign-in answer
#   8. Closes the TD Client window app if it is open (open it again afterwards), and puts the two certificates other
#      devices must trust into ~/Downloads/TD-certificates
# Lab accounts and their authenticator codes keep working (the codes do not depend on the address).
# Because the sign-in address is a security setting, TD pauses operations once afterwards: sign in as an administrator
# with your password, open Setup and confirm the change. The script never bypasses that.
#
# Usage on the VM:            bash td-vm-tailscale.sh            (finds the Tailscale address by itself)
#                             bash td-vm-tailscale.sh 100.76.200.116
# From the Mac (no typing on the VM; it copies the script to the VM, then runs it there with a terminal for the password):
#   scp -i ~/Downloads/ssh-key-2026-12-21.key -o IdentitiesOnly=yes ~/Downloads/td-vm-tailscale.sh ubuntu@100.76.200.116: && ssh -t -i ~/Downloads/ssh-key-2026-12-21.key -o IdentitiesOnly=yes ubuntu@100.76.200.116 'bash td-vm-tailscale.sh'
set -uo pipefail
say() { printf '%s\n' "$*"; }
fail() { say ""; say "STOPPED: $*"; exit 1; }
[ "$(id -u)" -ne 0 ] || fail "Run this as the account that uses TD (for example ubuntu), not as root."

address="${1:-}"
if [ -z "$address" ]; then
  address=$(tailscale ip -4 2>/dev/null | head -n 1 || true)
  [ -n "$address" ] || address=$(ip -4 -o addr show dev tailscale0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1 || true)
fi
[[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "No Tailscale address found. Is Tailscale running on this VM? You can also give it: bash td-vm-tailscale.sh 100.x.y.z"
ip -4 -o addr show 2>/dev/null | grep -q " $address/" || fail "This VM does not have the address $address."

payload() { local m; m=$(dpkg-query -L "$1" 2>/dev/null | grep '/payload/COMPONENT$' | head -n 1); [ -n "$m" ] && dirname "$m"; }
server=$(payload td-server) || true; client=$(payload td-client) || true; simulator=$(payload td-simulator) || true
[ -n "$server" ] && [ -n "$client" ] || fail "TD Server and TD Client must be installed on this VM."
arch=$(uname -m); case "$arch" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; esac
node="$server/runtime/$arch/node"; [ -x "$node" ] || fail "TD's own runtime was not found in $server."

say "Transport Desk on this VM: setting every TD address to the Tailscale address $address"
work=$(mktemp -d) || fail "No temporary folder."; chmod 700 "$work"; trap 'rm -rf "$work"' EXIT
cat > "$work/td.cjs" <<'NODE'
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), https = require('node:https');
const {spawnSync} = require('node:child_process');
const address = process.env.TD_ADDRESS, home = os.homedir();
const payloads = {server: process.env.TD_SERVER, client: process.env.TD_CLIENT, simulator: process.env.TD_SIMULATOR || ''};
const origin = 'https://' + address + ':8765', serverUrl = 'https://127.0.0.1:8766';
const say = text => console.log(text), done = text => console.log('  OK  ' + text);
function stop(text) { console.log('\nSTOPPED: ' + text); process.exit(1); }
function control(app, action, input = {}) {
  const p = payloads[app], node = path.join(p, 'runtime', process.arch, 'node');   // each app with its own runtime
  const r = spawnSync(fs.existsSync(node) ? node : process.execPath, [path.join(p, 'control.cjs'), action], {input: JSON.stringify(input), encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024});
  if (r.status !== 0) throw Error(app + ' ' + action + ': ' + ((r.stderr || '').trim().split('\n').pop() || r.error));
  return JSON.parse(r.stdout);
}
function get(url, ca) {
  return new Promise(resolve => {
    const req = https.get(url, {ca, timeout: 10000}, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => { let body = b; try { body = JSON.parse(b); } catch {} resolve({status: r.statusCode, body}); }); });
    req.on('timeout', () => req.destroy(Error('timed out'))); req.on('error', e => resolve({status: 0, error: e.message}));
  });
}
const writeJSON = (file, value) => { const temp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {mode: 0o600}); fs.renameSync(temp, file); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const phase = process.env.TD_PHASE, stateFile = process.env.TD_STATE;
(async () => {
  if (phase === 'start') return start(JSON.parse(fs.readFileSync(stateFile, 'utf8')));
  const serverRoot = path.join(home, '.transportdesk-cs'), data = path.join(serverRoot, 'data');
  if (!fs.existsSync(path.join(data, 'activation.json'))) stop('TD Server has no restored data on this account (' + data + '). Do TD Server > Full Restore first, as this account.');
  const firstStartDone = !fs.existsSync(path.join(data, 'restored.json'));
  say('\n1. Stopping TD Client, TD Server and TD Simulator');
  for (const [app, action] of [['client', 'service-stop'], ['server', 'service-stop'], ...(payloads.simulator ? [['simulator', 'sim-stop']] : [])]) { try { control(app, action); } catch {} }
  done('stopped');

  // 2-3. TD's own setup actions (the same the windows use): they check the ports and renew the certificates.
  say('\n2. TD Server: browser address ' + origin);
  control('server', 'service-configure', {bind: '127.0.0.1', publicOrigin: origin, serverUrl});
  const s = control('server', 'service-defaults');
  if (s.publicOrigin !== origin) stop('TD Server kept the browser address ' + s.publicOrigin + '.');
  done('TD Server uses ' + origin + ' (TD Server itself listens only on this computer, ' + serverUrl + ')');
  say('\n3. TD Client: browser address ' + origin + ', listening on all networks');
  // TD Client's setup checks TD Server over HTTPS, so TD Server runs for that moment and is stopped again afterwards
  // (its sign-in settings may still change below).
  if (!control('server', 'service-start').running) stop('TD Server did not start with the new address.');
  const d = control('client', 'service-defaults');
  control('client', 'service-configure', {bind: '0.0.0.0', publicOrigin: origin, serverUrl, serverCaCert: d.serverCaCert});
  control('client', 'service-stop'); control('server', 'service-stop');
  const c = control('client', 'service-defaults');
  if (c.publicOrigin !== origin) stop('TD Client kept the browser address ' + c.publicOrigin + '.');
  done('TD Client uses ' + origin);

  // 4-5. Lab sign-in (TD Simulator) and TD Server's saved sign-in settings.
  const ssoFile = path.join(home, '.td-rfc-lab', 'sso', 'config.json');
  let ssoOld = null, ssoNew = null, labRoot = null;
  say('\n4. Lab sign-in (TD Simulator)');
  if (!fs.existsSync(ssoFile)) done('no lab sign-in on this computer: nothing to change');
  else {
    const lab = JSON.parse(fs.readFileSync(ssoFile, 'utf8'));
    ssoOld = lab.issuer; const port = Number(new URL(lab.issuer).port || lab.port || 8782);
    ssoNew = 'https://' + address + ':' + port;
    const tlsDir = lab.tlsDir && fs.existsSync(path.join(lab.tlsDir, 'root.crt')) ? lab.tlsDir : path.join(path.dirname(ssoFile), 'tls');
    const certs = require(path.join(payloads.server, 'application', 'shared', 'certificates.cjs'));
    const cert = path.join(tlsDir, 'server.crt'), key = path.join(tlsDir, 'server.key'), rootKey = path.join(tlsDir, 'root.key'), rootCert = path.join(tlsDir, 'root.crt');
    if (fs.existsSync(cert) && fs.existsSync(rootKey)) {
      const cover = certs.coverage(cert);
      await certs.issueLeaf({rootKey, rootCert, key, cert, hostname: address, dns: cover.dns, addresses: [...new Set([...cover.addresses, address])]});
    } else await certs.ensureCertificates({directory: tlsDir, hostname: address, names: [address, 'localhost'], ips: [address, '127.0.0.1'], caName: 'TD Simulator Lab SSO CA'});
    for (const f of [key, cert]) fs.chmodSync(f, 0o600);
    writeJSON(ssoFile, {...lab, issuer: ssoNew, bind: address, port, callback: origin + '/auth/callback', tlsDir});
    labRoot = rootCert;
    done('lab sign-in address ' + ssoNew + ' (was ' + ssoOld + '), certificate renewed, TD return address ' + origin + '/auth/callback');
  }
  say('\n5. TD Server sign-in settings');
  process.env.TRANSPORT_DESK_REQUEST_DIR = data;
  try { const rt = JSON.parse(fs.readFileSync(path.join(serverRoot, 'runtime.json'), 'utf8')); if (rt.vaultBackend) process.env.TD_VAULT_BACKEND = rt.vaultBackend; } catch {}
  const vault = require(path.join(payloads.server, 'application', 'server', 'vault.cjs'));
  const v = vault.open(), idp = v.identityProvider;
  let ssoChanged = false;
  if (!idp || !idp.issuer) done('company sign-in is not set up in TD: nothing to change');
  else if (ssoOld && idp.issuer.replace(/\/$/, '') === ssoOld.replace(/\/$/, '')) { v.identityProvider = {...idp, issuer: ssoNew}; vault.save(v); ssoChanged = true; done('TD now uses the lab sign-in at ' + ssoNew); }
  else done('TD uses a company sign-in service (' + idp.issuer + '): left as it is');

  // 5b. Each person who signs in with the lab sign-in stores its address (access.json, ssoIssuer). Move those from the old
  // lab sign-in address (and from TD's previous sign-in setting) to the new one. Other sign-in services are left alone.
  let moved = 0;
  if (ssoChanged) {
    const accessFile = path.join(data, 'access.json'), from = new Set([ssoOld, idp.issuer].map(x => String(x).replace(/\/$/, '')));
    if (fs.existsSync(accessFile)) {
      const state = JSON.parse(fs.readFileSync(accessFile, 'utf8'));
      for (const u of state.users || []) {
        const e = u.authType === 'sso' ? u : u.ssoLink;
        if (e && e.ssoIssuer && from.has(String(e.ssoIssuer).replace(/\/$/, ''))) { e.ssoIssuer = ssoNew; moved++; say('      ' + (u.name || u.id) + ': lab sign-in address ' + ssoNew); }
      }
      if (moved) { fs.copyFileSync(accessFile, accessFile + '.before-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')); writeJSON(accessFile, state); }
    }
    done(moved + ' people follow the new lab sign-in address');
  }
  const tdRoot = c.rootCertificate || d.rootCertificate;
  if (!tdRoot || !fs.existsSync(tdRoot)) stop('TD\'s certificate was not found.');
  writeJSON(stateFile, {origin, ssoNew, labRoot, tdRoot, ssoChanged, firstStartDone, sso: Boolean(idp && idp.issuer), moved});
})().catch(e => stop(e.message));

async function start({origin, ssoNew, labRoot, tdRoot, ssoChanged, firstStartDone, sso}) {
  say('\n7. Starting TD Simulator, TD Server and TD Client');
  if (payloads.simulator) { const sim = control('simulator', 'sim-start'); if (!sim.running) stop('TD Simulator did not start: ' + (sim.message || '')); done('TD Simulator running'); }
  if (!control('server', 'service-start').running) stop('TD Server did not start.');
  done('TD Server running');
  if (!control('client', 'service-start').running) stop('TD Client did not start.');
  done('TD Client running');

  say('\n   Checks over Tailscale (' + address + ')');
  const health = await get(origin + '/api/health', fs.readFileSync(tdRoot));
  if (health.status !== 200 || health.body?.service !== 'td-server') stop('Transport Desk does not answer at ' + origin + ' with its certificate: ' + (health.error || health.status));
  if (health.body.publicOrigin !== origin) stop('TD Server answers with the browser address ' + health.body.publicOrigin + '.');
  done('Transport Desk answers at ' + origin + ', trusted with this VM\'s TD certificate');
  if (ssoNew) {
    let ok = null;
    for (let i = 0; i < 30 && !ok; i++) { const r = await get(ssoNew + '/.well-known/openid-configuration', fs.readFileSync(labRoot)); if (r.status === 200 && r.body?.issuer === ssoNew) ok = r; else await sleep(2000); }
    if (ok) done('lab sign-in answers at ' + ssoNew); else say('  NOTE  the lab sign-in did not answer at ' + ssoNew + ' yet. In TD Simulator, check that Company sign-in is switched on.');
  }

  const tls = spawnSync('openssl', ['s_client', '-connect', address + ':8765', '-CApath', '/etc/ssl/certs'], {input: '', encoding: 'utf8', timeout: 20000});
  if (/Verify return code: 0 \(ok\)/.test(tls.stdout || '')) done('this VM\'s trusted list accepts TD\'s address (the TD window can open it)');
  else stop('This VM\'s trusted list does not accept TD\'s address yet: ' + ((tls.stdout || '').match(/Verify return code: .*/)?.[0] || tls.error || 'no answer'));

  say('\n8. TD Client window app');
  const gui = spawnSync('pkill', ['-x', '-u', String(process.getuid()), 'td-client']);
  done(gui.status === 0 ? 'closed, so it reads the trusted list again when you open it' : 'was not open');
  const out = path.join(home, 'Downloads', 'TD-certificates'); fs.mkdirSync(out, {recursive: true, mode: 0o700});
  fs.copyFileSync(tdRoot, path.join(out, 'TD-root.crt'));
  if (labRoot) fs.copyFileSync(labRoot, path.join(out, 'TD-lab-sign-in-root.crt'));
  say('\nDONE. Transport Desk on this VM: ' + origin);
  say('\nNext:');
  say('  1. Install these certificates on your Mac and iPad (they are in ' + out + '):');
  say('       TD-root.crt' + (labRoot ? ' and TD-lab-sign-in-root.crt' : ''));
  say('  2. On this VM, open TD Client and press Open Transport Desk.');
  say('  3. On the Mac, open ' + origin + ' and ' + (sso ? 'press Sign in with your company account.' : 'sign in with your user ID and password.'));
  if (ssoChanged || firstStartDone) say('  4. TD shows that the setup changed (' + [ssoChanged ? 'the sign-in address' : '', firstStartDone ? 'the browser address, because TD was started before this script' : ''].filter(Boolean).join(' and ') + '). As administrator, open Setup and confirm the change. Operations stay paused until then.');
  say('  ' + (ssoChanged || firstStartDone ? '5' : '4') + '. Check Schedule and switch automatic imports on again.');
}
NODE
phase() { TD_PHASE="$1" TD_STATE="$work/state.json" TD_ADDRESS="$address" TD_SERVER="$server" TD_CLIENT="$client" TD_SIMULATOR="${simulator:-}" "$node" "$work/td.cjs"; }
phase configure || exit 1

say ""; say "6. Linux trust: TD's certificate and the lab sign-in certificate (asks for the password of $(id -un) once)"
roots=$("$node" -e 'const s=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));console.log([s.tdRoot,s.labRoot||""].join("\n"))' "$work/state.json") || fail "Could not read the certificate list."
[ -n "$roots" ] || fail "Could not read the certificate list."
td_root=$(printf '%s\n' "$roots" | sed -n 1p); lab_root=$(printf '%s\n' "$roots" | sed -n 2p)
[ -t 0 ] || fail "No terminal for the password. Run it with ssh -t (see the top of this script)."
sudo -v || fail "The password was not accepted. Nothing was trusted; TD is stopped. Run the script again."
sudo install -m 644 -o root -g root "$td_root" /usr/local/share/ca-certificates/td-root.crt || fail "Could not add TD's certificate."
[ -z "$lab_root" ] || sudo install -m 644 -o root -g root "$lab_root" /usr/local/share/ca-certificates/td-lab-sign-in-root.crt || fail "Could not add the lab sign-in certificate."
sudo update-ca-certificates >/dev/null 2>&1 || fail "update-ca-certificates failed."
say "  OK  trusted on this VM, readable by every account: td-root.crt${lab_root:+ and td-lab-sign-in-root.crt}"

phase start || exit 1
