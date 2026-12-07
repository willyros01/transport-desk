"""Transport Desk RFC runtime. Local subprocess framing is not the SAP wire protocol."""
import json
import os
import sys
import saprfclib
from rfc_catalog import catalog, detail, route_inventory, release

from rfc_catalog import ID
from rfc_import import import_request, logs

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
            if ID.fullmatch(str(r["OBJ_NAME"]).strip()) and str(r["CLIENT"]).strip()==client]

def execute(cfg, request):
    options = dict(ashost=cfg["host"], sysnr=cfg["sysnr"], client=cfg["client"],
                   user=cfg["user"], passwd=cfg["password"], strict_params=True, max_retries=0, read_timeout=3600 if request["operation"]=="IMPORT" else 15)
    if cfg.get("port"): options["port"]=int(cfg["port"])
    if cfg.get("snc"):
        options.update(snc_partnername=cfg["sncPartner"],snc_lib=cfg["sncLib"])
        if cfg.get("sncName"): options["snc_myname"]=cfg["sncName"]
    conn = saprfclib.connect(**options)
    try:
        a = conn.get_connection_attributes()
        if (a.sys_id,a.client)!=(cfg["sid"],cfg["client"]):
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
        if op=="IMPORT":
            if request["target"]!=cfg["sid"]+"/"+cfg["client"] or request.get("force"):
                raise ValueError("RFC_IMPORT_TARGET_NOT_LOCAL")
            return dict(reply,operation=op,result=import_request(conn,request["transportId"],cfg["sid"],cfg["client"],read_queue(conn,request["target"])))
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
            checks["STATUS"]=False
            return dict(reply,operation=op,ready=False,checks=checks,
                        pending=["LANDSCAPE_ROUTES","QUEUE","DETAIL_LIVE","LOG","RELEASE","ADD_QUEUE","IMPORT_INTERFACE","STATUS"])
        # The former TMS_MGR_* interfaces are normal ABAP functions, not
        # externally callable RFC contracts. Never dispatch those mutations.
        raise ValueError("STANDARD_RFC_OPERATION_NOT_VALIDATED")
    finally:
        conn.close()

if __name__=="__main__":
    try:
        cfg=json.loads(os.environ.pop("TD_RFC_CONFIG"))
        request=json.loads(os.environ.pop("TD_RFC_CALL"))
        print("TD_RFC_V1 "+json.dumps(execute(cfg,request),default=str))
    except Exception as exc:
        code=str(exc) if isinstance(exc,ValueError) and str(exc) in {"RFC_WRONG_SYSTEM","STANDARD_RFC_OPERATION_NOT_VALIDATED","RFC_IMPORT_TARGET_NOT_LOCAL","RFC_IMPORT_NOT_IN_QUEUE","RFC_IMPORT_EXISTING_HISTORY","RFC_IMPORT_UNCERTAIN"} else "RFC_RUNTIME_FAILURE"
        print("RFC_ERROR "+code,file=sys.stderr)
        sys.exit(2)
