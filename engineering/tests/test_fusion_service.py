from dataclasses import replace
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.gas_application import schutterwald
from src.gas_application.fusion_inputs import HAZARDOUS, REPAIRED, digest
from src.gas_application.fusion_service import (
    FusionResearchService, ScenarioConfirmation, compare_completed, stage,
)
from src.gas_application.fusion_store import FusionRepository


@pytest.fixture
def actual():
    if not all(os.getenv(key) for key in ("GAS_FUSION_DB", "SCHUTTERWALD_MODEL_FILE")):
        pytest.skip("Frozen fusion DB and official model are required")
    repo = FusionRepository()
    return SimpleNamespace(repo=repo, workflow=FusionResearchService(repo), snapshot=repo.audit())


def draft(actual, pipe="p-399", **changes):
    params = dict(cohort="MAIN", pipe=pipe, model_version=schutterwald.VERSION,
                  fusion_snapshot_sha256=actual.snapshot, history=True, cases=True)
    return actual.workflow.prepare(**(params | changes))


def confirmed(request):
    return ScenarioConfirmation(True, request.input_sha256, "regression-test", "FUSION-05 acceptance")


def test_frozen_queries_with_sources_and_distinct_statuses(actual):
    for group, pipes, total, hazardous in [("MAIN", 1053, 111120, 36719), ("SERVICE", 1506, 398643, 159598)]:
        result = actual.workflow.query(cohort=group, limit=1)
        second_page = actual.workflow.query(cohort=group, limit=1, offset=1)
        assert result["model"]["members"]["total"] == pipes
        assert result["model"]["members"]["items"] != second_page["model"]["members"]["items"]
        references = result["historical_reference"]
        assert references == second_page["historical_reference"]
        cohort = references["cohorts"][group]
        assert cohort["within_cohort_hazardous_share_status"] == "available"
        for kind, expected in ((REPAIRED, (total, 509763)), (HAZARDOUS, (hazardous, 196317))):
            statistic = references["statistics_by_id"][cohort["links"][kind]["stat_id"]]
            assert (statistic["source_share"]["numerator"], statistic["source_share"]["denominator"]) == expected
            assert statistic["source"]["snapshot"] == statistic["statistic"]["source_snapshot_id"]
        assert cohort["within_cohort_hazardous_share"]["denominator"] == total
        assert len(result["case_knowledge"]["cohorts"][group]["topics"]) == 2
    pe = actual.workflow.query(cohort="MAIN_PE", limit=1)
    assert pe["model"]["members"]["total"] == 1053
    assert pe["historical_reference"]["cohorts"]["MAIN_PE"]["status"] == "unavailable"
    assert pe["historical_reference"]["statistics_by_id"] == {}
    assert pe["case_knowledge"]["cohorts"]["MAIN_PE"]["status"] == "unavailable"
    pipe = actual.workflow.query(pipe="p-399")
    assert pipe["model"]["asset"]["original_pipe_id"] == 399
    assert pipe["model"]["source"]["version"] == schutterwald.VERSION
    assert pipe["model"]["field_status"]["installation_year"] == "unknown"
    assert set(pipe["historical_reference"]["cohorts"]) == {"MAIN", "MAIN_PE"}
    assert len(pipe["historical_reference"]["statistics_by_id"]) == 2
    assert pipe["capabilities"]["charlottesville"]["status"] == "unavailable"
    topic = actual.workflow.topic("ntsb:topic:emergency_response")
    assert all(ref["source_snapshot_id"] == topic["source"]["source_snapshot_id"] for ref in topic["evidence"])


