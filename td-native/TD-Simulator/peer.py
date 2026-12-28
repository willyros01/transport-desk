"""Experimental direct RFC application-server peer; loopback and lab credentials only.
Protocol reference: saprfclib docs/protocol/handshake.md and framing.md.
Not a native JCo interoperability claim.
"""
import argparse
import hashlib
import hmac
import json
from pathlib import Path
import threading
import tempfile
from datetime import datetime, timezone
from transport_store import import_phases, HANA_CONTENT
import os
import secrets
import socketserver
import struct
import sys
import time
import traceback
from saprfclib.connection import _ab_scramble, _password_bytes
from saprfclib.invoke import tlv_record
from saprfclib.session import Session
from saprfclib.server import RfcServer
from saprfclib.types import FieldDesc, FunctionDesc, RFC_IMPORT, RFC_EXPORT, RFC_TABLES, TypeDesc
from saprfclib.metadata import BOOTSTRAP_GET_FUNCTION_INTERFACE
from saprfclib.codec import RFCTYPE_CHAR, RFCTYPE_TABLE, RFCTYPE_INT, RFCTYPE_NUM, RFCTYPE_STRUCTURE

MAX_FRAME = 1024 * 1024
def exact(sock, n):
    result = bytearray()
    while len(result) < n:
        part = sock.recv(n - len(result))
        if not part:
            raise EOFError
        result.extend(part)
    return bytes(result)

def receive(sock, expected=None):
    n = struct.unpack(">I", exact(sock, 4))[0]
    if not 2 <= n <= MAX_FRAME:
        raise ValueError("frame bounds")
    frame = exact(sock, n)
    if expected is not None and frame[:2] != expected:
        raise ValueError("unexpected phase")
    return frame

def send(sock, frame):
    sock.sendall(struct.pack(">I", len(frame)) + frame)

def header(kind, handle, index=1, reply=False):
    b = bytearray(80)
    b[:8] = struct.pack(">HHI", kind, 0x0200, 0xffff0000)
    b[40:48] = handle
    b[69:73] = b"4103"
    b[76:80] = struct.pack(">I", index if reply else 0xffff0000 | index)
    return bytes(b)

def records(values):
    return b"".join(tlv_record(tag, value) for tag, value in values) + tlv_record(0xffff)

def wide(s):
    return s.encode("utf-16-le")

def char(name, width, direction):
    return FieldDesc(name, RFCTYPE_CHAR,width,0,width*2,0,0,direction=direction)

ECHO = FunctionDesc("STFC_CONNECTION",[
    char("REQUTEXT",255,RFC_IMPORT),
    char("ECHOTEXT",255,RFC_EXPORT),
    char("RESPTEXT",255,RFC_EXPORT)])
DESCRIPTORS={"STFC_CONNECTION":ECHO,"RFCPING":FunctionDesc("RFCPING",[])}

def structure(name, fields):
    offset=0; result=[]
    for field,width in fields:
        f=char(field,width,RFC_EXPORT)
        f.nuc_offset=offset; f.uc_offset=offset*2
        offset+=width; result.append(f)
    return TypeDesc(name,result,offset,offset*2)

STRUCTURES={
    "TMSCSYS":structure("TMSCSYS",[("SYSNAM",10)]),
    "TMSBUFFER":structure("TMSBUFFER",[("TRKORR",20),("TARCLI",3),("AS4TEXT",60)]),
    "TPSTAT":structure("TPSTAT",[("TIMESTAMP",20),("TRKORR",20),("STATUS",1),("RETCODE",4)])
}
def table(name, typename):
    t=STRUCTURES[typename]
    return FieldDesc(name,RFCTYPE_TABLE,t.nuc_size,0,t.uc_size,0,0,
                     type_desc=t,direction=RFC_TABLES)
# Standard RFC names and minimum read-side lab schema; no claim of full DDIC fidelity.
STRUCTURES.update({
    "CTS_REQ":structure("CTS_REQ",[("REQUEST",20),("RETCODE",3)]),
    "TMW_TRACKLIST":structure("TMW_TRACKLIST",[("OBJ_NAME",128),("CLIENT",3),("A_DATE",8),("A_TIME",6),("OBJ_TYPE",1),("PROJECT",32),("STEP",1),("STATUS",1),("TEXT",60),("A_USER",12)]),
    "RFC_DB_FLD":structure("RFC_DB_FLD",[("FIELDNAME",30),("OFFSET",6),("LENGTH",6),("TYPE",1),("FIELDTEXT",60)]),
    "RFC_DB_OPT":structure("RFC_DB_OPT",[("TEXT",72)]),
    "TAB512":structure("TAB512",[("WA",512)]),
    "BAPIRET2":structure("BAPIRET2",[("TYPE",1),("ID",20),("NUMBER",3),("MESSAGE",220),("LOG_NO",20),("LOG_MSG_NO",6),("MESSAGE_V1",50),("MESSAGE_V2",50),("MESSAGE_V3",50),("MESSAGE_V4",50),("PARAMETER",32),("FIELD",30),("SYSTEM",10)])
})
for f in STRUCTURES["RFC_DB_FLD"].fields:
    if f.name in ("OFFSET","LENGTH"):f.rfctype=RFCTYPE_NUM
