'use strict';
// Transport Desk browser app (0.5.6 redesign): company-first screens in SAP Fiori light look.
// Rules: every screen fits one iPad portrait screen; only what is needed now; messages stay next to their button;
// lists are updated in place (never rebuilt under a finger); nothing typed is cleared by a refresh or a failure.

const $ = selector => document.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
let session = null, setup = null, work = null, view = '';

// ---- Small helpers -----------------------------------------------------------------------------------------
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
async function api(path, data) {
  const response = await fetch(path, data ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)} : {cache: 'no-store'});
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && session?.user && path !== '/api/session') api('/api/session').then(current => {
      if (!current.user || current.user.id !== session?.user?.id) location.reload();
    }).catch(() => {});
    throw Object.assign(new Error(result.error || 'Transport Desk did not answer. Try again.'), {status: response.status, diagnostic:result.diagnostic});
  }
  return result;
}
const put = (element, text) => { text = text ?? ''; if (element.textContent !== text) element.textContent = text; };
const show = (element, visible) => { if (element.hidden === visible) element.hidden = !visible; };
const say = (element, text, kind = '') => { put(element, text); element.classList.toggle('error', kind === 'error'); element.classList.toggle('ok', kind === 'ok'); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);
// "today 09:40", "yesterday 08:15", "9 Dec 14:30"
const timeFormat = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit'}), dayFormat = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short'});
function whenShort(value, today = false) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  const time = timeFormat.format(date);
  return days === 0 ? (today ? 'today ' : '') + time : days === 1 ? 'yesterday ' + time : dayFormat.format(date) + ' ' + time;
}
// A button that works once per tap: busy while its task runs; the message stays next to it.
async function busy(button, status, working, task) {
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true'); button.disabled = true;
  if (status) say(status, working);
  try { await task(); }
  catch (failure) { if (status) say(status, failure.message, 'error'); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); }
}
// Keeps one element per key; creates and removes only what changed; moves an element only when the order changed.
function syncList(container, items, keyOf, make, update, emptyText = '') {
  const existing = new Map($$(':scope > [data-key]', container).map(child => [child.dataset.key, child]));
  const wanted = items.map(item => {
    const key = keyOf(item);
    let element = existing.get(key);
    if (!element) { element = make(item); element.dataset.key = key; }
    existing.delete(key);
    update(element, item);
    return element;
  });
  for (const element of existing.values()) element.remove();
  let empty = container.querySelector(':scope > .empty');
  if (wanted.length || !emptyText) empty?.remove();
  else if (!empty) container.append(empty = node('p', emptyText, 'empty note pad'));
  else put(empty, emptyText);
  wanted.forEach((element, index) => { if (container.children[index] !== element) container.insertBefore(element, container.children[index] || null); });
}
// Typing marks a field as the person's own: refreshes never overwrite it.
document.addEventListener('input', event => { if (event.target.matches('input,select')) event.target.dataset.touched = '1'; }, true);
const prefill = (field, value) => { if (field && !field.dataset.touched && value != null && field.value !== String(value)) field.value = String(value); };
const untouch = (...fields) => { for (const field of fields) delete field.dataset.touched; };

// Show / hide password: an eye button in every password field, also in fields added later. Tapping it keeps the
// typed value, the focus and the cursor, never submits a form and never moves the layout.
(() => {
  const icon = open => '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>' + (open ? '' : '<path d="M3 3l18 18"/>') + '</svg>';
  function fit(input) {
    if (input.dataset.reveal) return;
    input.dataset.reveal = '1';
    const wrap = node('span', '', 'reveal'), toggle = node('button', '', 'reveal-toggle');
    toggle.type = 'button';
    const paint = shown => { const label = shown ? 'Hide password' : 'Show password'; toggle.setAttribute('aria-label', label); toggle.title = label; toggle.setAttribute('aria-pressed', String(shown)); toggle.innerHTML = icon(!shown); };
    paint(false);
    input.before(wrap); wrap.append(input, toggle);
    input.tdHide = () => { if (input.type !== 'password') { input.type = 'password'; paint(false); } };
    let hadFocus = false;
    toggle.addEventListener('pointerdown', () => { hadFocus = document.activeElement === input; });
    toggle.addEventListener('mousedown', event => event.preventDefault());
    toggle.addEventListener('click', event => {
      event.preventDefault();
      const focused = hadFocus || document.activeElement === input, start = input.selectionStart, end = input.selectionEnd;
      const shown = input.type === 'password';
      input.type = shown ? 'text' : 'password'; paint(shown);
      if (focused) { input.focus({preventScroll: true}); try { input.setSelectionRange(start, end); } catch {} }
      hadFocus = false;
    });
  }
  const scan = root => { if (root.matches?.('input[type=password]')) fit(root); root.querySelectorAll?.('input[type=password]').forEach(fit); };
  scan(document);
  document.addEventListener('submit', event => { for (const input of event.target.querySelectorAll?.('input[data-reveal]') || []) input.tdHide?.(); }, true);
  new MutationObserver(records => { for (const record of records) for (const added of record.addedNodes) if (added.nodeType === 1) scan(added); })
    .observe(document.documentElement, {childList: true, subtree: true});
})();
// The button that sends a form (not a show/hide eye inside it).
const sendButton = form => form.querySelector('button:not(.reveal-toggle):not([type=button])');
// 0.5.7: a ticket number as a link to Jira, ServiceNow or the company's ticket system (opens in a new tab).
function paintTicket(holder, ticket, url, prefix = 'Ticket ') {
  const key = ticket ? prefix + ticket + ' ' + (url || '') : '';
  if (holder.dataset.ticket === key) return;
  holder.dataset.ticket = key;
  holder.replaceChildren();
  if (!ticket) return;
  if (prefix) holder.append(prefix);
  if (!url) { holder.append(ticket); return; }
  const link = node('a', ticket); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
  holder.append(link);
}
const ticketPattern = /^[A-Za-z0-9._-]{1,40}$/;

// Text size: A, A+, A++ (16, 18, 20 px), remembered on this device.
(() => {
  const sizes = [['normal', 'A'], ['large', 'A+'], ['extra', 'A++']], root = document.documentElement;
  let size = 'normal';
  try { size = localStorage.getItem('td-text-size') || size; } catch {}
  const apply = () => { const [key, label] = sizes.find(item => item[0] === size) || sizes[0]; root.dataset.text = key; put($('#text-size'), label); };
  $('#text-size').addEventListener('click', () => {
    size = sizes[(sizes.findIndex(item => item[0] === size) + 1) % sizes.length][0];
    try { localStorage.setItem('td-text-size', size); } catch {}
    apply();
  });
  apply();
})();

// ---- Pages, menu and session --------------------------------------------------------------------------------
const pages = ['first-start', 'sign-in', 'set-password', 'password-view', 'transports', 'schedule', 'people', 'reports', 'backup', 'setup'];
function showPage(name) {
  if (view === 'setup' && name !== view) { renderSequence++; shown = -1; }
  view = name;
  for (const page of pages) show($('#' + page), page === name);
  for (const button of $$('#menu button')) { if (button.dataset.view === name) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); }
  $('#user-menu').hidden = true;
  if (name !== 'transports') { decided.clear(); say($('#decision-feedback'),''); }
  if (name === 'people') $('#people-home').append($('#people-panel'));
  window.scrollTo(0, 0);
  paintBanner();
}
function paintBanner(current = setup) {
  const banner = $('#banner');
  const admin = session?.user?.admin;
  const locked = Boolean(current && !current.operational);
  const reviewing = view === 'setup' && shown === 3;
  const recovery = Boolean(admin && current?.commissioned && locked && !current.startupRunning && !reviewing);
  const text = !session?.user || !locked ? '' : current.startupRunning
    ? 'TD is checking SAP and email after a restart. Imports and approvals wait until it finishes.'
    : admin ? (current.commissioned && !reviewing ? current.lockReason : '')
      : current.lockReason || 'Transport Desk is paused until an administrator confirms the setup.';
  banner.classList.toggle('pause-recovery', recovery);
  show($('#pause-heading'), recovery);
  show(banner, Boolean(text) || recovery);
  put($('#pause-reason'), text);
  show($('#banner-action'), recovery);
}
async function initialize() {
  session = await api('/api/session');
  if(session.restorePending){show($('#menu'),false);showPage('sign-in');say($('#sign-in-status'),'Restore waiting. Stop TD Simulator and TD Server, then start TD Server.','ok');show($('#local-sign-in'),false);show($('#sso-sign-in'),false);return;}
  const user = session.user, params = new URLSearchParams(location.search);
  // The organization the licence was issued to, next to the logo (nothing before a licence is activated).
  const organization = session.licensing?.activated ? session.licensing.license?.issuedTo || '' : '';
  put($('#org-name'), organization); $('#org-name').title = organization; show($('#org-name'), Boolean(organization));
  show($('#menu'), false); show($('#avatar'), Boolean(user)); show($('#user-name'), false);
  if (params.has('set-password') && session.licensing.activated && !session.bootstrapRequired) return showPage('set-password');
  if (!session.licensing.activated || session.bootstrapRequired) {
    show($('#license-field'), !session.licensing.activated);
    return showPage('first-start');
  }
  if (!user) return showSignIn(params);
  put($('#avatar'), user.name.split(/\s+/).map(word => word[0]).join('').slice(0, 2).toUpperCase());
  $('#avatar').title = user.name;
  put($('#user-name'), user.name + (user.sapUserId && user.sapUserId !== user.id ? ' (' + user.sapUserId + ')' : user.authType === 'local' ? ' (' + user.id + ')' : ''));
  show($('#change-password'), user.authType === 'local');
  setup = await api('/api/setup');
  const commissioned = !user.admin || Boolean(setup.commissioned);
  for(const b of $$('#menu button'))show(b,user.admin||['transports','schedule'].includes(b.dataset.view));
  show($('#menu'),roles(user).mover && commissioned);
  show($('#user-name'), !user.admin);
  if (user.admin && !commissioned) return openSetup();
  await openTransports();
}
function paintSignInOptions(params) {
  const sso = session.ssoAvailable;
  show($('#sso-sign-in'), sso);
  show($('#local-sign-in'), !sso);
  put($('#sso-button'), session.ssoButton || 'Sign in with your company account');
  const notEnrolled = params.get('reason') === 'not-enrolled';
  show($('#sso-note'), params.has('sso') && params.get('sso') !== 'unavailable');
  put($('#sso-note'), notEnrolled ? 'Your company account is not set up in Transport Desk yet. Ask your administrator.' : 'Your company sign-in needs your attention. Try again.');
}
function showSignIn(params) {
  paintSignInOptions(params);
  let result = '';
  try { result = sessionStorage.getItem('td-sign-out-result') || ''; sessionStorage.removeItem('td-sign-out-result'); } catch {}
  say($('#sign-in-status'), result === 'password' ? 'Password changed. Sign in with your new password.' : result ? 'Signed out.' : session.ssoConfigured && !session.ssoAvailable ? 'Company sign-in is unavailable. Use your local TD account.' : '', 'ok');
  showPage('sign-in');
}
for (const button of $$('#menu button')) button.addEventListener('click', () => {
  const target = button.dataset.view;
  if (target === 'transports') openTransports();
  if (target === 'people') openPeople().catch(error => say($('#people .sub'),error.message,'error'));
  if (target === 'schedule') openSchedule();
  if (target === 'reports') openReports();
  if (target === 'backup' && session?.user?.admin) { showPage('backup'); backupStatus(); }
  if (target === 'setup') openSetup();
});
$('#banner-action').addEventListener('click', () => openSetup(3));
$('#avatar').addEventListener('click', () => { const menu = $('#user-menu'); menu.hidden = !menu.hidden; $('#avatar').setAttribute('aria-expanded', String(!menu.hidden)); });
document.addEventListener('click', event => { if (!event.target.closest('.user')) $('#user-menu').hidden = true; });
$('#sign-out').addEventListener('click', async () => {
  await api('/auth/logout', {}).catch(() => {});
  try { sessionStorage.setItem('td-sign-out-result', '1'); } catch {}
  location.replace('/');
});

// 0.5.7.6: say before the backup whether TD Simulator's data will be in it.
let simulatorRunning=null;
async function backupStatus(){
  const note=$('#backup-simulator-note');
  try{const s=await api('/api/admin/backup/status');simulatorRunning=s.simulatorRunning;
    say(note,s.simulatorRunning?'TD Simulator is running: a complete backup includes its DEV, QAS and PRD data.':'TD Simulator is not running: a complete backup will not include simulator data. Start TD Simulator first if you want it included.',s.simulatorRunning?'ok':'error');}
  catch(error){simulatorRunning=null;say(note,error.message,'error');}
}
// Backup secrets travel over HTTPS to the server; only the encrypted archive is downloaded.
$('#backup-export').addEventListener('submit', event => {
  event.preventDefault(); const form=event.currentTarget,button=event.submitter;
  busy(button,$('#backup-export-status'),'Encrypting backup…',async()=>{
    const {password,confirmPassword}=form.elements;
    if(password.value!==confirmPassword.value)throw Error('Enter the same backup password twice.');
    if(button.value==='complete'){await backupStatus();if(simulatorRunning===false&&!confirm('TD Simulator is not running, so its data will not be in this backup. Make the backup without simulator data?'))return say($('#backup-export-status'),'Backup cancelled. Start TD Simulator, then export again.','error');}
    const result=await api('/api/admin/backup/export',{mode:button.value,password:password.value});
    // 0.5.7.8: TD Server keeps the backup in its own backups folder; a copy on this device is optional (for example an iPad).
    password.value=confirmPassword.value='';
    const status=$('#backup-export-status');
    say(status,'Backup saved on the TD Server computer: '+result.savedAs+'. Simulator '+(result.simulator?'included.':'not included.'),'ok');
    const url=URL.createObjectURL(new Blob([result.archive],{type:'application/octet-stream'}));
    const link=node('a','Download a copy to this device'); link.href=url; link.download=result.savedAs.split(/[\\/]/).pop(); link.id='backup-download';
    $('#backup-download')?.remove(); status.after(link);
  });
});
let validatedBackup=null;
const restoreForm=$('#backup-restore');
restoreForm.addEventListener('input',()=>{validatedBackup=null;$('#backup-confirm').disabled=true;});
restoreForm.addEventListener('submit',event=>{
  event.preventDefault();const button=event.submitter;
  busy(button,$('#backup-restore-status'),button.value==='validate'?'Validating backup…':'Preparing restore…',async()=>{
    const file=restoreForm.elements.file.files[0],password=restoreForm.elements.password.value;
    if(!file||file.size>90*1024*1024)throw Error('Choose a TD backup smaller than 90 MB.');
    const archive=await file.text();
    if(button.value==='validate'){
      validatedBackup=null;$('#backup-confirm').disabled=true;
      const info=await api('/api/admin/backup/validate',{archive,password});
      validatedBackup={file,password};$('#backup-confirm').disabled=false;
      say($('#backup-restore-status'),info.organization+' · '+info.mode+' · '+new Date(info.createdAt).toLocaleString()+' · Simulator '+(info.simulator?'included':'not included')+'. Validated.','ok');
    }else{
      if(!validatedBackup||validatedBackup.file!==file||validatedBackup.password!==password)throw Error('Validate the backup again first.');
      if(!confirm('Replace this environment with the validated backup? All current data will be replaced. Stop TD Simulator and TD Server, then start TD Server to apply.'))return;
      await api('/api/admin/backup/restore',{archive,password,confirm:true});
      restoreForm.reset();validatedBackup=null;
      say($('#backup-restore-status'),'Restore prepared. Stop TD Simulator and TD Server, then start TD Server. Sign in again after startup.','ok');
      setTimeout(()=>{$('#backup-confirm').disabled=true;},0);
    }
  });
});
// First start: one screen, one call; both keys are checked by TD Server before anything is saved.
$('#first-start-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  busy(sendButton(form), $('#first-start-status'), 'Activating and creating the administrator…', async () => {
    const data = Object.fromEntries(new FormData(form));
    await api('/auth/first-start', data);
    form.reset();
    await initialize();
  });
});
$('#local-sign-in').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  busy(sendButton(form), $('#sign-in-status'), 'Signing in…', async () => {
    await api('/auth/local', Object.fromEntries(new FormData(form)));
    form.reset(); say($('#sign-in-status'), '');
    history.replaceState(null, '', '/');
    await initialize();
  });
});
$('#set-password-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget, token = new URLSearchParams(location.search).get('set-password');
  busy(sendButton(form), $('#set-password-status'), 'Saving your password…', async () => {
    await api('/auth/set-password', {token, password: form.elements.password.value});
    form.reset();
    history.replaceState(null, '', '/');
    await initialize();
  });
});
// Change password (local accounts): afterwards TD signs out and the person signs in with the new password.
let returnTo = 'transports';
$('#change-password').addEventListener('click', () => { returnTo = view; showPage('password-view'); $('#password-form [name=currentPassword]').focus(); });
$('#password-cancel').addEventListener('click', () => { $('#password-form').reset(); say($('#password-status'), ''); returnTo === 'transports' ? openTransports() : showPage(returnTo); });
$('#password-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  busy(sendButton(form), $('#password-status'), 'Changing your password…', async () => {
    const data = Object.fromEntries(new FormData(form));
    await api('/auth/password', {...data, confirmPassword: data.password});
    form.reset();
    try { sessionStorage.setItem('td-sign-out-result', 'password'); } catch {}
    location.replace('/');
  });
});

