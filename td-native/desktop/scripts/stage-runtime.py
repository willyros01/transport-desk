"""Copy a relocatable, managed Python install and Node into the package runtime.
Run only on CI with approved runtime distributions; never copy a user's venv."""
import pathlib,shutil,sys,subprocess,os
dst=pathlib.Path(sys.argv[1]);node=pathlib.Path(sys.argv[2]);python=pathlib.Path(sys.argv[3]).resolve();dst.mkdir(parents=True,exist_ok=True)
shutil.copy2(node,dst/('node.exe' if os.name=='nt' else 'node'))
root=python.parent if os.name=='nt' else python.parent.parent
target=dst/'python'
shutil.copytree(root,target,symlinks=False,dirs_exist_ok=True)
exe=target/('python.exe' if os.name=='nt' else 'bin/python3')
site=pathlib.Path(subprocess.check_output([str(exe),'-c','import sysconfig; print(sysconfig.get_path("purelib"))'],text=True).strip()).resolve()
assert site.is_relative_to(target.resolve()), 'Refusing to modify external Python installation'
subprocess.run(['uv','pip','install','--target',str(site),'--require-hashes','-r',str(pathlib.Path('../TD-Simulator/rfc-wheels/requirements.txt').resolve())],check=True)
subprocess.run([str(exe),'-c','import saprfclib; import saprfclib.connection'],check=True)
