"""Experimental direct RFC application-server peer; loopback and lab credentials only.
Protocol reference: saprfclib docs/protocol/handshake.md and framing.md.
Not a native JCo interoperability claim.
"""
import argparse
import hmac
import json
from pathlib import Path
import threading
import tempfile
from datetime import datetime, timezone
import os
import secrets
import socketserver
import struct
from saprfclib.connection import _ab_scramble, _password_bytes
from saprfclib.invoke import tlv_record
from saprfclib.session import Session
from saprfclib.server import RfcServer
from saprfclib.types import FieldDesc, FunctionDesc, RFC_IMPORT, RFC_EXPORT, RFC_TABLES, TypeDesc
from saprfclib.metadata import BOOTSTRAP_GET_FUNCTION_INTERFACE
from saprfclib.codec import RFCTYPE_CHAR, RFCTYPE_TABLE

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
DESCRIPTORS.update({
    "TMS_MGR_IMPORT_TR_REQUEST":FunctionDesc("TMS_MGR_IMPORT_TR_REQUEST",[
        char("IV_SYSTEM",10,RFC_IMPORT),char("IV_REQUEST",20,RFC_IMPORT),char("IV_CLIENT",3,RFC_IMPORT),
        char("EV_TP_RET_CODE",4,RFC_EXPORT),char("EV_TPSTAT_KEY",20,RFC_EXPORT)]),
    "TMS_MGR_READ_TP_LOGTAB":FunctionDesc("TMS_MGR_READ_TP_LOGTAB",[
        char("IV_SYSTEM",10,RFC_IMPORT),char("IV_READ_TPSTAT",1,RFC_IMPORT),table("TT_TPSTAT","TPSTAT")]),
    "TMS_CFG_READ_CONFIGURATION":FunctionDesc("TMS_CFG_READ_CONFIGURATION",[table("TT_SYS","TMSCSYS")]),
    "TMS_MGR_READ_TRANSPORT_QUEUE":FunctionDesc("TMS_MGR_READ_TRANSPORT_QUEUE",[char("IV_SYSTEM",10,RFC_IMPORT),char("IV_COLLECT_DATA",1,RFC_IMPORT),table("TT_BUFFER","TMSBUFFER")])
})

def gfi_row(field, pos):
    def fixed(s,n): return wide(s.ljust(n))
    return (fixed({RFC_IMPORT:"I",RFC_EXPORT:"E",RFC_TABLES:"T"}[field.direction],1)
            +fixed(field.name,30)+fixed(field.type_desc.name if field.type_desc else "",30)+fixed("",30)+fixed("u" if field.type_desc else "C",1)
            +struct.pack("<IIII",pos,0,field.uc_length,0)
            +fixed("",21)+fixed("",79)+fixed("",1))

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
                  struct.pack("<HHHHHHHH",i+1,0,f.uc_offset,0,f.uc_length,0,0,0)+wide("C")
                  for i,f in enumerate(desc.fields)]
            return records([(0x0500,b""),(0x0420,b"\0"*4),
                (0x0301,wide("FIELDS")),(0x0330,struct.pack(">I",1)),
                (0x0302,struct.pack(">II",138,len(rows))),*[(0x0304,r) for r in rows]])
    if name=="TMS_CFG_READ_CONFIGURATION":
        return RfcServer({})._build_response(DESCRIPTORS[name],{"TT_SYS":[{"SYSNAM":sid} for sid in state["systems"]]})
    if name=="TMS_MGR_READ_TRANSPORT_QUEUE":
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name])
        if req.get("IV_SYSTEM","").strip() not in ("DEV","QAS","PRD"):
            return records([(0x0402,wide("Unknown SAP system"))])
        return RfcServer({})._build_response(DESCRIPTORS[name],{"TT_BUFFER":state["queues"].get(req["IV_SYSTEM"].strip(),[])})
    if name=="TMS_MGR_IMPORT_TR_REQUEST":
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name])
        target,transport,client=(req[k].strip() for k in ("IV_SYSTEM","IV_REQUEST","IV_CLIENT"))
        with cfg.lock:
            state=cfg.read_state()
            queue=state["queues"].get(target,[])
            match=next((r for r in queue if r["TRKORR"]==transport and r["TARCLI"]==client),None)
            if match is None:
                return records([(0x0402,wide("Request not in target queue"))])
            key=datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S%f")
            state.setdefault("logs",{}).setdefault(target,[]).append({"TIMESTAMP":key,"TRKORR":transport,"STATUS":"F","RETCODE":"0000"})
            queue.remove(match)
            if target=="QAS":
                state["queues"].setdefault("PRD",[]).append({**match,"TARCLI":"300"})
            cfg.write_state(state)
        return RfcServer({})._build_response(DESCRIPTORS[name],{"EV_TP_RET_CODE":"0000","EV_TPSTAT_KEY":key})
    if name=="TMS_MGR_READ_TP_LOGTAB":
        req=RfcServer._deserialize_request(tlv,DESCRIPTORS[name])
        return RfcServer({})._build_response(DESCRIPTORS[name],{"TT_TPSTAT":state.get("logs",{}).get(req["IV_SYSTEM"].strip(),[])})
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
                     hmac.compare_digest(body, _password_bytes(cfg.password)))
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
                reply = dispatch(request[80:], cfg.read_state(), cfg)
                send(s, header(0x06cb, handle, index=2, reply=True) + reply)
        except (EOFError, OSError, ValueError):
            return

class Peer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    def __init__(self, port, sid, sysnr, client, user, password, state_file=None):
        self.sid,self.sysnr,self.client,self.user,self.password = sid,sysnr,client,user.upper(),password
        self.state_file=Path(state_file) if state_file else None
        self.lock=threading.RLock()
        self.state={"systems":["DEV","QAS","PRD"],"queues":{"QAS":[{"TRKORR":"DEVK900101","TARCLI":"200","AS4TEXT":"Pricing report update"}]}}
        if self.state_file and not self.state_file.exists():
            self.state_file.parent.mkdir(parents=True,exist_ok=True)
            with self.state_file.open("x") as f: json.dump(self.state,f)
        super().__init__(("127.0.0.1",port),Handler)
    def read_state(self):
        with self.lock:
            return json.loads(self.state_file.read_text()) if self.state_file else self.state
    def write_state(self, state):
        with self.lock:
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
    with Peer(a.port,a.sid,a.sysnr,a.client,os.environ["TD_LAB_RFC_USER"],os.environ["TD_LAB_RFC_PASSWORD"],a.state_file) as peer:
        peer.serve_forever()