// ---- Transports: requester, My Approvals, mover -------------------------------------------------------------
const decided = new Map();          // decisions made on this page: the card keeps its result until the view is left
const ticked = new Set();           // requester: ticked released transports (routeId + transport)
const unticked = new Set();         // mover: approved transports someone unticked (the exception)
const expanded = new Map();         // queue cards opened or closed by hand
const importing = new Map();        // mover: requestId -> {state, text} while and after Import All
const showAll = new Set();          // lists opened to show every row
const FINISHED = ['imported', 'warnings', 'failed', 'withdrawn', 'rejected'];
const roles = user => { const values = Object.values(user.permissions || {}).flat(); return {requester: values.includes('request'), mover: user.admin || values.includes('import'), approver: values.some(value => !['request', 'import'].includes(value))}; };

async function openTransports() {
  showPage('transports');
  await refreshWork().catch(notice);
}
// A message that belongs to no button (the page could not load).
function notice(failure) { say($('#message'), failure ? failure.message : '', 'error'); show($('#message'), Boolean(failure)); }
let refreshId = 0;
async function refreshWork() {
  const id = ++refreshId;
  try {
    const fresh = await api('/api/dev');
    if (id !== refreshId || view !== 'transports') return;
    work = typeof landscapeView === 'function' ? landscapeView(fresh) : fresh; // 0.5.7: landscape chips (landscapes.js)
  }
  catch (failure) {
    if (id !== refreshId || view !== 'transports') return;
    if (failure.status !== 423) throw failure;
    work = null; setup = await api('/api/setup');
  }
  if (work) setup = setup && !setup.operational ? await api('/api/setup') : setup;
  paintBanner();
  keepInPlace(paintWork);
  live.refreshes++;
}
function collapsible(card, key, open) {
  const head = card.querySelector('.qhead'), body = card.querySelector('.qbody');
  const isOpen = expanded.has(key) ? expanded.get(key) : open;
  head.setAttribute('aria-expanded', String(isOpen));
  if (body) show(body, isOpen);
  if (!head.dataset.wired) { head.dataset.wired = '1'; head.addEventListener('click', () => { expanded.set(key, head.getAttribute('aria-expanded') !== 'true'); paintWork(); }); }
}
function limited(list, key, button, size = 4) {
  show(button, list.length > size);
  put(button, showAll.has(key) ? 'Show fewer' : 'Show all ' + list.length);
  if (!button.dataset.wired) { button.dataset.wired = '1'; button.addEventListener('click', () => { if (showAll.has(key)) showAll.delete(key); else showAll.add(key); paintWork(); }); }
  return showAll.has(key) ? list : list.slice(0, size);
}
function paintWork() {
  const user = session.user, is = roles(user), page = $('#transports');
  const locked = !work;
  for (const id of ['processed','reviewed','approvals', 'released', 'my-requests', 'modifiable', 'requester-note', 'mover', 'attention', 'offline', 'ticket-alert', 'import-alert']) show($('#' + id), false);
  if (locked) { put($('#work-title'), 'Transports'); put($('#work-sub'), ''); return; }
  const inTd = is.approver && user.approvalChannel === 'td', inTicket = is.approver && user.approvalChannel === 'ticket';
  const title = is.requester ? 'Transports' : (inTd || inTicket) && !is.mover ? 'My Approvals' : 'Approved transports';
  put($('#work-title'), title);
  const approvals = work.requests.filter(record => record.canReview || record.ticketWaiting);
  const next = work.importPlan.nextRunAt ? whenShort(work.importPlan.nextRunAt,true) : '';
  put($('#work-sub'), is.requester ? 'Tick your transports, add a reason, request the import.' :
    title === 'My Approvals' ? (approvals.length ? plural(approvals.length, 'transport waits', 'transports wait') + ' for your decision' + (inTicket ? ' in the ticket.' : '.') : 'Nothing waits for your decision.') :
    (next?'Only approved transports are listed. Next automatic import at ' + next + '.':work.importPlan.text));
  show($('#offline'), work.connectionMode === 'offline');
  show($('#attention'), work.attention.length > 0);
  put($('#attention'), work.attention.map(item => item.transportId + ': ' + item.statusText + '. ' + item.statusDetail).join(' '));
  show($('#ticket-alert'), Boolean(work.ticketAlert)); put($('#ticket-alert'), work.ticketAlert || '');
  // 0.5.7.1: an import run that did not import everything is never silent (administrators and movers).
  show($('#import-alert'), Boolean(work.importProblem)); put($('#import-alert'), work.importProblem ? 'The last import run (' + whenShort(work.importProblem.at, true) + ') did not import everything: ' + work.importProblem.text : '');
  put($('#approvals .note'), inTicket ? 'You approve in the ticket. TD reads your decision from it.' : 'Decide here. A rejection requires a reason.');
  if (inTd || inTicket) paintApprovals(approvals, true);
  if (is.approver) paintHistory('reviewed');
  if (is.mover) paintHistory('processed');
  if (is.requester) paintRequester();
  if (is.mover) paintMover(title !== 'Approved transports', next);
  page.dataset.ready = '1';
}

// Load SAP import log rows only when someone opens the drill-down.
function makeTransportLog(ownerRow) {
  const panel = node('details', '', 'more transport-log');
  panel.hidden = true;
  const heading = node('summary', 'SAP transport log (tp)');
  const status = node('p', '', 'status');
  status.setAttribute('role', 'status');
  const entries = node('div');
  panel.append(heading, status, entries);
  let loading = false;
  panel.addEventListener('toggle', async () => {
    if (!panel.open || loading || panel.hidden) return;
    loading = true;
    entries.replaceChildren();
    say(status, 'Loading the import log from SAP…');
    try {
      const log = await api('/api/transport-log?request=' + encodeURIComponent(ownerRow.dataset.key));
      const {rows}=log;
      entries.append(node('p',[log.source,log.initiator,log.dispatch&&whenShort(log.dispatch,true),log.position&&('Batch '+log.position+' of '+log.count),
        log.code!=null?'RC '+log.code:'',log.message].filter(Boolean).join(' · ')));
      if (!rows.length) {
        say(status, 'SAP has no import log entries for this transport and target yet.');
        return;
      }
      const table = node('table');
      const header = table.createTHead().insertRow();
      for (const label of ['SAP time', 'Target', 'Step', 'Activity', 'RC']) {
        const column = node('th', label);
        column.scope = 'col';
        header.append(column);
      }
      const body = table.createTBody();
      for (const entry of rows) {
        const row = body.insertRow();
        const stamp = String(entry.TRTIME ?? '');
        const when = /^\d{14}$/.test(stamp)
          ? stamp.slice(0,4) + '-' + stamp.slice(4,6) + '-' + stamp.slice(6,8) + ' ' +
            stamp.slice(8,10) + ':' + stamp.slice(10,12) + ':' + stamp.slice(12,14)
          : stamp;
        const target = [entry.TARSYSTEM, entry.TRCLI].filter(Boolean).join('/');
        const phases={L:'Command file import',P:'Test import',H:'Dictionary import',A:'Dictionary activation',I:'Main import',T:'Table entries',D:'Application objects',G:'Generate reports and screens',M:'Activate enqueue modules',R:'Run XPRA programs',V:'Set version flag'};
        for (const value of [when, target, entry.TRSTEP, phases[entry.TRSTEP]||'SAP step', entry.RETCODE]) {
          put(row.insertCell(), value ?? '—');
        }
      }
      entries.append(table);
      say(status, '');
    } catch (error) {
      say(status, error.message + ' Close and reopen the log to retry.', 'error');
    } finally {
      loading = false;
    }
  });
  return panel;
}

// My Approvals: what, where, who, why and when; overlap warning; Reject needs a reason.
function paintHistory(key) {
  // 0.5.7.1: sorted by landscape, then system (delivery order), then newest first.
  const order = list => value => { const at = list.indexOf(value); return at < 0 ? list.length : at; };
  const landscapeAt = order((work.landscapes || []).map(item => item.id)), systemAt = order(work.importQueues.map(queue => queue.target));
  const when = item => work.attempts.find(a => a.requestId === item.id)?.at || item.statusAt || item.createdAt;
  const panel = $('#'+key), records = work.requests.filter(item => item[key])
    .sort((a,b) => landscapeAt(a.landscapeId) - landscapeAt(b.landscapeId) || systemAt(a.route.to) - systemAt(b.route.to) || when(b).localeCompare(when(a)));
  show(panel,true);
  put(panel.querySelector('summary span'),String(records.length));
  const date = value => value ? new Date(value).toLocaleString() : '';
  const makeRow = () => {
    const row = node('details','', 'more');
    row.append(node('summary'), node('div'), node('p', '', 'ticket-ref'), makeTransportLog(row));
    return row;
  }, updateRow = (row,r) => {
    const attempt = work.attempts.find(a => a.requestId === r.id);
    const operation = work.operations.find(o => o.requestId === r.id);
    put(row.firstChild,[(r.landscape ? r.landscape + ' · ' : '') + r.route.to.split('/')[0], whenShort(attempt?.at || r.statusAt || r.createdAt, true), r.transportId, r.statusText].join(' · '));
    paintTicket(row.children[2], r.ticket, r.ticketUrl);
    const event = (label,e) => e && [label,e.actorName || e.actorId,date(e.at),e.via,e.reason].filter(Boolean).join(' · ');
    show(row.lastChild, Boolean(operation && ['imported', 'warnings', 'failed', 'uncertain'].includes(r.status)));
    put(row.children[1],[r.transportDescription, 'Requester · '+r.requesterName+' ('+r.requesterId+') · '+date(r.createdAt),
      'SAP owner · '+(r.sapOwner || r.sapRequesterId || 'Unknown'), 'Reason · '+r.reason,
      'Scheduled · '+date(r.runAt), ...r.approvals.map(a=>event('Approved',a)), event('Rejected',r.rejection),
      event('Emergency import',r.override),event('Withdrawn',r.cancellation),r.statusDetail,
      operation && [operation.initiator, operation.technicalUser, date(operation.dispatchAt),operation.operationId].filter(Boolean).join(' · '),
      attempt && [attempt.trigger,attempt.result,'RC '+attempt.code,date(attempt.at)].join(' · '),
      ...(attempt?.steps || []).map(step=>[date(step.at),step.message,step.code != null ? 'RC '+step.code : ''].filter(Boolean).join(' · ')),
      'Request ID · '+r.id].filter(Boolean).join('\n'));
  };
  // 0.5.7.1: one collapsible heading per landscape, system and month ("ERP · QAS · December 2026"); the newest month of
  // each system is open, the others are closed until tapped. What a person opened or closed is kept while TD refreshes.
  const list = panel.querySelector('.history-list'), groups = [];
  for (const r of records) {
    const at = new Date(when(r)), month = at.getFullYear() + '-' + String(at.getMonth() + 1).padStart(2, '0');
    const id = [r.landscapeId || '', r.route.to, month].join('|'), last = groups.at(-1);
    if (last?.id === id) last.records.push(r);
    else groups.push({id, system: (r.landscape ? r.landscape + ' · ' : '') + r.route.to.split('/')[0], month: at.toLocaleString(undefined, {month: 'long', year: 'numeric'}), records: [r],
      newest: !groups.some(group => group.id.split('|').slice(0, 2).join('|') === id.split('|').slice(0, 2).join('|'))});
  }
  const existing = new Map($$(':scope > .month-group', list).map(element => [element.dataset.group, element]));
  groups.forEach((group, index) => {
    let element = existing.get(group.id);
    if (!element) {
      element = node('details', null, 'month-group'); element.dataset.group = group.id;
      element.append(node('summary'), node('div', null, 'month-rows'));
      element.open = historyOpen.has(group.id) ? historyOpen.get(group.id) : group.newest;
      element.addEventListener('toggle', () => historyOpen.set(group.id, element.open));
    }
    existing.delete(group.id);
    put(element.firstChild, group.system + ' · ' + group.month + ' (' + group.records.length + ')');
    syncList(element.lastChild, group.records, r => r.id, makeRow, updateRow);
    if (list.children[index] !== element) list.insertBefore(element, list.children[index] || null);
  });
  for (const element of existing.values()) element.remove();
  let empty = list.querySelector(':scope > .empty');
  if (groups.length) empty?.remove(); else if (!empty) list.append(node('p', 'No history yet.', 'empty note pad'));
}
const historyOpen = new Map();   // month headings a person opened or closed
function paintApprovals(list, titled) {
  show($('#approvals'), true); show($('#approvals-title'), titled);
  syncList($('#approval-cards'), list, record => record.id, makeApproval, updateApproval, 'Nothing waits for your decision.');
}
function makeApproval(record) {
  const card = node('article', null, 'card approval');
  const head = node('div', null, 'head'), grid = node('div', null, 'grid'), warnings = node('div');
  head.append(node('span', '', 'tid'), node('span', '', 'desc'), node('span', 'Production', 'tag'));
  const reason = node('input'); reason.placeholder = 'Reason for rejecting (the requester reads it)'; reason.maxLength = 500;
  const reasonLabel = node('label', null, 'f reason'); reasonLabel.append(reason); reasonLabel.hidden = true;
  const actions = node('div', null, 'actions'), reject = node('button', 'Reject', 'reject'), approve = node('button', 'Approve'), status = node('p', '', 'status');
  reject.type = approve.type = 'button';
  actions.append(reasonLabel, reject, approve);
  card.append(head, grid, warnings, actions, status);
  card.parts = {head, grid, warnings, actions, status, reason, reasonLabel};
  const decide = decision => busy(decision === 'approve' ? approve : reject, status, decision === 'approve' ? 'Approving…' : 'Rejecting…', async () => {
    const current = card.record;
    if (decision === 'reject' && !reason.value.trim()) { reasonLabel.hidden = false; say(status, 'Write why you reject it, then tap Reject again.', 'error'); reason.focus(); return; }
    const updated = await api('/api/approve', {id: current.id, role: current.route.approvers[current.approvals.length], decision, reason: decision === 'reject' ? reason.value : ''});
    const more = decision === 'approve' && updated.approvals.length < updated.route.approvers.length;
    const text = decision === 'reject' ? 'Rejected. ' + current.requesterName + ' is told why. Nothing will be imported.' :
      more ? 'Approved. It now needs the next approval.' : 'Approved. It imports at the next automatic import.';
    decided.set(current.id, text);
    say($('#decision-feedback'),text,'ok');
    await refreshWork();
  });
  approve.addEventListener('click', () => decide('approve'));
  reject.addEventListener('click', () => decide('reject'));
  return card;
}
function updateApproval(card, record) {
  card.record = record;
  const {head, grid, warnings, actions, status} = card.parts, done = decided.get(record.id);
  put(head.children[0], record.transportId); put(head.children[1], record.transportDescription || '');
  show(head.children[2], record.route.isProduction === true);
  const rows = [['Route', record.routeLabel], ['Requested by', record.requesterName + ', ' + whenShort(record.createdAt, true)], ['Reason', record.reason], ...(record.ticket ? [['Ticket', '']] : []),
    ['Contents', (Number.isInteger(record.objectCount) ? plural(record.objectCount, 'object') : 'not known yet') + (record.hanaContent?.length ? ' · HANA content: package ' + record.hanaContent.join(', ') : '')],
    ['Imports', done ? record.statusText : !work.importPlan.nextRunAt ? work.importPlan.text : Date.parse(record.runAt) > Date.now() ? 'Not before ' + whenShort(record.runAt, true) : 'Next automatic import, ' + whenShort(work.importPlan.nextRunAt)]];
  if (grid.childElementCount !== rows.length * 2) grid.replaceChildren(...rows.flatMap(() => [node('span'), node('span')]));
  rows.forEach(([label, value], index) => { put(grid.children[index * 2], label); if (label === 'Ticket') paintTicket(grid.children[index * 2 + 1], record.ticket, record.ticketUrl, ''); else { delete grid.children[index * 2 + 1].dataset.ticket; put(grid.children[index * 2 + 1], value); } });
  const texts = [...(record.overlap?.warnings || []).map(item => item.text), ...(record.overlap?.error ? [record.overlap.error] : [])];
  syncList(warnings, texts, text => text, text => node('p', text, 'warnline'), () => {});
  show(actions, !done && !record.ticketWaiting);
  if (done) say(status, done, 'ok');
  else if (record.ticketWaiting) say(status, record.ticket ? 'Approve or reject in ticket ' + record.ticket + '. TD reads your decision from it.' : 'This request has no ticket yet.');
  if (!record.ticketWaiting && record.route.isProduction && work.approvalPolicy.requirePrdMfa && !actions.querySelector('a')) {
    const verify = node('a', 'Sign in again with MFA', 'button secondary'); verify.href = '/auth/login?verify=1&request=' + encodeURIComponent(record.id); actions.prepend(verify);
  }
}

