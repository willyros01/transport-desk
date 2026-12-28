'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {webkit} = require('playwright');
const issuer = require('./TD-Owner/issuer.cjs');

(async () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'td-owner-test-'));
  const passphrase = ' José “owner” \\ A4! ';
  let browser;
  try {
    issuer.createAuthority(store, null, passphrase);
    browser = await webkit.launch();
    const page = await browser.newPage();
    const attempts = [];
    await page.exposeFunction('ownerAction', (action, input) => {
      if (action === 'inspect') return {component:'owner'};
      if (action === 'owner-status') return {initialized:true};
      assert.equal(action, 'owner-issue');
      attempts.push(input.passphrase);
      try {
        return {result:issuer.issue(store, input.passphrase, input.organization, Number(input.days))};
      } catch (error) {
        return {error:error.message};
      }
    });
    await page.addInitScript(() => {
      window.__TAURI__ = {core:{invoke:async (_command, args) => {
        const response = await window.ownerAction(args.action, args.input);
        if (response.error) throw new Error(response.error);
        return response.result || response;
      }}};
    });
    await page.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
    const issue = page.locator('#issue');
    const field = issue.locator('[name=passphrase]');
    const eye = issue.locator('.reveal-toggle');
    const submit = issue.getByRole('button', {name:'Generate both keys'});
    for (const mode of ['hidden', 'reveal before typing', 'reveal after typing', 'hide before submit']) {
      await issue.locator('[name=organization]').fill('Regression Test');
      if (mode === 'reveal before typing') await eye.click();
      await field.fill(passphrase);
      if (['reveal after typing', 'hide before submit'].includes(mode)) await eye.click();
      if (mode === 'hide before submit') await eye.click();
      await submit.click();
      await page.getByText('Completed successfully.', {exact:true}).waitFor();
      assert.equal(attempts.at(-1), passphrase, mode);
      assert.equal(await field.getAttribute('type'), 'password');
      assert.equal(await field.inputValue(), '');
    }
    assert.equal(attempts.length, 4);
    const privateKey = fs.readFileSync(path.join(store, 'owner-private.pem'));
    const before = fs.readdirSync(store).sort();
    await issue.locator('[name=organization]').fill('Regression Test');
    await field.fill('wrong lab passphrase');
    await submit.click();
    const failure = issue.locator('.action-feedback.error');
    await failure.waitFor();
    assert.match(await failure.textContent(), /Could not unlock the existing Owner key\./);
    assert.equal(attempts.length, 5);
    assert.equal(attempts.at(-1), 'wrong lab passphrase');
    assert.deepEqual(fs.readdirSync(store).sort(), before);
    assert.deepEqual(fs.readFileSync(path.join(store, 'owner-private.pem')), privateKey);
    await field.fill(passphrase);
    await submit.click();
    await page.getByText('Completed successfully.', {exact:true}).waitFor();
    assert.equal(attempts.length, 6);
    assert.equal(fs.readdirSync(store).length, before.length + 1);
    assert.deepEqual(fs.readFileSync(path.join(store, 'owner-private.pem')), privateKey);
    console.log('PASS WebKit Owner issuance with eye shown or hidden and wrong-passphrase recovery');
  } finally {
    await browser?.close();
    fs.rmSync(store, {recursive:true, force:true});
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
