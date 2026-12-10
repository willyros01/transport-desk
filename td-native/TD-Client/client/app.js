'use strict';

const $ = selector => document.querySelector(selector);
const form = $('#request');
const message = $('#message');
const focusId = new URLSearchParams(location.search).get('request');
let state;
let session;
let config;
let adminTab = 'access';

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

// ---- Everyday screens (0.5.6): requests, approvals, imports --------------------------------------------------
// Rules: panels are built once and then updated in place (only changed text is written, lists keep their
// elements by key), never while someone touches, scrolls or types; the scroll position and what is on screen
// stay where they are; every message stays next to its button.
const put = (element, text) => { text = text ?? ''; if (element.textContent !== text) element.textContent = text; };
const show = (element, visible) => { if (element.hidden === visible) element.hidden = !visible; };
const say = (element, text, kind = '') => { put(element, text); element.classList.toggle('error', kind === 'error'); element.classList.toggle('ok', kind === 'ok'); };
const feedbackNode = () => { const p = node('p', '', 'feedback'); p.setAttribute('role', 'status'); p.setAttribute('aria-live', 'polite'); return p; };
const dateFormat = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'});
const when = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? dateFormat.format(date) : ''; };
const FINISHED = ['imported', 'warnings', 'failed', 'withdrawn', 'denied'];
const decided = new Map(); // decisions made on this page: the card stays with its result until the view is left

// Keeps one element per key, creates and removes only what changed and moves an element only when the order changed.
function syncList(container, items, keyOf, make, update, emptyText) {
  const existing = new Map([...container.children].filter(child => child.dataset.key).map(child => [child.dataset.key, child]));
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
  if (wanted.length) empty?.remove();
  else if (!empty) container.append(node('p', emptyText, 'empty'));
  else put(empty, emptyText);
  wanted.forEach((element, index) => { if (container.children[index] !== element) container.insertBefore(element, container.children[index] || null); });
}

