import json
import os

import pytest
from fastapi.testclient import TestClient

from src.gas_application.standalone import create_gas_app


PATH = "/api/v1/gas/engineering/research-pilot"
ALLOWED = {"X-Water-Token": "yuzhong-research-test"}
OTHER = {"X-Water-Token": "yuzhong-unrelated-test"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("WATER_RUNTIME_MODE", "controlled")
    monkeypatch.setenv("WATER_BIND_HOST", "127.0.0.1")
    monkeypatch.setenv("GAS_YUZHONG_RESEARCH_PREVIEW", "1")
    monkeypatch.delenv("GAS_SCENARIO_AUDIT_DB", raising=False)
    monkeypatch.setenv("WATER_PRINCIPALS", json.dumps({
        ALLOWED["X-Water-Token"]: {"actor_id": "pilot", "scope": "internal", "modes": [], "corpora": ["gas-yuzhong-research"]},
        OTHER["X-Water-Token"]: {"actor_id": "unrelated", "scope": "internal", "modes": [], "corpora": []},
    }))
    with TestClient(create_gas_app()) as client:
        yield client


def test_research_scope_needs_explicit_loopback_and_corpus(client, monkeypatch):
    assert client.get(PATH + "/overview").status_code == 401
    assert client.get(PATH + "/overview", headers=OTHER).status_code == 403
    assert client.get(PATH + "/overview", headers=ALLOWED | {"X-Forwarded-For": "127.0.0.1"}).status_code == 403
    monkeypatch.setenv("WATER_BIND_HOST", "0.0.0.0")
    assert client.get(PATH + "/overview", headers=ALLOWED).status_code == 403
    monkeypatch.setenv("GAS_YUZHONG_RESEARCH_PREVIEW", "0")
    assert client.get(PATH + "/overview", headers=ALLOWED).status_code == 404


def test_micro_area_uses_research_permission(client):
    assert client.get(PATH + "/micro-area").status_code == 401
    assert client.get(PATH + "/micro-area", headers=OTHER).status_code == 403
    assert client.get(PATH + "/micro-area", headers=ALLOWED | {"Via": "proxy"}).status_code == 403


def test_cq_scope_requires_research_permission(client):
    assert client.get(PATH + "/cq/main").status_code == 401
    assert client.get(PATH + "/cq/site", headers=OTHER).status_code == 403
    assert client.get(PATH + "/cq/site", headers=ALLOWED | {"Via": "proxy"}).status_code == 403


@pytest.mark.skipif(not (os.getenv("GAS_FUSION_DB") and os.getenv("SCHUTTERWALD_MODEL_FILE")),
                    reason="Actual frozen database and model are required")
def test_micro_area_preserves_sample_topology_and_missing_fields(client, monkeypatch):
    monkeypatch.delenv("SCHUTTERWALD_SOLVER_PYTHON", raising=False)
    response = client.get(PATH + "/micro-area", headers=ALLOWED)
    assert response.status_code == 200
    area = response.json()
    assert area["geometry_status"] == "illustrative"
    nodes = {row["id"]: row for row in area["nodes"]}
    assert len(nodes) == 24 and len(area["pipes"]) == 23
    assert area["baseline_status"] == "not_requested"
    assert all(row["pressure_bar"] is None for row in nodes.values())
    edge = area["pipes"][0]
    assert (edge["id"], edge["length_m"], edge["material"]) == ("YZ-P01", 53.8, "PE")
    assert edge["design_pressure"] is None and edge["health_score"] is None
    assert area["category_history"]["main"] == {"year": 2020, "repaired": 111120, "hazardous": 36719}
    assert "schutterwald" not in response.text.lower()

    def loads_reached(exclude=None):
        pending = [row["id"] for row in nodes.values() if row["role"] == "source"]
        reached = set(pending)
        for start in pending:
            for pipe in area["pipes"]:
                if pipe["id"] == exclude or start not in (pipe["from"], pipe["to"]):
                    continue
                end = pipe["to"] if pipe["from"] == start else pipe["from"]
                if end not in reached:
                    reached.add(end)
                    pending.append(end)
        return sum(nodes[node]["role"] == "load" for node in reached)

    assert loads_reached() == 8
    assert loads_reached("YZ-P01") == 4


@pytest.mark.skipif(not os.getenv("GAS_FUSION_DB"), reason="Actual frozen fusion database is not configured")
def test_actual_asset_fields_keep_local_identity_and_scoring_unavailable(client):
    listing = client.get(PATH + "/overview", headers=ALLOWED)
    assert listing.status_code == 200
    assert listing.json()["pilot"]["district_id"] == "500103"
    first = client.get(PATH + "/asset/p-399", headers=ALLOWED)
    assert first.status_code == 200
    payload = first.json()
    fields = payload["project_fields"]
    assert fields["district_asset_id"] is None
    assert fields["model_asset_id"] == "schutterwald:pipe:399"
    result = {row["code"]: row for row in fields["indicators"]}
    assert set(result) == {f"G{i:02}" for i in range(1, 16)}
    assert result["G02"]["status"] == "mapped" and result["G02"]["value"] == "PE"
    for key in ("G01", "G04", "G06", "G09", "G15"):
        assert result[key]["value"] is None
    assert result["G09"]["status"] == "reference_only"
    assert fields["health_score"]["value"] is None
    assert len(payload["historical_reference"]["statistics_by_id"]) == 2
    assert payload["historical_reference"]["cohorts"]["MAIN_PE"]["status"] == "unavailable"
