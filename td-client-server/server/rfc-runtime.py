"""Transport Desk RFC runtime. Local subprocess framing is not the SAP wire protocol."""
import json
import os
import sys
import saprfclib

STANDARD = {
    "LANDSCAPE": "TMS_CFG_READ_CONFIGURATION",
    "QUEUE": "TMS_MGR_READ_TRANSPORT_QUEUE",
    "CATALOG": "RFC_READ_TABLE",
    "DETAIL": "RFC_READ_TABLE",
    "IMPORT": "TMS_MGR_IMPORT_TR_REQUEST",
    "STATUS": "TMS_MGR_READ_TP_LOGTAB",
    "LOG": "TR_READ_GLOBAL_INFO_OF_REQUEST",
    "RELEASE": "TRINT_RELEASE_REQUEST",
    "ADD_QUEUE": "TMS_MGR_MAINTAIN_TR_QUEUE",
}

def execute(cfg, request):
    options = dict(ashost=cfg["host"], sysnr=cfg["sysnr"], client=cfg["client"],
                   user=cfg["user"], passwd=cfg["password"], read_timeout=15)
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
        if op=="CAPABILITIES":
            # Read-only probes establish connectivity, not mutation compatibility.
            # Do not unlock commissioning until every required mapping is verified.
            checks = {}
            for name, params, table in (
                ("LANDSCAPE", {}, "TT_SYS"),
                ("QUEUE", {"IV_SYSTEM": cfg["sid"], "IV_COLLECT_DATA": "X"}, "TT_BUFFER"),
                ("STATUS", {"IV_SYSTEM": cfg["sid"], "IV_READ_TPSTAT": "X"}, "TT_TPSTAT"),
            ):
                try:
                    result = conn.call(STANDARD[name], **params)
                    checks[name] = isinstance(result.get(table), list)
                except Exception:
                    checks[name] = False
            pending = ["LANDSCAPE_ROUTES", "CATALOG", "DETAIL", "LOG", "RELEASE", "ADD_QUEUE", "IMPORT_INTERFACE"]
            return dict(reply, operation=op, ready=False, checks=checks, pending=pending)
        if op=="LANDSCAPE":
            result=conn.call(STANDARD[op])
            return dict(reply,operation=op,standardFunction=STANDARD[op],rows=result["TT_SYS"])
        if op=="QUEUE":
            result=conn.call(STANDARD[op],IV_SYSTEM=request["target"].split("/")[0],IV_COLLECT_DATA="X")
            return dict(reply,operation=op,standardFunction=STANDARD[op],rows=result["TT_BUFFER"])
        if op=="IMPORT":
            if request.get("force"): raise ValueError("STANDARD_RFC_OPERATION_NOT_VALIDATED")
            sid,client=request["target"].split("/")
            result=conn.call(STANDARD[op],IV_SYSTEM=sid,IV_REQUEST=request["transportId"],IV_CLIENT=client)
            key=str(result.get("EV_TPSTAT_KEY","")).strip()
            if not key: raise ValueError("SAP_IMPORT_UNCERTAIN")
            return dict(reply,operation=op,tpKey=key)
        if op=="STATUS":
            result=conn.call(STANDARD[op],IV_SYSTEM=request["target"].split("/")[0],IV_READ_TPSTAT="X")
            return dict(reply,operation=op,rows=result["TT_TPSTAT"])
        # Other mutations remain blocked until their interfaces are mapped.
        raise ValueError("STANDARD_RFC_OPERATION_NOT_VALIDATED")
    finally:
        conn.close()

if __name__=="__main__":
    try:
        cfg=json.loads(os.environ.pop("TD_RFC_CONFIG"))
        request=json.loads(os.environ.pop("TD_RFC_CALL"))
        print("TD_RFC_V1 "+json.dumps(execute(cfg,request),default=str))
    except Exception as exc:
        code=str(exc) if isinstance(exc,ValueError) and str(exc) in {"RFC_WRONG_SYSTEM","STANDARD_RFC_OPERATION_NOT_VALIDATED"} else "RFC_RUNTIME_FAILURE"
        print("RFC_ERROR "+code,file=sys.stderr)
        sys.exit(2)
