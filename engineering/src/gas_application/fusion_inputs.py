"""Validate the versioned FUSION artifacts consumed by the SQLite builder."""
from datetime import date
from hashlib import sha256
import json
from pathlib import Path

from . import schutterwald

BASELINE = "553b9c87706c17f2d4113dabcdafe67438e18fc6"
PHMSA = "phmsa_gas_distribution_annual"
REPAIRED = "reported_leaks_repaired_or_eliminated"
HAZARDOUS = "reported_hazardous_leaks_repaired_or_eliminated"
COHORTS = ("MAIN", "SERVICE", "MAIN_PE")
MODELS = {"nodes": "node", "pipes": "pipe", "sources": "source", "building_loads": "load"}
FUSION_TABLES = {"pipe_cohorts", "pipe_cohort_links", "historical_cohort_stats", "cohort_stat_links",
                 "accident_cases", "case_topics", "case_evidence", "cohort_case_links"}
ABSENT = {"historical_cohort_stats", "risk_events", "historical_assets", "repair_records"}

def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode("utf-8")

def digest(payload):
    return sha256(payload).hexdigest()

def checked_manifest(path, rule):
    contents = json.loads(path.read_bytes())
    payload = {key: value for key, value in contents.items() if key != "stable_sha256"}
    if contents["rule_version"] != rule or digest(encode(payload)) != contents["stable_sha256"]:
        raise ValueError(f"Unsupported or corrupt manifest: {path.name}")
    return contents

def checked_tables(root, manifest, expected, standard=False):
    if set(manifest["tables"]) != expected:
        raise ValueError("Unexpected input tables")
    result = {}
    for name, info in manifest["tables"].items():
        filename = name + ".json"
        if standard and info["path"] != filename:
            raise ValueError("Unexpected table path")
        raw = (root / filename).read_bytes()
        if digest(raw) != info["sha256"]:
            raise ValueError(f"Input hash mismatch: {name}")
        rows = json.loads(raw)
        if not isinstance(rows, list) or len(rows) != info["records" if standard else "count"]:
            raise ValueError(f"Input count mismatch: {name}")
        result[name] = rows
    return result

def checked_model(path, tables, snapshot):
    raw = path.read_bytes()
    if digest(raw) != snapshot["model_file_sha256"] or snapshot["version"] != schutterwald.VERSION:
        raise ValueError("Unexpected Schutterwald model version or hash")
    source = schutterwald._load(raw)
    for name, kind in MODELS.items():
        original = source[{"nodes": "junction", "pipes": "pipe", "sources": "ext_grid", "building_loads": "sink"}[name]]
        rows = tables[name]
        if {r[f"original_{kind}_id"] for r in rows} != set(original) or len(rows) != len(original):
            raise ValueError(f"Changed model index coverage: {name}")
        for row in rows:
            idx = row[f"original_{kind}_id"]
            raw_fields = original[idx]
            if name == "nodes":
                raw_fields = {**raw_fields, **source["junction_geodata"].get(idx, {})}
            if (row["raw_attributes"] != raw_fields
                    or row[f"{kind}_id"] != f"schutterwald:{kind}:{idx}"
                    or row["source_snapshot_id"] != snapshot["source_snapshot_id"]):
                raise ValueError(f"Changed raw model row: {name}")
            if name == "pipes":
                facility = {"pipe": "MAIN", "house_connection": "SERVICE"}[raw_fields["type"]]
                if (row["execution_pipe_id"] != f"p-{idx}" or row["facility_type"] != facility
                        or row["length_m"] != raw_fields["length_km"] * 1000
                        or row["inner_diameter_mm"] != raw_fields["diameter_m"] * 1000
                        or row["roughness_mm"] != raw_fields["k_mm"]
                        or row["from_node_id"] != f"schutterwald:node:{raw_fields['from_junction']}"
                        or row["to_node_id"] != f"schutterwald:node:{raw_fields['to_junction']}"):
                    raise ValueError("Changed topology, attributes or execution identity")
            if name in ("sources", "building_loads") and row["node_id"] != f"schutterwald:node:{raw_fields['junction']}":
                raise ValueError("Changed source or load connection")

