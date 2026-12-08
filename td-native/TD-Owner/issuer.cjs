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
  existing.authorities = [...(existing.authorities || []).filter(a => a.keyId !== authority.keyId), authority];
  fs.writeFileSync(destination, JSON.stringify(existing, null, 2), {mode: 0o644});
  return destination;
}
function issueUnlocked(store, passphrase, requestCode, issuedTo, days = 0) {
  if (!Number.isInteger(days) || days < 0 || days > 3650 || typeof issuedTo !== 'string' || !issuedTo.trim() || issuedTo.length > 160) throw new Error('Enter an organization name and optional validity of 1–3650 days, or 0 for no expiry.');
  if (typeof requestCode !== 'string' || !requestCode.startsWith('TDR1.') || requestCode.length > 1000) throw new Error('Paste the installation request code from TD.');
  const request = JSON.parse(Buffer.from(requestCode.slice(5), 'base64url'));
  if (request.product !== 'TD' || request.version !== 1 || !/^[a-f0-9]{64}$/.test(request.installation)) throw new Error('Invalid TD installation request.');
  const publicInfo = JSON.parse(fs.readFileSync(path.join(store, 'owner-public.json')));
  const ledgerFile = path.join(store, 'issued-keys.json');
  const ledger = fs.existsSync(ledgerFile) ? JSON.parse(fs.readFileSync(ledgerFile)) : [];
  if (ledger.some(record => record.installation === request.installation)) throw new Error('A one-time key has already been issued for this installation request. Generate a new installation request for a genuinely new installation.');
  const key = crypto.createPrivateKey({key: fs.readFileSync(path.join(store, 'owner-private.pem')), format: 'pem', passphrase});
  const payload = {...request, keyId: publicInfo.keyId, licenseId: crypto.randomUUID(), singleUse: true,
    issuedTo: issuedTo.trim(), notBefore: new Date(Date.now() - 60000).toISOString(), issuedAt: new Date().toISOString(),
    expiresAt: days === 0 ? null : new Date(Date.now() + days * 86400000).toISOString()};
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signedKey = 'TD1.' + body + '.' + crypto.sign(null, Buffer.from('TD1.' + body), key).toString('base64url');
  const keyFile = path.join(store, payload.licenseId + '.txt');
  fs.writeFileSync(keyFile, signedKey + '\n', {flag: 'wx', mode: 0o600});
  ledger.push({...payload, keyFile});
  const temp = ledgerFile + '.tmp'; fs.writeFileSync(temp, JSON.stringify(ledger, null, 2), {mode: 0o600}); fs.renameSync(temp, ledgerFile);
  return {keyFile, licenseId: payload.licenseId};
}
function issue(...args) {
  const store=args[0], lock=path.join(store,'.issuer.lock');
  try { fs.mkdirSync(lock,{mode:0o700}); }
  catch(failure) { if(failure.code==='EEXIST')throw new Error('Another owner issuance is active, or its lock needs recovery. No additional key was issued.');throw failure; }
  try{return issueUnlocked(...args);}finally{fs.rmSync(lock,{recursive:true,force:true});}
}
async function main() {
  const rl = readline.createInterface({input: process.stdin, output: process.stdout});
  try {
    console.log('Transport Desk OWNER key generator. Keep this folder and private key to yourself.');
    console.log('1. Initialize owner key and prepare a product folder\n2. Issue one-time installation key\n3. Prepare another product folder with the existing public key\n4. Create a customer ZIP using the existing public authority');
    const recommended=fs.existsSync(path.join(defaultStore,'owner-private.pem'))?'2':'1';
    const option = (await rl.question('Choose 1, 2, 3 or 4 ['+recommended+']: ')).trim()||recommended;
    const store = path.resolve((await rl.question('Private owner key-store directory [ '+defaultStore+' ]: ')).trim()||defaultStore);
    if (option === '3'||option === '4') {
      const product=path.resolve((await rl.question('Product folder [ '+defaultProduct+' ]: ')).trim()||defaultProduct);
      prepareProduct(store,product);
      if(option==='4'){const destination=path.resolve((await rl.question('Customer ZIP path [ '+path.join(os.homedir(),'TD-Client-Server.zip')+' ]: ')).trim()||path.join(os.homedir(),'TD-Client-Server.zip'));const zip=require('./archive.cjs');console.log(zip.archive(product,destination,{exclude:zip.customerExclude}));}
      else console.log('Public authority installed in '+product);return;
    }
    // Password is read in raw mode without echo on interactive terminals.
    rl.close();
    const passphrase = await hidden('Owner passphrase: ');
    if (option === '1' && passphrase !== await hidden('Confirm owner passphrase: ')) throw new Error('Passphrases did not match. No owner key was created.');
    const input = readline.createInterface({input: process.stdin, output: process.stdout});
    try {
      if (option === '1') {
        const product = path.resolve((await input.question('Product folder [ '+defaultProduct+' ]: ')).trim()||defaultProduct);
        console.log('Public verification key installed. Owner authority ' + createAuthority(store, product, passphrase));
        console.log('Distribute only the product folder. Never distribute the owner-tools folder or key store.');
      } else if (option === '2') {
        const request = await input.question('Installation request code: '), name = await input.question('Organization/licensee: ');
        const days = Number(await input.question('Optional validity in days (0 = no expiry): ') || '0');
        console.log('One-time key file: ' + issue(store, passphrase, request, name, days).keyFile);
      } else throw new Error('Choose 1, 2 or 3.');
    } finally { input.close(); }
  } finally { rl.close(); }
}
function hidden(prompt) {
  if (!process.stdin.isTTY) return Promise.reject(new Error('Run the owner generator in an interactive terminal so the passphrase is not echoed.'));
  process.stdout.write(prompt);
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    const done = () => { process.stdin.off('data', receive); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); };
    function receive(chunk) {
      for (const char of chunk) {
        if (char === '\u0003') { done(); reject(new Error('Cancelled.')); return; }
        if (char === '\r' || char === '\n') { done(); resolve(value); return; }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ' && value.length < 1024) value += char;
      }
    }
    process.stdin.on('data', receive);
  });
}
module.exports = {createAuthority, prepareProduct, issue};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
