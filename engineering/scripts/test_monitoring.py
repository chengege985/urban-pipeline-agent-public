import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from gas_application import cq_fusion, cq_monitoring  # noqa: E402

os.environ.setdefault("SCHUTTERWALD_MODEL_FILE",
                      r"C:\Users\ASUS\.codex\worktrees\004-c1-c8-development\管线健康度实施\urban-pipeline-agent-public-data-cville-schutter\.venv-schutterwald\Lib\site-packages\pandapipes\networks\network_files\gas_net_schutterwald_1bar.json")
os.environ.setdefault("SCHUTTERWALD_SOLVER_PYTHON", r"E:\大项目\实习\管线健康度实施\.venv-solver\Scripts\python.exe")
os.environ.setdefault("GAS_FUSION_DB",
                      r"E:\大项目\实习\管线健康度实施\outputs\FUSION-04\project\engineering\outputs\fusion\fusion.sqlite3")

area = cq_fusion.load("site")
report = cq_monitoring.build_monitoring(area)
print("status:", report["status"], "data_mode:", report["data_mode"])
print("band:", report["band"])
print("census:", report["census"])
print("result digest:", report["result_sha256"][:16])
print("\nchannels with events:")
for ch in report["channels"]:
    for ev in ch["events"]:
        print(" ", ch["asset_id"], ch["metric"], ev["kind"], ev.get("cause"),
              "value", ch["value"], ev.get("reason", ""))
print("\nPHMSA stats:", len(report["evidence"]["category_stats"]))
print("NTSB case:", report["evidence"]["case"]["title"] if report["evidence"]["case"] else None)
print("evidence topics:", len(report["evidence"]["case"]["evidence_topics"]))
print("\ntotal channels:", len(report["channels"]))
# JSON-serializable check.
json.dumps(report, ensure_ascii=False)
print("JSON serializable: ok")