def check_stats(rows, snapshot):
    grouped = {kind: {} for kind in (REPAIRED, HAZARDOUS)}
    periods = set()
    for row in rows:
        cohort, kind = row["cohort_id"], row["event_kind"]
        if (row["source_id"] != PHMSA or row["source_snapshot_id"] != snapshot
                or row["usage_scope"] != "public_aggregate_backup_research" or row["availability"] != "available"
                or cohort not in COHORTS[:2] or kind not in grouped or cohort in grouped[kind]
                or row["grouping_dimensions"] != ["facility_type"] or row["material_family"] is not None
                or type(row["count"]) is not int or row["count"] < 0 or type(row["denominator"]) is not int):
            raise ValueError("Invalid or mixed historical statistics")
        start = date.fromisoformat(row["period_start"])
        end = date.fromisoformat(row["period_end"])
        if start != date(start.year, 1, 1) or end != date(start.year, 12, 31):
            raise ValueError("Expected one reporting year")
        periods.add((start.year, row["observation_scope"]))
        grouped[kind][cohort] = row
    if len(periods) != 1:
        raise ValueError("Historical periods or coverage differ")
    for group in grouped.values():
        if set(group) != set(COHORTS[:2]):
            raise ValueError("Missing facility statistic")
        total = sum(r["count"] for r in group.values())
        if any(r["denominator"] != total for r in group.values()) or len({r["denominator_scope"] for r in group.values()}) != 1:
            raise ValueError("Wrong historical denominator")
    if any(grouped[HAZARDOUS][c]["count"] > grouped[REPAIRED][c]["count"] for c in COHORTS[:2]):
        raise ValueError("Hazardous count exceeds all repairs")

def check_membership(model, fusion, snapshot, case_snapshot):
    cohorts = {r["cohort_id"]: r for r in fusion["pipe_cohorts"]}
    if set(cohorts) != set(COHORTS) or len(fusion["pipe_cohorts"]) != len(cohorts) or cohorts["MAIN_PE"]["parent_cohort_id"] != "MAIN":
        raise ValueError("Unexpected cohort definitions")
    if any(r["model_snapshot_id"] != snapshot for r in cohorts.values()):
        raise ValueError("Wrong cohort model snapshot")
    pipes = {r["pipe_id"]: r for r in model["pipes"]}
    expected = {(p["pipe_id"], p["facility_type"]) for p in pipes.values()}
    expected.update((p["pipe_id"], "MAIN_PE") for p in pipes.values()
                    if p["facility_type"] == "MAIN" and p["material_family"] == "PE")
    links = fusion["pipe_cohort_links"]
    actual = {(r["pipe_id"], r["cohort_id"]) for r in links}
    if actual != expected or len(links) != len(actual):
        raise ValueError("Invalid cohort membership")
    for r in links:
        p = pipes[r["pipe_id"]]
        if r["model_snapshot_id"] != snapshot or (r["execution_pipe_id"], r["original_pipe_id"]) != (
                p["execution_pipe_id"], p["original_pipe_id"]):
            raise ValueError("Invalid membership provenance")
    for r in fusion["cohort_case_links"]:
        if (r["relation_scope"] != "general_knowledge_reference" or r["case_snapshot_id"] != case_snapshot
                or r["model_snapshot_id"] != snapshot):
            raise ValueError("Unsupported case association")
    stats = fusion["cohort_stat_links"]
    pairs = {(r["cohort_id"], r["event_kind"]) for r in stats}
    if pairs != {(c, k) for c in COHORTS for k in (REPAIRED, HAZARDOUS)} or len(stats) != len(pairs):
        raise ValueError("Invalid statistic availability mapping")
    for row in stats:
        if (row["model_snapshot_id"] != snapshot or row["source_id"] != PHMSA
                or (row["cohort_id"] == "MAIN_PE") != (row["status"] == "unavailable")
                or (row["cohort_id"] == "MAIN_PE") != (row["stat_id"] is None)):
            raise ValueError("Unavailable history or provenance was changed")

