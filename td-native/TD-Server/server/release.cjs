'use strict';
/**
 * release.cjs — "Allow release in TD" (0.5.7).
 *
 * An operations setting in Setup > More settings: OFF by default and after an upgrade, never part of the setup
 * fingerprint (so it never pauses operations). ABAP landscapes only (TD's SAP connection is an ABAP RFC connection).
 * When on, a requester sees their own not-yet-released transports and may release one:
 *   - only the transport's owner (E070 AS4USER = the person's mapped SAP user) may release it, checked here;
 *   - TD first releases the person's OWN open tasks of that request; a task owned by someone else stops
 *     everything before anything is released, with a plain message naming the task and its owner;
 *   - then the request, through rfc_catalog.release() (BAPI_CTREQUEST_RELEASE, E070 re-read afterwards).
 * Every release attempt is recorded (who pressed it, when, the SAP result) for history and Reports.
 */
const path = require('node:path');
const {storeRoot, read, write, error} = require('./model.cjs');
const ownership = require('./ownership.cjs');

const settingsFile = path.join(storeRoot, 'release-settings.json');
const logFile = path.join(storeRoot, 'releases.json');
const MODIFIABLE = ['Modifiable', 'Protected'];
const ID = /^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}$/;

function settings() { try { return {allowed: read(settingsFile).allowed === true}; } catch { return {allowed: false}; } }
function save(input, actor) {
  if (typeof input.allowed !== 'boolean') throw error(400, 'Choose whether requesters may release in TD.');
  write(settingsFile, {allowed: input.allowed, changedBy: actor.id, changedAt: new Date().toISOString()});
  return settings();
}
function history() { try { return read(logFile); } catch { return []; } }
function remember(entry) { const rows = history(); rows.push(entry); write(logFile, rows.slice(-5000)); return entry; }
/** Latest release in TD per transport: Map(transportId -> entry). */
function latest() { return new Map(history().map(entry => [entry.transportId, entry])); }

const isRequester = user => Object.values(user.permissions || {}).some(values => values.includes('request'));
/** The person's own not-yet-released transports from the SAP catalog (E070 header rows, TRSTATUS D or L). */
function modifiableMine(user, catalog) {
  if (!settings().allowed || !isRequester(user) || !ownership.valid(ownership.normalize(user.sapUserId))) return [];
  const sapUser = ownership.normalize(user.sapUserId);
  return (catalog || []).filter(item => MODIFIABLE.includes(item.status) && ownership.normalize(item.owner) === sapUser)
    .map(item => ({transportId: item.id, description: item.description || '', status: item.status, type: item.type || ''}));
}

function createRelease({callDev, refreshBackend}) {
  const running = new Set();
  async function release(user, input) {
    if (!settings().allowed) throw error(403, 'Release in SAP as the transport owner. TD does not release transports.');
    const transportId = typeof input.transportId === 'string' ? input.transportId.trim().toUpperCase() : '';
    if (!ID.test(transportId)) throw error(400, 'Choose one of your transports.');
    if (!isRequester(user)) throw error(403, 'Only requesters release their own transports in TD.');
    const sapUser = ownership.normalize(user.sapUserId);
    if (!ownership.valid(sapUser)) throw error(403, 'Your account has no SAP user, so TD cannot release for you. Ask your administrator.');
    if (running.has(transportId)) throw error(409, transportId + ' is being released already.');
    running.add(transportId);
    const entry = {id: require('node:crypto').randomUUID(), transportId, actorId: user.id, actorName: user.name, sapUser, at: new Date().toISOString(), tasks: []};
    try {
      const {request} = await callDev('DETAIL', {transportId});
      // Only the owner (E070 AS4USER) may release; checked by TD Server, not only hidden on the screen.
      if (ownership.normalize(request.owner) !== sapUser) throw error(403, transportId + ' belongs to ' + (request.owner || 'another SAP user') + '. Only its owner may release it.');
      if (request.status === 'Released') throw error(409, transportId + ' is already released.');
      if (!MODIFIABLE.includes(request.status)) throw error(409, transportId + ' cannot be released now (SAP status: ' + request.status + ').');
      const open = request.tasks.filter(task => task.status !== 'Released');
      const foreign = open.find(task => ownership.normalize(task.owner) !== sapUser);
      if (foreign) throw error(409, 'Task ' + foreign.id + ' of ' + transportId + ' belongs to ' + (foreign.owner || 'another user') + ' and is not released. Ask ' +
        (foreign.owner || 'its owner') + ' to release it in SAP first. Nothing was released.');
      for (const task of open) {
        try { await callDev('RELEASE_TASK', {transportId, taskId: task.id}); entry.tasks.push(task.id); }
        catch (failure) {
          throw Object.assign(error(failure.status || 502, (entry.tasks.length ? 'Released task ' + entry.tasks.join(', ') + '. ' : '') + 'Task ' + task.id + ': ' + failure.message +
            ' The request ' + transportId + ' was not released.'), {sapError: failure.sapError});
        }
      }
      await callDev('RELEASE', {transportId});
      entry.result = 'Released';
      entry.text = 'Released ' + (entry.tasks.length ? 'your task' + (entry.tasks.length > 1 ? 's ' : ' ') + entry.tasks.join(', ') + ' and ' : '') + transportId + ' in SAP.';
    } catch (failure) {
      entry.result = 'Not released';
      entry.text = failure.message;
      remember(entry);
      throw failure;
    } finally { running.delete(transportId); }
    remember(entry);
    // The released transport joins the next system's import queue in SAP; refresh so it can be requested at once.
    try { await refreshBackend(true); } catch {}
    return entry;
  }
  return {release};
}
module.exports = {settings, save, history, latest, modifiableMine, createRelease};
