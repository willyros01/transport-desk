'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {storeRoot,read,write,error}=require('./model.cjs');
// Build-time trust anchor only. Never consult runtime configuration or customer input.
const embedded=require('./license-public.json');
const activationFile=path.join(storeRoot,'activation.json');
function verifySigned(key,type){
 if(typeof key!=='string'||key.length>8000)throw error(400,'Enter a valid owner-issued key.');
 const parts=key.trim().split('.');
 const prefix=type==='license'?'TDL2':'TDA2';
 if(parts.length!==3||parts[0]!==prefix||!parts.slice(1).every(p=>/^[A-Za-z0-9_-]+$/.test(p)))throw error(400,'Invalid key format or key type.');
 let p;try{p=JSON.parse(Buffer.from(parts[1],'base64url'));}catch{throw error(400,'Invalid key format.');}
 const a=embedded.authorities?.find(a=>a.keyId===p?.keyId);
 let valid=false;try{valid=!!a&&crypto.verify(null,Buffer.from(prefix+'.'+parts[1]),a.publicKey,Buffer.from(parts[2],'base64url'));}catch{}
 if(!valid)throw error(403,'Key was not signed by the trusted TD Owner.');
 if(p.product!=='TD'||p.version!==2||p.type!==type||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(p.licenseId||'')||!Number.isFinite(Date.parse(p.notBefore))||Date.parse(p.notBefore)>Date.now()||(p.expiresAt!==null&&(!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)<=Date.now())))throw error(403,'Key is expired, not yet valid, or invalid for this product.');
 if(type==='license'&&(typeof p.issuedTo!=='string'||!p.issuedTo.trim()))throw error(403,'Invalid license organization.');
 if(type==='admin'&&(typeof p.keyId!=='string'||typeof p.adminKeyId!=='string'))throw error(403,'Invalid administrator setup key.');
 return p;
}
function verifyKey(k){return verifySigned(k,'license');}
function status(){let p;try{p=verifyKey(read(activationFile).signedKey);}catch{}
 return {activated:!!p,ownerPrepared:!!embedded.authorities?.length,license:p?{licenseId:p.licenseId,issuedTo:p.issuedTo,expiresAt:p.expiresAt}:null};}
function assertActivated(){if(!status().activated)throw error(423,'Activate Transport Desk with an owner-issued license.');}
let failures=0,blockedUntil=0;
function activate(input){
 if(Date.now()<blockedUntil)throw error(429,'Too many attempts. Try again in one minute.');
 if(status().activated)throw error(409,'License already activated. Continue to administrator setup or sign in.');
 let p;try{p=verifyKey(input.key);}catch(e){if(++failures>=8){failures=0;blockedUntil=Date.now()+60000;}throw e;}
 // Renewal or legacy migration preserves all accounts, configuration and audit data.
 write(activationFile,{signedKey:input.key.trim(),licenseId:p.licenseId,consumedAt:new Date().toISOString()});
 failures=0;return status();
}
// First start: both keys checked together before anything is saved (the administrator key must belong to this licence).
function verifyPair(licenseKey,adminKey){
 if(status().activated)return verifyAdmin(adminKey);
 const license=verifyKey(licenseKey),admin=verifySigned(adminKey,'admin');
 if(admin.licenseId!==license.licenseId)throw error(403,'The administrator setup key does not belong to this licence key.');
 return admin;
}
function verifyAdmin(key){const p=verifySigned(key,'admin');const s=status();if(!s.activated||p.licenseId!==s.license.licenseId)throw error(403,'Administrator key does not match the activated license.');return p;}
module.exports={status,activate,assertActivated,verifyKey,verifyAdmin,verifyPair};
