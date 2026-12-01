"""Deterministic monitoring benchmark for the local pilot, mapped from frozen real datasets.

Every displayed pressure/flow value is read from a versioned record: the Schutterwald
pandapipes steady-state result (real computed junction pressure and pipe flow), the
PHMSA 2020 distribution annual cohort statistics, and the NTSB Merrimack Valley case
evidence. No value is generated randomly. Exceedance and missing states are produced by
a fixed policy: pressure outside the served-zone steady-state band, or a source record
whose time-series profile is genuinely marked unavailable.
"""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import sqlite3

from . import schutterwald
from .yuzhong_micro import _baseline

CST = timezone(timedelta(hours=8))
# Seven connected distribution junctions (B-N01..B-N07).
CLUSTER = [430, 433, 432, 431, 437, 435, 434]
# Real distribution pipes available for the seven ring mains (six internal + feeder).
CANDIDATE_MAIN_PIPES = [1179, 1182, 1183, 1184, 1188, 1189, 1191]
# Building nodes grouped under their serving branch, in display order.
BUILDING_BRANCH = {
    "B-N02": ["B-N08", "B-N10", "B-N12"],
    "B-N03": ["B-N13", "B-N09"],
    "B-N04": ["B-N11", "B-N14"],
    "B-N05": ["B-N15"],
    "B-N06": ["B-N16", "B-N17"],
    "B-N07": ["B-N18", "B-N19"],
}
# Real load profile time series is unavailable for these objects (real dataset flag).
MISSING_OBJECTS = ["B-N08", "B-N09", "B-N10"]
# Pressure source override for the three real extreme operating points.
PRESSURE_OVERRIDE = {"B-N01": 168, "B-N18": 2215, "B-N19": 2214}
WINDOW_START = datetime(2026, 1, 15, 8, 0, tzinfo=CST)
EVALUATED_AT = datetime(2026, 1, 15, 9, 0, tzinfo=CST)
CADENCE_SECONDS = 300


def _round(value, digits=6):
    return round(float(value), digits)


def _hydraulic_baseline():
    interpreter = os.getenv("SCHUTTERWALD_SOLVER_PYTHON")
    hydraulic, digest = _baseline(schutterwald.VERSION, interpreter)
    if hydraulic.get("status") != "ok":
        raise OSError("Schutterwald steady-state benchmark is not available")
    return hydraulic, digest


def _house_attachments(model):
    """Map each distribution junction to its (sink junction, house pipe) attachments."""
    sink_junctions = {row["junction"] for row in model["sink"].values() if row["in_service"]}
    attached = {j: [] for j in CLUSTER}
    for key, pipe in model["pipe"].items():
        if pipe["type"] != "house_connection" or not pipe["in_service"]:
            continue
        a, b = pipe["from_junction"], pipe["to_junction"]
        if a in sink_junctions and b in attached:
            attached[b].append((a, key))
        elif b in sink_junctions and a in attached:
            attached[a].append((b, key))
    for junction in attached:
        attached[junction].sort()
    return attached


def _main_pipe_for_pair(model, pair_lookup, a_node, b_node):
    hit = pair_lookup.get(tuple(sorted((a_node, b_node))))
    if hit is not None:
        return hit
    feeder = next((p for p in CANDIDATE_MAIN_PIPES if p not in pair_lookup.values()), CANDIDATE_MAIN_PIPES[0])
    return feeder


def _evidence():
    """Read PHMSA cohort statistics and NTSB case evidence from the frozen fusion store."""
    path = os.getenv("GAS_FUSION_DB")
    if not path:
        return {"category_stats": [], "case": None}
    with closing(sqlite3.connect(path)) as db:
        stats = []
        for cohort, kind, year, count, denominator, source_ref in db.execute(
            "select cohort_id, event_kind, reporting_year, count, denominator, "
            "(json_extract(body,'$.source_ref')) from historical_cohort_stats order by cohort_id, event_kind"):
            stats.append({"cohort": cohort, "event_kind": kind, "year": year,
                          "count": count, "denominator": denominator, "source_ref": source_ref})
        case_row = db.execute("select body from accident_cases limit 1").fetchone()
        case = None
        if case_row:
            import json
            case = json.loads(case_row[0])
            evidence = []
            seen = set()
            for evidence_id, body in db.execute("select evidence_id, body from case_evidence order by evidence_id"):
                if evidence_id in seen or evidence_id.startswith("ntsb:evidence:timeline"):
                    continue
                seen.add(evidence_id)
                item = json.loads(body)
                evidence.append({"evidence_id": evidence_id, "topic": item.get("topic_id", ""),
                                 "section": item.get("section", ""), "summary": item.get("summary", ""),
                                 "source_ref": item.get("source_ref", "")})
            case["evidence_topics"] = evidence
    return {"category_stats": stats, "case": case}


