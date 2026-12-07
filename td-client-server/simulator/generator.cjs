'use strict';
const {randomInt, randomUUID} = require('node:crypto');
const scenarios = [
  ['Workbench','Correct VAT rounding in invoice output',[['PROG','ZFI_INVOICE_PRINT'],['CLAS','ZCL_FI_TAX_CALC']]],
  ['Workbench','Add purchase-order approval validation',[['CLAS','ZCL_MM_PO_APPROVAL'],['FUGR','ZMM_PO_CHECK']]],
  ['Workbench','Extend customer account reconciliation report',[['PROG','ZFI_AR_RECON'],['DTEL','ZFI_RECON_STATUS']]],
  ['Workbench','Add warehouse picking audit fields',[['TABL','ZWM_PICK_AUDIT'],['DOMA','ZWM_PICK_STATE']]],
  ['Workbench','Correct delivery quantity conversion',[['CLAS','ZCL_SD_QUANTITY'],['PROG','ZSD_DELIVERY_AUDIT']]],
  ['Customizing','Maintain sales-area pricing procedure settings',[['TABU','ZSD_PRICE_CFG']]],
  ['Customizing','Update plant purchasing approval thresholds',[['TABU','ZMM_APPROVAL_CFG']]],
  ['Customizing','Maintain company-code payment validation rules',[['TABU','ZFI_PAY_RULES']]],
  ['Customizing','Change shipping-point determination defaults',[['TABU','ZSD_SHIP_CFG']]],
  ['Workbench','Add transport audit application message texts',[['MSAG','ZTD_AUDIT'],['CLAS','ZCL_TD_AUDIT']]]
];
function generate({sid,existing=[],users=[],count=randomInt(8,16),now=Date.now()}={}) {
  if(!/^[A-Z][A-Z0-9]{2}$/.test(sid)||!Number.isInteger(count)||count<1||count>100)throw new Error('Choose a three-character SID and 1–100 transports.');
  const used=new Set(existing.flatMap(r=>[r.id,...(r.tasks||[]).map(t=>t.id)]));
  if(used.size+count*4>100000)throw new Error('This simulator SID has exhausted its request-number range. Preserve the audit and create another simulator SID.');
  const number=()=>{let id;do{id=sid+'K'+randomInt(900000,1000000)}while(used.has(id));used.add(id);return id;};
  const people=users.filter(u=>u.enabled!==false&&u.authType!=='email');
  const pick=()=>people.length?people[randomInt(people.length)].id:null;
  const batch=randomUUID(),records=[];
  for(let i=0;i<count;i++) {
    const [type,description,objects]=scenarios[randomInt(scenarios.length)];
    const released=i<3||(i!==3&&randomInt(100)<70);
    const createdAt=new Date(now-randomInt(1,31)*86400000-randomInt(0,86400000)).toISOString();
    const owner=pick();
    const tasks=Array.from({length:randomInt(1,4)},()=>({id:number(),creatorId:owner,status:released?'Released':randomInt(100)<50?'Released':'Modifiable',
      description:type==='Workbench'?'Development and correction task':'Customizing task'}));
    const record={id:number(),batch,sourceSid:sid,type,description,creatorId:owner,requesterId:pick(),createdAt,
      status:released?'Released':'Modifiable',releasedAt:released?new Date(now-randomInt(1,24)*3600000).toISOString():null,
      sourceClient:'100',targetLayer:type==='Workbench'?'ZDEV':null,tasks,
      objects:objects.map(([objectType,name])=>({programId:'R3TR',objectType,name,...(objectType==='TABU'?{keys:['MANDT=100','CONFIG_GROUP='+randomInt(1,10)]}:{package:'Z'+name.slice(1,3)+'_APPLICATION'})})),
      dependencies:[],simulationReturnCode:i<3?[0,4,8][i]:[0,0,0,0,4,8][randomInt(6)]};
    for(const object of record.objects) {
      object.simulatedPayload={simulationOnly:true,version:batch,change:description};
      if(object.objectType==='PROG')object.simulatedPayload.source='REPORT '+object.name.toLowerCase()+'.\nWRITE: / \'Transport Desk simulation payload\'.';
      else if(object.objectType==='TABU')object.simulatedPayload.rows=[{client:'100',configurationGroup:object.keys[1],value:randomInt(1,1000)}];
      else object.simulatedPayload.definition={name:object.name,type:object.objectType,description};
    }
    if(i>2&&randomInt(100)<25)record.dependencies=[records[randomInt(i)].id];
    records.push(record);
  }
  return records;
}
module.exports={generate};
