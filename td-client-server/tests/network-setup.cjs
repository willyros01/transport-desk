'use strict';
const assert=require('node:assert/strict'),{collect,origin,port,privateAddress}=require('../shared/network-setup.cjs');
async function answers(values){let index=0;const result=await collect({interfaces:[{name:'Local',address:'127.0.0.1'},{name:'Corporate',address:'10.20.30.40'}],ask:async()=>{assert(index<values.length,'Unexpected question');return values[index++];}});assert.equal(index,values.length);return result;}
(async()=>{
 for(const bad of ['http://td.internal','https://user:password@td.internal','https://td.internal/path','https://td.internal/?secret=value','https://td.internal/#x'])assert.throws(()=>origin(bad));
 assert.equal(origin('https://TD.internal:443'),'https://td.internal');for(const bad of [0,65536,'NaN',1.5])assert.throws(()=>port(bad));
 assert(privateAddress('10.2.3.4'));assert(privateAddress('172.31.0.1'));assert(!privateAddress('172.32.0.1'));assert(!privateAddress('8.8.8.8'));
 let cfg=await answers(['1','2','td.company.internal','8765','8766','1']);assert.equal(cfg.serverBind,'127.0.0.1');assert.equal(cfg.clientBind,'10.20.30.40');assert.equal(cfg.publicOrigin,'https://td.company.internal:8765');
 cfg=await answers(['2','2','worker.company.internal','8765','8766','1','https://client.company.internal:8765']);assert.equal(cfg.serverUrl,'https://10.20.30.40:8766');assert.equal(cfg.publicOrigin,'https://client.company.internal:8765');
 cfg=await answers(['3','2','client.company.internal','8765','https://worker.company.internal:8766','','1']);assert.equal(cfg.component,'client');assert.equal(cfg.serverCaCert,null);assert.equal(cfg.serverUrl,'https://worker.company.internal:8766');
 // Invalid inputs must be corrected before advancing.
 cfg=await answers(['wrong','1','9','1','localhost','bad','8765','8766','1']);assert.equal(cfg.clientPort,8765);
 console.log('PASS Q&A both/server/client selection, loopback isolation, HTTPS origins, ports, private-address selection and invalid-answer correction.');
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
