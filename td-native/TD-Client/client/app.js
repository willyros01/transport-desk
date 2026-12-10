'use strict';

const $ = selector => document.querySelector(selector);
const form = $('#request');
const routeSelect = form.elements.routeId;
const transportSelect = form.elements.transportId;
const message = $('#message');
const focusId = new URLSearchParams(location.search).get('request');
let state;
let session;
let config;
let adminTab = 'access';

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (className) element.className = className;
  return element;
}

async function api(path, data) {
  const response = await fetch(path, data ? {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)
  } : {cache: 'no-store'});
  const result = await response.json();
  if (!response.ok) { if (response.status === 401 && session?.user && path !== '/api/session') await initialize(); throw new Error(result.error); }
  return result;
}

function notice(text, isError = false, anchor, fallback) {
  const target = [anchor, fallback].find(element => element?.isConnected && element.getClientRects().length);
  if (!target) {
    message.classList.toggle('error', isError);
    message.textContent = text;
    message.hidden = false;
    return;
  }
  message.hidden = true;
  let feedback = target.nextElementSibling;
  if (!feedback?.classList.contains('inline-action-feedback')) {
    feedback = node('p', '', 'inline-action-feedback');
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-atomic', 'true');
    target.after(feedback);
  }
  feedback.classList.toggle('error', isError);
  feedback.textContent = text;
}

function destinationAnchor() {
  return ['#setup-view #wizard-title','#work-view #work-title','#bootstrap h2','#sign-in h2','#session']
    .map(selector=>$(selector)).find(element=>element?.getClientRects().length);
}

function action(label, handler, fallback) {
  const button = node('button', label, 'secondary');
  button.type = 'button';
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.setAttribute('aria-busy','true');
    notice('Working…', false, button);
    const report = (text, error = false) => {
      const replacement = button.closest('article')?.id;
      const updated = replacement && document.getElementById(replacement);
      const newAction = updated && [...updated.querySelectorAll('button')].find(item => item.textContent === label);
      notice(text, error, button, newAction || updated?.querySelector('h3') || fallback);
    };
    try { await handler(report); }
    catch (error) { report(error.message, true); }
    finally { button.disabled = false; button.removeAttribute('aria-busy'); }
  });
  return button;
}

function showTransports() {
  const selected = transportSelect.value;
  const route = state.requestRoutes.find(item => item.id === routeSelect.value);
  $('#request-force-label').hidden=!route?.forceOnly;form.elements.force.required=Boolean(route?.forceOnly);if(!route?.forceOnly)form.elements.force.checked=false;
  const ready = route ? (state.eligibleByRoute[route.id]||[]).filter(id=>!state.occupied.some(item=>item.transportId===id&&item.to===route.to)) : [];
  transportSelect.replaceChildren(...ready.map(id => new Option(id + ' · ' +
    (state.samples.find(item => item.id === id)?.description || id), id)));
  if (ready.includes(selected)) transportSelect.value = selected;
  if (!ready.length) transportSelect.append(new Option('No unrequested transports in this queue', ''));
  form.querySelector('button').disabled = !ready.length || form.hasAttribute('aria-busy');
}

function requestCard(record, review = false) {
  const card = node('article', null, 'record');
  card.id = 'request-' + record.id + (review ? '-review' : '');
  card.tabIndex = -1;
  const next = record.override ? undefined : record.route.approvers[record.approvals.length];
  const operation = state.operations?.find(item => item.requestId === record.id);
  const imported = state.attempts.find(attempt => attempt.requestId === record.id);
  const scheduled = Date.parse(record.runAt) > Date.now();
  card.append(node('h3', record.transportId + ' → ' + record.route.to),
    node('p', (record.force?.enabled?'FORCED TRANSPORT · ':'')+'Requested by ' + record.requesterName), node('p', record.reason));
  const reference=action('Copy request reference',async report=>{try{await navigator.clipboard.writeText(record.id);report('Request reference copied.');}catch{report('Copy manually: '+record.id);}});card.append(reference);
  for (const approval of record.approvals) {
    card.append(node('p', approval.role + ' approved by ' + approval.actorName + (approval.reason ? ' · ' + approval.reason : '')));
  }
  if (record.override) card.append(node('p', 'Token override by ' + record.override.actorName +
    ' · ' + record.override.reason + ' · ' + new Date(record.override.at).toLocaleString()));
  if (record.cancellation) card.append(node('p', 'Withdrawn by ' + record.cancellation.actorName + ' · ' + record.cancellation.reason));
  else if (record.rejection && !record.override) card.append(node('p', 'Denied by ' + record.rejection.actorName +
    (record.rejection.reason ? ' · ' + record.rejection.reason : '')));
  else if (imported) card.append(node('p', imported.result + ' · RC ' + imported.code));
  else if (operation) card.append(node('p', operation.status + (operation.lastError ? ' · ' + operation.lastError : '')));
  else if (next) card.append(node('p', 'Awaiting ' + next));
  else card.append(node('p', scheduled ? 'Scheduled for ' + new Date(record.runAt).toLocaleString() : 'Ready to import'));

  if (review) {
    const actions = node('div', null, 'actions');
    const reason = node('textarea');
    reason.rows = 2;
    reason.maxLength = 500;
    const reasonLabel = node('label', 'Decision reason (required for denial)');
    reasonLabel.append(reason);
    card.append(reasonLabel);
    for (const [label, decision] of [['Approve', 'approve'], ['Deny', 'reject']]) {
      actions.append(action(label, async report => {
        await api('/api/approve', {id: record.id, role: next, decision, reason: reason.value});
        await refresh();
        report(record.transportId + (decision === 'approve' ? ' approved.' : ' denied.'));
      }, $('#review-heading')));
    }
    if (session.ssoConfigured && (typeof record.route.isProduction==='boolean'?record.route.isProduction:record.route.id==='qa-prd') && state.approvalPolicy.requirePrdMfa) {
      const verify = node('a', 'Verify for PRD', 'button');
      verify.href = '/auth/login?verify=1&request=' + encodeURIComponent(record.id);
      actions.append(verify);
    }
    card.append(actions);
  } else if (!record.cancellation && (!record.rejection || record.override) && !imported && !next && session.user.admin) {
    const button = action(operation ? 'Check import status' : 'Start import', async report => {
      const attempt = await api('/api/dev/import', {id: record.id});
      await refresh();
      report(attempt.transportId + ' · ' + attempt.result + ' · RC ' + attempt.code, attempt.code >= 8);
    }, $('#review-heading'));
    button.disabled = scheduled;
    card.append(button);
  }
  if (!review && !record.cancellation && !imported && !record.override && state.overrideConfigured) {
    const details = node('details');
    details.append(node('summary', 'Approve with override token'));
    const overrideForm = node('form');
    const token = node('input');
    token.type = 'password';
    token.autocomplete = 'off';
    token.required = true;
    const tokenLabel = node('label', 'Override token');
    tokenLabel.append(token);
    const reason = node('textarea');
    reason.required = true;
    reason.maxLength = 500;
    const reasonLabel = node('label', 'Mandatory override reason');
    reasonLabel.append(reason);
    const submit = node('button', 'Approve with token');
    overrideForm.append(tokenLabel, reasonLabel, submit);
    overrideForm.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      notice('Submitting approval…', false, submit);
      try {
        await api('/api/override', {id: record.id, token: token.value, reason: reason.value});
        token.value = '';
        await refresh();
        notice('Request approved by token override. Your identity and reason were recorded.',false,submit,document.getElementById(card.id)?.querySelector('h3') || $('#review-heading'));
      } catch (failure) { token.value = ''; notice(failure.message, true, submit); }
      finally { submit.disabled = false; }
    });
    details.append(overrideForm);
    card.append(details);
  }
  if (!review && !record.cancellation && !imported && (!operation || operation.status === 'Prepared') && (session.user.admin || record.requesterId === session.user.id)) {
    const details = node('details'); details.append(node('summary', 'Withdraw request'));
    const form = node('form'), label = node('label', 'Withdrawal reason'), reason = node('textarea'); reason.required = true; reason.maxLength = 500; label.append(reason);
    const button = node('button', 'Withdraw request'); form.append(label, button);
    form.addEventListener('submit', async event => { event.preventDefault(); button.disabled = true; notice('Withdrawing request…',false,button); try { await api('/api/cancel', {id: record.id, reason: reason.value}); await refresh(); notice('Request withdrawn. Its audit record was retained.',false,button,document.getElementById(card.id)?.querySelector('h3') || $('#review-heading')); } catch (failure) { notice(failure.message, true,button); } finally { button.disabled = false; } });
    details.append(form); card.append(details);
  }
  return card;
}

