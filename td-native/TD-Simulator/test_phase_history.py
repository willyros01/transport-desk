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
  assert ''.join(r['TRSTEP'] for r in state['logs'] if r['TARSYSTEM']==sid)=='LHAITRG'
 text=(root/'log'/(rid+'.txt')).read_text()
 assert 'PRD/300' in text and 'QAS/200' in text and 'ZTEST' in text
 print('PASS two target imports, object-specific phase history, text file')
