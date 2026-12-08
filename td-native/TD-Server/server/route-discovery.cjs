'use strict';
const {createHash}=require('node:crypto');
const sid=/^[A-Z][A-Z0-9]{2}$/,client=/^\d{3}$/;
const fail=m=>Object.assign(Error(m),{status:409});
function candidates(discovery){
 const i=discovery.routeInventory,systems=new Set(discovery.systems),out=new Map();
 const add=(from,sourceClient,target,layer)=>{
  if(!systems.has(from)||!sid.test(from))return;
  const members=i.groups.filter(g=>g.TARG_GROUP===target);
  const targets=members.length?members.map(g=>[g.TARSYSTEM,g.TARCLIENT]):[[target,'']];
  for(const [to,targetClient] of targets){
   if(!systems.has(to)||!sid.test(to)||from===to||sourceClient&&!client.test(sourceClient)||targetClient&&!client.test(targetClient))continue;
   const key=[from,sourceClient,to,targetClient].join('|');
   if(!out.has(key))out.set(key,{key,from,sourceClient,to,targetClient,layers:[]});
   if(layer&&!out.get(key).layers.includes(layer))out.get(key).layers.push(layer);
  }
 };
 for(const row of i.consolidation)add(row.INTSYS,'',row.CONSYS,row.TRANSLAYER);
 for(const row of i.delivery)add(row.FROMSYSTEM,row.FROMCLIENT,row.TOSYSTEM,'');
 return [...out.values()].sort((a,b)=>a.key.localeCompare(b.key));
}
function landscape(discovery,mappings,entry,entryClient){
 const available=new Map(candidates(discovery).map(x=>[x.key,x]));
 if(!Array.isArray(mappings)||!mappings.length)throw fail('Confirm at least one discovered transport route and its clients.');
 const routes=[],ids=new Set(),systems=new Set([entry+'/'+entryClient]);
 for(const m of mappings){
  const c=available.get(m.key);
  if(!c||typeof m.sourceClient!=='string'||typeof m.targetClient!=='string'||!client.test(m.sourceClient)||!client.test(m.targetClient)||c.sourceClient&&m.sourceClient!==c.sourceClient||c.targetClient&&m.targetClient!==c.targetClient||typeof m.isProduction!=='boolean'||m.allowReturn!==undefined&&typeof m.allowReturn!=='boolean')throw fail('A saved route is no longer valid in the active SAP configuration.');
  const from=c.from+'/'+m.sourceClient,to=c.to+'/'+m.targetClient;
  const id='route-'+createHash('sha256').update(from+'>'+to).digest('hex').slice(0,20);
  if(ids.has(id))throw fail('Duplicate route mapping.');
  ids.add(id);systems.add(from);systems.add(to);
  routes.push({id,from,to,isProduction:m.isProduction,approvers:['Transport Approver'],layers:c.layers});
  if(m.allowReturn===true){
   const reverseId='route-'+createHash('sha256').update(to+'>'+from+':force').digest('hex').slice(0,20);
   if(ids.has(reverseId))throw fail('Duplicate forced return route.');
   ids.add(reverseId);routes.push({id:reverseId,from:to,to:from,isProduction:true,forceOnly:true,approvers:['Transport Approver'],layers:[]});
  }
 }
 return {entry,systems:[...systems].sort(),routes:routes.sort((a,b)=>a.id.localeCompare(b.id))};
}
module.exports={candidates,landscape};
