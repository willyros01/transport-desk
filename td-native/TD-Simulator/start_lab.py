"""Independent lab systems on three listeners sharing one atomic state store."""
import argparse, os, threading, signal, sys, time, json, faulthandler, traceback, tempfile, errno
from datetime import datetime
from pathlib import Path
from peer import Peer, LabPassword, BW_DOMAIN
from generator import generate
from organizer import serve
from transport_store import TransportStore, default_root

SYSTEMS=[("DEV","00","100",3300),("QAS","01","200",3301),("PRD","02","300",3302)]
# Second lab landscape (its own TMS domain and transport directory): BW, switched on or off in TD Simulator.
BW_SYSTEMS=[("BWD","03","100",3303),("BWQ","04","200",3304),("BWP","05","300",3305)]
HANG_SECONDS=15

def log(message):
    print(f"{datetime.now().isoformat(timespec='seconds')} {message}",flush=True)

def write_json(path, payload):
    fd,temp=tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd,"w") as out:json.dump(payload,out)
        os.chmod(temp,0o600);os.replace(temp,path)
    finally:
        if os.path.exists(temp):os.unlink(temp)

class Lifecycle:
    """A logged reason for every exit; with TD_LAB_RECORD_DIR (set by the desktop window)
    also a process record and the last exit reason as files there."""
    def __init__(self, directory):
        self.directory=Path(directory) if directory else None
        if self.directory:
            self.directory.mkdir(parents=True,exist_ok=True)
            self.record=self.directory/"simulator-process.json"
            self.exit_file=self.directory/"simulator-exit.json"
        self.reason=None
        self.finished=False
    def started(self, state_file):
        if not self.directory:return
        pgid=os.getpgid(0) if hasattr(os,"getpgid") else os.getpid()
        write_json(self.record,{"pid":os.getpid(),"pgid":pgid,"script":str(Path(__file__).resolve()),
                                "stateFile":str(Path(state_file).resolve()),"started":datetime.now().isoformat(timespec="seconds"),
                                "ports":[port for *_,port in SYSTEMS]+[8780,8781]})
    def finish(self, reason, expected):
        if self.finished:return
        self.finished=True
        log(("Simulator stopped: " if expected else "Simulator stopped unexpectedly: ")+reason)
        if not self.directory:return
        try:write_json(self.exit_file,{"reason":reason,"expected":expected,"at":datetime.now().isoformat(timespec="seconds"),"pid":os.getpid()})
        except OSError:pass
        try:
            if json.loads(self.record.read_text()).get("pid")==os.getpid():self.record.unlink()
        except (OSError,ValueError):pass

class Part:
    """One served component (RFC listener, organizer or control server) in its own thread."""
    def __init__(self, name, server, thread=None):
        self.name,self.server,self.thread,self.restarts=name,server,thread,[]
    def start(self):
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True,name=self.name)
        self.thread.start()

def supervise(parts, done, lifecycle):
    """Restart a listener whose thread died; end the process loudly when one hangs."""
    last=resumed=time.monotonic()
    while not done.wait(1):
        now=time.monotonic()
        if now-last>3:resumed=now  # the whole process was paused (sleep, SIGSTOP): allow a grace period
        last=now
        for part in list(parts):
            if done.is_set():return
            if part not in parts:continue
            if not part.thread.is_alive():
                part.restarts=[t for t in part.restarts if now-t<60]+[now]
                if len(part.restarts)>3:
                    fail(lifecycle,f"{part.name} stopped repeatedly and could not be restarted")
                log(f"{part.name} stopped unexpectedly; restarting it.")
                part.start()
            elif now-part.server.heartbeat>HANG_SECONDS and now-resumed>HANG_SECONDS:
                log(f"{part.name} has not responded for {HANG_SECONDS} seconds. Thread dump follows.")
                faulthandler.dump_traceback(file=sys.stdout,all_threads=True)
                fail(lifecycle,f"{part.name} hung")

