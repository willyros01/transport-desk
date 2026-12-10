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
let wizardState;
const wizardLabels = ['Connect to SAP','Discover SAP landscape','Routes and approval rules','Company sign-in','Users and approvers','Email configuration and verification','Final validation'];
const wizardInstructions = ['1. Enter and save the RFC connection. 2. Test genuine SAP RFC. 3. Press Next step.','1. Discover transport landscape. 2. Verify systems and routes. 3. Press Next step.','1. Enable the required routes. 2. Set approval requirements. 3. Save setup choices. 4. Press Next step.','1. Select local login or company SSO. 2. Verify and save. 3. Press Next step to confirm.','1. Open Create users and approvers. 2. Save named accounts and route permissions. 3. Return to wizard. 4. Press Next step.','1. Configure and save service mailbox. 2. Return to wizard. 3. Send setup test email. 4. Check for test email until verified. 5. Press Next step.','1. Run setup checks. 2. Resolve every failed check using Back. 3. Complete setup and enable operations.'];
function paintWizard(setup, show) {
  wizardState=setup;
  const active=!setup.operational && session.user.admin;
  $('#wizard-header').hidden=!active;
  for(const id of ['show-work','show-admin','show-email','show-transports','worker']) $('#'+id).hidden=!setup.operational || (id!=='show-work'&&!session.user.admin);
  if(!active)return;
  const step=setup.wizardStep;
  $('#wizard-progress').replaceChildren(...wizardLabels.map((label, index) => {
    const item = node('li', (index + 1) + '. ' + label, index < step ? 'done' : index === step ? 'current' : '');
    if (index === step) item.setAttribute('aria-current', 'step');
    return item;
  }));
  $('#wizard-title').textContent='Configuration wizard — Step '+(step+1)+' of 7: '+wizardLabels[step];
  $('#wizard-instructions').textContent=wizardInstructions[step];
  $('#wizard-mode').textContent='Connection protocol: Direct SAP RFC';
  $('#wizard-back').disabled=step===0||setup.startupRunning;
  $('#wizard-next').hidden=step===6;
  $('#wizard-next').disabled=setup.startupRunning || (!show && (!$('#admin-view').hidden || !$('#email-view').hidden));
  $('#wizard-return').hidden=show||($('#admin-view').hidden&&$('#email-view').hidden);
  for(const element of document.querySelectorAll('[data-wizard-step]')) element.hidden=Number(element.dataset.wizardStep)!==step;
  if(setup.startupRunning)$('#wizard-instructions').textContent='Startup checks are running. Please wait.';
}
for(const [id,back] of [['wizard-next',false],['wizard-back',true]]) {
  $('#'+id).addEventListener('click',async()=>{
    const buttons = [$('#wizard-back'), $('#wizard-next')];
    const status = $('#wizard-feedback');
    const previous = buttons.map(button => button.disabled);
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = back ? 'Opening previous step…' : 'Checking this step…';
    try {
      await api('/api/setup/wizard',{step:wizardState.wizardStep,back,confirm:true});
      await refreshSetup(true);
      status.textContent = '';
      $('#wizard-title').setAttribute('tabindex', '-1');
      $('#wizard-title').focus();
    } catch(error) {
      status.textContent = error.message;
      buttons.forEach((button, index) => { button.disabled = previous[index]; });
    }
  });
}
$('#wizard-return').addEventListener('click',event=>refreshSetup(true).catch(e=>notice(e.message,true,$('#wizard-return'))));
async function refreshSetup(show = false) {
  const setup = await api('/api/setup');
  $('#show-work').disabled = !setup.operational;
  $('#show-reports').hidden = !setup.operational;
  if(!setup.operational || show) $('#reports-view').hidden=true;
  if(!setup.operational){$('#show-override').hidden=true;$('#override-view').hidden=true;}
  $('#setup-lock-status').textContent = setup.startupRunning ? 'Running mandatory startup checks. Operations locked.' : setup.operational ? 'Setup complete. Operations enabled.' : 'Operations locked. An administrator must complete and validate installation setup.';
  if (session.user.admin) {
    const access = await api('/api/admin');
    const sap = await api('/api/admin/sap-setup');
    const sapFields = $('#sap-setup-form').elements;
    for (const key of ['sid','host','sysnr','client','user','port','sncPartner','sncName','sncLib','connectionType']) sapFields[key].value = sap[key] || (key==='connectionType'?'application':'');
    sapFields.snc.checked = Boolean(sap.snc); sapFields.password.value = '';
    const ssoFields = $('#sso-setup-form').elements;
    for (const key of ['type', 'issuer', 'tenant', 'clientId', 'directoryClientId', 'prdAcr']) ssoFields[key].value = access.ssoSetup[key] || (key === 'type' ? 'none' : '');
    ssoFields.clientSecret.value = ''; ssoFields.directoryClientSecret.value = '';
    $('#sso-setup-fields').disabled = access.ssoSetup.managed;
    $('#sso-callback').textContent = 'Register this redirect URI: ' + location.origin + '/auth/callback';
    showSsoOptions();
    $('#setup-route-options').replaceChildren(...access.routes.map(route => {
      const fieldset = node('fieldset'), legend = node('legend', route.from + ' → ' + route.to + (route.forceOnly?' (protected forced return)':''));
      const enabled = node('input'); enabled.type = 'checkbox'; enabled.name = 'routes'; enabled.value = route.id;
      enabled.checked = setup.settings.routes?.includes(route.id) || false;
      const enabledLabel = node('label', null, 'check'); enabledLabel.append(enabled, node('span', 'Enable this route'));
      const approval = node('input'); approval.type = 'checkbox'; approval.name = 'approval:' + route.id;
      approval.checked = setup.settings.approvalRequired?.[route.id] !== false;
      const approvalLabel = node('label', null, 'check'); approvalLabel.append(approval, node('span', 'Require approval before import'));
      fieldset.append(legend, enabledLabel, approvalLabel); return fieldset;
    }));
    const proofSelect=$('#setup-proof-form').elements.routeId;
    const oldProofRoute=proofSelect.value;
    proofSelect.replaceChildren(...access.routes.filter(r=>setup.settings.routes?.includes(r.id)).map(r=>new Option(r.from+' → '+r.to,r.id)));
    if([...proofSelect.options].some(o=>o.value===oldProofRoute))proofSelect.value=oldProofRoute;
    $('#setup-mail-status').textContent = setup.mailVerification.detail;
    $('#setup-checks').replaceChildren(...setup.checks.map(check => node('li', (check.passed ? 'Passed: ' : 'Needs attention: ') + check.label + '. ' + check.detail)));
    $('#setup-complete').disabled = setup.operational || !setup.validationCurrent || setup.checks.length !== 10 || setup.checks.some(check => !check.passed);
    if (show) {
      $('#setup-view').hidden = setup.operational;
      $('#work-view').hidden = !setup.operational;
      $('#admin-view').hidden = true; $('#email-view').hidden = true; $('#transports-view').hidden = true;
    }
  } else if (!setup.operational) {
    $('#work-view').hidden = true;
  }
  paintWizard(setup,show);
  if(setup.startupRunning) setTimeout(()=>refreshSetup(true).then(s=>{if(s.operational)return refresh();}).catch(e=>notice(e.message,true)),1000);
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
$('#show-setup').addEventListener('click', async () => {try {if(wizardState?.operational){if(!window.confirm('Reconfiguration locks transport operations until validated again. Continue?'))return;await api('/api/setup/wizard',{step:6,back:true});}await refreshSetup(true);}catch(error){notice(error.message,true,$('#show-setup'));}});
$('#setup-users').addEventListener('click', event => showAdmin('', 'access').catch(error => notice(error.message, true,$('#setup-users'))));
$('#setup-mail').addEventListener('click', event => showAdmin(undefined, 'email').catch(error => notice(error.message, true,$('#setup-mail'))));
$('#setup-settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor); const form = new FormData(event.currentTarget);
  try { await api('/api/setup/settings', {routes: form.getAll('routes'), approvalRequired: Object.fromEntries([...document.querySelectorAll('#setup-route-options input[name^="approval:"]')].map(input => [input.name.slice(9), input.checked]))}); await refreshSetup(true); notice('Setup choices saved. Complete the remaining steps.', false, anchor); }
  catch (failure) { notice(failure.message, true, anchor); } finally { anchor.disabled = false; }
});
for (const [id, endpoint] of [['#setup-discover', '/api/setup/discover'], ['#setup-mail-test', '/api/setup/mail-test'], ['#setup-mail-check', '/api/admin/check-inbox'], ['#setup-validate', '/api/setup/validate'], ['#setup-complete', '/api/setup/complete']]) {
  $(id).addEventListener('click', async event => {
    const button = event.currentTarget; button.disabled = true;
    notice('Working…',false,button);
    try { const result=await api(endpoint, {}); await refreshSetup(true);
      if(result.discovery){
        const d=result.discovery, inv=d.routeInventory;
        const el=$('#discovery-results'), summary=node('details');
        summary.append(node('summary','Discovered systems: '+d.systems.join(', ')+' · Configuration '+inv.version));
        for(const r of inv.consolidation)summary.append(node('p',r.INTSYS+' → '+r.CONSYS+' · '+r.TRANSLAYER));
        for(const r of inv.delivery)summary.append(node('p',r.FROMSYSTEM+(r.FROMCLIENT?'/'+r.FROMCLIENT:'')+' → '+r.TOSYSTEM));
        el.replaceChildren(summary);
        const mappingEl=$('#discovery-mappings');mappingEl.replaceChildren();
        const picker=$('#discovery-route');
        picker.replaceChildren(...result.candidates.map((route,index)=>new Option(route.from+' → '+route.to,String(index))));
        picker.parentElement.hidden=result.candidates.length<2;
        for(const c of result.candidates){
          const group=node('fieldset');group.dataset.key=c.key;
          const selected=node('input');selected.type='checkbox';selected.checked=true;selected.name='selected';
          const selection=node('label');selection.append(selected,node('span','Use '+c.from+' → '+c.to));
          group.append(node('legend',c.from+' → '+c.to),selection);
          group.dataset.from=c.from;group.dataset.to=c.to;
          for(const side of ['source','target']){
            const details=node('fieldset');details.append(node('legend',side==='source'?'Source RFC address':'Target RFC address'));
            for(const [field,label] of [['host','Application host'],['sysnr','System number'],['port','TCP port (optional)'],['sncPartner','SNC partner (if enabled)']]){
              const l=node('label',label),i=node('input');i.name=side+field;i.autocomplete='off';l.append(i);details.append(l);
            }
            group.append(details);
          }
          for(const [name,label,value] of [['sourceClient','Source client',c.sourceClient],['targetClient','Target client',c.targetClient]]){
            const l=node('label',label), input=node('input');input.name=name;input.inputMode='numeric';input.maxLength=3;input.pattern='[0-9]{3}';input.value=value||'';input.readOnly=Boolean(value);l.append(input);group.append(l);
          }
          const production=node('input');production.type='checkbox';production.name='isProduction';production.checked=true;
          const productionLabel=node('label');productionLabel.append(production,node('span','Production protection required'));group.append(productionLabel);
          const allowReturn=node('input');allowReturn.type='checkbox';allowReturn.name='allowReturn';
          const returnLabel=node('label');returnLabel.append(allowReturn,node('span','Allow protected forced return '+c.to+' → '+c.from));group.append(returnLabel);
          mappingEl.append(group);
        }
        showDiscoveredRoute();
        $('#save-discovery-mappings').hidden=!result.candidates.length;
      }
      if (endpoint.endsWith('/complete')) {
        await refresh();
        notice('Setup complete. Operations enabled.',false,button,destinationAnchor());
      } else {
        const messages = {
          '#setup-discover': 'Landscape discovered. Review the systems and routes.',
          '#setup-mail-test': $('#setup-mail-status').textContent,
          '#setup-mail-check': $('#setup-mail-status').textContent || 'Inbox checked.',
          '#setup-validate': 'Setup checks finished. Review the results below.'
        };
        notice(messages[id],false,button);
      }
    }
    catch (failure) { notice(failure.message, true,button); }
    finally { if (id !== '#setup-complete' || (!wizardState?.operational && wizardState?.validationCurrent && wizardState?.checks?.every(check=>check.passed))) button.disabled = false; }
  });
}
function showDiscoveredRoute() {
  const index=Number($('#discovery-route').value);
  [...$('#discovery-mappings').children].forEach((group,i)=>{group.hidden=i!==index;});
}
$('#discovery-route').addEventListener('change',showDiscoveredRoute);
$('#save-discovery-mappings').addEventListener('click',async event=>{
  const button=event.currentTarget;button.disabled=true;
  notice('Confirming route clients…',false,button);
  try{
    const mappings=[...document.querySelectorAll('#discovery-mappings > fieldset')].filter(el=>el.querySelector('[name=selected]').checked).map(el=>({key:el.dataset.key,sourceClient:el.querySelector('[name=sourceClient]').value,targetClient:el.querySelector('[name=targetClient]').value,isProduction:el.querySelector('[name=isProduction]').checked,allowReturn:el.querySelector('[name=allowReturn]').checked}));
    if(!mappings.length)throw Error('Select at least one route.');
    const invalid=mappings.find(m=>!/^\d{3}$/.test(m.sourceClient)||!/^\d{3}$/.test(m.targetClient));
    if(invalid){
      const groups=[...$('#discovery-mappings').children];
      const index=groups.findIndex(group=>group.dataset.key===invalid.key);
      $('#discovery-route').value=String(index);
      showDiscoveredRoute();
      throw Error('Enter three-digit SAP clients for '+groups[index].querySelector('legend').textContent+'.');
    }
    const destinations=[];
    for(const el of document.querySelectorAll('#discovery-mappings > fieldset')){
      if(!el.querySelector('[name=selected]').checked)continue;
      for(const side of ['source','target']){
        const target=(side==='source'?el.dataset.from:el.dataset.to)+'/'+el.querySelector('[name='+side+'Client]').value;
        const get=k=>el.querySelector('[name='+side+k+']').value.trim();
        if(get('host'))destinations.push({target,host:get('host'),sysnr:get('sysnr'),port:get('port'),sncPartner:get('sncPartner')});
      }
    }
    await api('/api/setup/route-mappings',{mappings,destinations});await refreshSetup(true);notice('Route clients confirmed. Remaining RFC interface checks must pass before operations.',false,button);
  }catch(e){notice(e.message,true,button);}finally{button.disabled=false;}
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

$('#sso-setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const anchor = event.submitter || event.currentTarget.querySelector('button[type=submit], button:not([type])');
  if (anchor.disabled) return;
  anchor.disabled = true;
  notice('Saving…', false, anchor); const form = event.currentTarget;
  try { await api('/api/admin/sso-setup', Object.fromEntries(new FormData(form))); form.elements.clientSecret.value = ''; form.elements.directoryClientSecret.value = ''; session = await api('/api/session'); await refreshSetup(true); notice('Company sign-in settings saved. Local accounts remain separate.', false, anchor); }
  catch (failure) { form.elements.clientSecret.value = ''; form.elements.directoryClientSecret.value = ''; notice(failure.message, true, anchor); } finally { anchor.disabled = false; }
});

const rfcStatus = $('#sap-connection-status');
$('#sap-setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const save = form.querySelector('button[type=submit]');
  const test = $('#test-sap-connection');
  if (save.disabled) return;
  const data = Object.fromEntries(new FormData(form));
  data.snc = form.elements.snc.checked;
  save.disabled = test.disabled = true;
  rfcStatus.textContent = 'Saving connection…';
  try {
    await api('/api/admin/sap-setup', data);
    form.elements.password.value = '';
    rfcStatus.textContent = 'Connection saved. Test it before continuing.';
  } catch (failure) {
    rfcStatus.textContent = failure.message;
  } finally {
    save.disabled = test.disabled = false;
  }
});

$('#test-sap-connection').addEventListener('click', async event => {
  const test = event.currentTarget;
  const save = $('#sap-setup-form button[type=submit]');
  save.disabled = test.disabled = true;
  rfcStatus.textContent = 'Testing connection…';
  try {
    const result = await api('/api/admin/test-sap', {});
    rfcStatus.textContent = 'Connection verified · ' + result.sid + ' / ' + result.client;
  } catch (failure) {
    rfcStatus.textContent = failure.message;
  } finally {
    save.disabled = test.disabled = false;
  }
});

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

$('#setup-proof-form').addEventListener('submit',async event=>{
 event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;
 notice('Testing transport…',false,button);
 try{await api('/api/setup/prove',{routeId:form.elements.routeId.value,transportId:form.elements.transportId.value.trim().toUpperCase(),confirm:form.elements.confirm.checked});form.reset();await refreshSetup(true);notice('Commissioning transport test recorded.',false,button);}
 catch(e){notice(e.message,true,button);}finally{button.disabled=false;}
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
