'use strict';
// The worker owns its Python environment; no system package or global pip changes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const requirements=path.join(__dirname,'rfc-requirements.txt');
const wheelLock=path.join(__dirname,'rfc-wheels','requirements.txt');
const digest=createHash('sha256').update(fs.readFileSync(requirements)).update(fs.existsSync(wheelLock)?fs.readFileSync(wheelLock):'online').digest('hex');
function root(){return path.resolve(process.env.TD_RUNTIME_DIR||path.join(os.homedir(),process.platform==='darwin'?'Library/Application Support/TransportDesk-CS':'.transportdesk-cs'));}
function executable(dir){return path.join(dir,process.platform==='win32'?'Scripts/python.exe':'bin/python');}
function validate(python){
 const out=execFileSync(python,['-c','import sys, saprfclib; assert sys.version_info >= (3,12); import saprfclib.connection; print(sys.executable)'],{encoding:'utf8',timeout:15000});
 return path.resolve(out.trim());
}
function ensure(){
 if(process.env.TD_PYTHON)return validate(process.env.TD_PYTHON);
 const dir=path.join(root(),'rfc-runtime-'+digest.slice(0,12)),python=executable(dir);
 if(fs.existsSync(python)){try{return validate(python);}catch{}}
 fs.mkdirSync(root(),{recursive:true,mode:0o700});
 let base=null;
 const candidates=process.platform==='win32'?[['py',['-3.12']],['python',[]]]:[['python3.12',[]],['python3',[]],['python',[]]];
 for(const [cmd,args] of candidates){try{execFileSync(cmd,[...args,'-c','import sys; assert sys.version_info >= (3,12)'],{stdio:'ignore',timeout:10000});base=[cmd,args];break;}catch{}}
 if(!base)throw Error('Python 3.12 or later is required on the TD server. Install the approved Python runtime, then rerun Start Server.');
 execFileSync(base[0],[...base[1],'-m','venv',dir],{stdio:'inherit',timeout:120000});
 const wheels=path.join(__dirname,'rfc-wheels');
 if(fs.existsSync(path.join(wheels,'requirements.txt'))){
  execFileSync(python,['-m','pip','install','--no-index','--find-links',wheels,'--require-hashes','-r',path.join(wheels,'requirements.txt')],{stdio:'inherit',timeout:180000});
 }else{
  execFileSync(python,['-m','pip','install','-r',requirements],{stdio:'inherit',timeout:240000});
 }
 return validate(python);
}
module.exports={ensure,validate,root};
if(require.main===module){try{console.log('RFC runtime ready: '+ensure());}catch(e){console.error(e.message);process.exitCode=1;}}
