import os

import pytest
from fastapi.testclient import TestClient

from src.gas_application import schutterwald
from src.gas_application.standalone import create_gas_app


PREFIX = "/api/v1/gas/public-data/fusion"


@pytest.fixture
def client(monkeypatch):
    for name in ("WATER_API_TOKEN", "WATER_PRINCIPALS"):
        monkeypatch.delenv(name, raising=False)
    for name, value in {"WATER_RUNTIME_MODE": "local", "WATER_BIND_HOST": "127.0.0.1",
                        "WATER_ALLOW_LOCAL_SYNTHETIC_ANONYMOUS": "1", "GAS_PUBLIC_DATA_READONLY": "1"}.items():
        monkeypatch.setenv(name, value)
    with TestClient(create_gas_app()) as session:
        yield session


@pytest.fixture
def request_body(client):
    if not all(os.getenv(name) for name in ("GAS_FUSION_DB", "SCHUTTERWALD_MODEL_FILE")):
        pytest.skip("Frozen fusion DB and official model are required")
    overview = client.get(PREFIX + "/overview").json()
    return {"pipe": "p-399", "cohort": "MAIN", "model_version": schutterwald.VERSION,
            "fusion_snapshot_sha256": overview["stable_sha256"], "mode": "topology"}


def prepare(client, body):
    draft = client.post(PREFIX + "/draft", json=body)
    assert draft.status_code == 200, draft.text
    data = draft.json()
    assert data["draft"]["execution_status"] == "not_run"
    return {"draft_id": data["draft_id"], "draft_sha256": data["draft_sha256"], "confirmed": True}


def test_fusion_access_requires_existing_authorization(client, monkeypatch):
    monkeypatch.setenv("GAS_PUBLIC_DATA_READONLY", "0")
    assert client.get(PREFIX + "/overview").status_code == 403
    monkeypatch.setenv("GAS_PUBLIC_DATA_READONLY", "1")
    assert client.get(PREFIX + "/overview", headers={"X-Forwarded-For": "127.0.0.1"}).status_code in {401, 403}
    monkeypatch.setenv("WATER_BIND_HOST", "0.0.0.0")
    assert client.get(PREFIX + "/overview").status_code in {401, 403}


def test_queries_confirmation_and_comparison(client, request_body):
    overview = client.get(PREFIX + "/overview")
    assert overview.headers["Cache-Control"] == "no-store"
    counts = overview.json()["counts"]
    assert [counts[key] for key in ("pipes", "pipe_cohorts", "historical_cohort_stats", "accident_cases", "case_topics", "case_evidence")] == [2559, 3, 4, 1, 6, 10]
    asset = client.get(PREFIX + "/asset/p-399").json()
    assert asset["model"]["asset"]["installation_year"] is None
    service = client.get(PREFIX + "/cohort/SERVICE?limit=1").json()
    assert service["model"]["members"]["total"] == 1506
    assert client.get(PREFIX + "/topic/ntsb:topic:emergency_response").json()["evidence"]
    for changed in ({"model_version": "stale"}, {"fusion_snapshot_sha256": "0" * 64}, {"action": "unavailable"}):
        assert client.post(PREFIX + "/draft", json=request_body | changed).status_code == 409
    refused = prepare(client, request_body)
    assert client.post(PREFIX + "/run", json=refused | {"confirmed": False}).status_code == 409
    assert client.post(PREFIX + "/run", json=refused | {"draft_sha256": "0" * 64}).status_code == 409
    first = client.post(PREFIX + "/run", json=refused).json()
    assert [stage["reachable_load_points"] for stage in first["stages"]] == [1506, 1505, 1506]
    assert client.post(PREFIX + "/run", json=refused).status_code == 409
    second = client.post(PREFIX + "/run", json=prepare(client, request_body | {"pipe": "p-359"})).json()
    comparison = client.post(PREFIX + "/compare", json={"first": first["result_sha256"], "second": second["result_sha256"]}).json()
    assert comparison["second_minus_first"]["newly_disconnected_load_points"] == -1


def test_expired_draft(client, request_body, monkeypatch):
    monkeypatch.setattr("src.gas_application.fusion_api.monotonic", lambda: 1000)
    draft = prepare(client, request_body)
    monkeypatch.setattr("src.gas_application.fusion_api.monotonic", lambda: 1900)
    assert client.post(PREFIX + "/run", json=draft).status_code == 409


def test_failed_hydraulics_keeps_topology(client, request_body, tmp_path, monkeypatch):
    monkeypatch.setenv("SCHUTTERWALD_SOLVER_PYTHON", str(tmp_path / "missing-python"))
    draft = prepare(client, request_body | {"mode": "steady_hydraulics"})
    result = client.post(PREFIX + "/run", json=draft).json()
    assert result["execution_status"] == "partial"
    assert [stage["reachable_load_points"] for stage in result["stages"]] == [1506, 1505, 1506]
    assert all(stage["hydraulics"]["status"] == "failed" and "pressure_bar" not in stage["hydraulics"] for stage in result["stages"])
