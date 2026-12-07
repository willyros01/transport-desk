'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),https=require('node:https');
const {execFileSync,spawn}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-separate-')),source=path.resolve(__dirname,'..'),jobs=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const serverRoot=path.join(root,'server'),clientRoot=path.join(root,'client');
const common={...process.env,TD_PUBLIC_ORIGIN:'https://localhost:21765',TD_CLIENT_PORT:'21765',TD_SERVER_PORT:'21766',TD_SERVER_URL:'https://127.0.0.1:21766',TD_RFC_MODE:'mock'};
const serverProduct=process.env.TD_TEST_SERVER_ROOT||source,clientProduct=process.env.TD_TEST_CLIENT_ROOT||source;
function setup(runtime,args,extra={}){return execFileSync(process.execPath,[path.join(runtime===serverRoot?serverProduct:clientProduct,'setup.cjs'),'--host','localhost',...args],{env:{...common,TD_RUNTIME_DIR:runtime,...extra},stdio:'pipe'});}
function start(runtime,component){const p=spawn(process.execPath,[path.join(component==='server'?serverProduct:clientProduct,'run.cjs'),'--runtime',runtime,'--component',component],{env:common,stdio:'pipe'});jobs.push(p);p.stdout.resume();p.stderr.resume();return p;}
function get(url,ca){return new Promise((resolve,reject)=>{https.get(url,{ca,timeout:1000},res=>{const parts=[];res.on('data',b=>parts.push(b));res.on('end',()=>resolve({status:res.statusCode,text:Buffer.concat(parts).toString()}));}).on('error',reject).on('timeout',function(){this.destroy();});});}
async function until(check){for(let n=0;n<100;n++){try{if(await check())return;}catch{}await sleep(100);}throw new Error('Separate component did not become ready.');}
(async()=>{try{
 setup(serverRoot,['--component','server']);const server=start(serverRoot,'server'),serverCA=fs.readFileSync(path.join(serverRoot,'tls/root.crt'));
 await until(async()=>(await get('https://127.0.0.1:21766/api/health',serverCA)).status===200);
 assert.throws(()=>setup(clientRoot,['--component','client']),/Could not verify/,'Untrusted server must fail');
 assert.throws(()=>setup(clientRoot,['--component','client','--server-ca',path.join(serverRoot,'tls/root.crt')],{TD_PUBLIC_ORIGIN:'https://localhost:21764'}),/expects client address/);
 setup(clientRoot,['--component','client','--server-ca',path.join(serverRoot,'tls/root.crt')]);start(clientRoot,'client');const clientCA=fs.readFileSync(path.join(clientRoot,'tls/root.crt'));
 await until(async()=>(await get('https://localhost:21765/api/health',clientCA)).status===200);
 assert((await get('https://localhost:21765/app.js',clientCA)).text.includes('use strict'));
 assert(!fs.existsSync(path.join(clientRoot,'data')),'Client must not create credential/request storage');
 server.kill('SIGTERM');await until(async()=>(await get('https://localhost:21765/api/health',clientCA)).status===502);
 assert.equal((await get('https://localhost:21765/app.js',clientCA)).status,200);
 console.log('PASS distinct server/client runtimes and TLS authorities, upstream trust failure, canonical-address mismatch, client without server data, and independent lifecycle.');
}finally{for(const p of jobs)p.kill('SIGTERM');await sleep(1500);fs.rmSync(root,{recursive:true,force:true});}})().catch(error=>{console.error(error.stack);process.exitCode=1;});
