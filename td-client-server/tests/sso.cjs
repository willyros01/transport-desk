'use strict';
const assert=require('node:assert/strict'),https=require('node:https'),fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto');
module.exports=async({admin,ca,runtime})=>{
 const issuer='https://localhost:19743',clientId='td-oidc-fixture',clientSecret='oidc-fixture-client-secret';
 const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 const jwk={...publicKey.export({format:'jwk'}),kid:'fixture-key',alg:'RS256',use:'sig'};
 const codes=new Map();let emailVerified=false,tamper=false;
 const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value))};
 const provider=https.createServer({key:fs.readFileSync(path.join(runtime,'tls/server.key')),cert:fs.readFileSync(path.join(runtime,'tls/server.crt'))},async(req,res)=>{
  const url=new URL(req.url,issuer);
  if(url.pathname==='/.well-known/openid-configuration')return json(res,200,{issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',response_types_supported:['code'],subject_types_supported:['public'],id_token_signing_alg_values_supported:['RS256'],token_endpoint_auth_methods_supported:['client_secret_post','client_secret_basic'],code_challenge_methods_supported:['S256']});
  if(url.pathname==='/jwks')return json(res,200,{keys:[jwk]});
  if(url.pathname==='/authorize'){
   const code=crypto.randomUUID();codes.set(code,Object.fromEntries(url.searchParams));const callback=new URL(url.searchParams.get('redirect_uri'));callback.searchParams.set('state',url.searchParams.get('state'));callback.searchParams.set('code',code);res.writeHead(302,{Location:callback.href}).end();return;
  }
  if(url.pathname==='/token'){
   const parts=[];for await(const part of req)parts.push(part);const form=new URLSearchParams(Buffer.concat(parts).toString());const flow=codes.get(form.get('code'));codes.delete(form.get('code'));
   const supplied=req.headers.authorization?.startsWith('Basic ')?Buffer.from(req.headers.authorization.slice(6),'base64').toString().split(':')[1]:form.get('client_secret');
   if(!flow||supplied!==clientSecret||flow.client_id!==clientId||crypto.createHash('sha256').update(form.get('code_verifier')||'').digest('base64url')!==flow.code_challenge)return json(res,400,{error:'invalid_grant'});
   const body={iss:issuer,aud:clientId,sub:'fixture-company-uid-001',nonce:flow.nonce,email:'person@company.test',email_verified:emailVerified,name:'Verified Company Person',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+300};
   const encoded=[{alg:'RS256',kid:'fixture-key'},body].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');let signature=crypto.sign('RSA-SHA256',Buffer.from(encoded),privateKey).toString('base64url');if(tamper)signature=(signature[0]==='A'?'B':'A')+signature.slice(1);
   return json(res,200,{access_token:'fixture-token',token_type:'Bearer',expires_in:300,id_token:encoded+'.'+signature});
  }
  json(res,404,{error:'not_found'});
 });
 await new Promise(resolve=>provider.listen(19743,'127.0.0.1',resolve));
 function browser(){const jar=new Map();return async(url,method='GET',body)=>new Promise((resolve,reject)=>{
  const target=new URL(url,'https://localhost:18765');assert(['https://localhost:18765',issuer].includes(target.origin));
  const req=https.request(target,{ca,method,headers:{Cookie:[...jar].map(([k,v])=>k+'='+v).join('; '),...(body?{Origin:'https://localhost:18765','Content-Type':'application/json'}:{})}},res=>{
   if(target.origin==='https://localhost:18765')for(const value of res.headers['set-cookie']||[]){const [k,...v]=value.split(';')[0].split('=');jar.set(k,v.join('='))}
   const parts=[];res.on('data',b=>parts.push(b));res.on('end',()=>{let data;try{data=JSON.parse(Buffer.concat(parts))}catch{}resolve({status:res.statusCode,location:res.headers.location,data})});
  });req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });}
 async function signIn(b){const begin=await b('/auth/login');assert.equal(begin.status,302);const auth=await b(begin.location);assert.equal(auth.status,302);return b(auth.location);}
 try{
  await admin('/api/admin/sso-setup',{type:'oidc',issuer,clientId,clientSecret});
  const user=await admin('/api/admin/users',{id:'company_person',name:'Pending company person',email:'person@company.test',login:'person@company.test',authType:'sso',enabled:true,admin:false,permissions:{'dev-qa':['request']}});
  assert.equal(user.enabled,false);assert.equal(user.verification,'pending-sso');
  let b=browser();await signIn(b);assert.equal((await b('/api/session')).data.user,null);
  assert.equal((await admin('/api/admin')).users.find(u=>u.id==='company_person').enabled,false);
  emailVerified=true;tamper=true;b=browser();assert.equal((await signIn(b)).status,401);assert.equal((await b('/api/session')).data.user,null);
  tamper=false;b=browser();assert.equal((await signIn(b)).status,303);const session=(await b('/api/session')).data;assert.equal(session.user.id,'company_person');assert.equal(session.user.authType,'sso');
  const verified=(await admin('/api/admin')).users.find(u=>u.id==='company_person');assert.equal(verified.verification,'sso-verified');assert.equal(verified.subject,'fixture-company-uid-001');assert(verified.enabled);
  const local=browser();assert.equal((await local('/auth/local','POST',{user:'company_person',password:'A long secret phrase 42!'})).status,401);
  await new Promise(resolve=>provider.close(resolve));
  const silent=await browser()('/auth/silent');assert.equal(silent.status,303);assert(silent.location.includes('sso=interaction'));
  assert.equal((await local('/auth/local','POST',{user:'operator',password:'A long secret phrase 42!'})).status,200);
  await admin('/api/admin/sso-setup',{type:'none'});assert.equal((await b('/api/session')).data.user,null);
  console.log('PASS signed OIDC/PKCE flow, pending-user verification, bad-signature rejection, SSO/local separation, provider-outage local sign-in and SSO-session revocation.');
 }finally{provider.closeAllConnections();await new Promise(resolve=>provider.close(()=>resolve()));}
};
