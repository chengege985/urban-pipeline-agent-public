import json
import sqlite3

DB = r"E:\大项目\实习\管线健康度实施\outputs\FUSION-04\project\engineering\outputs\fusion\fusion.sqlite3"
db = sqlite3.connect(DB)

for table, key in [("nodes", "node_id"), ("pipes", "pipe_id"), ("building_loads", "load_id"), ("sources", "node_id")]:
    print("=" * 20, table)
    for rid, body in db.execute(f"select {key}, body from {table} limit 3"):
        print(rid, "->", json.loads(body))

# Numeric spread across node bodies to find pressure/flow keys.
keys = set()
for (body,) in db.execute("select body from nodes"):
    keys.update(json.loads(body).keys())
print("\nNODE KEYS:", sorted(keys))
pkeys = set()
for (body,) in db.execute("select body from pipes"):
    pkeys.update(json.loads(body).keys())
print("PIPE KEYS:", sorted(pkeys))