function busyButton(button, on) { button.disabled = on; if (on) button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy'); }

// What, where, who, why and when, for a request (My requests) or for a decision (My Approvals).
function makeRequestCard(record) {
  const card = node('article', null, 'record request');
  card.id = 'request-' + record.id; card.tabIndex = -1;
  const parts = card.parts = {title: node('h3'), meta: node('p', '', 'meta'), status: node('p', '', 'status'), detail: node('p', '', 'detail'),
    why: node('p', '', 'why'), approvals: node('p', '', 'meta'), warnings: node('div', null, 'warnings')};
  card.append(...Object.values(parts));
  const withdraw = parts.withdraw = node('details', null, 'withdraw');
  withdraw.append(node('summary', 'Withdraw this request'));
  const form = node('form'), label = node('label', 'Reason'), reason = node('textarea'), button = node('button', 'Withdraw');
  reason.rows = 2; reason.maxLength = 500; reason.required = true; reason.value = 'No longer needed'; label.append(reason);
  form.append(label, button); withdraw.append(form);
  const feedback = parts.feedback = feedbackNode();
  card.append(withdraw, feedback);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    busyButton(button, true); say(feedback, 'Withdrawing…');
    try {
      await api('/api/cancel', {id: record.id, reason: reason.value});
      withdraw.open = false;
      say(feedback, 'Withdrawn. Nothing will be imported.', 'ok');
      await refresh();
    } catch (failure) { say(feedback, failure.message, 'error'); }
    finally { busyButton(button, false); }
  });
  if (state?.overrideConfigured) card.append(overrideDetails(record, card));
  return card;
}
function updateRequestCard(card, record) {
  const parts = card.parts;
  put(parts.title, record.transportId + (record.transportDescription ? ' · ' + record.transportDescription : ''));
  put(parts.meta, record.routeLabel + ' · asked by ' + record.requesterName + ' · ' + when(record.createdAt));
  put(parts.status, (record.force?.enabled ? 'Forced return. ' : '') + record.statusText);
  const statusClass = 'status s-' + record.status; if (parts.status.className !== statusClass) parts.status.className = statusClass;
  put(parts.detail, record.statusDetail); show(parts.detail, Boolean(record.statusDetail) && !(record.status === 'waiting' && record.statusDetail.startsWith('Requested ')) && !/^Into [^ ]+\.$/.test(record.statusDetail));
  put(parts.why, 'Why: ' + record.reason);
  const approvals = record.approvals.map(item => 'Approved by ' + item.actorName + (item.via === 'email' ? ' by email' : '') + (item.reason ? ': ' + item.reason : ''));
  if (record.override) approvals.push('Approved with the override token by ' + record.override.actorName + ': ' + record.override.reason);
  put(parts.approvals, approvals.join(' · ')); show(parts.approvals, approvals.length > 0);
  const warnings = FINISHED.includes(record.status) ? [] : overlapTexts(record);
  syncList(parts.warnings, warnings, text => text, text => node('p', text, 'warning'), (element, text) => put(element, text), '');
  parts.warnings.querySelector('.empty')?.remove();
  const canWithdraw = !FINISHED.includes(record.status) && !['importing', 'uncertain'].includes(record.status) && (session.user.admin || record.requesterId === session.user.id);
  show(parts.withdraw, canWithdraw);
  const override = card.querySelector('details.override');
  if (override) show(override, Boolean(state.overrideConfigured) && !FINISHED.includes(record.status) && !record.override && !['importing', 'uncertain'].includes(record.status));
}
function overlapTexts(record) {
  return [...(record.overlap?.warnings || []).map(item => '⚠ ' + item.text), ...(record.overlap?.error ? [record.overlap.error] : [])];
}
function overrideDetails(record, card) {
  const details = node('details', null, 'override');
  details.append(node('summary', 'Approve with override token'));
  const form = node('form'), token = node('input'), tokenLabel = node('label', 'Override token'), reason = node('textarea'), reasonLabel = node('label', 'Reason (required)');
  token.type = 'password'; token.autocomplete = 'off'; token.required = true; tokenLabel.append(token);
  reason.required = true; reason.maxLength = 500; reasonLabel.append(reason);
  const submit = node('button', 'Approve with token'), copy = node('button', 'Copy request reference', 'secondary'), feedback = feedbackNode();
  copy.type = 'button';
  copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(record.id); say(feedback, 'Request reference copied.', 'ok'); } catch { say(feedback, 'Request reference: ' + record.id); } });
  form.append(tokenLabel, reasonLabel, submit, copy, feedback);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    busyButton(submit, true); say(feedback, 'Approving…');
    try { await api('/api/override', {id: record.id, token: token.value, reason: reason.value}); token.value = ''; say(feedback, 'Approved with the override token. Your name and reason were recorded.', 'ok'); await refresh(); }
    catch (failure) { token.value = ''; say(feedback, failure.message, 'error'); }
    finally { busyButton(submit, false); }
  });
  details.append(form);
  return details;
}

