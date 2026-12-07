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
 const raw=Buffer.from('From: manager@company.test\r\nTo: person@outlook.com\r\nSubject: TD-REPLY APPROVE '+ 'a'.repeat(64)+'.'+'b'.repeat(64)+'\r\n\r\nReason: lab');
 let sent=false,read=false,seen=[];
 global.fetch=async(url,opts)=>{
 url=String(url);
 if(url.endsWith('/token')){assert.equal(opts.body.get('grant_type'),'refresh_token');assert.equal(opts.body.get('refresh_token'),'fixture-refresh');return json({access_token:'delegated-token',refresh_token:'rotated-refresh',expires_in:3600});}
 assert.equal(opts.headers.Authorization,'Bearer delegated-token');assert(url.includes('/v1.0/me/'));
 if(url.endsWith('/sendMail')){sent=true;return new Response(null,{status:202});}
 if(url.endsWith('/$value')){read=true;return new Response(raw);}
 return json({value:[{id:'m1',subject:'TD-REPLY APPROVE '+ 'a'.repeat(64)+'.'+'b'.repeat(64)}],'@odata.deltaLink':'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?done=1'});
 };
 const graph=require('../server/graph-mail.cjs').createGraphMail(c.connection().graph,async r=>seen.push(r));
 await graph.sendMail({to:'manager@company.test',replyTo:'person@outlook.com',subject:'Lab',html:'Review'});await graph.poll();
 assert(sent&&read);assert.equal(seen.length,1);assert.equal(createMailConfig().connection().graph.refreshToken,'rotated-refresh');assert(!JSON.stringify(c.publicSettings()).includes('rotated-refresh'));

 console.log('PASS Gmail and iCloud quick presets, encrypted persistence, Microsoft device-flow fixture, account mismatch rejection, token secrecy.');
 }finally{fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
