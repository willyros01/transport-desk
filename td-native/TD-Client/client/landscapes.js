'use strict';
// 0.5.7 SAP landscapes in the browser. Loaded after app.js and uses its helpers ($, node, put, show, say, api, busy).
// With one landscape nothing here shows, so one-landscape screens stay as they were.
//   Transports: landscape chips (only the landscapes the signed-in person belongs to) filter the queues and lists.
//   Setup "Connect to SAP": the list of landscapes, Add landscape, open one to set its connection and routes, remove.
//   People: the landscape of a new role; roles, approval channel and SAP user per landscape in Edit profile.
//   Schedule: the default schedule or a landscape's own schedule.

// ---- Transports: landscape chips --------------------------------------------------------------------------------
let landscapeChoice = (() => { try { return localStorage.getItem('td-landscape') || ''; } catch { return ''; } })();
function landscapeView(data) {
  const list = data.landscapes || [], chips = $('#landscape-chips');
  if (list.length < 2) { show(chips, false); return data; }
  if (landscapeChoice && !list.some(item => item.id === landscapeChoice)) landscapeChoice = '';
  const key = JSON.stringify(list.map(item => [item.id, item.name]));
  if (chips.dataset.key !== key) {
    chips.dataset.key = key;
    chips.replaceChildren(...[{id: '', name: 'All'}, ...list].map(item => {
      const chip = node('button', item.name, 'chip'); chip.type = 'button'; chip.dataset.landscape = item.id;
      chip.addEventListener('click', () => {
        landscapeChoice = item.id;
        try { localStorage.setItem('td-landscape', landscapeChoice); } catch {}
        refreshWork().catch(notice);
      });
      return chip;
    }));
  }
  for (const chip of chips.children) chip.setAttribute('aria-pressed', String(chip.dataset.landscape === landscapeChoice));
  show(chips, true);
  if (!landscapeChoice) return data;
  const mine = item => item.landscapeId === landscapeChoice, requests = data.requests.filter(mine), ids = new Set(requests.map(item => item.id));
  return {...data, requests, importQueues: data.importQueues.filter(mine), releasedMine: data.releasedMine.filter(mine),
    attempts: data.attempts.filter(item => ids.has(item.requestId)), attention: data.attention.filter(item => !item.landscapeId || mine(item))};
}

// ---- Setup: landscapes ------------------------------------------------------------------------------------------
let setupLandscape = '';
function paintSetupLandscapes(current) {
  if (!current?.landscapes) return;
  const card = $('#landscapes-card'), several = current.landscapes.length > 1;
  setupLandscape = current.landscapeId;
  put($('#landscapes-count'), String(current.landscapes.length));
  if (several && !card.dataset.opened) { card.open = true; card.dataset.opened = '1'; }
  const type = $('#add-landscape-form').elements.type;
  if (!type.options.length) type.append(...current.types.filter(item => item.available !== false).map(item => new Option(item.label, item.id)));
  const key = JSON.stringify([current.landscapes, current.landscapeId]);
  if ($('#landscape-rows').dataset.key === key) return;
  $('#landscape-rows').dataset.key = key;
  $('#landscape-rows').replaceChildren(...current.landscapes.map(item => {
    const row = node('div', null, 'row plain' + (item.id === current.landscapeId ? ' current' : '')), text = node('div');
    text.append(node('b', item.name), ' ', node('span', item.typeLabel, 'meta'),
      node('div', [item.systems.length ? item.systems.join(' → ') : 'No systems yet', item.production.length ? 'production ' + item.production.join(', ') : '',
        item.connected ? '✓ connected' : 'not connected yet'].filter(Boolean).join(' · '), 'meta'));
    const right = node('div', null, 'right');
    if (several && item.id !== current.landscapeId) {
      const open = node('button', 'Open', 'link'); open.type = 'button';
      open.addEventListener('click', () => openSetupLandscape(item.id));
      right.append(open);
    } else if (several) right.append(node('span', 'Shown below', 'meta'));
    if (!item.first) {
      const remove = node('button', 'Remove', 'link'); remove.type = 'button';
      remove.addEventListener('click', () => {
        if (!remove.dataset.confirm) { remove.dataset.confirm = '1'; put(remove, 'Confirm remove ' + item.name); return; }
        busy(remove, $('#landscapes-status'), 'Removing ' + item.name + '…', async () => {
          await api('/api/setup/landscapes/remove', {landscapeId: item.id});
          say($('#landscapes-status'), item.name + ' removed. Operations pause until you confirm the setup again.', 'ok');
          await openSetupLandscape('');
        });
      });
      right.append(remove);
    }
    row.append(text, right);
    return row;
  }));
  if (several && !current.landscapes.find(item => item.id === current.landscapeId)?.first)
    say($('#setup-sub'), current.landscapes.find(item => item.id === current.landscapeId).name + ': the RFC values of its first system (for example its development system).');
}
async function openSetupLandscape(id) {
  setupLandscape = id; details = null; reviewKey = ''; editingConnection = false;
  const f = sapForm.elements;
  for (const key of SAP_FIELDS) { f[key].value = ''; delete f[key].dataset.touched; }
  f.password.value = ''; delete f.password.dataset.touched; f.snc.checked = false; delete f.snc.dataset.touched;
  say($('#sap-status'), ''); say($('#routes-status'), '');
  await refreshSetup();
}
$('#add-landscape-form').addEventListener('submit', event => {
  event.preventDefault();
  const f = event.currentTarget.elements;
  busy($('#add-landscape-button'), $('#landscapes-status'), 'Adding…', async () => {
    const result = await api('/api/setup/landscapes', {name: f.name.value.trim(), type: f.type.value});
    f.name.value = '';
    say($('#landscapes-status'), 'Added. Enter its connection below. Operations pause until you confirm the setup again.', 'ok');
    await openSetupLandscape(result.added);
  });
});