function importWhen(record) {
  const every = state.importPlan?.intervalSeconds;
  return Date.parse(record.runAt) > Date.now() ? 'Imports automatically after approval, not before ' + when(record.runAt) + '.' :
    'Imports automatically right after approval' + (every ? ' (TD checks every ' + every + ' seconds).' : '.');
}
function makeReviewCard(record) {
  const card = node('article', null, 'record review');
  card.id = 'request-' + record.id + '-review'; card.tabIndex = -1;
  const parts = card.parts = {title: node('h3'), where: node('p', '', 'where'), what: node('p', '', 'meta'), who: node('p', '', 'why'), when: node('p', '', 'meta'), warnings: node('div', null, 'warnings')};
  card.append(...Object.values(parts));
  const note = node('textarea'), noteLabel = node('label', 'Note (needed to deny)');
  note.rows = 2; note.maxLength = 500; noteLabel.append(note);
  const actions = node('div', null, 'actions'), approve = node('button', 'Approve'), deny = node('button', 'Deny', 'deny');
  approve.type = deny.type = 'button';
  const feedback = parts.feedback = feedbackNode();
  actions.append(approve, deny);
  card.append(noteLabel, actions, feedback);
  parts.noteLabel = noteLabel; parts.actions = actions;
  const decide = async (button, decision) => {
    const current = card.record;
    if (approve.disabled) return;
    if (decision === 'reject' && !note.value.trim()) { say(feedback, 'Write in the note why you deny it, then tap Deny.', 'error'); note.focus(); return; }
    busyButton(approve, true); busyButton(deny, true); button.setAttribute('aria-busy', 'true');
    say(feedback, decision === 'approve' ? 'Approving…' : 'Denying…');
    try {
      const role = current.route.approvers[current.approvals.length];
      const updated = await api('/api/approve', {id: current.id, role, decision, reason: note.value});
      const more = decision === 'approve' && updated.approvals.length < updated.route.approvers.length;
      const text = decision === 'reject' ? 'Denied. ' + current.requesterName + ' is told why. Nothing will be imported.' :
        more ? 'Approved. It now needs the next approval.' :
        'Approved. ' + (Date.parse(current.runAt) > Date.now() ? 'TD imports it automatically at ' + when(current.runAt) + '.' : 'TD imports it automatically within a few seconds.');
      decided.set(current.id, {text, at: Date.now()});
      say(feedback, text, 'ok');
      show(actions, false); show(noteLabel, false);
      await refresh();
    } catch (failure) { say(feedback, failure.message, 'error'); }
    finally { busyButton(approve, false); busyButton(deny, false); }
  };
  approve.addEventListener('click', () => decide(approve, 'approve'));
  deny.addEventListener('click', () => decide(deny, 'reject'));
  if (session.ssoConfigured) { const verify = node('a', 'Verify for production', 'button'); verify.href = '/auth/login?verify=1&request=' + encodeURIComponent(record.id); verify.hidden = true; parts.verify = verify; actions.append(verify); }
  return card;
}
function updateReviewCard(card, record) {
  card.record = record;
  const parts = card.parts, done = decided.get(record.id);
  put(parts.title, record.transportId + (record.transportDescription ? ' · ' + record.transportDescription : ''));
  put(parts.where, 'Move ' + record.routeLabel);
  put(parts.what, 'Owner ' + (record.sapOwner || 'unknown') + (Number.isInteger(record.objectCount) ? ' · ' + record.objectCount + (record.objectCount === 1 ? ' object' : ' objects') : ''));
  put(parts.who, record.requesterName + ' asks: ' + record.reason);
  put(parts.when, done ? record.statusText : importWhen(record));
  syncList(parts.warnings, overlapTexts(record), text => text, text => node('p', text, 'warning'), (element, text) => put(element, text), '');
  parts.warnings.querySelector('.empty')?.remove();
  show(parts.actions, !done); show(parts.noteLabel, !done);
  if (done) say(parts.feedback, done.text, 'ok');
  if (parts.verify) show(parts.verify, (typeof record.route.isProduction === 'boolean' ? record.route.isProduction : false) && Boolean(state.approvalPolicy?.requirePrdMfa));
}

// The single "what to move" choice: each released transport of mine, grouped by the route it can take.
let pickerSignature = '';
function routeOrder(routes) {
  const targets = new Set(routes.map(route => route.to));
  return [...routes].sort((a, b) => Number(targets.has(a.from)) - Number(targets.has(b.from)) || a.label.localeCompare(b.label));
}
function paintPicker() {
  const picker = $('#request-pick');
  const groups = routeOrder(state.requestRoutes).map(route => ({route, ids: (state.eligibleByRoute[route.id] || []).filter(id => !state.occupied.some(item => item.transportId === id && item.to === route.to))}))
    .filter(group => group.ids.length);
  const describe = id => { const t = state.samples.find(item => item.id === id); return id + (t?.description ? ' · ' + t.description : ''); };
  const signature = JSON.stringify(groups.map(group => [group.route.id, group.ids.map(describe)]));
  const count = groups.reduce((n, group) => n + group.ids.length, 0);
  show(form, count > 0); show($('#request-none'), count === 0);
  put($('#request-none'), state.connectionMode === 'offline' ? 'SAP is not answering, so TD cannot list your transports now. It tries again by itself.' :
    'None of your released transports is waiting to move. Release a transport in SAP; it appears here within a minute.');
  if (signature !== pickerSignature && document.activeElement !== picker) {
    pickerSignature = signature;
    const selected = picker.value;
    picker.replaceChildren(...groups.map(group => {
      const optgroup = document.createElement('optgroup');
      optgroup.label = 'To ' + group.route.to + ' (' + group.route.label + ')';
      optgroup.append(...group.ids.map(id => new Option(describe(id), group.route.id + ' ' + id)));
      return optgroup;
    }));
    if ([...picker.options].some(option => option.value === selected)) picker.value = selected;
  }
  pickChanged();
  const unreleased = state.myTransports.filter(item => !['Released', 'Released (protected)'].includes(item.status));
  show($('#not-released'), unreleased.length > 0);
  put($('#not-released summary'), 'Not released yet (' + unreleased.length + ')');
  syncList($('#my-transport-list'), unreleased, item => item.id, () => node('li'), (element, item) => put(element, item.id + ' · ' + item.description), '');
}
function pickChanged() {
  const [routeId, transportId] = ($('#request-pick').value || ' ').split(' ');
  const route = state?.requestRoutes.find(item => item.id === routeId);
  form.elements.routeId.value = routeId || ''; form.elements.transportId.value = transportId || '';
  show($('#request-force-label'), Boolean(route?.forceOnly)); form.elements.force.required = Boolean(route?.forceOnly);
  if (!route?.forceOnly) form.elements.force.checked = false;
  put($('#request-where'), route ? 'Moves into ' + route.to + ' (' + route.label + ') after approval.' : '');
}

