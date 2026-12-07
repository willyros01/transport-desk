"""Independent lab systems on three listeners sharing one atomic state store."""
import argparse, os, threading, getpass, signal
from pathlib import Path
from peer import Peer

def main():
    p=argparse.ArgumentParser();p.add_argument("--state-file",default=str(Path.home()/".td-rfc-lab"/"state.json"));args=p.parse_args()
    password=os.environ.get("TD_LAB_RFC_PASSWORD") or getpass.getpass("Set lab-only RFC password: ")
    if not password: raise SystemExit("A lab password is required.")
    user=os.environ.get("TD_LAB_RFC_USER","TDLAB")
    lock=threading.RLock(); peers=[];threads=[];done=threading.Event()
    try:
        for sid,sysnr,client,port in [("DEV","00","100",3300),("QAS","01","200",3301),("PRD","02","300",3302)]:
            peer=Peer(port,sid,sysnr,client,user,password,args.state_file);peer.lock=lock
            peers.append(peer);t=threading.Thread(target=peer.serve_forever,daemon=True);threads.append(t);t.start()
            print(f"{sid}/{client}: 127.0.0.1:{port} (system {sysnr})",flush=True)
        print("RFC lab listening. Keep this terminal open. Ctrl+C stops all three independent listeners.",flush=True)
        signal.signal(signal.SIGTERM,lambda *_:done.set());done.wait()
    except KeyboardInterrupt: pass
    finally:
        for peer in peers:peer.shutdown();peer.server_close()
        for t in threads:t.join()
if __name__=="__main__":main()
