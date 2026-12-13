// Browser onboarding with TD Server answers stubbed: first start is ONE screen (licence key, administrator setup key,
// SAP login name, email, one password) sent in one call; the licence field disappears once activated; a failure
// keeps every entry. The sign-in button is named after the company sign-in provider found in the issuer address.
const {chromium} = require('playwright');
const assert = require('node:assert/strict'), fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const plain = require('./TD-Server/server/plain.cjs');
(async () => {
  for (const [issuer, label] of [['https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0', 'Sign in with Microsoft'], ['https://acme.okta.com/oauth2/default', 'Sign in with Okta'],
    ['https://accounts.google.com', 'Sign in with Google'], ['https://acme.onelogin.com/oidc/2', 'Sign in with OneLogin'], ['https://auth.pingone.com/abc/as', 'Sign in with Ping'],
    ['https://sso.pingidentity.com', 'Sign in with Ping'], ['https://idp.example.com/realms/td', 'Sign in with your company account'], ['https://okta.com.evil.example', 'Sign in with your company account']])
    assert.equal(plain.signInLabel(issuer), label, issuer);
  const assets = path.join(__dirname, 'TD-Client/client');
  const types = {'.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.html': 'text/html'};
  const server = http.createServer((req, res) => {
    const file = path.join(assets, req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0].slice(1));
    if (!file.startsWith(assets) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream'); res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({...(process.env.CHROMIUM ? {executablePath: process.env.CHROMIUM} : {}), headless: true, args: ['--no-sandbox']});
  try {
    const page = await browser.newPage(); const errors = [], posts = [];
    page.on('pageerror', error => { errors.push(error.message); console.error('TD Client page error:', error.message); });
    let activated = false, created = false, sso = false;
    await page.route('**/api/session', route => route.fulfill({json: {licensing: {activated, ownerPrepared: true}, bootstrapRequired: !created, localLoginAvailable: true, ssoConfigured: sso, ssoAvailable: sso, ssoButton: sso ? 'Sign in with Okta' : '', user: null}}));
    await page.route('**/auth/first-start', async route => {
      const body = route.request().postDataJSON(); posts.push(body);
      await new Promise(resolve => setTimeout(resolve, 150));
      if (body.setupKey !== 'right-key') return route.fulfill({status: 403, json: {error: 'Key was not signed by the trusted TD Owner.'}});
      activated = true; created = true; return route.fulfill({status: 201, json: {id: 'WROSALES'}});
    });
    await page.goto(base);
    const form = page.locator('#first-start-form');
    await form.waitFor({state: 'visible'});
    assert.deepEqual(await form.locator('input').evaluateAll(inputs => inputs.filter(input => input.getClientRects().length).map(input => input.name)), ['licenseKey', 'setupKey', 'login', 'email', 'password'], 'one screen, one password field');
    assert.equal(await page.locator('#first-start-save').textContent(), 'Activate and create administrator');
    for (const [name, value] of Object.entries({licenseKey: 'TDL2.test', setupKey: 'wrong-key', login: 'wrosales', email: 'willy@company.com', password: 'Long-Enough-Password-1'})) await form.locator('[name=' + name + ']').fill(value);
    await page.locator('#first-start-save').click();
    await page.locator('#first-start-save').click({force: true}); // a second tap while the first runs does nothing
    await page.locator('#first-start-status.error').getByText('not signed by the trusted TD Owner').waitFor();
    assert.equal(posts.length, 1, 'one tap, one call');
    assert.equal(await form.locator('[name=login]').inputValue(), 'wrosales', 'entries kept after a failure');
    await form.locator('[name=setupKey]').fill('right-key');
    await page.route('**/api/setup', route => route.fulfill({json: {operational: false}}));
    await page.locator('#first-start-save').click();
    await page.locator('#sign-in').waitFor({state: 'visible'});
    assert.deepEqual(Object.keys(posts[1]).sort(), ['email', 'licenseKey', 'login', 'password', 'setupKey'], 'everything goes in one call');
    created = false; // activated, administrator not created yet: the licence field is not asked again
    await page.reload(); await form.waitFor({state: 'visible'});
    assert.equal(await page.locator('#license-field').isVisible(), false, 'no licence field once activated');
    created = true; sso = true;
    await page.reload(); await page.locator('#sign-in').waitFor({state: 'visible'});
    assert.equal(await page.locator('#sso-button').textContent(), 'Sign in with Okta', 'the button is named after the provider');
    assert.equal(await page.locator('#local-sign-in').isVisible(), false, 'working SSO should be the only normal choice');
    const early = path.resolve('test-results', 'early-look'), captions = [];
    fs.mkdirSync(early, {recursive: true});
    const ipad = await browser.newContext({viewport: {width: 820, height: 1180}, deviceScaleFactor: 2, hasTouch: true});
    const shot = async (shown, name, caption) => { await shown.screenshot({path: path.join(early, 'onboarding-' + name + '.png'), fullPage: true}); captions.push('onboarding-' + name + '.png: ' + caption); };
    const signIn = await ipad.newPage();
    await signIn.route('**/api/session', route => route.fulfill({json: {licensing: {activated: true}, bootstrapRequired: false, ssoConfigured: true, ssoAvailable: true, localLoginAvailable: true, ssoButton: 'Sign in with Microsoft', user: null}}));
    await signIn.goto(base); await signIn.locator('#sso-button').waitFor();
    await shot(signIn, 'sign-in-sso', 'Sign in with company sign-in: one big button named after the provider (here Microsoft); SAP user and password on request.');
    await signIn.route('**/api/session', route => route.fulfill({json: {licensing:{activated:true}, bootstrapRequired:false,
      ssoConfigured:true, ssoAvailable:false, localLoginAvailable:true, user:null}}));
    await signIn.reload();
    await signIn.locator('#local-sign-in').waitFor();
    assert.equal(await signIn.locator('#sso-button').isVisible(), false, 'an unavailable configured issuer defaults to local sign-in');


    console.log('People with company sign-in: company login to SAP user, the Email | In TD switch, the add row asks for company login and SAP user');
    const admin = await ipad.newPage();
    admin.on('pageerror', error => errors.push(error.message));
    const person = (id, login, roles, extra = {}) => ({id, name: id, email: login, login, authType: 'sso', sapUserId: id.toUpperCase(), roles, channel: 'td', passwordSet: true, linkPending: false, ...extra});
    await admin.route('**/api/session', route => route.fulfill({json: {licensing: {activated: true}, bootstrapRequired: false, ssoConfigured: true, user: {id: 'WROSALES', name: 'Administrator', admin: true, authType: 'local', permissions: {}}}}));
    await admin.route('**/api/setup', route => route.fulfill({json: {operational: true, commissioned: {at: 'x'}}}));
    await admin.route('**/api/dev', route => route.fulfill({json: {connectionMode: 'sap', releasedMine: [], requests: [], importQueues: [], importPlan: {nextRunAt: new Date().toISOString()}, attempts: [], operations: [], attention: [], approvalPolicy: {}}}));
    await admin.route('**/api/admin/mail-options', route => route.fulfill({json:{locks:true, certificates:true, other:true, summary:true}}));
    await admin.route('**/api/admin/people', route => route.fulfill({json: {mode: 'sso', sso: {configured: true, provider: 'Microsoft', host: 'login.microsoftonline.com', button: 'Sign in with Microsoft', type: 'entra'},
      people: [person('alice', 'alice@company.com', ['Requester']), person('carla', 'carla@company.com', ['Requester']), {...person('bruno', 'bruno@gmail.com', ['Approver']), authType: 'email', login: '', sapUserId: '', channel: 'email'},
        {...person('elena', 'elena@company.com', ['Approver']), sapUserId: ''}, person('maria', 'maria@company.com', ['Mover'])], checks: {}, policy: {}}}));
    await admin.goto(base);
    await admin.locator('#menu button[data-view=people]').click();
    await admin.locator('#people-rows > .row').first().waitFor();
    const rows = await admin.locator('#people-rows > .row').allInnerTexts();
    assert(rows[0].includes('alice@company.com') && rows[0].includes('ALICE') && rows[0].includes('✓'), rows[0]);
    const bruno = admin.locator('#people-rows > .row[data-key="bruno"]');
    const elena = admin.locator('#people-rows > .row[data-key="elena"]');
    assert((await bruno.innerText()).includes('Email only') && !(await bruno.getByLabel('Approves by').isVisible()), 'an email-only approver has no switch');
    assert(await elena.getByLabel('Approves by').isVisible() && (await elena.getByLabel('Approves by').inputValue()) === 'td', 'an approver with a TD account has the switch');
    assert.equal(await admin.locator('#signin-text').textContent(), 'Microsoft · login.microsoftonline.com — connected. People see the button "Sign in with Microsoft".');
    assert.deepEqual([await admin.locator('#add-login span').first().textContent(), await admin.locator('#add-second span').first().textContent()], ['Company login', 'SAP user']);
    await admin.locator('#add-person-panel > summary').click();
    await admin.locator('#add-person [name=login]').fill('diego@company.com'); await admin.locator('#add-person [name=second]').fill('DIEGO');
    await shot(admin, 'people-sso', 'People with company sign-in (screen 10): company login to SAP user; an approver with a TD account has one switch, Email or In TD.');
    await bruno.locator('summary').click();
    await bruno.getByRole('button', {name:'Edit profile'}).click();
    const editor = admin.locator('#person-editor');
    assert.equal(await editor.locator('[name=email]').inputValue(),'bruno@gmail.com');
    assert.equal(await editor.locator('[name=sapUserId]').isVisible(),false);
    await editor.getByRole('button', {name:'Close'}).click();
    await admin.locator('#signin-settings > summary').click();
    await admin.locator('#signin-choice [data-choice=sso]').click();
    await admin.route('**/api/admin/sso-setup', route => route.fulfill({json:{configured:true}}));
    await admin.locator('#sso-save').click();
    await admin.locator('#sso-status').getByText('Company sign-in saved and connection verified.').waitFor();
    const captionFile = path.join(early, 'captions.txt');
    const kept = fs.existsSync(captionFile) ? fs.readFileSync(captionFile, 'utf8').split('\n').filter(line => line && !line.startsWith('onboarding-')) : [];
    fs.writeFileSync(captionFile, [...kept, ...captions].join('\n') + '\n');
    assert.deepEqual(errors, []);
    console.log('PASS onboarding: first start on one screen in one call, entries kept, licence asked once, sign-in button named from the issuer');
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
