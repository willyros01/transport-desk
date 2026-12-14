'use strict';

const byId = id => document.getElementById(id);
const ticket = location.hash.slice(1);
const status = byId('status'), form = byId('review'), send = byId('send');
const selections = [];

async function api(submit, decisions) {
  const response = await fetch('/api/batch-review' + (submit ? '/submit' : ''), {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ticket, decisions})
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Transport Desk could not complete the review.');
  return data;
}
function report(message, failed = false) {
  status.classList.toggle('error', failed);
  status.textContent = message;
}
function refresh() {
  const ready = selections.filter(row => row.verb && (row.verb !== 'REJECT' || row.reason.value.trim())).length;
  byId('ready').textContent = ready + ' of ' + selections.length + ' decisions ready';
  send.disabled = ready !== selections.length || !ready;
}
function appendRow(item) {
  const row = document.createElement('fieldset'), title = document.createElement('legend');
  title.textContent = item.label;
  const contents = document.createElement('div');
  contents.className = 'row';
  const description = document.createElement('div');
  description.textContent = [item.description, item.route].filter(Boolean).join(' · ');
  const choices = document.createElement('div');
  choices.className = 'choices';
  const field = document.createElement('label');
  field.textContent = 'Rejection reason';
  field.hidden = true;
  const reason = document.createElement('input');
  reason.maxLength = 500;
  reason.addEventListener('input', refresh);
  field.append(reason);
  const selection = {label:item.label, verb:'', reason};
  selections.push(selection);
  for (const [verb, label] of [['APPROVE','Approve'], ['REJECT','Reject']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset.choice = verb;
    button.setAttribute('aria-pressed','false');
    button.addEventListener('click', () => {
      selection.verb = verb;
      for (const item of choices.children) item.setAttribute('aria-pressed', String(item === button));
      field.hidden = verb !== 'REJECT';
      if (!field.hidden) reason.focus();
      refresh();
    });
    choices.append(button);
  }
  contents.append(description, choices);
  row.append(title, contents, field);
  byId('rows').append(row);
}
function showResults(results) {
  form.hidden = true;
  const rejected = results.filter(item => item.decision === 'Rejected').length;
  report((results.length - rejected) + ' approved · ' + rejected + ' rejected. Decisions recorded.');
  byId('title').textContent = 'Batch decisions recorded';
  const list = byId('results');
  list.replaceChildren(...results.map(item => {
    const element = document.createElement('li');
    element.textContent = item.label + ' — ' + item.decision + (item.reason ? ' · ' + item.reason : '');
    return element;
  }));
  list.hidden = false;
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;
  const decisions = selections.map(({label,verb,reason}) => ({label, verb, reason:verb === 'REJECT' ? reason.value.trim() : ''}));
  for (const control of form.elements) control.disabled = true;
  report('Sending decisions…');
  try {
    showResults((await api(true, decisions)).results);
  } catch (error) {
    report(error.message, true);
    for (const control of form.elements) control.disabled = false;
    refresh();
  }
});
api(false).then(data => {
  if (data.results) return showResults(data.results);
  byId('title').textContent = 'Review ' + data.items.length + ' transports';
  byId('requester').textContent = 'Requested by ' + data.requester;
  for (const item of data.items) appendRow(item);
  report('');
  form.hidden = false;
  refresh();
}).catch(error => report(error.message, true));
