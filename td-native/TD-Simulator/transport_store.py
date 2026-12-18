"""Lab-only transport files. Never write to an existing SAP transport directory."""
import json, os, re, socket, sys, tempfile, zlib
from datetime import datetime, timezone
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

# ---------------------------------------------------------------------------------------------------------------------
# Files in the simulated transport directory, written the way tp writes them on a real SAP system, so a Basis person
# reads them as usual. What is confirmed and what is approximated (no public SAP reference for the raw layout):
#   log/ALOG<yy><ww>            confirmed: request, system.client, step, return code, time, owner, user, host, tp start
#   log/SLOG<yy><ww>.<SID>      confirmed: START/STOP/ERROR lines with action, system, step, time, user, host, tp start
#   log/<SRC><step><nnnnnn>.<TGT> confirmed header/trailer (ETP199X, ETP101, ETP102, ETP108, ETP109, ETP198, ETP110,
#                               ETP111, ETP199) and R3trans lines (ETW000, ETW674X, ETW675); the section texts for E, P,
#                               L, T and M and the body lines of A, M and R are approximated.
#   buffer/<SID>, cofiles/K<nnnnnn>.<SRC>  approximated (the file says so in its first line); buffer columns are the
#                               fields of table TPBUFFER.
#   data/R<nnnnnn>.<SRC>        binary, as R3trans data files are (not meant to be read as text).
#   actlog/<SRC>Z<nnnnnn>.<SRC> confirmed ETK action-log lines (release); sapnames/<USER> approximated;
#   bin/TPPARAM                 transport profile with documented parameter names (simulator values).
# Times are the local time of this computer, as tp writes the local time of the SAP host.
SECTIONS = {
    "E": ("ETP150", "MAIN EXPORT"), "P": ("ETP152", "TEST IMPORT"), "L": ("ETP152", "IMPORT OF COMMANDFILES"),
    "H": ("ETP153", "DICTIONARY IMPORT"), "A": ("ETP155", "ACTIVATION OF DD-OBJECTS"), "I": ("ETP154", "MAIN IMPORT"),
    "T": ("ETP154", "IMPORT OF TABLE ENTRIES"), "M": ("ETP155", "ENQUEUE ACTIVATION"),
    "R": ("ETP162", "EXECUTION OF REPORTS AFTER PUT"), "G": ("ETP156", "GENERATION OF REPORTS AND DYNPROS"),
}
# SLOG action names: confirmed "MAIN IMPORT" (I) and "tp_getprots" (steps run inside the SAP system); the others follow
# the section texts above.
SLOG_ACTION = {"I": "MAIN IMPORT", "H": "DD IMPORT", "L": "IMPORT OF COMMANDFILES", "T": "IMPORT OF TABLE ENTRIES",
               "P": "tp_getprots", "A": "tp_getprots", "M": "tp_getprots", "R": "tp_getprots", "G": "tp_getprots"}
R3TRANS_STEPS = frozenset("EPLHIT")
DATA_MAGIC = b"R3TRANS\x00TD-SIMULATOR\x00"
HOST = (socket.gethostname().split(".")[0] or "localhost")[:20]


