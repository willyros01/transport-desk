import peer, tempfile, threading,json
from types import SimpleNamespace
from pathlib import Path
from transport_store import TransportStore
with tempfile.TemporaryDirectory() as tmp:
 root=Path(tmp).resolve()/"trans"
 store=TransportStore(root)
 rid="DEVK123456"
 state={"catalog":{"E070":[[rid,"K","R","QAS","BOB",""]],"E071":[[rid,"R3TR",k,"ZTEST"] for k in ["PROG","TABL","TABU","XPRA"]]},"queues":{"QAS":[dict(TRKORR=rid,TARCLI="200")]}}
 sync=lambda s:store.sync(s,peer.LAB_TABLES)
 sync(state)
 peer.RfcServer=lambda d:SimpleNamespace(_build_response=lambda d,out:out)
 peer.RfcServer._read_func_name=lambda t:"CTS_API_IMPORT_CHANGE_REQUEST"
 peer.RfcServer._deserialize_request=lambda t,d:t
 for sid,client in [('QAS','200'),('PRD','300')]:
  cfg=SimpleNamespace(sid=sid,client=client,transport_store=store,lock=threading.RLock(),read_state=lambda:state,write_state=sync)
  result=peer.dispatch(dict(SYSTEM=sid,CLIENT=client,REQUESTS=[dict(REQUEST=rid)]),state,cfg)
  assert result["RETCODE"]=="000"
  assert ''.join(r['TRSTEP'] for r in state['logs'] if r['TARSYSTEM']==sid)=='PLHAITRG'
 text=(root/'log'/(rid+'.txt')).read_text()
 assert 'PRD/300' in text and 'QAS/200' in text and 'ZTEST' in text
 for sid in ("QAS", "PRD"):
  xpra=(root/'log'/f'DEVR123456.{sid}').read_text()
  assert 'XPRA execution' in xpra and 'R3TR XPRA ZTEST' in xpra and 'Return code 0000' in xpra
  main=(root/'log'/f'DEVI123456.{sid}').read_text()
  assert 'Main import' in main and 'XPRA execution' not in main
 assert peer.import_phases([("R3TR","PROG","ZREPORT")])==list("PLIG")
 assert peer.import_phases([("R3TR","TABU","ZSETTINGS")])==list("PLIT")
 print('PASS two target imports, object-specific phase history, text file')

from generator import generate
from organizer import create, release

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve() / "trans"
    store = TransportStore(root)
    state = {"queues": {}}
    _, generated = generate(state, 3, seed=42)
    rid, status, _, _ = generated[-1]
    assert status == "R"
    assert peer.import_phases([obj[1:] for obj in state["catalog"]["E071"] if obj[0] == rid]) == list("PLHAIRG")

    cfg = SimpleNamespace(sid="QAS", client="200", transport_store=store, lock=threading.RLock(),
                          read_state=lambda: state, write_state=lambda data: store.sync(data, peer.LAB_TABLES))
    warning = create(cfg, "ALICE", "Test warning", "K", "warning", True)
    failure = create(cfg, "ALICE", "Test failure", "K", "failure")
    for rid in (warning, failure):
        release(cfg, "ALICE", rid)
    result = peer.dispatch({"SYSTEM":"QAS", "CLIENT":"200", "REQUESTS":[{"REQUEST":rid} for rid in (warning,failure)]}, state, cfg)
    assert result["RETCODE"] == "008"
    assert [item["RETCODE"] for item in result["REQUESTS"]] == ["000", "008"]
    rows = lambda rid: [row for row in state["logs"] if row["TRKORR"] == rid]
    assert max(int(row["RETCODE"]) for row in rows(warning)) == 4
    assert rows(warning)[-1]["TRSTEP"] == "G"
    assert rows(failure)[-1]["TRSTEP"] == "R" and rows(failure)[-1]["RETCODE"] == "0008"
    assert warning in {r["TRKORR"] for r in state["queues"]["PRD"]}
    assert failure not in {r["TRKORR"] for r in state["queues"]["PRD"]}
    assert failure in {r["TRKORR"] for r in state["queues"]["QAS"]}
    assert "Remaining phases were skipped." in (root/"log"/f"{failure}.txt").read_text()
    print("PASS RC 4 continues, RC 8 stops at XPRA and stays in QAS")
