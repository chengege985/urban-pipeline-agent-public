"""Frozen SQLite research data and internal read-only data access."""
from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import sqlite3
from tempfile import mkstemp

from . import fusion_inputs
from .fusion_inputs import HAZARDOUS, REPAIRED, digest, encode

SCHEMA_VERSION = 1
SCHEMA = Path(__file__).with_name("fusion_schema.sql")
RESEARCH_NOTICE = "Historical aggregates and accident evidence are independent context for the research model."
CAPABILITIES = [
    ("historical_aggregate", "available", "PHMSA national reporting aggregates for MAIN and SERVICE."),
    ("main_pe_historical", "unavailable", "No joint PE/material leak counts."),
    ("charlottesville", "unavailable", "No authorized fusion snapshot."),
    ("record_history", "unavailable", "Only category aggregates are in scope."),
    ("record_repairs", "unavailable", "No approved repair-level records."),
    ("event_asset_link", "unavailable", "No same-source event and asset evidence."),
    ("l3_dimensions", "unavailable", "No verified cross-source dimensions."),
    ("accident_knowledge", "available", "NTSB case evidence and general topics."),
    ("model_topology", "available", "Original Schutterwald topology."),
    ("model_steady_hydraulics", "available", "Existing Schutterwald research solver; requires its runtime."),
    ("overpressure_reproduction", "unavailable", "No validated controls or transient inputs."),
    ("fusion_scenarios", "draft_only", "Requires user target selection and confirmation; no execution in this store."),
]
FIELDS = {
    "nodes": ("node_id", "source_snapshot_id", "original_node_id"),
    "pipes": ("pipe_id", "source_snapshot_id", "original_pipe_id", "execution_pipe_id", "from_node_id", "to_node_id"),
    "sources": ("source_id", "source_snapshot_id", "original_source_id", "node_id"),
    "building_loads": ("load_id", "source_snapshot_id", "original_load_id", "node_id"),
    "pipe_cohorts": ("cohort_id", "model_snapshot_id", "parent_cohort_id"),
    "pipe_cohort_links": ("link_id", "pipe_id", "cohort_id", "model_snapshot_id"),
    "historical_cohort_stats": ("stat_id", "source_id", "source_snapshot_id", "cohort_id", "event_kind",
                                "reporting_year", "count", "denominator", "denominator_scope", "observation_scope", "unit"),
    "cohort_stat_links": ("link_id", "cohort_id", "event_kind", "stat_id", "historical_snapshot_id", "status"),
    "accident_cases": ("case_id", "source_snapshot_id"),
    "case_topics": ("topic_id", "case_id", "source_snapshot_id", "evidence_id"),
    "case_evidence": ("evidence_id", "topic_id", "case_id", "source_snapshot_id"),
    "cohort_case_links": ("link_id", "cohort_id", "case_id", "topic_id", "evidence_id", "case_snapshot_id"),
}
DATA_TABLES = ("source_snapshots", "capability_status", *FIELDS)

def pack(value):
    return encode(value).decode("utf-8")

def connect(path, read_only=False):
    address = path.resolve(strict=True).as_uri() + "?mode=ro" if read_only else path
    conn = sqlite3.connect(address, uri=read_only, timeout=5)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.row_factory = sqlite3.Row
    return conn

def quality_checks(conn):
    integrity = [row[0] for row in conn.execute("PRAGMA integrity_check")]
    foreign_keys = list(conn.execute("PRAGMA foreign_key_check"))
    if integrity != ["ok"] or foreign_keys:
        raise ValueError("SQLite integrity or foreign-key check failed")

def logical_digest(conn, metadata):
    # All first columns are unique, including the globally unique link_id.
    rows = {table: [tuple(r) for r in conn.execute(f"SELECT * FROM {table} ORDER BY 1")]
            for table in DATA_TABLES}
    return digest(encode({"metadata": metadata, "tables": rows}))

def insert(conn, name, rows, columns):
    values = ",".join("?" for _ in columns)
    conn.executemany(f"INSERT INTO {name} VALUES ({values})", rows)

def write_database(conn, metadata, snapshots, tables):
    schema = SCHEMA.read_text(encoding="utf-8")
    rules = b"\0".join(p.read_text(encoding="utf-8").encode("utf-8")
                       for p in (SCHEMA, Path(__file__), Path(fusion_inputs.__file__)))
    conn.executescript(schema)
    conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
    with conn:
        insert(conn, "source_snapshots", [(snapshot, source, version, pack(body))
                                         for source, snapshot, version, body in snapshots], range(4))
        insert(conn, "capability_status", CAPABILITIES, range(3))
        for name, fields in FIELDS.items():
            rows = tables[name]
            if name == "historical_cohort_stats":
                rows = [{**r, "reporting_year": int(r["period_start"][:4]), "unit": "reported_leaks"} for r in rows]
            insert(conn, name, [tuple(r[field] for field in fields) + (pack(r),) for r in rows], (*fields, "body"))
        quality_checks(conn)
        metadata = {**metadata, "schema_version": SCHEMA_VERSION, "schema_sha256": digest(schema.encode("utf-8")),
                    "rules_sha256": digest(rules)}
        stable = logical_digest(conn, metadata)
        conn.execute("INSERT INTO build_manifest VALUES (?,?,?)", (SCHEMA_VERSION, stable, pack(metadata)))
    return stable

