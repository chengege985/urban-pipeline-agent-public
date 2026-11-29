from copy import deepcopy
import json
import os
from pathlib import Path
import shutil
import sqlite3

import pytest

from src.gas_application.fusion_inputs import HAZARDOUS, REPAIRED, check_stats
from src.gas_application.fusion_store import FusionRepository, build_database, connect


@pytest.fixture(scope="module")
def actual():
    keys = ("GAS_FUSION_DB", "GAS_FUSION_INPUT_ROOT", "SCHUTTERWALD_MODEL_FILE")
    if not all(os.getenv(k) for k in keys):
        pytest.skip("FUSION release inputs and database are not configured")
    return tuple(Path(os.environ[key]) for key in keys)


def test_actual_counts_and_paged_reverse_lookup(actual):
    repo = FusionRepository(actual[0])
    overview = repo.overview()
    counts = overview["counts"]
    assert {key: counts[key] for key in ("nodes", "pipes", "sources", "building_loads",
                                         "pipe_cohort_links", "historical_cohort_stats")} == {
        "nodes": 2559, "pipes": 2559, "sources": 1, "building_loads": 1506,
        "pipe_cohort_links": 3612, "historical_cohort_stats": 4}
    assert {c: repo.members(c, limit=1)["total"] for c in ("MAIN", "SERVICE", "MAIN_PE")} == {
        "MAIN": 1053, "SERVICE": 1506, "MAIN_PE": 1053}
    page = repo.members("MAIN", limit=1)
    assert repo.members("MAIN", offset=1, limit=1)["items"][0] != page["items"][0]
    item = page["items"][0]
    reverse = repo.asset(item["execution_pipe_id"])
    assert reverse["asset"] == item
    assert {r["cohort_id"] for r in reverse["cohorts"]} == {"MAIN", "MAIN_PE"}
    assert reverse["source"]["source_snapshot_id"] == item["source_snapshot_id"]


def test_actual_history_scopes_and_unavailable(actual):
    repo = FusionRepository(actual[0])
    for cohort, figures in {"MAIN": (111120, 36719), "SERVICE": (398643, 159598)}.items():
        total, hazard = figures
        history = repo.history(cohort)
        assert repo.history(cohort) == history
        for kind, expected in ((REPAIRED, (total, 509763)), (HAZARDOUS, (hazard, 196317))):
            row = history["statistics"][kind]
            assert (row["source_share"]["numerator"], row["source_share"]["denominator"]) == expected
            assert row["statistic"]["reporting_year"] == 2020
        within = history["within_cohort_hazardous_share"]
        assert (within["numerator"], within["denominator"]) == (hazard, total)
    pe_history = repo.history("MAIN_PE")
    assert pe_history["within_cohort_hazardous_share"] is None
    assert all(r["statistic"] is None and r["status"] == "unavailable" for r in pe_history["statistics"].values())
    assert {r["capability_id"]: r["status"] for r in repo.overview()["capabilities"]}["charlottesville"] == "unavailable"


def test_actual_knowledge_and_scenario(actual):
    repo = FusionRepository(actual[0])
    topic = repo.topic("ntsb:topic:pressure_control")
    assert topic["evidence"][0]["section"]
    assert topic["source"]["extraction_sha256"]
    assert topic["source"]["original_pdf_sha256"] is None
    assert len(repo.cohort("MAIN")["knowledge"]) == 2
    assert len(repo.cohort("SERVICE")["knowledge"]) == 2
    assert not repo.cohort("MAIN_PE")["knowledge"]
    model = repo.cohort("MAIN")["model_source"]["version"]
    draft = repo.validate_scenario("MAIN", "steady_hydraulics", model_version=model, history=True, cases=True)
    assert draft["execution_status"] == "not_run"
    assert draft["target_pipe_id"] is None
    assert draft["confirmation_status"] == "pending_user_selection_and_confirmation"
    assert len(draft["historical_references"]) == len(draft["case_references"]) == 2
    with pytest.raises(ValueError, match="version"):
        repo.validate_scenario("MAIN", model_version="obsolete")
    with pytest.raises(ValueError, match="unavailable"):
        repo.validate_scenario("SERVICE")


def test_read_only_paging_and_missing_errors(actual, tmp_path):
    repo = FusionRepository(actual[0])
    with pytest.raises(ValueError):
        repo.members("MAIN", limit=201)
    with pytest.raises(KeyError):
        repo.members("MAIN' OR 1=1")
    with pytest.raises(FileNotFoundError):
        FusionRepository(tmp_path / "missing.sqlite3").overview()
    with repo._read() as conn:
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            conn.execute("DELETE FROM pipes")


def test_rebuild_hash_and_atomic_failure(actual, tmp_path, monkeypatch):
    original, inputs, model = actual
    expected = FusionRepository(original).audit()
    destination = tmp_path / "fusion.sqlite3"
    assert build_database(inputs, model, destination) == expected
    content = destination.read_bytes()

    def reject(_):
        raise ValueError("verification rejected")

    monkeypatch.setattr(FusionRepository, "audit", reject)
    with pytest.raises(ValueError, match="verification rejected"):
        build_database(inputs, model, destination)
    assert destination.read_bytes() == content
    assert list(tmp_path.iterdir()) == [destination]


def test_constraints_and_schema_version_on_disposable_copy(actual, tmp_path):
    filename = tmp_path / "fixture.sqlite3"
    shutil.copyfile(actual[0], filename)
    conn = connect(filename)
    try:
        with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY"):
            conn.execute("UPDATE pipes SET from_node_id='missing' WHERE original_index=(SELECT MIN(original_index) FROM pipes)")
        with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
            conn.execute("INSERT INTO pipe_cohort_links SELECT * FROM pipe_cohort_links LIMIT 1")
        with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY"):
            conn.execute("UPDATE historical_cohort_stats SET snapshot_id="
                         "(SELECT snapshot_id FROM source_snapshots WHERE source_id='ntsb')")
        conn.commit()
        conn.execute("PRAGMA user_version=99")
    finally:
        conn.close()
    with pytest.raises(ValueError, match="schema"):
        FusionRepository(filename).overview()


def test_wrong_denominator_and_mixed_snapshots_rejected(actual):
    repo = FusionRepository(actual[0])
    rows = [v["statistic"] for key in ("MAIN", "SERVICE") for v in repo.history(key)["statistics"].values()]
    snapshot = rows[0]["source_snapshot_id"]
    check_stats(rows, snapshot)
    for field, value, error in (("denominator", 1, "denominator"), ("source_snapshot_id", "other", "mixed"),
                                ("source_id", "gas_m0_synthetic", "mixed")):
        modified = deepcopy(rows)
        modified[0][field] = value
        with pytest.raises(ValueError, match=error):
            check_stats(modified, snapshot)
    with repo._read() as conn:
        sources = set(r[0] for r in conn.execute("SELECT source_id FROM source_snapshots"))
        assert sources == {"schutterwald", "phmsa_gas_distribution_annual", "ntsb"}
        stored = json.loads(conn.execute("SELECT body FROM build_manifest").fetchone()[0])
        assert set(stored["input_hashes"]) == {"audit", "standard", "historical", "fusion"}