class BwLandscape:
    """The BW lab landscape BWD -> BWQ -> BWP on ports 3303-3305. Off: its ports are closed. The choice is kept in
    bw-landscape.json next to the state file (TD_LAB_BW=1/0 overrides it, for test harnesses)."""
    def __init__(self, state_file, password, user, store_root, parts):
        self.folder=Path(state_file).resolve().parent
        self.setting=self.folder/"bw-landscape.json"
        self.state_file=self.folder/"state-bw.json"
        self.password,self.user,self.store_root,self.parts=password,user,Path(store_root),parts
        self.lock=threading.RLock();self.peers=[];self.own_parts=[];self.guard=threading.Lock()
    def wanted(self):
        if os.environ.get("TD_LAB_BW") in ("0","1"):return os.environ["TD_LAB_BW"]=="1"
        try:return json.loads(self.setting.read_text()).get("enabled") is True
        except (OSError,ValueError):return False
    @property
    def enabled(self):return bool(self.peers)
    def start(self):
        with self.guard:
            if self.peers:return
            from transport_store import TransportStore
            store=TransportStore(self.store_root/"domain-BW",systems=[s for s,*_ in BW_SYSTEMS],domain="DOMAIN_BW")
            peers=[]
            try:
                for sid,sysnr,client,port in BW_SYSTEMS:
                    try:peers.append(Peer(port,sid,sysnr,client,self.user,self.password,str(self.state_file),store,lock=self.lock,domain=BW_DOMAIN))
                    except OSError as error:
                        error.td_port=port;raise
            except BaseException:
                for peer in peers:peer.server_close()
                raise
            self.peers=peers
            for peer in peers:
                part=Part(f"{peer.sid} listener (port {peer.server_address[1]})",peer);part.start();self.own_parts.append(part);self.parts.append(part)
                print(f"{peer.sid}/{peer.client}: 127.0.0.1:{peer.server_address[1]} (system {peer.sysnr}, BW landscape)",flush=True)
    def stop(self):
        with self.guard:
            for part in self.own_parts:
                if part in self.parts:self.parts.remove(part)
            for part in self.own_parts:
                closer=threading.Thread(target=part.server.shutdown,daemon=True);closer.start();closer.join(3)
                try:part.server.server_close()
                except OSError:pass
            self.own_parts=[];self.peers=[]
    def switch(self, enabled):
        write_json(self.setting,{"enabled":bool(enabled)})
        if enabled:self.start()
        else:self.stop()
        log("BW landscape "+("on (BWD/100 · BWQ/200 · BWP/300)." if enabled else "off; its ports are closed."))
        return self.status()
    def status(self):
        return {"enabled":self.enabled,"instances":[{"sid":s,"client":c,"port":p} for s,_,c,p in BW_SYSTEMS]}

def fail(lifecycle, reason):
    lifecycle.finish(reason+". Press Start in TD Simulator to start it again.",expected=False)
    sys.stdout.flush()
    os._exit(70)

def install_diagnostics(lifecycle, done):
    if sys.stderr is not None:faulthandler.enable(file=sys.stderr,all_threads=True)
    if hasattr(signal,"SIGUSR1"):faulthandler.register(signal.SIGUSR1,file=sys.stdout,all_threads=True)
    def excepthook(kind,value,tb):
        log("Unexpected error:");traceback.print_exception(kind,value,tb,file=sys.stdout);sys.stdout.flush()
    def thread_excepthook(args):
        name=args.thread.name if args.thread else "unknown"
        log(f"Unexpected error in {name}:");traceback.print_exception(args.exc_type,args.exc_value,args.exc_traceback,file=sys.stdout);sys.stdout.flush()
    sys.excepthook=excepthook;threading.excepthook=thread_excepthook
    def stop_signal(number,_frame):
        lifecycle.reason=lifecycle.reason or f"stop requested by signal {signal.Signals(number).name}"
        done.set()
    signal.signal(signal.SIGTERM,stop_signal)
    if hasattr(signal,"SIGHUP"):
        def hang_up(number,frame):
            if sys.stdin is not None and sys.stdin.isatty():return stop_signal(number,frame)
            log("Ignored a hang-up signal; the simulator keeps running in the background.")
        signal.signal(signal.SIGHUP,hang_up)

def plain_start_error(error):
    if isinstance(error,OSError) and error.errno in (errno.EADDRINUSE,getattr(errno,"WSAEADDRINUSE",-1)):
        port=getattr(error,"td_port",None)
        return f"Port {port} is already in use on this computer (an older simulator or another program)." if port else "A simulator port is already in use on this computer."
    return f"{type(error).__name__}: {error}"

