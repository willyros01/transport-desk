from pathlib import Path
"""Loopback-only lab SAP organizer; separate from TD and its RFC client."""
import html, secrets, hashlib, hmac, time, urllib.parse, threading, random
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
USERS=("ALICE","BOB","CAROL","DAN","ELENA")
def digest(password,salt):return hashlib.scrypt(password.encode(),salt=bytes.fromhex(salt),n=16384,r=8,p=1).hex()
def initialize(peer):
    with peer.lock:
        state=peer.read_state()
        if "organizerUsers" in state:return
        state["organizerUsers"]={}
        for user in USERS:
            password=secrets.token_urlsafe(18);salt=secrets.token_hex(16)
            state["organizerUsers"][user]={"salt":salt,"hash":digest(password,salt)}
            print(f"Organizer login {user}: {password} (lab only; save privately)",flush=True)
        peer.write_state(state)
def owned(peer,user):
    from peer import LAB_TABLES
    state=peer.read_state()
    rows=LAB_TABLES["E070"][1]+state.get("catalog",{}).get("E070",[])
    titles=dict((r[0],r[2]) for r in LAB_TABLES["E07T"][1]+state.get("catalog",{}).get("E07T",[]))
    return [(r[0], "R" if r[0] in state.get("released",[]) else r[2],titles.get(r[0],"")) for r in rows if not r[5] and r[4]==user]
def create(peer,user,title,kind,outcome="normal",xpra=False):
    if outcome not in ("normal", "warning", "failure"):
        raise ValueError("Choose a simulated import outcome.")
    if kind not in ('K','W','T') or not title.strip() or len(title)>60 or any(ord(ch)<32 for ch in title):raise ValueError("Enter a valid description and request type.")
    from peer import LAB_TABLES
    with peer.lock:
        state=peer.read_state();catalog=state.setdefault("catalog",{"E070":[],"E07T":[],"E071":[]});used={r[0] for r in LAB_TABLES["E070"][1]+catalog["E070"]}
        def new():
            while True:
                rid=f"DEVK{secrets.randbelow(800000)+100000:06d}"
                if rid not in used:used.add(rid);return rid
        rid=new();task=new();catalog["E070"].extend([[rid,kind,"D","QAS",user,""],[task,"S","D","",user,rid]]);catalog["E07T"].append([rid,"E",title.strip()]);catalog["E071"].append([rid,"R3TR",{"K":"PROG","W":"TABU","T":"CLAS"}[kind],f"ZLAB_{rid[-6:]}"])
        if xpra or outcome == "failure":
            catalog["E071"].append([rid, "R3TR", "XPRA", f"ZLAB_MIGRATE_{rid[-6:]}"])
        if outcome != "normal":
            state.setdefault("lab_import_outcomes", {})[rid] = outcome
        peer.write_state(state)
        return rid
def release(peer,user,rid):
    from peer import LAB_TABLES
    with peer.lock:
        state=peer.read_state(); catalog=state.get("catalog",{}); rows=LAB_TABLES["E070"][1]+catalog.get("E070",[])
        owner=next((r for r in rows if r[0]==rid and not r[5]),None)
        if not owner or owner[4]!=user or owner[2]!="D" or rid in state.get("released",[]):raise ValueError("Only the owner of a modifiable request can release it.")
        for r in catalog.get("E070",[]):
            if r[5]==rid:
                if r[4]!=user and r[2]!="R":raise ValueError("Another developer must release their task first.")
                r[2]="R"
        state.setdefault("released",[]).append(rid)
        title=next((r[2] for r in LAB_TABLES["E07T"][1]+catalog.get("E07T",[]) if r[0]==rid),"Transport request")
        state["queues"].setdefault("QAS",[]).append(dict(TRKORR=rid,TARCLI="200",AS4TEXT=title));peer.write_state(state)
def device_certificates():
    """Local lab bootstrap only; fixed public CA files, never an arbitrary file or private key."""
    import json, re, datetime
    from asn1crypto import x509, pem
    home=Path.home()
    candidates=[]
    try:
        cfg=json.loads((home/".transportdesk-client"/"runtime.json").read_text())
        candidates.append(("TD-root.crt",Path(cfg["caCert"])))
    except (OSError,ValueError,KeyError,TypeError):pass
    try:
        cfg=json.loads((home/".td-rfc-lab"/"sso"/"config.json").read_text())
        if cfg.get("enabled"):candidates.append(("TD-lab-sign-in-root.crt",home/".td-rfc-lab"/"sso"/"tls"/"root.crt"))
    except (OSError,ValueError,TypeError):pass
    result={}
    for name,file in candidates:
        try:
            if not file.is_file() or file.stat().st_size>256*1024:continue
            data=file.read_bytes()
            if b"PRIVATE KEY" in data:continue
            blocks=re.findall(br"-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----",data)
            for i,block in enumerate(blocks):
                kind,_,der=pem.unarmor(block)
                if kind!="CERTIFICATE":continue
                cert=x509.Certificate.load(der)
                now=datetime.datetime.now(datetime.timezone.utc)
                if not cert.ca or not cert['tbs_certificate']['validity']['not_before'].native<=now<=cert['tbs_certificate']['validity']['not_after'].native:continue
                fingerprint=hashlib.sha256(der).hexdigest().upper()
                if any(value[1]==fingerprint for value in result.values()):continue
                filename=name if i==0 else name.replace(".crt",f"-{i+1}.crt")
                result[filename]=(pem.armor("CERTIFICATE",der),fingerprint)
        except (OSError,ValueError,TypeError):continue
    return result

