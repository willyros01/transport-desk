'use strict';
const $=id=>document.getElementById(id),invoke=(action,input={})=>window.__TAURI__.core.invoke('local_action',{action,input});
// Show / hide password: an eye button in every password field, also in fields added later. Hidden by default;
// tapping it keeps the typed value, the focus and the cursor, never submits a form and never moves the layout.
const revealPasswords = (() => {
  const icon = open => '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>' + (open ? '' : '<path d="M3 3l18 18"/>') + '</svg>';
  function fit(input) {
    if (input.dataset.reveal) return;
    input.dataset.reveal = '1';
    const wrap = document.createElement('span'), toggle = document.createElement('button');
    wrap.className = 'reveal';
    toggle.type = 'button'; toggle.className = 'reveal-toggle';
    const paint = shown => {
      const label = shown ? 'Hide password' : 'Show password';
      toggle.setAttribute('aria-label', label); toggle.title = label; toggle.setAttribute('aria-pressed', String(shown));
      toggle.innerHTML = icon(!shown);
    };
    paint(false);
    // Moving a focused field out of and back into the page would drop the focus (and the keyboard on a phone).
    const focused = document.activeElement === input, start = input.selectionStart, end = input.selectionEnd;
    input.before(wrap); wrap.append(input, toggle);
    if (focused) { input.focus({preventScroll: true}); try { input.setSelectionRange(start, end); } catch {} }
    input.tdHide = () => { if (input.type !== 'password') { input.type = 'password'; paint(false); } };
    let hadFocus = false;
    toggle.addEventListener('pointerdown', () => { hadFocus = document.activeElement === input; });
    toggle.addEventListener('mousedown', event => event.preventDefault()); // a mouse click leaves the focus in the field
    toggle.addEventListener('click', event => {
      event.preventDefault();
      const focused = hadFocus || document.activeElement === input, start = input.selectionStart, end = input.selectionEnd;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      paint(show);
      if (focused) { input.focus({preventScroll: true}); try { input.setSelectionRange(start, end); } catch {} }
      hadFocus = false;
    });
  }
  const scan = root => { if (root.matches?.('input[type=password]')) fit(root); root.querySelectorAll?.('input[type=password]').forEach(fit); };
  scan(document);
  // Sent or cleared: the password is hidden again, so it is never left on screen and password managers see it.
  for (const type of ['submit', 'reset']) document.addEventListener(type, event => { for (const input of event.target.querySelectorAll?.('input[data-reveal]') || []) input.tdHide?.(); }, true);
  new MutationObserver(records => { for (const record of records) for (const added of record.addedNodes) if (added.nodeType === 1) scan(added); })
    .observe(document.documentElement, {childList: true, subtree: true});
  return scan;
})();
// The button that sends a form (not a show/hide eye inside it).
const sendButton = form => form.querySelector('button:not(.reveal-toggle)');
function notice(s,error=false){$('notice').textContent=s;$('notice').classList.toggle('error',error)}
function appearance(){const h=new Date().getHours();document.documentElement.classList.toggle('day',h>=7&&h<19)}appearance();setInterval(appearance,60000);
async function status(){const s=await invoke('owner-status');$('status').textContent=s.initialized?'Existing owner authority detected.':'No owner authority yet.';$('create').hidden=s.initialized;$('prepare').hidden=!s.initialized;$('issue').hidden=!s.initialized}
let component='';
(async()=>{const info=await invoke('inspect');component=info.component;$('title').textContent='TD '+info.component[0].toUpperCase()+info.component.slice(1);if(info.component==='owner'){$('owner').hidden=false;await status();notice('Ready. Private keys stay on this computer.')}else if(info.component==='simulator'){$('simulator').hidden=false;await simStatus();notice('Simulator controls ready.');setInterval(simRefresh,5000)}else{$('service').hidden=false;await serviceDefaults();await serviceStatus();notice('Confirm the network configuration before starting.');setInterval(serviceRefresh,10000)}})().catch(e=>notice(String(e),true));
for(const [id,action] of [['create','owner-create'],['prepare','owner-export'],['issue','owner-issue']])$(id).addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=sendButton(form);if(button.disabled)return;button.disabled=true;feedback(button,'Processing…');try{const r=await invoke(action,Object.fromEntries(new FormData(form)));form.reset();if(r.authority)$('authorityOut').value=r.authority;if(r.license){$('result').hidden=false;$('key').value=r.license;$('adminKey').value=r.admin}await status();feedback(button,'');feedback(form.hidden?$('status'):button,'Completed successfully.')}catch(e){feedback(button,String(e),true)}finally{button.disabled=false}});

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
// Every new action or save starts clean: no earlier success or error stays on screen.
function clearFeedback(scope) {
  for (const region of scope.querySelectorAll('.action-feedback')) {
    region.textContent = '';
    region.classList.remove('error');
  }
}

