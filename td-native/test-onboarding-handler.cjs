// Regression test for one tap = one action: the busy() helper every button uses ignores a second tap while the
// first runs, disables and re-enables the button, keeps the message next to it, and the first-start handler reads
// its form before the first await (the browser clears event.currentTarget after the handler returns).
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync('TD-Client/client/app.js', 'utf8');
const start = source.indexOf('async function busy('), end = source.indexOf('// Keeps one element per key', start);
assert(start >= 0 && end > start, 'busy() is in app.js');
const handler = source.slice(source.indexOf("$('#first-start-form').addEventListener('submit'"), source.indexOf("$('#local-sign-in').addEventListener"));
assert(/event\.preventDefault\(\);\s*const form = event\.currentTarget;/.test(handler), 'the first-start handler keeps its form before any await');
(async () => {
  const said = [];
  const context = {say: (element, text, kind = '') => { element.text = text; element.kind = kind; said.push(text); }};
  vm.runInNewContext(source.slice(start, end) + ';this.busy = busy;', context);
  const attributes = new Map();
  const button = {disabled: false, getAttribute: name => attributes.get(name) ?? null, setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name)};
  const status = {};
  let calls = 0, release;
  const first = context.busy(button, status, 'Working…', () => { calls++; return new Promise(resolve => { release = resolve; }); });
  assert(button.disabled && status.text === 'Working…', 'busy while the task runs, with a message next to the button');
  await context.busy(button, status, 'Working…', async () => { calls++; });
  assert.equal(calls, 1, 'a second tap while working does nothing');
  release(); await first;
  assert(!button.disabled && button.getAttribute('aria-busy') === null, 'the button works again afterwards');
  await context.busy(button, status, 'Working…', async () => { throw Error('Enter your SAP login name.'); });
  assert.equal(status.text, 'Enter your SAP login name.'); assert.equal(status.kind, 'error');
  assert(!button.disabled, 'a failure leaves the button ready');
  console.log('PASS onboarding handler: one tap one action, busy and re-enabled button, message next to it, form kept before await');
})().catch(error => { console.error(error); process.exit(1); });