function paintPlan() {
  const plan = state.importPlan || {}, admin = session.user.admin;
  const mine = (plan.nextRun || []).length || (plan.later || []).length;
  show($('#import-plan'), Boolean(mine) || state.connectionMode === 'offline' || (admin && (plan.importNow || []).length > 0) || !$('#import-confirm').hidden || Boolean($('#worker-status').textContent));
  put($('#plan-text'), plan.running ? 'Importing now…' : plan.text || '');
  show($('#connection'), state.connectionMode === 'offline');
  put($('#connection'), 'SAP is not answering. TD shows what it last saw and tries again by itself.');
  const due = admin ? plan.importNow || [] : [];
  if ($('#import-confirm').hidden) show($('#worker'), due.length > 0);
}

const TILE_ORDER = ['waiting', 'approved', 'imported', 'attention'];
function paintTiles() {
  const systems = Object.entries(state.systemStatus || {}), down = systems.filter(([, item]) => item.online === false).map(([name]) => name);
  const tiles = [...TILE_ORDER.map(key => state.summary.tiles.find(tile => tile.key === key)).filter(Boolean),
    {key: 'systems', label: 'SAP systems', value: down.length ? down.length + ' down' : systems.length ? 'OK' : '—',
      text: down.length ? down.join(', ') + (down.length === 1 ? ' is' : ' are') + ' not answering. TD tries again by itself.' : systems.length ? 'All ' + systems.length + ' systems answer.' : 'Not checked yet.'}];
  syncList($('#overview'), tiles, tile => tile.key, tile => {
    const element = node('section', null, 'tile tile-' + tile.key);
    element.append(node('strong', '', 'tile-value'), node('h3', '', 'tile-label'), node('p', '', 'tile-text'));
    return element;
  }, (element, tile) => {
    put(element.querySelector('.tile-value'), String(tile.value)); put(element.querySelector('.tile-label'), tile.label); put(element.querySelector('.tile-text'), tile.text);
    element.classList.toggle('alert', tile.key === 'attention' ? tile.value > 0 : tile.key === 'systems' && down.length > 0);
  }, '');
}

function paintQueues() {
  // Delivery order (DEV, QAS, PRD), the same on every refresh.
  const routes = state.landscape?.routes || [], order = [];
  for (let at = Object.keys(state.queues).find(key => key.startsWith((state.landscape?.entry || '') + '/')); at && !order.includes(at); at = routes.find(route => route.from === at && !route.forceOnly)?.to) order.push(at);
  const rank = system => { const index = order.indexOf(system); return index < 0 ? order.length : index; };
  const queues = Object.entries(state.queues).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
  syncList($('#queues'), queues, ([system]) => system, () => {
    const element = node('div', null, 'queue');
    element.append(node('h3'), node('p', '', 'queue-list'), node('p', '', 'queue-note'));
    return element;
  }, (element, [system, transports]) => {
    put(element.querySelector('h3'), system + ' · ' + transports.length + (transports.length === 1 ? ' transport' : ' transports') + ' waiting');
    put(element.querySelector('.queue-list'), transports.length ? transports.slice(0, 8).join(', ') + (transports.length > 8 ? ' and ' + (transports.length - 8) + ' more' : '') : 'Empty');
    const note = element.querySelector('.queue-note');
    put(note, state.systemStatus?.[system]?.online === false ? 'Not answering. Showing the last known queue.' : ''); show(note, state.systemStatus?.[system]?.online === false);
  }, 'No import queues found yet.');
}

