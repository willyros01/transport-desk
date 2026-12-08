'use strict';
// Small dependency-free ZIP writer for owner-prepared distributions. No private store is included.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const table=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc(bytes){let n=0xffffffff;for(const b of bytes)n=table[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
function archive(folder,destination,{name='TD-Client-Server',exclude=()=>false}={}){
 folder=fs.realpathSync(folder);destination=path.resolve(destination);
 if(destination===folder||!path.relative(folder,destination).startsWith('..'))throw new Error('Save the ZIP outside the product folder.');
 const records=[];
 function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(dir,entry.name),relative=path.relative(folder,file).split(path.sep).join('/');if(exclude(relative))continue;if(entry.isSymbolicLink())throw new Error('Distribution contains a symbolic link: '+relative);if(entry.isDirectory())walk(file);else if(entry.isFile())records.push({file,relative});}}
 walk(folder);if(records.length>65535)throw new Error('Archive is too large for this ZIP format.');
 const local=[],central=[];let offset=0;
 for(const item of records){const bytes=fs.readFileSync(item.file),packed=zlib.deflateRawSync(bytes),filename=Buffer.from(name+'/'+item.relative),sum=crc(bytes);if(bytes.length>0xffffffff)throw new Error('File exceeds archive limit.');
  const head=Buffer.alloc(30);head.writeUInt32LE(0x04034b50);head.writeUInt16LE(20,4);head.writeUInt16LE(0x800,6);head.writeUInt16LE(8,8);head.writeUInt16LE(33,12);head.writeUInt32LE(sum,14);head.writeUInt32LE(packed.length,18);head.writeUInt32LE(bytes.length,22);head.writeUInt16LE(filename.length,26);
  const tail=Buffer.alloc(46);tail.writeUInt32LE(0x02014b50);tail.writeUInt16LE(0x314,4);tail.writeUInt16LE(20,6);tail.writeUInt16LE(0x800,8);tail.writeUInt16LE(8,10);tail.writeUInt16LE(33,14);tail.writeUInt32LE(sum,16);tail.writeUInt32LE(packed.length,20);tail.writeUInt32LE(bytes.length,24);tail.writeUInt16LE(filename.length,28);const executable=(fs.statSync(item.file).mode&0o111)!==0;tail.writeUInt32LE(((0o100000|(executable?0o755:0o644))<<16)>>>0,38);tail.writeUInt32LE(offset,42);
  local.push(head,filename,packed);central.push(tail,filename);offset+=head.length+filename.length+packed.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(records.length,8);end.writeUInt16LE(records.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 fs.mkdirSync(path.dirname(destination),{recursive:true});const temporary=destination+'.tmp';fs.writeFileSync(temporary,Buffer.concat([...local,directory,end]),{mode:0o644});fs.renameSync(temporary,destination);fs.chmodSync(destination,0o644);return {file:destination,count:records.length};
}
function customerExclude(relative){return relative.split('/').some(part=>['.git','.bin','tests','data','tls','processes'].includes(part))||/(^|\/)(?:runtime\.json|\.env(?:\..*)?|.*\.(?:log|pem|key|p12|pfx))$/.test(relative);}
module.exports={archive,customerExclude};
