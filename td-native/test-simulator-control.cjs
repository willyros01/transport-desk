const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
(async()=>{
const home=fs.mkdtempSync(path.join(os.tmpdir(),'td-sim-test-'));
const python=process.env.TD_PYTHON||path.resolve('TD-Simulator/.venv/bin/python');
const token='test-only-control-token';
const p=spawn(python,['TD-Simulator/start_lab.py','--state-file',path.join(home,'state.json')],{env:{...process.env,HOME:home,TD_LAB_TRANS_DIR:path.join(home,"trans"),TD_LAB_RFC_PASSWORD:'test-only-pass',TD_LAB_CONTROL_TOKEN:token},stdio:'ignore'});
try{
 const call=(route,body,auth=token)=>fetch('http://127.0.0.1:8781/'+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
 let ready=false;for(let i=0;i<40;i++){try{ready=(await call('status')).ok;if(ready)break}catch{}await new Promise(r=>setTimeout(r,250))}
 assert(ready);assert.equal((await call('status',undefined,'wrong')).status,403);
 assert.equal((await (await call('generate',{count:100})).json()).generated,100);
 const trans=path.join(home,'trans');for(const dir of ['cofiles','data','log','buffer','bin'])assert(fs.statSync(path.join(trans,dir)).isDirectory());
 assert(fs.readdirSync(path.join(trans,'cofiles')).length>50);assert.equal(fs.readdirSync(path.join(trans,'cofiles')).length,fs.readdirSync(path.join(trans,'data')).length);assert(JSON.parse(fs.readFileSync(path.join(trans,'buffer','QAS'))).length>50);
 assert.equal((await call('generate',{count:501})).status,400);
 assert((await call('stop',{})).ok);
 await new Promise((resolve,reject)=>{if(p.exitCode!==null)return resolve();p.once('exit',resolve);setTimeout(()=>reject(Error('Stop timed out')),7000).unref()});
 console.log('PASS simulator control: authenticated live status, random generation, invalid count rejection, graceful stop');
}finally{if(p.exitCode===null)p.kill();fs.rmSync(home,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exit(1)});
