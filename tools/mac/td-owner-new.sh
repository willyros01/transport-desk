#!/bin/bash
# Transport Desk: create a NEW owner key from Terminal (not the TD Owner window), prove it at once,
# and copy its PUBLIC part for Claude. The passphrase is typed hidden and used exactly as typed.
APP="/Applications/TD-Owner.app/Contents/Resources/payload"
NODE="$APP/runtime/$( [ "$(uname -m)" = arm64 ] && echo arm64 || echo x64 )/node"
[ -x "$NODE" ] || { echo "TD Owner is not installed in Applications."; exit 1; }
STORE="$HOME/.transportdesk-owner"
echo "This creates a NEW owner key. Quit the TD Owner window first."
echo
while true; do
  read -r -s -p "New owner passphrase (16+ characters, hidden): " P1; echo
  read -r -s -p "Type it again (hidden): " P2; echo
  if [ "$P1" != "$P2" ]; then echo "They do not match. Try again."; echo; continue; fi
  if [ ${#P1} -lt 16 ]; then echo "Use at least 16 characters (you typed ${#P1}). Try again."; echo; continue; fi
  echo "OK: both match, ${#P1} characters."; break
done
read -r -p "Organization [Cuberoot Systems Architects Ltd.]: " ORG
ORG=${ORG:-Cuberoot Systems Architects Ltd.}
if [ -e "$STORE" ]; then
  ASIDE="$HOME/transportdesk-owner-aside-$(date +%Y%m%d-%H%M%S)"
  mv "$STORE" "$ASIDE" && echo "The previous owner key was moved aside to: $ASIDE"
fi
export TDPW="$P1" ORG TDAPP="$APP"; unset P1 P2
"$NODE" - <<'JS'
const path=require('path'),os=require('os'),fs=require('fs'),crypto=require('crypto'),cp=require('child_process');
const owner=require(path.join(process.env.TDAPP,'application','issuer.cjs'));
const store=path.join(os.homedir(),'.transportdesk-owner'),pw=process.env.TDPW;
try{
 const keyId=owner.createAuthority(store,null,pw);
 const r=owner.issue(store,pw,process.env.ORG,0);                 // proves the passphrase opens the new key
 const pub=JSON.parse(fs.readFileSync(path.join(store,'owner-public.json'),'utf8'));
 for(const [k,prefix] of [[r.license,'TDL2'],[r.admin,'TDA2']]){     // the same signature check TD Server makes
  const [p,b,s]=k.split('.');const body=JSON.parse(Buffer.from(b,'base64url'));
  if(p!==prefix||body.keyId!==keyId||!crypto.verify(null,Buffer.from(p+'.'+b),pub.publicKey,Buffer.from(s,'base64url')))throw Error('Key check failed');
 }
 if(pub.keyId!==keyId||crypto.createHash('sha256').update(crypto.createPublicKey(pub.publicKey).export({format:'pem',type:'spki'})).digest('hex').slice(0,24)!==keyId)throw Error('Public key check failed');
 cp.execFileSync('/usr/bin/pbcopy',{input:JSON.stringify(pub,null,2)});
 console.log('\nSUCCESS. All checks passed.');
 console.log('New owner key ID: '+keyId);
 console.log('Licence and administrator keys were made and checked. They are saved in:');
 console.log('  ~/.transportdesk-owner/'+r.licenseId+'.json');
 console.log('\nThe PUBLIC owner key is on your clipboard. Paste it into the chat with Claude (Cmd+V).');
 console.log('Save your passphrase in your password manager now. Never share it.');
}catch(e){console.log('\nSTOPPED: '+e.message+'\nNothing was sent anywhere.');process.exit(1)}
JS
