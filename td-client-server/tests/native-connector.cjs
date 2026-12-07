'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-native-'));
process.env.TRANSPORT_DESK_REQUEST_DIR=root;
const sap=require('../server/sap-connection.cjs'),routes=require('../server/route-discovery.cjs');
const peer=spawn(process.env.TD_PYTHON||'python3',['-u','-c',`import sys
sys.path.insert(0,'simulator/native')
from peer import Peer
with Peer(0,'DEV','00','100','TDLAB','test-only-secret') as p:
 print(p.server_address[1],flush=True)
 p.serve_forever()`],{stdio:['ignore','pipe','inherit']});
(async()=>{
 const port=await new Promise((resolve,reject)=>{peer.stdout.once('data',b=>resolve(String(b).trim()));peer.once('error',reject);peer.once('exit',c=>reject(Error('Peer exited '+c)));});
 const cfg={host:'127.0.0.1',port,sid:'DEV',sysnr:'00',client:'100',user:'TDLAB',password:'test-only-secret'};
 sap.save(cfg);assert.equal(sap.publicSettings().password,undefined);assert.equal((await sap.ping()).pingVerified,true);
 const inventory=await sap.call({operation:'DISCOVER'});const candidates=routes.candidates(inventory);
 assert.equal(candidates.length,2);
 const mappings=candidates.map(c=>({key:c.key,sourceClient:c.sourceClient||'100',targetClient:c.to==='QAS'?'200':'300',isProduction:c.to==='PRD'}));
 assert.equal((await sap.saveMappings(mappings)).routes.length,2);
 assert.equal((await sap.call({operation:'LANDSCAPE'})).landscape.routes.length,2);
 assert.ok((await sap.call({operation:'CATALOG'})).requests.length);
 assert.equal((await sap.call({operation:'DETAIL',transportId:'DEVK900101'})).request.id,'DEVK900101');
 assert.ok((await sap.call({operation:'QUEUE',target:'QAS/200'})).queue.length);
 const caps=await sap.call({operation:'CAPABILITIES'});assert.equal(caps.ready,false);assert.equal(caps.checks.CATALOG,true);
 await assert.rejects(sap.call({operation:'IMPORT',target:'QAS/200',transportId:'DEVK900101',operationId:'7a978b09-25cc-4256-897f-bef1f1415c54'}),/STANDARD_RFC_OPERATION_NOT_VALIDATED/);
 sap.save({...cfg,sid:'QAS'});await assert.rejects(sap.ping(),/RFC_WRONG_SYSTEM/);
 console.log('Native Node connector, encrypted configuration, route confirmation, capability reporting and fail-closed import: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{peer.kill();fs.rmSync(root,{recursive:true,force:true});});
