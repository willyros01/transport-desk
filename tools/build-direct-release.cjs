'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {archive,customerExclude}=require('../td-owner-tools/archive.cjs');
const source=path.resolve(__dirname,'../td-client-server'),out=path.resolve(process.argv[2]||'deliverables');
const guide=path.join(out,'TD-Installation-Guide-0.4.2.pdf');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'td-direct-release-'));
const version='0.4.2';
const excludes=f=>customerExclude(f)||f.split('/').some(part=>['__pycache__','.venv','keycloak'].includes(part))||f.endsWith('.java');
function copy(from,to,base=from){fs.cpSync(from,to,{recursive:true,filter:f=>!excludes(path.relative(base,f).split(path.sep).join('/'))});}
try{
 for(const component of ['server','client','simulator','owner']){
  const cap=component[0].toUpperCase()+component.slice(1),name='TD-'+cap,stage=path.join(temp,name);fs.mkdirSync(stage);
  if(component==='server'||component==='client'){
   const keep=['shared',component,'setup.cjs','run.cjs','bootstrap-node.sh','bootstrap-node.ps1','Start-'+cap+'.txt','Start-'+cap+'.ps1','README.txt','DIRECT-RFC-STATUS.md',...(component==='server'?['install-service.cjs','service-manager.cjs','windows-service.ps1','Install-Service.txt','Install-Service.ps1','Uninstall-Server.txt','Uninstall-Server.ps1','uninstall-server.cjs']:[])];
   for(const item of keep)copy(path.join(source,item),path.join(stage,item),source);
   fs.writeFileSync(path.join(stage,'COMPONENT'),component+'\n');
  }else if(component==='simulator'){
   for(const it of ['peer.py','start_lab.py','Start-Simulator.txt','Start-Simulator.ps1','README.md'])copy(path.join(source,'simulator/native',it),path.join(stage,it));
   copy(path.join(source,'server/rfc-wheels'),path.join(stage,'rfc-wheels'));
  }else{
   for(const it of ['issuer.cjs','archive.cjs'])copy(path.join(source,'../td-owner-tools',it),path.join(stage,it));
   fs.writeFileSync(path.join(stage,'README.txt'),'Use Node 24: node issuer.cjs. Never distribute the private authority. See the installation guide.\n');
  }
  fs.copyFileSync(guide,path.join(stage,path.basename(guide)));
  console.log(archive(stage,path.join(out,name+'-'+version+'.zip'),{name}));
 }
}finally{fs.rmSync(temp,{recursive:true,force:true});}