// ---- People: roles per landscape --------------------------------------------------------------------------------
function paintAddLandscape(list) {
  const wrap = $('#add-landscape'), select = wrap.querySelector('select'), several = Boolean(list?.landscapes?.length > 1);
  show(wrap, several && $('#add-person').elements.role.value !== 'admin');
  if (!several) return;
  const key = JSON.stringify(list.landscapes.map(item => item.id));
  if (select.dataset.key !== key) { const value = select.value; select.dataset.key = key; select.replaceChildren(...list.landscapes.map(item => new Option(item.name, item.id))); if (list.landscapes.some(item => item.id === value)) select.value = value; }
}
function paintPersonLandscapes(person) {
  const form = $('#edit-person');
  let box = $('#edit-person-landscapes');
  if (!box) { box = node('div', null, 'landscape-roles'); box.id = 'edit-person-landscapes'; form.append(box); }
  if (!person.landscapes) { show(box, false); return; }
  show(box, true);
  const emailOnly = person.authType === 'email';
  box.replaceChildren(node('p', 'Roles per landscape', 'meta'), ...person.landscapes.map((item, index) => {
    const row = node('div', null, 'bar landscape-role'), name = node('b', item.name), checks = node('span', null, 'checks');
    for (const role of emailOnly ? ['Approver'] : ['Requester', 'Approver', 'Mover']) {
      const label = node('label', null, 'check'), input = node('input'); input.type = 'checkbox'; input.value = role; input.checked = item.roles.includes(role);
      label.append(input, node('span', role)); checks.append(label);
    }
    const channel = node('select'); channel.setAttribute('aria-label', 'Approves by in ' + item.name);
    channel.append(new Option('Email', 'email'), new Option('In TD', 'td')); channel.value = item.channel; show(channel, !emailOnly);
    const sap = node('input'); sap.placeholder = person.sapUserId || 'SAP user'; sap.value = item.ownSapUser ? item.sapUserId : ''; sap.setAttribute('aria-label', 'SAP user in ' + item.name);
    sap.maxLength = 12; sap.autocapitalize = 'characters'; show(sap, !emailOnly && index > 0);
    const save = node('button', 'Save', 'link'); save.type = 'button';
    const status = node('span', '', 'status');
    save.addEventListener('click', () => busy(save, status, 'Saving…', async () => {
      const roles = [...checks.querySelectorAll('input:checked')].map(input => input.value);
      const data = {id: person.id, landscapeId: item.landscapeId, roles, ...(emailOnly ? {} : {channel: channel.value}), ...(sap.hidden ? {} : {sapUserId: sap.value.trim()})};
      people = await api('/api/admin/people/landscape-roles', data);
      paintPeople();
      say(status, 'Saved.', 'ok');
      if (view === 'setup') await refreshSetupStatus().catch(() => {});
    }));
    row.append(name, checks, channel, sap, save, status);
    return row;
  }));
}

