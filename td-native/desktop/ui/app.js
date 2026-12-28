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
  for (const type of ['submit', 'reset']) document.addEventListener(type, event => { if (type === 'submit' && event.target.closest?.('#owner')) return; for (const input of event.target.querySelectorAll?.('input[data-reveal]') || []) input.tdHide?.(); }, true);
  new MutationObserver(records => { for (const record of records) for (const added of record.addedNodes) if (added.nodeType === 1) scan(added); })
    .observe(document.documentElement, {childList: true, subtree: true});
  return scan;
})();
// The button that sends a form (not a show/hide eye inside it).
const sendButton = form => form.querySelector('button:not(.reveal-toggle)');
// Change the page only where a value really changed (the 5-second checks must not re-render anything else).
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const show = (el, visible) => { if (el.hidden === visible) el.hidden = !visible; };
/** The big light and word; when the state changes by itself, earlier action messages no longer apply. */
function setState(light, word, text, color) {
  if (word.textContent === text) return;
  if (!busy && word.textContent !== 'Checking…') clearFeedback(word.closest('section'));
  word.textContent = text; setLight(light, color);
}
const setLight = (el, color) => { const name = 'light' + (color ? ' ' + color : ''); if (el.className !== name) el.className = name; };
function notice(s, error = false) { $('notice').hidden = false; $('notice').textContent = s; $('notice').classList.toggle('error', error); }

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
  for (const region of scope.querySelectorAll('.action-feedback')) { region.textContent = ''; region.classList.remove('error'); }
}
/** Run an action of one button (or a group of buttons): its buttons disabled meanwhile, old messages cleared, the result next to the group. */
async function act(group, pending, work) {
  if (busy) return;
  const buttons = group.matches('button') ? [group] : [...group.querySelectorAll('button')];
  for (const b of buttons) b.disabled = true;
  busy = true;
  clearFeedback(group.closest('section'));
  feedback(group, pending);
  try { const [message, error] = await work(); feedback(group, message, error); }
  catch (error) { feedback(group, String(error).replace(/^Error: /, ''), true); }
  finally { for (const b of buttons) b.disabled = false; busy = false; await refresh(); }
}
let component = '', busy = false, refresh = async () => {};

// ---- TD Owner ------------------------------------------------------------------------------
async function status(){
  const s=await invoke('owner-status');
  // 0.5.7.6: on an empty Owner, Restore comes first; the key ID and the number of issued licences show it is the right authority.
  $('status').textContent=s.initialized?(s.official?'The official owner authority is on this computer.':'An owner authority is on this computer, but it is not the official one trusted by current TD Server builds.'):'No owner authority yet. Moving from another computer? Restore your Owner backup below.';
  $('authority').hidden=!s.initialized;
  if(s.initialized){$('authorityKeyId').textContent=s.keyId||'unreadable';$('authorityOfficial').textContent=s.official?'official TD authority, accepted by TD Server':'not the official authority ('+s.officialKeyId+'): TD Server refuses its licences';$('authorityIssued').textContent=String(s.issued);}
  if(!s.initialized)ownerSaved();
  $('ownerRestore').hidden=s.initialized;$('create').hidden=s.initialized;$('ownerBackup').hidden=!s.initialized;$('prepare').hidden=!s.initialized;$('issue').hidden=!s.initialized;
}
// 0.5.7.8: Owner backups are kept in TD Owner's own folder (~/.transportdesk-owner/backups); restore lists them.
async function ownerSaved(){
  try{const r=await invoke('owner-backups',{});
    $('ownerSaved').replaceChildren(new Option(r.backups.length?'Choose an Owner backup':'No Owner backups in TD Owner’s folder yet',''),...r.backups.map(b=>new Option(b.name+' — '+new Date(b.modified).toLocaleString(),b.path)));
    $('ownerFolder').textContent='TD Owner keeps its backups in '+r.folder+'. An Owner backup copied from another computer can be put there too.';
  }catch(error){$('ownerFolder').textContent=String(error).replace(/^Error: /,'');}
}
// Owner backup (saved in TD Owner's backups folder) and restore (from that folder or a chosen .tdowner file).
$('ownerBackup').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget,button=sendButton(form);if(button.disabled)return;
  const input=Object.fromEntries(new FormData(form));for(const f of form.querySelectorAll('input[data-reveal]'))f.tdHide?.();
  button.disabled=true;feedback(button,'Saving the Owner backup…');
  try{const r=await invoke('owner-backup',input);form.reset();feedback(button,'Owner backup saved: '+r.path+' (key ID '+r.keyId+', '+r.issued+' issued licences). Copy it to a safe place off this computer and keep the backup password and the owner passphrase.');}
  catch(error){feedback(button,String(error).replace(/^Error: /,''),true);}finally{button.disabled=false;}
});
$('ownerRestore').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget,button=sendButton(form);if(button.disabled)return;
  const file=form.elements.file.files[0],saved=form.elements.saved.value,password=form.elements.password.value;for(const f of form.querySelectorAll('input[data-reveal]'))f.tdHide?.();
  button.disabled=true;feedback(button,'Restoring the Owner authority…');
  try{if(!file&&!saved)throw Error('Choose an Owner backup saved by TD Owner, or another TD Owner backup file (.tdowner).');
    if(file&&file.size>50*1024*1024)throw Error('Choose a TD Owner backup file (.tdowner).');
    const r=await invoke('owner-restore',file?{archive:await file.text(),password}:{file:saved,password});form.reset();await status();
    feedback($('status'),'Owner authority restored: key ID '+r.keyId+(r.official?' (official)':' (not the official authority)')+', '+r.issued+' issued licences. Your owner passphrase is the same as before.');}
  catch(error){feedback(button,String(error).replace(/^Error: /,''),true);}finally{button.disabled=false;}
});
for (const [id, action] of [['create', 'owner-create'], ['prepare', 'owner-export'], ['issue', 'owner-issue']]) {
  $(id).addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = sendButton(form);
    if (button.disabled) return;

    // Capture the entered passphrase before changing the input type.
    const input = Object.fromEntries(new FormData(form));
    for (const field of form.querySelectorAll('input[data-reveal]')) field.tdHide?.();
    button.disabled = true;
    feedback(button, 'Processing…');
    try {
      const result = await invoke(action, input);
      form.reset();
      if (result.authority) $('authorityOut').value = result.authority;
      if (result.license) {
        $('result').hidden = false;
        $('key').value = result.license;
        $('adminKey').value = result.admin;
      }
      await status();
      feedback(button, '');
      feedback(form.hidden ? $('status') : button, 'Completed successfully.');
    } catch (error) {
      feedback(button, String(error).replace(/^Error: /, ''), true);
    } finally {
      button.disabled = false;
    }
  });
}
for(const [button,field] of [['copyLicense','key'],['copyAdmin','adminKey']])$(button).onclick=async()=>{const el=$(field);el.focus();el.select();try{await navigator.clipboard.writeText(el.value);feedback($(button),'Key copied successfully.')}catch{feedback($(button),'Key selected. Press Ctrl+C or Command+C to copy.')}};