function renderOverview(state) {
  const queues=Object.entries(state.queues||{}), total=queues.reduce((n,[,items])=>n+items.length,0);
  $('#metric-systems').textContent=total;
  const max=Math.max(1,...queues.map(([,items])=>items.length));
  $('#metric-queues').replaceChildren(...queues.map(([system,items])=>{
    const row=node('div',null,'queue-meter'), line=node('div',null,'metric-line');
    line.append(node('span',system),node('strong',String(items.length)));
    const bar=node('div',null,'progress-track'), fill=node('span');fill.style.width=(100*items.length/max)+'%';bar.append(fill);row.append(line,bar);return row;
  }));
  $('#metric-requests').textContent=state.requests.length;
  $('#metric-approvals').textContent=state.requests.filter(r=>r.canReview).length;
  const completed=new Set(state.attempts.map(a=>a.requestId));
  const open=state.requests.filter(r=>!completed.has(r.id)&&!r.cancellation&&(!r.rejection||r.override)).length;
  $('#metric-request-status').textContent=open+' open · '+state.requests.filter(r=>r.rejection).length+' denied · '+state.requests.filter(r=>r.cancellation).length+' withdrawn';
  const good=state.attempts.filter(a=>[0,4].includes(a.code)).length,bad=state.attempts.length-good;
  $('#metric-success').textContent=good;$('#metric-failure').textContent=bad;
  $('#metric-import-bar span').style.width=(state.attempts.length?100*good/state.attempts.length:0)+'%';
  $('#metric-import-summary').textContent=state.attempts.length?good+' of '+state.attempts.length+' visible attempts returned RC 0 or 4':'No import attempts yet';
  $('#metric-health').textContent=state.connectionMode==='sap'&&!state.scheduler.lastError&&!Object.values(state.systemStatus||{}).some(s=>s.online===false)?'Connected':'Attention';
  $('#metric-scheduler').textContent=state.scheduler.lastError|| (state.scheduler.lastRun?'Last worker cycle: '+new Date(state.scheduler.lastRun).toLocaleString():'Worker starting');
  $('#metric-system-status').replaceChildren(...queues.map(([system])=>{
    const online=state.systemStatus?.[system]?.online;
    const li=node('li'),dot=node('span',online===true?'●':online===false?'●':'○',online===true?'status-good':online===false?'status-bad':'status-unknown');
    li.append(dot,node('span',system+' — '+(online===true?'Online':online===false?'Unavailable':'Not reported')));return li;
  }));
}
function loadAppearance(){
  const root=document.documentElement;let size='large';
  try{size=localStorage.getItem('td-text')||size;}catch{}
  function apply(){
    const hour=new Date().getHours(),theme=hour>=6&&hour<18?'light':'dark';
    root.dataset.theme=theme;root.dataset.text=size;
    $('#theme-toggle').textContent=theme==='light'?'Day · Auto':'Night · Auto';
    $('#text-toggle').textContent=size==='large'?'A++':'A+';
    try{localStorage.setItem('td-text',size);}catch{}
  }
  $('#text-toggle').addEventListener('click',()=>{size=size==='large'?'extra':'large';apply()});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)apply()});
  window.addEventListener('focus',apply);setInterval(apply,30000);apply();
}
loadAppearance();

async function refresh() {
  const setup = await refreshSetup(false);
  if (!setup.operational) { await refreshSetup(true); return; }
  state = await api('/api/dev');
  renderOverview(state);
  $('#my-sap-id').textContent=session.user.sapUserId?'SAP user: '+session.user.sapUserId:'No SAP user ID mapped. Contact administrator.';
  $('#my-transport-list').replaceChildren(...(state.myTransports.length?state.myTransports.map(t=>{const card=node('article',null,'record');card.append(node('strong',t.id+' · '+t.status),node('p',t.description),node('p','SAP owner: '+t.owner+' · '+t.type));if(t.status==='Modifiable')card.append(node('p','Release in SAP before requesting movement.'));return card;}):[node('p','No owned transports discovered.')]));

  $('#entry-system').textContent = state.landscape.entry;
  $('#scheduler-status').textContent = state.scheduler.lastError ||
    (state.scheduler.lastRun ? 'Worker last ran at ' + new Date(state.scheduler.lastRun).toLocaleTimeString() :
    'Automatic worker is starting.');
  $('#connection').textContent = {
    sap: 'Connected through SAP RFC to the configured entry system',
    offline: 'DEV connection unavailable'
  }[state.connectionMode];
  $('#new-request').hidden = !state.requestRoutes.length;
  $('#show-override').hidden=!state.overrideConfigured;
  const previous = routeSelect.value;
  routeSelect.replaceChildren(...state.requestRoutes.map(item => new Option(item.from + ' → ' + item.to, item.id)));
  if (state.requestRoutes.some(route => route.id === previous)) routeSelect.value = previous;
  showTransports();

  $('#queues').replaceChildren(...Object.entries(state.queues).map(([system, transports]) => {
    const card = node('div', null, 'queue');
    const list = node('ul');
    list.append(...transports.map(id => node('li', id)));
    card.append(node('h3', system), transports.length ? list : node('p', 'Empty'));
    if (state.systemStatus?.[system]?.online === false) card.append(node('p', 'System unavailable. Showing the last known queue.'));
    return card;
  }));
  const inbox = state.requests.filter(record => record.canReview);
  $('#inbox').replaceChildren(...(inbox.length ? inbox.map(record => requestCard(record, true)) : [node('p', 'No requests awaiting your approval.')]));
  $('#requests').replaceChildren(...(state.requests.length
    ? state.requests.map(record => requestCard(record)) : [node('p', 'No visible transport requests.')]));
  $('#history').replaceChildren(...(state.attempts.length ? [...state.attempts].reverse().map(attempt => {
    const card = node('article', null, 'record');
    const details = node('details');
    const steps = node('ol');
    steps.append(...attempt.steps.map(step => node('li', new Date(step.at).toLocaleTimeString() + ' · RC ' + step.code + ' · ' + step.message)));
    details.append(node('summary', 'View detailed log'), steps);
    if (attempt.operationId) {
      const load = node('button', 'Read current host log', 'secondary'); load.type = 'button';
      const output = node('pre'); output.className = 'host-log'; output.hidden = true;
      load.addEventListener('click', async () => {
        load.disabled = true;
        notice('Reading host log…',false,load);
        try { const result = await api('/api/transport-log?request=' + encodeURIComponent(attempt.requestId)); output.textContent = result.log?.text || result.job.steps.map(step => step.at + ' RC=' + step.code + ' ' + step.message).join('\n'); output.hidden = false; notice('Host log loaded.',false,load); }
        catch (error) { notice(error.message, true, load); }
        finally { load.disabled = false; }
      });
      details.append(load, output);
    }

    card.append(node('h3', attempt.transportId + ' · ' + attempt.result + ' · RC ' + attempt.code),
      node('p', attempt.from + ' → ' + attempt.to + ' · via ' + (attempt.entry || 'DEV') + ' · ' + attempt.trigger), details);
    return card;
  }) : [node('p', 'No imports yet.')]));
}

function displayAccount() {
  const selection = $('#account').value;
  const user = config.users.find(item => item.id === selection);
  const fields = $('#access-form').elements;
  for (const field of ['id', 'name', 'email', 'login', 'sapUserId']) fields[field].value = user?.[field] || '';
  fields.id.readOnly = Boolean(user);
  fields.login.readOnly = Boolean(user);
  fields.authType.value = user?.authType || 'local';
  fields.authType.disabled = Boolean(user);
  fields.authType.querySelector('option[value=sso]').disabled = !config.ssoConfigured;
  fields.admin.checked = Boolean(user?.admin);
  fields.enabled.checked = user?.requestedEnabled ?? user?.enabled ?? true;
  fields.password.value = ''; fields.confirmPassword.value = '';
  $('#directory-status').textContent = user?.verification === 'pending-sso' ? 'Pending: the user must complete a verified company sign-in before activation.' : user?.verification || '';
  showAccountMethod();
  $('#permissions').replaceChildren(...config.routes.map(route => {
    const fieldset = node('fieldset');
    fieldset.append(node('legend', route.from + ' → ' + route.to));
    for (const permission of ['request', ...(route.approvalRoles || route.approvers)]) {
      const label = node('label', null, 'check');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'permission:' + route.id;
      checkbox.value = permission;
      checkbox.checked = user?.permissions[route.id]?.includes(permission) || false;
      checkbox.disabled = permission === 'request' && fields.authType.value === 'email';
      label.append(checkbox, node('span', permission === 'request' ? 'Can request' : 'Can approve as ' + permission));
      fieldset.append(label);
    }
    return fieldset;
  }));
}

function showMailFields() {
  const provider = $('#mail-setup-form').elements.provider.value;
  $('#quick-mail-fields').hidden = !['gmail','icloud'].includes(provider);
  $('#icloud-fields').hidden = provider !== 'icloud';
  $('#quick-mail-help').textContent = provider === 'gmail' ? 'Use your Google email address and a 16-character app password created with 2-Step Verification. No server names or ports are needed.' : 'Use your iCloud email address and an app-specific password from your Apple Account. No server names or ports are needed.';
  $('#microsoft-fields').hidden = provider !== 'microsoft';
  $('#mail-connect').hidden = provider === 'microsoft';
  $('#custom-fields').hidden = !['custom', 'gateway'].includes(provider);
  $('#imap-fields').hidden = provider !== 'custom';
  $('#gateway-fields').hidden = provider !== 'gateway';
  $('#graph-fields').hidden = provider !== 'graph';
  $('#workspace-fields').hidden = provider !== 'workspace';
  for (const field of $('#mail-setup-form').querySelectorAll('input,textarea')) field.disabled=Boolean(field.closest('[hidden]'));
}

function fillMailSettings(settings) {
  const fields = $('#mail-setup-form').elements;
  for (const key of ['provider', 'address', 'smtpHost', 'smtpPort', 'smtpFrom', 'smtpUser',
    'imapHost', 'imapPort', 'imapUser', 'imapAddress', 'imapMailbox', 'graphMailbox', 'tenantId', 'clientId', 'workspaceMailbox', 'serviceAccount']) {
    fields[key].value = settings[key] || (key === 'smtpPort' ? 587 : key === 'imapPort' ? 993 : '');
  }
  for (const name of ['icloudPassword', 'smtpPassword', 'imapPassword', 'gatewayToken', 'clientSecret', 'privateKey']) fields[name].value = '';
  fields.smtpSecure.checked = Boolean(settings.smtpSecure);
  $('#icloud-imap-user').value = settings.provider === 'icloud' ? settings.imapUser || '' : '';
  $('#microsoft-address').value=settings.provider==='microsoft'?settings.address||'':'';
  $('#microsoft-app-id').value=settings.provider==='microsoft'?settings.clientId||'':'';
  $('#mail-fields').disabled = settings.managed;
  $('#mail-setup-status').textContent = settings.managed ? 'Email settings are managed by the server.' :
    'Mailbox credentials are encrypted on the TD server and restored after restart. Leave password fields blank to keep the saved connection.';
  showMailFields();
}

