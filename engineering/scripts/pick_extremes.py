import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from gas_application import schutterwald  # noqa: E402
from gas_application.yuzhong_micro import _baseline  # noqa: E402

MODEL_FILE = r"C:\Users\ASUS\.codex\worktrees\004-c1-c8-development\管线健康度实施\urban-pipeline-agent-public-data-cville-schutter\.venv-schutterwald\Lib\site-packages\pandapipes\networks\network_files\gas_net_schutterwald_1bar.json"
os.environ["SCHUTTERWALD_MODEL_FILE"] = MODEL_FILE
os.environ["SCHUTTERWALD_SOLVER_PYTHON"] = r"E:\大项目\实习\管线健康度实施\.venv-solver\Scripts\python.exe"
hyd, _ = _baseline(schutterwald.VERSION, os.environ["SCHUTTERWALD_SOLVER_PYTHON"])
pressure = hyd["pressure_bar"]
flow = hyd["mass_flow_kg_s"]
model = schutterwald.load_model()

# Source junction pressure.
print("source 168 pressure:", pressure["168"])

# Lowest 5 junctions by real pressure.
low = sorted(pressure.items(), key=lambda kv: kv[1])[:5]
print("lowest pressure junctions:", low)

# Sink junctions attached to cluster nodes: their real pressures.
cluster = [430, 433, 432, 431, 437, 435, 434]
sink_set = {row["junction"] for row in model["sink"].values() if row["in_service"]}
print("\nattached sink pressures (first 3 per cluster node):")
for j in cluster:
    pairs = []
    for key, p in model["pipe"].items():
        if p["type"] != "house_connection" or not p["in_service"]:
            continue
        a, b = p["from_junction"], p["to_junction"]
        if a in sink_set and b == j:
            pairs.append((a, key))
        elif b in sink_set and a == j:
            pairs.append((b, key))
    shown = pairs[:3]
    print(f"  dist {j}: {[(s, pk, pressure[str(s)], flow[f'p-{pk}']) for s, pk in shown]}")
