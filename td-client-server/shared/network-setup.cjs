'use strict';
const fs=require('node:fs'),os=require('node:os'),net=require('node:net');
function privateAddress(value){
 const n=value.split('.').map(Number);return net.isIP(value)===4&&(n[0]===10||n[0]===127||n[0]===192&&n[1]===168||n[0]===172&&n[1]>=16&&n[1]<=31);
}
function choices(){
 const result=[{name:'This computer only',address:'127.0.0.1'}];
 let interfaces;try{interfaces=os.networkInterfaces();}catch{interfaces={};}
 for(const [name,items]of Object.entries(interfaces))for(const item of items||[])if(item.family==='IPv4'&&!item.internal&&privateAddress(item.address))result.push({name,address:item.address});
 return result;
}
function origin(value){
 let url;try{url=new URL(value);}catch{throw new Error('Enter a full HTTPS address, for example https://td-worker.company.internal:8766.');}
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||!/^([a-z0-9][a-z0-9.-]{0,250})$/i.test(url.hostname))throw new Error('Use an HTTPS origin with a DNS name or IPv4 address and optional port.');
 return url.origin;
}
function port(value){const number=Number(value);if(!Number.isInteger(number)||number<1||number>65535)throw new Error('Choose a port from 1 to 65535.');return number;}
async function collect({ask,previous={},interfaces=choices(),fixedComponent}){
 async function question(prompt,fallback,validate=value=>value){
  const heading=String(++step).padStart(2,'0')+'. '+prompt.replace(/^\d+\. /,'');
  for(;;){const value=String(await ask(heading+(fallback!==undefined?' ['+fallback+']':'')+': ')).trim()||fallback;try{return validate(value);}catch(error){console.log('Please correct this: '+error.message);}}
 }
 let step=0;
 const kind=fixedComponent?(fixedComponent==='server'?'2':'3'):await question('1. Components: 1 = server and client here, 2 = server only, 3 = client only',previous.component==='server'?'2':previous.component==='client'?'3':'1',value=>{if(!['1','2','3'].includes(value))throw new Error('Choose 1, 2 or 3.');return value;});
 const component=kind==='1'?'both':kind==='2'?'server':'client';
 const addresses=interfaces.map((item,index)=>(index+1)+': '+item.name+' '+item.address).join('; ');
 const choice=await question('2. Trusted listening address — '+addresses,'1',value=>{const number=Number(value);if(!Number.isInteger(number)||number<1||number>interfaces.length)throw new Error('Choose one of the displayed local addresses.');return number;});
 const bind=interfaces[choice-1].address;
 const hostname=await question('3. Public client DNS name or IPv4 address',previous.hostname||bind,value=>{if(!/^[a-z0-9][a-z0-9.-]{0,250}$/i.test(value))throw new Error('Use a DNS name or IPv4 address.');return value;});
 const clientPort=await question('4. Client HTTPS port',String(previous.clientPort||8765),port);
 const publicOrigin=origin('https://'+hostname+':'+clientPort);
 const serverPort=component==='client'?undefined:await question('5. Server HTTPS port',String(previous.serverPort||8766),port);
 let serverUrl,serverCaCert;
 if(component==='client'){
  serverUrl=await question('5. Running TD server HTTPS address',previous.serverUrl,origin);
  serverCaCert=await question('6. Server CA certificate file — blank uses normal public CA trust',previous.serverCaCert||'',value=>{if(value&&!fs.statSync(value).isFile())throw new Error('Choose the public CA certificate file copied from the server, not its private key.');return value||null;});
 }else serverUrl=origin('https://'+(component==='both'?'127.0.0.1':bind)+':'+serverPort);
 const mode=await question('7. HTTPS certificates: 1 = create a private local CA, 2 = use company certificates',previous.tlsSource==='company'?'2':'1',value=>{if(!['1','2'].includes(value))throw new Error('Choose 1 or 2.');return value;});
 const answer={component,hostname,publicOrigin,clientPort,serverPort:serverPort||Number(new URL(serverUrl).port||443),serverUrl,
  clientBind:bind,serverBind:component==='both'?'127.0.0.1':bind,serverCaCert,tlsSource:mode==='2'?'company':'local',networkConfigured:true};
 if(component==='server')answer.publicOrigin=await question('8. Public client HTTPS address — enter the separate client host address',previous.publicOrigin||publicOrigin,origin);
 if(mode==='2')for(const [key,label]of [['key','Company private-key PEM file'],['cert','Company certificate-chain PEM file'],['caCert','Company root/intermediate CA PEM file']])answer[key]=await question(label,previous[key],value=>{if(!value||!fs.statSync(value).isFile())throw new Error('Enter an existing certificate file path.');return value;});
 if(answer.component!=='client'&&answer.clientPort===answer.serverPort&&answer.component==='both')throw new Error('The server and client must have different ports when installed together.');
 return answer;
}
module.exports={choices,collect,origin,port,privateAddress};