def read_inputs(root, model_path):
    standard_dir = root / "FUSION-02" / "standard"
    history_dir = root / "FUSION-02A"
    fusion_dir = root / "FUSION-03" / "research"
    audited = json.loads((root / "FUSION-01" / "model-statistics.json").read_bytes())
    audit_payload = json.dumps(audited["statistics"], sort_keys=True, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if digest(audit_payload) != audited["stable_sha256"] or audited["statistics"]["model"]["sha256"] != schutterwald.SHA:
        raise ValueError("FUSION-01 model audit mismatch")
    standard = checked_manifest(standard_dir / "manifest.json", "fusion-02-standard/1")
    history = checked_manifest(history_dir / "historical-package.json", "fusion-02a-history/1")
    fusion = checked_manifest(fusion_dir / "manifest.json", "fusion-03/1")
    if (standard["release_commit"] != BASELINE or fusion["release_commit"] != BASELINE
            or history["parent_standard_sha256"] != standard["stable_sha256"]
            or fusion["parents"] != {"standard": standard["stable_sha256"], "historical": history["stable_sha256"]}
            or fusion["source_mode"] != "public_research" or fusion["charlottesville_status"] != "unavailable"):
        raise ValueError("Input baselines or permissions differ")
    case_tables = {"accident_cases", "case_topics", "case_evidence"}
    original = checked_tables(standard_dir, standard, set(MODELS) | case_tables | ABSENT, standard=True)
    refs = checked_tables(fusion_dir, fusion, FUSION_TABLES)
    if any(original[t] for t in ABSENT) or digest((standard_dir / "field-contract.json").read_bytes()) != standard["contract_sha256"]:
        raise ValueError("Unexpected standard records or field contract")
    official = next(s for s in history["source_permissions"] if s["source_id"] == PHMSA)
    if official != fusion["historical"] or refs["historical_cohort_stats"] != history["historical_cohort_stats"]:
        raise ValueError("Historical source chain mismatch")
    src = official["source_file"]
    if Path(src).name != src or digest((history_dir / src).read_bytes()) != official["source_sha256"]:
        raise ValueError("PHMSA evidence PDF mismatch")
    model, case = fusion["model"], fusion["case_knowledge"]
    if (model not in standard["snapshots"] or model["permission_status"] != "upstream_license_verified"
            or case not in standard["snapshots"] or case["permission_status"] != "official_public_text_summary_and_reference"
            or case["extraction_sha256"] != digest(encode({table: original[table] for table in case_tables}))
            or any(refs[t] != original[t] for t in case_tables)):
        raise ValueError("Model or case evidence chain mismatch")
    notice = model["license_file"]
    if Path(notice).name != notice or digest((standard_dir / notice).read_bytes()) != model["license_sha256"]:
        raise ValueError("Model license notice mismatch")
    for t in case_tables:
        if any(row["source_snapshot_id"] != case["source_snapshot_id"] for row in refs[t]):
            raise ValueError("Case source snapshot mismatch")
    for row in refs["cohort_stat_links"]:
        if row["historical_snapshot_id"] != official["snapshot"]:
            raise ValueError("Statistic relation snapshot mismatch")
    check_stats(refs["historical_cohort_stats"], official["snapshot"])
    checked_model(model_path, original, model)
    check_membership(original, refs, model["source_snapshot_id"], case["source_snapshot_id"])
    metadata = {"release_commit": BASELINE, "field_contract_sha256": standard["contract_sha256"],
                "input_hashes": {"audit": audited["stable_sha256"], "standard": standard["stable_sha256"],
                                 "historical": history["stable_sha256"], "fusion": fusion["stable_sha256"]},
                "scenario_contract": fusion["scenario_contract"]}
    snapshots = [("schutterwald", model["source_snapshot_id"], model["version"], model),
                 (PHMSA, official["snapshot"], official["source_version"], official),
                 ("ntsb", case["source_snapshot_id"], case["version"], case)]
    return metadata, snapshots, {**{table: original[table] for table in MODELS}, **refs}
