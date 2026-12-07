'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-native-'));
process.env.TRANSPORT_DESK_REQUEST_DIR=root;
const sap=require('../server/sap-connection.cjs'),routes=require('../server/route-discovery.cjs');
const peers=[];
async function listen(sid,sysnr,client){
 const peer=spawn(process.env.TD_PYTHON||'python3',['-u','-c',`import sys
sys.path.insert(0,'simulator/native')
from peer import Peer
with Peer(0,sys.argv[1],sys.argv[2],sys.argv[3],'TDLAB','test-only-secret',sys.argv[4]) as p:
 print(p.server_address[1],flush=True)
 p.serve_forever()`,sid,sysnr,client,path.join(root,'lab.json')],{stdio:['ignore','pipe','inherit']});
 peers.push(peer);
 return new Promise((resolve,reject)=>{peer.stdout.once('data',b=>resolve(String(b).trim()));peer.once('error',reject);peer.once('exit',c=>reject(Error('Peer exited '+c)));});
}
(async()=>{
 const port=await listen('DEV','00','100'),qaPort=await listen('QAS','01','200'),prdPort=await listen('PRD','02','300');
 const destinations=[{target:'QAS/200',host:'127.0.0.1',sysnr:'01',port:qaPort},{target:'PRD/300',host:'127.0.0.1',sysnr:'02',port:prdPort}];
 const cfg={host:'127.0.0.1',port,sid:'DEV',sysnr:'00',client:'100',user:'TDLAB',password:'test-only-secret'};
 sap.save(cfg);assert.equal(sap.publicSettings().password,undefined);assert.equal((await sap.ping()).pingVerified,true);
 const inventory=await sap.call({operation:'DISCOVER'});const candidates=routes.candidates(inventory);
 assert.equal(candidates.length,2);
 const mappings=candidates.map(c=>({key:c.key,sourceClient:c.sourceClient||'100',targetClient:c.to==='QAS'?'200':'300',isProduction:c.to==='PRD'}));
 assert.equal((await sap.saveMappings(mappings,destinations)).routes.length,2);
 assert.equal((await sap.call({operation:'LANDSCAPE'})).landscape.routes.length,2);
 assert.ok((await sap.call({operation:'CATALOG'})).requests.length);
 assert.equal((await sap.call({operation:'DETAIL',transportId:'DEVK900101'})).request.id,'DEVK900101');
 assert.ok((await sap.call({operation:'QUEUE',target:'QAS/200'})).queue.length);
 const caps=await sap.call({operation:'CAPABILITIES'});assert.equal(caps.ready,true);assert.equal(caps.checks.CATALOG,true);assert.ok(Object.values(caps.checks).every(Boolean),JSON.stringify(caps));
 const uuid='7a978b09-25cc-4256-897f-bef1f1415c54';
 const imp={operation:'IMPORT',target:'QAS/200',transportId:'DEVK900101',operationId:uuid};
 assert.equal((await sap.call(imp)).code,0);
 assert.equal((await sap.call({operation:'LOG',target:'QAS/200',transportId:'DEVK900101',operationId:uuid})).rows.length,1);
 await assert.rejects(sap.call(imp),/RFC_IMPORT_NOT_IN_QUEUE/);
 assert.equal((await sap.call({...imp,target:'PRD/300'})).code,0);
 const add={operation:'ADD_QUEUE',target:'DEV/100',transportId:'DEVK900101',force:true,reason:'Lab return',actorId:'operator'};
 assert.equal((await sap.call(add)).alreadyQueued,false);
 assert.equal((await sap.call(add)).alreadyQueued,true);
 assert.equal((await sap.call({...imp,target:'DEV/100',force:true,reason:'Lab return',actorId:'operator'})).code,0);

 sap.save({...cfg,sid:'QAS'});await assert.rejects(sap.ping(),/RFC_WRONG_SYSTEM/);
 console.log('Native Node connector, encrypted configuration, route confirmation, capability reporting, QAS/PRD imports, duplicate prevention and return queue: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{for(const peer of peers)peer.kill();fs.rmSync(root,{recursive:true,force:true});});