// Release in TD (when the administrator allows it): the requester's own transports not released yet, collapsed.
const releaseResults = new Map();   // transportId -> {text, kind}: the result stays next to the button
function paintModifiable() {
  const card = $('#modifiable'), list = work.modifiableMine || [];
  const done = [...releaseResults].filter(([id]) => !list.some(item => item.transportId === id)).map(([transportId, item]) => ({transportId, description: item.description, finished: true}));
  const rows = [...list, ...done];
  show(card, Boolean(work.releaseAllowed) && rows.length > 0);
  if (!work.releaseAllowed || !rows.length) return;
  const count = card.querySelector('.count');
  put(count, list.length + ' not released'); count.classList.toggle('zero', !list.length);
  collapsible(card, 'modifiable', false);
  syncList($('#modifiable-rows'), limited(rows, 'modifiable', card.querySelector('.more-rows')), item => item.transportId, () => {
    const row = node('div', null, 'row plain'), text = node('div'), right = node('div', null, 'right'), button = node('button', 'Release', 'secondary');
    button.type = 'button';
    text.append(node('span', '', 'tid'), ' ', node('span', '', 'desc'), node('div', '', 'meta'));
    right.append(button, node('p', '', 'status'));
    row.append(text, right);
    button.addEventListener('click', () => busy(button, right.lastChild, 'Releasing your tasks and ' + row.dataset.key + ' in SAP…', async () => {
      try {
        const result = await api('/api/release', {transportId: row.dataset.key});
        releaseResults.set(row.dataset.key, {text: result.text + ' Request Import under My released transports.', kind: 'ok', description: row.item.description});
      } catch (failure) { releaseResults.set(row.dataset.key, {text: failure.message, kind: 'error', description: row.item.description}); }
      await refreshWork();
    }));
    return row;
  }, (row, item) => {
    row.item = item;
    const [text, right] = row.children, result = releaseResults.get(item.transportId);
    put(text.children[0], item.transportId); put(text.children[1], item.description);
    put(text.children[2], item.finished ? 'Released' : 'Not released yet (' + item.status + ')');
    show(right.firstChild, !item.finished);
    if (result) say(right.lastChild, result.text, result.kind);
  });
}
// Requester: own released transports (collapsed list), one reason, Request Import (n); then My requests.
function paintRequester() {
  paintModifiable();
  const card = $('#released'), released = work.releasedMine, key = item => item.routeId + ' ' + item.transportId;
  show(card, true); show($('#requester-note'), true);
  for (const id of [...ticked]) if (!released.some(item => key(item) === id)) ticked.delete(id);
  const count = card.querySelector('.count');
  put(count, released.length + ' ready'); count.classList.toggle('zero', !released.length);
  collapsible(card, 'released', true);
  const empty = !session.user.sapUserId ? 'Your account has no SAP user yet, so TD cannot find your transports. Ask your administrator.' :
    work.connectionMode === 'offline' ? 'SAP is not answering, so TD cannot list your transports now.' :
    'None of your released transports waits for import. Release a transport in SAP; it appears here within a minute.';
  syncList($('#released-rows'), limited(released, 'released', card.querySelector('.more-rows')), key, item => {
    const row = node('label', null, 'row'), box = node('input'), text = node('div');
    box.type = 'checkbox';
    box.addEventListener('change', () => { if (box.checked) ticked.add(row.dataset.key); else ticked.delete(row.dataset.key); paintRequestButton(); });
    text.append(node('span', '', 'tid'), ' ', node('span', '', 'desc'), node('div', '', 'meta'));
    row.append(box, text, node('span'));
    return row;
  }, (row, item) => {
    const [box, text] = row.children;
    box.checked = ticked.has(key(item));
    put(text.children[0], item.transportId); put(text.children[1], item.description);
    put(text.children[2], (item.releasedAt ? 'Released ' + whenShort(item.releasedAt, true) + ' · ' : '') + 'next: ' + item.routeLabel);
  }, empty);
  show($('#request-form'), released.length > 0);
  const tickets = work.tickets || {system: 'none'};
  show($('#ticket-field'), tickets.system !== 'none');
  put($('#ticket-field span'), tickets.required ? 'Ticket' : 'Ticket (optional)');
  paintRequestButton();
  const mine = work.requests.filter(record => record.requesterId === session.user.id)
    .sort((a, b) => Number(FINISHED.includes(a.status)) - Number(FINISHED.includes(b.status)) || b.createdAt.localeCompare(a.createdAt));
  const list = $('#my-requests');
  show(list, true);
  put(list.querySelector('.count'), String(mine.length));
  collapsible(list, 'my-requests', true);
  syncList($('#request-rows'), limited(mine, 'requests', list.querySelector('.more-rows')), record => record.id, () => {
    const row = node('div', null, 'row plain'), text = node('div'), right = node('div', null, 'right'), withdraw = node('button', 'Withdraw', 'link');
    withdraw.type = 'button';
    withdraw.addEventListener('click', () => {
      if (withdraw.textContent === 'Withdraw') { put(withdraw, 'Confirm withdraw'); return; }
      busy(withdraw, right.lastChild, 'Withdrawing…', async () => { await api('/api/cancel', {id: row.dataset.key, reason: 'No longer needed'}); say(right.lastChild, ''); await refreshWork(); });
    });
    const route = node('div', '', 'meta request-route');
    route.append(node('span'), makeTicketEditor(row), makeTransportLog(row));
    text.append(node('span', '', 'tid'), ' ', node('span', '', 'desc'), route);
    right.append(node('div', '', 'st'), withdraw, node('p', '', 'status'));
    row.append(text, right);
    return row;
  }, (row, record) => {
    const [text, right] = row.children;
    put(text.children[0], record.transportId); put(text.children[1], record.transportDescription || ''); put(text.children[2].firstChild, record.routeLabel);
    text.children[2].children[1].paint(record);
    const status = right.children[0];
    put(status, record.statusText);
    status.className = 'st ' + ({imported: 'ok', warnings: 'ok', waiting: 'wait', failed: 'no', rejected: 'no', uncertain: 'no', importing: 'run'}[record.status] || '');
    status.title = record.statusDetail || '';
    show(text.lastElementChild.lastElementChild, ['imported', 'warnings', 'failed', 'uncertain'].includes(record.status) &&
      work.operations.some(operation => operation.requestId === record.id));
    show(right.children[1], ['waiting', 'due', 'scheduled'].includes(record.status));
  }, 'You have not requested any imports yet.');
}
// The requester adds or changes the ticket of a request until it is approved: tap, type, Save.
function makeTicketEditor(row) {
  const holder = node('span', '', 'ticket-edit'), shown = node('span', '', 'ticket-ref'), change = node('button', '', 'link');
  const field = node('input'), save = node('button', 'Save', 'link'), status = node('span', '', 'status');
  change.type = save.type = 'button'; field.maxLength = 40; field.autocapitalize = 'characters'; field.spellcheck = false; field.setAttribute('aria-label', 'Ticket');
  field.hidden = save.hidden = true;
  holder.append(shown, change, field, save, status);
  change.addEventListener('click', () => { field.hidden = save.hidden = false; change.hidden = true; field.value = holder.record?.ticket || ''; field.focus(); });
  const send = () => busy(save, status, 'Saving…', async () => {
    const value = field.value.trim();
    if (value && !ticketPattern.test(value)) throw Error('Use up to 40 letters, digits, - _ or .');
    await api('/api/requests/ticket', {id: row.dataset.key, ticket: value});
    field.hidden = save.hidden = true; change.hidden = false; say(status, '');
    await refreshWork();
  });
  save.addEventListener('click', send);
  field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); send(); } });
  holder.paint = record => {
    holder.record = record;
    paintTicket(shown, record.ticket, record.ticketUrl, '');   // compact: the route line keeps one line on an iPad
    const editable = Boolean(record.ticketEditable && (work.tickets?.system || 'none') !== 'none');
    put(change, record.ticket ? 'Change' : 'Add ticket');
    change.setAttribute('aria-label', record.ticket ? 'Change ticket ' + record.ticket : 'Add ticket');
    if (!editable) { field.hidden = save.hidden = true; }
    change.hidden = !editable || !field.hidden;
    show(holder, Boolean(record.ticket) || editable);
  };
  return holder;
}
function paintRequestButton() {
  const button = $('#request-send'), n = ticked.size;
  put(button, 'Request Import (' + n + ')');
  if (button.getAttribute('aria-busy') !== 'true') button.disabled = n === 0;
}
$('#request-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget, status = $('#request-status');
  busy($('#request-send'), status, 'Requesting…', async () => {
    const reason = form.elements.reason.value.trim();
    if (!reason) { form.elements.reason.focus(); throw Error('Write a reason: the approver reads it.'); }
    const when = form.elements.runAt.value, runAt = when ? new Date(when).toISOString() : undefined;
    const ticket = form.elements.ticket.value.trim(), tickets = work.tickets || {system: 'none'};
    if (ticket && !ticketPattern.test(ticket)) { form.elements.ticket.focus(); throw Error('Enter a ticket number of up to 40 letters, digits, - _ or . (for example PROJ-123 or CHG0012345).'); }
    const needsTicket = tickets.system !== 'none' && (tickets.required || work.releasedMine.some(item => ticked.has(item.routeId + ' ' + item.transportId) && tickets.routesNeedingTicket.includes(item.routeId)));
    if (!ticket && needsTicket) { form.elements.ticket.focus(); throw Error(tickets.required ? 'Enter the ticket number: your administrator made it required.' : 'Enter the ticket number: an approver of this route approves in the ticket.'); }
    if (when && !Number.isFinite(Date.parse(when))) { form.elements.runAt.focus(); throw Error('Enter a valid date and time, or leave it empty to import at the next run.'); }
    const chosen = work.releasedMine.filter(item => ticked.has(item.routeId + ' ' + item.transportId)), done = [], failed = [];
    if(chosen.length===1){
      const item=chosen[0];
      await api('/api/requests',{routeId:item.routeId,transportId:item.transportId,reason,runAt,force:item.forceOnly,...(ticket?{ticket}:{})});
      done.push(item.transportId);ticked.delete(item.routeId+' '+item.transportId);
    }else{
      const {results}=await api('/api/requests/batch',{reason,runAt,...(ticket?{ticket}:{}),items:chosen.map(item=>({routeId:item.routeId,transportId:item.transportId,force:item.forceOnly}))});
      chosen.forEach((item,index)=>{
        if(results[index].error)failed.push(item.transportId+': '+results[index].error);
        else {done.push(item.transportId);ticked.delete(item.routeId+' '+item.transportId);}
      });
    }
    if (!failed.length) { form.elements.reason.value = ''; form.elements.runAt.value = ''; form.elements.ticket.value = ''; untouch(form.elements.reason, form.elements.ticket); }
    await refreshWork();
    say(status, [done.length ? 'Requested ' + done.join(', ') + '. Follow ' + (done.length === 1 ? 'it' : 'them') + ' under My requests.' : '', ...failed].filter(Boolean).join(' '), failed.length ? 'error' : 'ok');
  });
});

