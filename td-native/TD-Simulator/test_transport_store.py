import tempfile, threading, json
from pathlib import Path
from peer import Peer, LabPassword
from transport_store import TransportStore
from organizer import create,release
import saprfclib
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp).resolve()/"trans"; state=Path(tmp)/"state.json"
    store=TransportStore(root)
    password=LabPassword(Path(tmp)/"tdlab-password.json")
    peers=[Peer(0,s,n,c,"TDLAB",password,state,store) for s,n,c in [("DEV","00","100"),("QAS","01","200"),("PRD","02","300")]]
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
        rows=json.loads((root/"log"/co.name).read_text())
        assert [(r["TARSYSTEM"],r["TRSTEP"]) for r in rows]==[(sid,step) for sid in ("QAS","PRD") for step in "PLIG"]
        text=(root/"log"/(rid+".txt")).read_text()
        assert "R3TR PROG" in text and "QAS/200" in text and "PRD/300" in text and "Main import" in text
        assert not any(x["TRKORR"]==rid for x in json.loads((root/"buffer"/"PRD").read_text()))
        TransportStore(root).sync(peers[0].read_state(),__import__("peer").LAB_TABLES)
        assert store.validate(rid)
        unsafe=Path(tmp)/"real";unsafe.mkdir();(unsafe/"data").mkdir()
        try:TransportStore(unsafe)
        except ValueError:pass
        else:raise AssertionError("accepted real SAP directory")
        print("PASS release, RFC QAS/PRD import, physical files, queues, logs, restart and real-SAP guard")
        warning = create(peers[0], "ALICE", "QAS warning", "K", "warning", True)
        failure = create(peers[0], "ALICE", "QAS XPRA failure", "K", "failure")
        for request in (warning, failure):
            release(peers[0], "ALICE", request)
        qas = peers[1]
        conn = saprfclib.connect(ashost="127.0.0.1", sysnr=qas.sysnr, client=qas.client,
                                 user="TDLAB", passwd="test-only-pass", lang="EN", port=qas.server_address[1])
        try:
            from sys import path as module_path
            module_path.insert(0, str(Path(__file__).resolve().parent.parent / "TD-Server/server"))
            from rfc_import import import_requests
            evidence = import_requests(conn, [warning, failure], "QAS", "200", qas.read_state()["queues"]["QAS"])
            assert {item["transportId"]: item["code"] for item in evidence["requests"]} == {warning:4, failure:8}
        finally:
            conn.close()
        print("PASS mixed RC 4 and RC 8 through RFC and the TD Server import evidence parser")
        # TDLAB's password works like SU01: the first logon above set it; only a salted hash is kept.
        logon=lambda secret,peer=peers[0]:saprfclib.connect(ashost="127.0.0.1",sysnr=peer.sysnr,client=peer.client,user="TDLAB",passwd=secret,lang="EN",port=peer.server_address[1],max_retries=0,read_timeout=5)
        text=password.file.read_text();record=json.loads(text)
        assert "test-only-pass" not in text and record["scheme"]=="scrypt" and len(bytes.fromhex(record["salt"]))==16,text
        assert password.file.stat().st_mode&0o777==0o600
        try:logon("another-password")
        except saprfclib.exceptions.LogonError:pass
        else:raise AssertionError("a different password logged on")
        logon("test-only-pass").close()
        password.file.unlink()   # Reset TDLAB password
        logon("new-password-2").close()
        try:logon("test-only-pass",peers[2])
        except saprfclib.exceptions.LogonError:pass
        else:raise AssertionError("the old password still works after a reset")
        assert LabPassword(Path(tmp)/"preset.json",preset="harness-pass").check(b"harness-pass")
        print("PASS TDLAB password: first logon sets it, a different one is rejected, reset lets the next logon set it, the file holds only a salted hash")
    finally:
        for p in peers:p.shutdown();p.server_close()
