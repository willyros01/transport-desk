'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-quick-mail-'));process.env.TRANSPORT_DESK_REQUEST_DIR=root;
const {createMailConfig}=require('../server/mail-config.cjs');
const quick=require('../server/microsoft-quick.cjs');
const fixture='11111111-1111-1111-1111-111111111111';
(async()=>{try{
 const c=createMailConfig();
 assert.throws(()=>c.save({provider:'gmail',address:'user@gmail.com',imapPassword:'ordinary'}));
 c.save({provider:'gmail',address:'user@gmail.com',imapPassword:'abcd efgh ijkl mnop'});
 assert.equal(c.connection().smtp.host,'smtp.gmail.com');assert.equal(c.connection().imap.host,'imap.gmail.com');assert.equal(c.connection().imap.password,'abcdefghijklmnop');
 assert(!JSON.stringify(c.publicSettings()).includes('abcdefghijklmnop'));
 assert.equal(createMailConfig().connection().imap.password,'abcdefghijklmnop');
 c.save({provider:'icloud',address:'person@icloud.com',imapPassword:'abcd-efgh-ijkl-mnop'});
 assert.equal(c.connection().smtp.host,'smtp.mail.me.com');assert.equal(c.connection().imap.user,'person');
 assert.throws(()=>c.save({provider:'microsoft',address:'person@outlook.com',clientId:fixture,refreshToken:'fake'}));
 const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json'}});
 let t=Date.now(),calls=0,actual='other@outlook.com';const oldDate=Date.now;Date.now=()=>t;
 global.fetch=async(url,opts)=>{
 if(String(url).endsWith('/devicecode'))return json({device_code:'private-device-code',user_code:'TEST-CODE',verification_uri:'https://www.microsoft.com/link',expires_in:900,interval:5});
 if(String(url).endsWith('/token')){calls++;return json({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600});}
 return json({mail:actual});
 };
 const first=await quick.begin('owner',{address:'person@outlook.com',clientId:fixture});assert.equal(first.code,'TEST-CODE');assert(!JSON.stringify(first).includes('private-device-code'));
 assert.deepEqual(await quick.finish('owner',()=>{}),{pending:true});assert.equal(calls,0);t+=6000;
 await assert.rejects(quick.finish('owner',()=>{throw Error('must not save')}));
 actual='person@outlook.com';await quick.begin('owner',{address:actual,clientId:fixture});t+=6000;
 assert.deepEqual(await quick.finish('owner',x=>c.save(x,true)),{connected:true});assert.equal(c.connection().graph.delegated,true);assert(!JSON.stringify(c.publicSettings()).includes('fixture-refresh'));assert.equal(createMailConfig().connection().graph.refreshToken,'fixture-refresh');
 Date.now=oldDate;
 console.log('PASS Gmail and iCloud quick presets, encrypted persistence, Microsoft device-flow fixture, account mismatch rejection, token secrecy.');
 }finally{fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
