'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const component=fs.readFileSync(path.join(__dirname,'COMPONENT'),'utf8').trim();
async function main(){
 const action=process.argv[2],body=JSON.parse(fs.readFileSync(0,'utf8')||'{}');
 if(action==='inspect')return {component,home:os.homedir(),version:'0.5.0-development'};
 if(component==='simulator'){
   const sim=require('./simulator.cjs');
   if(action==='sim-status')return sim.status();
   if(action==='sim-start')return sim.start(body.password);
   if(action==='sim-stop')return sim.stop();
   if(action==='sim-generate')return sim.generate(Number(body.count));
 }
 if(['server','client'].includes(component)){
   const service=require('./service.cjs');
   if(action==='server-authority-import' && component==='server'){
     process.env.TRANSPORT_DESK_REQUEST_DIR=path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs','data');
     return require('./application/server/licensing.cjs').installAuthority(body.authority);
   }
   if(action==='service-defaults')return service.defaults();
   if(action==='service-status')return service.status();
   if(action==='service-configure')return service.configure(body);
   if(action==='service-start')return service.start();
   if(action==='service-stop')return service.stop();
 }
 if(component!=='owner')throw Error('Native service control is not yet implemented for this component.');
 const owner=require('./application/issuer.cjs'),store=path.join(os.homedir(),'.transportdesk-owner');
 if(action==='owner-status')return {initialized:fs.existsSync(path.join(store,'owner-private.pem'))};
 if(action==='owner-create'){
   if(body.passphrase!==body.confirm)throw Error('Passphrases do not match.');
   return {keyId:owner.createAuthority(store,null,body.passphrase)};
 }
 if(action==='owner-export')return {authority:fs.readFileSync(path.join(store,'owner-public.json'),'utf8')};
 if(action==='owner-issue'){
   const result=owner.issue(store,body.passphrase,body.request,body.organization,Number(body.days||0));
   return {...result,key:fs.readFileSync(result.keyFile,'utf8').trim()};
 }
 throw Error('Unsupported control action.');
}
main().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1});
