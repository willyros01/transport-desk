#!/bin/bash
# Transport Desk: make licence + administrator keys WITHOUT the TD Owner window.
# Uses TD Owner's own program inside the app. Your passphrase is typed hidden and never shown or saved.
# It also tries the versions macOS may have made of it (... -> …, -- -> —, curly quotes, two spaces -> ". ").
APP="/Applications/TD-Owner.app/Contents/Resources/payload"
NODE="$APP/runtime/$( [ "$(uname -m)" = arm64 ] && echo arm64 || echo x64 )/node"
[ -x "$NODE" ] || { echo "TD Owner is not installed in Applications."; exit 1; }
[ -f "$HOME/.transportdesk-owner/owner-private.pem" ] || { echo "No owner key in ~/.transportdesk-owner"; exit 1; }
read -r -p "Organization [Cuberoot Systems Architects Ltd.]: " ORG
ORG=${ORG:-Cuberoot Systems Architects Ltd.}
read -r -s -p "Owner passphrase (hidden): " TDPW; echo
export TDPW ORG TDAPP="$APP"
"$NODE" - <<'JS'
const path=require('path'),os=require('os'),cp=require('child_process');
const owner=require(path.join(process.env.TDAPP,'application','issuer.cjs'));
const store=path.join(os.homedir(),'.transportdesk-owner'),p=process.env.TDPW;
const rules=[s=>s.replace(/\.\.\./g,'…'),s=>s.replace(/--/g,'—'),s=>s.replace(/--/g,'–'),
 s=>s.replace(/(^|\s)'/g,'$1‘').replace(/'/g,'’'),s=>s.replace(/(^|\s)"/g,'$1“').replace(/"/g,'”'),
 s=>s.replace(/  /g,'. '),s=>s.normalize('NFD'),s=>s.normalize('NFC')];
const tries=new Set([p]);
for(let m=1;m<(1<<rules.length);m++){let s=p;rules.forEach((r,i)=>{if(m&(1<<i))s=r(s)});tries.add(s)}
// macOS can also capitalize words or correct spelling in a shown (text) field; and a slip of one key.
const cap=s=>s.replace(/(^|[\s.!?]\s*)([a-z])/g,(m,a,b)=>a+b.toUpperCase());
const caseForms=s=>[s,s.trim(),s.charAt(0).toUpperCase()+s.slice(1),s.charAt(0).toLowerCase()+s.slice(1),cap(s),s.toLowerCase(),s.toUpperCase(),[...s].map(c=>c===c.toUpperCase()?c.toLowerCase():c.toUpperCase()).join('')];
for(const s of [...tries])for(const c of caseForms(s))tries.add(c);
for(const c of caseForms(p))for(let i=0;i<c.length;i++){tries.add(c.slice(0,i)+c.slice(i+1));tries.add(c.slice(0,i)+c[i]+c.slice(i));
 tries.add(c.slice(0,i)+(c[i]===c[i].toUpperCase()?c[i].toLowerCase():c[i].toUpperCase())+c.slice(i+1));if(i+1<c.length)tries.add(c.slice(0,i)+c[i+1]+c[i]+c.slice(i+2));}
for(const e of [' ','.','!','1'])tries.add(p+e);
let n=0;
for(const t of tries){n++;
 try{const r=owner.issue(store,t,process.env.ORG,0);
  console.log('\nSUCCESS'+(t===p?'':' (macOS had changed your passphrase when it was created; try '+n+')')+'.');
  console.log('\nLICENCE KEY:\n'+r.license+'\n\nADMINISTRATOR KEY:\n'+r.admin+'\n');
  console.log('Both keys are also saved in ~/.transportdesk-owner/'+r.licenseId+'.json');
  cp.execFileSync('/usr/bin/pbcopy',{input:r.license});
  console.log('The LICENCE key is on your clipboard now. Paste it into TD Server.');
  require('fs').writeFileSync(path.join(os.tmpdir(),'td-admin-key.txt'),r.admin,{mode:0o600});
  process.exit(0);
 }catch(e){if(!/routines|decrypt|unsupported|unable/i.test(e.message)){console.log('Stopped: '+e.message);process.exit(1)}}
}
console.log('\nThe passphrase did not unlock the owner key ('+n+' versions tried). Nothing was changed.');process.exit(2);
JS
if [ $? -eq 0 ]; then
  read -r -p "After pasting the licence key, press Return to copy the ADMINISTRATOR key ..." _
  pbcopy < "${TMPDIR:-/tmp}/td-admin-key.txt" && rm -f "${TMPDIR:-/tmp}/td-admin-key.txt"
  echo "The ADMINISTRATOR key is on your clipboard now. Paste it into TD Server."
fi
