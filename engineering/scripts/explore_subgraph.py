import json
import os
import sys
from collections import defaultdict, deque

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from gas_application import schutterwald  # noqa: E402

os.environ.setdefault("SCHUTTERWALD_MODEL_FILE",
                      r"C:\Users\ASUS\.codex\worktrees\004-c1-c8-development\管线健康度实施\urban-pipeline-agent-public-data-cville-schutter\.venv-schutterwald\Lib\site-packages\pandapipes\networks\network_files\gas_net_schutterwald_1bar.json")
model = schutterwald.load_model()
pipes, junctions, sinks, ext = model["pipe"], model["junction"], model["sink"], model["ext_grid"]
type_count = defaultdict(int)
for p in pipes.values():
    type_count[p["type"]] += 1
print("pipe types:", dict(type_count))
print("junctions:", len(junctions), "sinks:", len(sinks), "ext_grid:", len(ext))
sink_junctions = {row["junction"] for row in sinks.values() if row["in_service"]}
sources = [row["junction"] for row in ext.values() if row["in_service"]]
print("sources:", sources)

# Distribution (non-house) subgraph.
dist_adj = defaultdict(list)
house_adj = defaultdict(list)
for key, p in pipes.items():
    if not p["in_service"]:
        continue
    a, b = p["from_junction"], p["to_junction"]
    if p["type"] == "house_connection":
        house_adj[a].append((b, key))
        house_adj[b].append((a, key))
    else:
        dist_adj[a].append((b, key))
        dist_adj[b].append((a, key))

# BFS from first source over distribution pipes, collect junctions; track which have sinks via house pipes.
start = sources[0]
seen = {start}
order = []
queue = deque([start])
while queue and len(seen) < 60:
    node = queue.popleft()
    order.append(node)
    for nb, edge in dist_adj[node]:
        if nb not in seen:
            seen.add(nb)
            queue.append(nb)
print("\nfirst 30 distribution-reachable junctions from source", start)
print(order[:30])
with_sink = [j for j in order if j in sink_junctions]
print("of those, junctions that themselves carry a sink:", with_sink[:20])

# How are sinks attached? Check house_connection endpoints relative to distribution nodes.
sample_house = list(house_adj.items())[:5]
print("\nsample house adjacency:", sample_house)
# Count sink junctions reachable within 1 distribution hop.
near = set()
for j in order[:20]:
    for nb, edge in dist_adj[j]:
        if nb in sink_junctions:
            near.add(nb)
print("sink junctions directly adjacent to first 20 dist nodes:", len(near))
