import tempfile
from pathlib import Path
import threading
import unittest
import saprfclib
from peer import Peer
class ImportTest(unittest.TestCase):
    def test_persistence_and_duplicate_rejection(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp)/'dev.json'
            for restart in (False,True):
                with Peer(0,'DEV','00','100','TDLAB','test-only-secret',state) as p:
                    t=threading.Thread(target=p.serve_forever,daemon=True);t.start()
                    c=saprfclib.connect(ashost='127.0.0.1',sysnr='00',port=p.server_address[1],client='100',user='TDLAB',passwd='test-only-secret')
                    try:
                        args=dict(IV_SYSTEM='QAS',IV_REQUEST='DEVK900101',IV_CLIENT='200')
                        if not restart:
                            result=c.call('TMS_MGR_IMPORT_TR_REQUEST',**args)
                            self.assertEqual(result['EV_TP_RET_CODE'],'0000')
                            key=result['EV_TPSTAT_KEY']
                        else:
                            with self.assertRaises(Exception):c.call('TMS_MGR_IMPORT_TR_REQUEST',**args)
                            c.close();c=saprfclib.connect(ashost='127.0.0.1',sysnr='00',port=p.server_address[1],client='100',user='TDLAB',passwd='test-only-secret')
                        rows=c.call('TMS_MGR_READ_TP_LOGTAB',IV_SYSTEM='QAS',IV_READ_TPSTAT='X')['TT_TPSTAT']
                        self.assertEqual(len(rows),1)
                        self.assertEqual(rows[0]['TIMESTAMP'],key)
                        self.assertEqual(rows[0]['STATUS'],'F')
                        self.assertEqual(c.call('TMS_MGR_READ_TRANSPORT_QUEUE',IV_SYSTEM='PRD',IV_COLLECT_DATA='X')['TT_BUFFER'][0]['TRKORR'].strip(),'DEVK900101')
                    finally:c.close();p.shutdown();t.join()
if __name__=='__main__':unittest.main()
