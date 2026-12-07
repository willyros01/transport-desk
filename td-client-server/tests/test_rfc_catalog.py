import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"server"))
from rfc_catalog import catalog, detail, read, release

class Fixture:
    def call(self,name,**params):
        assert name=="RFC_READ_TABLE"
        table=params["QUERY_TABLE"]
        fields=[f["FIELDNAME"] for f in params["FIELDS"]]
        records={
            "E070":[["DEVK900101","K","R","QAS","ALICE",""]],
            "E07T":[["DEVK900101","E","Report | Unicode é"]],
            "E071":[["DEVK900101","R3TR","PROG","ZREPORT"]]
        }
        rows=records[table]
        if params["OPTIONS"] and params["OPTIONS"][0]["TEXT"].startswith("STRKORR = 'DEV"):
            rows=[["DEVK900102","S","R","","BOB","DEVK900101"]]
        widths=[max(20,max(len(row[i]) for row in rows)) for i in range(len(fields))]
        offsets=[]; pos=0
        for w in widths:offsets.append(pos);pos+=w+1
        return {"FIELDS":[dict(FIELDNAME=f,OFFSET=o,LENGTH=w) for f,o,w in zip(fields,offsets,widths)],
                "DATA":[{"WA":" ".join(v.ljust(w) for v,w in zip(row,widths))} for row in rows]}

class Test(unittest.TestCase):
    def test_catalog(self):
        r=catalog(Fixture())[0]
        self.assertEqual((r["id"],r["status"],r["description"]),("DEVK900101","Released","Report | Unicode é"))
    def test_detail(self):
        r=detail(Fixture(),"DEVK900101")
        self.assertEqual(r["objects"][0]["name"],"ZREPORT")
        self.assertEqual(r["tasks"][0]["id"],"DEVK900102")
        self.assertFalse(r["dependenciesVerified"])
    def test_reject_filter_injection(self):
        with self.assertRaises(ValueError):detail(Fixture(),"' OR 1=1")
    def test_limit(self):
        with self.assertRaises(ValueError):read(Fixture(),"E070",limit=0)
    def test_invalid_metadata(self):
        class Bad(Fixture):
            def call(self,*a,**kw):
                r=super().call(*a,**kw);r["FIELDS"][0]["OFFSET"]=-1;return r
        with self.assertRaises(ValueError):catalog(Bad())
    def test_release_existing_is_idempotent(self):
        self.assertEqual(release(Fixture(),"DEVK900101","DEV")["status"],"Released")
    def test_release_wrong_sid(self):
        with self.assertRaises(ValueError):release(Fixture(),"DEVK900101","QAS")
if __name__=="__main__":unittest.main()
