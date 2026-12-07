"""Test the exact worker subprocess runtime through independent TCP listener."""
import json
import os
import subprocess
import sys
import threading
import unittest
from pathlib import Path
from peer import Peer

class RuntimeTest(unittest.TestCase):
    def test_worker(self):
        with Peer(0,"DEV","00","100","TDLAB","test-only-secret") as peer:
            # Use a dynamically allocated listener and direct runtime API so no privileged
            # or external ports are required. The subprocess has the same runtime source.
            thread=threading.Thread(target=peer.serve_forever,daemon=True);thread.start()
            root=Path(__file__).resolve().parents[2]
            code="""import importlib.util,sys,json
spec=importlib.util.spec_from_file_location('runtime',sys.argv[1])
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
cfg=dict(host='127.0.0.1',sid='DEV',sysnr='00',client='100',user='TDLAB',password='test-only-secret',port=int(sys.argv[2]))
for r in [{'operation':'PING'},{'operation':'LANDSCAPE'},{'operation':'QUEUE','target':'QAS/200'}]:
 print(json.dumps(mod.execute(cfg,r)))
"""
            try:
                output=subprocess.check_output([sys.executable,"-c",code,str(root/"server/rfc-runtime.py"),str(peer.server_address[1])],text=True)
                ping,landscape,queue=map(json.loads,output.splitlines())
                self.assertTrue(ping["pingVerified"])
                self.assertEqual([x["SYSNAM"].strip() for x in landscape["rows"]],["DEV","QAS","PRD"])
                self.assertEqual(queue["rows"][0]["TRKORR"].strip(),"DEVK900101")
            finally:peer.shutdown();thread.join()
if __name__=="__main__":unittest.main()