def serve(peer,port=8780):
    initialize(peer);sessions={};lock=threading.RLock();attempts={}
    esc=html.escape
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def session(self):
            cookie=next((s.strip()[4:] for s in self.headers.get("Cookie","").split(";") if s.strip().startswith("lab=")),"")
            with lock:
                item=sessions.get(cookie)
                return (cookie,item) if item and item[2]>time.monotonic() else ("",None)
        def render(self,msg="",cookie=None,action="",request=""):
            _,s=self.session()
            def feedback():
                return '<p class="action-feedback" role="status">'+esc(msg)+'</p>' if msg else ''
            status = feedback()
            if not s:
                form='<form method="post"><input type="hidden" name="action" value="login"><label>SAP user ID<input name="user" required></label><label>Password<input type="password" name="password" required></label><button>Sign in</button>'+status+'</form>'
            else:
                u,csrf,_=s;token='<input name="csrf" type="hidden" value="'+csrf+'">'
                form=f'<h2>My DEV transports · {esc(u)}</h2><form method="post">{token}<input type="hidden" name="action" value="logout"><button>Sign out</button></form><h2>Create transport</h2><form method="post">{token}<input name="action" type="hidden" value="create"><label>Description<input name="title" maxlength="60" required></label><label>Type<select name="kind"><option value="K">Workbench</option><option value="W">Customizing</option><option value="T">Transport of copies</option></select></label><label><input name="xpra" type="checkbox" value="yes"> Include a post-import program (XPRA)</label><label>Simulated QAS outcome<select name="outcome"><option value="normal">Normal</option><option value="warning">Warning (RC 4)</option><option value="failure">XPRA failure (RC 8)</option></select></label><button>Create request</button>{status if action=="create" else ''}</form><h2>My requests</h2>'
                for rid,status,title in owned(peer,u):
                    form+=f'<article id="request-{esc(rid)}"><b>{esc(rid)}</b> · {("Released" if status=="R" else "Modifiable")}<p>{esc(title)}</p>'
                    if status=="D":form+=f'<form method="post" action="/#request-{esc(rid)}">{token}<input name="action" type="hidden" value="release"><input name="rid" type="hidden" value="{esc(rid)}"><button>Release my tasks and request</button></form>'
                    if request==rid:form+=feedback()
                    form+='</article>'
            body=('<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lab SAP Transport Organizer</title><style>body{font:20px system-ui;background:#101c2b;color:#f4f7fb;margin:24px;max-width:900px}article,form{background:#20354b;padding:18px;border-radius:12px;margin:14px 0}label{display:block;margin:12px 0}input,select,button{font:inherit;padding:10px;max-width:95%;border-radius:8px}input,select{display:block}button{background:#2879bd;color:white;border:0}p{overflow-wrap:anywhere}.brand{display:flex;align-items:center;gap:.6em}.brand span{position:relative;display:block;flex:none;width:2.75em;height:1.38em;background:#f5f8ff;overflow:hidden;border-radius:.25em}.brand img{display:block;width:100%;height:100%;object-fit:contain}.action-feedback{padding:.5em;border-left:4px solid #61d3e5}</style><div class="brand"><span aria-hidden="true"><img src="/td-approved-logo.png" alt=""></span><strong>Transport Desk</strong></div><h1>Simulated SAP Transport Organizer</h1><p>DEV/100 · Isolated lab only · Release in SAP before using Transport Desk.</p>'+form+'<p><a style="color:#a9d5ff" href="/certificates">Device certificates</a></p></html>').encode()
            self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.send_header("Cache-Control","no-store");self.send_header("Content-Security-Policy","default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");self.send_header("X-Content-Type-Options","nosniff")
            if cookie is not None:self.send_header("Set-Cookie",f"lab={cookie}; HttpOnly; SameSite=Strict; Path=/"+("; Max-Age=0" if not cookie else ""))
            self.end_headers();self.wfile.write(body)
        def valid_host(self):return self.headers.get("Host")==f"127.0.0.1:{port}"
        def do_GET(self):
            if not self.valid_host():self.send_error(403);return
            if self.path=="/td-approved-logo.png":
                image=Path(__file__).with_name("td-approved-logo.png").read_bytes()
                self.send_response(200);self.send_header("Content-Type","image/png");self.send_header("X-Content-Type-Options","nosniff")
                self.end_headers();self.wfile.write(image);return
            if self.path=="/certificates":
                items=device_certificates()
                links="".join(f'<p><a href="/certificates/{esc(name)}">{esc(name)}</a><br>SHA-256: {esc(fingerprint)}</p>' for name,(_,fingerprint) in items.items())
                body=('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TD device certificates</title><style>body{font:22px system-ui;margin:24px;overflow-wrap:anywhere;max-width:900px}a{color:#075ca5}</style><h1>TD device certificates</h1><p>Download on this computer only. Transfer the public CA files to your other device by a trusted method. Verify the fingerprints before installing. Do not expose this lab page to the internet.</p>'+(links or '<p>No current CA files found. Configure TD Client and start the relevant lab services first.</p>')+'<p>iPhone/iPad: open one file, then Settings → General → VPN &amp; Device Management → Install. Next Settings → General → About → Certificate Trust Settings → Full trust. Repeat for the next certificate.</p><p><a href="/">Back to Transport Organizer</a></p></html>').encode()
                self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.send_header("Cache-Control","no-store");self.send_header("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");self.end_headers();self.wfile.write(body);return
            if self.path.startswith("/certificates/"):
                name=self.path.removeprefix("/certificates/")
                value=device_certificates().get(name)
                if not value:self.send_error(404);return
                self.send_response(200);self.send_header("Content-Type","application/x-x509-ca-cert");self.send_header("Content-Disposition",f'attachment; filename="{name}"');self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.end_headers();self.wfile.write(value[0]);return
            if self.path!="/":self.send_error(403);return
            self.render()
        def do_POST(self):
            if not self.valid_host() or self.path!="/" or self.headers.get("Origin")!=f"http://127.0.0.1:{port}":self.send_error(403);return
            action="";request=""
            try:
                size=int(self.headers.get("Content-Length","0"))
                if not 0<size<=4096:raise ValueError("Invalid request.")
                d={k:v[0] for k,v in urllib.parse.parse_qs(self.rfile.read(size).decode()).items()}
                action=d.get("action");request=d.get("rid","")
                if action=="login":
                    u=d.get("user","").upper();pw=d.get("password","")
                    with lock:
                        now=time.monotonic();recent=[t for t in attempts.get(u,[]) if now-t<60]
                        if len(recent)>=8:raise ValueError("Wait one minute before retrying.")
                        attempts[u]=recent+[now]
                    entry=peer.read_state()["organizerUsers"].get(u);salt=entry["salt"] if entry else "00"*16
                    actual=digest(pw[:256],salt)
                    if not entry or not hmac.compare_digest(actual,entry["hash"]):raise ValueError("Invalid SAP lab credentials.")
                    cookie=secrets.token_urlsafe(32)
                    with lock:
                        for k,v in list(sessions.items()):
                            if v[2]<=time.monotonic():sessions.pop(k,None)
                        if len(sessions)>=128:raise ValueError("Too many active sessions.")
                        sessions[cookie]=(u,secrets.token_urlsafe(24),time.monotonic()+3600)
                    self.send_response(303);self.send_header("Location","/");self.send_header("Set-Cookie",f"lab={cookie}; HttpOnly; SameSite=Strict; Path=/");self.end_headers();return
                cookie,s=self.session()
                if not s or not hmac.compare_digest(d.get("csrf",""),s[1]):self.send_error(403);return
                if action=="logout":
                    with lock:sessions.pop(cookie,None)
                    self.render("Signed out.",cookie="");return
                if action=="create":message="Created "+create(peer,s[0],d.get("title",""),d.get("kind",""),d.get("outcome","normal"),d.get("xpra")=="yes")
                elif action=="release":release(peer,s[0],d.get("rid",""));message="Released "+d["rid"]+" and queued for QAS."
                else:raise ValueError("Unknown action.")
                self.render(message,action=action,request=request)
            except (ValueError,KeyError) as e:self.render(str(e),action=action,request=request)
    from control import WatchedHTTPServer
    server=WatchedHTTPServer(("127.0.0.1",port),Handler)
    thread=threading.Thread(target=server.serve_forever,daemon=True,name="organizer");thread.start()
    server.thread=thread
    print(f"Simulated SAP Transport Organizer: http://127.0.0.1:{port} (server host only)",flush=True)
    return server
