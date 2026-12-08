"""Copy a relocatable, managed Python install and Node into the package runtime.
Run only on CI with approved runtime distributions; never copy a user's venv."""
import pathlib,shutil,sys,subprocess,os
dst=pathlib.Path(sys.argv[1]);node=pathlib.Path(sys.argv[2]);python=pathlib.Path(sys.argv[3]).resolve();dst.mkdir(parents=True,exist_ok=True)
shutil.copy2(node,dst/('node.exe' if os.name=='nt' else 'node'))
root=python.parent if os.name=='nt' else python.parent.parent
target=dst/'python'
shutil.copytree(root,target,symlinks=False,dirs_exist_ok=True)
exe=target/('python.exe' if os.name=='nt' else 'bin/python3')
env={**os.environ,'PIP_BREAK_SYSTEM_PACKAGES':'1'}
subprocess.run([str(exe),'-m','ensurepip','--upgrade'],check=True,env=env)
subprocess.run([str(exe),'-m','pip','install','--require-hashes','-r',str(pathlib.Path('../TD-Simulator/rfc-wheels/requirements.txt').resolve())],check=True,env=env)
subprocess.run([str(exe),'-c','import saprfclib; import saprfclib.connection'],check=True)
