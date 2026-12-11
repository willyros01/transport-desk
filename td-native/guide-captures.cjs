const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

// Manual screenshots: on the guide branch, or locally with TD_GUIDE_CAPTURES=1. The wizard's lab variants
// (TD Simulator hand-off, lab people) are captured on an iPad by test-wizard-ipad.cjs (test-results/early-look).
const enabled=process.env.GITHUB_REF_NAME==='td-e2e-validation-055'||process.env.TD_GUIDE_CAPTURES==='1';
async function shot(page,name,selector){
  if(!enabled)return;
  fs.mkdirSync('test-results',{recursive:true});
  if(selector){
    const area=typeof selector==='string'?page.locator(selector).first():selector;
    await area.waitFor({state:'visible'});
    await area.screenshot({path:path.join('test-results',name+'.png'),animations:'disabled',timeout:10000});
  }else await page.screenshot({path:path.join('test-results',name+'.png'),animations:'disabled'});
}
async function desktop(browser){
  if(!enabled)return;
  for(const component of ['owner','server','client','simulator']){
    const page=await browser.newPage({viewport:{width:980,height:900}});
    await page.addInitScript(component=>{
      let initialized=false;
      window.__TAURI__={core:{invoke:async(command,args)=>{
        if(command==='component')return component;
        switch(args.action){
          case 'inspect':return {component};
          case 'owner-status':return {initialized,keyId:initialized?'Example authority':''};
          case 'owner-create':initialized=true;return {keyId:'Example authority'};
          case 'owner-issue':return {license:'[License key omitted]',admin:'[Administrator setup key omitted]'};
          case 'sim-status':return {running:true};
          case 'service-defaults':return {bind:'127.0.0.1',publicOrigin:'https://127.0.0.1:8765',serverUrl:'https://127.0.0.1:8766',serverCaCert:'/example/td-ca.pem',addresses:[{address:'127.0.0.1',label:'This computer only'}]};
          case 'service-status':return {configured:true,running:component==='client',publicOrigin:'https://127.0.0.1:8765'};
          default:throw Error('Unknown fixture control '+args.action);
        }
      }}};
    },component);
    await page.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
    await page.getByRole('heading',{name:'TD '+component[0].toUpperCase()+component.slice(1)}).waitFor();
    if(component==='owner'){
      await shot(page,'owner-init','#create');
      for(const input of await page.locator('#create input').all())await input.fill('illustration-only-passphrase');
      await page.locator('#create button:not(.reveal-toggle)').click();
      await shot(page,'owner-issue','#issue');
      await page.locator('#issue [name=organization]').fill('Example Lab');
      await page.locator('#issue [name=passphrase]').fill('illustration-only-passphrase');
      await page.locator('#issue button:not(.reveal-toggle)').click();
      await shot(page,'owner-keys','#result');
    }else if(component==='server'){
      await page.locator('#moreSettings > summary').click();await page.locator('#adminRecovery summary').click();
      await shot(page,'recovery','#adminRecovery');
    }else if(component==='client'){
      await page.locator('#openOperations').waitFor({state:'visible'});
      await shot(page,'client-control','main');
    }else{
      await shot(page,'simulator-running','#simulator');
    }
    await page.close();
  }
}
async function email(browser,message){
  if(!enabled)return;
  const preview=await browser.newPage({viewport:{width:830,height:850}});
  const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const body=String(message.text).replace(/mailto:[^\s]+/g,'[reply link]').replace(/[a-f0-9]{64}\.[a-f0-9]{64}/g,'[request-specific reply token]');
  await preview.setContent('<style>body{background:#f4f7f8;color:#172638;font:19px/1.45 sans-serif;padding:22px}article{background:#fff;border:1px solid #bfd0d9;border-radius:8px;padding:20px}h1{font-size:22px}pre{white-space:pre-wrap;font:inherit}</style><article><h1>'+escape(message.subject)+'</h1><pre>'+escape(body)+'</pre></article>');
  await shot(preview,'approval-email','article');
  await preview.close();
}
module.exports={enabled,shot,desktop,email};