function paintHistory() {
  const attempts = [...state.attempts].reverse().slice(0, 30);
  syncList($('#history'), attempts, attempt => attempt.operationId || attempt.requestId + attempt.at, attempt => {
    const card = node('article', null, 'record');
    const details = node('details'), steps = node('ol');
    steps.append(...(attempt.steps || []).map(step => node('li', when(step.at) + ' · return code ' + step.code + ' · ' + step.message)));
    details.append(node('summary', 'Import log'), steps);
    if (attempt.operationId) {
      const load = node('button', 'Read the SAP import log', 'secondary'), output = node('pre', '', 'host-log'), feedback = feedbackNode();
      load.type = 'button'; output.hidden = true;
      load.addEventListener('click', async () => {
        busyButton(load, true); say(feedback, 'Reading the SAP import log…');
        try { const result = await api('/api/transport-log?request=' + encodeURIComponent(attempt.requestId)); const rows = result.rows || [];
          output.textContent = rows.length ? rows.map(row => [row.TRSTEP, row.TRTIME, row.TARSYSTEM].filter(Boolean).join(' ') + ' · return code ' + Number(row.RETCODE)).join('\n') : 'SAP has no import log lines for this transport yet.';
          output.hidden = false; say(feedback, ''); }
        catch (failure) { say(feedback, failure.message, 'error'); }
        finally { busyButton(load, false); }
      });
      details.append(load, feedback, output);
    }
    card.append(node('h3'), node('p', '', 'meta'), details);
    return card;
  }, (card, attempt) => {
    put(card.querySelector('h3'), attempt.transportId + ' · ' + (attempt.resultText || attempt.result));
    put(card.querySelector('.meta'), attempt.from + ' → ' + attempt.to + ' · ' + when(attempt.at) + ' · ' + (attempt.trigger === 'Scheduled' ? 'automatic' : attempt.trigger));
    card.classList.toggle('failed', attempt.code >= 8);
  }, 'No imports yet.');
}

// Keep what is on screen where it is: measure the first visible card before an update and scroll back after it.
function keepInPlace(update) {
  // The anchor is what sits at the top edge of the screen (the smallest card, tile, line or heading there).
  const header = document.querySelector('main > header')?.getBoundingClientRect().bottom || 0;
  const probeY = Math.min(innerHeight - 1, Math.max(1, header + 1));
  const hit = document.elementFromPoint(innerWidth / 2, probeY) || document.elementFromPoint(20, probeY);
  const anchor = (hit?.closest('#work-view') ? hit.closest('li, p, h2, h3, button, label, .record, .tile, .queue, .card') : null) ||
    [...document.querySelectorAll('#work-view :is(.record, .tile, .queue, .card, h2, h3)')].find(element => element.getClientRects().length && element.getBoundingClientRect().top >= probeY);
  const before = anchor?.getBoundingClientRect().top;
  update();
  if (anchor?.isConnected) {
    const shift = anchor.getBoundingClientRect().top - before;
    if (Math.abs(shift) >= 1) { const from = scrollY; live.programmatic = Date.now(); window.scrollBy(0, shift); live.shifted += scrollY - from; }
    live.kept = {anchor: anchor.tagName + (anchor.id ? '#' + anchor.id : '') + ' ' + (anchor.textContent || '').trim().slice(0, 30), shift: Math.round(shift), y: Math.round(scrollY)};
  }
}

