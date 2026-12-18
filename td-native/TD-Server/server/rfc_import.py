"""Standard CTS API import, with target-local identity and independent tp log evidence."""
import re
from collections import Counter
from rfc_catalog import read, ID

def logs(conn, request, sid, client):
    if not ID.fullmatch(request): raise ValueError("RFC_INVALID_REQUEST")
    rows=read(conn,"TPALOG","TRKORR = '"+request+"'")
    return [r for r in rows if r["TRKORR"]==request and r["TRCLI"].strip() in (client,"")
            and r["TARSYSTEM"] in (sid,sid+"."+client) and r["TRSTEP"] not in ("E","e","f")]

def import_request(conn, request, sid, client, queue):
    if not ID.fullmatch(request): raise ValueError("RFC_INVALID_REQUEST")
    matches=[x for x in queue if x["TRKORR"]==request and x["TARCLI"] in (client,"")]
    if len(matches)!=1: raise ValueError("RFC_IMPORT_NOT_IN_QUEUE")
    before=logs(conn,request,sid,client)
    if before: raise ValueError("RFC_IMPORT_EXISTING_HISTORY")
    result=conn.call("CTS_API_IMPORT_CHANGE_REQUEST",SYSTEM=sid,CLIENT=client,REQUESTS=[{"REQUEST":request,"RETCODE":""}])
    rows=result["REQUESTS"]
    if len(rows)!=1 or str(rows[0]["REQUEST"]).strip()!=request:
        raise ValueError("RFC_IMPORT_UNCERTAIN")
    overall=str(result["RETCODE"]).strip()
    per_request=str(rows[0]["RETCODE"]).strip()
    after=logs(conn,request,sid,client)
    counts=Counter(tuple(sorted(x.items())) for x in before)
    added=[]
    for row in after:
        key=tuple(sorted(row.items()))
        if counts[key]: counts[key]-=1
        else: added.append(row)
    if not added or any(not re.fullmatch(r"\d{1,4}",r["RETCODE"]) or not re.fullmatch(r"\d{14}",r["TRTIME"]) for r in added):
        raise ValueError("RFC_IMPORT_UNCERTAIN")
    # API status codes are not tp return codes. Both must be verified.
    code=max(int(r["RETCODE"]) for r in added)
    if overall!="000" or per_request!="000":
        if code<8: raise ValueError("RFC_IMPORT_UNCERTAIN")
    return dict(apiCode=overall,requestCode=per_request,code=code,steps=added,message=str(result["MESSAGE"]).strip())

def _added(before, after):
    counts=Counter(tuple(sorted(x.items())) for x in before)
    added=[]
    for row in after:
        key=tuple(sorted(row.items()))
        if counts[key]: counts[key]-=1
        else: added.append(row)
    return added

def import_requests(conn, requests, sid, client, queue):
    """Import several queued requests into one target in ONE CTS API call, in the order given (approval order).

    Every request must be in the target queue and have no earlier import history. TD does not
    re-sort them: SAP's tp decides the import sequence. Evidence is read per request from
    TPALOG afterwards; a request without new log rows is reported as uncertain and must not
    be redispatched automatically.
    """
    if not requests or len(set(requests))!=len(requests) or any(not ID.fullmatch(r) for r in requests):
        raise ValueError("RFC_INVALID_REQUEST")
    order=[x["TRKORR"] for x in queue if x["TARCLI"] in (client,"")]
    for request in requests:
        if order.count(request)!=1: raise ValueError("RFC_IMPORT_NOT_IN_QUEUE")
    ordered=list(requests)
    before={r:logs(conn,r,sid,client) for r in ordered}
    if any(before.values()): raise ValueError("RFC_IMPORT_EXISTING_HISTORY")
    result=conn.call("CTS_API_IMPORT_CHANGE_REQUEST",SYSTEM=sid,CLIENT=client,REQUESTS=[{"REQUEST":r,"RETCODE":""} for r in ordered])
    rows=result["REQUESTS"]
    overall=str(result["RETCODE"]).strip()
    answered={str(x["REQUEST"]).strip():str(x["RETCODE"]).strip() for x in rows}
    outcome=[]
    for request in ordered:
        try:
            if request not in answered: raise ValueError("RFC_IMPORT_UNCERTAIN")
            added=_added(before[request],logs(conn,request,sid,client))
            if not added or any(not re.fullmatch(r"\d{1,4}",r["RETCODE"]) or not re.fullmatch(r"\d{14}",r["TRTIME"]) for r in added):
                raise ValueError("RFC_IMPORT_UNCERTAIN")
            code=max(int(r["RETCODE"]) for r in added)
            # The batch code covers all requests; each request needs its own success code and new TPALOG rows.
            if answered[request]!="000" and code<8: raise ValueError("RFC_IMPORT_UNCERTAIN")
            outcome.append(dict(transportId=request,apiCode=overall,requestCode=answered[request],code=code,steps=added,message=str(result["MESSAGE"]).strip()))
        except ValueError as failure:
            outcome.append(dict(transportId=request,uncertain=True,error=str(failure)))
    return dict(order=ordered,requests=outcome)

def imported(conn, requests, sid, client):
    """Which of these requests already have import history in this target (TPALOG)."""
    return [r for r in requests if ID.fullmatch(r) and logs(conn,r,sid,client)]

def add_queue(conn, request, sid, client, read_queue):
    """Optional SAP-delivered ST-PI interface; do not reinitialize an existing entry."""
    if not ID.fullmatch(request): raise ValueError("RFC_INVALID_REQUEST")
    target=sid+"/"+client
    if any(x["TRKORR"]==request for x in read_queue(conn,target)):
        return dict(transportId=request,target=target,alreadyQueued=True)
    reply=conn.call("/SDF/TMW_MAINTAIN_TR_QUEUE",IV_COMMAND="ADDTOBUFFER",IV_SYSTEM=sid,
                    IV_REQUEST=request,IV_TARCLI=client,IV_MONITOR="X")
    if not re.fullmatch(r"0{1,4}",str(reply["EV_TP_RET_CODE"]).strip()):
        raise ValueError("RFC_QUEUE_ADD_REJECTED")
    if sum(x["TRKORR"]==request for x in read_queue(conn,target))!=1:
        raise ValueError("RFC_QUEUE_ADD_UNCERTAIN")
    return dict(transportId=request,target=target,alreadyQueued=False)
