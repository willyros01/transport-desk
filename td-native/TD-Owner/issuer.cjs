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
 // Only passphrase-protected PKCS#8 keys are accepted. OpenSSL error codes
 // differ across releases and may report padding, ASN.1 or decoder failures.
 if (!/^-----BEGIN ENCRYPTED PRIVATE KEY-----[\s\S]+-----END ENCRYPTED PRIVATE KEY-----\s*$/.test(encryptedKey.toString('utf8'))) {
   throw new Error('The existing Owner private key is damaged or not passphrase-protected. Restore a verified Owner backup.');
 }
 let key;
 try {
   key = crypto.createPrivateKey({key: encryptedKey, format: 'pem', passphrase});
 } catch {
   throw new Error('Could not unlock the existing Owner key. Enter the passphrase used when that key was created, including any spaces. If the passphrase is correct, restore a verified Owner backup.');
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
// ---- 0.5.7.6 Owner authority backup and restore ----------------------------------------------
// The official TD Owner authority trusted by the current TD Server builds (public information:
// TD-Server/server/license-public.json). Used only to warn before a new authority is created.
const OFFICIAL_KEY_ID = 'a97f6f318c47da498d25bc54';
const OWNER_FORMAT = 'TD-owner-backup-1';
const recordName = name => name === 'owner-private.pem' || name === 'owner-public.json' || name === 'issued-keys.json' || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/.test(name);
function ownerKey(password, salt) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw new Error('Use an Owner backup password of 12–256 characters.');
  return crypto.scryptSync(password, salt, 32, {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
}
function publicInfo(text) {
  let info; try { info = JSON.parse(text); } catch { throw new Error('The public authority file is damaged.'); }
  let key; try { key = crypto.createPublicKey(info.publicKey); } catch { throw new Error('The public authority file is damaged.'); }
  const pem = key.export({format: 'pem', type: 'spki'});
  if (key.asymmetricKeyType !== 'ed25519' || crypto.createHash('sha256').update(pem).digest('hex').slice(0, 24) !== info.keyId) throw new Error('The public authority does not match its key ID.');
  return info;
}
function authorityStatus(store) {
  const initialized = fs.existsSync(path.join(store, 'owner-private.pem'));
  if (!initialized) return {initialized: false, officialKeyId: OFFICIAL_KEY_ID};
  let keyId = null; try { keyId = publicInfo(fs.readFileSync(path.join(store, 'owner-public.json'), 'utf8')).keyId; } catch {}
  const issued = fs.readdirSync(store).filter(n => recordName(n) && n.endsWith('.json') && !['owner-public.json', 'issued-keys.json'].includes(n)).length;
  return {initialized: true, keyId, official: keyId === OFFICIAL_KEY_ID, officialKeyId: OFFICIAL_KEY_ID, issued};
}
/** One file: the private key exactly as stored (still encrypted with the owner passphrase), the public key and every issued-licence record, encrypted again with a separate backup password. */
function backupAuthority(store, password) {
  const status = authorityStatus(store);
  if (!status.initialized) throw new Error('There is no owner authority on this computer to back up.');
  if (!status.keyId) throw new Error('The public authority file is damaged. Nothing was saved.');
  const pem = fs.readFileSync(path.join(store, 'owner-private.pem'), 'utf8');
  if (!pem.includes('BEGIN ENCRYPTED PRIVATE KEY')) throw new Error('The owner private key is not protected by a passphrase. Nothing was saved.');
  const files = {};
  for (const name of fs.readdirSync(store).sort()) {
    const file = path.join(store, name);
    if (recordName(name) && fs.lstatSync(file).isFile()) files[name] = fs.readFileSync(file).toString('base64');
  }
  const payload = Buffer.from(JSON.stringify({version: '0.5.7.8', createdAt: new Date().toISOString(), keyId: status.keyId, issued: status.issued, files}));
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', ownerKey(password, salt), iv);
  cipher.setAAD(Buffer.from(OWNER_FORMAT));
  const data = Buffer.concat([cipher.update(payload), cipher.final()]);
  return {archive: JSON.stringify({format: OWNER_FORMAT, keyId: status.keyId, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64')}), keyId: status.keyId, issued: status.issued};
}
function readOwnerBackup(archive, password) {
  if (typeof archive !== 'string' || archive.length > 50 * 1024 * 1024) throw new Error('Choose a valid TD Owner backup file (.tdowner).');
  let a; try { a = JSON.parse(archive); } catch { throw new Error('This is not a TD Owner backup file (.tdowner).'); }
  if (a?.format !== OWNER_FORMAT) throw new Error(['TD-backup-1', 'TD-backup-2'].includes(a?.format) ? 'This is a TD Server backup. Use Full Restore in TD Server for it.' : 'This is not a TD Owner backup file (.tdowner).');
  let p;
  try {
    const salt = Buffer.from(a.salt, 'base64'), iv = Buffer.from(a.iv, 'base64'), tag = Buffer.from(a.tag, 'base64');
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new Error();
    const key = ownerKey(password, salt), c = crypto.createDecipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(OWNER_FORMAT)); c.setAuthTag(tag);
    p = JSON.parse(Buffer.concat([c.update(Buffer.from(a.data, 'base64')), c.final()]));
  } catch (error) { if (/12–256/.test(error.message)) throw error; throw new Error('The Owner backup password is incorrect, or the file is damaged.'); }
  if (!p || typeof p.files !== 'object' || !p.files['owner-private.pem'] || !p.files['owner-public.json']) throw new Error('The Owner backup is incomplete.');
  for (const name of Object.keys(p.files)) if (!recordName(name) || typeof p.files[name] !== 'string') throw new Error('The Owner backup contains an unexpected record.');
  const files = Object.fromEntries(Object.entries(p.files).map(([n, v]) => [n, Buffer.from(v, 'base64')]));
  const info = publicInfo(files['owner-public.json'].toString('utf8'));
  if (info.keyId !== p.keyId) throw new Error('The Owner backup is damaged.');
  const pem = files['owner-private.pem'].toString('utf8');
  if (!pem.includes('BEGIN ENCRYPTED PRIVATE KEY')) throw new Error('The Owner backup does not hold a passphrase-protected key.');
  for (const [name, value] of Object.entries(files)) if (name.endsWith('.json') && name !== 'owner-public.json') { try { JSON.parse(value); } catch { throw new Error('The Owner backup is damaged.'); } }
  return {keyId: info.keyId, files};
}
/** Restore onto an empty Owner, or add missing licence records to the same authority. Never replaces a different authority. */
function restoreAuthority(store, archive, password) {
  const {keyId, files} = readOwnerBackup(archive, password);
  const current = authorityStatus(store);
  if (current.initialized && current.keyId !== keyId) throw new Error('This computer already has a different owner authority (key ID ' + (current.keyId || 'unreadable') + '). Nothing was changed.');
  if (!current.initialized) {
    // Written to a new folder first, then moved into place in one step.
    const parent = path.dirname(store), staging = path.join(parent, '.transportdesk-owner.restore-' + crypto.randomUUID());
    fs.mkdirSync(parent, {recursive: true});
    fs.mkdirSync(staging, {mode: 0o700});
    try {
      for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(staging, name), value, {flag: 'wx', mode: 0o600});
      if (fs.existsSync(store)) {
        // An empty or partial store (no private key): keep its other files, never overwrite them.
        for (const name of fs.readdirSync(store)) if (!files[name] && name !== '.issuer.lock') fs.renameSync(path.join(store, name), path.join(staging, name));
        fs.rmSync(store, {recursive: true, force: true});
      }
      fs.renameSync(staging, store);
    } finally { fs.rmSync(staging, {recursive: true, force: true}); }
    return {...authorityStatus(store), restored: true, added: Object.keys(files).length};
  }
  let added = 0;
  for (const [name, value] of Object.entries(files)) {
    const file = path.join(store, name);
    if (fs.existsSync(file)) continue;
    fs.writeFileSync(file, value, {flag: 'wx', mode: 0o600}); added++;
  }
  return {...authorityStatus(store), restored: true, added};
}
module.exports = {createAuthority, prepareProduct, issue, authorityStatus, backupAuthority, restoreAuthority, readOwnerBackup, OFFICIAL_KEY_ID};