async function showAdmin(preferred, tab = adminTab) {
  adminTab = tab;
  config = await api('/api/admin');
  $('#override-token-status').textContent = config.overrideConfigured ?
    'A token is configured. Any logged-in user with the token can override the workflow with a reason.' :
    'Set the shared token to enable workflow overrides.';
  $('#approval-policy-form').elements.requirePrdMfa.checked = config.approvalPolicy.requirePrdMfa;
  for (const key of ['senderName', 'subjectPrefix']) $('#email-settings-form').elements[key].value = config.emailSettings[key];
  const picker = $('#account');
  const selected = preferred ?? picker.value;
  picker.replaceChildren(...config.users.map(user => new Option(user.name + ' (' + user.id + ')', user.id)));
  picker.append(new Option('Add approver or account', ''));
  if ([...picker.options].some(option => option.value === selected)) picker.value = selected;
  displayAccount();
  $('#outbox').replaceChildren(...(config.messages.length ? config.messages.map(item => {
    const card = node('article', null, 'record');
    card.append(node('h3', item.subject), node('p', item.status + ' · ' + item.to + ' · ' + item.role), node('p', item.text));
    return card;
  }) : [node('p', 'No approval emails yet.')]));
  const incoming = config.incoming;
  $('#inbox-status').textContent = !incoming ? 'Email replies are disabled until a mailbox is configured.' :
    incoming.error || (incoming.lastChecked ? 'Inbox last checked at ' + new Date(incoming.lastChecked).toLocaleString() : 'Waiting for the first inbox check.');
  if (incoming?.gateway) $('#inbox-status').textContent = incoming.lastChecked ?
    'Gateway last received email at ' + new Date(incoming.lastChecked).toLocaleString() : 'Waiting for incoming mail from the gateway.';
  $('#check-inbox').hidden = !incoming || Boolean(incoming.gateway);
  fillMailSettings(config.mailSetup);
  $('#work-view').hidden = true;
  $('#admin-view').hidden = tab !== 'access';
  $('#email-view').hidden = tab !== 'email';
  $('#setup-view').hidden = true; $('#transports-view').hidden = true;
  await refreshSetup(false);
}

async function initialize() {
  for(const input of document.querySelectorAll('input[name=token]'))input.value='';
  session = await api('/api/session');
  $('#activation').hidden = session.licensing.activated;
  $('#bootstrap').hidden = !session.licensing.activated || !session.bootstrapRequired;
  $('#sign-in').hidden = !session.licensing.activated || session.bootstrapRequired || Boolean(session.user);
  $('#workspace').hidden = !session.licensing.activated || !session.user;
  $('#activation-owner-status').textContent = session.licensing.ownerPrepared ? 'Enter the license supplied by your owner.' : 'This server build has no trusted owner verification key. Contact the release owner.';
  if (!session.licensing.activated || session.bootstrapRequired) return;
  $('#demo-sign-in').hidden = !session.localLoginAvailable;
  $('#company-sign-in').hidden = !session.ssoConfigured;
  $('#company-interaction').hidden = !new URLSearchParams(location.search).has('sso');
  $('#company-interaction').textContent = 'Company sign-in needs attention. Use company sign-in, or your separate local account if you have one.';
  if (!session.user) {
    try {
      if (sessionStorage.getItem('td-sign-out-result')) {
        sessionStorage.removeItem('td-sign-out-result');
        notice('Signed out.',false,$('#sign-in h2'));
      }
    } catch {}
    return;
  }
  $('#session').replaceChildren(node('span', session.user.name), action('Sign out', async () => {
    await api('/auth/logout', {});
    try { sessionStorage.setItem('td-sign-out-result','1'); } catch {}
    location.reload();
  }));
  $('#show-admin').hidden = !session.user.admin;
  $('#show-email').hidden = !session.user.admin;
  $('#show-setup').hidden = !session.user.admin;
  $('#show-transports').hidden = !session.user.admin;
  $('#worker').hidden = !session.user.admin;
  const setup = await refreshSetup(true);
  if (setup.operational) await refresh();
}

function showAccountMethod() {
  const fields = $('#access-form').elements;
  const kind = fields.authType.value;
  $('#local-password-fields').hidden = kind !== 'local';
  $('#sso-account-fields').hidden = kind !== 'sso';
  $('#email-only-info').hidden = kind !== 'email';
  fields.password.required = kind === 'local' && !fields.id.readOnly;
  fields.confirmPassword.required = fields.password.required;
  fields.login.required = kind === 'sso';
  fields.admin.disabled = kind === 'email';
  if (kind === 'email') {fields.admin.checked = false;fields.sapUserId.value='';}
  fields.sapUserId.disabled=kind==='email';
  for (const checkbox of document.querySelectorAll('#permissions input[value="request"]')) {
    checkbox.disabled = kind === 'email'; if (checkbox.disabled) checkbox.checked = false;
  }
}
// Setup screens are drawn by the wizard module at the end of this file (setupWizard).
function paintWizard(setup) {
  const active = !setup.operational && session.user.admin;
  for (const id of ['show-work','show-admin','show-email','show-transports','worker']) $('#'+id).hidden = !setup.operational || (id !== 'show-work' && !session.user.admin);
  $('#wizard-header').hidden = !active || $('#setup-view').hidden;
  if (active && !$('#setup-view').hidden) return setupWizard.render(setup);
}
async function refreshSetup(show = false) {
  const setup = await api('/api/setup');
  $('#show-work').disabled = !setup.operational;
  $('#show-reports').hidden = !setup.operational;
  if (!setup.operational || show) $('#reports-view').hidden = true;
  if (!setup.operational) { $('#show-override').hidden = true; $('#override-view').hidden = true; }
  $('#setup-lock-status').textContent = setup.startupRunning ? 'TD is checking SAP and email after a restart. Operations are locked until it finishes.' :
    setup.operational ? 'Setup complete. Operations enabled.' : session.user.admin ? '' : 'Transport Desk is locked until an administrator finishes setup.';
  if (session.user.admin) {
    if (show) {
      $('#setup-view').hidden = setup.operational;
      $('#work-view').hidden = !setup.operational;
      $('#admin-view').hidden = true; $('#email-view').hidden = true; $('#transports-view').hidden = true;
    }
  } else if (!setup.operational) {
    $('#work-view').hidden = true;
  }
  await paintWizard(setup);
  if (setup.startupRunning) setTimeout(() => refreshSetup(true).then(s => { if (s.operational) return refresh(); }).catch(e => notice(e.message, true)), 1000);
  return setup;
}

routeSelect.addEventListener('change', showTransports);
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter || form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  form.setAttribute('aria-busy','true');
  notice('Submitting request…',false,button);
  try {
    const data = Object.fromEntries(new FormData(form));
    data.force=form.elements.force.checked;
    if (data.runAt) data.runAt = new Date(data.runAt).toISOString();
    await api('/api/requests', data);
    form.reset();
    notice(data.transportId + ' submitted for approval.',false,button);
    await refresh();
  } catch (error) { notice(error.message, true,button); }
  finally { form.removeAttribute('aria-busy'); showTransports(); }
});
$('#demo-sign-in').addEventListener('submit', async event => {
  event.preventDefault();
  const signInForm = event.currentTarget;
  const button = signInForm.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  notice('Signing in…', false, button);
  try {
    await api('/auth/local', Object.fromEntries(new FormData(signInForm)));
    signInForm.reset();
    message.hidden = true;
    await initialize();
    notice('Signed in.',false,destinationAnchor());
  } catch (error) {
    notice(error.message, true, button);
  } finally {
    button.disabled = false;
  }
});
$('#show-work').addEventListener('click', () => {
  $('#work-view').hidden = false;
  $('#admin-view').hidden = true;
  $('#email-view').hidden = true;
  $('#setup-view').hidden = true; $('#transports-view').hidden = true;
  refresh().catch(error => notice(error.message, true,$('#show-work')));
});
$('#show-admin').addEventListener('click', event => showAdmin(undefined, 'access').catch(error => notice(error.message, true,$('#show-admin'))));
$('#show-email').addEventListener('click', event => showAdmin(undefined, 'email').catch(error => notice(error.message, true,$('#show-email'))));
$('#mail-setup-form').elements.provider.addEventListener('change', showMailFields);
$('#open-graph').addEventListener('click',()=>{ $('#mail-setup-form').elements.provider.value='graph'; showMailFields(); });
$('#microsoft-begin').addEventListener('click',async event=>{const button=event.currentTarget;button.disabled=true;notice('Preparing Microsoft sign-in…',false,button);try{
 const r=await api('/api/admin/microsoft-start',{address:$('#microsoft-address').value,clientId:$('#microsoft-app-id').value});
 const link=node('a','Open Microsoft sign-in','button');link.href=r.url;link.target='_blank';link.rel='noopener noreferrer';
 $('#microsoft-code').replaceChildren(node('p','Enter this one-time code on the Microsoft page: '+r.code),link);$('#microsoft-code').hidden=false;$('#microsoft-finish').hidden=false;notice('Microsoft sign-in is ready.',false,button);
}catch(e){notice(e.message,true,button)}finally{button.disabled=false}});
$('#microsoft-finish').addEventListener('click',async event=>{const button=event.currentTarget;button.disabled=true;notice('Checking Microsoft sign-in…',false,button);try{
 const r=await api('/api/admin/microsoft-finish',{});if(r.pending){notice('Waiting for Microsoft sign-in. Complete it and try Check sign-in again.',false,button);return;}
 $('#microsoft-code').hidden=true;$('#microsoft-finish').hidden=true;await showAdmin();notice('Microsoft mailbox connected. Run the signed mail round-trip test.',false,button,$('#microsoft-begin'));
}catch(e){notice(e.message,true,button)}finally{button.disabled=false}});

