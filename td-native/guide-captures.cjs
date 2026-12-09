const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

const enabled=process.env.GITHUB_REF_NAME==='td-e2e-validation-055';
async function shot(page,name,selector){
  if(!enabled)return;
  fs.mkdirSync('test-results',{recursive:true});
  if(selector){
    const area=page.locator(selector).first();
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
      await page.locator('#create button').click();
      await shot(page,'owner-issue','#issue');
      await page.locator('#issue [name=organization]').fill('Example Lab');
      await page.locator('#issue [name=passphrase]').fill('illustration-only-passphrase');
      await page.locator('#issue button').click();
      await shot(page,'owner-keys','#result');
    }else if(component==='server'){
      await page.locator('#adminRecovery summary').click();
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
module.exports={enabled,shot,desktop};