def integer(name):
    return FieldDesc(name,RFCTYPE_INT,4,0,4,0,0,direction=RFC_IMPORT)
def struct_param(name,typename,direction):
    t=STRUCTURES[typename]
    return FieldDesc(name,RFCTYPE_STRUCTURE,t.nuc_size,0,t.uc_size,0,0,type_desc=t,direction=direction)
DESCRIPTORS.update({
    "/SDF/TMW_MAINTAIN_TR_QUEUE":FunctionDesc("/SDF/TMW_MAINTAIN_TR_QUEUE",[char("IV_COMMAND",20,RFC_IMPORT),char("IV_SYSTEM",10,RFC_IMPORT),char("IV_REQUEST",20,RFC_IMPORT),char("IV_TARCLI",3,RFC_IMPORT),char("IV_MONITOR",1,RFC_IMPORT),char("EV_TP_RET_CODE",4,RFC_EXPORT)]),
    "CTS_API_IMPORT_CHANGE_REQUEST":FunctionDesc("CTS_API_IMPORT_CHANGE_REQUEST",[char("SYSTEM",3,RFC_IMPORT),char("CLIENT",3,RFC_IMPORT),char("RETCODE",3,RFC_EXPORT),char("MESSAGE",80,RFC_EXPORT),table("REQUESTS","CTS_REQ")]),
    "BAPI_CTREQUEST_RELEASE":FunctionDesc("BAPI_CTREQUEST_RELEASE",[
        char("REQUESTID",20,RFC_IMPORT),char("TASKID",20,RFC_IMPORT),char("COMPLETE",1,RFC_IMPORT),char("BATCH_MODE",1,RFC_IMPORT),struct_param("RETURN","BAPIRET2",RFC_EXPORT)]),
    "TMW_CFG_READ_CONFIGURATION":FunctionDesc("TMW_CFG_READ_CONFIGURATION",[
        char("IV_LOCAL_DOMAIN",1,RFC_IMPORT),char("IV_ONLY_ACTIVE",1,RFC_IMPORT),char("IV_ALL_SYSTEMS",1,RFC_IMPORT),table("TT_SYS","TMSCSYS")]),
    "TMW_GET_LOCAL_TP_BUFFER":FunctionDesc("TMW_GET_LOCAL_TP_BUFFER",[char("IV_SYSTEM",10,RFC_IMPORT),table("ET_TPBUFFER","TMW_TRACKLIST")]),
    "RFC_READ_TABLE":FunctionDesc("RFC_READ_TABLE",[char("QUERY_TABLE",30,RFC_IMPORT),char("DELIMITER",1,RFC_IMPORT),integer("ROWCOUNT"),table("FIELDS","RFC_DB_FLD"),table("OPTIONS","RFC_DB_OPT"),table("DATA","TAB512")])
})
LAB_TABLES={
    "TPALOG":([("TRKORR",20),("TRCLI",3),("TRSTEP",1),("RETCODE",4),("TRTIME",14),("TARSYSTEM",10)],[]),
    "TCETARG":([("VERSION",4),("TARG_GROUP",10),("TARSYSTEM",10),("TARCLIENT",3)],[["0001","/QA","QAS","200"]]),
    "TCEVERS":([("VERSION",4),("ACTIVE",1)],[["0001","A"],["0002","M"]]),
    "TCERELE":([("VERSION",4),("TRANSLAYER",4),("INTSYS",10),("CONSYS",10)],[["0001","ZDEV","DEV","QAS"],["0002","ZDEV","DEV","PRD"]]),
    "TCEDELI":([("VERSION",4),("FROMSYSTEM",10),("FROMCLIENT",3),("TOSYSTEM",10),("INACTIVE",1)],[["0001","QAS","200","PRD",""],["0001","DEV","100","PRD","X"]]),
    "E070":([("TRKORR",20),("TRFUNCTION",1),("TRSTATUS",1),("TARSYSTEM",10),("AS4USER",12),("STRKORR",20)],
            [["DEVK900101","K","R","QAS","ALICE",""],["DEVK900102","S","R","","BOB","DEVK900101"],["DEVK900103","K","D","QAS","ALICE",""],
             ["DEVK090110","K","R","QAS","HANS",""],["DEVK090111","K","R","QAS","HANS",""]]),  # HANA (HTA) lab transports: numbers below the generated ones (DEVK100000+)
    "E07T":([("TRKORR",20),("LANGU",1),("AS4TEXT",60)],[["DEVK900101","E","Pricing report update"],["DEVK900103","E","Unreleased report"],
             ["DEVK090110","E","HANA sales views (HTA)"],["DEVK090111","E","HANA finance views (HTA)"]]),
    "E071":([("TRKORR",20),("PGMID",4),("OBJECT",4),("OBJ_NAME",120)],[["DEVK900101","R3TR","PROG","ZPRICING"],
             ["DEVK090110","R3TR","HOTA","ZLAB.SALES"],["DEVK090110","LIMU","HOTO","ZLAB.SALES:CV_SALES.calculationview"],
             ["DEVK090111","R3TR","HOTA","ZLAB.FINANCE"],["DEVK090111","LIMU","HOTO","ZLAB.FINANCE:CV_LEDGER.calculationview"]])
}
# A second, separate TMS domain for the BW lab landscape (BWD -> BWQ -> BWP): its own systems, routes, transport
# directory, queues and lab transports. BW objects carry the after-import method RS_AFTER_IMPORT (step R).
BW_TABLES={
    "TPALOG":LAB_TABLES["TPALOG"],
    "TCETARG":([("VERSION",4),("TARG_GROUP",10),("TARSYSTEM",10),("TARCLIENT",3)],[]),
    "TCEVERS":([("VERSION",4),("ACTIVE",1)],[["0001","A"]]),
    "TCERELE":([("VERSION",4),("TRANSLAYER",4),("INTSYS",10),("CONSYS",10)],[["0001","ZBWD","BWD","BWQ"]]),
    "TCEDELI":([("VERSION",4),("FROMSYSTEM",10),("FROMCLIENT",3),("TOSYSTEM",10),("INACTIVE",1)],[["0001","BWQ","200","BWP",""]]),
    "E070":([("TRKORR",20),("TRFUNCTION",1),("TRSTATUS",1),("TARSYSTEM",10),("AS4USER",12),("STRKORR",20)],[
        ["BWDK900009","K","R","BWQ","ELENA",""],["BWDK900001","K","R","BWQ","ALICE",""],["BWDK900002","K","R","BWQ","BOB",""],
        ["BWDK900003","K","R","BWQ","CAROL",""],["BWDK900004","K","R","BWQ","DAN",""],["BWDK900005","K","R","BWQ","ALICE",""],
        ["BWDK900006","K","R","BWQ","ALICE",""],["BWDK900007","K","D","BWQ","ALICE",""]]),
    "E07T":([("TRKORR",20),("LANGU",1),("AS4TEXT",60)],[
        ["BWDK900009","E","BW lab commissioning test"],["BWDK900001","E","Sales DataStore object and transformation"],
        ["BWDK900002","E","Daily sales load process chain"],["BWDK900003","E","Finance InfoProvider from ECC source"],
        ["BWDK900004","E","Inventory InfoCube update"],["BWDK900005","E","Sales DTP filter change"],
        ["BWDK900006","E","Billing transformation correction"],["BWDK900007","E","Purchasing model (in development)"]]),
    "E071":([("TRKORR",20),("PGMID",4),("OBJECT",4),("OBJ_NAME",120)],[
        ["BWDK900009","R3TR","ADSO","ZLAB_TEST"],
        ["BWDK900001","R3TR","ADSO","ZSD_O01"],["BWDK900001","R3TR","TRFN","0SD_O01_TRFN_ZSD"],["BWDK900001","R3TR","DTPA","DTP_ZSD_O01"],
        ["BWDK900002","R3TR","RSPC","ZSD_DAILY_LOAD"],["BWDK900002","R3TR","DTPA","DTP_ZSD_DAILY"],
        ["BWDK900003","R3TR","ADSO","ZFI_O01"],["BWDK900003","R3TR","TRFN","0FI_GL_14_ZFI_O01"],
        ["BWDK900004","R3TR","CUBE","ZIC_C03"],["BWDK900005","R3TR","DTPA","DTP_ZSD_FILTER"],
        ["BWDK900006","R3TR","TRFN","0BILL_ZSD_BILL"],["BWDK900007","R3TR","ADSO","ZMM_O01"]])
}
class Domain:
    """One TMS transport domain of the lab: systems in delivery order, routes and lab tables."""
    def __init__(self, name, systems, tables, initial, outcome_system):
        self.name, self.systems, self.tables, self.initial, self.outcome_system = name, systems, tables, initial, outcome_system
        self.next = {sid: (systems[i+1][0], systems[i+1][1]) for i, (sid, _) in enumerate(systems[:-1]) if i > 0}
        self.release = (systems[1][0], systems[1][1])
