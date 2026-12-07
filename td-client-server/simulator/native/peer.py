"""Experimental direct RFC application-server peer; loopback and lab credentials only.
Protocol reference: saprfclib docs/protocol/handshake.md and framing.md.
Not a native JCo interoperability claim.
"""
import argparse
import hmac
import os
import secrets
import socketserver
import struct
from saprfclib.connection import _ab_scramble, _password_bytes
from saprfclib.invoke import tlv_record
from saprfclib.session import Session
from saprfclib.server import RfcServer
from saprfclib.types import FieldDesc, FunctionDesc, RFC_IMPORT, RFC_EXPORT
from saprfclib.metadata import BOOTSTRAP_GET_FUNCTION_INTERFACE
from saprfclib.codec import RFCTYPE_CHAR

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

def gfi_row(field, pos):
    def fixed(s,n): return wide(s.ljust(n))
    return (fixed("I" if field.direction==RFC_IMPORT else "E",1)
            +fixed(field.name,30)+fixed("",30)+fixed("",30)+fixed("C",1)
            +struct.pack("<IIII",pos,0,field.uc_length,0)
            +fixed("",21)+fixed("",79)+fixed("",1))

def dispatch(tlv):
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
                reply = dispatch(request[80:])
                send(s, header(0x06cb, handle, index=2, reply=True) + reply)
        except (EOFError, OSError, ValueError):
            return

class Peer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    def __init__(self, port, sid, sysnr, client, user, password):
        self.sid,self.sysnr,self.client,self.user,self.password = sid,sysnr,client,user.upper(),password
        super().__init__(("127.0.0.1",port),Handler)

if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--sid",required=True,choices=["DEV","QAS","PRD"])
    p.add_argument("--sysnr",required=True)
    p.add_argument("--client",required=True)
    p.add_argument("--port",type=int,required=True)
    a=p.parse_args()
    with Peer(a.port,a.sid,a.sysnr,a.client,os.environ["TD_LAB_RFC_USER"],os.environ["TD_LAB_RFC_PASSWORD"]) as peer:
        peer.serve_forever()
