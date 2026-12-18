"""Lab-only transport files. Never write to an existing SAP transport directory."""
import json, os, re, sys, tempfile
from collections import defaultdict
from pathlib import Path

# Step labels and request-scoped action letters follow the SAP tp log naming conventions.
DICTIONARY = frozenset({"TABL", "DTEL", "DOMA", "VIEW", "TTYP", "SHLP", "ENQU"})
GENERATED = frozenset({"PROG", "CLAS", "FUGR", "DYNP"})
PHASES = (
    ("P", "Test import", None, "Validate target queue entry and transport files"),
    ("L", "Command file import", None, "Read request control information and object list"),
    ("H", "Dictionary import", DICTIONARY, "Import Dictionary definition"),
    ("A", "Dictionary activation", DICTIONARY, "Activate Dictionary definition"),
    ("I", "Main import", None, "Import transport object"),
    ("T", "Table entries import", frozenset({"TABU"}), "Apply transported table entries"),
    ("M", "Enqueue activation", frozenset({"ENQU"}), "Activate lock object"),
    ("R", "XPRA execution", frozenset({"XPRA"}) | frozenset({"ADSO","CUBE","ODSO","IOBJ","TRFN","DTPA","RSPC","ISTD","RSDS","TRCS","HCPR"}) | frozenset({"HOTA","HOTO","HOTP","AMHC"}), "Run post-import program"),
    ("G", "Report and screen generation", GENERATED, "Generate runtime object"),
)
PHASE_BY_CODE = {phase[0]: phase for phase in PHASES}
BW_AFTER_IMPORT = frozenset({"ADSO","CUBE","ODSO","IOBJ","TRFN","DTPA","RSPC","ISTD","RSDS","TRCS","HCPR"})
# SAP HANA content in ABAP requests (HTA / HTA for HDI): R3TR HOTA, LIMU HOTO, LIMU HOTP, R3TR AMHC. SAP deploys it into
# SAP HANA during the import ("SAP HANA Deployment"); the lab shows it in the method execution step (the real tp step
# code is not publicly documented).
HANA_CONTENT = frozenset({"HOTA","HOTO","HOTP","AMHC"})


def import_phases(objects):
    kinds = {obj[1] for obj in objects}
    return [code for code, _, types, _ in PHASES if types is None or kinds & types]


def step_lines(row, objects):
    code, rc = row["TRSTEP"], row["RETCODE"]
    stamp = row["TRTIME"]
    timestamp = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]} {stamp[8:10]}:{stamp[10:12]}:{stamp[12:14]} UTC"
    lines = [f"{timestamp}  {row['TARSYSTEM']}/{row['TRCLI']}  Step {code}"]
    phase = PHASE_BY_CODE.get(code)
    if code == "R" and {obj[1] for obj in objects} & BW_AFTER_IMPORT:
        # BW objects: their after-import method runs in this step (method execution).
        phase = ("R", "Method execution (after-import methods)", BW_AFTER_IMPORT, "Run after-import method RS_AFTER_IMPORT")
    elif code == "R" and {obj[1] for obj in objects} & HANA_CONTENT:
        phase = ("R", "SAP HANA Deployment", HANA_CONTENT, "Deploy SAP HANA repository objects (HTA)")
    if phase:
        _, label, types, activity = phase
        lines[-1] += f"  {label}"
        lines.append("  " + activity)
        if types is not None or code == "I":
            lines.extend("    " + " ".join(obj) for obj in objects if types is None or obj[1] in types)
    if row.get("lab_note"):
        lines.extend("  " + line for line in row["lab_note"].split("\n"))
    lines.append(f"  Return code {rc}")
    return lines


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
    def __init__(self,root,systems=("DEV","QAS","PRD"),domain="DOMAIN_TD"):
        self.systems,self.domain=tuple(systems),domain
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
        for sid in self.systems:
            atomic(self.root/"buffer"/sid,state.get("queues",{}).get(sid,[]))
        objects_by_request = defaultdict(list)
        for request_id, *obj in objects:
            objects_by_request[request_id].append(obj)
        rows_by_request = defaultdict(list)
        for row in state.get("logs", []):
            rows_by_request[row["TRKORR"]].append(row)
        for rid, rows in rows_by_request.items():
            co, _ = self.files(rid)
            log_dir = self.root / "log"
            atomic(log_dir / co.name, rows)
            request_objects = objects_by_request[rid]
            heading = ["TD SIMULATOR — tp import history", f"Request {rid}  {titles.get(rid, '')}".rstrip()]
            combined = [*heading, ""]
            files = defaultdict(list)
            for row in rows:
                target, code = row["TARSYSTEM"], row["TRSTEP"]
                lines = step_lines(row, request_objects)
                combined.extend([*lines, ""])
                if re.fullmatch(r"[A-Z0-9]{3}", target) and code in PHASE_BY_CODE:
                    filename = f"{rid[:3]}{code}{rid[4:]}.{target}"
                    files[filename].extend([*lines, ""])
            for filename, lines in files.items():
                write_bytes(log_dir / filename, "\n".join([*heading, "", *lines]).encode())
            write_bytes(log_dir / (rid + ".txt"), "\n".join(combined).encode())
        atomic(self.root/"bin"/(self.domain+".json"),{"simulator":True,"systems":list(self.systems),"routes":[[a,b] for a,b in zip(self.systems,self.systems[1:])]})
