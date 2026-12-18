"""Transport Desk RFC runtime. Local subprocess framing is not the SAP wire protocol."""
import errno
import json
import os
import socket
import sys
import saprfclib
from saprfclib import exceptions as rfc_errors
from rfc_catalog import catalog, detail, route_inventory, release, release_task

from rfc_catalog import ID
from rfc_import import import_request, import_requests, imported, logs, add_queue
from rfc_catalog import read

def discover_systems(conn):
    result=conn.call("TMW_CFG_READ_CONFIGURATION",IV_LOCAL_DOMAIN="X",IV_ONLY_ACTIVE="X",IV_ALL_SYSTEMS="X")
    rows=result["TT_SYS"]
    if not isinstance(rows,list):raise ValueError("RFC_INVALID_SYSTEMS")
    return sorted({str(r["SYSNAM"]).strip() for r in rows if len(str(r["SYSNAM"]).strip())==3})

def read_queue(conn,target):
    sid,client=target.split("/")
    result=conn.call("TMW_GET_LOCAL_TP_BUFFER",IV_SYSTEM=sid)
    rows=result["ET_TPBUFFER"]
    if not isinstance(rows,list):raise ValueError("RFC_INVALID_QUEUE")
    return [dict(TRKORR=str(r["OBJ_NAME"]).strip(),TARCLI=str(r["CLIENT"]).strip(),
                 AS4TEXT=str(r["TEXT"]).strip()) for r in rows
            if ID.fullmatch(str(r["OBJ_NAME"]).strip()) and str(r["CLIENT"]).strip() in (client,"")]
# 0.5.7.2: without extended transport control (CTC=0) SAP's import buffer has no client on its entries: such an entry is
# in the queue of the target too. Before, TD left it out and then said "absent from the target queue".

CURRENT={"function":""}

class Tracked:
    """Remember the function module being called, so a failure can name it."""
    def __init__(self, conn): self._conn=conn
    def call(self, name, **fields):
        CURRENT["function"]=name
        if name=="CTS_API_IMPORT_CHANGE_REQUEST": CURRENT["dispatched"]=True
        return self._conn.call(name, **fields)
    def __getattr__(self, name): return getattr(self._conn, name)

