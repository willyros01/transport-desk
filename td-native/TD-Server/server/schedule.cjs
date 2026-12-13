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
function create(model,interval,clock=Date.now){
  const file=require('node:path').join(model.storeRoot,'schedule.json');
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
    if(clock()-Date.parse(upcoming)>=60000)upcoming=next(config,clock(),interval);
    return upcoming!==null&&clock()>=Date.parse(upcoming);
  }
  return {save,status,due,advance:()=>{upcoming=next(config,clock(),interval);},get upcoming(){return upcoming;},get revision(){return config.revision;},get custom(){return config.mode!=='legacy';}};
}
module.exports={create,validate,next};
