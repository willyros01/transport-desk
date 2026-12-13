'use strict';
const {createHash}=require('node:crypto');
const vault=require('./vault.cjs');
const {error}=require('./model.cjs');
function settings(){
 const saved=vault.open().identityProvider;
 const managed=Boolean(process.env.TD_OIDC_ISSUER||process.env.TD_OIDC_CLIENT_ID||process.env.TD_OIDC_CLIENT_SECRET);
  const cfg=managed?{type:process.env.TD_DIRECTORY_PROVIDER==='entra'?'entra':'oidc',issuer:process.env.TD_OIDC_ISSUER||'',clientId:process.env.TD_OIDC_CLIENT_ID||'',clientSecret:process.env.TD_OIDC_CLIENT_SECRET||'',tenant:process.env.TD_DIRECTORY_TENANT_ID||'',directoryClientId:process.env.TD_DIRECTORY_CLIENT_ID||'',directoryClientSecret:process.env.TD_DIRECTORY_CLIENT_SECRET||'',prdAcr:process.env.TD_OIDC_PRD_ACR||''}:saved||{type:'none'};
 return {...cfg,managed,configured:cfg.type!=='none'&&Boolean(cfg.issuer&&cfg.clientId&&cfg.clientSecret),
  revision:createHash('sha256').update(JSON.stringify(cfg)).digest('hex')};
}
function publicSettings(){const s=settings();return {type:s.type,issuer:s.issuer||'',clientId:s.clientId||'',tenant:s.tenant||'',directoryClientId:s.directoryClientId||'',prdAcr:s.prdAcr||'',hasClientSecret:Boolean(s.clientSecret),hasDirectoryClientSecret:Boolean(s.directoryClientSecret),managed:s.managed,configured:s.configured};}
async function save(input){
 const current=settings();if(current.managed)throw error(409,'Company sign-in is managed by the worker environment.');
 if(!['none','oidc','entra'].includes(input.type))throw error(400,'Choose no SSO, OpenID Connect or Microsoft Entra.');
 const clean=k=>typeof input[k]==='string'?input[k].trim():'';
 if(input.type==='none'){const value=vault.open();delete value.identityProvider;vault.save(value);return publicSettings();}
 const tenant=clean('tenant');
 if(input.type==='entra'&&!/^[a-f0-9-]{36}$/i.test(tenant))throw error(400,'Enter the Microsoft Entra tenant ID.');
 const issuer=input.type==='entra'?'https://login.microsoftonline.com/'+tenant+'/v2.0':clean('issuer');
 let url;try{url=new URL(issuer)}catch{throw error(400,'Enter the HTTPS OpenID Connect issuer URL.');}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw error(400,'The issuer must be a plain HTTPS issuer URL.');
 const clientId=clean('clientId');
 const clientSecret=clean('clientSecret')||(current.issuer===issuer&&current.clientId===clientId?current.clientSecret:'');
 if(!clientId||clientId.length>250||!clientSecret||clientSecret.length>2048)throw error(400,'Enter a client ID and client secret. Blank retains a secret only for the same application.');
 const directoryClientId=clean('directoryClientId');
 const directoryClientSecret=clean('directoryClientSecret')||(current.tenant===tenant&&current.directoryClientId===directoryClientId?current.directoryClientSecret:'');
 if(Boolean(directoryClientId)!==Boolean(directoryClientSecret))throw error(400,'Enter both directory application values, or leave both blank and verify pending users through SSO.');
 try{const oidc=await import('openid-client');await oidc.discovery(new URL(issuer),clientId,clientSecret,undefined,{timeout:4});}
 catch{throw error(502,'The issuer discovery document could not be verified over HTTPS. Check the issuer, network and certificate trust. No SSO changes were saved.');}
 const prdAcr=clean('prdAcr');if(prdAcr.length>250||/[\x00-\x1f]/.test(prdAcr))throw error(400,'Enter the provider-approved MFA assurance value.');
 const value=vault.open();value.identityProvider={type:input.type,issuer,clientId,clientSecret,tenant,directoryClientId,directoryClientSecret,prdAcr};vault.save(value);return publicSettings();
}
module.exports={settings,publicSettings,save};
