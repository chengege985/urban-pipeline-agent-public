import sqlite3

DB = r"E:\大项目\实习\管线健康度实施\outputs\FUSION-04\project\engineering\outputs\fusion\fusion.sqlite3"
db = sqlite3.connect(DB)
tables = [r[0] for r in db.execute("select name from sqlite_master where type='table'")]
print("TABLES:", tables)
for t in tables:
    cols = [c[1] for c in db.execute(f"pragma table_info({t})")]
    n = db.execute(f"select count(*) from {t}").fetchone()[0]
    print(f"\n{t} ({n} rows): {cols}")
