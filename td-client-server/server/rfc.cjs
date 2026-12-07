'use strict';

const net = require('node:net');
const path = require('node:path');
const {timingSafeEqual} = require('node:crypto');

const marker = 'TRANSPORT_DESK_LAB';

function bad(code, message) {
  return Object.assign(new Error(message), {code});
}

function secureEqual(first, second) {
  if (typeof first !== 'string') return false;
  const a = Buffer.from(first);
  const b = Buffer.from(second);
  return a.length === b.length && timingSafeEqual(a, b);
}

function mockCall(call, password) {
  if (call.user !== 'Z_TD_RFC' || !secureEqual(call.password, password)) {
    throw bad('RFC_LOGON_FAILURE', 'Dummy DEV rejected the demo credentials.');
  }
  if (call.operation === 'PING') return {marker, entry: 'DEV'};
  if (call.operation !== 'IMPORT') throw bad('RFC_NOT_AUTHORIZED', 'Unknown lab operation.');
  if (!/^DEVK90010[123]$/.test(call.transportId) || !['QAS/200', 'PRD/300'].includes(call.target)) {
    throw bad('RFC_APPLICATION_FAILURE', 'Unknown lab transport or target.');
  }
  const code = call.target === 'PRD/300' ? 0 : {'DEVK900101': 0, 'DEVK900102': 4, 'DEVK900103': 8}[call.transportId];
  return {marker, code};
}

function readFrame(socket, onFrame, onError) {
  let data = '';
  socket.setEncoding('utf8');
  socket.setTimeout(5000, () => socket.destroy(bad('RFC_TIMEOUT', 'The RFC simulation timed out.')));
  socket.once('error', onError);
  socket.on('data', chunk => {
    data += chunk;
    if (data.length > 8192) return socket.destroy(bad('RFC_PROTOCOL_ERROR', 'RFC simulation message too large.'));
    const newline = data.indexOf('\n');
    if (newline >= 0) {
      socket.removeAllListeners('data');
      try { onFrame(JSON.parse(data.slice(0, newline))); }
      catch (error) { socket.destroy(error); }
    }
  });
}

async function startMock() {
  const password = process.env.TD_MOCK_RFC_EXPECTED_PASSWORD || 'local-demo';
  const credentials = {
    user: process.env.TD_MOCK_RFC_USER || 'Z_TD_RFC',
    password: process.env.TD_MOCK_RFC_PASSWORD ?? password
  };
  const server = net.createServer(socket => {
    readFrame(socket, call => {
      let result;
      try { result = mockCall(call, password); }
      catch (error) { result = {error: error.code, message: error.message}; }
      socket.end(JSON.stringify(result) + '\n');
    }, () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return ({operation, transportId, target}) => new Promise((resolve, reject) => {
    const socket = net.createConnection({host: '127.0.0.1', port: server.address().port}, () => {
      socket.write(JSON.stringify({...credentials, operation, transportId, target}) + '\n');
    });
    readFrame(socket, reply => {
      if (reply.error) reject(bad(reply.error, reply.message));
      else resolve(reply);
      socket.end();
    }, reject);
    socket.once('close', () => reject(bad('RFC_COMMUNICATION_FAILURE', 'Dummy DEV closed the connection.')));
  });
}


async function connect() {
  const backend = await connectSimulator();
  const {storeRoot,read}=require('./model.cjs');
  const mode=()=>{const file=path.join(storeRoot,'commissioning.json');return fsExists(file)&&read(file).settings.mode==='sap'?'sap':backend.mode;};
  function fsExists(file){return require('node:fs').existsSync(file);}
  return {get mode(){return mode();},async call(request){
    if(mode()!=='sap')return backend.call(request);
    return require('./sap-connection.cjs').call(request);
  }};
}

async function connectSimulator() {
  const mode = process.env.TD_RFC_MODE || 'pseudo';
  if (mode === 'pseudo') {
    const host = require('../simulator/common.cjs');
    return {mode, async call(request) {
      const entry = Object.values(host.domain().systems).find(system => system.role === 'DEV');
      if (!entry) throw bad('SIMULATOR_NOT_STARTED', 'Start a DEV pseudo-SAP instance with startsap DEV before discovery.');
      const {operation, ...parameters} = request;
      return host.rpc(entry.sid, operation, parameters);
    }};
  }
  if (mode !== 'mock') throw new Error('Use the pseudo backend. Legacy mock is retained only for engineering tests. Configure real SAP through the setup wizard.');
  const invoke = await startMock();
  return {
    mode,
    async call(request) {
      const result = await invoke(request);
      if (result.marker !== marker) throw bad('RFC_WRONG_SYSTEM', 'The configured system did not identify as the Transport Desk lab.');
      return result;
    }
  };
}

module.exports = {connect};
