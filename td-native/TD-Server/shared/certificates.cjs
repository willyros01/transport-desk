'use strict';
require('reflect-metadata');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const x509 = require('@peculiar/x509');
x509.cryptoProvider.set(crypto.webcrypto);
const algorithm = {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',publicExponent:new Uint8Array([1,0,1]),modulusLength:2048};
const day = 86400_000;
const serial = () => '01' + crypto.randomBytes(15).toString('hex');
function write(file, bytes) {
 const temp=file+'.'+crypto.randomUUID()+'.tmp';
 try { fs.writeFileSync(temp,bytes,{mode:0o600,flag:'wx'}); fs.renameSync(temp,file); fs.chmodSync(file,0o600); }
 finally { fs.rmSync(temp,{force:true}); }
}
function readCert(file) { return new crypto.X509Certificate(fs.readFileSync(file)); }
function matches(cert,key) { return cert.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(key))); }
function usable(cert) { return Date.parse(cert.validFrom)<=Date.now() && Date.parse(cert.validTo)>Date.now()+7*day; }
async function pemKey(key) { return crypto.KeyObject.from(key).export({type:'pkcs8',format:'pem'}); }
/** Sign a new server certificate with the existing local CA (root.key/root.crt). The CA is never replaced. */
async function issueLeaf({rootKey,rootCert,key,cert,hostname,dns,addresses,validDays=365}) {
 const ca=readCert(rootCert);
 const signingKey=await crypto.webcrypto.subtle.importKey('pkcs8',crypto.createPrivateKey(fs.readFileSync(rootKey)).export({type:'pkcs8',format:'der'}),algorithm,false,['sign']);
 const keys=await crypto.webcrypto.subtle.generateKey(algorithm,true,['sign','verify']);
 const leaf=await x509.X509CertificateGenerator.create({serialNumber:serial(),subject:[{CN:[hostname]}],issuer:new x509.X509Certificate(fs.readFileSync(rootCert)).subject,
  publicKey:keys.publicKey,signingKey,signingAlgorithm:algorithm,notBefore:new Date(Date.now()-5*60000),
  notAfter:new Date(Math.min(Date.now()+validDays*day,Date.parse(ca.validTo))),extensions:[new x509.BasicConstraintsExtension(false,undefined,true),
   new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature|x509.KeyUsageFlags.keyEncipherment,true),new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
   await x509.AuthorityKeyIdentifierExtension.create(ca.publicKey.export({type:'spki',format:'der'})),
   new x509.SubjectAlternativeNameExtension([...dns.map(value=>({type:'dns',value})),...addresses.map(value=>({type:'ip',value}))])]});
 // Write the pair so a reader never sees a new certificate with an old key for long; both are checked before use.
 write(key,await pemKey(keys.privateKey));write(cert,leaf.toString('pem'));
}
/** Names and addresses an existing certificate covers, so a renewal covers exactly the same. */
function coverage(file) {
 const parsed=new x509.X509Certificate(fs.readFileSync(file));
 const san=parsed.getExtension(x509.SubjectAlternativeNameExtension);
 const names=san?san.names.toJSON():[];
 return {hostname:(parsed.subject.match(/CN=([^,]+)/)||[])[1]||'localhost',dns:names.filter(n=>n.type==='dns').map(n=>n.value),addresses:names.filter(n=>n.type==='ip').map(n=>n.value)};
}
/**
 * Renew a TD-made server certificate when fewer than `days` days remain, signed by the SAME local CA in the
 * same folder, so no device has to trust anything new. A company certificate (not signed by this folder's
 * root.crt) is never replaced; the result says so and how many days remain.
 * Returns {renewed, company, validTo, daysLeft, caValidTo}.
 */