def execute(cfg, request):
    options = dict(ashost=cfg["host"], sysnr=cfg["sysnr"], client=cfg["client"],
                   user=cfg["user"], passwd=cfg["password"], strict_params=True, max_retries=0, read_timeout=3600 if request["operation"] in ("IMPORT","IMPORT_BATCH") else 15)
    if cfg.get("port"): options["port"]=int(cfg["port"])
    if cfg.get("snc"):
        options.update(snc_partnername=cfg["sncPartner"],snc_lib=cfg["sncLib"])
        if cfg.get("sncName"): options["snc_myname"]=cfg["sncName"]
    CURRENT["stage"]="connect"
    conn = Tracked(saprfclib.connect(**options))
    CURRENT["stage"]="call"
    try:
        a = conn.get_connection_attributes()
        if (a.sys_id,a.client)!=(cfg["sid"],cfg["client"]):
            CURRENT["actual"]=str(a.sys_id)[:3]+"/"+str(a.client)[:3]
            raise ValueError("RFC_WRONG_SYSTEM")
        conn.ping()
        reply=dict(protocol="sap-rfc",sid=a.sys_id,client=a.client)
        op=request["operation"]
        if op=="PING": return dict(reply,pingVerified=True)
        if op=="DISCOVER":
            return dict(reply,operation=op,systems=discover_systems(conn),routeInventory=route_inventory(conn))
        if op=="QUEUE":
            return dict(reply,operation=op,rows=read_queue(conn,request["target"]))
        if op=="CATALOG":
            return dict(reply,operation=op,requests=catalog(conn))
        if op=="DETAIL":
            return dict(reply,operation=op,request=detail(conn,request["transportId"]))
        if op=="RELEASE":
            return dict(reply,operation=op,request=release(conn,request["transportId"],cfg["sid"]))
        if op=="RELEASE_TASK":
            return dict(reply,operation=op,task=release_task(conn,request["transportId"],request["taskId"],cfg["sid"]))
        if op=="IMPORT":
            if request["target"]!=cfg["sid"]+"/"+cfg["client"]:
                raise ValueError("RFC_IMPORT_TARGET_NOT_LOCAL")
            return dict(reply,operation=op,result=import_request(conn,request["transportId"],cfg["sid"],cfg["client"],read_queue(conn,request["target"])))
        if op=="IMPORT_BATCH":
            if request["target"]!=cfg["sid"]+"/"+cfg["client"]:
                raise ValueError("RFC_IMPORT_TARGET_NOT_LOCAL")
            return dict(reply,operation=op,results=import_requests(conn,request["transportIds"],cfg["sid"],cfg["client"],read_queue(conn,request["target"])))
        if op=="OBJECTS":
            return dict(reply,operation=op,objects={rid:[dict(programId=r["PGMID"],objectType=r["OBJECT"],name=r["OBJ_NAME"]) for r in read(conn,"E071","TRKORR = '"+rid+"'") if r["TRKORR"]==rid] for rid in request["transportIds"] if ID.fullmatch(rid)})
        if op=="IMPORTED":
            if request["target"]!=cfg["sid"]+"/"+cfg["client"]:raise ValueError("RFC_IMPORT_TARGET_NOT_LOCAL")
            return dict(reply,operation=op,imported=imported(conn,request["transportIds"],cfg["sid"],cfg["client"]))
        if op=="ADD_QUEUE":
            if request["target"]!=cfg["sid"]+"/"+cfg["client"]:raise ValueError("RFC_IMPORT_TARGET_NOT_LOCAL")
            return dict(reply,operation=op,result=add_queue(conn,request["transportId"],cfg["sid"],cfg["client"],read_queue))
        if op=="LOG":
            if request["target"]!=cfg["sid"]+"/"+cfg["client"]:raise ValueError("RFC_IMPORT_TARGET_NOT_LOCAL")
            return dict(reply,operation=op,rows=logs(conn,request["transportId"],cfg["sid"],cfg["client"]))
        if op=="CAPABILITIES":
            try:
                catalog(conn)
                checks={"CATALOG":True}
            except Exception:
                checks={"CATALOG":False}
            try:
                systems=discover_systems(conn)
                checks["LANDSCAPE"]=cfg["sid"] in systems
            except Exception:
                checks["LANDSCAPE"]=False
            try:
                read_queue(conn,request.get("target",cfg["sid"]+"/"+cfg["client"]))
                checks["QUEUE"]=True
            except Exception:
                checks["QUEUE"]=False
            try:
                read(conn,"TPALOG","TRKORR = 'ZZZK000000'")
                checks["LOG"]=True
            except Exception: checks["LOG"]=False
            for key,fm,required in [
                ("RELEASE_INTERFACE","BAPI_CTREQUEST_RELEASE",{"REQUESTID","RETURN"}),
                ("IMPORT_INTERFACE","CTS_API_IMPORT_CHANGE_REQUEST",{"SYSTEM","CLIENT","REQUESTS","RETCODE","MESSAGE"}),
                ("ADD_QUEUE_INTERFACE","/SDF/TMW_MAINTAIN_TR_QUEUE",{"IV_COMMAND","IV_SYSTEM","IV_REQUEST","IV_TARCLI","EV_TP_RET_CODE"})]:
                try:
                    from saprfclib.metadata import get_function_desc
                    desc=get_function_desc(conn._conn,fm)
                    checks[key]=required.issubset({f.name for f in desc.parameters})
                except Exception: checks[key]=False
            pending=[k for k,v in checks.items() if not v]
            return dict(reply,operation=op,ready=not pending,checks=checks,pending=pending)
        # The former TMS_MGR_* interfaces are normal ABAP functions, not
        # externally callable RFC contracts. Never dispatch those mutations.
        raise ValueError("STANDARD_RFC_OPERATION_NOT_VALIDATED")
    finally:
        conn.close()

