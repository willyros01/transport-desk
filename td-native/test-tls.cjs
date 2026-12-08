const fs=require('fs'),os=require('os'),path=require('path'),https=require('https'),assert=require('assert/strict');
const {collect,inspectServer,localServer}=require('./TD-Client/shared/network-setup.cjs');
(async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-verify-'));let srv;try{
const cert=await require('./TD-Server/shared/certificates.cjs').ensureCertificates({directory:path.join(root,'tls'),hostname:'127.0.0.1',names:['localhost'],ips:['127.0.0.1']});
srv=https.createServer({key:fs.readFileSync(cert.key),cert:fs.readFileSync(cert.cert)},(r,s)=>s.end(JSON.stringify({service:'td-server',publicOrigin:'https://127.0.0.1:8877'})));
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
const url='https://127.0.0.1:'+srv.address().port;fs.writeFileSync(path.join(root,'runtime.json'),JSON.stringify({serverUrl:url,caCert:cert.caCert}));process.env.TD_LOCAL_SERVER_RUNTIME=root;
assert.equal(localServer().url,url);await assert.rejects(inspectServer(url,null));const c=await collect({fixedComponent:'client',ask:async()=>''});assert.equal(c.publicOrigin,'https://127.0.0.1:8877');assert.equal(c.serverCaCert,cert.caCert);console.log('PASS actual HTTPS certificate validation, local discovery, server-provided origin, rejects untrusted certificate');
}finally{if(srv)await new Promise(r=>srv.close(r));fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exit(1)});