// ---- TD Simulator ----------------------------------------------------------------------------
const PORT_WORDS = {answering: ['green', 'answering'], silent: ['orange', 'not responding']};
function showSim(s) {
  const word = s.running ? 'Running' : ['stopped', 'port-busy'].includes(s.state) ? 'Stopped' : s.state ? 'Not responding' : 'Checking…';
  setState($('simLight'), $('simWord'), word, {Running: 'green', Stopped: 'red', 'Not responding': 'orange'}[word]);
  const reason = s.running || s.state === 'stopped' ? '' : (s.message || '').replace(/^Not responding: (.)/, (_, c) => c.toUpperCase());
  const message = [reason, s.note].filter(Boolean).join(' ');
  setText($('simMessage'), message); show($('simMessage'), !!message);
  for (const row of $('simSystems').children) {
    const port = Number(row.dataset.port), state = s.systems?.find(x => x.port === port)?.state;
    const [color, text] = PORT_WORDS[state] || (state === 'refused' ? ['red', s.running ? 'not answering' : 'stopped'] : ['', '']);
    setLight(row.firstElementChild, color);
    setText(row.lastElementChild, 'port ' + port + (text ? ' · ' + text : ''));
  }
  // BW landscape: its switch (remembered) and its three lights.
  if (s.bw) {
    $('simBwSwitch').setAttribute('aria-checked', String(s.bw.enabled)); setText($('simBwSwitch'), s.bw.enabled ? 'BW landscape on' : 'BW landscape off');
    window.tdLabParts = {...window.tdLabParts, bw: 'BW ' + (s.bw.enabled ? 'on' : 'off')}; paintLabParts();
    setText($('simBwState'), s.bw.enabled ? (s.running ? (s.bw.message ? 'on · not answering' : 'on · running') : 'on') : 'off');
    for (const row of $('simBwSystems').children) {
      const port = Number(row.dataset.port), state = s.bw.systems?.find(x => x.port === port)?.state;
      const [color, text] = !s.bw.enabled ? ['', 'off'] : PORT_WORDS[state] || (state === 'refused' ? ['red', s.running ? 'not answering' : 'stopped'] : ['', '']);
      setLight(row.firstElementChild, color);
      setText(row.lastElementChild, row.dataset.sid + ' ' + port); row.title = 'port ' + port + (text ? ' · ' + text : '');
    }
  }
  if (s.passwordSet !== undefined) {
    setText($('simPassword'), s.passwordSet ? 'password set in TD setup' : 'password not set yet: TD setup sets it at its first logon');
    show($('simResetWrap'), s.passwordSet);
    if (!s.passwordSet) show($('simConfirm'), false);
  }
  show($('simStart'), !s.running);
  show($('simStop'), !!(s.running || s.stoppable));
  show($('simGenerate'), !!s.running);
  show($('simOrganizer'), !!s.running);
  show($('simCertificates'), !!s.running);
}
async function simStatus() { const s = await invoke('sim-status'); showSim(s); return s.running; }
async function simulatorSso() {
  const form = $('ssoSetup'), toggle = $('ssoToggle'), feedback = $('ssoFeedback');
  let saved;
  function paint(status, fill = false) {
    saved = status;
    toggle.disabled = !status.configured;
    setText(toggle, status.enabled ? 'Turn SSO off' : 'Turn SSO on');
    setText($('ssoState'), !status.enabled ? 'SSO off' : status.ready ? 'SSO ready' : 'SSO on · waiting for provider');
    show($('ssoSheet'), status.configured);
    if (!status.configured || !fill) return;
    for (const name of ['organization','issuer','bind','callback']) form.elements[name].value = status[name];
    for (const [id, name] of [['ssoIssuer','issuer'],['ssoClientId','clientId'],['ssoCallback','callback'],['ssoAcr','acr'],['ssoCa','ca']])
      $(id).value = status[name];
    const previous = $('ssoAccount').value;
    $('ssoAccount').replaceChildren(...status.users.map(user => new Option(user.email + (user.disabled ? ' (disabled)' : ''), user.email)));
    if (status.users.some(user => user.email === previous)) $('ssoAccount').value = previous;
    paintAccount();
  }
  async function run(operation) {
    setText(feedback, '');
    try { await operation(); }
    catch (error) { setText(feedback, String(error)); }
  }
  function hideSecrets() {
    show($('ssoSecrets'), false);
    $('ssoClientSecret').value = '';
    $('ssoOtp').value = '';
    $('ssoQr').replaceChildren();
    show($('ssoQrBox'), false);
    setText($('ssoReveal'), 'Show setup secrets');
  }
  function paintAccount() {
    const user = saved?.users?.find(item => item.email === $('ssoAccount').value);
    setText($('ssoUserToggle'), user?.disabled ? 'Enable account' : 'Disable account');
  }
  $('ssoUserToggle').onclick = () => run(async () => {
    const user = saved.users.find(item => item.email === $('ssoAccount').value);
    if (!user) return;
    hideSecrets();
    paint(await invoke('sso-user', {email: user.email, disabled: !user.disabled}), true);
    setText(feedback, user.disabled ? 'Lab account enabled.' : 'Lab account disabled.');
  });
  $('ssoRotate').onclick = () => run(async () => {
    if (!window.confirm('Replace the provider client secret? Update TD sign-in settings with the new secret.')) return;
    hideSecrets();
    paint(await invoke('sso-rotate'), true);
    setText(feedback, 'Client secret rotated. Show the new secret and update TD sign-in settings.');
  });
  $('ssoEndSessions').onclick = () => run(async () => {
    hideSecrets();
    paint(await invoke('sso-end-sessions'), true);
    setText(feedback, 'The provider is restarting to end its sign-in sessions.');
  });
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button[type=submit], button:not([type])');
    button.disabled = true;
    setText($('ssoSaveFeedback'), 'Saving SSO setup…');
    try {
      hideSecrets();
      const input = Object.fromEntries(new FormData(form));
      input.mfa = form.elements.mfa.checked;
      paint(await invoke('sso-setup', input), true);
      form.elements.password.value = '';
      setText($('ssoSaveFeedback'), 'SSO setup saved.');
    } catch (error) {
      setText($('ssoSaveFeedback'), 'Could not save SSO setup. Check the details and try again. ' + String(error));
    } finally {
      button.disabled = false;
    }
  };
  toggle.onclick = () => run(async () => {
    hideSecrets();
    paint(await invoke('sso-switch', {enabled: !saved.enabled}));
  });
  $('ssoAccount').onchange = () => {hideSecrets();paintAccount();};
  $('ssoReveal').onclick = () => run(async () => {
    if (!$('ssoSecrets').hidden) return hideSecrets();
    const secrets = await invoke('sso-secret', {email: $('ssoAccount').value});
    $('ssoClientSecret').value = secrets.clientSecret;
    $('ssoOtp').value = secrets.otp;
    // Scannable code for the authenticator app (standard otpauth:// key URI), drawn here without any network.
    $('ssoQr').replaceChildren(...(secrets.otpUri && window.TDQR ? [window.TDQR.svg(secrets.otpUri, document)] : []));
    $('ssoQr').dataset.uri = secrets.otpUri || '';
    show($('ssoQrBox'), Boolean(secrets.otpUri));
    show($('ssoSecrets'), true);
    setText($('ssoReveal'), 'Hide setup secrets');
  });
  await run(async () => paint(await invoke('sso-status'), true));
  setInterval(() => {
    if (!document.hidden) invoke('sso-status').then(status => paint(status)).catch(() => {});
  }, 2500);
}
// 0.5.7.3: open a lab page (ticket lists, BTP node queues) in the computer's browser.
async function openLab(page, status) {
  try {
    const r = await invoke('sim-open-lab', {page});
    status.textContent = r.opened ? 'Opened ' + r.url + ' in your browser.' : 'Open ' + r.url + ' in a browser on this computer.';
  } catch (error) { status.textContent = String(error.message || error); }
}
// 0.5.7: lab ticket simulator (pretend Jira on 8791 and ServiceNow on 8792); the switch is remembered across restarts.
async function simulatorTickets() {
  let saved = null;
  const toggle = $('ticketToggle');
  function copyRow(label, value) {
    const row = document.createElement('div'), field = document.createElement('label'), input = document.createElement('input'), copy = document.createElement('button');
    row.className = 'copyrow'; field.textContent = label; input.readOnly = true; input.value = value; field.append(input);
    copy.type = 'button'; copy.className = 'btn2'; copy.textContent = 'Copy';
    copy.onclick = async () => { input.select(); try { await navigator.clipboard.writeText(value); copy.textContent = 'Copied'; } catch { copy.textContent = 'Selected'; } setTimeout(() => { copy.textContent = 'Copy'; }, 1500); };
    row.append(field, copy); return row;
  }
  function paintApi() {
    const api = saved?.api;
    $('ticketCreds').replaceChildren(...(api ? [copyRow('Jira account email', api.jiraEmail), copyRow('Jira API token', api.jiraToken),
      copyRow('ServiceNow user', api.serviceNowUser), copyRow('ServiceNow password', api.serviceNowPassword)] : []));
    const people = saved?.tdPeople || [];
    setText($('ticketPeople'), people.length ? 'TD people in the lab tickets: ' + people.map(person => person.name).join(', ') + '.'
      : 'No TD people found yet. Add people in Transport Desk; they appear in the lab tickets by themselves.');
  }
  function paint(status, fill = false) {
    saved = status;
    const word = !status.enabled ? 'off' : status.answering ? 'answering' : 'starting…';
    setText($('ticketWord'), 'Tickets · Jira 8791 · ServiceNow 8792 · ' + word);
    window.tdLabParts = {...window.tdLabParts, tickets: 'Tickets ' + (status.enabled ? 'on' : 'off')}; paintLabParts();
    setLight($('ticketLight'), !status.enabled ? '' : status.answering ? 'green' : 'orange');
    setText(toggle, status.enabled ? 'Ticket simulator on' : 'Ticket simulator off'); toggle.setAttribute('aria-checked', String(status.enabled));
    if (!fill || !status.configured) return;
    $('ticketJiraLink').value = status.jiraLink; $('ticketSnLink').value = status.serviceNowLink; $('ticketCa').value = status.ca;
    paintApi();
  }
  toggle.onclick = async () => {
    toggle.disabled = true;
    try { paint(await invoke('tickets-switch', {enabled: !saved?.enabled}), true); }
    catch (error) { setText($('ticketWord'), 'Tickets · ' + String(error).replace(/^Error: /, '')); }
    finally { toggle.disabled = false; }
  };
  paint(await invoke('tickets-status'), true);
  setInterval(() => { if (!document.hidden) invoke('tickets-status').then(status => paint(status)).catch(() => {}); }, 2500);
}
// 0.5.7: lab SAP Cloud Transport Management (pretend SAP BTP on 8793); the switch is remembered across restarts.
async function simulatorCtms() {
  let saved = null;
  const toggle = $('ctmsToggle');
  function copyRow(label, value) {
    const row = document.createElement('div'), field = document.createElement('label'), input = document.createElement('textarea'), copy = document.createElement('button');
    row.className = 'copyrow'; field.textContent = label; input.readOnly = true; input.rows = 2; input.value = value; field.append(input);
    copy.type = 'button'; copy.className = 'btn2'; copy.textContent = 'Copy';
    copy.onclick = async () => { input.select(); try { await navigator.clipboard.writeText(value); copy.textContent = 'Copied'; } catch { copy.textContent = 'Selected'; } setTimeout(() => { copy.textContent = 'Copy'; }, 1500); };
    row.append(field, copy); return row;
  }
  function paint(status, fill = false) {
    saved = status;
    const word = !status.enabled ? 'off' : status.answering ? 'answering' : 'starting…';
    setText($('ctmsWord'), 'SAP BTP transports · port 8793 · ' + word);
    window.tdLabParts = {...window.tdLabParts, btp: 'BTP ' + (status.enabled ? 'on' : 'off')}; paintLabParts();
    setLight($('ctmsLight'), !status.enabled ? '' : status.answering ? 'green' : 'orange');
    setText(toggle, status.enabled ? 'Cloud transport simulator on' : 'Cloud transport simulator off'); toggle.setAttribute('aria-checked', String(status.enabled));
    show($('ctmsInfo'), Boolean(status.configured));
    if (!fill || !status.configured) return;
    $('ctmsKeys').replaceChildren(copyRow('Service key (imports allowed), also saved as ' + status.serviceKeyFile, status.serviceKey), copyRow('Export-only service key (imports refused)', status.exportOnlyKey));
    $('ctmsCa').value = status.ca;
  }
  toggle.onclick = async () => {
    toggle.disabled = true;
    try { paint(await invoke('ctms-switch', {enabled: !saved?.enabled}), true); }
    catch (error) { setText($('ctmsWord'), 'SAP BTP transports · ' + String(error).replace(/^Error: /, '')); }
    finally { toggle.disabled = false; }
  };
  $('ctmsUpload').onclick = async () => {
    $('ctmsUpload').disabled = true; setText($('ctmsStatus'), 'Uploading a lab app like a CI/CD pipeline…');
    try { const result = await invoke('ctms-upload', {}); setText($('ctmsStatus'), 'Uploaded transport request ' + result.uploaded.transportRequestId + ' (' + result.uploaded.transportRequestDescription + '); it waits in ' + result.uploaded.queueEntries.map(item => item.nodeName).join(', ') + '.'); }
    catch (error) { setText($('ctmsStatus'), 'Upload failed: ' + String(error).replace(/^Error: /, '') + (saved?.enabled ? '' : ' Turn the cloud transport simulator on first.')); }
    finally { $('ctmsUpload').disabled = false; }
  };
  $('ctmsPage').onclick = () => openLab('ctms', $('ctmsStatus'));
  $('ticketOpenJira').onclick = () => openLab('jira', $('ticketOpenStatus'));
  $('ticketOpenSn').onclick = () => openLab('servicenow', $('ticketOpenStatus'));
  paint(await invoke('ctms-status'), true);
  setInterval(() => { if (!document.hidden) invoke('ctms-status').then(status => paint(status)).catch(() => {}); }, 2500);
}
function simulatorWindow() {
  simulatorSso().catch(() => {});
  simulatorTickets().catch(() => {});
  simulatorCtms().catch(() => {});
  const group = $('simActions');
  refresh = () => simStatus().catch(error => { setText($('simMessage'), 'Could not check the simulator: ' + error); show($('simMessage'), true); });
  // The window shows what is really happening, also when nothing is pressed.
  setInterval(() => { if (!busy && !document.hidden) refresh(); }, 5000);
  $('simStart').onclick = () => act(group, 'Starting DEV, QAS and PRD…', async () => { showSim(await invoke('sim-start')); return ['Landscape started.']; });
  $('simStop').onclick = () => act(group, 'Stopping…', async () => {
    await invoke('sim-stop');
    for (let attempt = 0; attempt < 20; attempt++) { if (!await simStatus()) return ['Landscape stopped.']; await new Promise(r => setTimeout(r, 250)); }
    throw Error('The landscape is still running. Press Stop again.');
  });
  $('simGenerate').onclick = () => act(group, 'Adding 20 test transports…', async () => ['Added ' + (await invoke('sim-generate', {count: 20})).generated + ' test transports.']);
  $('simOrganizer').onclick = () => act(group, 'Opening the Transport Organizer…', async () => {
    const r = await invoke('sim-open-organizer');
    return [r.opened ? 'Transport Organizer opened in your browser (' + r.url + ').' : 'Open ' + r.url + ' in a browser on this computer.'];
  });
  $('simCertificates').onclick = () => act(group, 'Opening certificates…', async () => {const r=await invoke('sim-open-certificates');return ['Open '+r.url+' on this computer to download the public CA files and verify their fingerprints. Start Simulator first.'];});
  $('simBwSwitch').onclick = () => { const on = $('simBwSwitch').getAttribute('aria-checked') !== 'true'; act(group, on ? 'Turning the BW landscape on…' : 'Turning the BW landscape off…', async () => { showSim(await invoke('sim-bw', {enabled: on})); return [on ? 'BW landscape on: BWD, BWQ and BWP.' : 'BW landscape off: its ports are closed.']; }); };
  $('simReset').onclick = () => { clearFeedback($('simulator')); show($('simConfirm'), true); };
  $('simResetNo').onclick = () => show($('simConfirm'), false);
  $('simResetYes').onclick = () => act(group, 'Resetting the TDLAB password…', async () => {
    await invoke('sim-reset-password'); show($('simConfirm'), false);
    return ['TDLAB password reset. TD’s next logon (Save and test in TD setup) sets it again.'];
  });
  return refresh();
}

