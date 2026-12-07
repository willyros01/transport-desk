'use strict';
const assert=require('node:assert/strict');
const {candidates,landscape}=require('../server/route-discovery.cjs');
const discovery={systems:['ABC','XYZ','RST'],routeInventory:{version:'0001',
 consolidation:[{INTSYS:'ABC',CONSYS:'/QA',TRANSLAYER:'ZDEV'}],
 delivery:[{FROMSYSTEM:'XYZ',FROMCLIENT:'200',TOSYSTEM:'RST'}],
 groups:[{TARG_GROUP:'/QA',TARSYSTEM:'XYZ',TARCLIENT:'200'}]}};
const c=candidates(discovery);assert.equal(c.length,2);
const mappings=c.map(r=>({key:r.key,sourceClient:r.sourceClient||'100',targetClient:r.targetClient||'300',isProduction:r.to==='RST'}));
const result=landscape(discovery,mappings,'ABC','100');
assert.deepEqual(result.systems,['ABC/100','RST/300','XYZ/200']);
assert.equal(result.routes.find(r=>r.to==='RST/300').isProduction,true);
assert.throws(()=>landscape(discovery,[{...mappings[0],targetClient:'999'}],'ABC','100'),/no longer valid/);
assert.throws(()=>landscape(discovery,[{...mappings[0],key:'fake'}],'ABC','100'),/no longer valid/);
assert.throws(()=>landscape(discovery,[mappings[0],mappings[0]],'ABC','100'),/Duplicate/);
console.log('route discovery maps arbitrary SIDs and client groups; rejects invalid and duplicate routes');
