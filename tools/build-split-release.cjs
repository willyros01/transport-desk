'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.resolve(__dirname,'..'),source=path.join(root,'td-client-server'),out=path.join(root,'deliverables');
const {archive,customerExclude}=require(path.join(root,'td-owner-tools/archive.cjs'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'td-split-'));
try {
 for(const component of ['server','client']){
  const cap=component==='server'?'Server':'Client', name='TD-'+cap, stage=path.join(temp,name);fs.mkdirSync(stage);
  const keep=new Set(['shared',component,'setup.cjs','run.cjs','bootstrap-node.sh','bootstrap-node.ps1','Start-'+cap+'.txt','Start-'+cap+'.ps1','README.txt',...(component==='server'?['sap','simulator','install-service.cjs','service-manager.cjs','windows-service.ps1','Install-Service.txt','Install-Service.ps1','Uninstall-Server.txt','Uninstall-Server.ps1','uninstall-server.cjs']:[])]);
  for(const entry of keep)fs.cpSync(path.join(source,entry),path.join(stage,entry),{recursive:true,filter:f=>!customerExclude(path.relative(source,f).split(path.sep).join('/'))});
  fs.writeFileSync(path.join(stage,'COMPONENT'),component+'\n');
  fs.writeFileSync(path.join(stage,'README.txt'),'Transport Desk 0.3.2 — '+cap+' only\nRead TD-Complete-Installation-Guide-0.3.2.pdf. Start the server first.\nMac/Linux: bash Start-'+cap+'.txt\nWindows: powershell -File Start-'+cap+'.ps1\n');
  fs.copyFileSync(path.join(source,'docs/TD-Complete-Installation-Guide-0.3.2.pdf'),path.join(stage,'TD-Complete-Installation-Guide-0.3.2.pdf'));
  const result=archive(stage,path.join(out,name+'-0.3.2.zip'),{name}); console.log(result);
 }
}finally{fs.rmSync(temp,{recursive:true,force:true});}