// ---- TD Server Full Restore (0.5.7.6) ----------------------------------------------------------
let restoreBusy=false;
// 0.5.7.8: the backups TD Server saved in its own backups folder, newest first.
async function savedBackups(){
  const select=$('restoreSaved');if(!select)return;
  try{
    const r=await invoke('full-restore-list',{});
    select.replaceChildren(new Option(r.backups.length?'Choose a backup':'No backups saved by TD Server yet',''),
      ...r.backups.map(b=>new Option(b.name+' — '+new Date(b.modified).toLocaleString()+' — '+(b.size/1048576).toFixed(1)+' MB',b.path)));
    setText($('restoreFolder'),'TD Server keeps its backups in '+r.folder+'. A backup copied from another computer can be put there too.');
  }catch(error){setText($('restoreFolder'),String(error).replace(/^Error: /,''));}
}
function fullRestoreWindow(){
  const form=$('fullRestoreForm'),done=$('restoreDone');let checked=null;
  const steps=['Reading the backup file','Checking the password and the backup','Stopping TD Server and replacing the data (the current data is kept as a checkpoint)','Checking the restored data'];
  const step=(n,text)=>{show($('restoreProgress'),true);$('restoreBar').value=n;setText($('restoreStep'),'Step '+n+' of 4: '+(text||steps[n-1])+'…');};
  const result=(html,error=false)=>{show($('restoreProgress'),false);done.classList.toggle('error',error);done.replaceChildren(...html);show(done,true);};
  const line=text=>{const p=document.createElement('p');p.textContent=text;return p;};
  const list=items=>{const ul=document.createElement('ul');for(const i of items){const li=document.createElement('li');li.textContent=i;ul.append(li);}return ul;};
  const reset=()=>{checked=null;show($('restoreSummary'),false);$('restoreAgree').checked=false;$('restoreNow').disabled=true;};
  form.addEventListener('input',event=>{reset();show(done,false);
    // One source at a time: choosing a file clears the list choice and the other way round.
    if(event.target===form.elements.file&&form.elements.file.files.length)form.elements.saved.value='';
    if(event.target===form.elements.saved&&form.elements.saved.value)form.elements.file.value='';});
  $('restoreCancel').onclick=()=>{reset();form.reset();};
  $('restoreAgree').onchange=()=>{$('restoreNow').disabled=!$('restoreAgree').checked||!checked;};
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(restoreBusy)return;const button=sendButton(form);
    const file=form.elements.file.files[0],saved=form.elements.saved.value,password=form.elements.password.value;
    for(const f of form.querySelectorAll('input[data-reveal]'))f.tdHide?.();
    restoreBusy=busy=true;button.disabled=true;reset();show(done,false);
    try{
      if(!file&&!saved)throw Error('Choose a backup saved by TD Server, or another TD backup file (.tdbak).');
      if(file&&file.size>90*1024*1024)throw Error('Choose a TD backup file (.tdbak) smaller than 90 MB.');
      step(1);const source=file?{archive:await file.text()}:{file:saved};
      step(2);const info=await invoke('full-restore-validate',{...source,password});
      show($('restoreProgress'),false);
      const people=(n,a)=>n+' ('+a+(a===1?' administrator)':' administrators)');
      const c=info.current,row=(label,a,b)=>{const tr=document.createElement('tr');for(const v of [label,a,b]){const td=document.createElement('td');td.textContent=v;tr.append(td);}return tr;};
      $('restoreCompare').replaceChildren(
        row('Organization',info.organization,c.organization||'none'),
        row('Licence',info.licenseId,c.licenseId||'none'),
        row('Made on',new Date(info.createdAt).toLocaleString()+' with TD '+info.version,''),
        row('Backup type',info.mode==='complete'?'Complete environment':'Configuration only',''),
        row('People',people(info.users,info.administrators),c.accessDamaged?'damaged':people(c.users,c.administrators)),
        row('SAP landscapes',String(info.landscapes),''),
        row('Transport requests',String(info.requests),String(c.requests)),
        row('Simulator data',info.simulator?'included':'not included',''));
      $('restoreKept').replaceChildren(...info.kept.map(k=>{const li=document.createElement('li');li.textContent=k;return li;}));
      const warn=[info.licenseChanges?'This backup has a different licence ('+info.organization+') than this installation ('+c.organization+'). The backup’s licence will be used.':'',
        info.running?'TD Server is running. It is stopped for the restore and not started again by itself.':'',
        info.simulator?'Stop TD Simulator before restoring: its data is replaced too.':''].filter(Boolean).join(' ');
      setText($('restoreWarning'),warn);show($('restoreWarning'),!!warn);
      checked={source,password};show($('restoreSummary'),true);$('restoreAgree').focus();
    }catch(error){result([line(String(error).replace(/^Error: /,''))],true);}
    finally{restoreBusy=busy=false;button.disabled=false;}
  });
  $('restoreNow').onclick=async()=>{
    if(!checked||restoreBusy||!$('restoreAgree').checked)return;
    const now=checked;restoreBusy=busy=true;$('restoreNow').disabled=true;show($('restoreSummary'),false);
    try{
      step(3);const r=await invoke('full-restore-apply',{...now.source,password:now.password,confirm:true});
      step(4);
      const items=['Organization: '+r.organization,'People: '+r.users+' ('+r.administrators+(r.administrators===1?' administrator':' administrators')+'). Sign in with the same user IDs and passwords as before.','Transport requests: '+r.requests,
        'Automatic imports are paused. Check Schedule in Transport Desk, then switch them on again.',
        r.simulator?(r.simulatorCheck?.ok?'Simulator data restored and checked: DEV, QAS and PRD present, '+r.simulatorCheck.queuedTransports+' transports waiting in the import queues.':'Simulator data restored, but the check found: '+(r.simulatorCheck?.problems||[]).join(' ')):'Simulator data was not in this backup.',
        ...(r.notes||[])];
      form.reset();checked=null;savedBackups();
      result([line('Restore completed.'),list(items),line(r.simulator?'Next: start TD Simulator, set Company sign-in on or off, then press Start here, then start TD Client.':'Next: press Start here, then start TD Client.')]);
    }catch(error){result([line('Restore failed. Nothing was changed: the data on this computer is as it was before. '+String(error).replace(/^Error: /,''))],true);}
    finally{restoreBusy=busy=false;await refresh();}
  };
  $('undoButton').onclick=()=>{show($('undoConfirm'),true);show($('undoButton'),false);};
  $('undoNo').onclick=()=>{show($('undoConfirm'),false);show($('undoButton'),true);};
  $('undoYes').onclick=async()=>{
    if(restoreBusy)return;restoreBusy=busy=true;show($('undoConfirm'),false);show($('undoButton'),true);
    try{step(3,'Stopping TD Server and putting back the data from before the last restore');await invoke('full-restore-undo',{confirm:true});result([line('The last restore was undone. The data from before it is back. Press Start to start TD Server.')]);}
    catch(error){result([line('Undo failed. Nothing was changed. '+String(error).replace(/^Error: /,''))],true);}
    finally{restoreBusy=busy=false;await refresh();}
  };
}