def local(stamp):
    """UTC 'YYYYMMDDhhmmss' -> datetime in this computer's local time."""
    return datetime.strptime(stamp, "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc).astimezone()


def tp_time(stamp):
    return local(stamp).strftime("%Y%m%d%H%M%S")


def week(stamp):
    year, number, _ = local(stamp).isocalendar()
    return f"{year % 100:02d}{number:02d}"


def object_name(obj):
    return "".join(obj[:2]) + obj[2] if len(obj) > 2 else "".join(obj)


def step_log(rid, target, row, objects, owner):
    """One step of one tp call, as tp writes it into log/<SRC><step><nnnnnn>.<TGT>."""
    code, rc, stamp = row["TRSTEP"], row["RETCODE"], row["TRTIME"]
    number, title = SECTIONS.get(code, ("ETP150", "STEP " + code))
    when = local(stamp)
    lines = ["1 ETP199X######################################", f"1 {number} {title}",
             f'1 ETP101 transport order     : "{rid}"', f'1 ETP102 system              : "{target}"',
             '1 ETP108 tp path             : "tp"', '1 ETP109 version and release : "TD simulator" "lab"', "1 ETP198 "]
    notes = [line for line in (row.get("lab_note") or "").split("\n") if line]
    severity = "2E" if int(rc) >= 8 else "2W" if int(rc) == 4 else "4 "
    kinds = {obj[1] for obj in objects}
    if code in R3TRANS_STEPS:
        lines += ["4 ETW000 R3trans version (TD simulator)", "4 ETW000 ==============================================="]
        if code == "E":
            lines += [f'4 ETW000 Main export of "{rid}" ({owner})', *[f'4 ETW000 {object_name(obj)} exported.' for obj in objects],
                      f"4 ETW000 {sum(64 * (len(object_name(obj)) + 16) for obj in objects) + 2048} bytes written."]
        else:
            phase = PHASE_BY_CODE.get(code)
            types = phase[2] if phase else None
            chosen = [obj for obj in objects if types is None or obj[1] in types] if code in "HIT" else []
            for obj in chosen:
                lines += [f'3 ETW674Xstart import of "{object_name(obj)}" ...', f'4 ETW675 end import of "{object_name(obj)}".']
            if code in "HIT":
                lines.append(f"4 ETW000 Totally {len(chosen)} Objects imported.")
        lines += [f"{severity}ETW000 {note}" for note in notes]
        if int(rc) == 4:
            lines.append(f"4 ETW000 {len(notes) or 1} warnings occured.")
        lines += [f"4 ETW000 End of Transport ({rc}).", f"4 ETW000 date&time: {when:%d.%m.%Y - %H:%M:%S}"]
    elif code == "G":
        lines += [f'1 EPU141 Generation of programs and screens for transport request "{rid}"',
                  f'4 EPU142 on application server "{HOST}"', f'1 EPU145 Start on "{when:%d.%m.%y}" at "{when:%H:%M:%S}"',
                  "1 EPU144 -------------------------------------------------------------------------",
                  "2 EPU146XGeneration of the transported programs",
                  *[f"4 EPU000 {obj[1]} {obj[2]}" for obj in objects if obj[1] in GENERATED],
                  *[f"{severity}EPU000 {note}" for note in notes],
                  f'1 EPU149 Ended on "{when:%d.%m.%y}" at "{when:%H:%M:%S}"']
    else:
        if code == "R" and kinds & BW_AFTER_IMPORT:
            activity = "After-import method RS_AFTER_IMPORT (method execution)"
        elif code == "R" and kinds & HANA_CONTENT:
            activity = "SAP HANA Deployment (HTA)"
        else:
            activity = {"A": "Activation of ABAP Dictionary objects", "M": "Activation of lock objects",
                        "R": "Execution of reports after put (XPRA)"}.get(code, title.capitalize())
        phase = PHASE_BY_CODE.get(code)
        lines += [f"1 ETP000 {activity}", *[f"4 ETP000 {obj[0]} {obj[1]} {obj[2]}" for obj in objects if phase and phase[2] and obj[1] in phase[2]],
                  *[f"{severity}ETP000 {note}" for note in notes]]
    lines += [f"1 {number} {title}", f'1 ETP110 end date and time   : "{tp_time(stamp)}"',
              f'1 ETP111 exit code           : "{int(rc)}"', "1 ETP199 ######################################", ""]
    return lines


def default_root():
    return Path(r"C:\usr\sap\trans" if os.name == "nt" else "/usr/local/sap/trans" if sys.platform == "darwin" else "/usr/sap/trans")

def atomic(path, payload):
    write_bytes(path,(json.dumps(payload,indent=2,sort_keys=True)+"\n").encode())

def write_text(path, lines):
    write_bytes(path, ("\n".join(lines).rstrip("\n") + "\n").encode())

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
    def __init__(self,root,systems=("DEV","QAS","PRD"),domain="DOMAIN_TD",source_client="100"):
        self.systems,self.domain,self.source_client=tuple(systems),domain,source_client
        self.root=Path(root)
        if not self.root.is_absolute():raise ValueError("Transport directory must be absolute")
        if self.root.resolve()!=self.root:raise ValueError("Transport directory cannot be a symbolic link")
        self.root.mkdir(parents=True,exist_ok=True)
        marker=self.root/".td-simulator"
        if not marker.exists():
            if any(self.root.iterdir()):raise ValueError("Refusing to use a nonempty, unmarked SAP transport directory")
            marker.write_text("TD simulator only\n")
        elif marker.is_symlink() or marker.read_text()!="TD simulator only\n":raise ValueError("Invalid simulator directory marker")
        for name in ("actlog","bin","buffer","cofiles","data","log","olddata","sapnames","tmp"):
            folder=self.root/name
            if folder.is_symlink():raise ValueError("Simulator subdirectory cannot be a symbolic link")
            folder.mkdir(exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=folder):pass
    def files(self,rid):
        if not re.fullmatch(r"[A-Z0-9]{3}K[0-9]{6}",rid):raise ValueError("Invalid transport number")
        suffix=rid[4:]+"."+rid[:3]
        return self.root/"cofiles"/("K"+suffix),self.root/"data"/("R"+suffix)

    # --- data file: binary, like R3trans output (zlib-compressed object list behind a fixed header) ---
    @staticmethod
    def read_data(path):
        raw = path.read_bytes()
        if raw.startswith(DATA_MAGIC):
            return json.loads(zlib.decompress(raw[len(DATA_MAGIC):]))
        return json.loads(raw)   # written by TD 0.5.7.1 or older (plain text); converted by sync()
    @staticmethod
    def data_bytes(payload):
        return DATA_MAGIC + zlib.compress(json.dumps(payload, sort_keys=True).encode(), 9)

    # --- cofile: request header and every step per system (approximated layout) ---
    @staticmethod
    def read_cofile(path):
        text = path.read_text()
        if text.lstrip().startswith("{"):   # TD 0.5.7.1 or older (JSON); converted by sync()
            old = json.loads(text)
            return {"request": old["request"], "exported": None}
        info = {"request": None, "exported": None}
        for line in text.splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0] == "TRKORR": info["request"] = parts[1]
            if len(parts) >= 4 and parts[1] == "E" and info["request"] and parts[0].split(".")[0] == info["request"][:3]:
                # written in local time (as tp writes it); kept internally in UTC
                info["exported"] = datetime.strptime(parts[3], "%Y%m%d%H%M%S").astimezone().astimezone(timezone.utc).strftime("%Y%m%d%H%M%S")
        return info

    def validate(self,rid):
        try:
            co,data=self.files(rid)
            if co.is_symlink() or data.is_symlink(): return False
            return self.read_cofile(co)["request"] == rid and self.read_data(data)["request"] == rid
        except (OSError,ValueError,KeyError,zlib.error):return False

    def sync(self,state,tables,*,recover=False):
        cat=state.get("catalog",{})
        headers=tables["E070"][1]+cat.get("E070",[])
        titles={r[0]:r[2] for r in tables["E07T"][1]+cat.get("E07T",[])}
        objects=tables["E071"][1]+cat.get("E071",[])
        objects_by_request = defaultdict(list)
        for request_id, *obj in objects:
            objects_by_request[request_id].append(obj)
        rows_by_request = defaultdict(list)
        for row in state.get("logs", []):
            rows_by_request[row["TRKORR"]].append(row)
        info = {}
        now = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        for r in headers:
            rid,kind,status,target,owner,parent=r
            if parent or (status!="R" and rid not in state.get("released",[])):continue
            co,data=self.files(rid)
            if any(p.is_symlink() for p in (co,data)):raise ValueError("Unsafe transport file")
            if not co.exists() and not data.exists():
                exported = now
            elif not self.validate(rid):raise ValueError("Missing or invalid transport files for "+rid)
            else:
                exported = self.read_cofile(co)["exported"] or datetime.fromtimestamp(co.stat().st_mtime, timezone.utc).strftime("%Y%m%d%H%M%S")
            write_bytes(data, self.data_bytes({"format":"TD simulated transport data","request":rid,"objects":objects_by_request[rid]}))
            info[rid] = dict(kind=kind, target=target, owner=owner, text=titles.get(rid, ""), exported=exported)
            write_text(co, self.cofile_lines(rid, info[rid], rows_by_request[rid]))
        self.write_buffers(state, info, headers, titles)
        self.write_logs(state, info, objects_by_request)
        self.write_actlogs(info)
        self.write_sapnames(info)
        self.write_tpparam()
        old = self.root/"bin"/(self.domain+".json")   # TD 0.5.7.1 and older; a real bin folder holds TPPARAM
        if old.is_file() and not old.is_symlink(): old.unlink()

    def write_actlogs(self, info):
        """actlog/<SRC>Z<nnnnnn>.<SRC>: the request's action log (ETK lines, as in a real action log)."""
        rule = '1 ETK220 "==================================================" "=============================================="'
        for rid, item in info.items():
            when = local(item["exported"])
            write_text(self.root/"actlog"/f"{rid[:3]}Z{rid[4:]}.{rid[:3]}", [
                rule, f'1 ETK191 "{when:%m/%d/%Y}" Action log for request/task: "{rid}"', rule,
                f'1 ETK190 "{when:%m/%d/%Y %H:%M:%S}" "{item["owner"]}" has locked and released the request/task',
                f'4 EPU120 Time... "{when:%H:%M:%S}" Run time... "00:00:00"',
                f'1 ETK194 "{when:%m/%d/%Y %H:%M:%S}" **************** End of log ********************'])

    def write_sapnames(self, info):
        """sapnames/<USER>: the released requests of each owner (layout approximated)."""
        by_owner = defaultdict(list)
        for rid, item in info.items():
            by_owner[item["owner"]].append(f"{rid}  {item['kind']}  {tp_time(item['exported'])}  {item['text']}")
        for owner, lines in by_owner.items():
            if re.fullmatch(r"[A-Z0-9_]{1,12}", owner or ""):
                write_text(self.root/"sapnames"/owner, [f"* Transport Desk simulator: requests of {owner} (layout approximated)", *sorted(lines)])

    def write_tpparam(self):
        """bin/TPPARAM: the transport profile of this transport domain (simulator values)."""
        lines = ["# Transport profile of the TD simulator transport domain " + self.domain,
                 "# Systems: " + " -> ".join(self.systems) + " (consolidation and delivery routes)",
                 f"transdir = {self.root}/", "ctc = 1", "stoponerror = 9", "repeatonerror = 9",
                 "alog = ALOG$(syear)$(yweek)", "slog = SLOG$(syear)$(yweek).$(system)", ""]
        for sid in self.systems:
            lines += [f"{sid}/dbhost = {HOST}", f"{sid}/impdp_by_event = yes", ""]
        write_text(self.root/"bin"/"TPPARAM", lines)

    def cofile_lines(self, rid, item, rows):
        src = rid[:3]
        lines = ["* Transport Desk simulator: cofile (layout approximated; SAP does not publish the raw cofile layout)",
                 f"TRKORR   {rid}", f"TYPE     {item['kind']}", f"OWNER    {item['owner']}", f"TARGET   {item['target']}",
                 f"TEXT     {item['text']}", "",
                 "* system   step  rc    date/time       user",
                 f"{src + '.' + self.source_client:<10} E     0000  {tp_time(item['exported'])}  {item['owner']}"]
        for row in rows:
            lines.append(f"{row['TARSYSTEM'] + '.' + row['TRCLI']:<10} {row['TRSTEP']}     {row['RETCODE']}  {tp_time(row['TRTIME'])}  {row.get('TPUSER', 'TDLAB')}")
        return lines

    def write_buffers(self, state, info, headers, titles):
        owners = {r[0]: r[4] for r in headers}
        kinds = {r[0]: r[1] for r in headers}
        columns = ["TRKORR", "STEP", "COUNTER", "RETCODE", "UMODES", "IMPFLG", "SRCCLI", "TARCLI", "OWNER", "TRFUNCTION", "TEXT"]
        for sid in self.systems:
            queue = state.get("queues", {}).get(sid, [])
            lines = [f"* Transport Desk simulator: import buffer of {sid} (layout approximated; columns are the fields of table TPBUFFER)",
                     f"* {len(queue)} request(s) in the import queue of {sid}, in import order",
                     f"{columns[0]:<20} {columns[1]:<4} {columns[2]:>10} {columns[3]:<7} {columns[4]:<8} {columns[5]:<6} {columns[6]:<6} {columns[7]:<6} {columns[8]:<12} {columns[9]:<10} {columns[10]}"]
            for position, entry in enumerate(queue, 1):
                rid = entry["TRKORR"]
                lines.append(f"{rid:<20} {'':<4} {position:>10} {'':<7} {'':<8} {'':<6} {'':<6} {entry.get('TARCLI', ''):<6} "
                             f"{owners.get(rid, ''):<12} {kinds.get(rid, ''):<10} {entry.get('AS4TEXT') or titles.get(rid, '')}")
            write_text(self.root/"buffer"/sid, lines)

    def write_logs(self, state, info, objects_by_request):
        log_dir = self.root / "log"
        rows = [row for row in state.get("logs", []) if re.fullmatch(r"[A-Z0-9]{3}K[0-9]{6}", row["TRKORR"])]
        owner = lambda rid: info.get(rid, {}).get("owner", "")
        # Step logs: every call of a step for a request into a system is appended to the same file, as tp does.
        files = defaultdict(list)
        for rid, item in info.items():
            export = {"TRKORR": rid, "TRSTEP": "E", "RETCODE": "0000", "TRTIME": item["exported"], "TARSYSTEM": rid[:3]}
            files[f"{rid[:3]}E{rid[4:]}.{rid[:3]}"] += step_log(rid, rid[:3], export, objects_by_request[rid], item["owner"])
        for row in rows:
            rid, target = row["TRKORR"], row["TARSYSTEM"]
            files[f"{rid[:3]}{row['TRSTEP']}{rid[4:]}.{target}"] += step_log(rid, target, row, objects_by_request[rid], owner(rid))
        for name, lines in files.items():
            write_text(log_dir / name, lines)
        # ALOG<yy><ww>: one line per step of every request in every system of the domain.
        alog = defaultdict(list)
        for rid, item in info.items():
            alog[week(item["exported"])].append((item["exported"], f"{rid} {rid[:3]}.{self.source_client} E 0000 {tp_time(item['exported'])} {item['owner']} {item['owner']} {HOST} {tp_time(item['exported'])}"))
        for row in rows:
            start = row.get("TPSTART", row["TRTIME"])
            alog[week(row["TRTIME"])].append((row["TRTIME"], f"{row['TRKORR']} {row['TARSYSTEM']}.{row['TRCLI']} {row['TRSTEP']} {row['RETCODE']} "
                                                             f"{tp_time(row['TRTIME'])} {owner(row['TRKORR'])} {row.get('TPUSER', 'TDLAB')} {HOST} {tp_time(start)}"))
        for name, entries in alog.items():
            write_text(log_dir / f"ALOG{name}", [line for _, line in sorted(entries, key=lambda e: e[0])])
        # SLOG<yy><ww>.<SID>: per tp call (one import call from TD), START/STOP of each request and each step.
        calls = defaultdict(list)
        for row in rows:
            calls[(row["TARSYSTEM"], row.get("TPSTART") or row["TRKORR"] + row["TRTIME"][:12])].append(row)
        slog = defaultdict(list)
        for (target, _), steps in calls.items():
            start = steps[0].get("TPSTART", steps[0]["TRTIME"])
            user = steps[0].get("TPUSER", "TDLAB")
            tail = f"{user} {HOST} {tp_time(start)}"
            lines = []
            for rid in dict.fromkeys(row["TRKORR"] for row in steps):
                mine = [row for row in steps if row["TRKORR"] == rid]
                lines.append(f"START imp single {target} {tp_time(mine[0]['TRTIME'])} {tail}")
                for row in mine:
                    action = SLOG_ACTION.get(row["TRSTEP"], "STEP " + row["TRSTEP"])
                    lines.append(f"START {action} {target} {row['TRSTEP']} {tp_time(row['TRTIME'])} {tail}")
                    if int(row["RETCODE"]) >= 8:
                        lines.append(f"ERROR {rid} {target}.{row['TRCLI']} {row['TRSTEP']} {row['RETCODE']} {tp_time(row['TRTIME'])} {owner(rid)} {tail}")
                    lines.append(f"STOP {action} {target} {row['TRSTEP']} {tp_time(row['TRTIME'])} {tail}")
                worst = max(int(row["RETCODE"]) for row in mine)
                lines.append(f"STOP imp single {target} {worst:04d} {tp_time(mine[-1]['TRTIME'])} {tail}")
            slog[(week(start), target)].append((start, lines))
        for (name, target), runs in slog.items():
            write_text(log_dir / f"SLOG{name}.{target}", [line for _, lines in sorted(runs, key=lambda r: r[0]) for line in lines])
        # Files of TD 0.5.7.1 and older that a real SAP system does not have: the JSON step list and the text summary.
        for path in log_dir.iterdir():
            if path.is_file() and not path.is_symlink() and (re.fullmatch(r"[A-Z0-9]{3}K[0-9]{6}\.txt", path.name) or re.fullmatch(r"K[0-9]{6}\.[A-Z0-9]{3}", path.name)):
                path.unlink()