// Mover: one collapsed queue per target system; only approved transports, in approval order, all selected.
function paintMover(titled, next) {
  show($('#mover'), true);
  const queues = work.importQueues, firstWithWork = queues.find(queue => queue.transports.length)?.target;
  syncList($('#queues'), queues, queue => queue.target, makeQueue, (card, queue) => updateQueue(card, queue, queue.target === firstWithWork), 'No import queues found yet.');
  paintEmergency();
  show($('#mover-title'), titled); show($('#mover-sub'), titled);
  put($('#mover-sub'), (next?'Only approved transports are listed. Next automatic import at ' + next + '.':work.importPlan.text));
}
// Emergency import (administrators; movers once the override token is set): an overflow action next to each
// request waiting for approval opens an in-page panel; on success the transport is imported right away.
const emergencyDone = new Map();    // requestId -> {record, text, kind}: the result stays next to the row
function paintEmergency() {
  const card = $('#emergency'), waiting = work.requests.filter(record => record.emergencyImport);
  const finished = [...emergencyDone].filter(([id]) => !waiting.some(record => record.id === id)).map(([, item]) => ({...item.record, finishedText: item.text, finishedKind: item.kind}));
  const list = [...waiting, ...finished];
  show(card, list.length > 0);
  if (!list.length) return;
  const count = card.querySelector('.count');
  put(count, waiting.length + ' waiting'); count.classList.toggle('zero', !waiting.length);
  collapsible(card, 'emergency', finished.length > 0);
  syncList($('#emergency-rows'), limited(list, 'emergency', card.querySelector('.more-rows')), record => record.id, makeEmergencyRow, updateEmergencyRow);
}
function makeEmergencyRow() {
  const row = node('div', null, 'row plain emergency-row'), text = node('div'), right = node('div', null, 'right');
  text.append(node('span', '', 'tid'), ' ', node('span', '', 'desc'), node('div', '', 'meta'));
  const menu = node('details', null, 'emergency-menu'), summary = node('summary', '⋯'), open = node('button', 'Emergency import', 'emergency-open');
  summary.setAttribute('aria-label', 'More actions'); summary.title = 'More actions'; open.type = 'button';
  menu.append(summary, open);
  right.append(node('div', '', 'st wait'), menu);
  const panel = node('form', null, 'emergency-panel'); panel.hidden = true; panel.noValidate = true;
  const warning = node('p', '', 'warnline'), fields = node('div', null, 'g2');
  const token = node('input'); token.type = 'password'; token.name = 'token'; token.autocomplete = 'off'; token.maxLength = 256;
  const reason = node('input'); reason.name = 'reason'; reason.maxLength = 500; reason.autocomplete = 'off';
  const tokenLabel = node('label', 'Override token', 'f'), reasonLabel = node('label', 'Reason (everyone is told)', 'f');
  tokenLabel.append(token); reasonLabel.append(reason); fields.append(tokenLabel, reasonLabel);
  const actions = node('div', null, 'actions'), confirm = node('button', 'Import now without approval', 'danger'), cancel = node('button', 'Cancel', 'link');
  cancel.type = 'button'; actions.append(confirm, cancel);
  const status = node('p', '', 'status'); status.setAttribute('role', 'status');
  panel.append(warning, fields, actions, status);
  row.append(text, right, panel);
  row.parts = {text, right, menu, panel, warning, token, reason, confirm, status};
  open.addEventListener('click', () => { menu.open = false; panel.hidden = false; token.focus(); });
  cancel.addEventListener('click', () => { panel.hidden = true; token.value = ''; say(status, ''); });
  panel.addEventListener('submit', event => {
    event.preventDefault();
    const record = row.record;
    busy(confirm, status, 'Importing ' + record.transportId + ' into ' + record.route.to + '…', async () => {
      if (!token.value) { token.focus(); throw Error('Enter the override token.'); }
      if (!reason.value.trim()) { reason.focus(); throw Error('Write why this cannot wait for the approvers.'); }
      const result = await api('/api/emergency-import', {id: record.id, token: token.value, reason: reason.value.trim()});
      token.value = ''; reason.value = ''; untouch(reason);
      emergencyDone.set(record.id, {record, text: result.imported ? 'Emergency import · ' + result.resultText : 'Emergency approved · ' + result.resultText,
        kind: result.imported && result.code < 8 ? 'ok' : 'no'});
      say(status, ''); panel.hidden = true;
      await refreshWork();
    });
  });
  return row;
}
function updateEmergencyRow(row, record) {
  row.record = record;
  const {text, right, menu, panel, warning} = row.parts, done = record.finishedText;
  put(text.children[0], record.transportId); put(text.children[1], record.transportDescription || '');
  put(text.children[2], record.requesterName + ' · ' + record.routeLabel);
  const state = right.children[0];
  put(state, done || record.statusText); state.className = 'st ' + (done ? record.finishedKind : 'wait');
  show(menu, !done);
  if (done) panel.hidden = true;
  put(warning, 'Emergency import of ' + record.transportId + ' into ' + record.route.to + (record.route.isProduction ? ' (PRODUCTION)' : '') +
    ' without the normal approvals. It imports right away. Your name and reason are recorded, and all administrators and ' + record.requesterName + ' are emailed.');
}
function makeQueue(queue) {
  const card = node('div', null, 'queue'), head = node('button', null, 'qhead'), body = node('div', null, 'qbody');
  head.type = 'button';
  head.append(node('span', '', 'chev'), node('span', queue.landscape ? queue.landscape + ' · ' + queue.sid : queue.sid, 'qname'), node('span', '', 'qsys'), node('span', 'Production', 'tag'), node('span', '', 'count'));
  const bar = node('div', null, 'bar select'), all = node('input'), allLabel = node('label'), button = node('button', 'Import All'), status = node('p', '', 'status pad');
  all.type = 'checkbox'; button.type = 'button';
  allLabel.append(all, node('span', 'All selected'));
  bar.append(allLabel, button);
  const rows = node('div', null, 'rows'), more = node('button', '', 'link more-rows'); more.type = 'button';
  const nextRun = node('p', '', 'meta pad next-run');
  body.append(nextRun, bar, rows, more, status);
  card.append(head, body);
  card.parts = {all, button, rows, status, more, nextRun};
  all.addEventListener('change', () => { for (const item of card.queue.transports) { if (all.checked) unticked.delete(item.requestId); else unticked.add(item.requestId); } paintWork(); });
  button.addEventListener('click', () => importQueue(card));
  return card;
}
function updateQueue(card, queue, open) {
  card.queue = queue;
  const [, , system, tag, count] = card.querySelector('.qhead').children, {all, button, rows, more, nextRun} = card.parts;
  put(nextRun, queue.nextRunAt ? 'Next import run: ' + whenShort(queue.nextRunAt, true) : 'No automatic import run scheduled.');
  put(system, 'client ' + queue.client + (queue.production ? '' : ' · quality') + (queue.online ? '' : ' · not answering'));
  show(tag, queue.production);
  put(count, queue.transports.length ? queue.transports.length + ' approved' : 'None approved'); count.classList.toggle('zero', !queue.transports.length);
  const results = [...importing].filter(([id, item]) => item.target === queue.target && !queue.transports.some(row => row.requestId === id)).map(([requestId, item]) => ({requestId, ...item.row, finished: true}));
  collapsible(card, 'queue ' + queue.target, open || results.length > 0);
  const list = [...queue.transports, ...results], selectable = queue.transports.filter(item => item.due);
  const chosen = selectable.filter(item => !unticked.has(item.requestId));
  all.checked = chosen.length > 0 && chosen.length === selectable.length;
  all.disabled = !selectable.length;
  put(button, chosen.length === selectable.length ? 'Import All' : 'Import Selected (' + chosen.length + ')');
  if (button.getAttribute('aria-busy') !== 'true') button.disabled = !chosen.length;
  show(card.querySelector('.bar'), queue.transports.length > 0);
  syncList(rows, limited(list, 'queue ' + queue.target, more, 8), item => item.requestId, () => {
    const row = node('label', null, 'row'), box = node('input'), text = node('div'), right = node('div', null, 'right');
    box.type = 'checkbox';
    box.addEventListener('change', () => { if (box.checked) unticked.delete(row.dataset.key); else unticked.add(row.dataset.key); paintWork(); });
    text.append(node('span', '', 'tid'), ' ', node('span', '', 'desc'), node('div', '', 'meta'));
    right.append(node('span', '', 'meta'), node('div', '', 'prog'), node('button', 'Add back to queue', 'secondary addback'), node('span', '', 'meta addback-status'));
    right.children[1].append(node('i'));
    // 0.5.7.3: administrators put a transport that left SAP's import queue back with one tap (recorded with a reason).
    right.children[2].type = 'button';
    right.children[2].addEventListener('click', async event => {
      event.preventDefault(); event.stopPropagation();
      const item = row.item, button = right.children[2], status = right.children[3];
      button.disabled = true; put(status, 'Adding…');
      try {
        await api('/api/admin/add-queue', {routeId: item.routeId, transportId: item.transportId, force: false,
          reason: 'Added back from the Transports screen: it was no longer in the ' + item.routeLabel.split(' → ').at(-1) + ' import queue.'});
        put(status, 'Added back to the queue.'); await refreshWork();
      } catch (failure) { put(status, failure.message); button.disabled = false; }
    });
    row.append(box, text, right);
    return row;
  }, (row, item) => {
    const [box, text, right] = row.children, progress = importing.get(item.requestId);
    row.item = item;
    show(right.children[2], Boolean(item.missing && session?.user?.admin));
    if (!item.missing && right.children[3].textContent !== 'Added back to the queue.') put(right.children[3], '');
    box.checked = !item.finished && item.due && !unticked.has(item.requestId); box.disabled = item.finished || !item.due || Boolean(progress && !progress.done);
    put(text.children[0], item.transportId); put(text.children[1], item.description);
    // The ticket link sits on the same line as requester and route, so a row never grows.
    const meta = text.children[2], label = item.requesterName + ' · ' + item.routeLabel, metaKey = [label, item.ticket || '', item.ticketUrl || ''].join('|');
    if (meta.dataset.key !== metaKey) {
      meta.dataset.key = metaKey; meta.replaceChildren(label);
      if (item.ticket) { const holder = node('span', '', 'ticket-ref'); meta.append(' · ', holder); paintTicket(holder, item.ticket, item.ticketUrl, ''); }
    }
    const state = progress ? (progress.done ? progress : item.operation === 'Dispatching' || item.operation === 'EvidenceReceived' ? {text: 'Importing…', kind: 'run'} : {text: 'Waiting', kind: ''}) :
      item.missing ? {text: item.statusText, kind: 'no'} : {text: item.due ? 'approved ' + whenShort(item.approvedAt) + (item.approvedBy ? ' by ' + item.approvedBy : '') : 'imports not before ' + whenShort(item.runAt), kind: 'meta'};
    put(right.children[0], state.text);
    right.children[0].className = state.kind === 'meta' ? 'meta' : 'st ' + state.kind;
    show(right.children[1], state.kind === 'run');
  }, 'No approved transports wait for import into ' + queue.sid + '.');
}
async function importQueue(card) {
  const queue = card.queue, chosen = queue.transports.filter(item => item.due && !unticked.has(item.requestId));
  if (!chosen.length) return;
  for (const item of chosen) importing.set(item.requestId, {target: queue.target, row: item, done: false});
  const poll = setInterval(() => refreshWork().catch(() => {}), 1500);
  await busy(card.parts.button, card.parts.status, 'Sending ' + plural(chosen.length, 'transport') + ' to SAP in one import…', async () => {
    try {
      const result = await api('/api/import', {target: queue.target, requestIds: chosen.map(item => item.requestId)});
      for (const item of chosen) {
        const outcome = result.results.find(entry => entry.requestId === item.requestId);
        importing.set(item.requestId, {target: queue.target, row: item, done: true, ...(!outcome ? {text: 'No result', kind: 'no'} :
          outcome.error ? {text: 'Failed · ' + outcome.error, kind: 'no'} : outcome.afterImport?.status === 'failed' ? {text: outcome.afterImport.text, kind: 'no', extract: outcome.afterImport.extract} :
          {text: (outcome.code >= 8 ? 'Failed' : outcome.code === 4 ? 'Imported with warnings' : 'Imported') + ' · Return code ' + outcome.code, kind: outcome.code >= 8 ? 'no' : 'ok'})});
      }
      say(card.parts.status, result.code ? 'Some transports were not imported. Their reason is next to each.' : 'Imported ' + plural(chosen.length, 'transport') + ' into ' + queue.target + '.', result.code ? 'error' : 'ok');
    } catch (failure) {
      for (const item of chosen) importing.delete(item.requestId);
      throw failure;
    } finally { clearInterval(poll); }
    await refreshWork();
  });
}

