"""Private, authenticated loopback service management (not SAP RFC)."""
import json, hmac, time, base64
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from generator import generate

class WatchedHTTPServer(ThreadingHTTPServer):
    """HTTP server whose serve_forever loop leaves a heartbeat for the supervisor."""
    daemon_threads = True
    def __init__(self, *args, **kwargs):
        self.heartbeat = time.monotonic()
        super().__init__(*args, **kwargs)
    def service_actions(self):
        self.heartbeat = time.monotonic()

def start_control(peer, done, token, port=8781, health=None, bw=None):
    """health: callable returning the supervisor's view of each part."""
    class Handler(BaseHTTPRequestHandler):
        timeout = 10
        def log_message(self,*args): pass
        def handle_action(self):
            if self.headers.get("Host")!=f"127.0.0.1:{port}" or not hmac.compare_digest(self.headers.get("Authorization",""),"Bearer "+token):
                self.send_error(403);return
            try:
                if self.path=="/status" and self.command=="GET":
                    result={"running":True,"instances":[{"sid":s,"client":c,"port":p} for s,c,p in [("DEV","100",3300),("QAS","200",3301),("PRD","300",3302)]]}
                    if health:result["parts"]=health()
                    if bw:result["bw"]=bw.status()
                elif self.path=="/backup" and self.command=="GET":
                    # Only the authenticated live simulator can export its data. Never scan a real SAP directory.
                    files={};total=0
                    def add(name, file):
                        nonlocal total
                        if not file.is_file() or file.is_symlink():return
                        data=file.read_bytes();total+=len(data)
                        if total>40*1024*1024:raise ValueError("Simulator backup exceeds 40 MB.")
                        files[name]=base64.b64encode(data).decode("ascii")
                    def trans(prefix, root):
                        marker=root/".td-simulator"
                        if marker.is_symlink() or marker.read_text()!="TD simulator only\n":raise ValueError("Not a simulator transport directory.")
                        add(prefix+"/.td-simulator",marker)
                        for d in ("actlog","bin","buffer","cofiles","data","log","olddata","sapnames"):
                            folder=root/d
                            if folder.is_dir() and not folder.is_symlink():
                                for file in folder.iterdir():add(prefix+"/"+d+"/"+file.name,file)
                    from contextlib import nullcontext
                    with peer.lock, (bw.guard if bw else nullcontext()), (bw.lock if bw else nullcontext()):
                        folder=peer.state_file.parent
                        for name in ("state.json","state-bw.json","tdlab-password.json","bw-landscape.json"):
                            add(name,folder/name)
                        # RFC password lives in the lab home, including when the custom state path is used.
                        add("tdlab-password.json",peer.password.file)
                        for service in ("sso","tickets","ctms"):
                            for name in ("config.json","data.json","service-key-import.json","service-key-export-only.json"):
                                add(service+"/"+name,folder/service/name)
                            for name in ("root.crt","root.key","server.crt","server.key"):
                                add(service+"/tls/"+name,folder/service/"tls"/name)
                        root=peer.transport_store.root
                        trans("trans",root)
                        if (root/"domain-BW"/".td-simulator").is_file():trans("trans/domain-BW",root/"domain-BW")
                    result={"files":files}
                elif self.path=="/generate" and self.command=="POST":
                    length=int(self.headers.get("Content-Length","0"))
                    if not 0<length<=1024:raise ValueError("Invalid request.")
                    count=json.loads(self.rfile.read(length))["count"]
                    if type(count)!=int or not 1<=count<=500:raise ValueError("Choose 1–500 transports.")
                    with peer.lock:
                        state=peer.read_state();seed,rows=generate(state,count,None);peer.write_state(state)
                    result={"generated":len(rows),"seed":seed}
                elif self.path=="/bw" and self.command=="POST" and bw:
                    length=int(self.headers.get("Content-Length","0"))
                    if not 0<length<=1024:raise ValueError("Invalid request.")
                    enabled=json.loads(self.rfile.read(length)).get("enabled")
                    if type(enabled)!=bool:raise ValueError("Choose on or off.")
                    try:result=bw.switch(enabled)
                    except OSError as error:raise ValueError(f"The BW landscape could not start: port {getattr(error,'td_port','')} is in use.")
                elif self.path=="/stop" and self.command=="POST":
                    result={"stopping":True};done.set()
                else:self.send_error(404);return
                data=json.dumps(result).encode();self.send_response(200)
            except (ValueError,KeyError,TypeError) as e:
                data=json.dumps({"error":str(e)}).encode();self.send_response(400)
            self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(data)
        do_GET=handle_action
        do_POST=handle_action
    return WatchedHTTPServer(("127.0.0.1",port),Handler)