ERP_DOMAIN=Domain("DOMAIN_TD",[("DEV","100"),("QAS","200"),("PRD","300")],LAB_TABLES,
    {"systems":["DEV","QAS","PRD"],"queues":{"QAS":[{"TRKORR":"DEVK900101","TARCLI":"200","AS4TEXT":"Pricing report update"},
      {"TRKORR":"DEVK090110","TARCLI":"200","AS4TEXT":"HANA sales views (HTA)"},{"TRKORR":"DEVK090111","TARCLI":"200","AS4TEXT":"HANA finance views (HTA)"}]},
     "lab_import_outcomes":{"DEVK090111":"hana-deployment-failure"}},"QAS")
BW_DOMAIN=Domain("DOMAIN_BW",[("BWD","100"),("BWQ","200"),("BWP","300")],BW_TABLES,
    {"systems":["BWD","BWQ","BWP"],"queues":{"BWQ":[dict(TRKORR=r[0],TARCLI="200",AS4TEXT=t[2]) for r,t in zip(BW_TABLES["E070"][1],BW_TABLES["E07T"][1]) if r[2]=="R"]},
     "lab_import_outcomes":{"BWDK900003":"after-import-failure","BWDK900004":"warning"}},"BWQ")
BW_KINDS=frozenset({"ADSO","CUBE","ODSO","IOBJ","TRFN","DTPA","RSPC","ISTD","RSDS","TRCS","HCPR"})