// ---- People: one panel on the People page and on setup step 2 ------------------------------------------------
let people = null, ssoEditing = false;
async function openPeople() {
  showPage('people');
  $('#signin-settings').open = false;
  $('#add-person-panel').open = false;
  const form = $('#mail-options');
  form.querySelector('button').disabled = true;
  await Promise.all([loadPeople(),api('/api/admin/mail-options').then(values => {
    for (const [name,value] of Object.entries(values)) form.elements[name].checked = value;
    form.querySelector('button').disabled = false;
  })]);
}
$('#mail-options').addEventListener('submit',event => {
  event.preventDefault();
  const form = event.currentTarget, status = form.querySelector('p');
  busy(form.querySelector('button'),status,'Saving…', async () => {
    await api('/api/admin/mail-options',Object.fromEntries($$('input',form).map(box=>[box.name,box.checked])));
    say(status,'Email choices saved.','ok');
  });
});
let peopleSort = '';
for (const button of $$('[data-people-sort]')) {
  button.addEventListener('click', () => {
    peopleSort = button.dataset.peopleSort;
    paintPeople();
  });
}
async function loadPeople() {
  people = await api('/api/admin/people');
  paintPeople();
}
function paintPeople() {
  const sso = people.sso, local = people.mode === 'local';
  for (const button of $$('#signin-choice button')) button.setAttribute('aria-checked', String(button.dataset.choice === (!sso.configured && !ssoEditing ? 'local' : 'sso')));
  put($('#signin-text'), sso.configured && local ? 'Company sign-in is unavailable. People shows local accounts and email-only approvers.' :
    sso.configured ? sso.provider + ' · ' + sso.host + ' — connected. People see the button "' + sso.button + '".' :
    ssoEditing ? 'Enter the values from your identity provider (Microsoft Entra, Okta, Google, OneLogin, Ping or another OpenID Connect provider).' :
    'No company sign-in. Each person signs in with their SAP login name and their own password.');
  show($('#sso-form'), ssoEditing && !sso.managed);
  const f = $('#sso-form').elements;
  for (const key of ['type', 'issuer', 'tenant', 'clientId', 'prdAcr']) prefill(f[key], sso[key] || (key === 'type' ? 'oidc' : ''));
  showSsoFields();
  const ca = sso.ca;
  put($('#sso-ca-current'), ca ? 'Trusted: ' + ca.subject + ', valid until ' + new Date(ca.notAfter).toLocaleDateString() + '.' : sso.caMissing ? 'The saved certificate file is missing. Choose it again.' : 'None. The server trusts the sign-in service through its operating system.');
  show($('#sso-ca-remove'), Boolean(ca));
  put($('#sso-callback'), 'Register this sign-in return address with your provider: ' + location.origin + '/auth/callback');
  if (view === 'setup' && shown === 1) {
    const checks = people.checks;
    say($('#people-status'),[checks.people,checks.policy,checks.admin].filter(x=>!x.passed).map(x=>x.detail).join(' '),'error');
  }
  put($('#people-mode'), local ? 'Local users' : 'SSO users');
  put($('#people-count'), String(people.people.length));
  const role = peopleSort;
  for (const button of $$('[data-people-sort]')) {
    const cell = button.closest('th');
    if (button.dataset.peopleSort === role) cell.setAttribute('aria-sort', role ? 'descending' : 'ascending');
    else cell.removeAttribute('aria-sort');
  }
  const sorted = [...people.people].sort((a,b) => Number(b.roles.includes(role))-Number(a.roles.includes(role)) || a.name.localeCompare(b.name));
  syncList($('#people-rows'), sorted, person => person.id, makePerson, updatePerson);
  paintAddRow();
  show($('#removed-people'), Boolean(people.removed?.length) || $('#removed-people').open);
  $('#removed-list').replaceChildren(...(people.removed || []).map(person => {
    const restore = node('button', 'Restore', 'link');
    restore.type = 'button';
    restore.addEventListener('click', () => busy(restore, $('#restore-person-status'), 'Restoring…', async () => {
      people = await api('/api/admin/people/restore', {id:person.id});
      paintPeople();
      say($('#restore-person-status'), 'Restored ' + person.name + '.', 'ok');
    }));
    const row = node('p');
    row.append(document.createTextNode(person.name + ' · ' + person.email + ' '), restore);
    return row;
  }));
  const linkable = people.linkable || [];
  const target = $('#link-person').elements.id, selected = target.value;
  target.replaceChildren(new Option('Choose a user', ''), ...linkable.map(id => new Option(id, id)));
  if (linkable.includes(selected)) target.value = selected;
  show($('#link-person-panel'), linkable.length > 0 || $('#link-person-panel').open && !local);
  put($('#people-note'), sso.configured && local ?
    'The directory shows local users while company sign-in is unavailable. The Add person form still uses your configured company sign-in.' :
    local ? 'The user ID is the SAP login name. Each new person gets an email to set their own password. Approvers need only an email address.' :
    'People sign in with their company login; no TD passwords. An approver approves either by email or in TD, never both.');
}
function makePerson() {
  const row = node('tr', null, 'row people');
  const login = node('th');
  login.scope = 'row';
  const email = node('td'), method = node('td'), actionCell = node('td');
  const roleCells = ['Administrator', 'Requester', 'Approver', 'Mover'].map(() => node('td', null, 'role-cell'));
  const channel = node('select');
  channel.setAttribute('aria-label', 'Approves by');
  channel.append(new Option('Email', 'email'), new Option('In TD', 'td'), new Option('Ticket', 'ticket'));
  channel.addEventListener('change', () => personAction(row, '/api/admin/people/channel',
    {channel: channel.value}, 'Switching…').finally(() => paintPeople()));
  const methodText = node('span');
  method.append(channel, methodText);
  const resend = node('button', 'Send link again', 'link'), remove = node('button', 'Remove', 'link'), status = node('p', '', 'status');
  resend.type = remove.type = 'button';
  resend.addEventListener('click', () => personAction(row, '/api/admin/people/resend', {}, 'Sending…', 'A new link is on its way.'));
  remove.addEventListener('click', () => { if (remove.textContent === 'Remove') { put(remove, 'Confirm remove'); return; } personAction(row, '/api/admin/people/remove', {}, 'Removing…'); });
  const extend = node('button','Apply my roles to all routes','link');
  extend.type = 'button';
  extend.addEventListener('click', () => {
    if (!extend.dataset.confirm) { extend.dataset.confirm='1'; put(extend,'Confirm all enabled routes, including returns'); return; }
    personAction(row,'/api/admin/people/extend',{},'Updating…','Route permissions updated.');
  });
  const actions = node('details',null,'more account-actions');
  const edit = node('button', 'Edit profile', 'link'), unlink = node('button', 'Unlink company sign-in', 'link');
  edit.type = unlink.type = 'button';
  edit.addEventListener('click', () => openPersonEditor(row.person));
  unlink.addEventListener('click', () => {
    if (!unlink.dataset.confirm) {
      unlink.dataset.confirm = '1'; put(unlink, 'Confirm unlink'); return;
    }
    busy(unlink, status, 'Unlinking…', async () => {
      people = await api('/api/admin/people/unlink-sso', {id:row.person.id});
      paintPeople();
      say($('#link-person-status'), 'Company sign-in unlinked. The local user is available to link again.', 'ok');
      if (!$('#link-person-panel').hidden) $('#link-person-panel').open = true;
    });
  });
  actions.append(node('summary','Actions'),edit,unlink,resend,remove);
  const noActions = node('span', '—');
  actionCell.append(actions, extend, status, noActions);
  row.append(login, email, ...roleCells, method, actionCell);
  row.parts = {login, email, roleCells, channel, methodText, actions, noActions, extend, resend, remove, unlink, status};
  return row;
}
function personAction(row, path, extra, working, done = '') {
  return busy(row.parts.remove, row.parts.status, working, async () => {
    people = await api(path, {id: row.dataset.key, ...extra});
    paintPeople();
    say(row.parts.status, done, 'ok');
    await refreshSetupStatus();
  });
}
function updatePerson(row, person) {
  row.person = person;
  const parts = row.parts;
  const roles = ['Administrator', 'Requester', 'Approver', 'Mover'];
  const approver = person.roles.includes('Approver');
  const emailOnly = person.authType === 'email';
  put(parts.login, person.sapUserId || (emailOnly ? '—' : person.login || person.id));
  put(parts.email, person.email || '—');
  if (person.login && person.login.toLowerCase() !== person.email.toLowerCase()) {
    parts.email.append(node('div', 'Sign-in: ' + person.login));
  }
  if (person.pendingSignIn) parts.email.append(node('div', 'Awaiting company sign-in verification', 'note'));
  if (person.tags) parts.email.append(node('div', person.tags.join(' · '), 'note tags')); // 0.5.7: roles per landscape
  for (const [index, cell] of parts.roleCells.entries()) {
    const assigned = person.roles.includes(roles[index]);
    put(cell, assigned ? '✓' : '—');
    cell.setAttribute('aria-label', assigned ? roles[index] : 'No ' + roles[index] + ' role');
    cell.dataset.roleLabel = roles[index];
    cell.classList.toggle('assigned', assigned);
  }
  // 0.5.7: Ticket is offered when a ticket system with an API account is set up (or already chosen).
  const ticketOffer = people.ticketChannel || person.channel === 'ticket';
  const [, inTd, ticketOption] = parts.channel.options;
  inTd.hidden = inTd.disabled = emailOnly; ticketOption.hidden = ticketOption.disabled = !ticketOffer;
  show(parts.channel, approver && (!emailOnly || ticketOffer));
  show(parts.methodText, !approver || (emailOnly && !ticketOffer));
  put(parts.methodText, emailOnly ? 'Email only' : '—');
  parts.channel.value = person.channel;
  show(parts.resend, person.authType === 'local' && !person.self);
  put(parts.resend, person.passwordSet ? 'Send password reset link' : 'Send link again');
  show(parts.remove, !person.self);
  show(parts.actions, true);
  show(parts.unlink, person.linkedSso);
  delete parts.unlink.dataset.confirm;
  put(parts.unlink, 'Unlink company sign-in');
  const needsRoutes = people.missingRoutes?.includes(person.id) === true;
  show(parts.extend, needsRoutes);
  show(parts.noActions, false);
  delete parts.extend.dataset.confirm;
  put(parts.extend, 'Apply requester or approver roles to all routes');
}
function openPersonEditor(person) {
  const form = $('#edit-person'), emailOnly = person.authType === 'email';
  $('#person-editor-title').textContent = 'Edit ' + person.name;
  form.dataset.id = person.id;
  form.elements.email.value = person.email;
  form.elements.email.readOnly = false;
  // Company sign-in people: the email may differ from the login; one tap sets it back to the login address.
  const back = $('#edit-person-login');
  back.dataset.login = person.login || '';
  put(back, person.login ? 'Use sign-in address (' + person.login + ')' : '');
  show(back, Boolean(person.login) && person.login.toLowerCase() !== String(person.email).toLowerCase());
  form.elements.sapUserId.value = person.sapUserId;
  show($('#edit-person-sap'), !emailOnly);
  form.elements.ticketLogin.value = person.ticketLogin || '';
  form.elements.requestApprovalChannel.value = person.requestApprovalChannel || '';
  show($('#edit-request-workflow'), !emailOnly);
  form.elements.ticketLogin.placeholder = person.login || person.email || '';   // 0.5.7.3: the company sign-in email is the default
  show($('#edit-person-ticket'), person.roles.includes('Approver') && (people.ticketChannel || person.channel === 'ticket'));
  for (const input of form.querySelectorAll('[name=roles]')) {
    input.checked = person.roles.includes(input.value);
    input.disabled = emailOnly || person.self && input.value === 'Administrator';
    show(input.closest('label'), !emailOnly || input.value === 'Approver');
  }
  say($('#edit-person-status'), '');
  if (typeof paintPersonLandscapes === 'function') paintPersonLandscapes(person); // 0.5.7 (landscapes.js)
  $('#person-editor').showModal();
}
$('#edit-person-close').addEventListener('click', () => $('#person-editor').close());
$('#edit-person-login').addEventListener('click', event => {
  const field = $('#edit-person').elements.email;
  field.value = event.currentTarget.dataset.login; field.dataset.touched = '1';
  show(event.currentTarget, false);
});
$('#edit-person').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  busy($('#edit-person-save'), $('#edit-person-status'), 'Saving profile…', async () => {
    const roles = [...form.querySelectorAll('[name=roles]:checked')].map(input => input.value);
    people = await api('/api/admin/people/edit', {id:form.dataset.id, email:form.elements.email.value,
      sapUserId:form.elements.sapUserId.value, roles, requestApprovalChannel:roles.includes('Requester') ? form.elements.requestApprovalChannel.value : '', ...(!$('#edit-person-ticket').hidden ? {ticketLogin:form.elements.ticketLogin.value} : {})});
    paintPeople();
    say($('#edit-person-status'), 'Profile saved.', 'ok');
  });
});
function paintAddRow() {
  const form = $('#add-person'), sso = people.sso.configured, ticketOption = form.elements.role.querySelector('[value=approver-ticket]');
  ticketOption.hidden = ticketOption.disabled = !people.ticketChannel;
  if (!people.ticketChannel && form.elements.role.value === 'approver-ticket') form.elements.role.value = 'approver-email';
  const role = form.elements.role.value, emailRole = role === 'approver-email' || role === 'approver-ticket';
  const [first, second] = [$('#add-login span'), $('#add-second span')];
  put(first, emailRole ? 'Email' : sso ? 'Company login' : 'SAP login name');
  put(second, sso ? (role === 'requester' ? 'SAP user' : 'SAP user (optional)') : 'Email');
  show($('#add-second'), !emailRole);
  show($('#add-notification'), sso && !emailRole);
  const note = $('#add-role-note');
  show(note, role.startsWith('approver'));
  put(note, role === 'approver-ticket' ? 'This person approves in the ticket linked to each request (no TD sign-in needed). Set their ticket login under Edit profile if it is not this email.' :
    role === 'approver-email' ? 'Approval emails go to this address. This person does not need a TD sign-in or SAP user.' :
    'This person can sign in to TD. Choose how they approve in the People table.');
  form.elements.login.autocapitalize = sso || emailRole ? 'off' : 'characters';
  if (typeof paintAddLandscape === 'function') paintAddLandscape(people); // 0.5.7 (landscapes.js)
}
$('#add-person').elements.role.addEventListener('change', paintAddRow);
$('#add-person').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget, f = form.elements, role = f.role.value, sso = people.sso.configured;
  busy($('#add-person-button'), $('#add-person-status'), 'Adding…', async () => {
    const first = f.login.value.trim(), second = f.second.value.trim();
    const override = $('#add-notification').open ? f.notificationEmail.value.trim() : '';
    const data = role === 'approver-email' || role === 'approver-ticket' ? {role, email: first} : sso ? {role, login: first, sapUser: second, ...(override ? {email: override} : {})} : {role, login: first, email: second};
    if (f.landscapeId && !$('#add-landscape').hidden) data.landscapeId = f.landscapeId.value; // 0.5.7
    people = await api('/api/admin/people', data);
    f.login.value = ''; f.second.value = ''; f.notificationEmail.value = '';
    $('#add-notification').open = false;
    untouch(f.login, f.second);
    paintPeople();
    const added = people.people.find(person => person.id === people.added);
    const confirmation = 'Added ' + (added ? (added.authType === 'local' ? added.id : added.email) : first) + '.' + (role === 'approver-ticket' ? ' Approves in the ticket.' : '') +
      (people.invitationQueued ? ' TD emails a link to set the password.' : '');
    say($('#add-person-status'), confirmation, 'ok');
    await refreshSetupStatus().catch(() =>
      say($('#add-person-status'), confirmation + ' Reload the page to refresh the setup status.', 'ok'));
  });
});
$('#link-person').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget, fields = form.elements;
  busy(form.querySelector('button'), $('#link-person-status'), 'Linking…', async () => {
    people = await api('/api/admin/people/link-sso', {id: fields.id.value, login: fields.login.value.trim()});
    fields.login.value = '';
    paintPeople();
    say($('#link-person-status'), 'Linked ' + people.linked + (people.awaitingSignIn ? '. Awaiting verification at first company sign-in.' : '. Company identity verified by the directory.'), 'ok');
  });
});
for (const button of $$('#signin-choice button')) button.addEventListener('click', () => {
  if (button.dataset.choice === 'sso') { ssoEditing = !people.sso.configured || !ssoEditing; paintPeople(); return; }
  if (!people.sso.configured) { ssoEditing = false; paintPeople(); return; }
  if (!button.dataset.confirm) { button.dataset.confirm = '1'; say($('#sso-status'), ''); put($('#signin-text'), 'Tap Local password again to turn company sign-in off. People with company sign-in can then no longer sign in.'); return; }
  delete button.dataset.confirm;
  busy(button, $('#signin-text'), 'Turning company sign-in off…', async () => { await api('/api/admin/sso-setup', {type: 'none'}); ssoEditing = false; await loadPeople(); });
});
function showSsoFields() {
  const type = $('#sso-form').elements.type.value;
  for (const label of $$('#sso-form [data-for]')) show(label, label.dataset.for === type);
}
$('#sso-form').elements.type.addEventListener('change', showSsoFields);
$('#sso-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  busy($('#sso-save'), $('#sso-status'), 'Saving and testing company sign-in…', async () => {
    const data = Object.fromEntries(new FormData(form)), file = form.elements.caFile.files?.[0];
    delete data.caFile;
    if (file) data.caPem = await file.text();
    data.removeCa = form.elements.removeCa.checked;
    await api('/api/admin/sso-setup', data);
    form.elements.clientSecret.value = ''; form.elements.caFile.value = ''; form.elements.caPem.value = ''; form.elements.removeCa.checked = false;
    const confirmation = 'Company sign-in saved and connection verified.';
    say($('#sso-status'), confirmation, 'ok');
    await loadPeople().catch(() => say($('#sso-status'), confirmation + ' Reload the page to refresh People.', 'ok'));
  });
});

// ---- Reports ----------------------------------------------------------------------------------------------
let reportPage = 1, reportQuery = new URLSearchParams(), reportSequence = 0;
const REPORT_ROWS = 8;
async function openReports() {
  showPage('reports');
  await loadReport(1, true);
}
async function loadReport(page = 1, apply = false) {
  if (apply) reportQuery = new URLSearchParams([...new FormData($('#report-filters'))].filter(([, value]) => value));
  const sequence = ++reportSequence, query = new URLSearchParams(reportQuery);
  query.set('page', String(page)); query.set('pageSize', String(REPORT_ROWS));
  say($('#report-status'), 'Loading…');
  try {
    const result = await api('/api/reports?' + query);
    if (sequence !== reportSequence) return;
    reportPage = result.page;
    const at = name => result.columns.indexOf(name);
    const rows = result.rows.map(row => ({key: row[at('Request ID')] || row[at('Transport ID')], id: row[at('Transport ID')], description: row[at('Description')],
      route: row[at('Source')] ? row[at('Source')] + ' → ' + row[at('Target')] : 'not requested', who: row[at('Requester')], when: row[at('Requested UTC')],
      status: row[at('Status')] + (row[at('Emergency')] ? ' · Emergency' : ''), release: row[at('Released in TD by')] ? 'released in TD by ' + row[at('Released in TD by')] : '',
      ticket: row[at('Ticket')] || '', ticketUrl: row[at('Ticket link')] || ''}));
    syncList($('#report-rows'), rows, row => row.key, () => {
      const element = node('div', null, 'row plain'), text = node('div');
      text.append(node('span', '', 'tid'), ' ', node('span', '', 'desc'), node('div', '', 'meta'), node('div', '', 'ticket-ref'));
      element.append(text, node('span', '', 'st right'));
      return element;
    }, (element, row) => {
      const [text, status] = element.children;
      put(text.children[0], row.id); put(text.children[1], row.description);
      put(text.children[2], [row.route, row.who, row.when ? whenShort(row.when, true) : '', row.release].filter(Boolean).join(' · '));
      paintTicket(text.children[3], row.ticket, row.ticketUrl);
      put(status, row.status);
      status.className = 'st right ' + (/^Imported/.test(row.status) ? 'ok' : /Failed|Rejected|uncertain/.test(row.status) ? 'no' : /Pending/.test(row.status) ? 'wait' : '');
    }, 'No requests match.');
    const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
    put($('#report-page'), 'Page ' + result.page + ' of ' + pages + ' · ' + plural(result.total, 'row'));
    $('#report-prev').disabled = result.page <= 1; $('#report-next').disabled = result.page >= pages;
    say($('#report-status'), '');
  } catch (failure) { if (sequence === reportSequence) say($('#report-status'), failure.message, 'error'); }
}
$('#report-filters').addEventListener('submit', event => { event.preventDefault(); loadReport(1, true); });
$('#report-prev').addEventListener('click', () => loadReport(reportPage - 1));
$('#report-next').addEventListener('click', () => loadReport(reportPage + 1));
for (const [id, format] of [['#report-excel', 'xlsx'], ['#report-csv', 'csv']]) $(id).addEventListener('click', event => busy(event.currentTarget, $('#report-status'), 'Preparing the download…', async () => {
  const query = new URLSearchParams(reportQuery); query.set('format', format);
  const response = await fetch('/api/reports?' + query);
  if (!response.ok) throw Error((await response.json()).error);
  const url = URL.createObjectURL(await response.blob()), link = node('a');
  link.href = url; link.download = 'TD-Transport-Register.' + format; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  say($('#report-status'), 'Download started.', 'ok');
}));

// ---- Setup: 1 Connect to SAP · 2 People · 3 Email · 4 Finish ------------------------------------------------
const STEPS = ['Connect to SAP', 'People', 'Email', 'Finish'];
const SUBS = ['The technical RFC user that TD logs on with. SAP Basis gives you these values.', 'At least one requester and one approver. Add more later.',
  'The mailbox TD sends approval emails from and reads replies in.', 'TD checked your setup and proposes one test import.'];
