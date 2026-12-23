'use strict';
const assert = require('node:assert/strict');
const {execFile, spawn} = require('node:child_process');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-desktop-ui-'));
const home = path.join(temp, 'home');
const payload = path.join(temp, 'payload');
fs.mkdirSync(home);
fs.mkdirSync(payload);
fs.cpSync('TD-Server', path.join(payload, 'application'), {recursive: true});
for (const name of ['control.cjs', 'service.cjs']) fs.copyFileSync(path.join('desktop', name), path.join(payload, name));
fs.writeFileSync(path.join(payload, 'COMPONENT'), 'server');
// An isolated authority signs a real activation pair for this disposable desktop installation.
const owner = require('./TD-Owner/issuer.cjs'), ownerRoot = path.join(temp,'owner'), ownerPassword='Test-desktop-owner-password';
owner.createAuthority(ownerRoot,path.join(payload,'application'),ownerPassword);
const keys = owner.issue(ownerRoot,ownerPassword,'Desktop UI Test',0);
const clientPayload = path.join(temp, 'client');
fs.mkdirSync(clientPayload);
fs.cpSync('TD-Client', path.join(clientPayload, 'application'), {recursive: true});
for (const name of ['control.cjs', 'service.cjs']) fs.copyFileSync(path.join('desktop', name), path.join(clientPayload, name));
fs.writeFileSync(path.join(clientPayload, 'COMPONENT'), 'client');
const cards = Object.values(os.networkInterfaces()).flat().filter(i => i?.family === 'IPv4' && !i.internal).map(i => i.address).join(',');
process.env.TD_TEST_LAN_ADDRESSES = cards;
const lan = require('./TD-Server/shared/network-setup.cjs').lanAddress()?.address;
const env = {...process.env, HOME: home, USERPROFILE: home, TD_PYTHON: path.resolve('TD-Simulator/.venv/bin/python'), TD_TEST_LAN_ADDRESSES: cards};

