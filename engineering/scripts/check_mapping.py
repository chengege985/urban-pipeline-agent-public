import os
import sys
from collections import defaultdict, deque

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from gas_application import schutterwald  # noqa: E402

MODEL_FILE = r"C:\Users\ASUS\.codex\worktrees\004-c1-c8-development\管线健康度实施\urban-pipeline-agent-public-data-cville-schutter\.venv-schutterwald\Lib\site-packages\pandapipes\networks\network_files\gas_net_schutterwald_1bar.json"
os.environ.setdefault("SCHUTTERWALD_MODEL_FILE", MODEL_FILE)
model = schutterwald.load_model()
pipes, sinks = model["pipe"], model["sink"]
sink_junctions = {row["junction"] for row in sinks.values() if row["in_service"]}

dist_adj = defaultdict(list)
house = defaultdict(list)
for key, p in pipes.items():
    if not p["in_service"]:
        continue
    a, b = p["from_junction"], p["to_junction"]
    if p["type"] == "house_connection":
        if a in sink_junctions:
            house[b].append((a, key))
        elif b in sink_junctions:
            house[a].append((b, key))
    else:
        dist_adj[a].append((b, key))
        dist_adj[b].append((a, key))

cluster = [430, 433, 432, 431, 437, 435, 434]
cset = set(cluster)
print("house sinks per cluster node:")
for j in cluster:
    print(f"  {j}: {len(house[j])}")

# Internal distribution edges and feeder.
internal = set()
feeder = []
for j in cluster:
    for nb, edge in dist_adj[j]:
        if nb in cset:
            internal.add(edge)
        else:
            feeder.append((j, nb, edge))
print("\ninternal dist edges:", sorted(internal))
print("feeder edges (cluster node -> outside):", feeder)
