"""Read-only CTS catalog, using standard RFC_READ_TABLE, never arbitrary SQL."""
import re

HEADER = ("TRKORR", "TRFUNCTION", "TRSTATUS", "TARSYSTEM", "AS4USER", "STRKORR")
FIELDS = {"E070":HEADER, "E07T":("TRKORR","LANGU","AS4TEXT"), "E071":("TRKORR","PGMID","OBJECT","OBJ_NAME")}
FIELDS.update({"TCEVERS":("VERSION","ACTIVE"),"TCERELE":("VERSION","TRANSLAYER","INTSYS","CONSYS"),
               "TCEDELI":("VERSION","FROMSYSTEM","FROMCLIENT","TOSYSTEM","INACTIVE"),"TCETARG":("VERSION","TARG_GROUP","TARSYSTEM","TARCLIENT")})
FIELDS["TPALOG"]=("TRKORR","TRCLI","TRSTEP","RETCODE","TRTIME","TARSYSTEM")
ID = re.compile(r"[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}")
STATUS = {"D":"Modifiable","L":"Protected","N":"Released (protected)","O":"Release started","R":"Released"}
TYPE = {"K":"Workbench","W":"Customizing","T":"Transport of copies"}

def read(conn, table, where="", limit=10000):
    fields=FIELDS[table]
    result=conn.call("RFC_READ_TABLE",QUERY_TABLE=table,DELIMITER=" ",ROWCOUNT=limit+1,
                     FIELDS=[{"FIELDNAME":f} for f in fields],OPTIONS=[{"TEXT":where}] if where else [])
    meta=result["FIELDS"]
    if [str(f["FIELDNAME"]).strip() for f in meta]!=list(fields):
        raise ValueError("RFC_TABLE_LAYOUT_MISMATCH")
    locations=[(int(f["OFFSET"]),int(f["LENGTH"])) for f in meta]
    if any(o<0 or n<1 or o+n>512 for o,n in locations) or any(a+n>b for (a,n),(b,_) in zip(locations,locations[1:])):
        raise ValueError("RFC_TABLE_LAYOUT_MISMATCH")
    data=result["DATA"]
    if len(data)>limit:
        raise ValueError("RFC_CATALOG_LIMIT")
    rows=[]
    for row in data:
        raw=row["WA"]
        if not isinstance(raw,str):raise ValueError("RFC_TABLE_LAYOUT_MISMATCH")
        raw=raw.ljust(512)
        rows.append({f:raw[o:o+n].strip() for f,(o,n) in zip(fields,locations)})
    return rows

def header(row,description):
    return dict(id=row["TRKORR"],type=TYPE.get(row["TRFUNCTION"],row["TRFUNCTION"]),
                status=STATUS.get(row["TRSTATUS"],"Unknown"),description=description,
                sourceSid=row["TRKORR"][:3],owner=row["AS4USER"],targetSystem=row["TARSYSTEM"])

def catalog_rows(conn, table, predicate, limit=10000):
    # RFC_READ_TABLE does not promise ordering, so ROWSKIPS can miss or duplicate
    # transport keys. Recursively split disjoint valid TRKORR prefixes instead.
    # Fail explicitly rather than returning a truncated catalog.
    def partition(prefix):
        where = predicate + (" AND TRKORR LIKE '" + prefix + "%'" if prefix else "")
        try:
            return read(conn, table, where, limit)
        except ValueError as exc:
            if str(exc) != "RFC_CATALOG_LIMIT" or len(prefix) >= 10:
                raise
            alphabet = "K" if len(prefix) == 3 else "ABCDEFGHIJKLMNOPQRSTUVWXYZ" if not prefix else "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
            rows = []
            for char in alphabet:
                rows.extend(partition(prefix + char))
            return rows
    rows = partition("")
    unique = {}
    for row in rows:
        key = row["TRKORR"]
        if ID.fullmatch(key):
            if key in unique and unique[key] != row:
                raise ValueError("RFC_CATALOG_INCONSISTENT")
            unique[key] = row
    return [unique[key] for key in sorted(unique)]

def catalog(conn):
    rows=catalog_rows(conn,"E070","STRKORR = ' '")
    texts=catalog_rows(conn,"E07T","LANGU = 'E'")
    descriptions={r["TRKORR"]:r["AS4TEXT"] for r in texts}
    return [header(r,descriptions.get(r["TRKORR"],"")) for r in rows
            if not r["STRKORR"] and ID.fullmatch(r["TRKORR"])]