def db_read(req,state,tables=LAB_TABLES):
    import re
    table_name=req["QUERY_TABLE"].strip()
    layout,values=tables[table_name]
    values=values+state.get("catalog",{}).get(table_name,[])
    rows=[dict(zip([f for f,_ in layout],row)) for row in values]
    if table_name=="TPALOG":rows=state.get("logs",[])
    if table_name=="E070":
        for row in rows:
            if row["TRKORR"] in state.get("released",[]):row["TRSTATUS"]="R"
    for option in req.get("OPTIONS",[]):
        for clause in option["TEXT"].strip().split(" AND "):
            match=re.fullmatch(r"(TRKORR|STRKORR|LANGU|ACTIVE|VERSION) = '([A-Z0-9 ]*)'",clause)
            prefix=re.fullmatch(r"TRKORR LIKE '([A-Z0-9]{1,10})%'",clause)
            if prefix:
                rows=[r for r in rows if r["TRKORR"].startswith(prefix[1])]
                continue
            if not match:raise ValueError("unsupported lab query")
            rows=[r for r in rows if r[match[1]]==match[2].strip()]
    fields=[r["FIELDNAME"].strip() for r in req["FIELDS"]]
    widths=dict(layout);offset=0;meta=[]
    for f in fields:
        n=widths[f];meta.append(dict(FIELDNAME=f,OFFSET=str(offset),LENGTH=str(n),TYPE="C",FIELDTEXT=""));offset+=n
    return dict(FIELDS=meta,DATA=[dict(WA="".join(r[f].ljust(widths[f]) for f in fields)) for r in rows[:req.get("ROWCOUNT",10000)]])

def gfi_row(field, pos):
    def fixed(s,n): return wide(s.ljust(n))
    return (fixed({RFC_IMPORT:"I",RFC_EXPORT:"E",RFC_TABLES:"T"}[field.direction],1)
            +fixed(field.name,30)+fixed(field.type_desc.name if field.type_desc else "",30)+fixed("",30)+fixed("u" if field.type_desc else "I" if field.rfctype==RFCTYPE_INT else "C",1)
            +struct.pack("<IIII",pos,0,field.uc_length,0)
            +fixed("",21)+fixed("",79)+fixed("",1))

def _tables(cfg): return getattr(cfg,"tables",LAB_TABLES)
def _domain(cfg): return getattr(cfg,"domain",ERP_DOMAIN)