def main():
    p=argparse.ArgumentParser();p.add_argument("--state-file",default=str(Path.home()/".td-rfc-lab"/"state.json"));p.add_argument("--generate",type=int,default=None,help="add 1–500 randomized requests before starting");p.add_argument("--seed",type=int,help="optional reproducible random seed");args=p.parse_args()
    if args.generate is not None and not 1<=args.generate<=500:p.error("--generate must be 1–500")
    lifecycle=Lifecycle(os.environ.get("TD_LAB_RECORD_DIR"));done=threading.Event()
    install_diagnostics(lifecycle,done)
    try:store=TransportStore(os.environ.get("TD_LAB_TRANS_DIR") or default_root())
    except (OSError,ValueError) as error:
        log("Simulator could not start: the transport directory cannot be used: "+str(error))
        raise SystemExit(1)
    print(f"Lab transport directory: {store.root}",flush=True)
    if sys.stdin.isatty() and not os.environ.get("TD_LAB_RFC_PASSWORD"):
        print("\nTRANSPORT DESK | SAP SIMULATOR | 0.5.6.5")
        for name,value in [("DEV", "127.0.0.1:3300 / client 100"),("QAS", "127.0.0.1:3301 / client 200"),("PRD", "127.0.0.1:3302 / client 300"),("State file",args.state_file),("RFC user",os.environ.get("TD_LAB_RFC_USER","TDLAB"))]:
            if input(f"{name}: {value} [Enter to confirm, Q to cancel] ").strip().lower()=="q": return
    # Like SU01: TD setup's first logon sets the RFC user's password. TD_LAB_RFC_PASSWORD (test harnesses) sets it now.
    password=LabPassword(preset=os.environ.pop("TD_LAB_RFC_PASSWORD",None))
    user=os.environ.get("TD_LAB_RFC_USER","TDLAB")
    lifecycle.started(args.state_file)
    lock=threading.RLock(); peers=[];parts=[];organizer=None;control=None
    fresh=not Path(args.state_file).exists()
    sso_thread = None
    tickets_thread = None
    ctms_thread = None
    try:
        for sid,sysnr,client,port in SYSTEMS:
            try:peers.append(Peer(port,sid,sysnr,client,user,password,args.state_file,store,lock=lock))
            except OSError as error:
                error.td_port=port;raise
        count=args.generate if args.generate is not None else (50 if fresh else 0)
        if count:
            with lock:
                state=peers[0].read_state();seed,generated=generate(state,count,args.seed);peers[0].write_state(state)
            print(f"Generated {len(generated)} lab transports (seed {seed}).")
            for rid,status,kind,title in generated:print(f"{rid} {status} {kind} {title}")
        bw=BwLandscape(args.state_file,password,user,store.root,parts)
        for peer in peers:
            part=Part(f"{peer.sid} listener (port {peer.server_address[1]})",peer);part.start();parts.append(part)
            print(f"{peer.sid}/{peer.client}: 127.0.0.1:{peer.server_address[1]} (system {peer.sysnr})",flush=True)
        try:organizer=serve(peers[0])
        except OSError as error:
            error.td_port=8780;raise
        parts.append(Part("Transport Organizer (port 8780)",organizer,organizer.thread))
        if os.environ.get("TD_LAB_CONTROL_TOKEN"):
            from control import start_control
            def health():
                now=time.monotonic()
                return [{"name":part.name,"alive":part.thread.is_alive(),"idleSeconds":round(now-part.server.heartbeat,1)} for part in parts]
            try:control=start_control(peers[0],done,os.environ["TD_LAB_CONTROL_TOKEN"],health=health,bw=bw)
            except OSError as error:
                error.td_port=8781;raise
            part=Part("control service (port 8781)",control);part.start();parts.append(part)
        if bw.wanted():
            try:bw.start()
            except OSError as error:log("The BW landscape could not start: "+plain_start_error(error))
        threading.Thread(target=supervise,args=(parts,done,lifecycle),daemon=True,name="supervisor").start()
        from sso_service import supervise_sso
        sso_thread = threading.Thread(target=supervise_sso, args=(Path(args.state_file).resolve().parent, done),
                                      daemon=True, name="lab-sso")
        sso_thread.start()
        from tickets_service import supervise_tickets
        tickets_thread = threading.Thread(target=supervise_tickets, args=(Path(args.state_file).resolve().parent, done),
                                          daemon=True, name="lab-tickets")
        tickets_thread.start()
        from ctms_service import supervise_ctms
        ctms_thread = threading.Thread(target=supervise_ctms, args=(Path(args.state_file).resolve().parent, done),
                                       daemon=True, name="lab-ctms")
        ctms_thread.start()
        log("RFC lab listening. Keep this terminal open. Ctrl+C stops all three independent listeners.")
        while not done.wait(1):pass
        lifecycle.finish(lifecycle.reason or "stop requested from TD Simulator",expected=True)
    except BaseException as error:
        if isinstance(error,(KeyboardInterrupt,SystemExit)):
            lifecycle.finish(lifecycle.reason or ("stop requested with Ctrl+C" if isinstance(error,KeyboardInterrupt) else "stop requested"),expected=True)
        else:
            log("Simulator could not start: "+plain_start_error(error))
            traceback.print_exc(file=sys.stdout)
            lifecycle.finish("start failed: "+plain_start_error(error),expected=False)
            raise SystemExit(1)
    finally:
        done.set()
        if sso_thread:
            sso_thread.join(timeout=5)
        if tickets_thread:
            tickets_thread.join(timeout=5)
        if ctms_thread:
            ctms_thread.join(timeout=5)
        servers=[server for server in [control,organizer,*peers,*(bw.peers if 'bw' in locals() else [])] if server is not None]
        # Stop all loops together; a hung loop must not block the exit.
        closers=[threading.Thread(target=part.server.shutdown,daemon=True) for part in parts if part.thread.is_alive()]
        for closer in closers:closer.start()
        deadline=time.monotonic()+3
        for closer in closers:closer.join(max(0,deadline-time.monotonic()))
        for server in servers:
            try:server.server_close()
            except OSError:pass
if __name__=="__main__":main()
