'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),desktop=path.join(root,'desktop');
const names={server:'TD-Server',client:'TD-Client',simulator:'TD-Simulator',owner:'TD-Owner'};
const component=process.argv[2],runtime=process.argv[3];
if(!Object.hasOwn(names,component)||!runtime)throw Error('Usage: node stage.cjs owner|server|client|simulator /path/to/native-runtime');
const payload=path.join(desktop,'payload');fs.rmSync(payload,{recursive:true,force:true});fs.mkdirSync(payload);
fs.writeFileSync(path.join(payload,'COMPONENT'),component);
fs.copyFileSync(path.join(desktop,'control.cjs'),path.join(payload,'control.cjs'));
if(['server','client'].includes(component))fs.copyFileSync(path.join(desktop,'service.cjs'),path.join(payload,'service.cjs'));
if(component==='simulator')fs.copyFileSync(path.join(desktop,'simulator.cjs'),path.join(payload,'simulator.cjs'));
fs.cpSync(path.resolve(runtime),path.join(payload,'runtime'),{recursive:true});
const node=path.join(payload,'runtime',process.arch,process.platform==='win32'?'node.exe':'node');if(!fs.existsSync(node))throw Error('Bundled node runtime missing.');
fs.cpSync(path.join(root,names[component]),path.join(payload,'application'),{recursive:true,filter:p=>!/(?:^|[\\/])(?:\.venv|__pycache__|data|owner-private\.pem|issued-keys\.json)(?:[\\/]|$)/.test(p)});
if (component === 'simulator') {
  const source = path.join(root, 'TD-Server', 'shared');
  const target = path.join(payload, 'application', 'sso', 'shared');
  fs.mkdirSync(target, {recursive: true});
  fs.copyFileSync(path.join(source, 'certificates.cjs'), path.join(target, 'certificates.cjs'));
  fs.cpSync(path.join(source, 'node_modules'), path.join(target, 'node_modules'), {recursive: true});
  if (!fs.existsSync(path.join(payload, 'application', 'sso', 'node_modules', 'oidc-provider')))
    throw Error('Install the Simulator SSO dependencies before packaging.');
}
if(component==='server'){
 const crypto=require('node:crypto');
 const target=path.join(payload,'application/server/license-public.json');
 const existing=JSON.parse(fs.readFileSync(target,'utf8'));
 const a=existing.authorities;
 if(!Array.isArray(a)||a.length!==1)throw Error('Release blocked: exactly one trusted owner public key must be embedded at build time.');
 const key=crypto.createPublicKey(a[0].publicKey);
 if(key.asymmetricKeyType!=='ed25519'||!a[0].publicKey.startsWith('-----BEGIN PUBLIC KEY-----')||crypto.createHash('sha256').update(key.export({format:'pem',type:'spki'})).digest('hex').slice(0,24)!==a[0].keyId)throw Error('Release blocked: invalid owner verification key.');
}
const titles={server:'TD Server',client:'TD Client',simulator:'TD Simulator',owner:'TD Owner'};
const config={productName:names[component],app:{windows:[{title:titles[component],width:1100,height:800,minWidth:640,minHeight:480}]},identifier:'com.cuberoot.transportdesk.'+component,bundle:{resources:{'../payload/':'payload/'},targets:process.platform==='darwin'?['dmg']:process.platform==='win32'?['nsis']:['deb']}};
if(process.platform==='win32'){
 config.mainBinaryName=names[component];
 config.bundle.windows={nsis:{installerHooks:'../scripts/windows-shortcuts.nsh',installMode:'currentUser'}};
}
if(process.platform==='linux'){
 config.mainBinaryName=names[component].toLowerCase();
 // 0.5.7.6: every TD package stops its running copy before an upgrade replaces the files; the TD Simulator package
 // also prepares the simulator-only /usr/sap/trans for the person installing it (GDebi asks for the password then).
 config.bundle.linux={deb:{preInstallScript:'../scripts/deb/preinst',...(component==='simulator'?{postInstallScript:'../scripts/deb/postinst-simulator'}:{})}};
}
fs.writeFileSync(path.join(desktop,'src-tauri','component.conf.json'),JSON.stringify(config,null,2));
console.log('Staged '+component+'; set TD_COMPONENT='+component+' for compilation.');
