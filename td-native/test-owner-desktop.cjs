const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'td-owner-test-'));
try{
 const home=path.join(tmp,'home'),app=path.join(tmp,'payload'),product=path.join(tmp,'product');
 fs.mkdirSync(home);fs.mkdirSync(path.join(app,'application'),{recursive:true});fs.mkdirSync(path.join(product,'server'),{recursive:true});
 fs.writeFileSync(path.join(product,'server','server.cjs'),'');fs.writeFileSync(path.join(app,'COMPONENT'),'owner');
 fs.copyFileSync('desktop/control.cjs',path.join(app,'control.cjs'));fs.copyFileSync('TD-Owner/issuer.cjs',path.join(app,'application','issuer.cjs'));
 const invoke=(action,input={})=>JSON.parse(execFileSync(process.execPath,[path.join(app,'control.cjs'),action],{input:JSON.stringify(input),env:{...process.env,HOME:home,USERPROFILE:home},encoding:'utf8'}));
 assert.equal(invoke('owner-status').initialized,false);
 const passphrase='test-only-very-long-password';
 assert(invoke('owner-create',{product,passphrase,confirm:passphrase}).keyId);
 assert.equal(invoke('owner-status').initialized,true);
 const request='TDR1.'+Buffer.from(JSON.stringify({product:'TD',version:1,installation:'a'.repeat(64)})).toString('base64url');
 const result=invoke('owner-issue',{request,passphrase,organization:'Test',days:0});
 assert(result.key.startsWith('TD1.'));
 assert(fs.existsSync(result.keyFile));
 assert.equal(JSON.parse(fs.readFileSync(path.join(product,'server','license-public.json'))).authorities.length,1);
 console.log('PASS desktop owner bridge: status, create authority, public preparation, sign installation key');
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
