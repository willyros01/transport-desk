'use strict';
const pad = n => String(n).padStart(2,'0');
const day = d => [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
function validate(input) {
  const {enabled,mode,minutes,times,days,date}=input;
  const invalid = message => {throw Object.assign(new Error(message),{status:400});};
  if(typeof enabled!=='boolean'||!['legacy','minutes','times'].includes(mode)) invalid('Select a schedule.');
  if(!Number.isInteger(minutes)||minutes<1||minutes>1440) invalid('Enter 1–1440 minutes.');
  if(!Array.isArray(times)||times.length>1440||times.some(t=>typeof t!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(t))||(mode==='times'&&!times.length)) invalid('Choose at least one valid time.');
  if(typeof date!=='string'||date&&(!/^\d{4}-\d\d-\d\d$/.test(date)||day(new Date(date+'T12:00:00'))!==date)) invalid('Choose a valid calendar date.');
  if(!Array.isArray(days)||days.some(d=>!Number.isInteger(d)||d<0||d>6)||(!date&&!days.length)) invalid('Select weekdays or a date.');
  return {enabled,mode,minutes,times:[...new Set(times)].sort(),days:[...new Set(days)].sort(),date};
}
function next(c,now,interval) {
  if(!c.enabled) return null;
  if(c.mode==='legacy')return new Date(now+interval).toISOString();
  const start=new Date(now);
  for(let i=0;i<=8;i++){
    const d=c.date?new Date(c.date+'T12:00:00'):new Date(start.getFullYear(),start.getMonth(),start.getDate()+i,12);
    if(!c.date&&!c.days.includes(d.getDay())) continue;
    const slots=c.mode==='times'?c.times.map(t=>Number(t.slice(0,2))*60+Number(t.slice(3))):
      Array.from({length:Math.ceil(1440/c.minutes)},(_,j)=>j*c.minutes);
    for(const slot of slots){
      const time=new Date(d); time.setHours(0,slot,0,0);
      if(time.getHours()*60+time.getMinutes()===slot && +time>now)return time.toISOString();
    }
    if(c.date)break;
  }
  return null;
}
// 0.5.7.1: the latest scheduled run at or before now (null for "as soon as approved", a disabled schedule or none in
// the last 8 days). TD uses it to make up a run it missed because TD Server was stopped or the computer was asleep.
function previous(c,now){
  if(!c.enabled||c.mode==='legacy')return null;
  const start=new Date(now);
  for(let i=0;i<=8;i++){
    const d=c.date?new Date(c.date+'T12:00:00'):new Date(start.getFullYear(),start.getMonth(),start.getDate()-i,12);
    if(c.date&&+new Date(c.date+'T00:00:00')>now)return null;
    if(!c.date&&!c.days.includes(d.getDay()))continue;
    const slots=(c.mode==='times'?c.times.map(t=>Number(t.slice(0,2))*60+Number(t.slice(3))):Array.from({length:Math.ceil(1440/c.minutes)},(_,j)=>j*c.minutes)).sort((a,b)=>b-a);
    for(const slot of slots){
      const time=new Date(d); time.setHours(0,slot,0,0);
      if(time.getHours()*60+time.getMinutes()===slot && +time<=now)return time.toISOString();
    }
    if(c.date)break;
  }
  return null;
}
function create(model,interval,clock=Date.now,name='schedule.json'){
  const file=require('node:path').join(model.storeRoot,name);
  const saved=require('node:fs').existsSync(file)?model.read(file):{enabled:true,mode:'legacy',minutes:15,times:[],days:[0,1,2,3,4,5,6],date:'',revision:0};
  let config={...saved,...validate(saved)}, upcoming=next(config,clock(),interval);
  function status(){return {...config,next:upcoming,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,seconds:interval/1000};}
  function save(input,user){
    if(input.revision!==config.revision)throw model.error(409,'Schedule changed. Reopen Schedule to reload.');
    const value={...validate(input),revision:config.revision+1,by:user.id,at:new Date(clock()).toISOString()};
    const planned=next(value,clock(),interval);
    if(value.enabled&&!planned)throw model.error(400,'No future runs on this date. Choose another date or time.');
    model.write(file,value); config=value; upcoming=planned;return status();
  }
  function due(){
    if(!upcoming)return false;
    if(config.mode==='legacy')return true;
    // A run noticed late (TD busy or the computer asleep at that minute) still runs; it is never skipped.
    return clock()>=Date.parse(upcoming);
  }
  return {save,status,due,previous:()=>previous(config,clock()),advance:()=>{upcoming=next(config,clock(),interval);},get upcoming(){return upcoming;},get revision(){return config.revision;},get custom(){return config.mode!=='legacy';}};
}
// 0.5.7: one default schedule (schedule.json, the 0.5.6.5 schedule) plus an optional override per landscape
// (schedule-<landscape>.json). A transport imports at the first scheduled run of ITS landscape. Changing a schedule
// is an operations setting: it never pauses operations.
function createSet(model,interval,clock=Date.now){
  const fs=require('node:fs'),path=require('node:path'),registry=()=>require('./landscapes.cjs');
  const base=create(model,interval,clock),overrides=new Map();
  const nameOf=id=>'schedule-'+id+'.json';
  for(const item of registry().list())if(!registry().isFirst(item.id)&&fs.existsSync(path.join(model.storeRoot,nameOf(item.id))))overrides.set(item.id,create(model,interval,clock,nameOf(item.id)));
  const known=id=>registry().list().some(item=>item.id===id);
  const forLandscape=id=>(id&&!registry().isFirst(id)&&known(id)&&overrides.get(id))||base;
  function status(){
    return {...base.status(),landscapes:registry().list().map(item=>{const own=forLandscape(item.id);
      return {landscapeId:item.id,name:item.name,override:own!==base,next:own.upcoming,...(own!==base?{schedule:own.status()}:{})};})};
  }
  function save(input,user){
    const id=typeof input.landscapeId==='string'&&input.landscapeId?input.landscapeId:null;
    if(!id||registry().isFirst(id))return base.save(input,user),status();
    if(!known(id))throw model.error(404,'That landscape no longer exists.');
    if(input.useDefault===true){overrides.delete(id);fs.rmSync(path.join(model.storeRoot,nameOf(id)),{force:true});return status();}
    const fresh=!overrides.has(id);
    if(fresh)overrides.set(id,create(model,interval,clock,nameOf(id)));
    try{overrides.get(id).save(fresh?{...input,revision:overrides.get(id).revision}:input,user);}
    catch(failure){if(fresh&&!fs.existsSync(path.join(model.storeRoot,nameOf(id))))overrides.delete(id);throw failure;}
    return status();
  }
  return {forLandscape,status,save,base,
    due:id=>forLandscape(id).due(),advance:id=>forLandscape(id).advance(),previousFor:id=>forLandscape(id).previous(),upcomingFor:id=>forLandscape(id).upcoming,
    get upcoming(){return base.upcoming;},get custom(){return base.custom;},
    get revision(){return [base.revision,...[...overrides.entries()].map(([id,item])=>id+':'+item.revision)].join('|');}};
}
module.exports={create,createSet,validate,next,previous};
