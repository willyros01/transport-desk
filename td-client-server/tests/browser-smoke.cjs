'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {X509Certificate,createHash}=require('node:crypto');
const {chromium}=require('/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
module.exports=async({runtime,pseudo})=>{
 const cert=new X509Certificate(fs.readFileSync(path.join(runtime,'tls/server.crt')));
 const spki=createHash('sha256').update(cert.publicKey.export({type:'spki',format:'der'})).digest('base64');
 const workspace=path.resolve(__dirname,'../..'),shots=path.join(workspace,'doc-work/current-screens');fs.mkdirSync(shots,{recursive:true});
 const browser=await chromium.launch({executablePath:path.join(workspace,'test-tools/headless/chrome-headless-shell-linux64/chrome-headless-shell'),headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--ignore-certificate-errors-spki-list='+spki]});
 const page=await browser.newPage({viewport:{width:1050,height:1000},deviceScaleFactor:1});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const shot=async(selector,name)=>page.locator(selector).screenshot({path:path.join(shots,name+'.png')});
 try{
  await page.goto('https://localhost:18765');await page.locator('#demo-sign-in').waitFor({state:'visible'});await shot('#sign-in','local-login');
  await page.locator('#demo-sign-in [name=user]').fill('operator');await page.locator('#demo-sign-in [name=password]').fill('A long secret phrase 42!');await page.locator('#demo-sign-in button').click();
  await page.locator('#setup-view').waitFor({state:'visible'});assert(await page.locator('#show-work').isDisabled());
  if(pseudo){
    await page.locator('#simulator-landscape-form').waitFor({state:'visible'});
    assert((await page.locator('#simulator-transport-directory').textContent()).includes('/usr/sap/trans'));
    assert.equal(await page.locator('.simulator-route-row').count(),2);
    await page.locator('#simulator-landscape-form > button:last-child').click();
    await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Shared landscape updated'));
    await shot('#simulator-landscape-form','shared-landscape');
  }
  await shot('#setup-settings-form','setup-mode');await shot('#sso-setup-form','sso-options');
  await page.locator('#setup-users').click();await page.locator('#admin-view').waitFor({state:'visible'});
  for(const [key,value]of Object.entries({id:'carol',name:'Carol — named local user',email:'carol@company.test',password:'A browser local test phrase 42!',confirmPassword:'A browser local test phrase 42!'}))await page.locator('#access-form [name='+key+']').fill(value);
  await page.locator('#access-form [name="permission:dev-qa"][value=request]').check();await shot('#access-form','create-user');
  await page.locator('#access-form > button').click();await page.waitForFunction(()=>document.querySelector('#account').value==='carol');assert.equal(await page.locator('#access-form [name=password]').inputValue(),'');
  if(pseudo){
   await page.locator('#show-transports').click();await page.locator('#transports-view').waitFor({state:'visible'});
   await page.locator('#transport-assignment-form [name=creatorId]').selectOption('operator');await page.locator('#transport-assignment-form [name=requesterId]').selectOption('alice');
   await page.locator('#transport-assignment-form button').click();await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('assignments saved'));
   await shot('#transport-assignment-form','transport-assignment');await shot('#transport-metadata','transport-details');
  }
  await page.locator('#show-email').click();await page.locator('#email-view').waitFor({state:'visible'});
  for(const [option,selector]of [['icloud','#icloud-fields'],['graph','#graph-fields'],['gateway','#gateway-fields']]){await page.locator('[name=provider]').selectOption(option);await shot(selector,option);}
  await page.locator('#show-setup').click();await page.locator('#setup-view').waitFor({state:'visible'});await page.setViewportSize({width:390,height:844});await page.waitForTimeout(100);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Phone layout overflows horizontally');await shot('#setup-settings-form','phone-setup');assert.deepEqual(errors,[]);
  console.log('PASS actual Chromium desktop/phone layouts, named local-account creation, transport assignment and setup lock.');
 }finally{await browser.close();}
};