def build_database(inputs, model, destination):
    inputs, model, destination = Path(inputs), Path(model), Path(destination)
    # A configured destination must not alias a source, directory, or symlink.
    if destination.suffix.lower() not in {".sqlite", ".sqlite3"} or destination.is_symlink():
        raise ValueError("Expected a dedicated SQLite output file")
    if destination.exists():
        FusionRepository(destination).overview()
    metadata, snapshots, tables = fusion_inputs.read_inputs(inputs, model)
    destination.parent.mkdir(parents=True, exist_ok=True)
    fd, name = mkstemp(prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent)
    os.close(fd)
    temporary = Path(name)
    try:
        with closing(connect(temporary)) as conn:
            stable = write_database(conn, metadata, snapshots, tables)
        FusionRepository(temporary).audit()
        temporary.replace(destination)
        return stable
    finally:
        temporary.unlink(missing_ok=True)

def one_body(conn, sql, params=()):
    row = conn.execute(sql, params).fetchone()
    if row is None:
        raise KeyError(params[0] if params else "missing row")
    return json.loads(row[0])

def bodies(conn, sql, params=()):
    return [json.loads(row[0]) for row in conn.execute(sql, params)]

def read_manifest(conn):
    if conn.execute("PRAGMA user_version").fetchone()[0] != SCHEMA_VERSION:
        raise ValueError("Unsupported fusion database schema")
    row = conn.execute("SELECT version, stable_sha256, body FROM build_manifest").fetchone()
    if row is None or row["version"] != SCHEMA_VERSION:
        raise ValueError("Missing fusion database manifest")
    meta = json.loads(row["body"])
    if meta["release_commit"] != fusion_inputs.BASELINE or meta["schema_version"] != SCHEMA_VERSION:
        raise ValueError("Unexpected fusion baseline")
    return meta, row["stable_sha256"]