KNOWN={"RFC_RELEASE_PRECONDITIONS","RFC_RELEASE_REJECTED","RFC_RELEASE_UNCERTAIN","RFC_RELEASE_NOT_AUTHORIZED","RFC_RELEASE_LOCKED","RFC_REQUEST_NOT_FOUND","RFC_WRONG_SYSTEM","STANDARD_RFC_OPERATION_NOT_VALIDATED","RFC_IMPORT_TARGET_NOT_LOCAL","RFC_IMPORT_NOT_IN_QUEUE","RFC_IMPORT_EXISTING_HISTORY","RFC_IMPORT_UNCERTAIN","RFC_QUEUE_ADD_REJECTED","RFC_QUEUE_ADD_UNCERTAIN"}

def classify(exc):
    """Turn a failure into a plain category. Never echo credentials or raw SAP text."""
    if isinstance(exc,ValueError) and str(exc) in KNOWN: return str(exc)
    if isinstance(exc,rfc_errors.LogonError): return "RFC_LOGON_FAILED"
    if isinstance(exc,(rfc_errors.AbapApplicationError,rfc_errors.AbapSystemFailure)):
        text=" ".join(str(getattr(exc,k,"") or "") for k in ("key","message","msg_class","msg_number")).upper()
        if CURRENT.get("stage")=="connect":
            return "RFC_LOGON_FAILED" if ("PASSWORD" in text or "LOCKED" in text or "LOGON" in text) else "RFC_NOT_AUTHORIZED"
        if "AUTH" in text or "NO_AUTHORITY" in text: return "RFC_NOT_AUTHORIZED"
        if "FU_NOT_FOUND" in text or "NOT FOUND" in text or "NOT_FOUND" in text: return "RFC_FUNCTION_NOT_FOUND"
        return "RFC_SAP_ERROR"
    if isinstance(exc,rfc_errors.IncompleteDescriptorError): return "RFC_FUNCTION_NOT_FOUND"
    cause=exc
    if isinstance(exc,rfc_errors.CommunicationError) and exc.original_exception is not None: cause=exc.original_exception
    if isinstance(cause,(socket.timeout,TimeoutError)): return "RFC_TIMEOUT"
    if isinstance(cause,socket.gaierror): return "RFC_HOST_UNKNOWN"
    if isinstance(cause,ConnectionRefusedError): return "RFC_UNREACHABLE"
    if isinstance(cause,OSError) and cause.errno in (errno.EHOSTUNREACH,errno.ENETUNREACH,errno.EHOSTDOWN): return "RFC_NO_ROUTE"
    if isinstance(cause,ConnectionError): return "RFC_CONNECTION_LOST"
    if isinstance(exc,rfc_errors.CommunicationError):
        if CURRENT.get("function") and CURRENT.get("stage")=="call" and "aborted" in str(exc).lower(): return "RFC_FUNCTION_NOT_FOUND"
        return "RFC_CONNECTION_LOST"
    if isinstance(cause,OSError): return "RFC_CONNECTION_LOST"
    return "RFC_RUNTIME_FAILURE"

if __name__=="__main__":
    try:
        cfg=json.loads(os.environ.pop("TD_RFC_CONFIG"))
        request=json.loads(os.environ.pop("TD_RFC_CALL"))
        print("TD_RFC_V1 "+json.dumps(execute(cfg,request),default=str))
    except Exception as exc:
        code=classify(exc)
        detail={"function":CURRENT.get("function",""),"stage":CURRENT.get("stage",""),"dispatched":CURRENT.get("dispatched",False)}
        if CURRENT.get("actual"): detail["actual"]=CURRENT["actual"]
        print("RFC_ERROR "+code,file=sys.stderr)
        print("RFC_DETAIL "+json.dumps(detail),file=sys.stderr)
        sys.exit(2)
