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
async function status(){const s=await invoke('owner-status');$('status').textContent=s.initialized?'Existing owner authority detected.':'No owner authority yet.';$('create').hidden=s.initialized;$('prepare').hidden=!s.initialized;$('issue').hidden=!s.initialized}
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
  $('simBwSwitch').onclick = () => { const on = $('simBwSwitch').getAttribute('aria-checked') !== 'true'; act(group, on ? 'Turning the BW landscape on…' : 'Turning the BW landscape off…', async () => { showSim(await invoke('sim-bw', {enabled: on})); return [on ? 'BW landscape on: BWD, BWQ and BWP.' : 'BW landscape off: its ports are closed.']; }); };
  $('simReset').onclick = () => { clearFeedback($('simulator')); show($('simConfirm'), true); };
  $('simResetNo').onclick = () => show($('simConfirm'), false);
  $('simResetYes').onclick = () => act(group, 'Resetting the TDLAB password…', async () => {
    await invoke('sim-reset-password'); show($('simConfirm'), false);
    return ['TDLAB password reset. TD’s next logon (Save and test in TD setup) sets it again.'];
  });
  return refresh();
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
  const message = s.restorePending ? 'Restore waiting. Stop TD Simulator and TD Server, then start TD Server to apply the validated backup.' : s.state === 'unconfigured' ? (component==='server' && s.firstInstall===true ? 'Choose New installation or Restore backup. Review More settings if needed.' : 'Press Start to use the settings under More settings.') : s.warning || !['running', 'stopped'].includes(s.state) ? s.message || '' : '';
  setText($('svcMessage'), message); show($('svcMessage'), !!message);
  show($('openOperations'), component === 'client' && !!s.running);
  show($('initialInstall'), component==='server' && s.firstInstall===true && !s.running && !s.stoppable);
  show($('serviceStart'), !s.running && !(component==='server' && s.firstInstall===true));
  show($('serviceStop'), !!(s.running || s.stoppable));
  show($('adminRecovery'), component === 'server' && !!s.configured);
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
  $('newInstallChoice').onclick=()=>{show($('newInstallForm'),true);show($('initialRestoreForm'),false);};
  $('restoreChoice').onclick=()=>{show($('initialRestoreForm'),true);show($('newInstallForm'),false);};
  $('newInstallForm').addEventListener('submit',event=>{
    event.preventDefault();const form=event.currentTarget;
    act(sendButton(form),'Validating keys…',async()=>{await invoke('install-new',Object.fromEntries(new FormData(form)));form.reset();await refresh();feedback(group,'Installation activated. Start TD Server, then TD Client.');return ['Installation activated.'];});
  });
  const restore=$('initialRestoreForm');let valid=null;
  restore.addEventListener('input',()=>{valid=null;$('initialRestoreConfirm').disabled=true;});
  restore.addEventListener('submit',event=>{
    event.preventDefault();const button=event.submitter,file=restore.elements.file.files[0],password=restore.elements.password.value,setupKey=restore.elements.setupKey.value;
    act(button,button.value==='validate'?'Validating backup…':'Restoring…',async()=>{
      if(!file||file.size>90*1024*1024)throw Error('Choose a TD backup smaller than 90 MB.');
      const archive=await file.text();
      if(button.value==='validate'){
        valid=null;$('initialRestoreConfirm').disabled=true;
        const info=await invoke('install-validate',{archive,password,setupKey});valid={file,password,setupKey};$('initialRestoreConfirm').disabled=false;
        return ['Validated: '+info.organization+' · '+info.mode+' · Simulator '+(info.simulator?'included':'not included')];
      }
      if(!valid||valid.file!==file||valid.password!==password||valid.setupKey!==setupKey)throw Error('Validate the backup again.');
      if(!confirm('Restore this environment? Stop TD Simulator before proceeding.'))return ['Restore cancelled.'];
      const r=await invoke('install-restore',{archive,password,setupKey,confirm:true});restore.reset();valid=null;await refresh();
      feedback(group,'Restored '+r.organization+'. '+(r.simulator?'Start TD Simulator, then ':'')+'Start TD Server.');return ['Restored.'];
    });
  });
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
