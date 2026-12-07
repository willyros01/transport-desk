import threading
import unittest
import saprfclib
from peer import Peer
class WireTest(unittest.TestCase):
    def test_logon_and_ping(self):
        for sid,num,client in [('DEV','00','100'),('QAS','01','200'),('PRD','02','300')]:
            with Peer(0,sid,num,client,'TDLAB','test-only-secret') as peer:
                thread=threading.Thread(target=peer.serve_forever,daemon=True);thread.start()
                def connect(password,mandant=client):
                    return saprfclib.connect(ashost='127.0.0.1',sysnr=num,port=peer.server_address[1],client=mandant,user='TDLAB',passwd=password,read_timeout=3)
                try:
                    c=connect('test-only-secret')
                    try:
                        a=c.get_connection_attributes()
                        self.assertEqual((a.sys_id,a.sys_number,a.client),(sid,num,client))
                        c.ping()
                        result=c.call("STFC_CONNECTION",REQUTEXT="Hello "+sid)
                        self.assertEqual(result["ECHOTEXT"].strip(),"Hello "+sid)
                        self.assertEqual([r["SYSNAM"].strip() for r in c.call("TMW_CFG_READ_CONFIGURATION")["TT_SYS"]],["DEV","QAS","PRD"])
                        self.assertEqual(c.call("TMW_GET_LOCAL_TP_BUFFER",IV_SYSTEM="QAS")["ET_TPBUFFER"][0]["OBJ_NAME"].strip(),"DEVK900101")
                    finally:c.close()
                    with self.assertRaises(Exception):connect('wrong')
                    with self.assertRaises(Exception):connect('test-only-secret','999')
                finally:peer.shutdown();thread.join()
if __name__=='__main__': unittest.main()