function paintWork() {
  const user = session.user, admin = user.admin;
  const approver = Object.values(user.permissions || {}).some(list => list.some(item => item !== 'request'));
  const inbox = state.requests.filter(record => record.canReview || decided.has(record.id));
  show($('#review-panel'), approver || inbox.length > 0);
  syncList($('#inbox'), inbox, record => record.id, makeReviewCard, updateReviewCard, 'Nothing is waiting for your approval.');
  const requester = state.requestRoutes.length > 0;
  show($('#new-request'), requester);
  if (requester) {
    show($('#my-sap-id'), !user.sapUserId);
    put($('#my-sap-id'), 'Your TD account is not linked to an SAP user yet, so TD cannot find your transports. Ask an administrator to add your SAP user ID.');
    show($('#request-body'), Boolean(user.sapUserId));
    if (user.sapUserId) paintPicker();
  }
  put($('#requests-heading'), admin ? 'All requests' : requester ? 'My requests' : 'Requests');
  const order = record => FINISHED.includes(record.status) ? 1 : 0;
  // An approver finds open requests in My Approvals; the list below holds the rest (everything for administrators).
  const requests = state.requests.filter(record => admin || !record.canReview || record.requesterId === user.id).sort((a, b) => order(a) - order(b) || String(b.createdAt).localeCompare(String(a.createdAt)) || a.id.localeCompare(b.id));
  show($('#requests-panel'), admin || requester || requests.length > 0);
  syncList($('#requests'), requests, record => record.id, makeRequestCard, updateRequestCard, requester ? 'You have not asked for any moves yet.' : 'No requests yet.');
  paintPlan();
  show($('#overview'), admin); show($('#queues-panel'), admin); show($('#history-panel'), admin);
  if (admin) { paintTiles(); paintQueues(); paintHistory(); }
}

function loadAppearance(){
  const root=document.documentElement;let size='large';
  try{size=localStorage.getItem('td-text')||size;}catch{}
  function apply(){
    const hour=new Date().getHours(),theme=hour>=6&&hour<18?'light':'dark';
    if(root.dataset.theme!==theme)root.dataset.theme=theme;if(root.dataset.text!==size)root.dataset.text=size;
    put($('#theme-toggle'),theme==='light'?'Day · Auto':'Night · Auto');
    put($('#text-toggle'),size==='large'?'A++':'A+');
    try{localStorage.setItem('td-text',size);}catch{}
  }
  $('#text-toggle').addEventListener('click',()=>{size=size==='large'?'extra':'large';apply()});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)apply()});
  window.addEventListener('focus',apply);setInterval(apply,30000);apply();
}
loadAppearance();

let refreshing = null;
async function refresh() {
  // One refresh at a time; a second call waits for the running one and then runs once more.
  while (refreshing) await refreshing.catch(() => {});
  refreshing = (async () => {
    const setup = await refreshSetup(false);
    if (!setup.operational) { await refreshSetup(true); return; }
    state = await api('/api/dev');
    keepInPlace(paintWork);
    live.refreshes++;
  })();
  try { await refreshing; } finally { refreshing = null; }
}

