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
        buffer_ids=lambda sid:[line.split()[0] for line in (root/"buffer"/sid).read_text().splitlines()[3:] if line.strip()]
        assert rid in buffer_ids("QAS")
        assert (root/"data"/("R"+rid[4:]+".DEV")).read_bytes().startswith(b"R3TRANS"), "data file is binary like R3trans"
        assert "TRKORR   "+rid in co.read_text()
        for peer in peers[1:]:
            conn=saprfclib.connect(ashost="127.0.0.1",sysnr=peer.sysnr,client=peer.client,user="TDLAB",passwd="test-only-pass",lang="EN",port=peer.server_address[1])
            result=conn.call("CTS_API_IMPORT_CHANGE_REQUEST",SYSTEM=peer.sid,CLIENT=peer.client,REQUESTS=[{"REQUEST":rid,"RETCODE":""}])
            assert result["RETCODE"]=="000",result
            conn.close()
        alog="".join(p.read_text() for p in (root/"log").glob("ALOG*"))
        steps=[(line.split()[1],line.split()[2]) for line in alog.splitlines() if line.startswith(rid+" ")]
        assert steps==[("DEV.100","E")]+[(sid,step) for sid in ("QAS.200","PRD.300") for step in "PLIG"],steps
        line=[l for l in alog.splitlines() if l.startswith(rid+" QAS.200 I ")][0].split()
        assert line[3]=="0000" and len(line[4])==14 and line[5]=="ALICE" and line[6]=="TDLAB" and len(line)==9,line
        main=(root/"log"/("DEVI"+rid[4:]+".QAS")).read_text()
        assert main.startswith("1 ETP199X####") and "1 ETP154 MAIN IMPORT" in main and '1 ETP101 transport order     : "'+rid+'"' in main
        assert '1 ETP111 exit code           : "0"' in main and "ETW674Xstart import of" in main and "End of Transport (0000)." in main
        assert (root/"log"/("DEVE"+rid[4:]+".DEV")).read_text().count("1 ETP150 MAIN EXPORT")==2
        slog="".join(p.read_text() for p in (root/"log").glob("SLOG*.PRD"))
        assert "START imp single PRD " in slog and "START MAIN IMPORT PRD I " in slog and "STOP imp single PRD 0000 " in slog, slog
        assert not list((root/"log").glob("*.txt")) and not (root/"log"/co.name).exists(), "no simulator-only files in log"
        assert rid not in buffer_ids("PRD")
        act=(root/"actlog"/("DEVZ"+rid[4:]+".DEV")).read_text()
        assert '1 ETK191 ' in act and 'Action log for request/task: "'+rid+'"' in act and '"ALICE" has locked and released the request/task' in act
        assert rid in (root/"sapnames"/"ALICE").read_text() and "transdir = " in (root/"bin"/"TPPARAM").read_text()
        assert not (root/"bin"/"DOMAIN_TD.json").exists() and (root/"tmp").is_dir() and (root/"olddata").is_dir()
        TransportStore(root).sync(peers[0].read_state(),__import__("peer").LAB_TABLES)
        assert store.validate(rid)
        unsafe=Path(tmp)/"real";unsafe.mkdir();(unsafe/"data").mkdir()
        try:TransportStore(unsafe)
        except ValueError:pass
        else:raise AssertionError("accepted real SAP directory")
        print("PASS release, RFC QAS/PRD import, cofile, binary data file, buffers, ALOG, SLOG and step logs in SAP layout, restart and real-SAP guard")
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
        # A real SAP buffer without extended transport control has no client on its entries: they count as in the queue.
        import importlib.util
        spec = importlib.util.spec_from_file_location("rfc_runtime", str(Path(__file__).resolve().parent.parent / "TD-Server/server/rfc-runtime.py"))
        runtime = importlib.util.module_from_spec(spec); spec.loader.exec_module(runtime)
        class Buffer:
            def call(self, name, **fields):
                return {"ET_TPBUFFER": [{"OBJ_NAME": "DEVK900201", "CLIENT": "", "TEXT": "no client"}, {"OBJ_NAME": "DEVK900202", "CLIENT": "300", "TEXT": "PRD client"},
                                        {"OBJ_NAME": "DEVK900203", "CLIENT": "100", "TEXT": "other client"}]}
        assert [row["TRKORR"] for row in runtime.read_queue(Buffer(), "PRD/300")] == ["DEVK900201", "DEVK900202"]
        print("PASS an import buffer entry without a client counts as in the queue; another client's entry does not")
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