let details = null, shown = -1;
$('#retry-setup').addEventListener('click',()=>openSetup());
async function openSetup(step) {
  const turn = ++renderSequence;
  showPage('setup');
  show($('#retry-setup'),false);
  put($('#setup-title'),'Setup');
  say($('#setup-sub'),'Loading setup…');
  for (const screen of $$('#setup .screen')) show(screen,false);
  try {
  if (Number.isInteger(step)) await api('/api/setup/wizard', {to: step}).catch(() => {});
  if (turn !== renderSequence || view !== 'setup') return;
  shown = -1;
  details = null;
  const current = await api('/api/setup');
  if (turn !== renderSequence || view !== 'setup') return;
  setup = current;
  paintBanner();
  await renderSetup();
  } catch (error) {
    if (view !== 'setup') return;
    say($('#setup-sub'),error.message,'error');
    show($('#retry-setup'),true);
  }
}
async function refreshSetup() {
  setup = await api('/api/setup');
  paintBanner();
  if (view === 'setup') await renderSetup();
  return setup;
}
async function refreshSetupStatus() {
  if (people?.added === session.user.id || people?.changed === session.user.id) session = await api('/api/session');
  setup = await api('/api/setup');
  if (view === 'setup') {
    paintSteps();
    // People may not be loaded yet (Setup > More settings opened straight from the menu).
    const checks = people?.checks;
    if (checks) say($('#people-status'),[checks.people,checks.policy,checks.admin].filter(x=>!x.passed).map(x=>x.detail).join(' '),'error');
  }
  paintBanner();
}
function paintSteps() {
  const list = $('#steps');
  if (!list.children.length) list.append(...STEPS.map((label, index) => {
    const item = node('li'), button = node('button');
    button.type = 'button';
    button.addEventListener('click', () => goStep(index));
    item.append(button);
    return item;
  }));
  setup.wizard.screens.forEach((screen, index) => {
    const item = list.children[index], current = index === setup.wizard.step;
    item.className = current ? 'cur' : screen.done ? 'done' : '';
    put(item.firstChild, (screen.done && !current ? '✓ ' : '') + (index + 1) + ' ' + STEPS[index]);
    item.firstChild.disabled = !screen.reachable && !current;
    if (current) item.firstChild.setAttribute('aria-current', 'step'); else item.firstChild.removeAttribute('aria-current');
  });
}
async function goStep(index) {
  if (index === setup.wizard.step) return;
  try { await api('/api/setup/wizard', {to: index}); await refreshSetup(); }
  catch (failure) { say($('#setup-sub'), failure.message, 'error'); }
}
let renderSequence = 0;
async function renderSetup() {
  const step = setup.wizard.step, sequence = ++renderSequence;
  paintSteps();
  if (step !== 1 && (step !== shown || !details)) {
    const loaded = await api('/api/setup/details' + (typeof setupLandscape === 'string' && setupLandscape ? '?landscape=' + encodeURIComponent(setupLandscape) : ''));
    if (sequence !== renderSequence || view !== 'setup') return; // a later tap opened another step meanwhile
    details = loaded;
  }
  if (step !== shown) {
    const first = shown === -1;
    shown = step;
    paintBanner();
    for (const screen of $$('#setup .screen')) show(screen, Number(screen.dataset.step) === step);
    put($('#setup-title'), STEPS[step]);
    say($('#setup-sub'), SUBS[step]);
    if (!first) $('#setup-title').focus({preventScroll: true});
    window.scrollTo(0, 0);
    if (step === 1) {
      $('#people-setup').append($('#people-panel'));
    $('#add-person-panel').open = true;
      $('#signin-settings').open = true;
      // A reachability check may have brought the wizard back from Finish.
      // Keep it on People while the administrator completes the missing roles.
      await api('/api/setup/wizard',{to:1});
      if (sequence !== renderSequence || view !== 'setup') return;
      await loadPeople();
    }
    if (step === 3) return finish.enter();
  }
  fill[step]();
}

// 1. Connect to SAP: one form, Save and test; then the route review.
const sapForm = $('#sap-form');
let editingConnection = false, reviewKey = '';
const SAP_FIELDS = ['sid', 'host', 'sysnr', 'client', 'user', 'port', 'sncPartner', 'sncName', 'sncLib'];
function fillSap() {
  if (typeof paintSetupLandscapes === 'function') paintSetupLandscapes(details); // 0.5.7 (landscapes.js)
  show($('#rfc-user-plan'), false);
  if (typeof paintBtpSetup === 'function' && paintBtpSetup(details)) return;   // 0.5.7: SAP BTP landscape (landscapes.js)
  const c = details.connection || {}, f = sapForm.elements, review = details.review;
  for (const key of SAP_FIELDS) prefill(f[key], c[key] || '');
  if (!f.snc.dataset.touched) f.snc.checked = Boolean(c.snc);
  f.password.placeholder = c.hasPassword ? 'Saved (leave empty to keep it)' : '';
  const connected = Boolean(review && c.hasPassword) && !editingConnection;
  show(sapForm, !connected); show($('#sap-done'), connected);
  if (connected) {
    put($('#sap-done span'), '✓ Connected to ' + review.entry + ' at ' + c.host + ' as ' + c.user + '.');
    say($('#setup-sub'), 'Logged on to ' + review.entry + '. Your systems and routes were found.');
  }
  show($('#route-review'), Boolean(review) && !editingConnection);
  if (review) paintReview(review);
  const plan=details.rfcUserPlan;
  if (plan) {show($('#rfc-user-plan'),true); put($('#rfc-user-advice'),plan.advice);
    $('#rfc-user-destinations').replaceChildren(...plan.destinations.map(item=>node('p',item.target+' · '+plan.user+' · '+item.host, 'meta')));
  }
}
$('#rfc-user-check').addEventListener('click', event => busy(event.currentTarget,$('#rfc-user-status'),'Checking configured clients…',async()=>{
  const plan=details.rfcUserPlan, landscapeId=details.landscapeId;
  if (!plan) throw Error('Confirm the RFC configuration first.');
  $('#rfc-user-destinations').replaceChildren();
  for (const entry of plan.destinations) {
    const result=await api('/api/setup/rfc-user-check',{landscapeId,target:entry.target});
    if (details.landscapeId!==landscapeId) return;
    for (const item of result.rows) $('#rfc-user-destinations').append(node('p',item.target+' · '+(item.verified?'Connected — '+(item.pending?.length?'missing '+item.pending.join(', '):'read/interface checks passed'):'Not verified')+' · '+item.note,'meta'));
  }
  say($('#rfc-user-status'),'Checked '+plan.destinations.length+' configured clients. No SAP users changed.','ok');
}));
$('#sap-change').addEventListener('click', () => { editingConnection = true; fillSap(); sapForm.elements.password.focus(); });
const labelOf = (sid, client) => sid + (client ? '/' + client : '');
function paintReview(review) {
  const key = JSON.stringify([review.at, review.systems, review.routes]);
  if (key === reviewKey) return;
  reviewKey = key;
  const typed = Object.fromEntries($$('#route-review input').map(input => [input.name, input.type === 'checkbox' ? input.checked : input.dataset.touched ? input.value : undefined]));
  const found = [review.entry, ...review.systems.filter(system => system.reachable).map(system => labelOf(system.sid, system.client))];
  put($('#systems-line'), '✓ ' + found.join(' · ') + (found.length === 1 ? ' answers' : ' answer'));
  $('#review-systems').replaceChildren(...review.systems.filter(system => !system.reachable).map(system => {
    const box = node('div', null, 'block');
    box.append(node('p', system.message, 'status error'));
    const grid = node('div', null, 'g3');
    for (const [field, label, value] of [['client', 'Client', system.client], ['host', 'Host', system.host], ['sysnr', 'System number', system.sysnr], ['port', 'Port (optional)', system.port]]) {
      if (field === 'client' && system.needs !== 'client') continue;
      const wrap = node('label', label + ' of ' + system.sid, 'f'), input = node('input');
      input.name = system.key + ':' + field; input.value = typed[input.name] ?? value ?? ''; if (typed[input.name] !== undefined) input.dataset.touched = '1';
      input.spellcheck = false; input.autocapitalize = 'off';
      wrap.append(input); grid.append(wrap);
    }
    box.append(grid);
    return box;
  }));
  const clientOf = sid => sid === review.entry.split('/')[0] ? review.entry.split('/')[1] : review.systems.find(system => system.sid === sid)?.client || '';
  const box = (name, text, checked) => {
    const label = node('label', null, 'check'), input = node('input');
    input.type = 'checkbox'; input.name = name; input.checked = typed[name] ?? checked;
    label.append(input, node('span', text));
    return label;
  };
  const returns = node('details', null, 'more'); returns.append(node('summary', 'More settings (return routes)'));
  $('#review-routes').replaceChildren(...review.routes.map(route => {
    const name = labelOf(route.from, route.sourceClient || clientOf(route.from)) + ' → ' + labelOf(route.to, route.targetClient || clientOf(route.to));
    const row = node('div', null, 'row'), text = node('div'), rules = node('details'), summary = node('summary', '', 'meta');
    const use = box(route.key + ':use', '', route.use !== false).firstChild;
    rules.append(summary, box(route.key + ':approval', 'Approval needed', route.approval !== false), box(route.key + ':production', 'Production protection', route.production === true));
    const tag = node('span', 'Production', 'tag');
    const describe = () => {
      const approval = rules.querySelector('[name$=":approval"]').checked, production = rules.querySelector('[name$=":production"]').checked;
      put(summary, [approval ? 'Approval needed' : 'No approval', production ? 'production protection' : ''].filter(Boolean).join(' · '));
      show(tag, production);
    };
    rules.addEventListener('change', describe);
    text.append(node('b', name), rules);
    row.append(use, text, tag);
    describe();
    returns.append(box(route.key + ':allowReturn', 'Allow a protected forced return ' + labelOf(route.to, route.targetClient || clientOf(route.to)) + ' → ' + labelOf(route.from, route.sourceClient || clientOf(route.from)), route.allowReturn === true));
    return row;
  }), returns);
}
sapForm.addEventListener('submit', event => {
  event.preventDefault();
  busy($('#sap-save'), $('#sap-status'), 'Logging on and finding your systems and routes…', async () => {
    const f = sapForm.elements, data = Object.fromEntries([...SAP_FIELDS, 'password'].map(key => [key, f[key].value.trim()]));
    data.snc = f.snc.checked;
    if (details.landscapeId) data.landscapeId = details.landscapeId; // 0.5.7
    const result = await api('/api/setup/connect', data);
    details.review = result.review; details.connection = result.connection;
    editingConnection = false; f.password.value = ''; untouch(f.password);
    fillSap();
    say($('#sap-status'), '');
  });
});
$('#routes-confirm').addEventListener('click', event => busy(event.currentTarget, $('#routes-status'), 'Checking every system and saving the routes…', async () => {
  const value = name => document.querySelector('#route-review [name="' + CSS.escape(name) + '"]');
  const review = details.review;
  const routes = review.routes.map(route => Object.fromEntries([['key', route.key], ...['use', 'approval', 'production', 'allowReturn'].map(field => [field, value(route.key + ':' + field)?.checked === true])]));
  const systems = review.systems.filter(system => !system.reachable).map(system => ({key: system.key, ...Object.fromEntries(['client', 'host', 'sysnr', 'port'].map(field => [field, value(system.key + ':' + field)?.value.trim()]).filter(([, v]) => v !== undefined))}));
  const result = await api('/api/setup/routes', {routes, systems, ...(details.landscapeId ? {landscapeId: details.landscapeId} : {})});
  if (!result.ok) { details.review = result.review; paintReview(result.review); throw Error(result.message); }
  say($('#routes-status'), '');
  details = null; await refreshSetup();
}));

// 2. People: Continue only checks that someone can request and someone independent can approve.
$('#people-continue').addEventListener('click', event => busy(event.currentTarget, $('#people-status'), 'Checking…', async () => {
  const result = await api('/api/setup/people', {});
  if (!result.ok) throw Error(result.message);
  say($('#people-status'), '');
  details = null; await refreshSetup();
}));

// 3. Email: the provider is found from the address; only the needed fields appear; Save sends a test email and
// waits (up to 3 minutes) until it arrives.
const mailForm = $('#mail-form');
const PROVIDERS = {
  gmail: ['Gmail', 'Gmail app password', 'https://myaccount.google.com/apppasswords', 'an app password'],
  workspace: ['Google Workspace', 'Google app password', 'https://myaccount.google.com/apppasswords', 'an app password'],
  icloud: ['iCloud Mail', 'iCloud app-specific password', 'https://support.apple.com/102654', 'an app-specific password'],
  outlook: ['Outlook.com', 'Outlook.com app password', 'https://support.microsoft.com/account-billing/how-to-get-and-use-app-passwords-5896ed9b-4263-e681-128a-a6f2979a7944', 'an app password'],
  yahoo: ['Yahoo Mail', 'Yahoo app password', 'https://help.yahoo.com/kb/SLN15241.html', 'an app password']};
function detect(address) {
  const domain = String(address).split('@')[1]?.toLowerCase() || '';
  if (/^(gmail|googlemail)\.com$/.test(domain)) return 'gmail';
  if (/^(icloud|me|mac)\.com$/.test(domain)) return 'icloud';
  if (/^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(domain)) return 'outlook';
  if (/^(yahoo|ymail|rocketmail)\.[a-z.]+$/.test(domain)) return 'yahoo';
  return domain.includes('.') ? 'company' : '';
}
let companyKind = 'custom';
function mailService() { const found = detect(mailForm.elements.address.value); return found === 'company' ? (companyKind === 'gmail' ? 'workspace' : companyKind) : found; }
function paintMail() {
  const service = mailService(), f = mailForm.elements, provider = PROVIDERS[service];
  show($('#mail-kind'), detect(f.address.value) === 'company');
  for (const button of $$('#mail-kind button')) button.setAttribute('aria-checked', String(button.dataset.kind === companyKind));
  show($('#mail-app-password'), Boolean(provider)); show($('#mail-server'), service === 'custom');
  show($('#mail-imap'), f.receive.value === 'imap'); show($('#mail-gateway'), f.receive.value === 'gateway');
  if (provider) put($('#mail-app-label'), provider[1]);
  const found = $('#mail-found');
  if (provider) {
    const link = node('a', 'How to create one ↗'); link.href = provider[2]; link.target = '_blank'; link.rel = 'noopener noreferrer';
    found.replaceChildren(provider[0] + ' found. Enter ' + provider[3] + ' (not your normal password). ', link);
  } else put(found, service === 'microsoft' ? 'Microsoft 365 mailbox. Sign in once to allow TD to use it.' : service === 'custom' ? 'Enter the mail server details of this mailbox.' : '');
  put($('#mail-save'), service === 'microsoft' ? 'Sign in with Microsoft' : 'Save and send test email');
}
mailForm.elements.address.addEventListener('input', paintMail);
mailForm.elements.receive.addEventListener('change', paintMail);
for (const button of $$('#mail-kind button')) button.addEventListener('click', () => { companyKind = button.dataset.kind; paintMail(); });
function fillMail() {
  const m = details.mail.settings || {}, f = mailForm.elements;
  prefill(f.address, m.address || m.smtpFrom || m.graphMailbox || '');
  if (!f.address.dataset.touched) companyKind = {microsoft: 'microsoft', graph: 'microsoft', gmail: 'gmail'}[m.provider] || 'custom';
  prefill(f.receive, m.provider === 'gateway' ? 'gateway' : 'imap');
  for (const key of ['smtpHost', 'smtpUser', 'imapHost', 'imapUser']) prefill(f[key], m[key] || '');
  prefill(f.smtpPort, m.smtpPort || '');
  if (!f.smtpSecure.dataset.touched) f.smtpSecure.checked = Boolean(m.smtpSecure);
  for (const name of ['appPassword', 'smtpPassword', 'imapPassword', 'gatewayToken']) f[name].placeholder = m.savedCredentials ? 'Saved (leave empty to keep it)' : '';
  paintMail();
  if (details.mail.verification.verified && !$('#mail-status').textContent) say($('#mail-status'), '✓ Test email sent and received.', 'ok');
}
function mailInput() {
  const f = mailForm.elements, value = name => f[name].value.trim(), address = value('address'), service = mailService();
  if (PROVIDERS[service]) return {provider: service === 'workspace' ? 'gmail' : service, address, imapPassword: f.appPassword.value};
  const base = {smtpHost: value('smtpHost'), smtpPort: value('smtpPort') || '587', smtpSecure: f.smtpSecure.checked, smtpFrom: address, imapAddress: address, smtpUser: value('smtpUser'), smtpPassword: f.smtpPassword.value};
  return f.receive.value === 'gateway' ? {provider: 'gateway', ...base, gatewayToken: value('gatewayToken')} :
    {provider: 'custom', ...base, imapHost: value('imapHost'), imapPort: '993', imapUser: value('imapUser') || address, imapPassword: f.imapPassword.value};
}
let mailWatch = 0;
const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
async function watchMail(first) {
  const token = ++mailWatch, started = Date.now(), status = $('#mail-status');
  show($('#mail-retry'), false);
  for (let result = first; token === mailWatch;) {
    const seconds = Math.round((Date.now() - started) / 1000);
    if (result.verification.verified) {
      say(status, '✓ Test email sent and received (' + clock(seconds) + ')', 'ok');
      if (result.status) { await sleep(1500); details = null; await refreshSetup(); }
      return;
    }
    if (result.inboxError) { say(status, 'The test email was sent, but TD could not read the mailbox: ' + result.inboxError, 'error'); show($('#mail-retry'), true); return; }
    if (seconds >= 180) { say(status, 'The test email has not arrived after 3 minutes. Check the address and password, then tap Send again.', 'error'); show($('#mail-retry'), true); return; }
    say(status, 'Test email sent. Waiting for it to arrive… ' + clock(seconds));
    await sleep(3000);
    if (token !== mailWatch) return;
    try { result = await api('/api/setup/mail-check', {}); }
    catch (failure) { say(status, failure.message, 'error'); show($('#mail-retry'), true); return; }
  }
}
async function microsoftSignIn() {
  const f = mailForm.elements, steps = $('#microsoft-steps');
  const begin = await api('/api/admin/microsoft-start', {address: f.address.value.trim(), clientId: ''});
  const link = node('a', 'Open Microsoft sign-in', 'button secondary'); link.href = begin.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
  const done = node('button', 'I have signed in'); done.type = 'button';
  done.addEventListener('click', () => busy(done, $('#mail-status'), 'Checking the Microsoft sign-in…', async () => {
    const finished = await api('/api/admin/microsoft-finish', {});
    if (finished.pending) { say($('#mail-status'), 'Microsoft sign-in is not finished yet. Finish it in the other tab, then tap I have signed in.'); return; }
    show(steps, false);
    watchMail(await api('/api/setup/mail-test', {}));
  }));
  const actions = node('div', null, 'actions'); actions.append(link, done);
  steps.replaceChildren(node('p', 'Enter this code on the Microsoft page: ' + begin.code), actions);
  show(steps, true);
  say($('#mail-status'), '');
}
mailForm.addEventListener('submit', event => {
  event.preventDefault();
  const microsoft = mailService() === 'microsoft';
  busy($('#mail-save'), $('#mail-status'), microsoft ? 'Preparing Microsoft sign-in…' : 'Saving and sending a test email…', async () => {
    if (microsoft) return microsoftSignIn();
    const result = await api('/api/setup/mail', mailInput());
    for (const name of ['appPassword', 'smtpPassword', 'imapPassword', 'gatewayToken']) { mailForm.elements[name].value = ''; untouch(mailForm.elements[name]); }
    watchMail(result);
  });
});
$('#mail-resend').addEventListener('click', event => busy(event.currentTarget, $('#mail-status'), 'Sending another test email…', async () => watchMail(await api('/api/setup/mail-test', {}))));
$('#mail-recheck').addEventListener('click', event => busy(event.currentTarget, $('#mail-status'), 'Checking the mailbox…', async () => watchMail(await api('/api/setup/mail-check', {}))));