// ---- TD Server / TD Client -------------------------------------------------------------------
let serviceInfo = {}, serviceSetup = {}, operationsOpen = false, openedAddress='';
const formInput = () => { const input = Object.fromEntries(new FormData($('serviceForm'))); input.otherDevices = $('otherDevices').checked; return input; };
function fillForm(d) {
  const f = $('serviceForm'); serviceSetup = d;
  f.elements.bind.replaceChildren(...d.addresses.map(x => new Option((x.name || x.label || '') + ' — ' + x.address, x.address)));
  for (const k of ['bind', 'publicOrigin', 'serverUrl', 'serverCaCert']) f.elements[k].value = d[k] || '';
  $('otherDevices').checked = !!d.otherDevices;
  showOtherDevices();
}
function showOtherDevices() {
  const on = $('otherDevices').checked, address = serviceSetup.publicOrigin;
  setText($('otherDevicesInfo'), !on ? '' : component === 'client'
    ? 'On the iPad open ' + address + '. First install this certificate on the iPad:'
    : 'Address for iPad and phone: ' + address + '. Tick the same box in TD Client.');
  show($('otherDevicesInfo'), on);
  const fallback=serviceSetup.networkFallback;
  setText($('networkFallback'),fallback?'Current IP fallback: '+address.replace(new URL(address).hostname,fallback):'');
  show($('networkFallback'),on&&!!fallback);
  show($('showCertificate'), on && component === 'client');
}
const WORDS = {running: ['green', 'Running'], stopped: ['red', 'Stopped'], unconfigured: ['red', 'Stopped'], 'port-busy': ['red', 'Stopped'], 'address-unavailable': ['red', 'Stopped']};
function showService(s) {
  const previous=serviceInfo; serviceInfo = s;
  if(s.configured&&serviceSetup.saved&&(s.publicOrigin!==serviceSetup.publicOrigin||s.serverUrl!==serviceSetup.serverUrl||s.bind!==serviceSetup.bind||s.networkFallback!==serviceSetup.networkFallback)){
    invoke('service-defaults').then(d=>{if(!busy)fillForm(d)}).catch(()=>{});
  }
  let operationFailure='';
  if(operationsOpen&&(!s.running||s.state==='server-unavailable'||(previous.publicOrigin&&s.publicOrigin!==previous.publicOrigin)||(previous.networkFallback&&previous.networkFallback!==s.networkFallback&&openedAddress.includes(previous.networkFallback)))){
    operationsOpen=false;
    window.__TAURI__.core.invoke('close_operations').catch(()=>{});
    operationFailure=s.running&&s.state!=='server-unavailable'?'The network address changed. Press Open Transport Desk to reconnect.':(s.message||'Transport Desk is not reachable. Start TD Server and TD Client.');
  }
  const [color, word] = WORDS[s.state] || ['orange', 'Not responding'];
  setState($('svcLight'), $('svcWord'), word, color);
  const where = s.bind === '0.0.0.0' ? 'listening on all networks' : s.bind === '127.0.0.1' ? 'this computer only' : 'listening on ' + s.bind;
  const detail = s.running ? [s.url, where, component === 'client' && s.state === 'running' ? 'connected to TD Server' : '', s.pid ? 'process ' + s.pid : ''].filter(Boolean).join(' · ') : '';
  setText($('svcDetail'), detail); show($('svcDetail'), !!detail);
  const message = s.restorePending ? 'Restore waiting. Stop TD Simulator and TD Server, then start TD Server to apply the validated backup.' : s.state === 'unconfigured' ? (component==='server' && s.firstInstall===true ? 'Choose New installation, or use Full Restore below to bring back a backup. Review More settings if needed.' : 'Press Start to use the settings under More settings.') : s.warning || !['running', 'stopped'].includes(s.state) ? s.message || '' : '';
  setText($('svcMessage'), message); show($('svcMessage'), !!message);
  show($('openOperations'), component === 'client' && !!s.running);
  show($('initialInstall'), component==='server' && s.firstInstall===true && !s.running && !s.stoppable);
  show($('serviceStart'), !s.running && !(component==='server' && s.firstInstall===true));
  show($('serviceStop'), !!(s.running || s.stoppable));
  show($('adminRecovery'), component === 'server' && !!s.configured);
  // 0.5.7.6: Full Restore is always offered in TD Server's window (new, configured, broken or locked-out installations).
  // The Full Restore button is always in the main buttons; the restore panel opens below it.
  show($('fullRestoreOpen'), component === 'server');
  show($('undoOpen'), component === 'server' && !!s.checkpoint);
  if (component === 'server') {
    show($('undoRestore'), !!s.checkpoint && !restoreBusy);
    if (s.checkpoint) setText($('undoInfo'), 'Last restore: ' + new Date(s.checkpoint.at).toLocaleString() + (s.checkpoint.source?.organization ? ' from a backup of ' + s.checkpoint.source.organization : '') + '. The data it replaced is kept until the next restore.');
  }
  if(operationFailure)feedback($('svcActions'),operationFailure,true);
}
async function save(input) {
  const result = await invoke('service-configure', input);
  fillForm(result);
  return result;
}
function serviceWindow() {
  const group = $('svcActions'), name = component === 'client' ? 'TD Client' : 'TD Server';
  refresh = async () => { try {
    showService(await invoke('service-status'));
    if(component==='client'){
      const failure=await window.__TAURI__.core.invoke('operations_error').catch(()=>null);
      if(failure){operationsOpen=false;feedback(group,failure,true);}
    }
  } catch (error) { setText($('svcMessage'), 'Status unavailable: ' + error); show($('svcMessage'), true); } };
  setInterval(() => { if (!busy && (!document.hidden||operationsOpen)) refresh(); }, 5000);
  $('serviceStart').onclick = () => act(group, 'Starting and checking HTTPS…', async () => {
    if (!serviceInfo.configured) await save(formInput());
    const s = await invoke('service-start'); showService(s);
    if (!s.running) throw Error(name + ' did not pass the HTTPS health check.');
    return [s.warning ? 'Started. ' + s.message : 'Started.', !!s.warning];
  });
  $('serviceStop').onclick = () => act(group, 'Stopping…', async () => {
    const s = await invoke('service-stop'); showService(s);
    if (s.running) throw Error(name + ' is still running. Try Stop again.');
    return [s.restored?'Restore completed. '+(s.simulatorRestored?'Start TD Simulator, then TD Server.':'Start TD Server.'):'Stopped.'];
  });
  $('openOperations').onclick = () => act(group, 'Opening Transport Desk…', async () => {
    openedAddress=await window.__TAURI__.core.invoke('open_operations', {url: serviceInfo.publicOrigin})||serviceInfo.publicOrigin;
    operationsOpen=true;
    return ['Transport Desk is opening.'];
  });
  // The one choice for other devices is saved at once (and a running copy restarts with it).
  $('otherDevices').addEventListener('change', () => busy ? ($('otherDevices').checked = !$('otherDevices').checked) : act(group, 'Saving…', async () => {
    try { const r = await save(formInput()); return [r.restarted ? name + ' restarted with the new settings.' : 'Saved.']; }
    catch (error) { fillForm(await invoke('service-defaults')); throw error; }   // show what is really saved
  }));
  $('serviceForm').addEventListener('submit', event => {
    event.preventDefault();
    act(sendButton(event.currentTarget), 'Saving configuration…', async () => {
      const input=formInput();if(!serviceSetup.networkMode||serviceSetup.networkMode!=='automatic'||['bind','publicOrigin','serverUrl','serverCaCert'].some(k=>input[k]!==String(serviceSetup[k]||'')))delete input.otherDevices;
      const r = await save(input);
      return [r.restarted ? 'Configuration saved. ' + name + ' restarted with the new settings.' : 'Configuration saved.'];
    });
  });
  $('showCertificate').onclick = () => act($('showCertificate'), 'Finding the certificate…', async () => {
    const r = await invoke('service-show-certificate');
    return [(r.shown ? 'Shown in ' + (navigator.platform.startsWith('Mac') ? 'Finder' : navigator.platform.startsWith('Win') ? 'File Explorer' : 'your file manager') + ': ' : 'The certificate file is ') + r.path];
  });
  $('newInstallChoice').onclick=()=>{show($('newInstallForm'),true);};
  const openRestore=()=>{show($('newInstallForm'),false);show($('fullRestore'),true);savedBackups();$('fullRestore').scrollIntoView({behavior:'smooth',block:'start'});$('fullRestoreForm').elements.saved.focus();};
  $('restoreChoice').onclick=openRestore;$('fullRestoreOpen').onclick=openRestore;
  $('undoOpen').onclick=()=>{openRestore();$('undoButton').click();$('undoRestore').scrollIntoView({behavior:'smooth',block:'center'});};
  $('fullRestoreClose').onclick=()=>{if(!restoreBusy)show($('fullRestore'),false);};
  $('newInstallForm').addEventListener('submit',event=>{
    event.preventDefault();const form=event.currentTarget;
    act(sendButton(form),'Validating keys…',async()=>{await invoke('install-new',Object.fromEntries(new FormData(form)));form.reset();await refresh();feedback(group,'Installation activated. Start TD Server, then TD Client.');return ['Installation activated.'];});
  });
  fullRestoreWindow();
  $('adminRecoveryForm').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    act(sendButton(form), 'Resetting password…', async () => {
      const result = await invoke('recover-administrator', Object.fromEntries(new FormData(form)));
      form.reset();
      return ['Password reset for ' + result.userId + '. Start TD Server, then sign in.'];
    });
  });
  $('serverCaField').hidden = component === 'server';
  return invoke('service-defaults').then(d => { fillForm(d); $('moreSettings').open = component === 'client' && d.localServer === false; }).then(refresh);
}