$('#mail-setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor);
  const fields = event.currentTarget.elements;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  data.smtpSecure = fields.smtpSecure.checked;
  if (['icloud','gmail'].includes(data.provider)) {
    if (data.provider === 'icloud') data.imapUser = $('#icloud-imap-user').value;
    data.imapPassword = data.icloudPassword;
  }
  delete data.icloudPassword;
  if (data.provider !== 'workspace') delete data.privateKey;
  if (data.provider !== 'graph') delete data.clientSecret;
  if (data.provider !== 'gateway') delete data.gatewayToken;
  try {
    await api('/api/admin/mail-setup', data);
    await showAdmin();
    notice(data.provider === 'disabled' ? 'Approval email disabled.' : 'Email settings saved. Checking the inbox.',false,anchor);
  } catch (error) {
    for (const name of ['icloudPassword', 'imapPassword', 'smtpPassword', 'gatewayToken', 'clientSecret', 'privateKey']) fields[name].value = '';
    notice(error.message, true, anchor);
  } finally { anchor.disabled = false; }
});
$('#check-inbox').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  notice('Working…',false,button);
  try {
    const inbox = await api('/api/admin/check-inbox', {});
    await showAdmin();
    notice(inbox?.error || 'Inbox checked.', Boolean(inbox?.error),button);
  } catch (error) { notice(error.message, true,button); }
  finally { button.disabled = false; }
});
$('#refresh-outbox').addEventListener('click', event => {const button=event.currentTarget;notice('Refreshing outbox…',false,button);showAdmin().then(()=>notice('Outbox refreshed.',false,button)).catch(error=>notice(error.message,true,button));});
$('#account').addEventListener('change', displayAccount);
$('#access-form').elements.authType.addEventListener('change', showAccountMethod);
$('#email-settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor);
  try {
    await api('/api/admin/email-settings', Object.fromEntries(new FormData(event.currentTarget)));
    notice('Email settings saved for future notifications.', false, anchor);
  } catch (error) { notice(error.message, true, anchor); } finally { anchor.disabled = false; }
});
$('#approval-policy-form').addEventListener('submit', async event => {
  event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor);
  const requirePrdMfa = event.currentTarget.elements.requirePrdMfa.checked;
  try {
    await api('/api/admin/approval-policy', {requirePrdMfa});
    notice('Production approval settings saved.', false, anchor);
    await showAdmin();
  } catch (error) { notice(error.message, true, anchor); } finally { anchor.disabled = false; }
});
$('#access-form').addEventListener('submit', async event => {
  event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor);
  const fields = new FormData(event.currentTarget);
  const data = Object.fromEntries(['id', 'name', 'email', 'login', 'sapUserId', 'password', 'confirmPassword'].map(field => [field, fields.get(field)]));
  data.enabled = fields.has('enabled');
  data.authType = event.currentTarget.elements.authType.value;
  data.admin = event.currentTarget.elements.admin.checked;
  data.permissions = Object.fromEntries(config.routes.map(route => [route.id, fields.getAll('permission:' + route.id)]));
  try {
    await api('/api/admin/users', data);
    notice('Account saved for ' + data.name + '.', false, anchor);
    if (data.id === session.user.id) { session = await api('/api/session'); }
    await showAdmin(data.id);
  } catch (error) { notice(error.message, true, anchor); } finally { anchor.disabled = false; }
});
$('#worker').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  notice('Working…',false,button);
  try {
    // Import now: the server imports exactly the list shown here, for one target, or refuses if it changed.
    const plan = (await api('/api/dev')).importPlan;
    const target = plan?.importNow?.[0];
    if (!target) { notice('Nothing approved is due for import. ' + (plan?.text || ''), false, button); return; }
    if (!confirm(target.confirmText)) { notice('Nothing was imported.', false, button); return; }
    const result = await api('/api/import-now', {confirm: {target: target.target, requestIds: target.requestIds, transportIds: target.transportIds}});
    notice(result.output.trim(), result.code !== 0,button);
    await refresh();
  } catch (error) { notice(error.message, true,button); }
  finally { button.disabled = false; }
});
initialize().catch(error => notice(error.message, true));

$('#override-token-form').addEventListener('submit', async event => {
  event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor);
  const input = event.currentTarget.elements.token;
  try {
    await api('/api/admin/override-token', {token: input.value});
    input.value = '';
    await showAdmin();
    notice('Workflow override token saved.', false, anchor);
  } catch (failure) { input.value = ''; notice(failure.message, true, anchor); } finally { anchor.disabled = false; }
});
setInterval(() => {
  if (session?.user && !$('#work-view').hidden && !document.activeElement?.matches('input, textarea, select') &&
      !document.querySelector('details[open], #work-view [aria-busy="true"]')) {
    refresh().catch(failure => notice(failure.message, true));
  }
}, 5000);

for (const [formId, endpoint, pending, success] of [
  ['#activation-form', '/api/license/activate', 'Activating installation…', () => session.bootstrapRequired ? 'Installation activated successfully. Create your first administrator below.' : 'Installation activated successfully. Sign in with your existing account.'],
  ['#bootstrap-form', '/auth/bootstrap', 'Creating administrator…', 'Administrator created successfully. Continue with configuration or sign in if prompted.']
]) {
  $(formId).addEventListener('submit', async event => {
    event.preventDefault();
    // currentTarget is cleared by the browser after the synchronous handler returns.
    const currentForm = event.currentTarget;
    const button = currentForm.querySelector('button');
    if (button.disabled) return;
    const original = button.textContent;
    button.disabled = true; button.textContent = pending;
    notice(pending, false, button);
    let committed = false;
    try {
      await api(endpoint, Object.fromEntries(new FormData(currentForm)));
      committed = true;
      currentForm.reset();
      await initialize();
      notice(typeof success === 'function' ? success() : success,false,destinationAnchor());
    } catch (failure) {
      // A previous submission or interrupted response may already have committed.
      try {
        await initialize();
        const completed = endpoint === '/api/license/activate' ? session.licensing.activated : !session.bootstrapRequired;
        if (completed) { currentForm.reset(); notice(typeof success === 'function' ? success() : success,false,destinationAnchor()); return; }
      } catch {}
      notice(committed ? 'Saved successfully, but the next screen could not load. Reload this page; do not repeat the operation.' : failure.message, !committed, button);
    } finally { button.disabled = false; button.textContent = original; }
  });
}
$('#show-setup').addEventListener('click', async () => {
  try {
    const current = await api('/api/setup');
    if (current.operational) {
      if (!window.confirm('Changing the setup stops imports and approvals until you finish setup again. Continue?')) return;
      await api('/api/setup/reopen', {to: 0});
    }
    await refreshSetup(true);
  } catch (error) { notice(error.message, true, $('#show-setup')); }
});
$('#check-directory').addEventListener('click', async event => {
  const button = event.currentTarget; button.disabled = true;
  try {
    const verified = await api('/api/admin/directory-check', {login: $('#access-form').elements.login.value});
    $('#directory-status').textContent = verified.verification === 'pending-sso' ? 'Directory lookup is not configured. This account will remain pending until the matching verified company sign-in.' : 'Company account verified: ' + verified.login;
    if (verified.name) $('#access-form').elements.name.value = verified.name;
    if (verified.email) $('#access-form').elements.email.value = verified.email;
  } catch (failure) { $('#directory-status').textContent = failure.message; }
  finally { button.disabled = false; }
});

let transportCatalog;
async function showSimulatorTransports() {
  transportCatalog = await api('/api/admin/transports');
  $('#transports-heading').textContent='SAP transport management';
  $('#transports-description').textContent='SAP transport metadata is read through the configured RFC connection. SAP controls object ownership, release and export.';
  $('#add-queue-form').elements.routeId.replaceChildren(...(transportCatalog.routes||[]).map(route=>new Option(route.from+' → '+route.to+(route.forceOnly?' · Force only':''),route.id)));
  const form = $('#transport-assignment-form').elements;
  const selected = form.transportId.value;
  form.transportId.replaceChildren(...transportCatalog.catalog.map(record => new Option(record.id + ' · ' + record.status + ' · ' + record.description, record.id)));
  if (transportCatalog.catalog.some(record => record.id === selected)) form.transportId.value = selected;
  form.creatorId.replaceChildren(new Option('Choose a creator', ''), ...transportCatalog.users.map(user => new Option(user.name, user.id)));
  form.requesterId.replaceChildren(new Option('Choose a requester', ''), ...transportCatalog.users.filter(user => (transportCatalog.routes||[]).some(route=>user.permissions[route.id]?.includes('request'))).map(user => new Option(user.name, user.id)));
  $('#work-view').hidden = true; $('#admin-view').hidden = true; $('#email-view').hidden = true; $('#setup-view').hidden = true; $('#transports-view').hidden = false;
  $('#transport-creator-label').hidden=true;
  await displayTransportMetadata();
}
async function displayTransportMetadata() {
  const fields = $('#transport-assignment-form').elements;
  let record = transportCatalog?.catalog.find(item => item.id === fields.transportId.value);
  if(record&&true){try{const selected=record.id;const detail=await api('/api/admin/transport-detail?transport='+encodeURIComponent(selected));if(fields.transportId.value!==selected)return;record=detail.request;}catch(error){notice(error.message,true,fields.transportId);return;}}
  if (!record) { $('#transport-metadata').replaceChildren(node('p', 'No transports discovered. Check the RFC connection and SAP catalog.')); return; }
  fields.creatorId.value = record.creatorId || ''; fields.requesterId.value = record.requesterId || '';
  const details = node('div');
  details.append(node('h3', record.type + ' · ' + record.status), node('p', record.description), node('p','SAP owner: '+record.owner), node('p', record.createdAt ? 'Created ' + new Date(record.createdAt).toLocaleString() : 'Source system: '+record.sourceSid));
  const objects = node('ul'); objects.append(...record.objects.map(item => node('li', item.programId + ' ' + item.objectType + ' ' + item.name)));
  const tasks = node('ul'); tasks.append(...record.tasks.map(item => node('li', item.id + ' · ' + item.status)));
  details.append(node('h3', 'Object list'), objects, node('h3', 'Tasks'), tasks, node('p', 'Dependencies: ' + (record.dependenciesVerified===false ? 'Not yet verified' : record.dependencies.join(', ') || 'None')));
  $('#transport-metadata').replaceChildren(details);
}
$('#show-transports').addEventListener('click', event => showSimulatorTransports().catch(error => notice(error.message, true,$('#show-transports'))));
$('#transport-assignment-form').elements.transportId.addEventListener('change',event=>{const anchor=event.currentTarget;displayTransportMetadata().catch(error=>notice(error.message,true,anchor));});
$('#transport-assignment-form').addEventListener('submit',event=>event.preventDefault());
async function ownershipException(revoke, button){
 button.disabled=true;notice('Saving ownership exception…',false,button);
 const data=Object.fromEntries(new FormData($('#transport-assignment-form')));data.revoke=revoke;
 try {await api('/api/admin/ownership-exception',data);notice(revoke?'Exception revoked.':'Ownership exception saved and audited.',false,button);}
 catch(error){notice(error.message,true,button);}finally{button.disabled=false;}
}
$('#save-transport-assignment').addEventListener('click',event=>ownershipException(false,event.currentTarget));
$('#revoke-ownership-exception').addEventListener('click',event=>ownershipException(true,event.currentTarget));