def dispatch(tlv, state, cfg):
    name=RfcServer._read_func_name(tlv)
    if name=="RFCPING":
        return records([(0x0500,b""),(0x0420,b"\0"*4)])
    if name=="RFC_GET_FUNCTION_INTERFACE":
        req=RfcServer._deserialize_request(tlv,BOOTSTRAP_GET_FUNCTION_INTERFACE)
        desc=DESCRIPTORS.get(req.get("FUNCNAME","").strip())
        if desc is not None:
            rows=[gfi_row(f,i+1) for i,f in enumerate(desc.parameters)]
            return records([(0x0500,b""),(0x0420,b"\0"*4),
                (0x0301,wide("PARAMS")),(0x0330,struct.pack(">I",1)),
                (0x0302,struct.pack(">II",402,len(rows))),
                *[(0x0304,r) for r in rows]])
    if name=="RFC_GET_STRUCTURE_DEFINITION":
        req=RfcServer._deserialize_request(tlv,FunctionDesc(name,[char("TABNAME",30,RFC_IMPORT)]))
        desc=STRUCTURES.get(req.get("TABNAME","").strip())
        if desc:
            rows=[wide(desc.name.ljust(30))+wide(f.name.ljust(30))+
                  struct.pack("<HHHHHHHH",i+1,0,f.uc_offset,0,f.uc_length,0,0,0)+wide("N" if f.rfctype==RFCTYPE_NUM else "C")
                  for i,f in enumerate(desc.fields)]
            return records([(0x0500,b""),(0x0420,b"\0"*4),
                (0x0301,wide("FIELDS")),(0x0330,struct.pack(">I",1)),
                (0x0302,struct.pack(">II",138,len(rows))),*[(0x0304,r) for r in rows]])
    if name=="/SDF/TMW_MAINTAIN_TR_QUEUE":
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name]);rid=req["IV_REQUEST"].strip()
        code="0012"
        if req["IV_COMMAND"].strip()=="ADDTOBUFFER" and req["IV_SYSTEM"].strip()==cfg.sid and req["IV_TARCLI"].strip()==cfg.client:
            with cfg.lock:
                state=cfg.read_state()
                if (not cfg.transport_store or cfg.transport_store.validate(rid)) and any(r[0]==rid and not r[5] and (r[2]=="R" or rid in state.get("released",[])) for r in _tables(cfg)["E070"][1]+state.get("catalog",{}).get("E070",[])):
                    queue=state["queues"].setdefault(cfg.sid,[])
                    if not any(r["TRKORR"]==rid and r["TARCLI"]==cfg.client for r in queue):
                        queue.append(dict(TRKORR=rid,TARCLI=cfg.client,AS4TEXT="Transport request"))
                    cfg.write_state(state);code="0000"
        return RfcServer({})._build_response(DESCRIPTORS[name],dict(EV_TP_RET_CODE=code))
    if name=="CTS_API_IMPORT_CHANGE_REQUEST":
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name]); items=req["REQUESTS"]
        # Several requests are imported one after another in the order given, each with its own TPALOG steps.
        codes=["008"]*len(items);message="Not eligible for import"
        completed = False
        after_import_error = ""
        # One tp call: every step row of this call carries its start time and the RFC user (SLOG/ALOG files).
        tp_start = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        with cfg.lock:
            state=cfg.read_state();queue=state["queues"].get(cfg.sid,[])
            if req["SYSTEM"].strip()==cfg.sid and req["CLIENT"].strip()==cfg.client and items:
                for i,item in enumerate(items):
                    rid=item["REQUEST"].strip();matched=[r for r in queue if r["TRKORR"]==rid and r["TARCLI"]==cfg.client]
                    if len(matched)==1 and (not cfg.transport_store or cfg.transport_store.validate(rid)):
                        objects=[row[1:] for row in _tables(cfg)["E071"][1]+state.get("catalog",{}).get("E071",[]) if row[0]==rid]
                        outcome = state.get("lab_import_outcomes", {}).get(rid) if cfg.sid == _domain(cfg).outcome_system else None
                        failed = False
                        bw = sorted({obj[1] for obj in objects} & BW_KINDS)
                        for step in import_phases(objects):
                            rc, note = "0000", ""
                            if outcome == "warning" and step == "I":
                                rc, note = "0004", "Warning: target object already exists. The import continued."
                            if outcome == "failure" and step == "R":
                                rc, note = "0008", "Error: simulated XPRA could not update required configuration. Remaining phases were skipped."
                            hana = sorted({obj[1] for obj in objects} & HANA_CONTENT)
                            if step == "R" and hana and not bw:
                                packages = " ".join(obj[2] for obj in objects if obj[1] in ("HOTA", "AMHC"))
                                note = "SAP HANA Deployment of package(s) " + packages
                                if outcome == "hana-deployment-failure":
                                    rc = "0008"
                                    note += "\nDeployment of SAP HANA objects failed for package(s) " + packages + " (lab: activation error in " + cfg.sid + ")"
                                    after_import_error = "Errors occurred during SAP HANA Deployment of " + packages
                            if step == "R" and bw:
                                note = "Start of the after-import method RS_AFTER_IMPORT for object type(s) " + " ".join(bw) + " (Activation Mode)"
                                if outcome == "after-import-failure":
                                    rc = "0008"
                                    note += ("\nSource system ECCCLNT800 has no mapping to a source system in " + cfg.sid +
                                             " (conversion of logical system names, table RSLOGSYSMAP)\nErrors occurred during post-handling RS_AFTER_IMPORT for " + " ".join(bw) + " L")
                                    after_import_error = "Errors occurred during post-handling RS_AFTER_IMPORT for " + " ".join(bw)
                            row = {
                                "TRKORR": rid, "TRCLI": cfg.client, "TRSTEP": step,
                                "RETCODE": rc, "TARSYSTEM": cfg.sid,
                                "TRTIME": datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S"),
                                "TPSTART": tp_start, "TPUSER": getattr(cfg, "user", "") or "TDLAB",
                            }
                            if note:
                                row["lab_note"] = note
                            state.setdefault("logs", []).append(row)
                            if rc == "0008":
                                failed = True
                                break
                        completed = True
                        if not failed:
                            queue.remove(matched[0])
                            if cfg.sid in _domain(cfg).next:
                                nxt, nxt_client = _domain(cfg).next[cfg.sid]
                                state["queues"].setdefault(nxt, []).append(dict(matched[0], TARCLI=nxt_client))
                            codes[i] = "000"
                if completed:
                    cfg.write_state(state)
                    message = "Imported" if all(c == "000" for c in codes) else (after_import_error or "Check the target import logs for failed requests")
        code="000" if codes and all(c=="000" for c in codes) else "008"
        return RfcServer({})._build_response(DESCRIPTORS[name],dict(RETCODE=code,MESSAGE=message,REQUESTS=[dict(REQUEST=x["REQUEST"],RETCODE=c) for x,c in zip(items,codes)]))
    if name=="BAPI_CTREQUEST_RELEASE":
        # Like SAP: REQUESTID alone releases the request (its tasks must be released first); REQUESTID with
        # TASKID releases that task of the request. Every release is recorded; a released request joins the
        # import queue of the next system (QAS) as the transport system does after export.
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name])
        transport=req["REQUESTID"].strip();task=req.get("TASKID","").strip()
        with cfg.lock:
            state=cfg.read_state()
            headers=_tables(cfg)["E070"][1]+state.get("catalog",{}).get("E070",[])
            released=state.setdefault("released",[])
            status=lambda r:"R" if r[0] in released else r[2]
            request_row=next((r for r in headers if r[0]==transport and not r[5]),None)
            if req.get("COMPLETE","").strip() or cfg.sid!=_domain(cfg).systems[0][0] or request_row is None:
                result={"TYPE":"E","MESSAGE":"Request not eligible for release"}
            elif task:
                task_row=next((r for r in headers if r[0]==task and r[5]==transport),None)
                if task_row is None or status(request_row) not in ("D","L"):
                    result={"TYPE":"E","MESSAGE":"Task not eligible for release"}
                else:
                    if status(task_row)!="R":
                        released.append(task)
                        state.setdefault("release_log",[]).append(dict(request=transport,task=task,at=datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")))
                        cfg.write_state(state)
                    result={"TYPE":"S","MESSAGE":"Task released"}
            elif status(request_row) not in ("D","L","R") or any(status(r)!="R" for r in headers if r[5]==transport):
                result={"TYPE":"E","MESSAGE":"Request not eligible for release"}
            else:
                if status(request_row)!="R":
                    released.append(transport)
                    desc=next((r[2] for r in _tables(cfg)["E07T"][1]+state.get("catalog",{}).get("E07T",[]) if r[0]==transport),"Transport request")
                    state["queues"].setdefault(_domain(cfg).release[0],[]).append(dict(TRKORR=transport,TARCLI=_domain(cfg).release[1],AS4TEXT=desc))
                    state.setdefault("release_log",[]).append(dict(request=transport,task="",at=datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")))
                    cfg.write_state(state)
                result={"TYPE":"S","MESSAGE":"Released"}
        return RfcServer({})._build_response(DESCRIPTORS[name],{"RETURN":result})
    if name=="RFC_READ_TABLE":
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name])
        return RfcServer({})._build_response(DESCRIPTORS[name],db_read(req,state,_tables(cfg)))
    if name=="TMW_CFG_READ_CONFIGURATION":
        return RfcServer({})._build_response(DESCRIPTORS[name],{"TT_SYS":[{"SYSNAM":sid} for sid in state["systems"]]})
    if name=="TMW_GET_LOCAL_TP_BUFFER":
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name])
        rows=state["queues"].get(req["IV_SYSTEM"].strip(),[])
        return RfcServer({})._build_response(DESCRIPTORS[name],{"ET_TPBUFFER":[dict(OBJ_NAME=r["TRKORR"],CLIENT=r["TARCLI"],TEXT=r["AS4TEXT"]) for r in rows]})
    if name=="STFC_CONNECTION":
        req=RfcServer._deserialize_request(tlv,ECHO)
        return RfcServer({})._build_response(ECHO,{"ECHOTEXT":req["REQUTEXT"],"RESPTEXT":"RFC lab"})
    return records([(0x0402,wide("Function is not implemented in this lab"))])

