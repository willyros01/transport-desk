import unittest,threading,sys,subprocess,os,json
from pathlib import Path
from peer import Peer
class TestCTS(unittest.TestCase):
    def test_import(self):
        with Peer(0,"QAS","01","200","TDLAB","test-only-secret") as p:
            t=threading.Thread(target=p.serve_forever,daemon=True);t.start()
            cfg=dict(host="127.0.0.1",port=p.server_address[1],sid="QAS",sysnr="01",client="200",user="TDLAB",password="test-only-secret")
            def call(op):
                env=dict(os.environ,TD_RFC_CONFIG=json.dumps(cfg),TD_RFC_CALL=json.dumps(dict(operation=op,target="QAS/200",transportId="DEVK900101")))
                return subprocess.run([sys.executable,str(Path(__file__).resolve().parents[2]/"server/rfc-runtime.py")],env=env,capture_output=True,text=True)
            try:
                r=call("IMPORT");self.assertEqual(r.returncode,0,r.stderr)
                self.assertEqual(json.loads(r.stdout.removeprefix("TD_RFC_V1 "))["result"]["code"],0)
                self.assertEqual(call("LOG").returncode,0)
                self.assertNotEqual(call("IMPORT").returncode,0)
                self.assertEqual(len(p.read_state()["logs"]),1)
            finally:p.shutdown();t.join()
if __name__=="__main__":unittest.main()