def test_unconfirmed_stale_and_unsupported_do_not_execute(actual, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Rejected request reached the solver")

    monkeypatch.setattr(schutterwald, "execute", forbidden)
    request = draft(actual)
    assert request.execution_status == "not_run"
    for confirmation in (None, replace(confirmed(request), confirmed=False), confirmed(draft(actual, "p-359"))):
        with pytest.raises(ValueError, match="confirmation"):
            actual.workflow.execute(request, confirmation)
    for changes in ({"model_version": "old"}, {"fusion_snapshot_sha256": "old"},
                    {"action": "unsupported"}, {"mode": "unsupported"}, {"original_pipe_index": 123}):
        invalid = replace(request, **changes)
        with pytest.raises(ValueError):
            actual.workflow.execute(invalid, confirmed(invalid))
    service_pipe = actual.repo.members("SERVICE", limit=1)["items"][0]["execution_pipe_id"]
    with pytest.raises(ValueError, match="unavailable"):
        draft(actual, service_pipe, cohort="SERVICE")


def test_stage_distinguishes_preexisting_disconnect():
    raw = {"buildings": [{"id": "retained", "reachable": True}, {"id": "lost", "reachable": False},
                         {"id": "already-off", "reachable": False}], "hydraulics": {"status": "not_requested"},
           "run_id": "id", "stable_result_sha256": "hash"}
    result = stage("outage", {}, raw, {"retained", "lost"}, {"retained": 4, "lost": 2, "already-off": 1})
    assert result["baseline_disconnected"] == result["newly_disconnected_load_points"] == 1
    assert result["disconnected_load_points"] == 2
    assert result["demand_loss_kg_s"] == 3
    assert result["newly_disconnected_demand_kg_s"] == 2


@pytest.mark.skipif(not os.getenv("SCHUTTERWALD_SOLVER_PYTHON"), reason="Locked solver is required")
def test_actual_steady_state_closure(actual):
    model = schutterwald.model_path()
    database = actual.repo.path
    before = [digest(path.read_bytes()) for path in (model, database)]
    request = draft(actual, mode="steady_hydraulics")
    run = actual.workflow.execute(request, confirmed(request))
    baseline, outage, restored = run["stages"]
    assert run["execution_status"] == "completed", run["errors"]
    assert [row["reachable_load_points"] for row in run["stages"]] == [1506, 1505, 1506]
    assert [row["newly_disconnected_load_points"] for row in run["stages"]] == [0, 1, 0]
    assert outage["newly_disconnected_demand_kg_s"] > 0
    assert outage["newly_disconnected_demand_kg_s"] == outage["demand_loss_kg_s"]
    assert baseline["hydraulics"] == restored["hydraulics"]
    assert run["restoration"] == {"input_verified": True, "topology_verified": True,
                                   "baseline_result_reused": True, "hydraulic_status": "available"}
    assert run["hydraulic_changes"]["restored"]["mass_flow_kg_s"]["max_abs_delta"] == 0.0
    for row in run["stages"]:
        assert row["hydraulics"]["mass_balance_error_kg_s"] <= 1e-6
    assert [digest(path.read_bytes()) for path in (model, database)] == before


@pytest.mark.parametrize("missing,status", [(True, "unavailable"), (False, "failed")])
def test_hydraulic_failure_keeps_topology(actual, monkeypatch, tmp_path, missing, status):
    if missing:
        monkeypatch.delenv("SCHUTTERWALD_SOLVER_PYTHON", raising=False)
    else:
        monkeypatch.setenv("SCHUTTERWALD_SOLVER_PYTHON", str(Path(tmp_path) / "missing-python"))
    request = draft(actual, mode="steady_hydraulics")
    result = actual.workflow.execute(request, confirmed(request))
    assert result["execution_status"] == "partial"
    assert [row["reachable_load_points"] for row in result["stages"]] == [1506, 1505, 1506]
    assert set(result["errors"]) == {"baseline", "outage", "restored"}
    for row in result["stages"]:
        assert row["hydraulics"]["status"] == status
        assert "pressure_bar" not in row["hydraulics"] and "mass_flow_kg_s" not in row["hydraulics"]
    assert not result["restoration"]["baseline_result_reused"]
    with pytest.raises(ValueError, match="completed"):
        compare_completed(result, result)


def test_actual_topology_comparison_and_record_tampering(actual):
    outage, redundant = draft(actual), draft(actual, "p-359", history=False, cases=False)
    first = actual.workflow.execute(outage, confirmed(outage))
    second = actual.workflow.execute(redundant, confirmed(redundant))
    result = compare_completed(first, second)
    assert result["second_minus_first"]["newly_disconnected_load_points"] == -1
    assert result["second_minus_first"]["newly_disconnected_demand_kg_s"] < 0
    assert result["hydraulic_changes"]["status"] == "not_applicable"
    assert second["evidence"]["historical_reference"]["status"] == "not_applicable"
    with pytest.raises(ValueError, match="intact"):
        compare_completed(first, {**second, "units": {"demand": "invalid"}})
