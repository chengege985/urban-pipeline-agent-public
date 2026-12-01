import json
import sqlite3

DB = r"E:\大项目\实习\管线健康度实施\outputs\FUSION-04\project\engineering\outputs\fusion\fusion.sqlite3"
db = sqlite3.connect(DB)

print("=== historical_cohort_stats (PHMSA) ===")
for row in db.execute("select stat_id, cohort_id, event_kind, reporting_year, count, denominator, unit, body from historical_cohort_stats"):
    stat_id, cohort, kind, year, count, denom, unit, body = row
    print(stat_id, cohort, kind, year, "count", count, "denom", denom, unit)
    print("   body:", json.loads(body))

print("\n=== accident_cases (NTSB) ===")
for cid, body in db.execute("select case_id, body from accident_cases"):
    print(cid, json.loads(body))

print("\n=== case_evidence ===")
for eid, tid, cid, body in db.execute("select evidence_id, topic_id, case_id, body from case_evidence"):
    print(eid, "topic", tid, "->", json.loads(body))

print("\n=== case_topics ===")
for tid, cid, eid, body in db.execute("select topic_id, case_id, evidence_id, body from case_topics"):
    print(tid, "evidence", eid, "->", json.loads(body))