function showSsoOptions() {
  const type = $('#sso-setup-form').elements.type.value;
  $('#sso-provider-fields').hidden = type === 'none';
  for (const label of document.querySelectorAll('.sso-generic-only')) label.hidden = type !== 'oidc';
  for (const label of document.querySelectorAll('.sso-entra-only')) label.hidden = type !== 'entra';
}
$('#sso-setup-form').elements.type.addEventListener('change', showSsoOptions);



$('#add-queue-form').addEventListener('submit',async event=>{
 event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor);const fields=new FormData(event.currentTarget),data=Object.fromEntries(fields);data.force=event.currentTarget.elements.force.checked;
 try{await api('/api/admin/add-queue',data);await showSimulatorTransports();notice('Queue addition processed and audited. Submit the transport request for its configured approval.', false, anchor);}
 catch(error){notice(error.message, true, anchor);} finally { anchor.disabled = false; }
});

$('#show-override').addEventListener('click',()=>{
 for(const selector of ['#work-view','#admin-view','#email-view','#setup-view','#transports-view'])$(selector).hidden=true;
 $('#override-view').hidden=false;
});
for(const button of document.querySelectorAll('nav button:not(#show-override)'))button.addEventListener('click',()=>{$('#override-view').hidden=true;$('#global-override-form').elements.token.value='';});
$('#global-override-form').addEventListener('submit',async event=>{
 event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor);const current=event.currentTarget;
 try{const result=await api('/api/override',Object.fromEntries(new FormData(current)));current.elements.token.value='';notice(result.transportId+' approved by '+result.override.actorName+'. The mandatory reason was recorded.',false,anchor);}
 catch(error){current.elements.token.value='';notice(error.message, true, anchor);} finally { anchor.disabled = false; }
});

let reportPage=1,reportQuery=new URLSearchParams(),reportSequence=0;
async function loadReport(page=1,apply=false,anchor){
 if(apply){reportQuery=new URLSearchParams(new FormData($('#report-filters')));}
 const seq=++reportSequence, query=new URLSearchParams(reportQuery);query.set('page',String(page));
 $('#report-summary').textContent='Loading report…';
 if(anchor)notice('Loading report…',false,anchor);
 $('#report-prev').disabled=$('#report-next').disabled=true;
 $('#report-excel').disabled=$('#report-csv').disabled=true;
 try{
  const result=await api('/api/reports?'+query);
  if(seq!==reportSequence)return;
  reportPage=result.page;
  const head=node('tr');for(const label of result.columns){const th=node('th',label);th.scope='col';head.append(th);}
  $('#report-table thead').replaceChildren(head);
  $('#report-table tbody').replaceChildren(...result.rows.map(row=>{const tr=node('tr');for(const cell of row)tr.append(node('td',String(cell??'')));return tr;}));
  $('#report-summary').textContent=result.total+' matching records · Page '+result.page+' of '+Math.max(1,Math.ceil(result.total/result.pageSize));
  $('#report-prev').disabled=result.page<=1;$('#report-next').disabled=result.page*result.pageSize>=result.total;
  $('#report-excel').disabled=$('#report-csv').disabled=false;
  if(anchor)notice($('#report-summary').textContent,false,anchor);
 }catch(e){if(seq===reportSequence){$('#report-table tbody').replaceChildren();$('#report-summary').textContent=e.message;notice(e.message,true,anchor,$('#report-summary'));
  $('#report-prev').disabled=reportPage<=1;$('#report-next').disabled=false;}}
}
$('#show-reports').addEventListener('click',()=>{
 for(const v of ['work','admin','email','setup','transports','override'])$('#'+v+'-view').hidden=true;
 $('#reports-view').hidden=false;loadReport(1,true);
});
for(const b of document.querySelectorAll('nav button:not(#show-reports)'))b.addEventListener('click',()=>{$('#reports-view').hidden=true;});
$('#report-filters').addEventListener('submit',e=>{e.preventDefault();loadReport(1,true,e.submitter);});
$('#report-filters').addEventListener('reset',()=>setTimeout(()=>loadReport(1,true,$('#report-filters button[type=reset]')),0));
$('#report-prev').addEventListener('click',e=>loadReport(reportPage-1,false,e.currentTarget));
$('#report-next').addEventListener('click',e=>loadReport(reportPage+1,false,e.currentTarget));
for(const format of ['csv','xlsx'])$('#report-'+(format==='csv'?'csv':'excel')).addEventListener('click',async event=>{
 const button=event.currentTarget;button.disabled=true;notice('Preparing download…',false,button);
 try{const q=new URLSearchParams(reportQuery);q.set('format',format);const res=await fetch('/api/reports?'+q);if(!res.ok)throw new Error((await res.json()).error);const blob=await res.blob();const url=URL.createObjectURL(blob);const a=node('a');a.href=url;a.download='TD-Transport-Register.'+format;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);notice('Download started.',false,button);}catch(e){notice(e.message,true,button);}finally{button.disabled=false;}
});