// 4. Finish: the ten checks run by themselves (all passed fold into one line); one authorization runs the test
// import along every route still to prove, in delivery order; then one button starts (or resumes) operations.
const FIXES = {
  license: ['Activate Transport Desk with the licence key.', -1], mode: ['Confirm the routes on Connect to SAP.', 0],
  storage: ['Ask IT to make the TD Server data folder readable only by the account that runs TD Server.', -1],
  tls: ['Open the TD Server window and confirm the configuration to make a new certificate.', -1],
  admin: ['Create a named administrator.', 1], people: ['Add the missing people.', 1], policy: ['Allow production approval by email, or add a company sign-in approver who approves in TD.', 1],
  mail: ['Send and receive the test email.', 2], connection: ['Check the SAP connection.', 0], adapter: ['', 0]};
const finish = (() => {
  let polling = 0, transportsKey = '';
  const proofOnly = check => check.id === 'adapter' && /Test import required/.test(check.detail) && !/Interface checks missing/.test(check.detail);
  function paintChecks() {
    const checks = setup.checks || [], failed = checks.filter(check => !check.passed), onlyProofs = failed.length === 1 && proofOnly(failed[0]);
    const line = $('#checks-line');
    say(line, !checks.length ? 'Running the setup checks…' : !failed.length ? '✓ All 10 setup checks passed' : onlyProofs ? '✓ 9 of 10 setup checks passed. The test import below proves the routes.' :
      failed.length + ' of 10 setup checks need attention', failed.length && !onlyProofs ? 'error' : 'ok');
    // One line per failed check; the same reason and the same "Go to" are not repeated.
    const listed = (onlyProofs ? [] : failed).filter((check, index, all) => all.findIndex(other => other.detail === check.detail) === index);
    syncList($('#checks-failed'), listed, check => check.id + check.detail, check => {
      const item = node('li', null, 'failed'), [fix, screen] = FIXES[check.id] || ['', -1];
      item.append(node('strong', '✗ ' + check.label), node('div', [check.detail, fix].filter(Boolean).join(' '), 'meta'));
      if (screen >= 0 && listed.find(other => (FIXES[other.id] || [])[1] === screen) === check) { const jump = node('button', 'Go to ' + STEPS[screen], 'link'); jump.type = 'button'; jump.addEventListener('click', () => goStep(screen)); item.append(jump); }
      return item;
    }, () => {});
    const passed = checks.filter(check => check.passed);
    show($('#checks-passed-box'), passed.length > 0);
    put($('#checks-passed-box summary'), failed.length ? 'show the ' + passed.length + ' passed checks' : 'show');
    syncList($('#checks-passed'), passed, check => check.id, check => { const item = node('li', null, 'passed'); item.append(node('strong', '✓ ' + check.label), node('span', ' ' + check.detail, 'meta')); return item; }, () => {});
    show($('#checks-again'), failed.length > 0 && !onlyProofs);
  }
  function authorization(proposal, transport) {
    const pending = proposal.routes.filter(route => !route.proven);
    return 'I authorize this test import of ' + transport + ' into ' + pending.map(route => route.to).join(' and ') + '.';
  }
  function paintProof() {
    const proposal = details.finish || {routes: [], pending: [], transports: []};
    const run = setup.proofRun && (setup.proofRun.running || setup.proofRun.routes.some(step => proposal.routes.some(route => route.id === step.routeId))) ? setup.proofRun : null;
    show($('#proof'), proposal.routes.length > 0);
    // Proven long ago: one line is enough. During and right after a test import, each route shows its result.
    const recent = run && (run.running || Date.now() - Date.parse(run.finishedAt) < 600_000);
    const select = $('#proof-transport'), key = JSON.stringify(proposal.transports), waiting = proposal.pending.length > 0;
    if (key !== transportsKey) {
      transportsKey = key;
      const keep = select.value;
      select.replaceChildren(...proposal.transports.map(item => new Option(item.id + (item.description ? ' · ' + item.description : ''), item.id)));
      select.value = proposal.transports.some(item => item.id === keep) ? keep : proposal.transportId;
    }
    const chosen = proposal.transports.find(item => item.id === select.value) || {id: run?.transportId || proposal.transportId, description: ''};
    show($('#proof-pick'), Boolean(chosen.id) && (waiting || recent)); show($('#proof-routes'), waiting || recent); put($('#proof-id'), chosen.id); put($('#proof-desc'), chosen.description + (waiting ? ' (waiting for ' + proposal.routes.find(route => !route.proven)?.to + ')' : ''));
    show($('#proof-change'), waiting && !run?.running && proposal.transports.length > 1);
    syncList($('#proof-routes'), proposal.routes, route => route.id, () => {
      const row = node('div', null, 'row plain'); row.append(node('span'), node('span', '', 'st right')); return row;
    }, (row, route) => {
      const step = run?.routes.find(entry => entry.routeId === route.id);
      put(row.children[0], route.label);
      const text = route.proven ? '✓ Imported · Return code ' + (step?.code ?? 0) : step ? ({importing: 'Importing…', waiting: 'Waiting', skipped: 'Not run', failed: 'Failed'}[step.status] || step.text) : 'To be tested';
      put(row.children[1], text); row.children[1].className = 'st right ' + (route.proven ? 'ok' : step?.status === 'failed' ? 'no' : step?.status === 'importing' ? 'run' : '');
      row.children[1].title = step?.text || '';
    });
    const confirm = $('#proof-confirm');
    show(confirm.closest('label'), waiting && Boolean(chosen.id));
    if (!run?.running && waiting) confirm.checked = false;
    confirm.disabled = Boolean(run?.running);
    put($('#proof-authorization'), chosen.id ? authorization(proposal, chosen.id) : '');
    const failedStep = run?.routes.find(step => step.status === 'failed');
    if (run?.running) say($('#proof-status'), 'Test import running. Keep this page open.');
    else if (failedStep) say($('#proof-status'), failedStep.text, 'error');
    else if (waiting && !proposal.transports.length) say($('#proof-status'), 'No released transport waits in the import queue. Release one in SAP, then open Finish again.', 'error');
    else if (!waiting) say($('#proof-status'), '✓ Every route was proven by a test import.', 'ok');
    else say($('#proof-status'), '');
  }
  function paintStart() {
    const ready = setup.validationCurrent && setup.checks?.length === 10 && setup.checks.every(check => check.passed) && !setup.proofRun?.running;
    const resume = Boolean(setup.commissioned);
    put($('#setup-start'), resume ? (setup.operational ? 'Back to Transports' : 'Confirm changes and resume') : 'Start using Transport Desk');
    if ($('#setup-start').getAttribute('aria-busy') !== 'true') $('#setup-start').disabled = !ready && !(resume && setup.operational);
    show($('#change-summary'), resume && !setup.operational && (setup.lockDetails || []).length > 0);
    put($('#change-summary'), 'What changed: ' + (setup.lockDetails || []).join(' '));
    show($('#setup-more'), resume);
  }
  function paintAll() { paintChecks(); paintProof(); paintStart(); paintSteps(); }
  async function runChecks() {
    if (setup.restartPending || setup.startupRunning) {
      show($('#proof'), false); $('#setup-start').disabled = true;
      say($('#checks-line'), setup.startupRunning ? 'TD is checking SAP and email after a restart. Wait a moment.' : setup.lockReason, setup.startupRunning ? '' : 'error');
      if (setup.startupRunning) return;
      setup = await api('/api/setup/validate', {}).catch(failure => { say($('#checks-line'), failure.message, 'error'); return setup; });
      if (setup.operational) return openTransports();
      say($('#checks-line'), setup.lockReason, 'error');
      return;
    }
    say($('#checks-line'), 'Running the setup checks…');
    try { setup = await api('/api/setup/validate', {}); details = await api('/api/setup/details'); }
    catch (failure) { say($('#checks-line'), failure.message, 'error'); return; }
    if (shown !== 3) return;
    paintAll();
    if (setup.proofRun?.running) follow();
  }
  async function follow() {
    const token = ++polling;
    while (token === polling && shown === 3) {
      await sleep(1500);
      try { setup = await api('/api/setup'); } catch { continue; }
      if (!setup.proofRun?.running) { await runChecks(); return; }
      paintProof(); paintStart();
    }
  }
  $('#proof-change').addEventListener('click', () => { show($('#proof-select'), true); show($('#proof-pick'), false); });
  $('#proof-transport').addEventListener('change', () => { show($('#proof-select'), false); paintProof(); });
  $('#proof-confirm').addEventListener('change', event => {
    if (!event.currentTarget.checked) return;
    const proposal = details.finish;
    busy(event.currentTarget, $('#proof-status'), 'Starting the test import…', async () => {
      setup = await api('/api/setup/prove', {transportId: $('#proof-transport').value, routeIds: proposal.routes.filter(route => !route.proven).map(route => route.id), confirm: true});
      paintProof(); paintStart();
      follow();
    });
  });
  $('#checks-again').addEventListener('click', event => busy(event.currentTarget, null, '', runChecks));
  $('#setup-start').addEventListener('click', event => busy(event.currentTarget, $('#start-status'), 'Checking once more and starting…', async () => {
    if (!setup.operational) await api('/api/setup/complete', {});
    say($('#start-status'), '');
    show($('#menu'), true);
    await openTransports();
  }));
  return {enter: runChecks, paint: paintAll};
})();
const fill = [fillSap, () => paintPeople(), fillMail, () => finish.paint()];

// Setup > More settings (after the first start): production approval rule, override token and approvals,
// ownership exceptions, adding to an import queue, and the emails TD sent.
$('#setup-more').addEventListener('toggle', async event => {
  if (!event.currentTarget.open) return;
  const config = await api('/api/admin').catch(() => null);
  if (!config) return;
  $('#policy-form').elements.requirePrdMfa.checked = config.approvalPolicy.requirePrdMfa;
  $('#release-setting-form').elements.allowed.checked = config.releaseSetting?.allowed === true;
  const routes = $('#add-queue-form').elements.routeId;
  routes.replaceChildren(...config.routes.filter(route => setup.settings?.routes?.includes(route.id)).map(route => new Option(route.from + ' → ' + route.to + (route.forceOnly ? ' (forced return)' : ''), route.id)));
  paintOutbox(config);
  await loadTickets().catch(failure => say($('#ticket-status'), failure.message, 'error'));
  paintDeviceCert(await api('/api/admin/device-certificate').catch(() => null));
  const recipients = (await api('/api/admin/people')).people || [];
  $('#device-cert-send-form').elements.id.replaceChildren(...recipients.filter(person => person.authType !== 'email').map(person => new Option(person.name + ' — ' + person.email, person.id)));
  certRecipients = recipients; paintCertPreview();
});
// The certificate attached to people's first emails (TD Client on this computer, else the uploaded file).
let certRecipients = [], certItems = [];
function paintCertPreview() {
  const form = $('#device-cert-send-form'), person = certRecipients.find(item => item.id === form.elements.id.value);
  put($('#device-cert-preview'), person ? person.email + ' — ' + certItems.map(item => item.filename + ' · SHA-256 ' + item.fingerprint).join(' | ') : 'Choose a person.');
  form.elements.confirm.checked = false;
}
$('#device-cert-send-form').elements.id.addEventListener('change', paintCertPreview);
$('#device-cert-send-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget, person = certRecipients.find(item => item.id === form.elements.id.value);
  busy(sendButton(form), form.querySelector('.status'), 'Queueing…', async () => {
    if (!person || !certItems.length) throw Error('Choose a person and check the available certificates.');
    const result = await api('/api/admin/device-certificates/send', {id:person.id,email:person.email,
      fingerprints:certItems.map(item => item.fingerprint),confirm:form.elements.confirm.checked});
    form.elements.confirm.checked = false;
    say(form.querySelector('.status'), 'Queued for ' + result.to + '. Check the outbox for delivery.', 'ok');
  });
});
function paintDeviceCert(state) {
  if (!state) return;
  put($('#device-cert-status'), state.text);
  certItems = state.certificates || [];
  $('#device-cert-downloads').replaceChildren(...certItems.map(item => {
    const section = node('div', null, 'block'), button = node('button', 'Download ' + item.filename, 'secondary');
    button.type = 'button';
    button.addEventListener('click', async () => {
      try {
        const found = (await api('/api/admin/device-certificates/download')).find(entry => entry.fingerprint === item.fingerprint);
        if (!found) throw Error('Certificate changed. Refresh settings first.');
        const url = URL.createObjectURL(new Blob([found.pem], {type:'application/x-x509-ca-cert'}));
        const link = node('a'); link.href=url; link.download=found.filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
      } catch (error) { say($('#device-cert-form .status'), error.message, 'error'); }
    });
    section.append(button, node('p', 'SHA-256: ' + item.fingerprint, 'meta')); return section;
  }));
  paintCertPreview();
  show($('#device-cert-remove'), state.uploaded);
}
$('#device-cert-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget, file = form.elements.file.files?.[0];
  busy(sendButton(form), form.querySelector('.status'), 'Saving…', async () => {
    if (!file) throw Error('Choose the root certificate file (root.crt) first.');
    paintDeviceCert(await api('/api/admin/device-certificate', {pem: await file.text()}));
    form.elements.file.value = '';
    say(form.querySelector('.status'), 'Saved. The next first emails carry this certificate.', 'ok');
  });
});
$('#device-cert-remove').addEventListener('click', event => busy(event.currentTarget, $('#device-cert-form .status'), 'Removing…', async () => {
  paintDeviceCert(await api('/api/admin/device-certificate', {remove: true}));
  say($('#device-cert-form .status'), 'Removed.', 'ok');
}));
function paintOutbox(config) {
  const incoming = config.incoming;
  say($('#outbox-status'), !incoming ? 'No mailbox yet.' : incoming.error || (incoming.lastChecked ? 'Inbox last checked ' + whenShort(incoming.lastChecked, true) + '.' : ''), incoming?.error ? 'error' : '');
  $('#outbox').replaceChildren(...config.messages.slice(-20).reverse().map(item => { const line = node('li'); line.append(node('b', item.subject), node('div', item.status + ' · ' + item.to + ' · ' + item.role, 'meta')); return line; }));
}
$('#outbox-refresh').addEventListener('click', event => busy(event.currentTarget, $('#outbox-status'), 'Loading…', async () => paintOutbox(await api('/api/admin'))));
$('#check-inbox').addEventListener('click', event => busy(event.currentTarget, $('#outbox-status'), 'Checking the inbox…', async () => { const result = await api('/api/admin/check-inbox', {});
  paintOutbox(await api('/api/admin'));
  say($('#outbox-status'),result?.error || (result?.lastChecked ? 'Inbox checked '+new Date(result.lastChecked).toLocaleString() : 'No inbox check recorded.'),result?.error ? 'error' : 'ok'); }));
