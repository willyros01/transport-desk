'use strict';
const fs=require('node:fs'),path=require('node:path'),{X509Certificate,createHash}=require('node:crypto'),assert=require('node:assert/strict');
const {chromium}=require('/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
module.exports=async({runtime,id})=>{
 const cert=new X509Certificate(fs.readFileSync(path.join(runtime,'tls/server.crt'))),spki=createHash('sha256').update(cert.publicKey.export({type:'spki',format:'der'})).digest('base64');
 const workspace=path.resolve(__dirname,'../..'),browser=await chromium.launch({executablePath:path.join(workspace,'test-tools/headless/chrome-headless-shell-linux64/chrome-headless-shell'),headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--ignore-certificate-errors-spki-list='+spki]});
 try{
  const page=await browser.newPage({viewport:{width:1050,height:1000}});await page.goto('https://localhost:18765');
  await page.locator('#demo-sign-in [name=user]').fill('director');await page.locator('#demo-sign-in [name=password]').fill('An approval fixture phrase 42!');await page.locator('#demo-sign-in button').click();
  await page.locator('#show-override').waitFor({state:'visible'});await page.locator('#show-override').click();
  for(const [name,value]of Object.entries({id,token:'Fixture override token with reason 42!',reason:'Named director authorizes the emergency restore'}))await page.locator('#global-override-form [name='+name+']').fill(value);
  await page.locator('#override-view').screenshot({path:path.join(workspace,'doc-work/current-screens/override-token.png')});
  await page.locator('#global-override-form button').click();await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('approved by Named Director'));
  assert.equal(await page.locator('#global-override-form [name=token]').inputValue(),'');
  console.log('PASS actual browser token override for a signed-in user without approval permission on that route; token cleared after submission.');
 }finally{await browser.close();}
};