def detail(conn,request):
    if not ID.fullmatch(request):raise ValueError("RFC_INVALID_REQUEST")
    condition="TRKORR = '"+request+"'"
    rows=read(conn,"E070",condition)
    if len(rows)!=1 or rows[0]["TRKORR"]!=request or rows[0]["STRKORR"]:
        raise ValueError("RFC_REQUEST_NOT_FOUND")
    texts=read(conn,"E07T",condition+" AND LANGU = 'E'")
    tasks=read(conn,"E070","STRKORR = '"+request+"'")
    objects=read(conn,"E071",condition)
    result=header(rows[0],texts[0]["AS4TEXT"] if texts else "")
    result.update(tasks=[header(r,"") for r in tasks if r["STRKORR"]==request],
                  objects=[dict(programId=r["PGMID"],objectType=r["OBJECT"],name=r["OBJ_NAME"]) for r in objects if r["TRKORR"]==request],
                  dependencies=[],dependenciesVerified=False)
    return result


def route_inventory(conn):
    versions=read(conn,"TCEVERS","ACTIVE = 'A'")
    if len(versions)!=1 or not re.fullmatch(r"[0-9]{4}",versions[0]["VERSION"]) or versions[0]["ACTIVE"]!="A":
        raise ValueError("RFC_ROUTE_VERSION_AMBIGUOUS")
    version=versions[0]["VERSION"]
    where="VERSION = '"+version+"'"
    consolidation=read(conn,"TCERELE",where)
    delivery=read(conn,"TCEDELI",where)
    groups=read(conn,"TCETARG",where)
    if any(r["VERSION"]!=version for r in consolidation+delivery+groups):
        raise ValueError("RFC_ROUTE_VERSION_MISMATCH")
    return dict(version=version,consolidation=consolidation,delivery=[r for r in delivery if not r["INACTIVE"]],groups=groups)

def check_return(response):
    """BAPIRET2: anything but success/info/warning is a refusal; authority and lock refusals are named."""
    ret=response["RETURN"]
    if not isinstance(ret,dict):
        raise ValueError("RFC_RELEASE_REJECTED")
    if str(ret.get("TYPE","")).strip() not in ("","S","I","W"):
        text=str(ret.get("MESSAGE","")).upper()
        if "AUTHORI" in text or "NO_AUTHORITY" in text:
            raise ValueError("RFC_RELEASE_NOT_AUTHORIZED")
        if "LOCK" in text or "ENQUEUE" in text:
            raise ValueError("RFC_RELEASE_LOCKED")
        raise ValueError("RFC_RELEASE_REJECTED")

def release(conn, request, sid):
    """Release an existing request only, never implicitly release its tasks."""
    if not ID.fullmatch(request) or request[:3]!=sid:
        raise ValueError("RFC_INVALID_REQUEST")
    before=detail(conn,request)
    if before["status"]=="Released":
        return before
    if before["status"] not in ("Modifiable","Protected") or any(t["status"]!="Released" for t in before["tasks"]):
        raise ValueError("RFC_RELEASE_PRECONDITIONS")
    response=conn.call("BAPI_CTREQUEST_RELEASE",REQUESTID=request,COMPLETE="",BATCH_MODE="")
    check_return(response)
    # Do not return success on an acknowledgement alone.
    after=detail(conn,request)
    if after["status"]!="Released":
        raise ValueError("RFC_RELEASE_UNCERTAIN")
    return after

def release_task(conn, request, task, sid):
    """Release one task of a request (BAPI_CTREQUEST_RELEASE with REQUESTID and TASKID), then re-read E070."""
    if not ID.fullmatch(request) or not ID.fullmatch(task) or request[:3]!=sid:
        raise ValueError("RFC_INVALID_REQUEST")
    def row():
        rows=[r for r in read(conn,"E070","TRKORR = '"+task+"'") if r["TRKORR"]==task]
        if len(rows)!=1 or rows[0]["STRKORR"]!=request:
            raise ValueError("RFC_REQUEST_NOT_FOUND")
        return rows[0]
    before=row()
    if before["TRSTATUS"]=="R":
        return header(before,"")
    if before["TRSTATUS"] not in ("D","L"):
        raise ValueError("RFC_RELEASE_PRECONDITIONS")
    check_return(conn.call("BAPI_CTREQUEST_RELEASE",REQUESTID=request,TASKID=task,COMPLETE="",BATCH_MODE=""))
    after=row()
    if after["TRSTATUS"]!="R":
        raise ValueError("RFC_RELEASE_UNCERTAIN")
    return header(after,"")
