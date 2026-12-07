"""Regression: the simulator must not offer non-RFC-enabled manager functions."""
import threading
import unittest
import saprfclib
from peer import Peer
class ImportTest(unittest.TestCase):
    def test_reject_non_remote_import(self):
        with Peer(0,"DEV","00","100","TDLAB","test-only-secret") as p:
            t=threading.Thread(target=p.serve_forever,daemon=True);t.start()
            opts=dict(ashost="127.0.0.1",sysnr="00",port=p.server_address[1],client="100",user="TDLAB",passwd="test-only-secret")
            try:
                c=saprfclib.connect(**opts)
                try:
                    with self.assertRaises(Exception):
                        c.call("TMS_MGR_IMPORT_TR_REQUEST",IV_SYSTEM="QAS",IV_REQUEST="DEVK900101",IV_CLIENT="200")
                finally:c.close()
                c=saprfclib.connect(**opts)
                try:
                    self.assertEqual(c.call("TMW_GET_LOCAL_TP_BUFFER",IV_SYSTEM="QAS")["ET_TPBUFFER"][0]["OBJ_NAME"].strip(),"DEVK900101")
                finally:c.close()
            finally:p.shutdown();t.join()
if __name__=="__main__":unittest.main()
