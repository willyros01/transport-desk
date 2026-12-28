import os,pathlib,tempfile,subprocess,shutil,hashlib,sys
arch=sys.argv[1] if len(sys.argv)>1 else "amd64"
assert arch in ("amd64","arm64")
nodearch="x64" if arch=="amd64" else "arm64"
base=pathlib.Path(tempfile.mkdtemp(prefix='td-mgr-test-'));root=base/'root';bin=base/'bin';bin.mkdir()
def write(p,x,mode=0o755):
 p.parent.mkdir(parents=True,exist_ok=True);p.write_text(x);p.chmod(mode)
original=pathlib.Path(__file__).with_name('linux-install').joinpath('install-transport-desk.sh').read_text().replace('@VERSION@','0.5.7.8').replace('@PACKAGE_VERSION@','0.5.7+8')
s=original.replace("@ARCH@",arch)
for role in ("SERVER","CLIENT","SIMULATOR","OWNER"):s=s.replace("@HASH_"+role+"@","0"*64)
for path in ['/usr/local/sbin','/var/lib/td-cloud-systemd','/usr/lib/TD-','/etc/systemd/system','/run/lock','/proc/']:
 s=s.replace(path,str(root)+path)
s=s.replace('$(stat -c \'%u:%a\' "$state")','0:700')
instance=base/'script';write(instance,s)
for p in ['usr/local/sbin','etc/systemd/system','run/lock','var/lib','home/ubuntu/Downloads']:
 (root/p).mkdir(parents=True,exist_ok=True)
home=root/'home/ubuntu'
for p in ['.transportdesk-cs/runtime.json','.transportdesk-client/runtime.json','.transportdesk-cs/data/activation.json','.transportdesk-owner/owner-public.json','.td-rfc-lab/state.json']:
 write(home/p,'{}',0o600)
write(bin/'id','#!/bin/sh\ncase "$1" in -gn|-un) echo ubuntu;; *) echo 0;; esac\n')
write(bin/'sudo','#!/bin/sh\n[ "$1" = "-v" ] && exit 0; exec "$@"\n')
write(bin/'getent',f'#!/bin/sh\necho ubuntu:x:1001:1001::{home}:/bin/bash\n')
write(bin/'dpkg',f'#!/bin/sh\n[ "$1" = "--print-architecture" ] && {{ echo {arch}; exit; }}; exit 1\n')
write(bin/'dpkg-query',f'''#!/usr/bin/env python3
import sys,pathlib
r=pathlib.Path({str(root)!r});p=r/sys.argv[-1]
if sys.argv[1]=="-L":sys.exit(0)
if not p.exists():sys.exit(1)
print(p.read_text() if "Version" in sys.argv[-2] else p.read_text().split()[0])
''')
write(bin/'systemd-analyze','#!/bin/sh\nexit 0\n')
write(bin/'sleep','#!/bin/sh\nexit 0\n')
write(bin/'runuser','#!/bin/bash\nshift 3; exec "$@"\n')
write(bin/'systemctl',f'''#!/usr/bin/env python3
import sys,pathlib
r=pathlib.Path({str(root)!r});a=sys.argv[1:]
if a[0]=="show":
 p=r/"etc/systemd/system"/a[1]
 if "FragmentPath" in a and p.exists():print(p)
elif a[0] in ("start","stop"):
 c=a[1].removeprefix("td-").removesuffix(".service")
 if a[0]=="start" and (r/"fail-start").exists() and c=="server":sys.exit(1)
 (r/f"{{c}}.running").write_text("1" if a[0]=="start" else "0")
elif a[0]=="enable":
 for u in a[1:]:(r/(u+".enabled")).touch()
elif a[0]=="disable":
 for u in a[1:]:(r/(u+".enabled")).unlink(missing_ok=True)
elif a[0]=="is-enabled":sys.exit(0 if (r/(a[-1]+".enabled")).exists() else 1)
elif a[0]=="is-active":
 c=a[-1].removeprefix("td-").removesuffix(".service")
 sys.exit(0 if (r/f"{{c}}.running").read_text()=="1" else 1)
''')
write(bin/'apt-get',f'''#!/usr/bin/env python3
import sys,pathlib
r=pathlib.Path({str(root)!r});a=sys.argv[1:]
if "remove" in a:
 for p in a[a.index("remove")+1:]:
  if "-s" in a:print("Remv "+p+" [0.5.7+8]")
  else:(r/p).unlink(missing_ok=True)
 if "-s" in a and (r/"unrelated").exists():print("Remv tailscale [1]")
elif "install" in a:
 for p in a[a.index("install")+1:]:
  c=pathlib.Path(p).name.split("_")[0].lower()
  if "-s" not in a:(r/c).write_text("installed 0.5.7+8")
''')
write(bin/'dpkg-deb','''#!/bin/bash
case "$3" in
Package) name=$(basename "$2"); echo "${name%%_*}" | tr A-Z a-z;;
Version) echo '0.5.7+8';;
Architecture) echo ARCH_FIXTURE;;
esac
'''.replace('ARCH_FIXTURE',arch))
roles=['simulator','server','client','owner']
for i,c in enumerate(roles):
 write(root/f'td-{c}','installed 0.5.7+8')
 if c=='owner':continue
 p=root/f'usr/lib/TD-{c.title()}/payload';(p/'runtime'/nodearch).mkdir(parents=True)
 (p/'runtime'/nodearch/'node').symlink_to(shutil.which('node'))
 pid=1001+i;write(root/f'proc/{pid}/cgroup',f'0::/system.slice/td-{c}.service\n');write(root/f'proc/{pid}/cmdline','')
 write(root/f'{c}.running','1')
 write(p/'control.cjs',f'''const fs=require("fs");let f={str(root/f'{c}.running')!r};
const action=process.argv[2].split("-").pop();if(action==="start")fs.writeFileSync(f,"1");if(action==="stop")fs.writeFileSync(f,"0");
const running=fs.readFileSync(f,"utf8")==="1";console.log(JSON.stringify({{running,state:running?"running":"stopped",pid:running?{pid}:undefined}}));''')
env=os.environ.copy();env['PATH']=str(bin)+':'+env['PATH'];env['SUDO_USER']='ubuntu';env['HOME']=str(home);env['XDG_CACHE_HOME']=str(home/'.cache')
def run(mode,expected=0,*args):
 x=subprocess.run(['bash',str(instance),mode,*args],env=env,capture_output=True,text=True)
 print(mode,x.returncode,x.stdout,x.stderr,sep='\n')
 assert x.returncode==expected
 return x.stdout
