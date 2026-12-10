"""Private, authenticated loopback service management (not SAP RFC)."""
import json, hmac, time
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

def start_control(peer, done, token, port=8781, peers=None, health=None):
    """peers: the three RFC listeners (for the credential hand-off);
    health: callable returning the supervisor's view of each part."""
    peers = peers or [peer]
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
                elif self.path=="/generate" and self.command=="POST":
                    length=int(self.headers.get("Content-Length","0"))
                    if not 0<length<=1024:raise ValueError("Invalid request.")
                    count=json.loads(self.rfile.read(length))["count"]
                    if type(count)!=int or not 1<=count<=500:raise ValueError("Choose 1–500 transports.")
                    with peer.lock:
                        state=peer.read_state();seed,rows=generate(state,count,None);peer.write_state(state)
                    result={"generated":len(rows),"seed":seed}
                elif self.path=="/lab-credential" and self.command=="POST":
                    # Local hand-off of the lab RFC logon to TD Server on this computer.
                    # Loopback callers with the control token only; never logged.
                    if self.client_address[0]!="127.0.0.1":
                        self.send_error(403);return
                    result={"user":peer.user,"password":peer.password,
                            "systems":[{"sid":p.sid,"client":p.client,"sysnr":p.sysnr,"host":"127.0.0.1","port":p.server_address[1]} for p in peers]}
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
