'use strict';
// SAP landscapes (0.5.7): TD moves transports in one or more landscapes, each with its own type, systems, routes,
// import queues, connection and people. The landscape list (names and types, no secrets) is kept in landscapes.json;
// each landscape's connection is in the vault (the first landscape keeps the 0.5.6.5 slot "sapConnection", every
// other landscape uses "landscapeConnections[<id>]"). How TD talks to a landscape is decided by its type's
// transport connector (connectors/index.cjs).
//
// Upgrade from 0.5.6.5: the first time 0.5.7 starts on a 0.5.6.5 data folder, the existing landscape becomes the
// first landscape "ERP" of type "ERP (R/3 / S/4HANA)". The old state files are copied to a backup folder first and
// every write is atomic. Nothing else changes, so the setup stays confirmed and operations do not pause.
const fs = require('node:fs');
const path = require('node:path');
const {writeJSON} = require('../shared/files.cjs');

const storeRoot = path.resolve(process.env.TRANSPORT_DESK_REQUEST_DIR || path.join(__dirname, 'data'));
const file = path.join(storeRoot, 'landscapes.json');
const FIRST = {id: 'erp', name: 'ERP', type: 'erp'};
const fail = (status, message) => Object.assign(new Error(message), {status});

function types() { return require('./connectors/index.cjs').types(); }
function typeLabel(type) { return types().find(item => item.id === type)?.label || type; }

// Before the first 0.5.7 write: copy the 0.5.6.5 state files once, so the old version's data is always kept.
function backup() {
  const target = path.join(storeRoot, 'backup-before-0.5.7');
  if (fs.existsSync(target)) return;
  const files = ['dummy-tms.json', 'access.json', 'commissioning.json', 'schedule.json'].filter(name => fs.existsSync(path.join(storeRoot, name)));
  if (!files.length) return;
  fs.mkdirSync(target, {recursive: true, mode: 0o700});
  for (const name of files) fs.copyFileSync(path.join(storeRoot, name), path.join(target, name));
}

let cache = null;
function load() {
  if (cache) return cache;
  if (fs.existsSync(file)) cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  else {
    // A new installation or a 0.5.6.5 data folder: one landscape, as before.
    cache = {schema: 1, landscapes: [{...FIRST, createdAt: new Date().toISOString(), createdBy: 'upgrade'}]};
    if (fs.existsSync(storeRoot)) {
      try { backup(); writeJSON(file, cache); } catch (failure) { console.error('Landscape list could not be saved:', failure.message); }
    }
  }
  return cache;
}
function save(value) { fs.mkdirSync(storeRoot, {recursive: true, mode: 0o700}); writeJSON(file, value); cache = value; }

const list = () => load().landscapes.map(item => ({...item, typeLabel: typeLabel(item.type)}));
const first = () => list()[0];
const firstId = () => first().id;
function get(id) {
  const found = list().find(item => item.id === (id || firstId()));
  if (!found) throw fail(404, 'That landscape no longer exists.');
  return found;
}
const isFirst = id => !id || id === firstId();
// The 0.5.6.5 default (one landscape "ERP" of type ERP) is left out of the setup fingerprint, so an upgrade
// keeps the confirmed setup; any other landscape list is a setup decision.
function isDefault() { const all = load().landscapes; return all.length === 1 && all[0].name === FIRST.name && all[0].type === FIRST.type; }
function decisions() { return isDefault() ? null : load().landscapes.map(({id, name, type}) => ({id, name, type})); }

function slug(name) { return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'landscape'; }
function add({name, type}, actor) {
  if (!actor?.admin) throw fail(403, 'Administrator access required.');
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean || clean.length > 20 || /[\x00-\x1f<>]/.test(clean)) throw fail(400, 'Enter a short landscape name, for example BW (up to 20 characters).');
  if (!types().some(item => item.id === type && item.available !== false)) throw fail(400, 'Choose the type of SAP system.');
  const state = load();
  if (state.landscapes.some(item => item.name.toLowerCase() === clean.toLowerCase())) throw fail(409, 'A landscape named ' + clean + ' already exists.');
  if (state.landscapes.length >= 20) throw fail(409, 'TD supports up to 20 landscapes.');
  let id = slug(clean);
  for (let n = 2; state.landscapes.some(item => item.id === id); n++) id = slug(clean) + '-' + n;
  const record = {id, name: clean, type, createdAt: new Date().toISOString(), createdBy: actor.id};
  save({...state, landscapes: [...state.landscapes, record]});
  return record;
}
function rename(id, {name, type}, actor) {
  if (!actor?.admin) throw fail(403, 'Administrator access required.');
  const state = load(), record = state.landscapes.find(item => item.id === id);
  if (!record) throw fail(404, 'That landscape no longer exists.');
  const clean = typeof name === 'string' ? name.trim() : record.name;
  if (!clean || clean.length > 20 || /[\x00-\x1f<>]/.test(clean)) throw fail(400, 'Enter a short landscape name (up to 20 characters).');
  if (state.landscapes.some(item => item.id !== id && item.name.toLowerCase() === clean.toLowerCase())) throw fail(409, 'A landscape named ' + clean + ' already exists.');
  if (type !== undefined && !types().some(item => item.id === type)) throw fail(400, 'Choose the type of SAP system.');
  Object.assign(record, {name: clean, ...(type !== undefined ? {type} : {})});
  save(state);
  return record;
}
function remove(id, actor) {
  if (!actor?.admin) throw fail(403, 'Administrator access required.');
  const state = load();
  if (isFirst(id)) throw fail(409, 'The first landscape cannot be removed. Change its connection instead.');
  if (!state.landscapes.some(item => item.id === id)) throw fail(404, 'That landscape no longer exists.');
  save({...state, landscapes: state.landscapes.filter(item => item.id !== id)});
}
// Short name used on screens and in emails: only when more than one landscape exists ("ERP · QAS").
const several = () => load().landscapes.length > 1;
function nameOf(id) { return list().find(item => item.id === id)?.name || ''; }

module.exports = {types, typeLabel, list, first, firstId, get, isFirst, isDefault, decisions, add, rename, remove, several, nameOf,
  reload: () => { cache = null; return load(); }, file};
