'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
function syncDirectory(directory){
 if(process.platform==='win32')return;
 let descriptor;try{descriptor=fs.openSync(directory,'r');fs.fsyncSync(descriptor);}catch(error){if(!['EINVAL','ENOTSUP','EBADF'].includes(error.code))throw error;}finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
}
function writeAtomic(file,content){
 const temporary=file+'.'+randomUUID()+'.tmp';let descriptor;
 try{
  descriptor=fs.openSync(temporary,'wx',0o600);fs.writeFileSync(descriptor,content);fs.fsyncSync(descriptor);fs.closeSync(descriptor);descriptor=undefined;
  fs.renameSync(temporary,file);syncDirectory(path.dirname(file));
 }finally{if(descriptor!==undefined)fs.closeSync(descriptor);fs.rmSync(temporary,{force:true});}
}
function writeJSON(file,value){writeAtomic(file,JSON.stringify(value,null,2)+'\n');}
module.exports={writeAtomic,writeJSON,syncDirectory};
