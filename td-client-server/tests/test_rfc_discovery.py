import importlib.util
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
with patch.dict(sys.modules,{"saprfclib":object()}):
    spec=importlib.util.spec_from_file_location("runtime",Path(__file__).resolve().parents[1]/"server/rfc-runtime.py")
    runtime=importlib.util.module_from_spec(spec);spec.loader.exec_module(runtime)

class Fixture:
    def call(self,name,**kw):
        if name=="TMW_CFG_READ_CONFIGURATION":
            assert kw==dict(IV_LOCAL_DOMAIN="X",IV_ONLY_ACTIVE="X",IV_ALL_SYSTEMS="X")
            return {"TT_SYS":[{"SYSNAM":"ABC "},{"SYSNAM":"XYZ"},{"SYSNAM":"ABC"},{"SYSNAM":"VIRTUAL"}]}
        assert name=="TMW_GET_LOCAL_TP_BUFFER"
        assert kw=={"IV_SYSTEM":"XYZ"}
        return {"ET_TPBUFFER":[{"OBJ_NAME":"ABCK900101","CLIENT":"200","TEXT":"report"},
                               {"OBJ_NAME":"STOPMARK","CLIENT":"200","TEXT":""},
                               {"OBJ_NAME":"ABCK900102","CLIENT":"300","TEXT":"other client"}]}
class Test(unittest.TestCase):
    def test_discovery_no_fixed_sids(self):
        self.assertEqual(runtime.discover_systems(Fixture()),["ABC","XYZ"])
    def test_queue_exact_client(self):
        self.assertEqual(runtime.read_queue(Fixture(),"XYZ/200"),[dict(TRKORR="ABCK900101",TARCLI="200",AS4TEXT="report")])
    def test_no_guess_blank_client(self):
        self.assertEqual(runtime.read_queue(Fixture(),"XYZ/100"),[])
if __name__=="__main__":unittest.main()