async function renewIfDue({key,cert,days=30,now=Date.now()}) {
 const directory=path.dirname(cert),rootKey=path.join(directory,'root.key'),rootCert=path.join(directory,'root.crt');
 const current=readCert(cert),daysLeft=Math.floor((Date.parse(current.validTo)-now)/day);
 const local=path.basename(cert)==='server.crt'&&fs.existsSync(rootKey)&&fs.existsSync(rootCert)&&(()=>{try{return current.verify(readCert(rootCert).publicKey);}catch{return false;}})();
 if(!local)return {renewed:false,company:true,validTo:current.validTo,daysLeft};
 const ca=readCert(rootCert);
 if(daysLeft>=days)return {renewed:false,company:false,validTo:current.validTo,daysLeft,caValidTo:ca.validTo};
 if(!ca.ca||!matches(ca,rootKey)||Date.parse(ca.validTo)<=now+day)throw new Error('The local certificate authority in '+directory+' is invalid or expired. Run Confirm configuration to create new certificates.');
 const {hostname,dns,addresses}=coverage(cert);
 await issueLeaf({rootKey,rootCert,key,cert,hostname,dns,addresses});
 const renewed=readCert(cert);
 if(!matches(renewed,key)||!renewed.verify(ca.publicKey))throw new Error('The renewed certificate could not be verified.');
 return {renewed:true,company:false,validTo:renewed.validTo,daysLeft:Math.floor((Date.parse(renewed.validTo)-now)/day),caValidTo:ca.validTo,previousValidTo:current.validTo};
}
/** Create a private local CA and hostname-validated HTTPS certificate without external programs. */
async function ensureCertificates({directory,hostname='localhost',names=[hostname,'localhost'],ips=['127.0.0.1'],caName='Transport Desk Local Test CA'}) {
 fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.chmodSync(directory,0o700);
 const rootKey=path.join(directory,'root.key'),rootCert=path.join(directory,'root.crt');
 const key=path.join(directory,'server.key'),cert=path.join(directory,'server.crt');
 if(fs.existsSync(rootKey)!==fs.existsSync(rootCert)) throw new Error('The TLS authority is incomplete. Restore its matching root.key and root.crt; existing trust was preserved.');
 if(!fs.existsSync(rootCert)) {
  const keys=await crypto.webcrypto.subtle.generateKey(algorithm,true,['sign','verify']);
  const authority=await x509.X509CertificateGenerator.createSelfSigned({serialNumber:serial(),name:[{CN:[caName]}],keys,
   notBefore:new Date(Date.now()-5*60000),notAfter:new Date(Date.now()+1825*day),signingAlgorithm:algorithm,
   extensions:[new x509.BasicConstraintsExtension(true,0,true),new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign|x509.KeyUsageFlags.cRLSign,true),await x509.SubjectKeyIdentifierExtension.create(keys.publicKey)]});
  write(rootKey,await pemKey(keys.privateKey));write(rootCert,authority.toString('pem'));
 }
 const ca=readCert(rootCert);
 if(!ca.ca||!matches(ca,rootKey)||!ca.verify(ca.publicKey)||!usable(ca)) throw new Error('The existing TLS authority is invalid or nearing expiry. Supply renewed certificates before continuing.');
 const dns=[...new Set(names)].filter(n=>!net.isIP(n));
 const addresses=[...new Set([...ips,...names.filter(n=>net.isIP(n))])];
 if(dns.some(n=>!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,250}$/.test(n))||addresses.some(n=>!net.isIP(n))) throw new Error('Invalid DNS name or IP address in TLS configuration.');
 let existing;try{existing=readCert(cert);}catch(error){if(error.code!=='ENOENT')throw error;}
 const covered=existing&&fs.existsSync(key)&&matches(existing,key)&&existing.verify(ca.publicKey)&&usable(existing)&&dns.every(n=>existing.checkHost(n,{subject:'never'}))&&addresses.every(n=>existing.checkIP(n));
 if(!covered) await issueLeaf({rootKey,rootCert,key,cert,hostname,dns,addresses});
 const verified=readCert(cert);
 if(!matches(verified,key)||!verified.verify(ca.publicKey))throw new Error('Generated certificate verification failed.');
 for(const file of [rootKey,rootCert,key,cert])fs.chmodSync(file,0o600);
 return {key,cert,caCert:rootCert,renewed:!covered};
}
// 0.5.7.3 (TD Simulator lab parts): on a Mac, add a lab CA (root.crt in `directory`) to the login keychain as trusted, once,
// so the browser opens the lab pages (pretend Jira, ServiceNow, SAP BTP, sign-in) without a "not secure" warning, the
// same way TD Client trusts its own CA. macOS asks for the user's password. Tried once per CA (marker file), also when
// the person declines, so the question never repeats; elsewhere nothing happens. Never throws.
function trustOnMac(directory){
  if(process.platform!=='darwin')return {trusted:false,reason:'not a Mac'};
  const ca=path.join(directory,'root.crt'),marker=path.join(directory,'mac-trust.json');
  try{
    const fingerprint=readCert(ca).fingerprint256;
    const done=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker,'utf8')):null;
    if(done?.fingerprint===fingerprint)return {trusted:done.trusted,reason:'asked before'};
    let trusted=false;
    try{require('node:child_process').execFileSync('/usr/bin/security',['add-trusted-cert','-r','trustRoot','-k',path.join(require('node:os').homedir(),'Library/Keychains/login.keychain-db'),ca],{stdio:['inherit','pipe','pipe'],timeout:120000});trusted=true}catch{}
    fs.writeFileSync(marker,JSON.stringify({fingerprint,trusted,at:new Date().toISOString()}),{mode:0o600});
    return {trusted};
  }catch(error){return {trusted:false,reason:error.message}}
}
module.exports={ensureCertificates,renewIfDue,issueLeaf,coverage,trustOnMac};
