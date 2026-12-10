const fs=require('fs'),os=require('os'),path=require('path'),https=require('https'),assert=require('assert/strict');
const {collect,inspectServer,localServer}=require('./TD-Client/shared/network-setup.cjs');
(async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-verify-'));let srv;try{
const cert=await require('./TD-Server/shared/certificates.cjs').ensureCertificates({directory:path.join(root,'tls'),hostname:'127.0.0.1',names:['localhost'],ips:['127.0.0.1']});
srv=https.createServer({key:fs.readFileSync(cert.key),cert:fs.readFileSync(cert.cert)},(r,s)=>s.end(JSON.stringify({service:'td-server',publicOrigin:'https://127.0.0.1:8877'})));
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
const url='https://127.0.0.1:'+srv.address().port;fs.writeFileSync(path.join(root,'runtime.json'),JSON.stringify({serverUrl:url,caCert:cert.caCert}));process.env.TD_LOCAL_SERVER_RUNTIME=root;
const certs=require('./TD-Server/shared/certificates.cjs'),dir=path.join(root,'tls'),rootBefore=fs.readFileSync(cert.caCert);
const cover=certs.coverage(cert.cert);await certs.issueLeaf({rootKey:path.join(dir,'root.key'),rootCert:cert.caCert,key:cert.key,cert:cert.cert,...cover,validDays:10});
const renewal=await certs.renewIfDue({key:cert.key,cert:cert.cert});assert(renewal.renewed&&renewal.daysLeft>300,'a certificate with 10 days left is renewed');
const fresh=new (require('crypto').X509Certificate)(fs.readFileSync(cert.cert));assert(fresh.verify(new (require('crypto').X509Certificate)(rootBefore).publicKey)&&fresh.checkIP('127.0.0.1')&&fresh.checkHost('localhost'),'renewed by the same CA for the same names');
assert.deepEqual(fs.readFileSync(cert.caCert),rootBefore,'the local CA is unchanged');assert.equal((await certs.renewIfDue({key:cert.key,cert:cert.cert})).renewed,false,'no renewal while plenty of time remains');
fs.copyFileSync(cert.cert,path.join(dir,'company-server.crt'));assert.equal((await certs.renewIfDue({key:cert.key,cert:path.join(dir,'company-server.crt'),days:400})).company,true,'company certificates are never replaced');
srv.setSecureContext({key:fs.readFileSync(cert.key),cert:fs.readFileSync(cert.cert)});
console.log('PASS certificate renewal with the same local CA; company certificates are left alone');
assert.equal(localServer().url,url);await assert.rejects(inspectServer(url,null));const c=await collect({fixedComponent:'client',ask:async()=>''});assert.equal(c.publicOrigin,'https://127.0.0.1:8877');assert.equal(c.serverCaCert,cert.caCert);console.log('PASS actual HTTPS certificate validation, local discovery, server-provided origin, rejects untrusted certificate');
}finally{if(srv)await new Promise(r=>srv.close(r));fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exit(1)});
