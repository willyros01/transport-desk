'use strict';
const assert = require('node:assert/strict');
const {execFile, spawn} = require('node:child_process');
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
    const page = await browser.newPage({viewport: {width: 780, height: 650}});
    await page.exposeFunction('tdControl', (action, input) => control(action, input));
    await page.addInitScript(() => {
      window.__TAURI__ = {core: {invoke(command, args) {
        if (command === 'component') return Promise.resolve('server');
        return window.tdControl(args.action, args.input);
      }}};
    });
    await page.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
    const select = page.locator('#serviceForm select');
    const input = page.locator('#serviceForm [name=publicOrigin]');
    await page.locator('#serviceStatus').getByText('Configuration required').waitFor();
    for (const pixels of ['22px', '27px', '18px']) {
      assert.equal(await select.evaluate(el => getComputedStyle(el).fontSize), pixels);
      assert.equal(await input.evaluate(el => getComputedStyle(el).fontSize), pixels);
      await page.locator('#textSize').click();
    }
    await page.locator('#serviceForm [name=publicOrigin]').fill('https://127.0.0.1:19765');
    assert.equal(await page.locator('#serviceForm [name=serverUrl]').isVisible(), false, 'the TD Server address stays under More settings');
    await page.locator('#moreSettings summary').click();
    await page.locator('#serviceForm [name=serverUrl]').fill('https://127.0.0.1:19766');
    await page.getByRole('button', {name: 'Confirm configuration'}).click();
    await page.locator('#serviceForm .action-feedback').getByText('Configuration saved.', {exact: false}).waitFor();
    if(process.env.GITHUB_REF_NAME==='td-e2e-validation-055')await page.screenshot({path:'test-results/guide-server.png',fullPage:true});
    const feedback = page.locator('.service-controls + .action-feedback');
    await page.getByRole('button', {name: 'Start background service'}).click();
    await feedback.getByText('Service started.', {exact: true}).waitFor();
    const root = path.join(home, process.platform === 'darwin' ? 'Library/Application Support/TransportDesk-CS' : '.transportdesk-cs');
    const {pid} = JSON.parse(fs.readFileSync(path.join(root, 'processes/server.json'), 'utf8'));
    await page.getByRole('button', {name: 'Stop service'}).click();
    await feedback.getByText('Service stopped.', {exact: true}).waitFor();
    await assert.rejects(fetch('https://127.0.0.1:19766/api/health'), error => error.cause?.code === 'ECONNREFUSED');
    assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
    console.log('PASS server window saves, starts and stops the service');

    // Willy's case: a failed start, then a successful save. The old red message must not stay.
    const blocker = spawn(process.execPath, ['-e', 'require("node:net").createServer().listen(19766,"127.0.0.1",()=>console.log("ready"))'], {stdio: ['ignore', 'pipe', 'inherit']});
    await new Promise(resolve => blocker.stdout.once('data', resolve));
    try {
      await page.getByRole('button', {name: 'Start background service'}).click();
      await page.locator('.service-controls + .action-feedback.error').getByText('Port 19766 is in use by node (process ' + blocker.pid + ')', {exact: false}).waitFor();
    } finally { blocker.kill(); }
    await new Promise(resolve => blocker.once('exit', resolve));
    await page.getByRole('button', {name: 'Confirm configuration'}).click();
    await page.locator('#serviceForm .action-feedback').getByText('Configuration saved.', {exact: false}).waitFor();
    assert.equal(await page.locator('.action-feedback.error').count(), 0, 'no earlier error stays on screen after saving');
    assert.equal(await feedback.textContent(), '', 'the old start message is cleared');
    console.log('PASS failed start names the port and program, and its red message is gone after the next save');

    await page.getByRole('button', {name: 'Start background service'}).click();
    await feedback.getByText('Service started.', {exact: true}).waitFor();
    assert.match(await page.locator('#serviceStatus').textContent(), /^Running at https:\/\/127\.0\.0\.1:19766 — listening on 127\.0\.0\.1 port 19766, process \d+$/);
    assert.equal(await page.locator('#serviceForm .action-feedback').textContent(), '', 'starting clears the earlier save message');

    // TD Server window: the one choice for other devices fills the LAN browser address.
    if (lan) {
      await page.locator('#otherDevices').check();
      assert.equal(await page.locator('#serviceForm [name=publicOrigin]').inputValue(), 'https://' + lan + ':19765');
      await page.locator('#otherDevicesInfo').getByText('In TD Client, tick the same option.', {exact: false}).waitFor();
      await page.locator('#otherDevices').uncheck();
      assert.equal(await page.locator('#serviceForm [name=publicOrigin]').inputValue(), 'https://127.0.0.1:19765');
      // TD Client window: same choice listens on all networks and shows where root.crt is.
      const client = await browser.newPage({viewport: {width: 780, height: 650}});
      await client.exposeFunction('tdClient', (action, input) => control(action, input, clientPayload));
      await client.addInitScript(() => {
        window.__TAURI__ = {core: {invoke(command, args) {
          if (command === 'component') return Promise.resolve('client');
          return window.tdClient(args.action, args.input);
        }}};
      });
      await client.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
      await client.locator('#serviceStatus').getByText('Configuration required').waitFor();
      assert.equal(await client.locator('#serviceForm [name=serverUrl]').isVisible(), false, 'TD Server on this computer is found automatically');
      assert.equal(await client.locator('#serviceForm [name=publicOrigin]').inputValue(), 'https://127.0.0.1:19765', 'TD Client suggests the browser address TD Server expects');
      await client.locator('#otherDevices').check();
      assert.equal(await client.locator('#serviceForm [name=publicOrigin]').inputValue(), 'https://' + lan + ':19765');
      assert.equal(await client.locator('#serviceForm [name=bind]').inputValue(), '0.0.0.0');
      await client.locator('#otherDevicesInfo').getByText(path.join(home, '.transportdesk-client', 'tls', 'root.crt'), {exact: false}).waitFor();
      await client.getByRole('button', {name: 'Confirm configuration'}).click();
      await client.locator('#serviceForm .action-feedback.error').getByText('The server expects client address https://127.0.0.1:19765', {exact: false}).waitFor();
      await client.locator('#otherDevices').uncheck();
      await client.getByRole('button', {name: 'Confirm configuration'}).click();
      await client.locator('#serviceForm .action-feedback').getByText('Configuration saved.', {exact: false}).waitFor();
      assert.equal(await client.locator('.action-feedback.error').count(), 0);
      await client.getByRole('button', {name: 'Start background service'}).click();
      await client.locator('.service-controls + .action-feedback').getByText('Service started.', {exact: true}).waitFor();
      await client.locator('#openOperations').waitFor();
      await client.getByRole('button', {name: 'Stop service'}).click();
      await client.locator('.service-controls + .action-feedback').getByText('Service stopped.', {exact: true}).waitFor();
      await client.close();
      console.log('PASS use from other devices fills the LAN address in both windows and shows where root.crt is');
    }
    const simulator = await browser.newPage({viewport: {width: 1100, height: 750}});
    let running = false, stopFails = true;
    await simulator.exposeFunction('tdSimulator', action => {
      if (action === 'inspect') return {component:'simulator'};
      if (action === 'sim-start') running = true;
      if (action === 'sim-stop') {
        if (stopFails) throw new Error('Shutdown check failed.');
        running = false;
      }
      return {running};
    });
    await simulator.addInitScript(() => {window.__TAURI__ = {core:{invoke:(_,args)=>window.tdSimulator(args.action)}};});
    await simulator.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
    await simulator.locator('#simStart input').fill('test-only-pass');
    await simulator.locator('#simStart button').click();
    const stop = simulator.locator('#simStop');
    await simulator.locator('#simStop + .action-feedback').getByText('Landscape started successfully.').waitFor();
    await stop.click();
    await simulator.locator('#simStop + .action-feedback.error').getByText('Shutdown check failed.',{exact:false}).waitFor();
    assert(await stop.isEnabled());
    stopFails = false;
    await stop.click();
    await simulator.locator('#simStop + .action-feedback').getByText('Landscape stopped.',{exact:true}).waitFor();
    await simulator.locator('#simStart').waitFor();
    assert.equal(await simulator.getByText('Working…',{exact:true}).count(),0);
    if(process.env.GITHUB_REF_NAME==='td-e2e-validation-055')await simulator.screenshot({path:'test-results/guide-simulator.png',fullPage:true});
    console.log('PASS adjacent service and simulator feedback, actual service restart, and all three dropdown text sizes');
  } finally {
    await browser?.close();
    await control('service-stop', {}, clientPayload).catch(() => {});
    await control('service-stop').catch(() => {});
    fs.rmSync(temp, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