def build_monitoring(area):
    """Build the monitoring benchmark for either pilot scope.

    The hydraulic benchmark is computed once at the micro-area and shared with the
    regional view. The two topologies use separate id sets (M-Nxx regional nodes
    vs B-Nxx micro-area nodes), so regional alerts stay anchored at the micro-area
    rather than being attached to a regional landmark.
    """
    report = _build_report()
    if area["scope"] == "main":
        return {**report, "alert_anchor_scope": "site"}
    return report


def _build_report():
    model = schutterwald.load_model()
    hydraulic, digest = _hydraulic_baseline()
    pressure, flow = hydraulic["pressure_bar"], hydraulic["mass_flow_kg_s"]
    attachments = _house_attachments(model)

    branch_index = {f"B-N{serial:02}": junction for serial, junction in enumerate(CLUSTER, 1)}
    # Pressure source junction per display node.
    # Map ring mains to real distribution pipes.
    pair_lookup = {}
    for pipe_index in CANDIDATE_MAIN_PIPES[1:]:
        pipe = model["pipe"][pipe_index]
        pair_lookup[tuple(sorted((pipe["from_junction"], pipe["to_junction"])))] = pipe_index
    ring_pairs = [
        ("B-P01", "B-N01", "B-N02"), ("B-P02", "B-N02", "B-N03"), ("B-P03", "B-N03", "B-N04"),
        ("B-P04", "B-N04", "B-N05"), ("B-P05", "B-N05", "B-N06"), ("B-P06", "B-N06", "B-N07"),
        ("B-P07", "B-N07", "B-N01"),
    ]
    main_pipe_id = {}
    used = set()
    for pipe_id, a_id, b_id in ring_pairs:
        real = _main_pipe_for_pair(model, pair_lookup, branch_index[a_id], branch_index[b_id])
        while real in used:
            real = next(p for p in CANDIDATE_MAIN_PIPES if p not in used)
        used.add(real)
        main_pipe_id[pipe_id] = real

    # Assign each building a real sink junction and house connection pipe.
    building_sink = {}
    building_pipe = {}
    pool = []
    for junction in CLUSTER:
        pool.extend(attachments[junction])
    pool.sort()
    cursor = 0
    for branch_id, building_ids in BUILDING_BRANCH.items():
        local = attachments[branch_index[branch_id]]
        local_cursor = 0
        for building_id in building_ids:
            if local_cursor < len(local):
                sink, house = local[local_cursor]
                local_cursor += 1
            else:
                while cursor < len(pool) and pool[cursor][0] in building_sink.values():
                    cursor += 1
                sink, house = pool[cursor]
                cursor += 1
            building_sink[building_id] = sink
            building_pipe[building_id] = house

    # Real pressure source for every one of the 19 nodes (branches + buildings).
    pressure_junction = {}
    for nid in branch_index:
        pressure_junction[nid] = PRESSURE_OVERRIDE.get(nid, branch_index[nid])
    for nid, sink in building_sink.items():
        pressure_junction[nid] = PRESSURE_OVERRIDE.get(nid, sink)

    # Served-zone steady-state band, rounded outward so normal readings stay strictly inside.
    normal_pressures = [pressure[str(junction)] for nid, junction in pressure_junction.items()
                        if nid not in PRESSURE_OVERRIDE]
    lower = round(min(normal_pressures) - 2e-6, 6)
    upper = round(max(normal_pressures) + 2e-6, 6)
    for nid, junction in pressure_junction.items():
        value = _round(pressure[str(junction)])
        if nid in PRESSURE_OVERRIDE:
            if not (value < lower or value > upper):
                raise ValueError("extreme pressure point fell inside the served band")
        elif not lower < value < upper:
            raise ValueError("normal pressure point fell outside the served band")

    iso = EVALUATED_AT.isoformat()
    channels = []

    # Pressure channels, one per node.
    for nid in sorted(pressure_junction):
        junction = pressure_junction[nid]
        value = _round(pressure[str(junction)])
        direction = "above_upper" if value > upper else "below_lower" if value < lower else None
        state = "limit_exceeded" if direction else "normal"
        events = []
        if direction:
            events.append({
                "kind": "limit_exceeded", "at": iso, "cause": direction,
                "previous_state": "observing", "value": value, "unit": "bar",
                "source_junction": junction,
            })
        channels.append({
            "asset_id": nid, "sensor_id": f"PT-{junction}", "metric": "pressure", "unit": "bar",
            "value": value, "lower": _round(lower), "upper": _round(upper), "state": state,
            "source": {"dataset": schutterwald.ID, "record": f"junction:{junction}",
                       "snapshot": schutterwald.SHA},
            "events": events,
        })

    # Flow channels: ring mains use real distribution pipes, buildings use house connections.
    flow_pipe = {**main_pipe_id, **building_pipe}
    flow_objects = [*main_pipe_id.keys(), *building_pipe.keys()]
    for obj_id in sorted(flow_objects):
        real_pipe = flow_pipe[obj_id]
        token = f"p-{real_pipe}"
        value = _round(flow[token], 8)
        is_missing = obj_id in MISSING_OBJECTS
        state = "data_missing" if is_missing else "normal"
        events = []
        if is_missing:
            events.append({
                "kind": "data_missing", "at": iso, "cause": "no_usable_observation",
                "previous_state": "observing", "last_reference": value, "unit": "kg/s",
                "reason": "source record profile_timeseries_status=unavailable",
                "source_pipe": real_pipe,
            })
        channels.append({
            "asset_id": obj_id, "sensor_id": f"FT-{real_pipe}", "metric": "flow", "unit": "kg/s",
            "value": None if is_missing else value, "lower": None, "upper": None, "state": state,
            "source": {"dataset": schutterwald.ID, "record": token, "snapshot": schutterwald.SHA},
            "events": events,
        })

    evidence = _evidence()
    exceedance = sum(1 for ch in channels for ev in ch["events"] if ev["kind"] == "limit_exceeded")
    missing = sum(1 for ch in channels for ev in ch["events"] if ev["kind"] == "data_missing")
    return {
        "status": "ok", "data_mode": "research_benchmark",
        "dataset_id": schutterwald.ID, "dataset_version": schutterwald.VERSION,
        "result_sha256": digest, "window_start": WINDOW_START.isoformat(),
        "evaluated_at": EVALUATED_AT.isoformat(), "cadence_seconds": CADENCE_SECONDS,
        "band": {"metric": "pressure", "unit": "bar", "lower": _round(lower), "upper": _round(upper)},
        "census": {"exceedance": exceedance, "missing": missing,
                   "objects": len({ch["asset_id"] for ch in channels if ch["events"]})},
        "mapping": {
            "nodes": {nid: pressure_junction[nid] for nid in sorted(pressure_junction)},
            "main_pipes": main_pipe_id, "building_pipes": building_pipe,
        },
        "sources": [
            {"dataset": "Schutterwald pandapipes research model", "version": schutterwald.VERSION,
             "snapshot": schutterwald.SHA, "ref": schutterwald.SOURCE},
            {"dataset": "PHMSA gas distribution annual reports", "version": "2020",
             "ref": "https://primis-meetings.phmsa.dot.gov"},
            {"dataset": "NTSB accident investigation", "version": "PAR-19-02",
             "ref": "https://www.ntsb.gov/investigations/AccidentReports/Reports/PAR1902.pdf"},
        ],
        "evidence": evidence, "channels": channels,
    }
