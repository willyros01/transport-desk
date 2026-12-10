const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),net=require('node:net');
const {spawn,execFile,execFileSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const python=process.env.TD_PYTHON||path.resolve('TD-Simulator/.venv/bin/python');
const LAB_PORTS=[3300,3301,3302,8780,8781];
const open=port=>new Promise(resolve=>{const s=net.connect({host:'127.0.0.1',port});s.once('connect',()=>{s.destroy();resolve(true)});s.once('error',()=>resolve(false))});
async function within(seconds,what,check){
 const end=Date.now()+seconds*1000;
 for(;;){const value=await check();if(value)return value;if(Date.now()>end)throw Error(what+' did not happen within '+seconds+' s');await sleep(200)}
}
(async()=>{
for(const port of LAB_PORTS)assert(!await open(port),'Port '+port+' must be free before the simulator tests (another simulator is running).');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'td-sim-test-'));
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
 // W5 hand-off: the lab logon is given only to a loopback caller with the control token.
 assert.equal((await call('lab-credential',{},'wrong')).status,403);
 const credential=await (await call('lab-credential',{})).json();
 assert.equal(credential.user,'TDLAB');assert.equal(credential.password,'test-only-pass');
 assert.deepEqual(credential.systems.map(s=>s.sid+'/'+s.client+':'+s.port),['DEV/100:3300','QAS/200:3301','PRD/300:3302']);
 // An unexpected error inside a call is answered with a reason and the connection stays usable.
 execFileSync(python,['-c',`
import saprfclib
from saprfclib.exceptions import AbapSystemFailure
c=saprfclib.connect(ashost="127.0.0.1",port=3300,sysnr="00",client="100",user="TDLAB",passwd="test-only-pass",max_retries=0,read_timeout=5)
try:
    c.call("RFC_READ_TABLE",QUERY_TABLE="NO_SUCH_TABLE",FIELDS=[],OPTIONS=[]);raise SystemExit("expected a failure")
except AbapSystemFailure as e:
    assert "Lab DEV could not process RFC_READ_TABLE" in str(e),str(e)
c.ping();c.close()
`],{stdio:['ignore','ignore','inherit'],timeout:30000});
 assert((await call('status')).ok,'the simulator keeps running after an unexpected error');
 assert((await call('stop',{})).ok);
 await new Promise((resolve,reject)=>{if(p.exitCode!==null)return resolve();p.once('exit',resolve);setTimeout(()=>reject(Error('Stop timed out')),7000).unref()});
 console.log('PASS simulator control: authenticated live status, random generation, invalid count rejection, graceful stop');
 console.log('PASS lab password hand-off answers only with the control token');
 console.log('PASS an unexpected error in an RFC call is answered with a reason and the simulator keeps running');
}finally{if(p.exitCode===null)p.kill();fs.rmSync(home,{recursive:true,force:true})}

// The supervisor itself, without waiting for a real hang.
const supervisorLog=execFileSync(python,['-c',`
import sys,threading,time
sys.path.insert(0,'TD-Simulator')
import start_lab
class Server:
    def __init__(self,crash):self.crash=crash;self.heartbeat=time.monotonic();self.runs=0
    def serve_forever(self):
        self.runs+=1
        if self.crash and self.runs==1:raise RuntimeError("listener failed")
        while True:self.heartbeat=time.monotonic();time.sleep(0.1)
failed=[]
start_lab.fail=lambda lifecycle,reason:failed.append(reason)
start_lab.HANG_SECONDS=2
crashing=start_lab.Part("DEV listener (port 3300)",Server(True));crashing.start()
hung=start_lab.Part("QAS listener (port 3301)",Server(False));hung.start()
time.sleep(0.3)
class Frozen:heartbeat=time.monotonic()-100
hung.server=Frozen()
done=threading.Event()
t=threading.Thread(target=start_lab.supervise,args=([crashing,hung],done,None));t.start();time.sleep(4.5);done.set();t.join()
assert crashing.server.runs==2,crashing.server.runs
assert any("QAS listener (port 3301) hung" in r for r in failed),failed
`],{stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:30000});
assert(supervisorLog.includes('DEV listener (port 3300) stopped unexpectedly; restarting it.'),supervisorLog);
assert(supervisorLog.includes('QAS listener (port 3301) has not responded for 2 seconds. Thread dump follows.'),supervisorLog);
console.log('PASS supervisor restarts a stopped RFC listener and ends the simulator loudly when one hangs');