// ---- Setup wizard (0.5.6): Connect to SAP, People, Email, Finish -------------------------------------------
// Rules: never clear what someone typed (passwords stay until saved successfully); each message stays next to
// its button; buttons and lists are never rebuilt under a finger (lists are redrawn only when their data changed,
// everything else is updated in place); no blur or change handler redraws anything before a tap lands.
const setupWizard = (() => {
  const titles = ['Connect to SAP', 'People', 'Email', 'Finish'];
  const intros = [
    'Connect TD to your SAP development system. TD then finds the other systems and the transport routes.',
    'Who asks for transports to move, and who approves them.',
    'The mailbox TD sends approval requests from and reads the replies in.',
    'TD checks everything and proves each route with one test import. Then you can start.'];
  const screens = [...document.querySelectorAll('#setup-view .screen')];
  const feedback = $('#wizard-feedback');
  let setup = null, details = null, shown = -1, editingConnection = false;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const say = (element, text, kind = '') => { element.textContent = text; element.classList.toggle('error', kind === 'error'); element.classList.toggle('ok', kind === 'ok'); };
  // Typing marks a field as the person's own: refreshes never overwrite it.
  for (const type of ['input', 'change']) document.querySelector('#setup-view').addEventListener(type, event => { if (event.target.matches('input,select,textarea')) event.target.dataset.touched = '1'; });
  const prefill = (field, value) => { if (field && !field.dataset.touched && value !== undefined && value !== null && field.value !== String(value)) field.value = String(value); };
  async function busy(button, status, working, task) {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true'); button.disabled = true;
    say(status, working);
    try { await task(); }
    catch (failure) { say(status, failure.message, 'error'); }
    finally { button.disabled = false; button.removeAttribute('aria-busy'); }
  }
  const labelOf = (sid, client) => sid + (client ? '/' + client : '');

  // Step list: built once; only classes and states change afterwards.
  const steps = titles.map((label, index) => {
    const item = node('li'), button = node('button', null, 'step');
    button.type = 'button';
    const mark = node('span', '○', 'mark'); mark.setAttribute('aria-hidden', 'true');
    button.append(mark, node('span', (index + 1) + '. ' + label));
    button.addEventListener('click', () => go(index));
    item.append(button); $('#wizard-progress').append(item);
    return {item, button, mark};
  });
  function paintSteps() {
    steps.forEach(({item, button, mark}, index) => {
      const screen = setup.wizard.screens[index], current = index === setup.wizard.step;
      item.className = current ? 'current' : screen.done ? 'done' : screen.reachable ? 'next' : 'todo';
      mark.textContent = screen.done ? '✓' : current ? '●' : '○';
      button.disabled = setup.startupRunning || (!screen.reachable && !current);
      if (current) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current');
      button.title = screen.done ? 'Done' : current ? 'Current screen' : screen.reachable ? 'Next' : 'Not yet';
    });
  }
  async function go(index) {
    if (!setup || index === setup.wizard.step) return;
    say(feedback, 'Opening ' + titles[index] + '…');
    try { await api('/api/setup/wizard', {to: index}); say(feedback, ''); await refreshSetup(true); }
    catch (failure) { say(feedback, failure.message, 'error'); }
  }
  async function loadDetails() { details = await api('/api/setup/details'); return details; }

  async function render(state) {
    setup = state;
    const step = state.wizard.step;
    if (step !== shown || !details) await loadDetails();
    paintSteps();
    if (state.startupRunning) say(feedback, 'TD is checking SAP and email after a restart. Wait a moment.');
    else if (state.commissioned && state.lockReason && step === 3) say(feedback, state.lockReason, 'error');
    if (step !== shown) {
      const first = shown === -1;
      shown = step;
      screens.forEach(element => { element.hidden = Number(element.dataset.screen) !== step; });
      $('#wizard-count').textContent = 'Step ' + (step + 1) + ' of 4';
      $('#wizard-title').textContent = titles[step];
      $('#wizard-intro').textContent = intros[step];
      if (!first) { document.querySelector('#wizard-title + .inline-action-feedback')?.remove(); $('#wizard-title').focus({preventScroll: true}); window.scrollTo(0, 0); }
      fill[step]();
      if (step === 3) await finish.enter();
    } else fill[step]();
  }

  // ---- 1. Connect to SAP ----
  const sapForm = $('#sap-form'), sapStatus = $('#sap-status');
  sapForm.after(sapStatus); // the message stays visible when the form folds away after a successful test
  let reviewKey = '';
  function fillSap() {
    const c = details.connection || {}, f = sapForm.elements, review = details.review;
    for (const key of ['sid', 'host', 'sysnr', 'client', 'user', 'port', 'sncPartner', 'sncName', 'sncLib']) prefill(f[key], c[key] || '');
    if (!f.snc.dataset.touched) f.snc.checked = Boolean(c.snc);
    f.password.placeholder = c.hasPassword ? 'Saved (leave blank to keep it)' : '';
    $('#lab-offer').hidden = !details.lab?.available || Boolean(review?.lab && !editingConnection);
    const connected = Boolean(review && c.hasPassword) && !editingConnection;
    sapForm.hidden = connected;
    $('#sap-summary').hidden = !connected;
    if (connected) $('#sap-summary span').textContent = (review.lab ? 'TD Simulator lab: ' : 'Connected to ') + review.entry + ' at ' + c.host + ':' + (c.port || '33' + c.sysnr) + ' as ' + c.user + '.';
    $('#route-review').hidden = !review || editingConnection;
    if (review) paintReview(review);
  }
  $('#sap-change').addEventListener('click', () => { editingConnection = true; fillSap(); sapForm.elements.password.focus(); });
  // Systems and routes: redrawn only when TD found something new; typed values are carried over.
  function paintReview(review, force = false) {
    const key = JSON.stringify([review.at, review.systems, review.routes]);
    if (key === reviewKey && !force) return;
    reviewKey = key;
    const typed = {};
    for (const input of document.querySelectorAll('#review-systems input, #review-routes input')) typed[input.name] = input.type === 'checkbox' ? input.checked : input.dataset.touched ? input.value : undefined;
    const systems = $('#review-systems');
    systems.replaceChildren(node('li', '✓ ' + review.entry + ' (development, connected)', 'ok'), ...review.systems.map(system => {
      const item = node('li', null, system.reachable ? 'ok' : 'error');
      if (system.reachable) { item.textContent = '✓ ' + labelOf(system.sid, system.client) + ' at ' + system.host + ':' + (system.port || '33' + system.sysnr); return item; }
      item.append(node('p', system.message));
      const grid = node('div', null, 'fields compact');
      for (const [field, label, value, mode] of [['client', 'Client', system.client, 'numeric'], ['host', 'Host', system.host, ''], ['sysnr', 'System number', system.sysnr, 'numeric'], ['port', 'Port (optional)', system.port, 'numeric']]) {
        if (field === 'client' && system.needs !== 'client') continue;
        const wrap = node('label', label + ' of ' + system.sid), input = node('input');
        input.name = system.key + ':' + field; input.value = typed[input.name] ?? value ?? ''; if (typed[input.name] !== undefined) input.dataset.touched = '1';
        if (mode) input.inputMode = mode; input.spellcheck = false; input.autocapitalize = 'off';
        wrap.append(input); grid.append(wrap);
      }
      item.append(grid);
      return item;
    }));
    const clientOf = sid => sid === review.entry.split('/')[0] ? review.entry.split('/')[1] : review.systems.find(system => system.sid === sid)?.client || '';
    const routes = $('#review-routes');
    const returns = node('details', null, 'more'); returns.append(node('summary', 'Return routes (rarely needed)'));
    routes.replaceChildren(...review.routes.map(route => {
      const row = node('div', null, 'route-row'); row.dataset.key = route.key;
      const name = labelOf(route.from, route.sourceClient || clientOf(route.from)) + ' → ' + labelOf(route.to, route.targetClient || clientOf(route.to));
      const box = (field, text, checked) => {
        const label = node('label', null, 'check'), input = node('input'); input.type = 'checkbox'; input.name = route.key + ':' + field;
        input.checked = typed[input.name] ?? checked; label.append(input, node('span', text)); return label;
      };
      const head = box('use', name, route.use !== false); head.classList.add('route-name');
      row.append(head, box('approval', 'Needs approval', route.approval !== false), box('production', 'Production protection', route.production === true));
      returns.append(box('allowReturn', 'Allow a protected forced return ' + labelOf(route.to, route.targetClient || clientOf(route.to)) + ' → ' + labelOf(route.from, route.sourceClient || clientOf(route.from)), route.allowReturn === true));
      return row;
    }), returns);
  }
  function afterConnect(result, text) {
    details.review = result.review; details.connection = result.connection;
    editingConnection = false; sapForm.elements.password.value = ''; delete sapForm.elements.password.dataset.touched;
    fillSap();
    const unreachable = result.review.systems.filter(system => !system.reachable).length;
    say(sapStatus, text + ' Found ' + (result.review.systems.length + 1) + ' systems and ' + result.review.routes.length + ' routes' +
      (unreachable ? '; ' + unreachable + ' need' + (unreachable === 1 ? 's' : '') + ' an address below.' : '. Check them below and press Confirm routes.'), 'ok');
  }
  sapForm.addEventListener('submit', event => {
    event.preventDefault();
    busy($('#sap-save'), sapStatus, 'Saving and testing the connection…', async () => {
      const f = sapForm.elements, data = Object.fromEntries(['sid', 'host', 'sysnr', 'client', 'user', 'password', 'port', 'sncPartner', 'sncName', 'sncLib'].map(key => [key, f[key].value.trim()]));
      data.sid = data.sid.toUpperCase(); data.snc = f.snc.checked;
      const result = await api('/api/setup/connect', data);
      afterConnect(result, 'Connected to ' + result.review.entry + '.');
    });
  });
  $('#use-lab').addEventListener('click', event => busy(event.currentTarget, $('#use-lab-status'), 'Connecting to the TD Simulator lab…', async () => {
    const result = await api('/api/setup/connect', {lab: true});
    say($('#use-lab-status'), '');
    afterConnect(result, 'Connected to the TD Simulator lab.');
  }));
  $('#routes-confirm').addEventListener('click', event => busy(event.currentTarget, $('#routes-status'), 'Checking every system and saving the routes…', async () => {
    const value = name => document.querySelector('#route-review [name="' + CSS.escape(name) + '"]');
    const review = details.review;
    const routes = review.routes.map(route => Object.fromEntries([['key', route.key], ...['use', 'approval', 'production', 'allowReturn'].map(field => [field, value(route.key + ':' + field)?.checked === true])]));
    const systems = review.systems.filter(system => !system.reachable).map(system => ({key: system.key, ...Object.fromEntries(['client', 'host', 'sysnr', 'port'].map(field => [field, value(system.key + ':' + field)?.value.trim()]).filter(([, v]) => v !== undefined))}));
    const result = await api('/api/setup/routes', {routes, systems});
    if (!result.ok) { details.review = result.review; paintReview(result.review); say($('#routes-status'), result.message, 'error'); return; }
    say($('#routes-status'), 'Routes confirmed.', 'ok');
    details = null; await refreshSetup(true);
  }));

  // ---- 2. People ----
  const peopleForm = $('#people-form'), peopleStatus = $('#people-status');
  let usersKey = '';
  function fillPeople() {
    const p = details.people, f = peopleForm.elements;
    const key = JSON.stringify(p.sapUsers);
    if (key !== usersKey) {
      usersKey = key;
      const selected = f.sapUser.value;
      f.sapUser.replaceChildren(...p.sapUsers.map(user => new Option(user.user + ' · ' + user.released + ' released transport' + (user.released === 1 ? '' : 's'), user.user)), new Option('Another SAP user…', ''));
      if ([...f.sapUser.options].some(option => option.value === selected) && f.sapUser.dataset.touched) f.sapUser.value = selected;
      showSapOther();
    }
    const active = p.accounts.filter(user => user.enabled);
    const requesters = active.filter(user => user.requester), approvers = active.filter(user => user.approver);
    const ready = p.checks.people.passed && p.checks.admin.passed && p.checks.policy.passed;
    $('#people-ready').hidden = !requesters.length && !approvers.length;
    $('#people-ready').textContent = (ready ? '✓ Ready. ' : '') + (requesters.length ? 'Requesters: ' + requesters.map(user => user.name + ' (' + user.sapUserId + ')').join(', ') + '. ' : '') +
      (approvers.length ? 'Approvers: ' + approvers.map(user => user.name).join(', ') + '.' : '') + (ready ? ' Add more people below, or press Save people to go on.' : '');
    $('#lab-people').hidden = !details.review?.lab || requesters.some(user => user.sapUserId === 'ALICE');
    $('#people-policy').hidden = p.checks.policy.passed;
    const sso = p.sso, s = $('#sso-setup-form').elements;
    for (const field of ['type', 'issuer', 'tenant', 'clientId', 'directoryClientId', 'prdAcr']) prefill(s[field], sso[field] || (field === 'type' ? 'none' : ''));
    $('#sso-setup-fields').disabled = sso.managed;
    $('#sso-callback').textContent = 'Register this sign-in return address with your provider: ' + location.origin + '/auth/callback';
    showSsoOptions();
  }
  function showSapOther() {
    const f = peopleForm.elements, other = !f.sapUser.value;
    $('#people-sap-other').hidden = !other;
    if (!f.requesterName.dataset.touched && f.sapUser.value) f.requesterName.value = f.sapUser.value[0] + f.sapUser.value.slice(1).toLowerCase();
  }
  for (const type of ['input', 'change']) peopleForm.elements.sapUser.addEventListener(type, showSapOther);
  peopleForm.addEventListener('submit', event => {
    event.preventDefault();
    busy($('#people-save'), peopleStatus, 'Saving…', async () => {
      const f = peopleForm.elements, value = name => f[name].value.trim();
      const requester = {name: value('requesterName'), email: value('requesterEmail'), sapUserId: value('sapUser') || value('sapUserOther'), password: f.requesterPassword.value};
      const approver = {name: value('approverName'), email: value('approverEmail')};
      // A name TD filled in from the SAP user does not count as starting a requester.
      const requesterStarted = Boolean(requester.email || requester.password || f.requesterName.dataset.touched || f.sapUserOther.value.trim());
      const approverStarted = Boolean(approver.name || approver.email);
      const result = await api('/api/setup/people', {requester: requesterStarted ? requester : null, approver: approverStarted ? approver : null});
      if (requesterStarted) { f.requesterPassword.value = ''; delete f.requesterPassword.dataset.touched; }
      if (!result.ok) { say(peopleStatus, result.message, 'error'); await loadDetails(); fillPeople(); return; }
      say(peopleStatus, result.saved.length ? 'Saved ' + result.saved.join(' and ') + '.' : 'People are ready.', 'ok');
      details = null; await refreshSetup(true);
    });
  });
  $('#lab-people-create').addEventListener('click', event => busy(event.currentTarget, $('#lab-people-status'), 'Creating alice and the approver…', async () => {
    const result = await api('/api/setup/people', {lab: true, approverEmail: $('#lab-approver-email').value.trim()});
    const text = 'Created alice (SAP user ALICE) and the approver.' + (result.generated ? ' alice signs in to TD with the password ' + result.generated.password + ' (shown only once: note it now).' : '');
    say($('#lab-people-status'), text, result.ok ? 'ok' : 'error');
    if (!result.ok) { say($('#lab-people-status'), text + ' ' + result.message, 'error'); return; }
    say(feedback, text, 'ok');
    details = null; await refreshSetup(true);
  }));
  $('#people-policy-fix').addEventListener('click', event => busy(event.currentTarget, $('#people-policy-status'), 'Saving…', async () => {
    await api('/api/admin/approval-policy', {requirePrdMfa: false});
    say($('#people-policy-status'), 'Production approvals can now be given by email reply.', 'ok');
    await loadDetails(); fillPeople();
  }));
  $('#sso-toggle').addEventListener('click', event => {
    const form = $('#sso-setup-form'); form.hidden = !form.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!form.hidden));
    event.currentTarget.textContent = form.hidden ? 'Use company sign-in instead' : 'Hide company sign-in';
  });
  $('#sso-setup-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    busy(form.querySelector('button'), $('#sso-status'), 'Saving and testing company sign-in…', async () => {
      await api('/api/admin/sso-setup', Object.fromEntries(new FormData(form)));
      form.elements.clientSecret.value = ''; form.elements.directoryClientSecret.value = '';
      session = await api('/api/session');
      say($('#sso-status'), form.elements.type.value === 'none' ? 'Company sign-in is off. People sign in with a TD password.' : 'Company sign-in works. New people can use it.', 'ok');
      await loadDetails(); fillPeople();
    });
  });

  // ---- 3. Email ----
  const mailForm = $('#mail-form'), mailStatus = $('#mail-status');
  const links = {
    gmail: ['Make an app password for TD on ', 'Google’s app password page', 'https://myaccount.google.com/apppasswords', ' (2-Step Verification must be on). Paste the 16 letters here.'],
    icloud: ['Make an app-specific password on ', 'your Apple Account page', 'https://account.apple.com/account/manage', ' (Sign-In and Security, App-Specific Passwords) and paste it here.'],
    microsoft: ['TD opens a Microsoft sign-in for this mailbox. No password is stored.', '', '', ''],
    custom: ['Use the server names from your email provider or IT team.', '', '', '']};
  function detect(address) {
    const domain = String(address).split('@')[1]?.toLowerCase() || '';
    if (/^(gmail|googlemail)\.com$/.test(domain)) return 'gmail';
    if (/^(icloud|me|mac)\.com$/.test(domain)) return 'icloud';
    if (/^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(domain) || /\.onmicrosoft\.com$/.test(domain)) return 'microsoft';
    return domain.includes('.') ? 'custom' : '';
  }
  function showService() {
    const f = mailForm.elements, service = f.service.value;
    $('#mail-app-password').hidden = !['gmail', 'icloud'].includes(service);
    $('#mail-microsoft').hidden = service !== 'microsoft';
    $('#mail-custom').hidden = service !== 'custom';
    $('#mail-imap').hidden = f.receive.value !== 'imap';
    $('#mail-gateway').hidden = f.receive.value !== 'gateway';
    const [before, text, href, after] = links[service] || links.custom;
    const help = $('#mail-help'); help.replaceChildren(before);
    if (href) { const link = node('a', text); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; help.append(link, after); }
    $('#mail-save').textContent = service === 'microsoft' ? 'Sign in with Microsoft' : 'Save and send a test email';
  }
  // The service follows the address as it is typed (never on blur), unless it was chosen by hand.
  mailForm.elements.address.addEventListener('input', () => {
    const f = mailForm.elements, found = detect(f.address.value);
    if (found && !f.service.dataset.touched && f.service.value !== found) { f.service.value = found; showService(); }
  });
  for (const type of ['input', 'change']) { mailForm.elements.service.addEventListener(type, showService); mailForm.elements.receive.addEventListener(type, showService); }
  function fillMail() {
    const m = details.mail.settings || {}, f = mailForm.elements;
    prefill(f.address, m.address || m.smtpFrom || m.graphMailbox || '');
    const service = {gmail: 'gmail', icloud: 'icloud', microsoft: 'microsoft', graph: 'microsoft', custom: 'custom', gateway: 'custom'}[m.provider] || detect(f.address.value) || 'gmail';
    prefill(f.service, service);
    prefill(f.receive, m.provider === 'gateway' ? 'gateway' : 'imap');
    for (const key of ['smtpHost', 'smtpUser', 'imapHost', 'imapUser']) prefill(f[key], m[key] || '');
    prefill(f.smtpPort, m.smtpPort || '');
    if (!f.smtpSecure.dataset.touched) f.smtpSecure.checked = Boolean(m.smtpSecure);
    prefill(f.microsoftAppId, m.provider === 'microsoft' ? m.clientId || '' : '');
    for (const name of ['appPassword', 'smtpPassword', 'imapPassword', 'gatewayToken']) f[name].placeholder = m.savedCredentials ? 'Saved (leave blank to keep it)' : '';
    showService();
    if (details.mail.verification.verified && !mailStatus.textContent) say(mailStatus, '✓ Email works: the test email was received.', 'ok');
  }
  function mailInput() {
    const f = mailForm.elements, value = name => f[name].value.trim(), address = value('address'), service = f.service.value;
    if (service === 'gmail' || service === 'icloud') return {provider: service, address, imapPassword: f.appPassword.value};
    const base = {smtpHost: value('smtpHost'), smtpPort: value('smtpPort') || '587', smtpSecure: f.smtpSecure.checked, smtpFrom: address, imapAddress: address, smtpUser: value('smtpUser'), smtpPassword: f.smtpPassword.value};
    return f.receive.value === 'gateway' ? {provider: 'gateway', ...base, gatewayToken: f.gatewayToken.value.trim()} :
      {provider: 'custom', ...base, imapHost: value('imapHost'), imapPort: '993', imapUser: value('imapUser') || address, imapPassword: f.imapPassword.value};
  }
  let mailWatch = 0;
  async function watchMail(first) {
    const token = ++mailWatch, started = Date.now();
    $('#mail-retry').hidden = true;
    let result = first;
    for (;;) {
      if (token !== mailWatch) return;
      if (result.verification.verified) {
        say(mailStatus, '✓ Received. Email works.' + (result.status ? ' Opening Finish…' : ''), 'ok');
        if (result.status) { await sleep(1200); details = null; await refreshSetup(true); }
        return;
      }
      if (result.inboxError) { say(mailStatus, 'The test email was sent, but TD could not read the mailbox: ' + result.inboxError, 'error'); $('#mail-retry').hidden = false; return; }
      const seconds = Math.round((Date.now() - started) / 1000);
      if (seconds >= 180) { say(mailStatus, 'The test email has not arrived after 3 minutes. Check the address and password, then press Send again.', 'error'); $('#mail-retry').hidden = false; return; }
      say(mailStatus, 'Test email sent' + (result.verification.sentAt ? ' at ' + new Date(result.verification.sentAt).toLocaleTimeString() : '') + '. Waiting for it to arrive… ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
      await sleep(3000);
      if (token !== mailWatch) return;
      try { result = await api('/api/setup/mail-check', {}); }
      catch (failure) { say(mailStatus, failure.message, 'error'); $('#mail-retry').hidden = false; return; }
    }
  }
  let microsoftFinish = null;
  async function microsoftSignIn() {
    const f = mailForm.elements, steps = $('#microsoft-steps');
    const begin = await api('/api/admin/microsoft-start', {address: f.address.value.trim(), clientId: f.microsoftAppId.value.trim()});
    const link = node('a', 'Open Microsoft sign-in', 'button'); link.href = begin.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    microsoftFinish ||= (() => {
      const button = node('button', 'I have signed in'); button.type = 'button';
      button.addEventListener('click', () => busy(button, mailStatus, 'Checking the Microsoft sign-in…', async () => {
        const done = await api('/api/admin/microsoft-finish', {});
        if (done.pending) { say(mailStatus, 'Microsoft sign-in is not finished yet. Finish it in the other tab, then press I have signed in.'); return; }
        say(mailStatus, 'Signed in. Sending a test email…');
        watchMail(await api('/api/setup/mail-test', {}));
      }));
      return button;
    })();
    steps.replaceChildren(node('p', 'Enter this code on the Microsoft page: ' + begin.code), link, microsoftFinish);
    steps.hidden = false;
    say(mailStatus, 'Sign in with Microsoft in the new tab, then press I have signed in.');
  }
  mailForm.addEventListener('submit', event => {
    event.preventDefault();
    const service = mailForm.elements.service.value;
    busy($('#mail-save'), mailStatus, service === 'microsoft' ? 'Preparing Microsoft sign-in…' : 'Saving and sending a test email…', async () => {
      if (service === 'microsoft') return microsoftSignIn();
      const result = await api('/api/setup/mail', mailInput());
      for (const name of ['appPassword', 'smtpPassword', 'imapPassword', 'gatewayToken']) { mailForm.elements[name].value = ''; delete mailForm.elements[name].dataset.touched; }
      await loadDetails(); fillMail();
      watchMail(result);
    });
  });
  $('#mail-resend').addEventListener('click', event => busy(event.currentTarget, mailStatus, 'Sending another test email…', async () => watchMail(await api('/api/setup/mail-test', {}))));
  $('#mail-recheck').addEventListener('click', event => busy(event.currentTarget, mailStatus, 'Checking the mailbox…', async () => watchMail(await api('/api/setup/mail-check', {}))));

  // ---- 4. Finish ----
  const fixes = {
    license: ['Activate the installation with the license key from TD-Owner.', -1],
    mode: ['Confirm the routes on Connect to SAP.', 0],
    storage: ['Ask IT to make the TD Server data folder readable only by the account that runs TD Server.', -1],
    tls: ['Open the TD Server window and press Confirm configuration to make a new certificate.', -1],
    admin: ['Create a named administrator.', 1],
    people: ['Add the missing people on People.', 1],
    policy: ['Allow production approval by email, or set up company sign-in, on People.', 1],
    mail: ['Send and receive the test email on Email.', 2],
    connection: ['Check the SAP connection on Connect to SAP.', 0],
    adapter: ['', 0]};
  const finish = (() => {
    let checksKey = '', transportsKey = '', polling = 0;
    const proofRoutes = () => details.finish?.routes || [];
    function paintChecks() {
      const checks = setup.checks || [], failed = checks.filter(check => !check.passed);
      const onlyProofs = failed.length === 1 && failed[0].id === 'adapter' && /Test import required/.test(failed[0].detail) && !/Interface checks missing/.test(failed[0].detail);
      say($('#checks-status'), !checks.length ? 'Running the setup checks…' : !failed.length ? '✓ All 10 checks passed.' :
        onlyProofs ? '9 of 10 checks passed. Run the test imports below to pass the last one.' : failed.length + ' of 10 checks need attention. Fix them first; they are listed first.', failed.length && !onlyProofs ? 'error' : failed.length ? '' : 'ok');
      const key = JSON.stringify(checks.map(check => [check.id, check.passed, check.detail]));
      if (key === checksKey) return;
      checksKey = key;
      $('#checks-failed').replaceChildren(...failed.map(check => {
        const item = node('li', null, 'failed'), [fix, screen] = fixes[check.id] || ['', -1];
        item.append(node('strong', '✗ ' + check.label), node('p', check.detail));
        const proofOnly = check.id === 'adapter' && /Test import required/.test(check.detail) && !/Interface checks missing/.test(check.detail);
        if (fix && !proofOnly) item.append(node('p', fix, 'hint'));
        if (screen >= 0 && !proofOnly) {
          const jump = node('button', 'Go to ' + titles[screen], 'secondary'); jump.type = 'button';
          jump.addEventListener('click', () => go(screen));
          item.append(jump);
        }
        return item;
      }));
      $('#checks-passed').replaceChildren(...checks.filter(check => check.passed).map(check => {
        const item = node('li', null, 'passed'); item.append(node('strong', '✓ ' + check.label), node('span', ' ' + check.detail, 'hint')); return item;
      }));
    }
    function authorization() {
      const transport = $('#proof-transport').value, pending = proofRoutes().filter(route => !route.proven);
      if (!transport || !pending.length) return '';
      return 'I authorize TD to import ' + transport + ' ' + pending.map(route => 'into ' + route.to + ' (route ' + route.label + ')').join(', then ') + '.';
    }
    function paintProof() {
      const proposal = details.finish || {routes: [], pending: [], transports: []};
      // A finished run whose proofs no longer count (the setup changed since) is not shown as current.
      const run = setup.proofRun && (setup.proofRun.running || !setup.proofRun.routes.some(step => step.status === 'passed' && !proposal.routes.find(route => route.id === step.routeId)?.proven)) ? setup.proofRun : null;
      const show = proposal.routes.length > 0 && (proposal.pending.length > 0 || run);
      $('#proof').hidden = !show;
      if (!show) return;
      const select = $('#proof-transport'), key = JSON.stringify(proposal.transports);
      if (key !== transportsKey) {
        transportsKey = key;
        const keep = select.value;
        select.replaceChildren(...proposal.transports.map(item => new Option(item.id + (item.description ? ' · ' + item.description : '') + (item.owner ? ' · ' + item.owner : ''), item.id)));
        select.value = proposal.transports.some(item => item.id === keep) ? keep : proposal.transportId;
      }
      // Route lines: proven routes are marked; a running or finished test shows its own words per route.
      const lines = $('#proof-routes');
      if (lines.children.length !== proposal.routes.length || lines.dataset.key !== proposal.routes.map(route => route.id).join()) {
        lines.dataset.key = proposal.routes.map(route => route.id).join();
        lines.replaceChildren(...proposal.routes.map(route => { const item = node('li'); item.dataset.route = route.id; item.append(node('strong', route.label), node('span', '', 'hint')); return item; }));
      }
      for (const item of lines.children) {
        const route = proposal.routes.find(entry => entry.id === item.dataset.route), step = run?.routes.find(entry => entry.routeId === route.id);
        const text = route.proven ? '✓ Proven' + (step?.status === 'passed' ? ': ' + step.text : '.') : step ? step.text : 'To be tested.';
        item.className = route.proven ? 'passed' : step?.status === 'failed' ? 'failed' : step?.status === 'importing' ? 'running' : '';
        item.lastChild.textContent = ' — ' + text;
      }
      const waiting = proposal.pending.length > 0;
      $('#proof-authorization').textContent = authorization() || (waiting ? 'No released transport is waiting in the import queue. Release one in SAP, then open Finish again.' : 'Every route is proven.');
      $('#proof-confirm').closest('label').hidden = !waiting || !select.value;
      $('#proof-run').hidden = !waiting || !select.value;
      select.closest('label').hidden = !waiting;
      if (run?.running) say($('#proof-status'), 'Test imports running. Keep this page open.');
      else if (run?.result) say($('#proof-status'), run.result, /passed/.test(run.result) ? 'ok' : 'error');
      else if (!$('#proof-run').getAttribute('aria-busy')) say($('#proof-status'), '');
    }
    $('#proof-transport').addEventListener('input', () => { $('#proof-confirm').checked = false; $('#proof-authorization').textContent = authorization(); });
    function paintStart() {
      const ready = setup.validationCurrent && setup.checks?.length === 10 && setup.checks.every(check => check.passed);
      $('#setup-start').hidden = !ready;
    }
    async function runChecks() {
      if (setup.restartPending || setup.startupRunning) {
        // Set up and validated before: TD only waits for its startup checks (SAP and email). Check again retries them.
        $('#proof').hidden = true; $('#setup-start').hidden = true;
        say($('#checks-status'), setup.startupRunning ? 'TD is checking SAP and email after a restart. Wait a moment.' : setup.lockReason, setup.startupRunning ? '' : 'error');
        if (setup.startupRunning) return;
        let result;
        try { result = await api('/api/setup/validate', {}); } catch (failure) { say($('#checks-status'), failure.message, 'error'); return; }
        if (result.operational) { await refreshSetup(true); await refresh(); return; }
        setup = result; say($('#checks-status'), result.lockReason, 'error');
        return;
      }
      say($('#checks-status'), 'Running the setup checks…'); say($('#start-status'), '');
      let result;
      try { result = await api('/api/setup/validate', {}); }
      catch (failure) { say($('#checks-status'), failure.message, 'error'); return; }
      if (shown !== 3) return; // the person moved on while the checks ran
      setup = result;
      await loadDetails();
      if (shown !== 3) return;
      paintChecks(); paintProof(); paintStart(); paintSteps();
      if (setup.proofRun?.running) follow();
    }
    async function follow() {
      const token = ++polling;
      while (token === polling) {
        await sleep(1500);
        if (token !== polling) return;
        try { setup = await api('/api/setup'); } catch { continue; }
        if (!setup.proofRun?.running) {
          await loadDetails(); paintChecks(); paintProof(); paintStart(); paintSteps();
          return;
        }
        paintProof();
      }
    }
    $('#proof-run').addEventListener('click', event => busy(event.currentTarget, $('#proof-status'), 'Starting the test imports…', async () => {
      if (!$('#proof-confirm').checked) throw Error('Tick the authorization above first.');
      const pending = proofRoutes().filter(route => !route.proven).map(route => route.id);
      setup = await api('/api/setup/prove', {transportId: $('#proof-transport').value, routeIds: pending, confirm: true});
      $('#proof-confirm').checked = false;
      paintProof();
      await follow();
    }));
    $('#checks-again').addEventListener('click', event => busy(event.currentTarget, $('#checks-status'), 'Running the setup checks…', runChecks));
    $('#setup-start').addEventListener('click', event => busy(event.currentTarget, $('#start-status'), 'Checking once more and starting…', async () => {
      await api('/api/setup/complete', {});
      say($('#start-status'), 'Setup complete. Operations enabled.', 'ok');
      await refreshSetup(true);
      await refresh();
      notice('Setup complete. Operations enabled.', false, destinationAnchor());
    }));
    return {enter: runChecks, paint: () => {
      if (setup.startupRunning) { say($('#checks-status'), 'TD is checking SAP and email after a restart. Wait a moment.'); return; }
      if (setup.restartPending) { $('#proof').hidden = true; $('#setup-start').hidden = true; say($('#checks-status'), setup.lockReason, 'error'); return; }
      paintChecks(); paintProof(); paintStart(); }};
  })();

  const fill = [fillSap, fillPeople, fillMail, () => finish.paint()];
  return {render, reload: async () => { await loadDetails(); fill[shown]?.(); }};
})();