class FusionRepository:
    """Explicitly configured internal repository. No public route or write operation."""

    def __init__(self, path=None):
        configured = path or os.getenv("GAS_FUSION_DB")
        if not configured:
            raise FileNotFoundError("Configure GAS_FUSION_DB for the research database")
        self.path = Path(configured)

    @contextmanager
    def _read(self):
        with closing(connect(self.path, read_only=True)) as conn:
            conn.execute("BEGIN")
            read_manifest(conn)
            yield conn

    def audit(self):
        with self._read() as conn:
            quality_checks(conn)
            meta, stable = read_manifest(conn)
            if logical_digest(conn, meta) != stable:
                raise ValueError("Fusion logical content hash mismatch")
            return stable

    def overview(self):
        with self._read() as conn:
            meta, stable = read_manifest(conn)
            counts = {table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] for table in DATA_TABLES}
            capabilities = [dict(row) for row in conn.execute("SELECT * FROM capability_status ORDER BY capability_id")]
            return {"manifest": meta, "stable_sha256": stable, "counts": counts,
                    "capabilities": capabilities, "snapshots": bodies(conn, "SELECT body FROM source_snapshots ORDER BY source_id")}

    def asset(self, pipe):
        with self._read() as conn:
            item = one_body(conn, "SELECT body FROM pipes WHERE pipe_id=? OR execution_pipe_id=?", (pipe, pipe))
            groups = bodies(conn, "SELECT c.body FROM pipe_cohort_links l JOIN pipe_cohorts c USING(cohort_id) "
                                 "WHERE l.pipe_id=? ORDER BY c.cohort_id", (item["pipe_id"],))
            return {"asset": item, "cohorts": groups, "source": self._snapshot(conn, item["source_snapshot_id"])}

    @staticmethod
    def _snapshot(conn, snapshot):
        return one_body(conn, "SELECT body FROM source_snapshots WHERE snapshot_id=?", (snapshot,))

    def members(self, cohort, *, offset=0, limit=50):
        if type(limit) is not int or type(offset) is not int or not 1 <= limit <= 200 or not 0 <= offset <= 2147483647:
            raise ValueError("Use nonnegative offset and limit 1–200")
        with self._read() as conn:
            one_body(conn, "SELECT body FROM pipe_cohorts WHERE cohort_id=?", (cohort,))
            total = conn.execute("SELECT COUNT(*) FROM pipe_cohort_links WHERE cohort_id=?", (cohort,)).fetchone()[0]
            records = bodies(conn, "SELECT p.body FROM pipe_cohort_links l JOIN pipes p USING(pipe_id) "
                                   "WHERE l.cohort_id=? ORDER BY l.pipe_id LIMIT ? OFFSET ?", (cohort, limit, offset))
            return {"cohort_id": cohort, "total": total, "offset": offset, "limit": limit, "items": records}

    @staticmethod
    def _history(conn, cohort):
        results = {}
        for row in conn.execute("SELECT l.event_kind,l.status,l.snapshot_id,s.body,s.reporting_year,s.unit "
                                "FROM cohort_stat_links l LEFT JOIN historical_cohort_stats s USING(stat_id) "
                                "WHERE l.cohort_id=? ORDER BY l.event_kind", (cohort,)):
            data = {**json.loads(row["body"]), "reporting_year": row["reporting_year"], "unit": row["unit"]} if row["body"] else None
            results[row["event_kind"]] = {"status": row["status"], "statistic": data,
                                          "source": FusionRepository._snapshot(conn, row["snapshot_id"]),
                                          "reason": None if data else "No joint PE/material leak counts.",
                                          "source_share": {"numerator": data["count"], "denominator": data["denominator"],
                                                           "scope": data["denominator_scope"]} if data else None}
        total, hazardous = (results[k]["statistic"] for k in (REPAIRED, HAZARDOUS))
        share = {"numerator": hazardous["count"], "denominator": total["count"],
                 "scope": "All reported repaired/eliminated leaks in this cohort and snapshot"} if total and hazardous and total["count"] else None
        return {"statistics": results, "within_cohort_hazardous_share": share, "scope": RESEARCH_NOTICE}

    def history(self, cohort):
        with self._read() as conn:
            one_body(conn, "SELECT body FROM pipe_cohorts WHERE cohort_id=?", (cohort,))
            return self._history(conn, cohort)

    @staticmethod
    def _topic(conn, topic):
        row = one_body(conn, "SELECT body FROM case_topics WHERE topic_id=?", (topic,))
        return {"topic": row, "case": one_body(conn, "SELECT body FROM accident_cases WHERE case_id=?", (row["case_id"],)),
                "source": FusionRepository._snapshot(conn, row["source_snapshot_id"]),
                "evidence": bodies(conn, "SELECT body FROM case_evidence WHERE topic_id=? ORDER BY evidence_id", (topic,))}

    def topic(self, topic):
        with self._read() as conn:
            return self._topic(conn, topic)

    def cohort(self, cohort):
        with self._read() as conn:
            entry = one_body(conn, "SELECT body FROM pipe_cohorts WHERE cohort_id=?", (cohort,))
            links = bodies(conn, "SELECT body FROM cohort_case_links WHERE cohort_id=? ORDER BY topic_id", (cohort,))
            return {"model": entry, "model_source": self._snapshot(conn, entry["model_snapshot_id"]),
                    "history": self._history(conn, cohort), "knowledge_status": "available" if links else "unavailable",
                    "knowledge": [{"relationship": link, **self._topic(conn, link["topic_id"])} for link in links]}

    def validate_scenario(self, cohort, mode="topology", *, model_version=None, history=False, cases=False):
        with self._read() as conn:
            entry = one_body(conn, "SELECT body FROM pipe_cohorts WHERE cohort_id=?", (cohort,))
            source = self._snapshot(conn, entry["model_snapshot_id"])
            contract = read_manifest(conn)[0]["scenario_contract"]
            if model_version is not None and model_version != source["version"]:
                raise ValueError("Scenario model version mismatch")
            if entry["model_outage_status"] != "ready" or mode not in contract["calculation_modes"]:
                raise ValueError("Research action unavailable for this cohort or mode")
            history_refs = [r[0] for r in conn.execute("SELECT stat_id FROM cohort_stat_links "
                            "WHERE cohort_id=? AND status='available' ORDER BY event_kind", (cohort,))] if history else []
            case_refs = [r[0] for r in conn.execute("SELECT topic_id FROM cohort_case_links "
                          "WHERE cohort_id=? ORDER BY topic_id", (cohort,))] if cases else []
            return {"cohort_id": cohort, "model_version": source["version"], "model_snapshot_id": entry["model_snapshot_id"],
                    "action": contract["action"], "mode": mode, "target_pipe_id": None,
                    "confirmation_status": "pending_user_selection_and_confirmation", "execution_status": "not_run",
                    "history_status": ("available" if history_refs else "unavailable") if history else "not_requested",
                    "case_status": ("available" if case_refs else "unavailable") if cases else "not_requested",
                    "historical_references": history_refs, "case_references": case_refs,
                    "assumptions": ["One selected model pipe is unavailable under the original boundary inputs.", RESEARCH_NOTICE],
                    "capability_limits": contract["excluded"]}
