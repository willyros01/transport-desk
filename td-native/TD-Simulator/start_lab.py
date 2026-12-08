"""Independent lab systems on three listeners sharing one atomic state store."""
import argparse, os, threading, getpass, signal, sys
from pathlib import Path
from peer import Peer
from generator import generate
from organizer import serve
from transport_store import TransportStore, default_root

def main():
    p=argparse.ArgumentParser();p.add_argument("--state-file",default=str(Path.home()/".td-rfc-lab"/"state.json"));p.add_argument("--generate",type=int,default=None,help="add 1–500 randomized requests before starting");p.add_argument("--seed",type=int,help="optional reproducible random seed");args=p.parse_args()
    store=TransportStore(os.environ.get("TD_LAB_TRANS_DIR") or default_root())
    print(f"Lab transport directory: {store.root}",flush=True)
    if args.generate is not None and not 1<=args.generate<=500:p.error("--generate must be 1–500")
    if sys.stdin.isatty() and not os.environ.get("TD_LAB_RFC_PASSWORD"):
        print("\nTRANSPORT DESK | SAP SIMULATOR | 0.4.2-r4")
        for name,value in [("DEV", "127.0.0.1:3300 / client 100"),("QAS", "127.0.0.1:3301 / client 200"),("PRD", "127.0.0.1:3302 / client 300"),("State file",args.state_file),("RFC user",os.environ.get("TD_LAB_RFC_USER","TDLAB"))]:
            if input(f"{name}: {value} [Enter to confirm, Q to cancel] ").strip().lower()=="q": return
        print("Use the same lab password on subsequent starts.")
    password=os.environ.get("TD_LAB_RFC_PASSWORD") or getpass.getpass("Set lab-only RFC password: ")
    if not password: raise SystemExit("A lab password is required.")
    user=os.environ.get("TD_LAB_RFC_USER","TDLAB")
    lock=threading.RLock(); peers=[];threads=[];done=threading.Event();organizer=None;control=None
    fresh=not Path(args.state_file).exists()
    try:
        for sid,sysnr,client,port in [("DEV","00","100",3300),("QAS","01","200",3301),("PRD","02","300",3302)]:
            peer=Peer(port,sid,sysnr,client,user,password,args.state_file,store);peer.lock=lock
            peers.append(peer)
            if sid=="DEV":
                count=args.generate if args.generate is not None else (50 if fresh else 0)
                if count:
                    state=peer.read_state();seed,generated=generate(state,count,args.seed);peer.write_state(state)
                    print(f"Generated {len(generated)} lab transports (seed {seed}).")
                    for rid,status,kind,title in generated:print(f"{rid} {status} {kind} {title}")
            t=threading.Thread(target=peer.serve_forever,daemon=True);threads.append(t);t.start()
            print(f"{sid}/{client}: 127.0.0.1:{port} (system {sysnr})",flush=True)
        organizer=serve(peers[0])
        if os.environ.get("TD_LAB_CONTROL_TOKEN"):
            from control import start_control
            control=start_control(peers[0],done,os.environ["TD_LAB_CONTROL_TOKEN"])
            t=threading.Thread(target=control.serve_forever,daemon=True);threads.append(t);t.start()
        print("RFC lab listening. Keep this terminal open. Ctrl+C stops all three independent listeners.",flush=True)
        signal.signal(signal.SIGTERM,lambda *_:done.set());done.wait()
    except KeyboardInterrupt: pass
    finally:
        if control:control.shutdown();control.server_close()
        if organizer:organizer.shutdown();organizer.server_close()
        for peer in peers:peer.shutdown();peer.server_close()
        for t in threads:t.join()
if __name__=="__main__":main()
