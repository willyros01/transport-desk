'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {JSDOM, VirtualConsole} = require(path.resolve(__dirname,'../../test-tools/node_modules/jsdom'));
module.exports = async function smoke(ca) {
 const errors=[];
 const virtualConsole=new VirtualConsole();virtualConsole.on('jsdomError',e=>errors.push(e.message));
 let dom;
 dom=new JSDOM(fs.readFileSync(path.resolve(__dirname,'../client/index.html'),'utf8'),{
  url:'https://localhost:18765/',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole,
  beforeParse(window){
   window.fetch=(url,options={})=>new Promise((resolve,reject)=>{
    const target=new URL(url,'https://localhost:18765');
    if(target.origin!=='https://localhost:18765')return reject(new Error('Unexpected test origin'));
    const headers={...options.headers,Cookie:dom.cookieJar.getCookieStringSync(target.href)};
    if(options.method==='POST')headers.Origin=target.origin;
    const req=https.request(target,{ca,method:options.method||'GET',headers},res=>{
     for(const c of res.headers['set-cookie']||[])dom.cookieJar.setCookieSync(c,target.href);
     const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({ok:res.statusCode<400,status:res.statusCode,json:async()=>JSON.parse(Buffer.concat(chunks))}));
    });req.on('error',reject);req.end(options.body);
   });
  }
 });
 const w=dom.window,$=selector=>w.document.querySelector(selector);
 const wait=async(check,label)=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,40))}throw new Error('UI timed out: '+label+'; '+$('#message').textContent+'; '+errors.join(','))};
 const submit=selector=>$(selector).dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
 try {
  w.eval(fs.readFileSync(path.resolve(__dirname,'../client/app.js'),'utf8'));
  await wait(()=>!$('#sign-in').hidden,'local sign in');
  assert($('#activation').hidden);assert($('#bootstrap').hidden);assert($('#company-sign-in').hidden);
  $('#demo-sign-in [name=user]').value='operator';$('#demo-sign-in [name=password]').value='A long secret phrase 42!';submit('#demo-sign-in');
  await wait(()=>!$('#setup-view').hidden,'mandatory setup');assert($('#show-work').disabled);
  $('#setup-users').click();await wait(()=>!$('#admin-view').hidden,'account creation page');
  const form=$('#access-form');assert.equal(form.elements.authType.value,'local');assert(!$('#local-password-fields').hidden);
  assert(form.elements.authType.querySelector('option[value=sso]').disabled);
  for(const [key,value] of Object.entries({id:'bob',name:'Bob Local',email:'bob@company.test',password:'Another local test phrase 42!',confirmPassword:'Another local test phrase 42!'}))form.elements[key].value=value;
  form.querySelector('[name="permission:dev-qa"][value=request]').checked=true;
  submit('#access-form');await wait(()=>$('#account').value==='bob','created local account');
  assert.equal(form.elements.authType.value,'local');assert(form.elements.authType.disabled);assert.equal(form.elements.password.value,'');
  $('#account').value='';$('#account').dispatchEvent(new w.Event('change'));
  form.elements.authType.value='email';form.elements.authType.dispatchEvent(new w.Event('change'));
  assert($('#local-password-fields').hidden);assert(form.elements.admin.disabled);assert(form.querySelector('[value=request]').disabled);
  $('#show-setup').click();await wait(()=>!$('#setup-view').hidden,'return to setup');
  $('#setup-validate').click();await wait(()=>$('#setup-checks').textContent.includes('Needs attention:'),'validation failures');assert($('#setup-complete').disabled);
  assert.equal(errors.length,0,errors.join('\n'));
  console.log('PASS client forms against actual HTTPS API: local login, wizard, named user creation, login choices and blocked commissioning');
 } finally {dom.window.close()}
};