class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        s = self.request
        s.settimeout(8)
        cfg = self.server
        handle = f"{secrets.randbelow(90000000)+10000000:08d}".encode()
        try:
            ni = receive(s, b"\x02\x03")
            if len(ni) != 64:
                raise ValueError("NI version length")
            response = bytearray(64)
            response[:2] = b"\x02\x03"
            response[20:24] = b"4103"
            response[28:30] = b"\x00\x0f"
            response[54:58] = b"\x06\xfb\xff\xff"
            send(s, response)
            receive(s, b"\x06\x01")
            send(s, header(0x0601, handle))
            receive(s, b"\x06\x0f")
            receive(s, b"\x06\x05")
            send(s, header(0x0605, handle))
            logon = receive(s, b"\x06\xcb")
            if logon[40:48] != handle or logon[80:92] != "RFC000000000".encode("cp037"):
                raise ValueError("logon envelope")
            tags = Session._parse_tlv(logon[92:])
            raw = tags.get(0x0117, b"")
            body = bytearray(raw[4:])
            if len(raw) >= 5:
                _ab_scramble(body, int.from_bytes(raw[:4], "little"))
            valid = (len(raw) >= 5 and
                     hmac.compare_digest(tags.get(0x0111,b"").upper(), cfg.user.encode()) and
                     hmac.compare_digest(tags.get(0x0114,b""), cfg.client.encode()) and
                     cfg.password.check(bytes(body)))
            if not valid:
                send(s, header(0x06cb, handle, reply=True) + records([(0x0402,wide("Logon rejected"))]))
                return
            token = secrets.token_bytes(16)
            auth = [(0x0101,bytes.fromhex("0101010504010003")),
                    (0x0450,wide(cfg.sid)), (0x0451,wide("LAB")),
                    (0x0452,wide(cfg.sysnr)),(0x0453,wide("localhost")),
                    (0x0008,wide(f"localhost_{cfg.sid}_{cfg.sysnr}")),
                    (0x0012,wide("758")),(0x0013,wide("793")),
                    (0x0150,wide(cfg.user)),(0x0151,wide(cfg.client)),
                    (0x0152,wide("E")),(0x0514,token),(0x0420,b"\0"*4)]
            send(s, header(0x06cb, handle, reply=True) + records(auth))
            for i in range(1000):
                request = receive(s, b"\x06\xcb")
                if request[40:48] != handle:
                    raise ValueError("conversation mismatch")
                try:
                    reply = dispatch(request[80:], cfg.read_state(), cfg)
                except Exception as error:
                    # Answer with an RFC error instead of silently dropping the
                    # connection, so TD can show a reason; detail goes to the log.
                    reply = failure_reply(cfg, request[80:], error)
                send(s, header(0x06cb, handle, index=2, reply=True) + reply)
        except (EOFError, OSError, ValueError):
            return

