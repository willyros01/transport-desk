'use strict';
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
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
const env = {...process.env, HOME: home, USERPROFILE: home, TD_PYTHON: path.resolve('TD-Simulator/.venv/bin/python')};

function control(action, input = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(payload, 'control.cjs'), action], {env, timeout: 65000}, (error, stdout, stderr) => {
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
    await page.getByRole('button', {name: 'Start background service'}).click();
    await feedback.getByText('Service started.', {exact: true}).waitFor();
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
    await control('service-stop').catch(() => {});
    fs.rmSync(temp, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
