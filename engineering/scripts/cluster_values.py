import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from gas_application import schutterwald  # noqa: E402
from gas_application.yuzhong_micro import _baseline  # noqa: E402

MODEL_FILE = r"C:\Users\ASUS\.codex\worktrees\004-c1-c8-development\管线健康度实施\urban-pipeline-agent-public-data-cville-schutter\.venv-schutterwald\Lib\site-packages\pandapipes\networks\network_files\gas_net_schutterwald_1bar.json"
os.environ.setdefault("SCHUTTERWALD_MODEL_FILE", MODEL_FILE)
interpreter = r"E:\大项目\实习\管线健康度实施\.venv-solver\Scripts\python.exe"
os.environ["SCHUTTERWALD_SOLVER_PYTHON"] = interpreter
hyd, digest = _baseline(schutterwald.VERSION, interpreter)
print("status:", hyd["status"], "digest:", digest[:16])
pressure = hyd["pressure_bar"]
flow = hyd["mass_flow_kg_s"]

cluster_nodes = [430, 433, 432, 431, 437, 435, 434]
main_pipes = [1179, 1182, 1183, 1184, 1188, 1189, 1191]
print("\nreal junction pressures (bar):")
for j in cluster_nodes:
    print(f"  junction {j}: {pressure.get(str(j))}")
print("\nreal distribution pipe mass flows (kg/s):")
for p in main_pipes:
    print(f"  p-{p}: {flow.get(f'p-{p}')}")

# global pressure stats to design band
all_p = list(pressure.values())
print(f"\nnetwork pressure min/max: {min(all_p):.6f} / {max(all_p):.6f}")
# house pipe flows for a few
house_sample = [1719, 1720, 1721]
for p in house_sample:
    print(f"  house p-{p}: {flow.get(f'p-{p}')}")
