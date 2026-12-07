'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),tls=require('node:tls');
const {randomBytes}=require('node:crypto');
const root=()=>path.resolve(process.env.TD_SIM_ROOT||path.join(os.homedir(),'.transportdesk-simulator'));
function write(file,value){require('../shared/files.cjs').writeJSON(file,value);}
function read(file){return JSON.parse(fs.readFileSync(file,'utf8'));}
function domain(){return read(path.join(root(),'domain.json'));}
function stateFile(sid){if(!/^[A-Z][A-Z0-9]{2}$/.test(sid))throw new Error('Use a three-character SID.');return path.join(root(),sid,'state.json');}
function rpc(sid,operation,parameters={},timeout=5000){
 const config=domain(),system=config.systems[sid];
 if(!system)return Promise.reject(new Error('Simulator system '+sid+' is not configured.'));
 return new Promise((resolve,reject)=>{
  const socket=tls.connect({host:'127.0.0.1',port:system.port,ca:fs.readFileSync(path.join(root(),'tls/root.crt')),servername:'localhost',rejectUnauthorized:true},()=>{
   socket.write(JSON.stringify({...parameters,operation,token:config.token})+'\n');
  });let data='';socket.setEncoding('utf8');socket.setTimeout(timeout,()=>socket.destroy(new Error('Simulator '+sid+' timed out.')));
  socket.on('error',reject);socket.on('data',part=>{data+=part;if(data.length>2*1024*1024)return socket.destroy(new Error('Simulator frame too large.'));
   const end=data.indexOf('\n');if(end>=0){socket.end();try{const reply=JSON.parse(data.slice(0,end));if(reply.error)reject(Object.assign(new Error(reply.error.message),{code:reply.error.code}));else resolve(reply);}catch(e){reject(e);}}});
  socket.on('end',()=>{if(!data.includes('\n'))reject(new Error('Simulator closed without a response.'));});
 });
}
module.exports={root,write,read,domain,stateFile,rpc};