function settingsForm(selector, path, data, done) {
  $(selector).addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    busy(sendButton(form), form.querySelector('.status'), 'Saving…', async () => {
      const result = await api(path, data(form));
      for (const input of form.querySelectorAll('input[type=password]')) input.value = '';
      say(form.querySelector('.status'), typeof done === 'function' ? done(result) : done, 'ok');
      await refreshSetupStatus();
    });
  });
}
settingsForm('#policy-form', '/api/admin/approval-policy', form => ({requirePrdMfa: form.elements.requirePrdMfa.checked}), 'Saved.');
settingsForm('#release-setting-form', '/api/admin/release-setting', form => ({allowed: form.elements.allowed.checked}), result => result.allowed ? 'Saved. Requesters can release their own transports in TD.' : 'Saved. Release in TD is off.');
settingsForm('#override-token-form', '/api/admin/override-token', form => ({token: form.elements.token.value}), 'Override token saved.');
settingsForm('#exception-form', '/api/admin/ownership-exception', form => ({...Object.fromEntries(new FormData(form)), revoke: form.dataset.revoke === '1'}), 'Saved and recorded.');
settingsForm('#add-queue-form', '/api/admin/add-queue', form => ({...Object.fromEntries(new FormData(form)), force: form.elements.force.checked}), 'Added to the import queue and recorded. The transport can now be requested.');
// Setup > More settings > Ticket system (0.5.7): an operations setting; saving it never pauses operations.
const ticketForm = $('#ticket-form');
let ticketCa = '', ticketState = null;
function paintTicketForm() {
  const f = ticketForm.elements, system = f.system.value, api = ['jira', 'servicenow'].includes(system), jira = system === 'jira';
  for (const element of $$('[data-ticket]', ticketForm)) show(element, system !== 'none');
  for (const element of $$('[data-api]', ticketForm)) show(element, api);
  for (const element of $$('[data-jira]', ticketForm)) show(element, jira);
  show($('#ticket-test'), api);
  put($('#ticket-account-label'), jira ? 'Jira account email' : 'ServiceNow user');
  put($('#ticket-secret-label'), jira ? 'API token' : 'Password');
  if (!f.link.dataset.touched && !f.link.value) f.link.placeholder = jira ? 'https://your-site.atlassian.net/browse/{ticket}' : system === 'servicenow' ? 'https://your-instance.service-now.com/nav_to.do?uri=change_request.do?sysparm_query=number={ticket}' : 'https://…{ticket}…';
  const saved = ticketState?.settings || {};
  f.secret.placeholder = saved.secretSaved && saved.system === system ? 'Saved (leave empty to keep)' : '';
  put($('#ticket-note'), system === 'none' ? 'Requests have no ticket field.' : !api ? 'Links only: the ticket shows as a link. TD makes no calls to the ticket system.' :
    'With an API account TD can post status notes and read approvals in the ticket. Without one, the ticket is only a link and TD makes no calls.');
  put($('#ticket-ca'), ticketCa ? 'Certificate chosen: it is installed when you save.' : saved.caInstalled ? 'Trusted for this address only: ' + saved.caSubject : 'No CA file: the address must have a publicly trusted certificate.');
  show($('#ticket-ca-remove'), Boolean(saved.caInstalled) && !ticketCa);
}
function paintTicketStatus() {
  const state = ticketState; if (!state) return;
  const lines = [];
  if (state.health?.down) lines.push({text: state.health.banner, error: true});
  else if (state.inUse && state.health?.lastSuccessAt) lines.push({text: state.settings.systemName + ' answers · last checked ' + whenShort(state.health.lastSuccessAt, true)});
  if (state.notes?.waiting) lines.push({text: plural(state.notes.waiting, 'status note waits', 'status notes wait') + ' to be posted.'});
  for (const item of state.notes?.failed || []) lines.push({text: 'Not posted to ' + item.ticket + ' (' + item.transportId + ', ' + item.event + '): ' + item.error, error: true});
  if (state.waitingApprovals) lines.push({text: plural(state.waitingApprovals, 'request waits', 'requests wait') + ' for a decision in the ticket.'});
  for (const item of state.history || []) lines.push({text: whenShort(item.at, true) + ' · ' + item.text});
  $('#ticket-history').replaceChildren(...lines.slice(0, 8).map(item => { const line = node('li', item.text, item.error ? 'failed' : ''); return line; }));
  show($('#ticket-retry'), Boolean(state.notes?.failed?.length));
}
async function loadTickets(state) {
  ticketState = state || await api('/api/admin/tickets');
  const saved = ticketState.settings, f = ticketForm.elements;
  for (const key of ['system', 'link', 'account', 'approvedStatus', 'rejectedStatus', 'alertMinutes']) { untouch(f[key]); f[key].value = saved[key] ?? ''; }
  f.required.checked = saved.required; f.postStatus.checked = saved.postStatus; f.secret.value = ''; f.caFile.value = ''; ticketCa = '';
  paintTicketForm(); paintTicketStatus();
}
function ticketInput() {
  const f = ticketForm.elements;
  return {system: f.system.value, link: f.link.value.trim(), required: f.required.checked, postStatus: f.postStatus.checked, account: f.account.value.trim(),
    secret: f.secret.value, approvedStatus: f.approvedStatus.value.trim(), rejectedStatus: f.rejectedStatus.value.trim(), alertMinutes: Number(f.alertMinutes.value || 30), ...(ticketCa ? {ca: ticketCa} : {})};
}
ticketForm.elements.system.addEventListener('change', paintTicketForm);
ticketForm.elements.caFile.addEventListener('change', async event => {
  const chosen = event.currentTarget.files[0];
  ticketCa = chosen ? await chosen.text() : '';
  if (ticketCa && !ticketCa.includes('-----BEGIN CERTIFICATE-----')) { ticketCa = ''; event.currentTarget.value = ''; say($('#ticket-status'), 'Choose a certificate file in PEM format (it starts with -----BEGIN CERTIFICATE-----).', 'error'); }
  paintTicketForm();
});
$('#ticket-ca-remove').addEventListener('click', event => busy(event.currentTarget, $('#ticket-status'), 'Removing the certificate…', async () => {
  await loadTickets(await api('/api/admin/tickets', {...ticketInput(), removeCa: true}));
  say($('#ticket-status'), 'Certificate removed.', 'ok');
}));
ticketForm.addEventListener('submit', event => {
  event.preventDefault();
  busy($('#ticket-save'), $('#ticket-status'), 'Saving…', async () => {
    await loadTickets(await api('/api/admin/tickets', ticketInput()));
    say($('#ticket-status'), 'Ticket settings saved. Operations continue.', 'ok');
  });
});
$('#ticket-test').addEventListener('click', event => busy(event.currentTarget, $('#ticket-status'), 'Testing the connection…', async () => {
  const result = await api('/api/admin/tickets/test', ticketInput());
  say($('#ticket-status'), result.text, result.ok ? 'ok' : 'error');
}));
$('#ticket-retry').addEventListener('click', event => busy(event.currentTarget, $('#ticket-status'), 'Retrying…', async () => {
  await loadTickets(await api('/api/admin/tickets/retry', {}));
  say($('#ticket-status'), 'The refused notes are tried again within a minute.', 'ok');
}));
$('#exception-revoke').addEventListener('click', () => { const form = $('#exception-form'); form.dataset.revoke = '1'; form.requestSubmit(); delete form.dataset.revoke; });

// ---- Live updates: in place, never under a finger, keeping what is on screen where it is ----------------------
const live = window.tdLive = {refreshes: 0, shifted: 0, touching: false, lastScroll: 0, lastUse: Date.now(), programmatic: 0, active: 5000, idle: 5000};
// Measure what sits at the top of the screen before an update and scroll back by any shift after it.
function keepInPlace(update) {
  const top = $('.shell').getBoundingClientRect().bottom + 1;
  // Several anchors: the first one still on the page after the update decides (an anchor may be removed by it).
  const anchors = $$('#transports :is(.row, .card, .queue, h1, h2, .more-rows, .bar)').filter(element => element.getClientRects().length && element.getBoundingClientRect().top >= top)
    .slice(0, 6).map(element => [element, element.getBoundingClientRect().top]);
  update();
  const [anchor, before] = anchors.find(([element]) => element.isConnected && element.getClientRects().length) || [];
  if (!anchor) return;
  const shift = anchor.getBoundingClientRect().top - before;
  if (Math.abs(shift) >= 1 && scrollY > 0) { const from = scrollY; live.programmatic = Date.now(); window.scrollBy(0, shift); live.shifted += scrollY - from; }
  live.kept = {anchor: anchor.tagName + ' ' + (anchor.textContent || '').trim().slice(0, 30), shift: Math.round(shift), y: Math.round(scrollY)};
}
let tickTimer = null, tickDue = 0;
function schedule(ms) { clearTimeout(tickTimer); tickDue = Date.now() + ms; tickTimer = setTimeout(tick, ms); }
function used() { live.lastUse = Date.now(); if (tickTimer && tickDue - Date.now() > live.active) schedule(live.active); }
for (const type of ['touchstart', 'pointerdown', 'keydown']) addEventListener(type, () => { if (type === 'touchstart') live.touching = true; used(); }, {passive: true, capture: true});
for (const type of ['touchend', 'touchcancel']) addEventListener(type, () => { live.touching = false; used(); }, {passive: true, capture: true});
addEventListener('scroll', () => { if (Date.now() - live.programmatic > 200) { live.lastScroll = Date.now(); used(); } }, {passive: true, capture: true});
const quiet = () => !live.touching && Date.now() - live.lastScroll > 1200 && !document.hidden &&
  !document.querySelector('#transports [aria-busy="true"]');
async function tick() {
  tickTimer = null;
  if (session?.user && view === 'transports') {
    if (!quiet() && (document.hidden || live.touching || Date.now()-live.lastUse < 10000)) { schedule(1000); return; }
    await refreshWork().then(() => notice(), notice);
  } else if (view === 'sign-in' && session?.ssoConfigured && !document.hidden) {
    try {
      const current = await api('/api/session');
      if (view === 'sign-in' && current.ssoAvailable !== session.ssoAvailable) {
        session = current;
        paintSignInOptions(new URLSearchParams(location.search));
        say($('#sign-in-status'), session.ssoAvailable ? '' : 'Company sign-in is unavailable. Use your local TD account.');
      }
    } catch {
      // Keep the sign-in form usable while Server is restarting.
    }
  } else if (session?.user?.admin && ['people', 'reports', 'setup'].includes(view) && !document.hidden) {
    const currentView = view;
    try {
      const current = await api('/api/setup');
      if (view === currentView) paintBanner(current);
    } catch {
      // Keep the last known pause visible until the server replies.
    }
  }
  schedule(Date.now() - live.lastUse > 120000 ? live.idle : live.active);
}
schedule(live.active);
document.addEventListener('visibilitychange', () => { if (!document.hidden && session?.user && view === 'transports') refreshWork().catch(() => {}); });

$('#people-home').append($('#people-panel'));
initialize().catch(notice);

const sf=$('#schedule-form'), sc=id=>$('#schedule-'+id);
let scheduleRevision;
for(const [i,label] of ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].entries()){
  const day=node('label',label),box=node('input');box.type='checkbox';box.value=i;day.prepend(box);sc('days').append(day);
}
function addTime(value=''){
  const line=node('div'),field=node('input'),remove=node('button','Remove');
  field.type='time';field.value=value;field.setAttribute('aria-label','Import time');
  remove.type='button';remove.onclick=()=>line.remove();line.append(field,remove);sc('times').append(line);
}
$('#add-time').onclick=()=>addTime();
function scheduleFields(){
  const mode=sc('mode').value, weekly=sc('calendar').value==='weekly';
  show($('#minutes-row'),mode==='minutes');sc('min').disabled=mode!=='minutes';
  show($('#times-row'),mode==='times');show($('#calendar-row'),mode!=='legacy');
  show(sc('days'),weekly);show($('#date-row'),!weekly);
}
sf.onchange=scheduleFields;
function displaySchedule(c){
  if(typeof scheduleView==='function')c=scheduleView(c); // 0.5.7: one landscape's schedule (landscapes.js)
  scheduleRevision=c.revision;
  put(sc('next'),(c.next?'Next run '+new Date(c.next).toLocaleString(undefined,{timeZone:c.zone}):c.enabled?'No future runs':'Automatic imports suspended')+' · Server time ('+c.zone+')');
  sc('enabled').checked=c.enabled;sc('mode').value=c.mode;sc('min').value=c.minutes;
  sc('mode').options[0].textContent='Default • every '+c.seconds+' seconds, every day';
  sc('calendar').value=c.date?'once':'weekly';sc('date').value=c.date;
  for(const b of $$('#schedule-days input'))b.checked=c.days.includes(Number(b.value));
  sc('times').replaceChildren();(c.times.length?c.times:['09:00']).forEach(addTime);
  scheduleFields();
  sf.querySelector('fieldset').disabled=false;
}
async function openSchedule(){
  showPage('schedule');sf.querySelector('fieldset').disabled=true;
  put(sc('next'),'');say(sc('status'),'Loading…');
  try{const c=await api('/api/schedule');displaySchedule(c);say(sc('status'),'');}
  catch(e){say(sc('status'),e.message,'error');}
}
sf.onsubmit=e=>{
  e.preventDefault();
  busy(sc('save'),sc('status'),'Saving…',async()=>{
    const mode=sc('mode').value,once=mode!=='legacy'&&sc('calendar').value==='once';
    if(once&&!sc('date').value)throw Error('Select a date.');
    const c=await api('/api/schedule',{revision:scheduleRevision,enabled:sc('enabled').checked,mode,
      minutes:mode==='minutes'?Number(sc('min').value):15,
      times:mode==='times'?$$('#schedule-times input').map(el=>el.value):[],
      days:mode==='legacy'||once?[0,1,2,3,4,5,6]:$$('#schedule-days input:checked').map(el=>Number(el.value)),
      date:once?sc('date').value:'',...(typeof scheduleExtra==='function'?scheduleExtra():{})});
    displaySchedule(c);say(sc('status'),c.enabled?'Schedule saved.':'All automatic imports suspended.','ok');
  });
};
