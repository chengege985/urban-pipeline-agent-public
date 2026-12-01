import os
import sys
from collections import defaultdict, deque

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from gas_application import schutterwald  # noqa: E402

os.environ.setdefault("SCHUTTERWALD_MODEL_FILE",
                      r"C:\Users\ASUS\.codex\worktrees\004-c1-c8-development\管线健康度实施\urban-pipeline-agent-public-data-cville-schutter\.venv-schutterwald\Lib\site-packages\pandapipes\networks\network_files\gas_net_schutterwald_1bar.json")
model = schutterwald.load_model()
pipes, sinks = model["pipe"], model["sink"]
sink_junctions = {row["junction"] for row in sinks.values() if row["in_service"]}

dist_adj = defaultdict(list)
house = defaultdict(list)  # distribution node -> [(sink junction, pipe key)]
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

# Distribution nodes ranked by attached house sinks.
ranked = sorted(house, key=lambda j: len(house[j]), reverse=True)
print("top dist nodes by house sinks:", [(j, len(house[j])) for j in ranked[:8]])


def cluster_from(seed, size=7):
    chosen = [seed]
    chosen_set = {seed}
    queue = deque([seed])
    while len(chosen) < size and queue:
        node = queue.popleft()
        for nb, edge in sorted(dist_adj[node]):
            if nb not in chosen_set:
                chosen_set.add(nb)
                chosen.append(nb)
                queue.append(nb)
                if len(chosen) == size:
                    break
    return chosen


for seed in ranked[:5]:
    chosen = cluster_from(seed)
    cset = set(chosen)
    total_sinks = sum(len(house[j]) for j in chosen)
    # distribution edges internal to cluster (to detect a cycle / ring)
    internal = set()
    for j in chosen:
        for nb, edge in dist_adj[j]:
            if nb in cset:
                internal.add(edge)
    print(f"\nseed {seed}: cluster {chosen}")
    print(f"  attached sinks total {total_sinks}, internal dist edges {len(internal)} (nodes {len(chosen)}; ring needs >=7)")
