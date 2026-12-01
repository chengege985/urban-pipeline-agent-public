import os

import pytest

from src.gas_application.cq_fusion import build, load, scenario
from src.gas_application.fusion_store import FusionRepository


@pytest.fixture
def trial(tmp_path, monkeypatch):
    if not os.getenv("GAS_FUSION_DB"):
        pytest.skip("Frozen public-data database is required")
    destination = tmp_path / "cq.sqlite3"
    monkeypatch.setenv("GAS_CQ_DB", str(destination))
    repo = FusionRepository()
    first = build(destination, repo)
    assert build(destination, repo) == first
    return destination, repo, first


def test_geometry_scope_and_category_mapping(trial):
    _, _, version = trial
    main, site = load("main"), load("site")
    assert main["version"] == site["version"] == version
    assert (len(main["nodes"]), len(main["pipes"]), len(site["nodes"]), len(site["pipes"])) == (26, 29, 19, 19)
    assert sum(p["category"] == "SERVICE" for p in site["pipes"]) == 12
    assert site["monitoring"] == {"status": "unavailable", "events": [], "missing": None}
    assert site["risk"]["scores"] is None


def test_positive_and_zero_impact_and_invalid_input(trial):
    area = load("site")
    results = [scenario(area, p["id"], 4, 6, 8) for p in area["pipes"]]
    changed = next(row for row in results if row["affected"])
    unchanged = next(row for row in results if not row["lost"])
    assert changed["baseline"] == changed["restored"] == 19
    assert changed["b"]["target_hours"] == changed["affected"] * 6
    assert changed["a"]["resilience"] > changed["b"]["resilience"]
    assert unchanged["a"]["resilience"] == 1 and unchanged["b"]["node_hours"] == 0
    with pytest.raises(KeyError):
        scenario(area, "M-P01", 4, 6, 8)
    with pytest.raises(ValueError):
        scenario(area, "B-P01", 4, 6, 5)


def test_sample_replacement_changes_api_payload_version(trial):
    destination, repo, old = trial
    updated = build(destination, repo, {"MAIN": "p-1715", "SERVICE": "p-1869"})
    area = load("main")
    assert old != updated == area["version"]
    assert area["references"]["MAIN"]["record_id"] == "p-1715"
    assert len(area["pipes"]) == 29
