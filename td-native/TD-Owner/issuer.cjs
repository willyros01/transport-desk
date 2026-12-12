'use strict';
// OWNER ONLY. Do not include this program or its key store in customer packages.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline/promises');
const os=require('node:os');
const defaultProduct=[path.resolve(__dirname,'../TD-Server'),path.join(os.homedir(),'TD-Server'),path.join(os.homedir(),'Downloads','TD-Server'),path.resolve(__dirname,'../td-client-server')].find(p=>fs.existsSync(path.join(p,'server/server.cjs')))||path.resolve(__dirname,'../TD-Server');
const defaultStore=path.join(os.homedir(),'.transportdesk-owner');

function createAuthority(store, product, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 16) throw new Error('Use an owner passphrase of at least 16 characters.');
  if(product){
  const relative=path.relative(path.resolve(product),path.resolve(store));
  const reverse=path.relative(path.resolve(store),path.resolve(product));
  if(!relative||!relative.startsWith('..')||!reverse.startsWith('..'))throw new Error('Keep the private owner key store in a separate directory, outside the customer product directory.');
  if(!fs.existsSync(path.join(product,'server/server.cjs')))throw new Error('Choose the Transport Desk product folder. No owner key was created.');
  }
  fs.mkdirSync(store, {recursive: true, mode: 0o700});
  const privateFile = path.join(store, 'owner-private.pem');
  if (fs.existsSync(privateFile)) throw new Error('An owner authority already exists. Existing keys were not replaced.');
  const pair = crypto.generateKeyPairSync('ed25519');
  const privateKey = pair.privateKey.export({format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase});
  const publicKey = pair.publicKey.export({format: 'pem', type: 'spki'});
  const keyId = crypto.createHash('sha256').update(publicKey).digest('hex').slice(0, 24);
  fs.writeFileSync(privateFile, privateKey, {flag: 'wx', mode: 0o600});
  fs.writeFileSync(path.join(store, 'owner-public.json'), JSON.stringify({keyId, publicKey}, null, 2), {flag: 'wx', mode: 0o600});
  if(product) prepareProduct(store, product);
  return keyId;
}
function prepareProduct(store, product) {
  if (/\.app(?:[\\/]|$)/i.test(fs.realpathSync(product))) throw new Error('Do not modify a signed application. Export the public authority from TD Owner and import it in TD Server.');
  const authority = JSON.parse(fs.readFileSync(path.join(store, 'owner-public.json')));
  const destination = path.join(product, 'server', 'license-public.json');
  if (!fs.existsSync(path.join(product, 'server', 'server.cjs'))) throw new Error('Select the Transport Desk product folder, not the private owner-tools folder.');
  let existing = {version: 1, authorities: []};
  if (fs.existsSync(destination)) existing = JSON.parse(fs.readFileSync(destination));
  existing.authorities = [authority];
  fs.writeFileSync(destination, JSON.stringify(existing, null, 2), {mode: 0o644});
  return destination;
}
function issueUnlocked(store, passphrase, issuedTo, days=0) {
 if (!Number.isInteger(days)||days<0||days>3650||typeof issuedTo!=='string'||!issuedTo.trim()||issuedTo.length>160)throw Error('Enter organization and validity 0–3650 days.');
 const info=JSON.parse(fs.readFileSync(path.join(store,'owner-public.json')));
 const encryptedKey = fs.readFileSync(path.join(store, 'owner-private.pem'));
 let key;
 try {
   key = crypto.createPrivateKey({key: encryptedKey, format: 'pem', passphrase});
 } catch (error) {
   if (error.code === 'ERR_OSSL_BAD_DECRYPT' || error.code === 'ERR_OSSL_EVP_BAD_DECRYPT' ||
       /bad decrypt/i.test(error.message)) {
     throw new Error('Could not unlock the existing Owner key. Enter the passphrase used when that key was created, including any spaces.');
   }
   throw error;
 }
 const actual=crypto.createPublicKey(key).export({format:'pem',type:'spki'});
 if(actual!==info.publicKey)throw Error('Owner key pair does not match.');
 const base={product:'TD',version:2,keyId:info.keyId,licenseId:crypto.randomUUID(),issuedTo:issuedTo.trim(),notBefore:new Date(Date.now()-60000).toISOString(),issuedAt:new Date().toISOString(),expiresAt:days?new Date(Date.now()+days*86400000).toISOString():null};
 function sign(prefix,payload){const body=Buffer.from(JSON.stringify(payload)).toString('base64url');const message=prefix+'.'+body;return message+'.'+crypto.sign(null,Buffer.from(message),key).toString('base64url');}
 const license=sign('TDL2',{...base,type:'license'});
 const admin=sign('TDA2',{...base,type:'admin',adminKeyId:crypto.randomUUID()});
 const file=path.join(store,base.licenseId+'.json');
 fs.writeFileSync(file,JSON.stringify({license,admin,licenseId:base.licenseId,organization:base.issuedTo},null,2),{flag:'wx',mode:0o600});
 return {license,admin,licenseId:base.licenseId};
}
function issue(...args) {
  const store=args[0], lock=path.join(store,'.issuer.lock');
  try { fs.mkdirSync(lock,{mode:0o700}); }
  catch(failure) { if(failure.code==='EEXIST')throw new Error('Another owner issuance is active, or its lock needs recovery. No additional key was issued.');throw failure; }
  try{return issueUnlocked(...args);}finally{fs.rmSync(lock,{recursive:true,force:true});}
}
module.exports = {createAuthority, prepareProduct, issue};