// ---- Schedule: default or one landscape's own schedule ----------------------------------------------------------
let scheduleAll = null;
function scheduleView(c) {
  scheduleAll = c;
  const list = c.landscapes || [];
  let picker = $('#schedule-landscape-row');
  if (list.length < 2) { if (picker) show(picker, false); return c; }
  if (!picker) {
    picker = node('div', null, 'schedule-landscape'); picker.id = 'schedule-landscape-row';
    const label = node('label', 'Landscape'), select = node('select'); select.id = 'schedule-landscape';
    label.append(select);
    const own = node('label', null, 'check'), box = node('input'); box.type = 'checkbox'; box.id = 'schedule-default';
    own.append(box, node('span', 'Use the default schedule'));
    picker.append(label, own);
    $('#schedule-form fieldset').prepend(picker);
    select.addEventListener('change', () => displaySchedule(scheduleAll));
    box.addEventListener('change', () => { $('#schedule-form fieldset').classList.toggle('uses-default', box.checked); });
  }
  show(picker, true);
  const select = $('#schedule-landscape'), chosen = select.value;
  select.replaceChildren(new Option('Default (all landscapes)', ''), ...list.slice(1).map(item => new Option(item.name + (item.override ? ' (own schedule)' : ' (default)'), item.landscapeId)));
  select.value = list.some(item => item.landscapeId === chosen) ? chosen : '';
  const item = list.find(entry => entry.landscapeId === select.value);
  show($('#schedule-default').closest('label'), Boolean(item));
  $('#schedule-default').checked = Boolean(item && !item.override);
  $('#schedule-form legend').textContent = item ? item.name : 'All targets';
  return item?.override ? {...item.schedule, landscapes: list} : {...c, ...(item ? {revision: 0} : {})};
}
function scheduleExtra() {
  const select = $('#schedule-landscape');
  if (!select || select.closest('[hidden]') || !select.value) return {};
  return {landscapeId: select.value, useDefault: $('#schedule-default').checked};
}

// ---- Setup: SAP BTP (Cloud Transport Management) landscape: service key, optional CA file, nodes in order ------
function paintBtpSetup(current) {
  const item = current?.landscapes?.find(entry => entry.id === current.landscapeId), btp = item?.type === 'btp', form = $('#btp-form');
  show(form, btp);
  if (!btp) return false;
  show(sapForm, false); show($('#sap-done'), false); show($('#route-review'), false);
  const c = current.connection || {};
  form.elements.serviceKey.placeholder = c.hasServiceKey ? 'Saved (paste a new key only to replace it)' : 'Paste the whole service key (JSON)';
  if (current.review?.nodes) paintBtpNodes(current.review.nodes, c);
  say($('#setup-sub'), item.name + ': paste the service key of SAP Cloud Transport Management, test it, then choose the nodes.');
  return true;
}
function paintBtpNodes(nodes, c) {
  show($('#btp-nodes'), true);
  const rows = $('#btp-node-rows'), key = JSON.stringify([nodes, c.nodes, c.production]);
  if (rows.dataset.key === key) return;
  rows.dataset.key = key;
  rows.replaceChildren(...nodes.map((node, index) => {
    const row = node_('label', null, 'row plain btp-node'), use = node_('input'), text = node_('div'), prod = node_('label', null, 'check'), box = node_('input');
    use.type = 'checkbox'; use.name = 'use'; use.value = node.name; use.checked = c.nodes?.length ? c.nodes.includes(node.name) : true;
    text.append(node_('b', node.name), ' ', node_('span', [node.description, 'forward mode ' + (node.forwardMode || '—')].filter(Boolean).join(' · '), 'meta'));
    box.type = 'checkbox'; box.name = 'production'; box.value = node.name; box.checked = c.production?.length ? c.production.includes(node.name) : index === nodes.length - 1 && index > 0;
    prod.append(box, node_('span', 'Production'));
    row.append(use, text, prod);
    return row;
  }));
}
const node_ = (...args) => node(...args);
$('#btp-form').addEventListener('submit', event => {
  event.preventDefault();
  const f = event.currentTarget.elements;
  busy($('#btp-test'), $('#btp-status'), 'Testing the service key…', async () => {
    const file = f.caFile.files[0], ca = file ? await file.text() : '';
    show($('#btp-diagnostics'),false);
    let result;
    try { result = await api('/api/setup/btp', {landscapeId: setupLandscape, ...(f.serviceKey.value.trim() ? {serviceKey: f.serviceKey.value.trim()} : {}), ...(ca ? {ca} : {})}); } catch (failure) { put($('#btp-error-detail'),failure.diagnostic || ('HTTP '+(failure.status || 'unknown')+' · '+failure.message)); show($('#btp-diagnostics'),true); throw failure; }
    f.serviceKey.value = ''; f.caFile.value = '';
    say($('#btp-status'), 'Connected to SAP Cloud Transport Management: ' + result.nodes.length + ' nodes found.', 'ok');
    paintBtpNodes(result.nodes, result.connection);
  });
});
$('#btp-save').addEventListener('click', event => busy(event.currentTarget, $('#btp-nodes-status'), 'Saving the nodes…', async () => {
  const chosen = name => [...$$('#btp-node-rows input[name=' + name + ']:checked')].map(input => input.value);
  await api('/api/setup/btp/routes', {landscapeId: setupLandscape, nodes: chosen('use'), production: chosen('production')});
  say($('#btp-nodes-status'), 'Nodes saved.', 'ok');
  await refreshSetup();
}));

$('#btp-error-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#btp-error-detail').textContent); say($('#btp-status'),'Details copied.','ok'); } catch { say($('#btp-status'),'Select and copy the visible details.','error'); } });