(async () => {
  const info = await invoke('inspect');
  component = info.component;
  const title = 'TD ' + component[0].toUpperCase() + component.slice(1);
  $('title').textContent = title; document.title = title;
  if (component === 'owner') { $('owner').hidden = false; await status(); notice('Ready. Private keys stay on this computer.'); return; }
  $('notice').hidden = true;
  if (component === 'simulator') { $('simulator').hidden = false; await simulatorWindow(); }
  else { $('service').hidden = false; await serviceWindow(); }
})().catch(e => notice(String(e), true));

let size = 0;
try { size = Number(localStorage.getItem('td-text-size') || 0); } catch {}
function applySize() { size = [0, 1, 2].includes(size) ? size : 0; document.documentElement.style.fontSize = [16, 18, 20][size] + 'px'; $('textSize').textContent = ['A', 'A+', 'A++'][size]; }
applySize();
$('textSize').onclick = () => { size = (size + 1) % 3; try { localStorage.setItem('td-text-size', String(size)); } catch {} applySize(); };

// 0.5.7: the optional lab parts (BW landscape, ticket simulator) sit in one collapsed section; its title says what is on.
function paintLabParts() { const parts = window.tdLabParts || {}; const el = document.getElementById('labPartsState'); if (el) el.textContent = [parts.bw || 'BW off', parts.tickets || 'Tickets off', parts.btp || 'BTP off'].join(' · '); }
