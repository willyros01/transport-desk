'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-mail-providers-'));process.env.TRANSPORT_DESK_REQUEST_DIR=root;
fs.mkdirSync(path.join(root,'approval-mail'),{recursive:true});
const {JWT}=require('../server/node_modules/google-auth-library'),priorToken=JWT.prototype.getAccessToken,priorFetch=global.fetch;
const id='a'.repeat(64),signature='b'.repeat(64),subject='TD-REPLY APPROVE '+id+'.'+signature;
const raw=Buffer.from('From: Manager <manager@company.test>\r\nTo: td@company.test\r\nSubject: '+subject+'\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nReason: Approved in provider fixture\r\n');
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
(async()=>{try{
 let graphSent=false,graphReads=0;const replies=[];
 global.fetch=async(url,options={})=>{url=String(url);assert.equal(options.redirect,'error');
  if(url.startsWith('https://login.microsoftonline.com/')){assert.equal(options.body.get('grant_type'),'client_credentials');return json({access_token:'fixture-only',expires_in:3600});}
  assert(url.startsWith('https://graph.microsoft.com/'));assert.equal(options.headers.Authorization,'Bearer fixture-only');
  if(url.endsWith('/sendMail')){assert.equal(JSON.parse(options.body).message.toRecipients[0].emailAddress.address,'manager@company.test');graphSent=true;return new Response(null,{status:202});}
  if(url.endsWith('/$value')){graphReads++;return new Response(raw);}
  if(url.includes('cursor=done'))return json({value:[],'@odata.deltaLink':'https://graph.microsoft.com/v1.0/delta?cursor=done'});
  return json({value:[{id:'message-1',subject}],'@odata.deltaLink':'https://graph.microsoft.com/v1.0/delta?cursor=done'});
 };
 const graph=require('../server/graph-mail.cjs').createGraphMail({graphMailbox:'td@company.test',tenantId:'fixture-tenant',clientId:'fixture-client',clientSecret:'fixture-secret'},async r=>replies.push(r));
 await graph.sendMail({to:'manager@company.test',replyTo:'td@company.test',subject:'Request',html:'Please review'});await graph.poll();await graph.poll();assert(graphSent);assert.equal(graphReads,1);assert.equal(replies[0].from,'manager@company.test');assert.equal(graph.status().error,null);graph.close();
 JWT.prototype.getAccessToken=async()=>({token:'workspace-fixture'});let workspaceSent=false,workspaceReads=0;
 global.fetch=async(url,options)=>{url=String(url);assert.equal(options.headers.Authorization,'Bearer workspace-fixture');
  if(url.endsWith('/send')){assert(Buffer.from(JSON.parse(options.body).raw,'base64url').toString().includes('manager@company.test'));workspaceSent=true;return json({id:'sent'});}
  if(url.includes('format=raw')){workspaceReads++;return json({raw:raw.toString('base64url')});}return json({messages:[{id:'workspace-message-1'}]});
 };
 const workspace=require('../server/workspace-mail.cjs').createWorkspaceMail({workspaceMailbox:'td@company.test',serviceAccount:'fixture@fixture.iam.gserviceaccount.com',privateKey:'fixture-unused-key'},async r=>replies.push(r));
 await workspace.sendMail({from:'td@company.test',to:'manager@company.test',replyTo:'td@company.test',subject:'Request',html:'Review'});await workspace.poll();await workspace.poll();workspace.close();assert(workspaceSent);assert.equal(workspaceReads,1);assert.equal(replies.length,2);assert.equal(workspace.status().error,null);
 const {parseReply}=require('../server/inbox.cjs');assert.equal(await parseReply(Buffer.from('From: auto@company.test\r\nAuto-Submitted: auto-replied\r\nSubject: '+subject+'\r\n\r\nReason: auto')),null);
 console.log('PASS Microsoft Graph and Workspace adapter send/read paths, MIME parsing, cursor/seen persistence, sender identity and auto-response rejection using isolated API fixtures. No real tenant or mailbox contacted.');
}finally{global.fetch=priorFetch;JWT.prototype.getAccessToken=priorToken;fs.rmSync(root,{recursive:true,force:true});}})().catch(error=>{console.error(error.stack);process.exitCode=1;});