def failure_reply(cfg, tlv, error):
    try:
        name = RfcServer._read_func_name(tlv)
    except Exception:
        name = "an unknown function"
    if not isinstance(error, ValueError):
        print(f"{datetime.now().isoformat(timespec='seconds')} {cfg.sid} could not process {name}:", flush=True)
        traceback.print_exception(error, file=sys.stdout)
        sys.stdout.flush()
    text = str(error) if isinstance(error, ValueError) else type(error).__name__
    # Return code 1 with a message: the client reports it as SYSTEM_FAILURE with this text.
    return records([(0x0402, wide(f"Lab {cfg.sid} could not process {name}: {text}"[:200])), (0x0420, struct.pack(">I", 1))])

def password_file():
    return Path.home()/".td-rfc-lab"/"tdlab-password.json"

class LabPassword:
    """The RFC user's password, kept as Basis keeps it in SU01: set by the first logon (TD setup's
    "Save and test"), then required. Only a salted scrypt hash is stored (file mode 0600); the
    file is read at every logon, so deleting it (Reset TDLAB password) lets the next logon set it again."""
    N, R, P = 2**14, 8, 1
    def __init__(self, file=None, preset=None):
        self.file = Path(file) if file else password_file()
        self.lock = threading.Lock()
        if preset is not None:
            with self.lock: self._store(_password_bytes(preset))
    def _digest(self, secret, salt, n=N, r=R, p=P):
        return hashlib.scrypt(secret, salt=salt, n=n, r=r, p=p, dklen=32)
    def _store(self, secret):
        salt = secrets.token_bytes(16)
        record = {"scheme": "scrypt", "n": self.N, "r": self.R, "p": self.P, "salt": salt.hex(), "hash": self._digest(secret, salt).hex()}
        self.file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(dir=self.file.parent)
        try:
            with os.fdopen(fd, "w") as out: json.dump(record, out)
            os.chmod(name, 0o600); os.replace(name, self.file)
        finally:
            if os.path.exists(name): os.unlink(name)
    def check(self, secret):
        """True when the logon's password matches; the first logon (no hash yet) sets it."""
        if not secret: return False
        with self.lock:
            try: record = json.loads(self.file.read_text())
            except FileNotFoundError:
                self._store(secret)
                print(f"{datetime.now().isoformat(timespec='seconds')} TDLAB password set by the first logon.", flush=True)
                return True
            except (OSError, ValueError):
                return False
            try:
                given = self._digest(secret, bytes.fromhex(record["salt"]), record["n"], record["r"], record["p"])
                return hmac.compare_digest(given, bytes.fromhex(record["hash"]))
            except (KeyError, TypeError, ValueError):
                return False

