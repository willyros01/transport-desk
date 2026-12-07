'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {archive,customerExclude}=require('../../td-owner-tools/archive.cjs'),{registrationMatches,buildPlan}=require('../service-manager.cjs');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-distribution-'));
try{
 const source=path.join(root,'product');fs.mkdirSync(source);fs.mkdirSync(path.join(source,'nested'));fs.mkdirSync(path.join(source,'data'));fs.writeFileSync(path.join(source,'data/private.json'),'must not ship');fs.writeFileSync(path.join(source,'private.key'),'must not ship');fs.writeFileSync(path.join(source,'nested/test.txt'),'ASCII and Unicode: café');fs.writeFileSync(path.join(source,'start'),'#!/bin/sh\nexit 0\n',{mode:0o755});
 const zip=path.join(root,'customer.zip');assert.equal(archive(source,zip,{exclude:customerExclude}).count,2);
 assert.throws(()=>archive(source,path.join(source,'nested/archive.zip')),/outside/);
 execFileSync('python3',['-c',"import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.read('TD-Client-Server/nested/test.txt').decode().endswith('café'); assert z.getinfo('TD-Client-Server/start').external_attr >> 16 & 0o777 == 0o755; assert all('private' not in n for n in z.namelist())",zip]);
 if(process.platform!=='win32')assert.equal(fs.statSync(zip).mode&0o777,0o644);
 for(const platform of ['linux','darwin']){const plan=buildPlan({platform,root:path.join(os.homedir(),'TD test')});assert(registrationMatches(plan,plan.contents));assert(!registrationMatches({...plan,root:plan.root+'other'},plan.contents));}
 console.log('PASS distribution ZIP CRC/readback, Unicode, executable/readable permissions, private-data/key exclusions, output-path guard and service ownership matching.');
}finally{fs.rmSync(root,{recursive:true,force:true});}