// The desktop window with the real control layer, as installed.
const {chromium}=require('playwright');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'td-sim-window-'));
const winHome=path.join(temp,'home'),payload=path.join(temp,'payload');fs.mkdirSync(winHome);fs.mkdirSync(payload);
fs.cpSync('TD-Simulator',path.join(payload,'application'),{recursive:true,filter:s=>!/(?:^|[\\/])(?:\.venv|__pycache__)(?:[\\/]|$)/.test(s)});
for(const name of ['control.cjs','simulator.cjs'])fs.copyFileSync(path.join('desktop',name),path.join(payload,name));
fs.writeFileSync(path.join(payload,'COMPONENT'),'simulator');
const env={...process.env,HOME:winHome,USERPROFILE:winHome,TD_PYTHON:python,TD_LAB_TRANS_DIR:path.join(temp,'trans')};
const control=(action,input={})=>new Promise((resolve,reject)=>{const c=execFile(process.execPath,[path.join(payload,'control.cjs'),action],{env,timeout:90000},(error,stdout,stderr)=>{if(error)return reject(new Error(stderr.trim()||error.message));try{resolve(JSON.parse(stdout))}catch(e){reject(e)}});c.stdin.end(JSON.stringify(input))});
const lab=path.join(winHome,'.td-rfc-lab'),record=()=>JSON.parse(fs.readFileSync(path.join(lab,'simulator-process.json'),'utf8'));
const alive=pid=>{try{process.kill(pid,0);return !/^\d+ \(.*\) [ZX] /s.test(fs.readFileSync('/proc/'+pid+'/stat','utf8'))}catch{return false}};
let browser;const frozen=[];
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.TD_CHROMIUM||undefined,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1000,height:800}});
 await page.exposeFunction('tdControl',(action,input)=>control(action,input));
 await page.addInitScript(()=>{window.__TAURI__={core:{invoke:(command,args)=>command==='component'?Promise.resolve('simulator'):window.tdControl(args.action,args.input)}}});
 await page.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
 const statusLine=page.locator('#simStatus'),stopFeedback=page.locator('#simStop + .action-feedback');
 await statusLine.getByText('Landscape stopped',{exact:true}).waitFor();
 async function startFromWindow(){
  await page.locator('#simStart input').fill('test-only-pass');
  await page.locator('#simStart button:not(.reveal-toggle)').click();
  await stopFeedback.getByText('Landscape started successfully.').waitFor({timeout:40000});
  await statusLine.getByText('DEV/100 · QAS/200 · PRD/300 — running').waitFor();
 }
 await startFromWindow();
 console.log('PASS simulator window starts DEV, QAS and PRD');

 let first=record();
 process.kill(-first.pgid,'SIGKILL');
 let started=Date.now();
 await statusLine.getByText('Landscape stopped',{exact:true}).waitFor({timeout:10000});
 await page.locator('#simNote').getByText('ended unexpectedly',{exact:false}).waitFor({timeout:1000});
 assert(await page.locator('#simStart').isVisible());
 console.log('PASS window shows the simulator stopped '+((Date.now()-started)/1000).toFixed(1)+' s after it was killed, with no stale running text');
 await startFromWindow();
 console.log('PASS Start brings the landscape back after the simulator was killed');

 let second=record();assert.notEqual(second.pid,first.pid);
 process.kill(-second.pgid,'SIGSTOP');frozen.push(second.pgid);
 started=Date.now();
 await statusLine.getByText('Not responding',{exact:false}).waitFor({timeout:10000});
 const text=await statusLine.textContent();
 for(const part of ['DEV/100 (port 3300)','QAS/200 (port 3301)','PRD/300 (port 3302)','control service (port 8781)','Press Stop landscape, then Start'])assert(text.includes(part),text);
 console.log('PASS window shows "not responding" '+((Date.now()-started)/1000).toFixed(1)+' s after the simulator froze, naming each part');
 assert(await page.locator('#simStop').isEnabled());
 await page.locator('#simStop').click();
 await stopFeedback.getByText('Landscape stopped.',{exact:true}).waitFor({timeout:30000});
 assert(!alive(second.pid),'frozen simulator ended');
 for(const port of LAB_PORTS)assert(!await open(port),'port '+port+' is free after Stop');
 console.log('PASS Stop landscape stops a frozen simulator and frees all its ports');
 await startFromWindow();
 const third=record();
 execFileSync(python,['-c',`
import saprfclib
for port,sysnr,client,sid in [(3300,"00","100","DEV"),(3301,"01","200","QAS"),(3302,"02","300","PRD")]:
    c=saprfclib.connect(ashost="127.0.0.1",port=port,sysnr=sysnr,client=client,user="TDLAB",passwd="test-only-pass",max_retries=0,read_timeout=5)
    a=c.get_connection_attributes();assert (a.sys_id,a.client)==(sid,client);c.ping();c.close()
`],{stdio:['ignore','ignore','inherit'],timeout:30000});
 console.log('PASS Start brings DEV, QAS and PRD back: all three answer RFC logons');

 process.kill(-third.pgid,'SIGSTOP');frozen.push(third.pgid);
 await statusLine.getByText('Not responding',{exact:false}).waitFor({timeout:10000});
 await startFromWindow();
 assert(!alive(third.pid),'Start removed the frozen leftover first');
 assert.notEqual(record().pid,third.pid);
 console.log('PASS Start cleans up a frozen leftover simulator before starting');

 const sim=require(path.join(payload,'simulator.cjs'));
 const previousHome=process.env.HOME;
 const handoff=await sim.labCredential({home:winHome});
 assert.equal(handoff.user,'TDLAB');assert.equal(handoff.password,'test-only-pass');assert.equal(handoff.systems.length,3);
 process.env.HOME=previousHome;
 const log=fs.readFileSync(path.join(lab,'simulator.log'),'utf8');
 assert(!log.includes('test-only-pass'),'simulator.log never contains the lab password');
 assert(log.includes('Simulator stopped: stop requested'),'graceful stops are logged with their reason');
 console.log('PASS lab password hand-off helper works and the password never reaches simulator.log');

 await page.locator('#simStop').click();
 await stopFeedback.getByText('Landscape stopped.',{exact:true}).waitFor({timeout:30000});
 assert.equal((await control('sim-status')).state,'stopped');
 console.log('PASS simulator window stops the landscape normally');

 const squatter=spawn(process.execPath,['-e','require("node:net").createServer().listen(3301,"127.0.0.1",()=>console.log("ready"))'],{stdio:['ignore','pipe','inherit']});
 try{
  await new Promise(r=>squatter.stdout.once('data',r));
  await statusLine.getByText('Port 3301 (QAS/200) is in use by node (process '+squatter.pid+')',{exact:false}).waitFor({timeout:10000});
  await page.locator('#simStart input').fill('test-only-pass');
  await page.locator('#simStart button:not(.reveal-toggle)').click();
  await page.locator('#simStart button:not(.reveal-toggle) + .action-feedback.error').getByText('Port 3301 is in use by node (process '+squatter.pid+')',{exact:false}).waitFor({timeout:20000});
  assert(alive(squatter.pid),'a program that is not the simulator is never stopped');
  for(const port of [3300,3302,8780,8781])assert(!await open(port),'nothing was started');
 }finally{squatter.kill()}
 console.log('PASS another program on a lab port: the window and Start name the port and the program, and nothing is stopped');
}finally{
 for(const pgid of frozen){try{process.kill(-pgid,'SIGKILL')}catch{}}
 await control('sim-stop').catch(()=>{});
 await browser?.close();
 fs.rmSync(temp,{recursive:true,force:true});
}
})().catch(e=>{console.error(e);process.exit(1)});
