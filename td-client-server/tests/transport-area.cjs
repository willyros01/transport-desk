'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'td-shared-area-'));
process.env.TD_SIM_ROOT=path.join(directory,'domain');fs.mkdirSync(process.env.TD_SIM_ROOT,{mode:0o700});
const area=require('../simulator/transport-area.cjs');
try{
 const existing=path.join(directory,'existing-sap');fs.mkdirSync(existing,{mode:0o750});fs.writeFileSync(path.join(existing,'KEEP.txt'),'must remain unchanged');
 process.env.TD_SIM_TRANS_DIR=existing;
 const config={domain:'TD_SIMULATION',systems:{}};
 assert.throws(()=>area.initialize(config),/unmarked, non-empty/);assert.equal(fs.statSync(existing).mode&0o777,0o750);assert.equal(fs.readFileSync(path.join(existing,'KEEP.txt'),'utf8'),'must remain unchanged');
 const shared=path.join(directory,'shared-trans');process.env.TD_SIM_TRANS_DIR=shared;
 const initialized=area.initialize(config);require('../simulator/common.cjs').write(path.join(process.env.TD_SIM_ROOT,'domain.json'),initialized);
 area.registerSystem({sid:'DEV'},{systems:{DEV:{sid:'DEV',role:'DEV'}}});
 assert.equal(area.area(),shared);assert.equal(area.readParameters().delay,2200);
 const profile=path.join(shared,'bin','TP_DOMAIN_TD_SIMULATION.PFL');fs.writeFileSync(profile,fs.readFileSync(profile,'utf8').replace('SIM_IMPORT_DELAY_MS=2200','SIM_IMPORT_DELAY_MS=750'));
 area.registerSystem({sid:'DEV'},{systems:{DEV:{sid:'DEV',role:'DEV'}}});assert.equal(area.readParameters().delay,750);
 process.env.TD_SIM_TRANS_DIR=path.join(directory,'different-trans');assert.throws(()=>area.area(),/same transport directory/);
 console.log('PASS configurable shared transport directory, retained profile settings and preservation of existing unmarked SAP directories and permissions.');
}finally{fs.rmSync(directory,{recursive:true,force:true});}
