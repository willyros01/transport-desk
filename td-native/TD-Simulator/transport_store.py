"""Lab-only transport files. Never write to an existing SAP transport directory."""
import json, os, re, sys, tempfile
from pathlib import Path

def default_root():
    return Path(r"C:\usr\sap\trans" if os.name == "nt" else "/usr/local/sap/trans" if sys.platform == "darwin" else "/usr/sap/trans")

def atomic(path, payload):
    write_bytes(path,(json.dumps(payload,indent=2,sort_keys=True)+"\n").encode())

def write_bytes(path,data):
    if path.is_symlink():raise ValueError("Unsafe simulator log path")

    if path.exists() and path.read_bytes()==data:return
    fd,tmp=tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd,"wb") as out:out.write(data);out.flush();os.fsync(out.fileno())
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)

class TransportStore:
    def __init__(self,root):
        self.root=Path(root)
        if not self.root.is_absolute():raise ValueError("Transport directory must be absolute")
        if self.root.resolve()!=self.root:raise ValueError("Transport directory cannot be a symbolic link")
        self.root.mkdir(parents=True,exist_ok=True)
        marker=self.root/".td-simulator"
        if not marker.exists():
            if any(self.root.iterdir()):raise ValueError("Refusing to use a nonempty, unmarked SAP transport directory")
            marker.write_text("TD simulator only\n")
        elif marker.is_symlink() or marker.read_text()!="TD simulator only\n":raise ValueError("Invalid simulator directory marker")
        for name in ("cofiles","data","log","buffer","bin"):
            folder=self.root/name
            if folder.is_symlink():raise ValueError("Simulator subdirectory cannot be a symbolic link")
            folder.mkdir(exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=folder):pass
    def files(self,rid):
        if not re.fullmatch(r"[A-Z0-9]{3}K[0-9]{6}",rid):raise ValueError("Invalid transport number")
        suffix=rid[4:]+"."+rid[:3]
        return self.root/"cofiles"/("K"+suffix),self.root/"data"/("R"+suffix)
    def validate(self,rid):
        try:
            co,data=self.files(rid)
            return all(not p.is_symlink() and json.loads(p.read_text())["request"]==rid for p in (co,data))
        except (OSError,ValueError,KeyError):return False
    def sync(self,state,tables,*,recover=False):
        cat=state.get("catalog",{})
        headers=tables["E070"][1]+cat.get("E070",[])
        titles={r[0]:r[2] for r in tables["E07T"][1]+cat.get("E07T",[])}
        objects=tables["E071"][1]+cat.get("E071",[])
        for r in headers:
            rid,kind,status,target,owner,parent=r
            if parent or (status!="R" and rid not in state.get("released",[])):continue
            co,data=self.files(rid)
            if any(p.is_symlink() for p in (co,data)):raise ValueError("Unsafe transport file")
            if not co.exists() and not data.exists():
                atomic(data,{"format":"TD simulated transport data","request":rid,"objects":[x[1:] for x in objects if x[0]==rid]})
                atomic(co,{"format":"TD simulated cofile","request":rid,"owner":owner,"type":kind,"target":target,"description":titles.get(rid,"")})
            elif not self.validate(rid):raise ValueError("Missing or invalid transport files for "+rid)
        for sid in ("DEV","QAS","PRD"):
            atomic(self.root/"buffer"/sid,state.get("queues",{}).get(sid,[]))
        for rid in {r["TRKORR"] for r in state.get("logs",[])}:
            co,_=self.files(rid)
            rows=[r for r in state["logs"] if r["TRKORR"]==rid]
            atomic(self.root/"log"/co.name,rows)
            labels={"L":"Import command file","H":"Import Dictionary","A":"Activate Dictionary","I":"Main import","T":"Import table entries","M":"Activate enqueue modules","R":"Execute XPRA","G":"Generate reports and screens"}
            lines=["TD SIMULATOR   Import history   "+rid,"Object list"]
            lines.extend("  "+" ".join(obj[1:]) for obj in objects if obj[0]==rid)
            lines.append("UTC time        Target   Step   Return code   Activity")
            for r in rows:
                lines.append(f"{r['TRTIME']}  {r['TARSYSTEM']}/{r['TRCLI']}    {r['TRSTEP']}      {r['RETCODE']}          {labels.get(r['TRSTEP'],'Other step')}")
            write_bytes(self.root/"log"/(rid+".txt"),("\n".join(lines)+"\n").encode())
        atomic(self.root/"bin"/"DOMAIN_TD.json",{"simulator":True,"systems":["DEV","QAS","PRD"],"routes":[["DEV","QAS"],["QAS","PRD"]]})
