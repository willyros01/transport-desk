"""Generate isolated lab-only CTS records. Never connects to SAP."""
import random, secrets
def generate(state, count, seed=None):
    if not 1 <= count <= 500: raise ValueError("count must be 1–500")
    seed = secrets.randbits(64) if seed is None else seed
    rng=random.Random(seed)
    rows=state.setdefault("catalog",{"E070":[],"E07T":[],"E071":[]})
    used={r[0] for r in rows["E070"]}|{"DEVK900101","DEVK900102","DEVK900103"}
    def new_id():
        while True:
            rid=f"DEVK{rng.randrange(100000,900000):06d}"
            if rid not in used: used.add(rid); return rid
    subjects=["Pricing","Inventory","Billing","Purchasing","Finance","Sales","Warehouse","Reporting","Master data","Authorization"]
    owners=["ALICE","BOB","CAROL","DAN","ELENA"]
    types=[("K","PROG"),("W","TABU"),("T","CLAS")]
    result=[]
    for i in range(count):
        rid=new_id(); kind,obj=types[i%3]; status="R" if i%3!=1 else "D"; owner=rng.choice(owners)
        title=f"{rng.choice(subjects)} {rng.choice(['update','correction','enhancement','configuration'])} {rid[-6:]}"
        rows["E070"].append([rid,kind,status,"QAS",owner,""])
        rows["E07T"].append([rid,"E",title])
        for j in range(rng.randint(1,4)):
            rows["E071"].append([rid,"R3TR",obj,f"ZLAB_{rid[-6:]}_{j+1}"])
        if kind == "T":
            # This sample includes a Dictionary change and a post-import migration.
            rows["E071"].extend([
                [rid, "R3TR", "TABL", f"ZLAB_CFG_{rid[-6:]}"],
                [rid, "R3TR", "XPRA", f"ZLAB_MIGRATE_{rid[-6:]}"],
            ])
        for j in range(rng.randint(1,3)):
            task=new_id();rows["E070"].append([task,"S","R","",rng.choice(owners),rid])
        if status=="R":state["queues"].setdefault("QAS",[]).append(dict(TRKORR=rid,TARCLI="200",AS4TEXT=title))
        result.append((rid,status,kind,title))
    return seed,result
