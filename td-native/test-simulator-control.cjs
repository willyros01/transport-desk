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
 assert(fs.readdirSync(path.join(trans,'cofiles')).length>50);assert.equal(fs.readdirSync(path.join(trans,'cofiles')).length,fs.readdirSync(path.join(trans,'data')).length);assert(fs.readFileSync(path.join(trans,'buffer','QAS'),'utf8').split('\n').filter(line=>/^[A-Z0-9]{3}K\d{6} /.test(line)).length>50);
 assert.equal((await call('generate',{count:501})).status,400);
 // Nothing hands out a password: the former lab hand-off is gone, even with the control token.
 assert.equal((await call('lab-credential',{})).status,404);
 // Harnesses that pass TD_LAB_RFC_PASSWORD pre-set TDLAB's password: only its salted hash is stored.
 const preset=fs.readFileSync(path.join(home,'.td-rfc-lab','tdlab-password.json'),'utf8');
 assert(!preset.includes('test-only-pass')&&JSON.parse(preset).scheme==='scrypt',preset);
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
 console.log('PASS no password hand-off: the simulator control service has no lab-credential endpoint');
 console.log('PASS a harness password (TD_LAB_RFC_PASSWORD) pre-sets TDLAB and is kept only as a salted hash');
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
// TD's own SAP logon (TD Server's rfc-runtime.py) and the plain message TD shows for its result.
const {plainMessage}=require('./TD-Server/server/sap-connection.cjs');
function tdLogon(password,[sid,sysnr,client,port]=['DEV','00','100',3300]){
 const cfg={sid,client,sysnr,host:'127.0.0.1',port:String(port),user:'TDLAB',password,connectionType:'application'};
 const r=require('node:child_process').spawnSync(python,['TD-Server/server/rfc-runtime.py'],{env:{...env,TD_RFC_CONFIG:JSON.stringify(cfg),TD_RFC_CALL:JSON.stringify({operation:'PING'})},encoding:'utf8',timeout:30000});
 const code=r.stderr.match(/^RFC_ERROR (\w+)$/m)?.[1];
 return code?plainMessage(code,cfg):r.stdout.includes('TD_RFC_V1 ')?'ok':'no answer: '+r.stderr;
}
const shots=path.resolve('test-results','early-look');fs.mkdirSync(shots,{recursive:true});
const captions=[];
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.TD_CHROMIUM||undefined,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1100,height:800},deviceScaleFactor:2});
 await page.exposeFunction('tdControl',(action,input)=>control(action,input));
 await page.addInitScript(()=>{window.__TAURI__={core:{invoke:(command,args)=>command==='component'?Promise.resolve('simulator'):window.tdControl(args.action,args.input)}}});
 await page.goto(pathToFileURL(path.resolve('desktop/ui/index.html')).href);
 const word=page.locator('#simWord'),message=page.locator('#simMessage'),feedback=page.locator('#simActions + .action-feedback');
 const rows=async()=>page.$$eval('#simSystems li',items=>items.map(li=>li.querySelector('.light').className.replace('light ','')+' '+li.querySelector('.meta').textContent));
 // Each window state fits 1100×800 without scrolling, at A, A+ and A++.
 async function fits(state){
  for(let i=0;i<3;i++){
   const size=await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight,document.documentElement.style.fontSize]);
   assert(size[0]<=1100&&size[1]<=800,'simulator window ('+state+') at '+size[2]+' fits 1100×800: '+size);
   await page.locator('#textSize').click();
  }
 }
 async function shot(file,caption){await page.screenshot({path:path.join(shots,file)});captions.push('Window: '+file+' — '+caption)}
 await word.getByText('Stopped',{exact:true}).waitFor();
 assert.equal(await page.locator('#simulator input[type=password]:visible').count(),0,'no password required to start SAP');
 assert.equal(await page.locator('#simulator input:visible').count(),0,'nothing to type to start SAP');
 assert.deepEqual(await rows(),['red port 3300 · stopped','red port 3301 · stopped','red port 3302 · stopped']);
 await page.getByText('Company sign-in (SSO)',{exact:true}).click();
 await page.locator('#ssoState').getByText('SSO off',{exact:true}).waitFor();
 assert(await page.locator('#ssoSetup input[name=organization]').isVisible());
 await page.getByText('Company sign-in (SSO)',{exact:true}).click();
 await fits('stopped');
 await shot('w3-simulator-stopped.png','TD Simulator stopped: red light, Start');
 console.log('PASS the simulator starts SAP without a password, and optional SSO setup is collapsed');
 async function startFromWindow(){
  await page.locator('#simStart').click();
  await feedback.getByText('Landscape started.',{exact:true}).waitFor({timeout:40000});
  await word.getByText('Running',{exact:true}).waitFor();
 }
 await startFromWindow();
 assert.deepEqual(await rows(),['green port 3300 · answering','green port 3301 · answering','green port 3302 · answering']);
 assert.equal(await page.locator('#simLight').getAttribute('class'),'light green');
 for(const name of ['Stop','Add 20 test transports','Open Transport Organizer'])assert(await page.getByRole('button',{name,exact:true}).isVisible(),name);
 await page.locator('p.meta').getByText('RFC user TDLAB · password not set yet: TD setup sets it at its first logon · checked every 5 seconds').waitFor();
 console.log('PASS simulator window starts DEV, QAS and PRD; one green light per system says "port 3300 · answering"');

 // TDLAB's password, as in real SAP: TD's first logon sets it, a different one is rejected, Reset lets the next logon set it.
 const hashFile=path.join(lab,'tdlab-password.json');
 assert(!fs.existsSync(hashFile),'no password before the first logon');
 assert.equal(tdLogon('td-setup-pass-1'),'ok');
 const stored=fs.readFileSync(hashFile,'utf8');
 assert(!stored.includes('td-setup-pass-1')&&JSON.parse(stored).scheme==='scrypt'&&(fs.statSync(hashFile).mode&0o777)===0o600,stored);
 assert.equal(tdLogon('td-setup-pass-1',['QAS','01','200',3301]),'ok','the same password works on every system');
 console.log('PASS first logon from TD sets the TDLAB password; the hash file holds no plain password');
 const rejected=tdLogon('another-password');
 assert(rejected.startsWith('Logon failed for user TDLAB on DEV/100: wrong password'),rejected);
 console.log('PASS a different password later is rejected and TD says "'+rejected.split('.')[0]+'"');
 await page.locator('p.meta').getByText('RFC user TDLAB · password set in TD setup · checked every 5 seconds').waitFor({timeout:8000});
 await fits('running');
 await shot('w3-simulator-running.png','TD Simulator running: one light per system, RFC user TDLAB line');
 await page.getByRole('button',{name:'Reset TDLAB password'}).click();
 await page.locator('#simConfirm').getByText('TD’s next logon as TDLAB will set a new password',{exact:false}).waitFor();
 assert(fs.existsSync(hashFile),'nothing is reset before the confirmation');
 await page.locator('#simResetYes').click();
 await feedback.getByText('TDLAB password reset.',{exact:false}).waitFor();
 assert(!fs.existsSync(hashFile));
 await page.locator('p.meta').getByText('password not set yet',{exact:false}).waitFor();
 assert.equal(tdLogon('td-setup-pass-2',['PRD','02','300',3302]),'ok');
 assert(tdLogon('td-setup-pass-1').startsWith('Logon failed'),'the old password no longer works');
 console.log('PASS Reset TDLAB password (confirmed in the window) lets the next TD logon set it again');
 const labPassword='td-setup-pass-2';

 let first=record();
 process.kill(-first.pgid,'SIGKILL');
 let started=Date.now();
 await word.getByText('Stopped',{exact:true}).waitFor({timeout:10000});
 await message.getByText('ended unexpectedly',{exact:false}).waitFor({timeout:1000});
 assert(await page.locator('#simStart').isVisible());
 console.log('PASS window shows the simulator stopped '+((Date.now()-started)/1000).toFixed(1)+' s after it was killed, with no stale running text');
 await startFromWindow();
 assert.equal(tdLogon(labPassword),'ok','the password is kept across a restart');
 console.log('PASS Start brings the landscape back after the simulator was killed; the TDLAB password is kept');

 let second=record();assert.notEqual(second.pid,first.pid);
 process.kill(-second.pgid,'SIGSTOP');frozen.push(second.pgid);
 started=Date.now();
 await word.getByText('Not responding',{exact:true}).waitFor({timeout:10000});
 const text=await message.textContent();
 for(const part of ['DEV/100 (port 3300)','QAS/200 (port 3301)','PRD/300 (port 3302)','control service (port 8781)','Press Stop, then Start'])assert(text.includes(part),text);
 assert.equal(await page.locator('#simLight').getAttribute('class'),'light orange');
 assert.deepEqual(await rows(),['orange port 3300 · not responding','orange port 3301 · not responding','orange port 3302 · not responding']);
 console.log('PASS window shows "Not responding" '+((Date.now()-started)/1000).toFixed(1)+' s after the simulator froze, naming each part, with an orange light per system');
 await fits('not responding');
 await shot('w3-simulator-not-responding.png','TD Simulator frozen: orange "Not responding" with what to do');
 assert(await page.locator('#simStop').isEnabled());
 await page.locator('#simStop').click();
 await feedback.getByText('Landscape stopped.',{exact:true}).waitFor({timeout:30000});
 assert(!alive(second.pid),'frozen simulator ended');
 for(const port of LAB_PORTS)assert(!await open(port),'port '+port+' is free after Stop');
 console.log('PASS Stop stops a frozen simulator and frees all its ports');
 await startFromWindow();
 const third=record();
 for(const system of [['DEV','00','100',3300],['QAS','01','200',3301],['PRD','02','300',3302]])assert.equal(tdLogon(labPassword,system),'ok',system[0]);
 console.log('PASS Start brings DEV, QAS and PRD back: all three answer RFC logons');

 process.kill(-third.pgid,'SIGSTOP');frozen.push(third.pgid);
 await word.getByText('Not responding',{exact:true}).waitFor({timeout:10000});
 await startFromWindow();
 assert(!alive(third.pid),'Start removed the frozen leftover first');
 assert.notEqual(record().pid,third.pid);
 console.log('PASS Start cleans up a frozen leftover simulator before starting');

 await page.getByRole('button',{name:'Add 20 test transports'}).click();
 await feedback.getByText('Added 20 test transports.',{exact:true}).waitFor({timeout:60000});
 await page.getByRole('button',{name:'Open Transport Organizer'}).click();
 await feedback.getByText('http://127.0.0.1:8780',{exact:false}).waitFor();
 console.log('PASS Add 20 test transports and Open Transport Organizer answer next to the buttons');

 const log=fs.readFileSync(path.join(lab,'simulator.log'),'utf8');
 for(const secret of ['td-setup-pass-1','td-setup-pass-2','another-password'])assert(!log.includes(secret),'simulator.log never contains a password');
 assert(log.includes('TDLAB password set by the first logon.'),'the first logon is logged (without the password)');
 assert(log.includes('Simulator stopped: stop requested'),'graceful stops are logged with their reason');
 console.log('PASS no password ever reaches simulator.log');

 await page.locator('#simStop').click();
 await feedback.getByText('Landscape stopped.',{exact:true}).waitFor({timeout:30000});
 assert.equal((await control('sim-status')).state,'stopped');
 console.log('PASS simulator window stops the landscape normally');

 const squatter=spawn(process.execPath,['-e','require("node:net").createServer().listen(3301,"127.0.0.1",()=>console.log("ready"))'],{stdio:['ignore','pipe','inherit']});
 try{
  await new Promise(r=>squatter.stdout.once('data',r));
  await message.getByText('Port 3301 (QAS/200) is in use by node (process '+squatter.pid+')',{exact:false}).waitFor({timeout:10000});
  await page.locator('#simStart').click();
  await page.locator('#simActions + .action-feedback.error').getByText('Port 3301 is in use by node (process '+squatter.pid+')',{exact:false}).waitFor({timeout:20000});
  assert(alive(squatter.pid),'a program that is not the simulator is never stopped');
  for(const port of [3300,3302,8780,8781])assert(!await open(port),'nothing was started');
 }finally{squatter.kill()}
 console.log('PASS another program on a lab port: the window and Start name the port and the program, and nothing is stopped');
 fs.writeFileSync(path.join(shots,'captions.txt'),[...fs.existsSync(path.join(shots,'captions.txt'))?fs.readFileSync(path.join(shots,'captions.txt'),'utf8').split('\n').filter(l=>l&&!/^Window: w3-/.test(l)):[],...captions].join('\n')+'\n');
}finally{
 for(const pgid of frozen){try{process.kill(-pgid,'SIGKILL')}catch{}}
 await control('sim-stop').catch(()=>{});
 await browser?.close();
 fs.rmSync(temp,{recursive:true,force:true});
}
})().catch(e=>{console.error(e);process.exit(1)});
