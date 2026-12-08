'use strict';
const {error}=require('./model.cjs');
const scope='offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/Mail.Send';
const base='https://login.microsoftonline.com/common/oauth2/v2.0/';
const pending=new Map();
async function post(endpoint,fields){
 const response=await fetch(base+endpoint,{method:'POST',body:new URLSearchParams(fields),redirect:'error',signal:AbortSignal.timeout(15000)});
 return {ok:response.ok,data:await response.json()};
}
async function begin(actor,input){
 const address=String(input.address||'').trim().toLowerCase(),clientId=process.env.TD_MICROSOFT_PUBLIC_CLIENT_ID||String(input.clientId||'').trim();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(clientId))throw error(400,'Enter the mailbox address and the registered Microsoft public application ID.');
 const {ok,data}=await post('devicecode',{client_id:clientId,scope});
 if(!ok||!data.device_code||!data.user_code||!data.expires_in)throw error(400,'Microsoft did not authorize device sign-in. Check the application registration and tenant policy.');
 const uri=new URL(data.verification_uri);if(uri.protocol!=='https:'||!['microsoft.com','www.microsoft.com','login.microsoftonline.com'].includes(uri.hostname))throw error(502,'Unexpected Microsoft verification address.');
 const interval=Math.max(5,Number(data.interval)||5)*1000,expiry=Date.now()+Math.min(900,Number(data.expires_in))*1000;
 pending.set(actor,{address,clientId,code:data.device_code,interval,expiry,next:Date.now()+interval});
 return {code:data.user_code,url:uri.href,interval:interval/1000,expiresIn:Math.floor((expiry-Date.now())/1000)};
}
async function finish(actor,save){
 const p=pending.get(actor);if(!p||p.expiry<=Date.now()){pending.delete(actor);throw error(409,'Sign-in expired. Start again.');}
 if(Date.now()<p.next||p.busy)return {pending:true};
 p.busy=true;p.next=Date.now()+p.interval;
 try{
 const {ok,data}=await post('token',{client_id:p.clientId,grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:p.code});
 if(!ok){if(data.error==='authorization_pending')return {pending:true};if(data.error==='slow_down'){p.interval+=5000;p.next=Date.now()+p.interval;return {pending:true};}pending.delete(actor);throw error(400,'Microsoft sign-in was declined or expired. Start again.');}
 if(!data.access_token||!data.refresh_token){pending.delete(actor);throw error(400,'Microsoft did not grant persistent mailbox access.');}
 const res=await fetch('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName',{headers:{Authorization:'Bearer '+data.access_token},redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!res.ok){pending.delete(actor);throw error(400,'Could not verify the signed-in mailbox.');}
 const profile=await res.json();
 if(![profile.mail,profile.userPrincipalName].some(v=>String(v||'').toLowerCase()===p.address)){pending.delete(actor);throw error(400,'The Microsoft account does not match the requested mailbox.');}
 save({provider:'microsoft',address:p.address,clientId:p.clientId,refreshToken:data.refresh_token});
 pending.delete(actor);return {connected:true};
 }finally{p.busy=false;}
}
module.exports={begin,finish,scope};
