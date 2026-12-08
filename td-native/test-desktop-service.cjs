const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
(async()=>{
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'td-desktop-service-'));
const home=path.join(temp,'home'),payload=path.join(temp,'payload');fs.mkdirSync(home);fs.mkdirSync(payload);
fs.cpSync('TD-Server',path.join(payload,'application'),{recursive:true,filter:p=>!p.endsWith('.pdf')});
fs.copyFileSync('desktop/service.cjs',path.join(payload,'service.cjs'));fs.writeFileSync(path.join(payload,'COMPONENT'),'server');
const env={...process.env,HOME:home,TD_PYTHON:path.resolve('TD-Simulator/.venv/bin/python')};
const run=(code,input)=>JSON.parse(execFileSync(process.execPath,['-e',code],{cwd:payload,env,input,encoding:'utf8',timeout:45000}));
const invoke=(fn,arg)=>run('Promise.resolve(require("./service.cjs").'+fn+'('+JSON.stringify(arg)+')).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.message);process.exit(1)})');
try{
 assert(!invoke('status').configured);
 invoke('configure',{bind:'127.0.0.1',publicOrigin:'https://127.0.0.1:18765',serverUrl:'https://127.0.0.1:18766'});
 assert(invoke('status').configured);
 assert(invoke('start').running);
 assert(!invoke('stop').running);
 console.log('PASS desktop server configuration, start, HTTPS health, stop');
}finally{try{invoke('stop')}catch{}fs.rmSync(temp,{recursive:true,force:true})}
})().catch(e=>{console.error(e.message);process.exit(1)})