class Peer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    def __init__(self, port, sid, sysnr, client, user, password, state_file=None, transport_store=None, lock=None, domain=None):
        """password: the LabPassword shared by all systems; domain: the TMS domain (ERP by default, or BW)."""
        self.domain=domain or ERP_DOMAIN
        self.tables=self.domain.tables
        self.sid,self.sysnr,self.client,self.user,self.password = sid,sysnr,client,user.upper(),password
        self.state_file=Path(state_file) if state_file else None
        self.transport_store=transport_store
        self.lock=lock or threading.RLock()
        self.heartbeat=time.monotonic()
        self.state=json.loads(json.dumps(self.domain.initial))
        if self.state_file and not self.state_file.exists():
            self.state_file.parent.mkdir(parents=True,exist_ok=True)
            with self.state_file.open("x") as f: json.dump(self.state,f)
        if self.transport_store:self.transport_store.sync(self.read_state(),self.tables)
        super().__init__(("127.0.0.1",port),Handler)
    def service_actions(self):
        # serve_forever calls this on every loop turn; the supervisor watches it.
        self.heartbeat=time.monotonic()
    def read_state(self):
        with self.lock:
            return json.loads(self.state_file.read_text()) if self.state_file else self.state
    def write_state(self, state):
        with self.lock:
            if self.transport_store:self.transport_store.sync(state,self.tables)
            if self.state_file:
                fd,name=tempfile.mkstemp(dir=self.state_file.parent)
                try:
                    with os.fdopen(fd,"w") as f:
                        json.dump(state,f);f.flush();os.fsync(f.fileno())
                    os.replace(name,self.state_file)
                finally:
                    if os.path.exists(name):os.unlink(name)
            self.state=state

if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--sid",required=True,choices=["DEV","QAS","PRD"])
    p.add_argument("--sysnr",required=True)
    p.add_argument("--client",required=True)
    p.add_argument("--port",type=int,required=True)
    p.add_argument("--state-file",required=True)
    a=p.parse_args()
    with Peer(a.port,a.sid,a.sysnr,a.client,os.environ.get("TD_LAB_RFC_USER","TDLAB"),LabPassword(preset=os.environ.pop("TD_LAB_RFC_PASSWORD",None)),a.state_file) as peer:
        peer.serve_forever()