function control(action, input = {}, where = payload) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(where, 'control.cjs'), action], {env, timeout: 65000}, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message));
      try { resolve(JSON.parse(stdout)); }
      catch (failure) { reject(failure); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

(async () => {
  let browser;
  try {
    browser = await chromium.launch({headless: true, executablePath: process.env.TD_CHROMIUM || undefined, args: ['--no-sandbox']});
    const shots = path.resolve('test-results', 'early-look'), captions = [];
    fs.mkdirSync(shots, {recursive: true});
    // Each window fits 1100×800 without scrolling, at A, A+ and A++.
    async function fits(window, label) {
      for (let i = 0; i < 3; i++) {
        const size = await window.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight, document.documentElement.style.fontSize]);
        assert(size[0] <= 1100 && size[1] <= 800, label + ' at ' + size[2] + ' fits 1100×800: ' + size);
        await window.locator('#textSize').click();
      }
    }
    async function shot(window, file, caption) { await window.screenshot({path: path.join(shots, file)}); captions.push('Window: ' + file + ' — ' + caption); }
    const open = async (component, where) => {
      const window = await browser.newPage({viewport: {width: 1100, height: 800}, deviceScaleFactor: 2});
      await window.exposeFunction('tdControl', (action, input) => control(action, input, where));
      await window.addInitScript(component => {
        window.__TAURI__ = {core: {invoke(command, args) {
          if (command === 'component') return Promise.resolve(component);
          if (command === 'open_operations') return window.tdControl('operations-address', {}).then(result=>result.url);
          if (command === 'operations_error') {
            const failure=window.pendingNativeFailure;window.pendingNativeFailure=null;return Promise.resolve(failure);
          }
          if (command === 'close_operations') return Promise.resolve();
          return window.tdControl(args.action, args.input);
        }}};
      }, component);
      await window.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
      return window;
    };
    const page = await open('server', payload);
    const select = page.locator('#serviceForm select');
    const input = page.locator('#serviceForm [name=publicOrigin]');
    const word = page.locator('#svcWord'), detail = page.locator('#svcDetail'), feedback = page.locator('#svcActions + .action-feedback');
    await word.getByText('Stopped', {exact: true}).waitFor();
    await page.locator('#svcMessage').getByText('Choose New installation, or use Full Restore below to bring back a backup. Review More settings if needed.').waitFor();
    await page.getByRole('button',{name:'New installation',exact:true}).waitFor();
    assert.equal(await page.locator('#serviceStart').isVisible(),false,'fresh install must not offer Start before activation');
    await page.getByRole('button',{name:'Restore backup',exact:true}).click();
    await page.locator('#fullRestoreForm').waitFor();
    assert.equal(await page.locator('#fullRestoreOpen').isVisible(),true,'0.5.7.7: Full Restore is a main button');
    assert.equal(await page.locator('#fullRestoreForm [name=setupKey]').count(),0,'0.5.7.7: Full Restore needs no administrator setup key');
    assert.equal(await page.locator('#restoreSummary').isVisible(),false,'restore requires a checked backup first');
    await page.getByRole('button',{name:'New installation',exact:true}).click();
    const fresh = page.locator('#newInstallForm');
    await fresh.locator('[name=licenseKey]').fill(keys.license);
    await fresh.locator('[name=setupKey]').fill(keys.admin);
    await fresh.locator('[name=login]').fill('ADMIN');
    await fresh.locator('[name=email]').fill('admin@example.test');
    await fresh.locator('[name=password]').fill('Desktop-test-Zebra-42');
    await fresh.getByRole('button',{name:'Activate and create administrator'}).click();
    await page.locator('#serviceStart').waitFor();
    assert.equal(await page.locator('#initialInstall').isVisible(),false,'activated server returns to normal menu');
    assert.equal(await page.locator('#fullRestoreOpen').isVisible(),true,'0.5.7.7: Full Restore stays visible after activation');
    await page.locator('#fullRestoreClose').click();
    console.log('PASS fresh desktop install offers restore or activation, validates real Owner keys and returns to the existing service menu');
    assert.equal(await page.locator('#svcLight').getAttribute('class'), 'light red');
    assert.equal(await page.locator('#serviceStop').isVisible(), false, 'nothing to stop');
    await page.locator('#moreSettings > summary').click();
    for (const pixels of ['16px', '18px', '20px']) {
      assert.equal(await select.evaluate(el => getComputedStyle(el).fontSize), pixels);
      assert.equal(await input.evaluate(el => getComputedStyle(el).fontSize), pixels);
      await page.locator('#textSize').click();
    }
    await page.emulateMedia({colorScheme: 'dark'});
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(245, 246, 247)', 'no dark mode: the Fiori light background stays');
    await page.locator('#serviceForm [name=publicOrigin]').fill('https://127.0.0.1:19765');
    await page.locator('#serviceForm [name=serverUrl]').fill('https://127.0.0.1:19766');
    await page.getByRole('button', {name: 'Confirm configuration'}).click();
    await page.locator('#serviceForm .action-feedback').getByText('Configuration saved.', {exact: false}).waitFor();
    await page.locator('#moreSettings > summary').click();
    await page.getByRole('button', {name: 'Start', exact: true}).click();
    await feedback.getByText('Started.', {exact: true}).waitFor();
    assert.equal(await page.locator('#serviceForm .action-feedback').textContent(), '', 'starting clears the earlier save message');
    const root = path.join(home, process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS' : '.transportdesk-cs');
    const {pid} = JSON.parse(fs.readFileSync(path.join(root, 'processes/server.json'), 'utf8'));
    await page.getByRole('button', {name: 'Stop', exact: true}).click();
    await feedback.getByText('Stopped.', {exact: true}).waitFor();
    await word.getByText('Stopped', {exact: true}).waitFor();
    // After Stop nothing may answer on the port. A closing socket can briefly reset instead of refusing, so allow 3 s.
    let lastHealth = '';
    for (let i = 0; i < 15; i++) { try { await fetch('https://127.0.0.1:19766/api/health'); lastHealth = 'answered'; } catch (error) { lastHealth = error.cause?.code || error.message; if (lastHealth === 'ECONNREFUSED') break; } await new Promise(r => setTimeout(r, 200)); }
    assert.equal(lastHealth, 'ECONNREFUSED', 'TD Server no longer answers after Stop (last: ' + lastHealth + ')');
    assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
    console.log('PASS server window saves, starts and stops the service');

    // Willy's case: a failed start, then a successful save. The old red message must not stay.
    // The port can still be held for a moment after Stop: start the blocker again until it listens (never wait
    // forever), and name whoever holds the port if it stays busy.
    let blocker;
    for (let attempt = 1; ; attempt++) {
      blocker = spawn(process.execPath, ['-e', 'require("node:net").createServer().listen(19766,"127.0.0.1",()=>console.log("ready"))'], {stdio: ['ignore', 'pipe', 'pipe']});
      const listening = await new Promise(resolve => { blocker.stdout.once('data', () => resolve(true)); blocker.once('exit', () => resolve(false)); });
      if (listening) break;
      if (attempt === 20) {
        let holder = ''; try { holder = require('node:child_process').execFileSync('sh', ['-c', 'ss -ltnp 2>/dev/null | grep ":19766 " || lsof -nP -iTCP:19766 -sTCP:LISTEN 2>/dev/null || true'], {encoding: 'utf8'}); } catch {}
        throw new Error('Port 19766 stayed in use after TD Server was stopped: ' + (holder.trim() || 'holder not found'));
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    try {
      await page.getByRole('button', {name: 'Start', exact: true}).click();
      await page.locator('#svcActions + .action-feedback.error').getByText('Port 19766 is in use by node (process ' + blocker.pid + ')', {exact: false}).waitFor();
    } finally { blocker.kill(); }
    await new Promise(resolve => blocker.once('exit', resolve));
    await page.locator('#moreSettings > summary').click();
    await page.getByRole('button', {name: 'Confirm configuration'}).click();
    await page.locator('#serviceForm .action-feedback').getByText('Configuration saved.', {exact: false}).waitFor();
    assert.equal(await page.locator('.action-feedback.error').count(), 0, 'no earlier error stays on screen after saving');
    assert.equal(await feedback.textContent(), '', 'the old start message is cleared');
    await page.locator('#moreSettings > summary').click();
    console.log('PASS failed start names the port and program, and its red message is gone after the next save');

    await page.getByRole('button', {name: 'Start', exact: true}).click();
    await feedback.getByText('Started.', {exact: true}).waitFor();
    await word.getByText('Running', {exact: true}).waitFor();
    assert.equal(await page.locator('#svcLight').getAttribute('class'), 'light green');
    assert.match(await detail.textContent(), /^https:\/\/127\.0\.0\.1:19766 · this computer only · process \d+$/);
    console.log('PASS server window: green light, Running, address and process');

    // TD Server window: the one choice for other devices is saved at once with the LAN browser address.
    if (lan) {
      await page.locator('#otherDevices').check();
      await feedback.getByText('TD Server restarted with the new settings.', {exact: true}).waitFor({timeout: 60000});
      const browserAddress=await input.inputValue();
      assert.equal(browserAddress,'https://'+(await require('./TD-Server/shared/network-recovery.cjs').snapshot()).host+':19765');
      await page.locator('#otherDevicesInfo').getByText('Address for iPad and phone: '+browserAddress+'. Tick the same box in TD Client.', {exact: true}).waitFor();
      await word.getByText('Running', {exact: true}).waitFor();
      await fits(page, 'TD Server window');
      await shot(page, 'w1-server.png', 'TD Server running, "Use from other devices" ticked with the iPad address');
      console.log('PASS server window: ticking "Use from other devices" saves the LAN address at once and restarts TD Server; the window fits 1100×800');

      // TD Client window: same choice listens on all networks, and an iPad (a second HTTPS client) reaches it.
      const client = await open('client', clientPayload);
      const cWord = client.locator('#svcWord'), cFeedback = client.locator('#svcActions + .action-feedback'), cBox = client.locator('#otherDevices');
      await cWord.getByText('Stopped', {exact: true}).waitFor();
      assert.equal(await client.locator('#serviceForm [name=serverUrl]').isVisible(), false, 'TD Server on this computer is found automatically');
      assert.equal(await client.locator('#serviceForm [name=publicOrigin]').inputValue(), browserAddress, 'TD Client suggests the browser address TD Server expects');
      await cBox.check();
      await cFeedback.getByText('Saved.', {exact: true}).waitFor({timeout: 60000});
      assert.equal(await client.locator('#serviceForm [name=bind]').inputValue(), '0.0.0.0');
      await client.locator('#otherDevicesInfo').getByText('On the iPad open '+browserAddress+'. First install this certificate on the iPad:', {exact: true}).waitFor();
      await client.getByRole('button', {name: 'Start', exact: true}).click();
      await cFeedback.getByText('Started.', {exact: true}).waitFor({timeout: 60000});
      assert.match(await client.locator('#svcDetail').textContent(), new RegExp('^' + browserAddress.replaceAll('.', '\\.') + ' · listening on all networks · connected to TD Server · process \\d+$'));
      assert(await client.getByRole('button', {name: 'Open Transport Desk'}).isVisible());
      const listening = (await control('service-status', {}, clientPayload)).processes.flatMap(p => p.listening);
      assert.deepEqual(listening, [{address: '0.0.0.0', port: 19765}], 'TD Client really listens on all networks');
      const rootCrt = path.join(home, '.transportdesk-client', 'tls', 'root.crt');
      const ipad = await new Promise((resolve, reject) => https.get('https://' + lan + ':19765/api/health', {ca: fs.readFileSync(rootCrt), agent: false, timeout: 5000}, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => resolve({status: r.statusCode, body: b})); }).on('error', reject));
      assert.equal(ipad.status, 200); assert.equal(JSON.parse(ipad.body).service, 'td-server');
      console.log('PASS client reachable from another device: ticked in the window, TD Client listens on 0.0.0.0 and a second HTTPS client trusting root.crt reaches https://' + lan + ':19765');
      await client.getByRole('button', {name: 'Show certificate file (root.crt)'}).click();
      await client.locator('#showCertificate + .action-feedback').getByText(rootCrt, {exact: false}).waitFor();
      console.log('PASS Show certificate file (root.crt) shows where the file is');
      await client.locator('#showCertificate + .action-feedback').evaluate(el => { el.textContent = ''; });
      await fits(client, 'TD Client window');
      await shot(client, 'w2-client.png', 'TD Client running on all networks, connected to TD Server, iPad address and Show certificate file (root.crt)');
      console.log('PASS client window fits 1100×800 at A, A+ and A++');
      // Use the real HTTPS preflight; then exercise the control window's native-load failure callback.
      await client.getByRole('button', {name: 'Open Transport Desk'}).click();
      await cFeedback.getByText('Transport Desk is opening.', {exact:true}).waitFor();
      await client.evaluate(()=>{window.pendingNativeFailure='Transport Desk could not load the configured address. Check the trusted root certificate.'});
      await client.locator('#svcActions + .action-feedback.error').getByText('Check the trusted root certificate.', {exact:false}).waitFor({timeout:15000});
      await control('service-stop',{},payload);
      await client.locator('#svcMessage').getByText('TD Server is not answering', {exact:false}).waitFor({timeout:15000});
      await client.getByRole('button', {name: 'Open Transport Desk'}).click();
      await client.locator('#svcActions + .action-feedback.error').getByText('TD Server is not answering', {exact:false}).waitFor({timeout:15000});
      await control('service-start',{},payload);
      await cWord.getByText('Running', {exact:true}).waitFor({timeout:15000});
      console.log('PASS control window displays a native-load error and blocks Open when HTTPS cannot reach TD Server');

      // An older save could leave a LAN browser address with TD Client on this computer only ("listening on 127.0.0.1"):
      // the box is then not ticked and the window says iPads cannot reach it; ticking fixes it.
      const runtime = path.join(home, '.transportdesk-client', 'runtime.json');
      await client.getByRole('button', {name: 'Stop', exact: true}).click();
      await cFeedback.getByText('Stopped.', {exact: true}).waitFor();
      fs.writeFileSync(runtime, JSON.stringify({...JSON.parse(fs.readFileSync(runtime)), clientBind: '127.0.0.1',networkMode:'manual'}));
      await client.reload();
      await cWord.getByText('Stopped', {exact: true}).waitFor();
      assert.equal(await cBox.isChecked(), false, 'not ticked while other devices cannot reach it');
      await client.getByRole('button', {name: 'Start', exact: true}).click();
      await cFeedback.getByText('Other devices cannot reach it', {exact: false}).waitFor({timeout: 60000});
      assert.match(await client.locator('#svcDetail').textContent(), /· this computer only ·/);
      await cBox.check();
      await cFeedback.getByText('TD Client restarted with the new settings.', {exact: true}).waitFor({timeout: 60000});
      assert.deepEqual((await control('service-status', {}, clientPayload)).processes.flatMap(p => p.listening), [{address: '0.0.0.0', port: 19765}]);
      assert.equal(await client.locator('#svcMessage').isVisible(), false, 'no warning once it listens on all networks');
      console.log('PASS a LAN address with TD Client on this computer only is shown truthfully (not ticked, warning), and ticking makes it listen on all networks');

      // Unticking in TD Client while TD Server expects the LAN address: plain reason, nothing saved, the box shows what is saved.
      await cBox.uncheck();
      await client.locator('#svcActions + .action-feedback.error').getByText(new RegExp('expects (the browser|client) address ' + browserAddress.replaceAll('.', '\\.'))).waitFor({timeout: 60000});
      assert.equal(await cBox.isChecked(), true, 'nothing was saved, and the box shows the saved choice again');
      assert.equal(await client.locator('#serviceForm [name=publicOrigin]').inputValue(), browserAddress);
      await cWord.getByText('Running', {exact: true}).waitFor();
      await client.getByRole('button', {name: 'Stop', exact: true}).click();
      await cFeedback.getByText('Stopped.', {exact: true}).waitFor();
      await client.close();
      console.log('PASS unticking in TD Client while TD Server expects the LAN address names that address, saves nothing and keeps TD Client running');
      await page.locator('#otherDevices').uncheck();
      await feedback.getByText('TD Server restarted with the new settings.', {exact: true}).waitFor({timeout: 60000});
      assert.equal(await input.inputValue(), 'https://127.0.0.1:19765');
    }
    fs.writeFileSync(path.join(shots, 'captions.txt'), [...fs.existsSync(path.join(shots, 'captions.txt')) ? fs.readFileSync(path.join(shots, 'captions.txt'), 'utf8').split('\n').filter(l => l && !/^Window: w[12]-/.test(l)) : [], ...captions].join('\n') + '\n');

    const simulator = await browser.newPage({viewport: {width: 1100, height: 800}});
    let running = false, stopFails = true;
    await simulator.exposeFunction('tdSimulator', action => {
      if (action === 'inspect') return {component:'simulator'};
      if (action === 'sim-start') running = true;
      if (action === 'sim-stop') {
        if (stopFails) throw new Error('Shutdown check failed.');
        running = false;
      }
      return {running, state: running ? 'running' : 'stopped'};
    });
    await simulator.addInitScript(() => {window.__TAURI__ = {core:{invoke:(_,args)=>window.tdSimulator(args.action)}};});
    await simulator.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
    await simulator.locator('#simWord').getByText('Stopped', {exact: true}).waitFor();
    assert.equal(await simulator.locator('#simulator input:visible').count(), 0, 'no fields required to start the simulator');
    assert.equal(await simulator.locator('input[type=password]:visible').count(), 0, 'no password field shown anywhere in the simulator window');
    await simulator.locator('#simStart').click();
    const stop = simulator.locator('#simStop');
    await simulator.locator('#simActions + .action-feedback').getByText('Landscape started.').waitFor();
    await stop.click();
    await simulator.locator('#simActions + .action-feedback.error').getByText('Shutdown check failed.',{exact:false}).waitFor();
    assert(await stop.isEnabled());
    stopFails = false;
    await stop.click();
    await simulator.locator('#simActions + .action-feedback').getByText('Landscape stopped.',{exact:true}).waitFor();
    await simulator.locator('#simStart').waitFor();
    assert.equal(await simulator.getByText('Stopping…',{exact:true}).count(),0);
    console.log('PASS simulator feedback next to its buttons: a failed Stop keeps Stop usable, the next Stop works');

    // Every password field in every desktop window has the eye: TD Server and TD Client administrator recovery,
    // TD Owner passphrases. The simulator startup window keeps optional SSO setup collapsed.
    for (const component of ['server', 'client', 'simulator', 'owner']) {
      const window = await browser.newPage({viewport: {width: 900, height: 800}});
      await window.addInitScript(component => {
        window.__TAURI__ = {core: {invoke: async (command, args) => {
          if (command === 'component') return component;
          switch (args.action) {
            case 'inspect': return {component};
            case 'owner-status': return {initialized: false};
            case 'sim-status': return {running: false};
            case 'service-defaults': return {bind: '127.0.0.1', publicOrigin: 'https://127.0.0.1:8765', serverUrl: 'https://127.0.0.1:8766', addresses: [{address: '127.0.0.1', label: 'This computer only'}]};
            case 'service-status': return {configured: true, running: false, publicOrigin: 'https://127.0.0.1:8765'};
            default: return {};
          }
        }}};
      }, component);
      await window.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
      await window.waitForTimeout(500);
      const fields = await window.evaluate(() => [...document.querySelectorAll('input[type=password]')].map(input => [input.name, input.nextElementSibling?.matches('button.reveal-toggle[type=button][aria-label="Show password"]') === true, Boolean(input.getClientRects().length)]));
      if (component === 'simulator') {
        const password = window.locator('#ssoSetup [name=password]');
        assert.equal(await password.isVisible(), false, 'SSO password is hidden on SAP startup');
        await window.getByText('Company sign-in (SSO)', {exact:true}).click();
        assert(await password.isVisible(), 'lab password is visible only while editing SSO setup');
        assert(await window.locator('#ssoSetup [name=password] + .reveal-toggle').isVisible());
        await window.close();
        console.log('PASS optional Simulator SSO password has a show/hide control');
        continue;
      }
      assert(fields.length >= 1 && fields.every(([, has]) => has), component + ' window: every password field has an eye ' + JSON.stringify(fields));
      const shown = fields.find(([, , visible]) => visible);
      if (component === 'owner') {
        assert(shown, 'owner passphrase visible');
        const field = window.locator('#create [name=passphrase]'), eye = window.locator('#create [name=passphrase] + .reveal-toggle');
        await field.fill('owner-passphrase-123'); await eye.click();
        assert.equal(await field.getAttribute('type'), 'text'); assert.equal(await field.inputValue(), 'owner-passphrase-123');
        assert.equal(await window.locator('#create + .action-feedback, #create .action-feedback').count(), 0, 'the eye does not submit the form');
        await eye.click(); assert.equal(await field.getAttribute('type'), 'password');
      }
      if (component === 'server') {
        await window.locator('#moreSettings > summary').click();
        await window.locator('#adminRecovery summary').click();
        const field = window.locator('#adminRecovery [name=password]');
        await field.fill('New-Admin-Password-1'); await window.locator('#adminRecovery [name=password] + .reveal-toggle').click();
        assert.equal(await field.getAttribute('type'), 'text'); assert.equal(await field.inputValue(), 'New-Admin-Password-1');
        const box = await field.boundingBox();
        await window.locator('#adminRecovery [name=password] + .reveal-toggle').click();
        assert.equal(await field.getAttribute('type'), 'password'); assert.deepEqual(await field.boundingBox(), box, 'nothing moves');
        await window.locator('#adminRecoveryForm [name=confirmPassword] + .reveal-toggle').click();
        assert.equal(await window.locator('#adminRecoveryForm [name=confirmPassword]').getAttribute('type'), 'text');
        assert.equal(await window.locator('#adminRecoveryForm .action-feedback').count(), 0, 'the eye does not submit the form');
      }
      if (component === 'owner') {
        // Fields of the second owner form (issue keys) also have their eye once shown.
        const passphrases = await window.locator('#issue [name=passphrase] + .reveal-toggle[type=button]').count();
        assert.equal(passphrases, 1, 'the key issuing passphrase has an eye');
      }
      await window.close();
      console.log('PASS ' + component + ' window: ' + fields.length + ' password field(s), each with a show/hide eye');
    }
    // 0.5.7.6 manual pictures and checks: Full Restore panel (checked backup, what changes, Restore now, steps, result)
    // and TD Owner restore / authority. The window code is the real one; the answers are example values.
    {
      const details = {organization: 'Willy Lab Corp', licenseId: '6f1c2d3e-4b5a-4c6d-8e7f-001122334455', createdAt: '2026-12-22T19:40:00Z', version: '0.5.7.7', mode: 'complete',
        users: 6, administrators: 1, landscapes: 2, requests: 148, simulator: true, simulatorFiles: 310, licenseChanges: false, running: false,
        current: {activated: false, organization: null, licenseId: null, users: 0, administrators: 0, requests: 0, empty: true},
        kept: ['No network settings yet: press Start after the restore and TD uses this computer’s own address', 'This computer’s own key for saved passwords (the vault)']};
      const window = await browser.newPage({viewport: {width: 1100, height: 800}, deviceScaleFactor: 2});
      await window.addInitScript(details => {
        let restored = false;
        window.__TAURI__ = {core: {invoke: async (command, args) => {
          if (command === 'component') return 'server';
          switch (args.action) {
            case 'inspect': return {component: 'server'};
            case 'service-defaults': return {bind: '127.0.0.1', publicOrigin: 'https://127.0.0.1:8765', serverUrl: 'https://127.0.0.1:8766', addresses: [{address: '127.0.0.1', name: 'This computer only'}]};
            case 'service-status': return {configured: false, running: false, state: 'unconfigured', firstInstall: !restored, checkpoint: restored ? {at: '2026-12-22T20:15:00Z', source: {organization: 'Willy Lab Corp'}} : null};
            case 'full-restore-list': return {folder: '/Users/wrosales/Library/Application Support/TransportDesk-CS/backups', backups: [
              {name: 'TD-complete-2026-12-24-0915.tdbak', path: '/Users/wrosales/Library/Application Support/TransportDesk-CS/backups/TD-complete-2026-12-24-0915.tdbak', size: 3565158, modified: '2026-12-24T14:15:00Z'},
              {name: 'TD-complete-2026-12-22-1940.tdbak', path: '/Users/wrosales/Library/Application Support/TransportDesk-CS/backups/TD-complete-2026-12-22-1940.tdbak', size: 3460301, modified: '2026-12-23T00:40:00Z'}]};
            case 'full-restore-validate': if (args.input.password !== 'Backup-password-2026') throw 'Backup password is incorrect, or the backup is damaged or unsupported.';
              if (!String(args.input.file || '').endsWith('TD-complete-2026-12-24-0915.tdbak')) throw 'expected the backup chosen from the list'; return details;
            case 'full-restore-apply': await new Promise(r => setTimeout(r, 400)); restored = true; return {...details, restored: true, simulatorCheck: {ok: true, systems: ['DEV', 'QAS', 'PRD'], queues: {QAS: 12, PRD: 3}, queuedTransports: 15, problems: []}, notes: []};
            default: return {};
          }
        }}};
      }, details);
      await window.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
      await window.locator('#fullRestoreOpen').click();
      const form = window.locator('#fullRestoreForm');
      await form.locator('[name=file]').setInputFiles({name: 'TD-complete-2026-12-22.tdbak', mimeType: 'application/octet-stream', buffer: Buffer.from('{"format":"TD-backup-1"}')});
      await form.locator('[name=password]').fill('wrong-password-123');
      await form.getByRole('button', {name: 'Check backup'}).click();
      await window.locator('#restoreDone.error').getByText('Backup password is incorrect', {exact: false}).waitFor();
      assert.equal(await window.locator('#restoreSummary').isVisible(), false, 'nothing to confirm after a wrong password');
      // 0.5.7.7: the backups TD Server saved are listed (newest first); choosing one replaces the chosen file.
      await window.locator('#restoreFolder').getByText('TransportDesk-CS/backups', {exact: false}).waitFor();
      assert.equal(await form.locator('[name=saved] option').count(), 3, 'both saved backups listed');
      await form.locator('[name=saved]').selectOption({index: 1});
      assert.equal(await form.locator('[name=file]').evaluate(f => f.files.length), 0, 'one source at a time');
      await form.locator('[name=password]').fill('Backup-password-2026');
      await form.getByRole('button', {name: 'Check backup'}).click();
      await window.locator('#restoreSummary').waitFor();
      assert.equal(await window.locator('#restoreNow').isDisabled(), true, 'Restore now needs the tick first');
      assert.match(await window.locator('#restoreCompare').innerText(), /Willy Lab Corp[\s\S]*148/);
      await window.locator('#restoreAgree').check();
      await window.locator('#fullRestore').screenshot({path: path.join(shots, 'w5-full-restore.png')});
      captions.push('Window: w5-full-restore.png — TD Server Full Restore: backup checked, what will change, Restore now');
      await window.locator('#restoreNow').click();
      await window.locator('#restoreDone').getByText('Restore completed.', {exact: true}).waitFor();
      await window.locator('#restoreDone').getByText('DEV, QAS and PRD present', {exact: false}).waitFor();
      await window.locator('#undoOpen').waitFor();
      await window.close();
      console.log('PASS Full Restore panel: backups saved by TD Server are listed newest first; wrong password shows a plain message and nothing to confirm; checked backup shows what changes; Restore now needs a tick; completion lists what came back; Undo last restore appears');
      for (const [file, initialized] of [['w6-owner-restore.png', false], ['w7-owner-authority.png', true]]) {
        const owner = await browser.newPage({viewport: {width: 1000, height: 1100}, deviceScaleFactor: 2});
        await owner.addInitScript(initialized => {
          window.__TAURI__ = {core: {invoke: async (command, args) => {
            if (command === 'component') return 'owner';
            if (args.action === 'inspect') return {component: 'owner'};
            if (args.action === 'owner-backups') return {folder: '/Users/wrosales/.transportdesk-owner/backups', backups: [{name: 'TD-Owner-authority-a97f6f318c47da498d25bc54-2026-12-24-mj3k2.tdowner', path: '/Users/wrosales/.transportdesk-owner/backups/TD-Owner-authority-a97f6f318c47da498d25bc54-2026-12-24-mj3k2.tdowner', size: 9216, modified: '2026-12-24T14:20:00Z'}]};
            if (args.action === 'owner-status') return initialized ? {initialized: true, keyId: 'a97f6f318c47da498d25bc54', official: true, officialKeyId: 'a97f6f318c47da498d25bc54', issued: 3} : {initialized: false, officialKeyId: 'a97f6f318c47da498d25bc54'};
            return {};
          }}};
        }, initialized);
        await owner.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
        await owner.locator('#status').getByText(initialized ? 'The official owner authority is on this computer.' : 'No owner authority yet.', {exact: false}).waitFor();
        if (!initialized) {
          const restoreBox = await owner.locator('#ownerRestore').boundingBox(), createBox = await owner.locator('#create').boundingBox();
          assert(restoreBox.y < createBox.y, 'Restore Owner authority comes before Initialize');
          assert.match(await owner.locator('#create').innerText(), /not accepted by the current TD Server builds/);
          await owner.locator('#ownerFolder').getByText('.transportdesk-owner/backups', {exact: false}).waitFor();
          assert.equal(await owner.locator('#ownerSaved option').count(), 2, 'the copied Owner backup is listed');
        } else {
          assert.equal(await owner.locator('#authorityKeyId').innerText(), 'a97f6f318c47da498d25bc54'); assert.equal(await owner.locator('#authorityIssued').innerText(), '3');
          assert.equal(await owner.locator('#create').isVisible(), false); assert(await owner.locator('#ownerBackup').isVisible());
        }
        await shot(owner, file, initialized ? 'TD Owner with the official authority: key ID, issued licences, Back up Owner authority' : 'TD Owner on a new computer: Restore Owner authority first, Create only after a plain warning');
        await owner.close();
      }
      console.log('PASS TD Owner window: on an empty Owner, Restore comes first and Create carries the plain warning; with an authority, the key ID, official status and issued licences are shown with Back up');
    }
  } finally {
    await browser?.close();
    await control('service-stop', {}, clientPayload).catch(() => {});
    await control('service-stop').catch(() => {});
    fs.rmSync(temp, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
