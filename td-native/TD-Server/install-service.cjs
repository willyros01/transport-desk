'use strict';
const readline=require('node:readline/promises');
const {manage}=require('./service-manager.cjs');
(async()=>{
 const rl=readline.createInterface({input:process.stdin,output:process.stdout});
 try{
  console.log('Transport Desk unattended background installation. Native OS authorization may be required.');
  console.log('1. Server worker only\n2. Client hosting component only\n3. Both as independent services');
  const choice=await rl.question('Choose 1, 2 or 3: ');
  const components=choice==='1'?['server']:choice==='2'?['client']:choice==='3'?['server','client']:null;
  if(!components)throw new Error('Choose 1, 2 or 3. Nothing was installed.');
  console.log('Existing foreground components being replaced will be stopped. Private data and activation are retained.');
  if((await rl.question('Install the selected background components? Type INSTALL: '))!=='INSTALL'){console.log('Cancelled. Nothing was changed.');return;}
  for(const component of components)await manage('install',{component});
  console.log('Selected components installed. Verify service status and complete setup checks in the client before operations.');
 }finally{rl.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
