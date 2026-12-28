"""Exercise disjoint RFC catalog prefix partitions without a real SAP system."""
import pathlib, sys, re
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent/'TD-Server/server'))
import rfc_catalog as catalog
for size in (10000,50000,100000):
    rows=[{'TRKORR':f'DEVK{i:06d}'} for i in range(size)]
    def fake_read(conn,table,where,limit):
        match=re.search(r"TRKORR LIKE '([A-Z0-9]+)%'",where)
        selected=[row for row in rows if not match or row['TRKORR'].startswith(match[1])]
        if len(selected)>limit:raise ValueError('RFC_CATALOG_LIMIT')
        return selected[::-1]
    original=catalog.read
    try:
        catalog.read=fake_read
        result=catalog.catalog_rows(None,'E070',"STRKORR = ' '")
        assert result==rows
        print(f'PASS {size:,} disjoint, ordered catalog keys; no truncation or duplicates')
    finally:catalog.read=original
