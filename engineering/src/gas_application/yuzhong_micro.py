"""An authorized research graph subset with explicitly illustrative map positions."""
from functools import lru_cache
import math
import os

from . import schutterwald
from .fusion_store import HAZARDOUS, REPAIRED

DISTRICT_ID = "500103"
CENTER = (106.55061, 29.55134)
ZOOM = 18
# Layout offsets in a small area of the district. Original node indices are
# used for topology and engineering inputs only. These are not surveyed coordinates.
POSITIONS = {
    168: (0, 33), 167: (14, 67), 366: (29, 82), 367: (50, 78), 368: (67, 70),
    166: (92, 67), 369: (117, 56), 377: (135, 49), 370: (149, 49),
    169: (26, 31), 27: (46, 18), 293: (64, 9), 296: (82, 22), 307: (100, 14),
    306: (121, 14), 298: (143, 8), 1203: (34, 101), 1206: (54, 94),
    1208: (78, 89), 1207: (122, 77), 1129: (65, 0), 1133: (80, 39),
    1205: (107, 35), 1204: (135, 24),
}
PIPE_INDICES = (1714, 1588, 1589, 1590, 1591, 1572, 1573, 1574, 1715, 1716, 438, 439, 440, 441, 442,
                1869, 1872, 1874, 1873, 1795, 1799, 1871, 1870)


@lru_cache(maxsize=2)
def _baseline(version, interpreter):
    result = schutterwald.execute("baseline", version, solve=bool(interpreter))
    return result["hydraulics"], result["stable_result_sha256"]


def micro_area(repository):
    snapshot = repository.audit()
    model = schutterwald.load_model()
    hydraulic, hydraulic_ref = _baseline(schutterwald.VERSION, os.getenv("SCHUTTERWALD_SOLVER_PYTHON"))
    if hydraulic["status"] == "failed":
        _baseline.cache_clear()
    pressure = hydraulic.get("pressure_bar", {}) if hydraulic["status"] == "ok" else {}
    flow = hydraulic.get("mass_flow_kg_s", {}) if hydraulic["status"] == "ok" else {}
    inlets = {row["junction"] for row in model["ext_grid"].values() if row["in_service"]}
    loads = {row["junction"]: row for row in model["sink"].values() if row["in_service"]}
    node_ids = {idx: f"YZ-N{serial:02}" for serial, idx in enumerate(POSITIONS, 1)}
    nodes = []
    for idx, (x, y) in POSITIONS.items():
        if idx not in model["junction"]:
            raise ValueError("微区节点与原始模型不一致")
        load = loads.get(idx)
        nodes.append({"id": node_ids[idx], "index": idx, "role": "source" if idx in inlets else "load" if load else "junction",
                      "location": [round(106.5489 + x * .000023, 7), round(29.5522 - y * .000017, 7)],
                      "pressure_bar": pressure.get(str(idx)), "demand_kg_s": load["mdot_kg_per_s"] * load["scaling"] if load else None,
                      "annual_m3": load["demand_m3_per_a"] if load else None})
    pipes = []
    for serial, idx in enumerate(PIPE_INDICES, 1):
        token = f"p-{idx}"
        record = repository.asset(token)
        asset, source = record["asset"], record["source"]
        raw = model["pipe"].get(idx)
        if (raw is None or not raw["in_service"] or source["model_file_sha256"] != schutterwald.SHA
                or asset["original_pipe_id"] != idx or asset["raw_attributes"] != raw):
            raise ValueError("微区管段与冻结模型不一致")
        pipes.append({"id": f"YZ-P{serial:02}", "index": idx,
                      "from": node_ids[raw["from_junction"]], "to": node_ids[raw["to_junction"]],
                      "category": "main" if asset["facility_type"] == "MAIN" else "service",
                      "length_m": asset["length_m"], "material": asset["material_family"],
                      "inner_diameter_mm": asset["inner_diameter_mm"], "outer_diameter_mm": asset["outer_diameter_mm"],
                      "installation_year": asset["installation_year"], "flow_kg_s": flow.get(token),
                      "design_pressure": None, "health_score": None})
    history = {}
    for category, cohort in (("main", "MAIN"), ("service", "SERVICE")):
        entries = repository.history(cohort)["statistics"]
        total, hazardous = (entries[kind]["statistic"] for kind in (REPAIRED, HAZARDOUS))
        if total and hazardous and total["reporting_year"] == hazardous["reporting_year"]:
            history[category] = {"year": total["reporting_year"], "repaired": total["count"], "hazardous": hazardous["count"]}
    if repository.audit() != snapshot:
        raise ValueError("微区融合快照在读取期间更新，请刷新")
    if any(value is not None and not math.isfinite(value) for row in nodes for value in (row["pressure_bar"], row["demand_kg_s"])):
        raise ValueError("微区基准值无效")
    return {"district_id": DISTRICT_ID, "center": CENTER, "zoom": ZOOM, "geometry_status": "illustrative",
            "snapshot_sha256": snapshot, "baseline_status": hydraulic["status"], "baseline_result_sha256": hydraulic_ref,
            "nodes": nodes, "pipes": pipes, "category_history": history}
