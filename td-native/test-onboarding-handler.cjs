// Regression test for browser event.currentTarget lifetime and duplicate submissions.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('TD-Client/client/app.js','utf8');
const start=source.indexOf("for (const [formId, endpoint, pending, success]");
const end=source.indexOf("$('#show-setup')",start);
assert(start>=0&&end>start);
(async()=>{
 let calls=0,refresh=0,messages=[],session={licensing:{activated:false},bootstrapRequired:true};
 const forms=Object.fromEntries(['#activation-form','#bootstrap-form'].map(id=>[id,{button:{disabled:false,textContent:'Submit'},querySelector(){return this.button},reset(){this.resetDone=true},addEventListener(_,fn){this.handler=fn}}]));
 const context={$:id=>forms[id],FormData:class{*[Symbol.iterator](){yield ['key','test']}},notice:(...args)=>messages.push(args),destinationAnchor:()=>({}),sendButton:form=>form.querySelector('button:not(.reveal-toggle)'),session,
 api:async endpoint=>{calls++;await Promise.resolve();if(endpoint.includes('activate'))session.licensing.activated=true;else session.bootstrapRequired=false;},
 initialize:async()=>{refresh++}};
 vm.runInNewContext(source.slice(start,end),context);
 for(const f of Object.values(forms)){
  const evt={currentTarget:f,preventDefault(){}};
  const pending=f.handler(evt);
  assert(f.button.disabled); await f.handler({currentTarget:f,preventDefault(){}});
  evt.currentTarget=null;await pending;
  assert(f.resetDone);assert(!f.button.disabled);assert.match(messages.at(-1)[0],/successfully/);
 }
 assert.equal(calls,2);assert.equal(refresh,2);
 console.log('PASS onboarding handler: asynchronous event lifetime, disabled duplicate submit, reset, refresh, success message');
})().catch(e=>{console.error(e);process.exit(1)});