// ---- TD Simulator ----------------------------------------------------------------------
let simBusy = false;
function showSim(s) {
  const text = s.message || (s.running ? 'DEV/100 · QAS/200 · PRD/300 — running' : 'Landscape stopped');
  $('simStatus').textContent = text;
  $('simStatus').classList.toggle('warning', !s.running && !!s.state && !['stopped'].includes(s.state));
  $('simNote').textContent = s.note || '';
  $('simNote').hidden = !s.note;
  $('simStart').hidden = s.running;
  $('simStop').disabled = !(s.running || s.stoppable);
  $('simGenerate').hidden = !s.running;
}
async function simStatus(){const s=await invoke('sim-status');showSim(s);return s.running}
// The window shows what is really happening, also when nothing is pressed.
async function simRefresh() {
  if (simBusy || $('simulator').hidden) return;
  try { const s = await invoke('sim-status'); if (!simBusy) showSim(s); }
  catch (error) { if (!simBusy) { $('simStatus').textContent = 'Could not check the simulator: ' + error; $('simStatus').classList.add('warning'); } }
}
for(const [id,action] of [['simStart','sim-start'],['simGenerate','sim-generate']])$(id).addEventListener('submit',async e=>{e.preventDefault();const f=e.currentTarget,b=sendButton(f);if(b.disabled)return;b.disabled=true;simBusy=true;clearFeedback($('simulator'));feedback(b,'Working…');try{const result=await invoke(action,Object.fromEntries(new FormData(f)));f.reset();feedback(b,'');await simStatus();feedback(result.generated?b:$('simStop'),result.generated?'Generated '+result.generated+' transports.':'Landscape started successfully.')}catch(e){feedback(b,String(e),true);await simStatus().catch(()=>{})}finally{b.disabled=false;simBusy=false}});
$('simStop').addEventListener('click',async()=>{const b=$('simStop');b.disabled=true;simBusy=true;clearFeedback($('simulator'));feedback(b,'Stopping landscape…');try{await invoke('sim-stop');
for(let attempt=0;attempt<20;attempt++){
  if(!await simStatus()){feedback(sendButton($('simStart')),'');feedback(b,'Landscape stopped.');return;}
  b.disabled=true;
  await new Promise(resolve=>setTimeout(resolve,250));
}
throw Error('Landscape is still running. Check the simulator and try Stop landscape again.');}catch(e){feedback(b,String(e),true);b.disabled=false}finally{simBusy=false}});