try:
 # Adopt existing installed and running fake packages.
 assert 'DRY RUN COMPLETE' in run('--plan')
 assert 'SERVICE ADOPTION COMPLETE' in run('--install')
 assert 'REPEAT INSTALL PASSED' in run('--install')
 def click(inputs, expected):
  x=subprocess.run(['script','-q','-e','-c','bash '+str(instance),'/dev/null'],env=env,input=inputs,capture_output=True,text=True,timeout=25)
  print('DOUBLE CLICK:',x.returncode,x.stdout,x.stderr)
  assert x.returncode==0 and expected in x.stdout
 click('3\n\n','Press Enter to close')
 click('1\n\n','REPEAT INSTALL PASSED')
 click('2\n\n\n','Cancelled. No changes made.')
 assert 'DRY RUN COMPLETE' in run('--uninstall-plan')
 assert 'active' in run('--install')
 # No confirmation means no package removals.
 run('--uninstall',1)
 (root/'unrelated').touch()
 run('--uninstall',1,'--confirm-remove')
 (root/'unrelated').unlink()
 assert 'UNINSTALL COMPLETE' in run('--uninstall',0,'--confirm-remove')
 assert 'Already uninstalled' in run('--uninstall',0,'--confirm-remove')
 assert (home/'.transportdesk-owner/owner-public.json').read_text()=='{}'
 assert not (root/'usr/local/sbin/td-cloud-control').exists()
 # Untrusted or missing packages are refused.
 run('--install',1)
 for c in roles:
  write(home/f'Downloads/TD-{c.title()}_0.5.7+8_{arch}.deb','fixture-'+c)
 run('--install',1)
 # Substitute fixture hashes only in the isolated mock copy.
 for c in roles:
  import re
  s=re.sub(r'\['+c+r'\]=[0-9a-f]{64}',f'[{c}]='+hashlib.sha256(('fixture-'+c).encode()).hexdigest(),s)
 write(instance,s)
 assert 'SERVICE ADOPTION COMPLETE' in run('--install')
 assert 'REPEAT INSTALL PASSED' in run('--install')
 # An already managed 0.5.7.7 installation upgrades with the same launcher.
 for c in roles:write(root/f'td-{c}','installed 0.5.7+7')
 assert 'MANAGED UPGRADE COMPLETE' in run('--install')
 assert 'REPEAT INSTALL PASSED' in run('--install')
 assert (home/'.transportdesk-owner/owner-public.json').read_text()=='{}'
 assert 'SERVICE INTEGRATION REMOVED' in run('--undo')
 for c in roles[:3]:write(root/f'{c}.running','1')
 (root/'fail-start').touch()
 run('--install',1)
 assert not(root/'usr/local/sbin/td-cloud-control').exists()
 assert all((root/f'{c}.running').read_text()=='1' for c in roles[:3])
 print('PASS: plan, adopt, repeat, confirmed uninstall, reject unrelated removals, reject corrupt package, reinstall retained data, undo, failure rollback')
finally:shutil.rmtree(base)
