"""Exact worker subprocess against independent TCP RFC listener."""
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
            thread=threading.Thread(target=peer.serve_forever,daemon=True);thread.start()
            root=Path(__file__).resolve().parents[2]
            cfg=dict(host="127.0.0.1",sid="DEV",sysnr="00",client="100",user="TDLAB",password="test-only-secret",port=peer.server_address[1])
            def call(op,**kwargs):
                env=dict(os.environ,TD_RFC_CONFIG=json.dumps(cfg),TD_RFC_CALL=json.dumps(dict(operation=op,**kwargs)))
                proc=subprocess.run([sys.executable,str(root/"server/rfc-runtime.py")],env=env,text=True,capture_output=True)
                self.assertEqual(proc.returncode,0,proc.stderr)
                return json.loads(proc.stdout.removeprefix("TD_RFC_V1 "))
            try:
                self.assertTrue(call("PING")["pingVerified"])
                self.assertEqual(call("QUEUE",target="QAS/200")["rows"][0]["TRKORR"],"DEVK900101")
                self.assertEqual(call("CATALOG")["requests"][0]["description"],"Pricing report update")
                info=call("DETAIL",transportId="DEVK900101")["request"]
                self.assertEqual(info["objects"][0]["name"],"ZPRICING")
                self.assertEqual(info["tasks"][0]["id"],"DEVK900102")
                discovery=call("DISCOVER")
                self.assertEqual(discovery["systems"],["DEV","PRD","QAS"])
                self.assertEqual(discovery["routeInventory"]["version"],"0001")
                self.assertEqual(len(discovery["routeInventory"]["delivery"]),1)
                self.assertEqual(discovery["routeInventory"]["consolidation"][0]["CONSYS"],"QAS")
                release=call("RELEASE",transportId="DEVK900103")
                self.assertEqual(release["request"]["status"],"Released")
                self.assertIn("DEVK900103",[r["TRKORR"] for r in call("QUEUE",target="QAS/200")["rows"]])
                cap=call("CAPABILITIES")
                self.assertTrue(cap["checks"]["CATALOG"])
                self.assertTrue(cap["checks"]["LANDSCAPE"])
                self.assertTrue(cap["checks"]["QUEUE"])
                self.assertFalse(cap["ready"])
            finally:peer.shutdown();thread.join()
if __name__=="__main__":unittest.main()