// ---- TD Server / TD Client ---------------------------------------------------------------
let serviceInfo, serviceSetup = {}, serviceBusy = false;
async function serviceDefaults(){
  const d=await invoke('service-defaults'),f=$('serviceForm');serviceSetup=d;
  f.elements.bind.replaceChildren(...d.addresses.map(x=>new Option((x.name||x.label||'')+' — '+x.address,x.address)));
  for(const k of ['bind','publicOrigin','serverUrl','serverCaCert'])f.elements[k].value=d[k]||'';
  // Only what is needed: the TD Server address belongs to "More settings" unless TD Client has no TD Server on this computer.
  $('serverCaField').hidden=component==='server';
  $('moreSettings').open=component==='client'&&d.localServer===false;
  f.elements.otherDevices.checked=!!d.otherDevices;
  showOtherDevices();
}
function browserPort(){try{return Number(new URL($('serviceForm').elements.publicOrigin.value).port)||serviceSetup.browserPort||8765}catch{return serviceSetup.browserPort||8765}}
function showOtherDevices(){
  const f=$('serviceForm'),info=$('otherDevicesInfo'),on=f.elements.otherDevices.checked;
  info.hidden=!on;if(!on)return;
  const address=f.elements.publicOrigin.value;
  info.textContent=component==='client'
    ?'iPad and phone address: '+address+'. Install this certificate on each device first: '+(serviceSetup.rootCertificate||'root.crt')+'.'
    :'Browsers will use '+address+'. In TD Client, tick the same option.';
}
$('otherDevices').addEventListener('change',()=>{
  const f=$('serviceForm'),port=browserPort();
  if(f.elements.otherDevices.checked){
    if(!serviceSetup.lan){f.elements.otherDevices.checked=false;$('otherDevicesInfo').hidden=false;$('otherDevicesInfo').textContent='No Wi-Fi or Ethernet network address was found. Connect this computer to your network first.';return}
    f.elements.publicOrigin.value='https://'+serviceSetup.lan.address+':'+port;
    // TD Client listens on all networks: devices reach it and this computer checks it without a network round trip.
    if(component==='client')f.elements.bind.value='0.0.0.0';
  }else{
    f.elements.publicOrigin.value='https://127.0.0.1:'+port;
    if(component==='client')f.elements.bind.value='127.0.0.1';
  }
  showOtherDevices();
});
function showService(s){
  serviceInfo=s;
  $('serviceStatus').textContent=s.message||(s.running?'Running — HTTPS health check passed':s.configured?'Configured — stopped':'Configuration required');
  $('serviceStatus').classList.toggle('warning',!!s.warning||['old-settings','not-answering','port-busy','address-unavailable','other-td','leftover'].includes(s.state));
  $('serviceAddress').textContent=s.publicOrigin?'Browser address: '+s.publicOrigin:'';
  $('serviceStart').disabled=!s.configured||s.running;
  $('serviceStop').disabled=!(s.running||s.stoppable);
}
async function serviceStatus(){const s=await invoke('service-status');showService(s);$('openOperations').hidden=component!=='client'||!s.running;$('adminRecovery').hidden=component!=='server'||!s.configured}
async function serviceRefresh(){
  if(serviceBusy||$('service').hidden)return;
  try{const s=await invoke('service-status');if(!serviceBusy){showService(s);$('openOperations').hidden=component!=='client'||!s.running}}catch{}
}

$('serviceForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type=submit],button:not([type])');
  if (button.disabled) return;
  button.disabled = true;
  serviceBusy = true;
  clearFeedback($('service'));
  feedback(button, 'Saving configuration…');
  try {
    const input = Object.fromEntries(new FormData(form));
    delete input.otherDevices;
    const result = await invoke('service-configure', input);
    if (result?.rootCertificate) serviceSetup.rootCertificate = result.rootCertificate;
    feedback(button, result?.restarted ? 'Configuration saved. ' + (component === 'client' ? 'TD Client' : 'TD Server') + ' restarted with the new settings.' : 'Configuration saved. Start the background service when ready.');
    await serviceStatus().catch(error => feedback(button, 'Configuration saved. Check status to refresh: ' + error, true));
  } catch (error) {
    feedback(button, String(error), true);
  } finally {
    button.disabled = false;
    serviceBusy = false;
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
    serviceBusy = true;
    clearFeedback($('service'));
    feedback(controls, pending);
    try {
      if (action) await invoke(action);
      await serviceStatus();
      if(id==='serviceStop' && serviceInfo.running)throw Error('The service is still running. Check status and retry.');
      if(id==='serviceStart' && !serviceInfo.running)throw Error('The service did not pass the HTTPS health check.');
      feedback(controls, id==='serviceStart'&&serviceInfo.warning ? 'Service started. ' + serviceInfo.message : success, id==='serviceStart'&&!!serviceInfo.warning);
    } catch (error) {
      feedback(controls, String(error), true);
      await serviceStatus().catch(() => {
        $('serviceStatus').textContent = 'Service status unavailable.';
      });
    } finally {
      $('serviceRefresh').disabled = false;
      serviceBusy = false;
    }
  };
}

$('adminRecoveryForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = sendButton(form);
  if (button.disabled) return;
  button.disabled = true;
  clearFeedback($('service'));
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
  clearFeedback($('service'));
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
