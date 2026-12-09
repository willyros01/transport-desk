'use strict';
const $=id=>document.getElementById(id),invoke=(action,input={})=>window.__TAURI__.core.invoke('local_action',{action,input});
function notice(s,error=false){$('notice').textContent=s;$('notice').classList.toggle('error',error)}
function appearance(){const h=new Date().getHours();document.documentElement.classList.toggle('day',h>=7&&h<19)}appearance();setInterval(appearance,60000);
async function status(){const s=await invoke('owner-status');$('status').textContent=s.initialized?'Existing owner authority detected.':'No owner authority yet.';$('create').hidden=s.initialized;$('prepare').hidden=!s.initialized;$('issue').hidden=!s.initialized}
(async()=>{const info=await invoke('inspect');$('title').textContent='TD '+info.component[0].toUpperCase()+info.component.slice(1);if(info.component==='owner'){$('owner').hidden=false;await status();notice('Ready. Private keys stay on this computer.')}else if(info.component==='simulator'){$('simulator').hidden=false;await simStatus();notice('Simulator controls ready.')}else{$('service').hidden=false;await serviceDefaults();await serviceStatus();notice('Confirm the network configuration before starting.')}})().catch(e=>notice(String(e),true));
for(const [id,action] of [['create','owner-create'],['prepare','owner-export'],['issue','owner-issue']])$(id).addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');if(button.disabled)return;button.disabled=true;feedback(button,'Processing…');try{const r=await invoke(action,Object.fromEntries(new FormData(form)));form.reset();if(r.authority)$('authorityOut').value=r.authority;if(r.license){$('result').hidden=false;$('key').value=r.license;$('adminKey').value=r.admin}await status();feedback(button,'');feedback(form.hidden?$('status'):button,'Completed successfully.')}catch(e){feedback(button,String(e),true)}finally{button.disabled=false}});

async function simStatus(){const s=await invoke('sim-status');$('simStatus').textContent=s.running?'DEV/100 · QAS/200 · PRD/300 — running':'Landscape stopped';$('simStart').hidden=s.running;$('simStop').disabled=!s.running;$('simGenerate').hidden=!s.running;return s.running}
for(const [id,action] of [['simStart','sim-start'],['simGenerate','sim-generate']])$(id).addEventListener('submit',async e=>{e.preventDefault();const f=e.currentTarget,b=f.querySelector('button');if(b.disabled)return;b.disabled=true;feedback(b,'Working…');try{const result=await invoke(action,Object.fromEntries(new FormData(f)));f.reset();feedback(b,'');await simStatus();feedback(result.generated?b:$('simStop'),result.generated?'Generated '+result.generated+' transports.':'Landscape started successfully.')}catch(e){feedback(b,String(e),true)}finally{b.disabled=false}});
$('simStop').addEventListener('click',async()=>{const b=$('simStop');b.disabled=true;feedback(b,'Stopping landscape…');try{await invoke('sim-stop');
for(let attempt=0;attempt<20;attempt++){
  if(!await simStatus()){feedback($('simStart').querySelector('button'),'');feedback(b,'Landscape stopped.');return;}
  b.disabled=true;
  await new Promise(resolve=>setTimeout(resolve,250));
}
throw Error('Landscape is still running. Check the simulator and try Stop landscape again.');}catch(e){feedback(b,String(e),true);b.disabled=false}});

async function serviceDefaults(){const d=await invoke('service-defaults'),f=$('serviceForm');f.elements.bind.replaceChildren(...d.addresses.map(x=>new Option(x.name+' — '+x.address,x.address)));for(const k of ['bind','publicOrigin','serverUrl','serverCaCert'])f.elements[k].value=d[k]||''}
let serviceInfo;
async function serviceStatus(){const s=await invoke('service-status');serviceInfo=s;$('serviceStatus').textContent=s.running?'Running — HTTPS health check passed':s.configured?'Configured — stopped':'Configuration required';$('serviceAddress').textContent=s.publicOrigin?'Browser address: '+s.publicOrigin:'';$('serviceStart').disabled=!s.configured||s.running;$('serviceStop').disabled=!s.running;const c=await window.__TAURI__.core.invoke('component');$('openOperations').hidden=c!=='client'||!s.running;$('adminRecovery').hidden=c!=='server'||!s.configured}
function feedback(anchor, message, error = false) {
  let region = anchor.nextElementSibling;
  if (!region?.classList.contains('action-feedback')) {
    region = document.createElement('p');
    region.className = 'action-feedback';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-atomic', 'true');
    anchor.after(region);
  }
  region.classList.toggle('error', error);
  region.textContent = message;
}

$('serviceForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  feedback(button, 'Saving configuration…');
  try {
    await invoke('service-configure', Object.fromEntries(new FormData(form)));
    feedback(button, 'Configuration saved. Start the background service when ready.');
    await serviceStatus().catch(error => feedback(button, 'Configuration saved. Check status to refresh: ' + error, true));
  } catch (error) {
    feedback(button, String(error), true);
  } finally {
    button.disabled = false;
  }
});

const controls = $('serviceStart').parentElement;
for (const [id, action, pending, success] of [
  ['serviceStart', 'service-start', 'Starting and checking HTTPS…', 'Service started.'],
  ['serviceStop', 'service-stop', 'Stopping service…', 'Service stopped.'],
  ['serviceRefresh', null, 'Checking service status…', 'Status updated.']
]) {
  $(id).onclick = async () => {
    const buttons = [...controls.querySelectorAll('button')];
    for (const button of buttons) button.disabled = true;
    feedback(controls, pending);
    try {
      if (action) await invoke(action);
      await serviceStatus();
      if(id==='serviceStop' && serviceInfo.running)throw Error('The service is still running. Check status and retry.');
      if(id==='serviceStart' && !serviceInfo.running)throw Error('The service did not pass the HTTPS health check.');
      feedback(controls, success);
    } catch (error) {
      feedback(controls, String(error), true);
      await serviceStatus().catch(() => {
        $('serviceStatus').textContent = 'Service status unavailable.';
      });
    } finally {
      $('serviceRefresh').disabled = false;
    }
  };
}

$('adminRecoveryForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  feedback(button, 'Resetting password…');
  try {
    const result = await invoke('recover-administrator', Object.fromEntries(new FormData(form)));
    form.reset();
    feedback(button, 'Password reset for ' + result.userId + '. Start TD Server, then sign in.');
  } catch (error) {
    feedback(button, String(error), true);
  } finally {
    button.disabled = false;
  }
});

$('openOperations').onclick = async () => {
  const button = $('openOperations');
  feedback(button, 'Opening Transport Desk…');
  try {
    await window.__TAURI__.core.invoke('open_operations', {url: serviceInfo.publicOrigin});
    feedback(button, 'Transport Desk opened.');
  } catch (error) {
    feedback(button, String(error), true);
  }
};

let size=Number(localStorage.getItem("td-text-size")||1);function applySize(){document.documentElement.style.fontSize=[18,22,27][size]+"px";$("textSize").textContent=["A","A+","A++"][size]}applySize();$("textSize").onclick=()=>{size=(size+1)%3;localStorage.setItem("td-text-size",String(size));applySize()};

for(const [button,field] of [['copyLicense','key'],['copyAdmin','adminKey']])$(button).onclick=async()=>{const el=$(field);el.focus();el.select();try{await navigator.clipboard.writeText(el.value);feedback($(button),'Key copied successfully.')}catch{feedback($(button),'Key selected. Press Ctrl+C or Command+C to copy.')}};
