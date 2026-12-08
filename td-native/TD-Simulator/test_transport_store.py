import tempfile, threading, json
from pathlib import Path
from peer import Peer
from transport_store import TransportStore
from organizer import create,release
import saprfclib
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)/"trans"; state=Path(tmp)/"state.json"
    store=TransportStore(root)
    peers=[Peer(0,s,n,c,"TDLAB","test-only-pass",state,store) for s,n,c in [("DEV","00","100"),("QAS","01","200"),("PRD","02","300")]]
    lock=threading.RLock()
    for p in peers:p.lock=lock;threading.Thread(target=p.serve_forever,daemon=True).start()
    try:
        rid=create(peers[0],"ALICE","Test transport","K")
        co,data=store.files(rid);assert not co.exists()
        release(peers[0],"ALICE",rid);assert store.validate(rid)
        assert any(x["TRKORR"]==rid for x in json.loads((root/"buffer"/"QAS").read_text()))
        for peer in peers[1:]:
            conn=saprfclib.connect(ashost="127.0.0.1",sysnr=peer.sysnr,client=peer.client,user="TDLAB",passwd="test-only-pass",lang="EN",port=peer.server_address[1])
            result=conn.call("CTS_API_IMPORT_CHANGE_REQUEST",SYSTEM=peer.sid,CLIENT=peer.client,REQUESTS=[{"REQUEST":rid,"RETCODE":""}])
            assert result["RETCODE"]=="000",result
            conn.close()
        assert len(json.loads((root/"log"/co.name).read_text()))==2
        assert not any(x["TRKORR"]==rid for x in json.loads((root/"buffer"/"PRD").read_text()))
        TransportStore(root).sync(peers[0].read_state(),__import__("peer").LAB_TABLES)
        assert store.validate(rid)
        unsafe=Path(tmp)/"real";unsafe.mkdir();(unsafe/"data").mkdir()
        try:TransportStore(unsafe)
        except ValueError:pass
        else:raise AssertionError("accepted real SAP directory")
        print("PASS release, RFC QAS/PRD import, physical files, queues, logs, restart and real-SAP guard")
    finally:
        for p in peers:p.shutdown();p.server_close()
