'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {storeRoot} = require('./model.cjs');

function lockServer() {
  fs.mkdirSync(storeRoot, {recursive: true, mode: 0o700});
  const lock = path.join(storeRoot, 'server.lock');
  try { fs.mkdirSync(lock, {mode: 0o700}); }
  catch (failure) {
    if (failure.code !== 'EEXIST') throw failure;
    let pid;
    try { pid = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'))).pid; }
    catch { throw new Error('The data folder has an incomplete server lock. Verify the old server stopped before removing server.lock.'); }
    try { process.kill(pid, 0); throw new Error('Transport Desk is already using this data folder.'); }
    catch (check) {
      if (check.code !== 'ESRCH') throw check;
      fs.rmSync(lock, {recursive: true});
      fs.mkdirSync(lock, {mode: 0o700});
    }
  }
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({pid: process.pid}), {mode: 0o600});
  process.on('exit', () => fs.rmSync(lock, {recursive: true, force: true}));
}
module.exports = {lockServer};