// Automatic refresh: every 5 seconds while someone uses the page, every 30 seconds when idle, never while a finger
// is on the screen, the page is scrolling, a field is being typed in or a button is working.
const live = window.tdLive = {refreshes: 0, shifted: 0, touching: false, lastScroll: 0, lastUse: Date.now(), programmatic: 0, active: 5000, idle: 30000};
let tickTimer = null, tickDue = 0;
function schedule(ms) { clearTimeout(tickTimer); tickDue = Date.now() + ms; tickTimer = setTimeout(tick, ms); }
function used() {
  live.lastUse = Date.now();
  // Coming back after being idle: the next refresh comes at the normal pace, not after the long idle wait.
  if (tickTimer && tickDue - Date.now() > live.active) schedule(live.active);
}
for (const type of ['touchstart', 'pointerdown', 'keydown']) addEventListener(type, () => { if (type === 'touchstart') live.touching = true; used(); }, {passive: true, capture: true});
for (const type of ['touchend', 'touchcancel']) addEventListener(type, () => { live.touching = false; used(); }, {passive: true, capture: true});
addEventListener('scroll', () => { if (Date.now() - live.programmatic > 200) { live.lastScroll = Date.now(); used(); } }, {passive: true, capture: true});
function quiet() {
  return !live.touching && Date.now() - live.lastScroll > 1200 && !document.hidden &&
    !document.activeElement?.matches('input, textarea, select') && !document.querySelector('#work-view [aria-busy="true"]');
}
async function tick() {
  tickTimer = null;
  if (session?.user && !$('#work-view').hidden && !$('#workspace').hidden) {
    if (!quiet()) { schedule(1000); return; }
    await refresh().catch(failure => notice(failure.message, true));
  }
  schedule(Date.now() - live.lastUse > 120000 ? live.idle : live.active);
}
schedule(live.active);
document.addEventListener('visibilitychange', () => { if (!document.hidden && session?.user && !$('#work-view').hidden) refresh().catch(() => {}); });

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
      const result = sessionStorage.getItem('td-sign-out-result');
      if (result) {
        sessionStorage.removeItem('td-sign-out-result');
        notice(result === 'password' ? 'Password changed. Sign in with your new password.' : 'Signed out.',false,$('#sign-in h2'));
      }
    } catch {}
    return;
  }
  const passwordButton = node('button', 'Change password', 'secondary');
  passwordButton.type = 'button'; passwordButton.id = 'show-password'; passwordButton.hidden = session.user.authType !== 'local';
  passwordButton.addEventListener('click', () => openPasswordChange(!$('#password-view').hidden));
  $('#session').replaceChildren(node('span', session.user.name), passwordButton, action('Sign out', async () => {
    await api('/auth/logout', {});
    try { sessionStorage.setItem('td-sign-out-result','1'); } catch {}
    location.reload();
  }));
  $('#show-admin').hidden = !session.user.admin;
  $('#show-email').hidden = !session.user.admin;
  $('#show-setup').hidden = !session.user.admin;
  $('#show-transports').hidden = !session.user.admin;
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
  for (const id of ['show-work','show-admin','show-email','show-transports']) $('#'+id).hidden = !setup.operational || (id !== 'show-work' && !session.user.admin);
  $('#wizard-header').hidden = !active || $('#setup-view').hidden;
  if (active && !$('#setup-view').hidden) return setupWizard.render(setup);
}
let justCompleted = false, lastOperational = null;
async function refreshSetup(show = false) {
  const setup = await api('/api/setup');
  $('#show-work').disabled = !setup.operational;
  $('#show-reports').hidden = !setup.operational;
  if (!setup.operational || show) $('#reports-view').hidden = true;
  if (!setup.operational) { $('#show-override').hidden = true; $('#override-view').hidden = true; }
  // "Operations enabled" is news only right after setup finished on this page; afterwards the line stays empty.
  justCompleted = setup.operational && (justCompleted || lastOperational === false);
  lastOperational = setup.operational;
  put($('#setup-lock-status'), setup.startupRunning ? 'TD is checking SAP and email after a restart. Operations are locked until it finishes.' :
    setup.operational ? (justCompleted ? 'Setup complete. Operations enabled.' : '') : session.user.admin ? '' : 'Transport Desk is locked until an administrator finishes setup.');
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

$('#request-pick').addEventListener('change', pickChanged);
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('#request-send'), feedback = $('#request-status');
  if (button.disabled) return;
  pickChanged();
  const data = Object.fromEntries(new FormData(form));
  delete data.pick;
  data.force = form.elements.force.checked;
  if (!data.transportId) { say(feedback, 'Choose the transport to move.', 'error'); return; }
  if (!data.reason.trim()) { say(feedback, 'Write why it should move (the approver reads this).', 'error'); form.elements.reason.focus(); return; }
  if (data.runAt) data.runAt = new Date(data.runAt).toISOString(); else delete data.runAt;
  busyButton(button, true); form.setAttribute('aria-busy', 'true');
  say(feedback, 'Sending ' + data.transportId + ' for approval…');
  try {
    const record = await api('/api/requests', data);
    form.elements.reason.value = ''; form.elements.runAt.value = ''; form.elements.force.checked = false; $('#request-later').open = false;
    say(feedback, data.transportId + ' sent for approval. Follow it under My requests.', 'ok');
    await refresh();
    document.getElementById('request-' + record.id)?.classList.add('fresh');
  } catch (error) { say(feedback, error.message, 'error'); }
  finally { busyButton(button, false); form.removeAttribute('aria-busy'); }
});
$('#demo-sign-in').addEventListener('submit', async event => {
  event.preventDefault();
  const signInForm = event.currentTarget;
  const button = sendButton(signInForm);
  if (button.disabled) return;
  button.disabled = true;
  notice('Signing in…', false, button);
  try {
    await api('/auth/local', Object.fromEntries(new FormData(signInForm)));
    signInForm.reset();
    message.hidden = true;
    await initialize();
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
for (const button of document.querySelectorAll('nav button')) button.addEventListener('click', () => { if (button.id !== 'show-work') decided.clear(); justCompleted = false; put($('#setup-lock-status'), ''); });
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
// Import now (administrators): an in-page confirmation names the transports and the target; the server imports
// exactly that list or refuses if what is due changed meanwhile.
$('#worker').addEventListener('click', () => {
  const due = state?.importPlan?.importNow || [];
  if (!due.length) { say($('#worker-status'), 'Nothing approved is due right now.'); return; }
  const list = $('#import-confirm-list');
  list.replaceChildren(...due.map(item => {
    const row = node('div', null, 'confirm-row'), yes = node('button', 'Import into ' + item.target);
    yes.type = 'button';
    row.append(node('p', item.confirmText), yes);
    yes.addEventListener('click', async () => {
      if (yes.disabled) return;
      for (const button of list.querySelectorAll('button')) busyButton(button, true);
      yes.setAttribute('aria-busy', 'true');
      say($('#worker-status'), 'Importing ' + item.transportIds.join(', ') + ' into ' + item.target + '…');
      try {
        const result = await api('/api/import-now', {confirm: {target: item.target, requestIds: item.requestIds, transportIds: item.transportIds}});
        show($('#import-confirm'), false);
        say($('#worker-status'), result.output.trim(), result.code !== 0 ? 'error' : 'ok');
        await refresh();
      } catch (error) { say($('#worker-status'), error.message, 'error'); }
      finally { for (const button of list.querySelectorAll('button')) busyButton(button, false); }
    });
    return row;
  }));
  show($('#worker'), false); show($('#import-confirm'), true); say($('#worker-status'), '');
});
$('#import-cancel').addEventListener('click', () => { show($('#import-confirm'), false); say($('#worker-status'), 'Nothing was imported.'); paintPlan(); });
// Change password (local accounts): a small card above the current screen; after the change TD signs out and the
// person signs in with the new password.
function openPasswordChange(close = false) {
  const view = $('#password-view'), passwordForm = $('#password-form');
  if (close) { passwordForm.reset(); say($('#password-status'), ''); show(view, false); return; }
  show(view, true); view.scrollIntoView({block: 'nearest'}); passwordForm.elements.currentPassword.focus({preventScroll: true});
}
$('#password-cancel').addEventListener('click', () => openPasswordChange(true));
for (const button of document.querySelectorAll('nav button')) button.addEventListener('click', () => openPasswordChange(true));
$('#password-form').addEventListener('submit', async event => {
  event.preventDefault();
  const passwordForm = event.currentTarget, button = $('#password-save'), status = $('#password-status'), fields = passwordForm.elements;
  if (button.disabled) return;
  if (fields.password.value !== fields.confirmPassword.value) { say(status, 'The new password and its confirmation differ. Type the same new password twice.', 'error'); fields.confirmPassword.focus(); return; }
  busyButton(button, true); say(status, 'Changing your password…');
  try {
    await api('/auth/password', Object.fromEntries(new FormData(passwordForm)));
    passwordForm.reset();
    say(status, 'Password changed. Sign in with your new password.', 'ok');
    try { sessionStorage.setItem('td-sign-out-result', 'password'); } catch {}
    location.reload();
  } catch (error) { say(status, error.message, 'error'); }
  finally { busyButton(button, false); }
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
for (const [formId, endpoint, pending, success] of [
  ['#activation-form', '/api/license/activate', 'Activating installation…', () => session.bootstrapRequired ? 'Installation activated successfully. Create your first administrator below.' : 'Installation activated successfully. Sign in with your existing account.'],
  ['#bootstrap-form', '/auth/bootstrap', 'Creating administrator…', 'Administrator created successfully. Continue with configuration or sign in if prompted.']
]) {
  $(formId).addEventListener('submit', async event => {
    event.preventDefault();
    // currentTarget is cleared by the browser after the synchronous handler returns.
    const currentForm = event.currentTarget;
    const button = sendButton(currentForm);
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
    busy(sendButton(form), $('#sso-status'), 'Saving and testing company sign-in…', async () => {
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
    }));
    return {enter: runChecks, paint: () => {
      if (setup.startupRunning) { say($('#checks-status'), 'TD is checking SAP and email after a restart. Wait a moment.'); return; }
      if (setup.restartPending) { $('#proof').hidden = true; $('#setup-start').hidden = true; say($('#checks-status'), setup.lockReason, 'error'); return; }
      paintChecks(); paintProof(); paintStart(); }};
  })();

  const fill = [fillSap, fillPeople, fillMail, () => finish.paint()];
  return {render, reload: async () => { await loadDetails(); fill[shown]?.(); }};
})();
