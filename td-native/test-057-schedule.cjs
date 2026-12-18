'use strict';
// TD 0.5.7.1 import schedule: a scheduled run is never skipped. A run noticed late still runs, and TD knows the last
// scheduled run before now, so approved transports that waited past it (TD Server stopped, computer asleep) are
// imported as soon as TD is back. Stops at the first failure. Run from td-native: node test-057-schedule.cjs
const fs = require('node:fs'), assert = require('node:assert/strict'), path = require('node:path'), os = require('node:os');
const schedule = require('./TD-Server/server/schedule.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'td-schedule-'));
const model = {storeRoot: root, read: file => JSON.parse(fs.readFileSync(file)), write: (file, value) => fs.writeFileSync(file, JSON.stringify(value)), error: (status, message) => Object.assign(Error(message), {status})};
try {
  let now = +new Date(2026, 11, 17, 9, 0);
  const plan = schedule.create(model, 10000, () => now), actor = {id: 'mover'};
  plan.save({...plan.status(), mode: 'times', times: ['18:30'], days: [0, 1, 2, 3, 4, 5, 6], date: ''}, actor);
  assert.equal(new Date(plan.upcoming).getHours(), 18);
  // The computer was asleep at 18:30 and TD noticed the run only at 18:42: it still runs.
  now = +new Date(2026, 11, 17, 18, 42);
  assert(plan.due(), 'a run noticed 12 minutes late still runs');
  plan.advance();
  assert.equal(new Date(plan.upcoming).getDate(), 18, 'then the next run is tomorrow');
  console.log('PASS a scheduled run that TD notices late (computer asleep, TD busy) still runs; it is never skipped');
  // TD Server was stopped on 17 and 18 December: on start the last scheduled run before now is known.
  now = +new Date(2026, 11, 19, 9, 15);
  const restarted = schedule.create(model, 10000, () => now);
  assert.equal(new Date(restarted.upcoming).getDate(), 19, 'next run today at 18:30');
  const previous = new Date(restarted.previous());
  assert.deepEqual([previous.getDate(), previous.getHours(), previous.getMinutes()], [18, 18, 30], 'the last scheduled run before now was 18 December 18:30');
  console.log('PASS after TD Server was stopped, TD knows the last scheduled run it missed, so overdue approved transports are imported at once');
  // "As soon as approved" and a disabled schedule have no missed runs.
  restarted.save({...restarted.status(), mode: 'legacy'}, actor);
  assert.equal(restarted.previous(), null);
  restarted.save({...restarted.status(), mode: 'times', times: ['18:30'], enabled: false}, actor);
  assert.equal(restarted.previous(), null);
  console.log('PASS "as soon as approved" and a switched-off schedule never make up runs');
} finally { fs.rmSync(root, {recursive: true, force: true}); }
