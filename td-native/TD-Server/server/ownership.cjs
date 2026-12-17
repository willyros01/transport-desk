'use strict';
const fs=require('node:fs'),path=require('node:path');
const {storeRoot,read,write,error}=require('./model.cjs');
const file=path.join(storeRoot,'transport-ownership-exceptions.json');
const normalize=value=>typeof value==='string'?value.trim().toUpperCase():'';
const valid=value=>/^[A-Z0-9_./-]{1,12}$/.test(value);
function exceptions(){return fs.existsSync(file)?read(file):[];}
function match(user,transport,overrides=exceptions()){
 // 0.5.7: the requester's SAP user in the transport's landscape (defaults to the main SAP user).
 if(user&&transport?.landscapeId&&user.landscapeSapUsers)user={...user,sapUserId:require('./access.cjs').sapUserFor(user,transport.landscapeId)};
 if(!user?.enabled||user.authType==='email'||!transport||!valid(normalize(user.sapUserId)))return false;
 const owner=normalize(transport.owner);
 if(!valid(owner))return false;
 const override=overrides.filter(r=>r.transportId===transport.id&&r.sapOwner===owner).at(-1);
 return override&&!override.revoked?override.requesterId===user.id&&override.requesterSapId===normalize(user.sapUserId):owner===normalize(user.sapUserId);
}
function record({transport,requester,actor,reason,revoke=false}){
 if(!actor?.admin||!valid(normalize(transport?.owner))||!reason?.trim()||reason.trim().length>500)throw error(400,'Administrator, confirmed SAP owner and mandatory exception reason required.');
 if(!revoke&&(!requester?.enabled||requester.authType==='email'||!valid(normalize(requester.sapUserId))||!Object.values(requester.permissions||{}).some(v=>v.includes('request'))))throw error(400,'Choose an enabled requester with a mapped SAP user ID.');
 const rows=exceptions(),row={transportId:transport.id,sapOwner:normalize(transport.owner),requesterId:revoke?null:requester.id,requesterSapId:revoke?null:normalize(requester.sapUserId),revoked:revoke,reason:reason.trim(),actorId:actor.id,at:new Date().toISOString()};rows.push(row);write(file,rows);return row;
}
module.exports={normalize,valid,match,record,exceptions};
