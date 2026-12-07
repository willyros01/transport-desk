'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),https=require('node:https');
const {spawn,execFileSync}=require('node:child_process');
const {buildPlan}=require('../service-manager.cjs');
const source=path.resolve(__dirname,'..'),root=fs.mkdtempSync(path.join(os.tmpdir(),'td-uninstall-')),product=path.join(root,'product'),runtime=path.join(root,'runtime');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function request(ca,route){return new Promise((resolve,reject)=>{https.get('https://localhost:20765'+route,{ca},res=>{res.resume();res.on('end',()=>resolve(res.statusCode))}).on('error',reject)});}
async function until(fn){for(let i=0;i<100;i++){try{if(await fn())return;}catch{}await sleep(50);}throw new Error('Timed out waiting for component.');}
(async()=>{
 let processHandle;
 try{
  const linux=buildPlan({platform:'linux',root:'/home/worker/TD data',node:'/opt/node/bin/node',user:'worker'});
  assert(linux.contents.includes('User=worker'));assert(linux.contents.includes('--component server'));assert(!linux.contents.includes('User=root'));
  const mac=buildPlan({platform:'darwin',root:'/Users/worker/TD & data',user:'worker'});assert(mac.contents.includes('TD &amp; data'));assert(mac.contents.includes('<key>UserName</key><string>worker</string>'));
  const win=buildPlan({platform:'win32',root:'/worker/td',user:'worker'});assert.equal(win.label,'Cuberoot-TD-Server');
  assert.throws(()=>buildPlan({platform:'linux',root:'/tmp/td',user:'root'}),/non-root/);assert.throws(()=>buildPlan({platform:'linux',root:'/tmp/td\nmalicious',user:'worker'}),/valid absolute/);
  fs.cpSync(source,product,{recursive:true,filter:src=>!src.split(path.sep).includes('node_modules')&&!src.split(path.sep).includes('tests')});
  fs.symlinkSync(path.join(source,'server/node_modules'),path.join(product,'server/node_modules'),'dir');
  fs.symlinkSync(path.join(source,'shared/node_modules'),path.join(product,'shared/node_modules'),'dir');
  const env={...process.env,TD_RUNTIME_DIR:runtime,TD_CLIENT_PORT:'20765',TD_SERVER_PORT:'20766',TD_SERVER_URL:'https://127.0.0.1:20766',TD_RFC_MODE:'mock'};
  execFileSync(process.execPath,[path.join(product,'setup.cjs'),'--host','localhost'],{env,stdio:'pipe'});
  const ca=fs.readFileSync(path.join(runtime,'tls/root.crt'));processHandle=spawn(process.execPath,[path.join(product,'run.cjs')],{env,stdio:'ignore'});
  await until(async()=>await request(ca,'/api/health')===200);
  const processRecord=fs.readFileSync(path.join(runtime,'processes/client.json'),'utf8');
  assert.throws(()=>execFileSync(process.execPath,[path.join(product,'run.cjs')],{env,stdio:'pipe'}),/already running/);
  assert.equal(fs.readFileSync(path.join(runtime,'processes/client.json'),'utf8'),processRecord);assert.equal(await request(ca,'/api/health'),200);
  const uninstall=require(path.join(product,'uninstall-server.cjs'));const plan=uninstall.plan({root:runtime});assert.equal(plan.registration.length,0,'Native service must not exist on test host.');
  const marker=path.join(runtime,'data/retained.json');fs.writeFileSync(marker,'{"audit":"keep"}',{mode:0o600});
  await uninstall.uninstall({root:runtime});assert(!fs.existsSync(path.join(product,'server')));assert(fs.existsSync(marker));assert(fs.existsSync(path.join(product,'client/client.cjs')));
  assert.equal(await request(ca,'/app.js'),200);assert.equal(await request(ca,'/api/health'),502);
  assert.throws(()=>uninstall.safeRuntime(os.homedir()),/Refusing/);
  console.log('PASS native service manifest checks; actual worker stop and server removal; audit retention; client process survives independently. Native Windows/macOS registration is not executed in this Linux test.');
 }finally{if(processHandle){processHandle.kill('SIGTERM');await sleep(1500)}fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
