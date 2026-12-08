const assert=require('node:assert/strict'), {collect}=require('./TD-Server/shared/network-setup.cjs');
const interfaces=[{name:'local',address:'127.0.0.1'},{name:'LAN',address:'192.168.1.20'}];
(async()=>{
 let server=await collect({ask:async()=>'',interfaces,fixedComponent:'server'});
 assert.equal(server.publicOrigin,'https://127.0.0.1:8765');
 assert.equal(server.serverUrl,'https://127.0.0.1:8766');
 let questions=[];
 let client=await collect({ask:async p=>{questions.push(p);return ''},interfaces,fixedComponent:'client',discover:()=>({url:server.serverUrl,ca:__filename}),probe:async(url,ca)=>{assert.equal(url,server.serverUrl);assert.equal(ca,__filename);return {publicOrigin:server.publicOrigin}}});
 assert.equal(client.publicOrigin,server.publicOrigin);assert.equal(client.serverCaCert,__filename);assert.equal(client.clientBind,'127.0.0.1');
 client=await collect({ask:async p=>'',interfaces,fixedComponent:'client',discover:()=>({url:server.serverUrl,ca:__filename}),probe:async()=>({publicOrigin:'https://192.168.1.20:8877'})});
 assert.equal(client.publicOrigin,'https://192.168.1.20:8877');assert.equal(client.clientBind,'192.168.1.20');
 console.log('PASS default server/client, discovered certificate, non-default browser address/port and LAN binding');
})().catch(e=>{console.error(e);process.exit(1)})
