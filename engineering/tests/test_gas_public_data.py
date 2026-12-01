from __future__ import annotations

import csv
import hashlib
import io
import json
import zipfile
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from src.gas_application.agent import GasAgentQueryRequest, GasAgentService
from src.gas_application.public_data import (
    DRYAD_DATASET_ID,
    PHMSA_DATASET_ID,
    PUBLIC_CORPUS_ID,
    GasPublicDataService,
)
from src.gas_application.service import GasFixtureService
from src.gas_application.standalone import create_gas_app
from src.platform.authz import resolve_actor


def _zip(path: Path, members: dict[str, bytes]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in members.items():
            archive.writestr(name, content)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_fixture(root: Path) -> None:
    phmsa_text = (
        "REPORT_NUMBER\tIYEAR\tIDATE\tNAME\tACSTATE\tACCITY\tCAUSE_TEXT\n"
        "R-1\t2020\t20200102\tOperator A\tTX\tAustin\tOutside force\n"
        "R-2\t2021\t20210603\tOperator B\tCA\tFresno\tCorrosion\n"
    ).encode()
    phmsa_path = root / "raw/US-PHMSA/GAS-DISTRIBUTION/gas.zip"
    phmsa_sha = _zip(phmsa_path, {"incident.txt": phmsa_text, "fields.txt": b"fields"})
    (root / "receipts").mkdir(parents=True, exist_ok=True)
    (root / "receipts/phmsa_manual_download_20261124.json").write_text(json.dumps({
        "rows": [{
            "category": "GAS-DISTRIBUTION",
            "path": "GAS-DISTRIBUTION/gas.zip",
            "sha256": phmsa_sha,
        }]
    }), encoding="utf-8")

    csv_content = (
        "Date,Time,[CH4]_ppm,dis_m,PG\n"
        "2022-04-25,12:00:00,2.1,7.07,A\n"
        "2022-04-25,12:00:01,,7.07,A\n"
    ).encode()
    dryad_path = root / "raw/US-DRYAD-CH4/dryad.zip"
    dryad_readme = (
        "# Controlled release dataset\n\n"
        "* Experiment_1.UGGA.MET.2022-04-25.csv: Day 1 data for the Baseline Experiment, "
        "10 slpm of total natural gas (NG), 85% methane (CH4) 15% air, "
        "released at 0.9 m leak depth.\n"
    ).encode()
    dryad_sha = _zip(dryad_path, {
        "Experiment_1.UGGA.MET.2022-04-25.csv": csv_content,
        "README.md": dryad_readme,
    })
    (root / "receipts/dryad_manual_download_20261124.json").write_text(json.dumps({
        "path": "US-DRYAD-CH4/dryad.zip",
        "sha256": dryad_sha,
        "version": "test",
    }), encoding="utf-8")


def configure_principals(monkeypatch):
    monkeypatch.setenv("WATER_PRINCIPALS", json.dumps({
        "reader": {
            "actor_id": "reader",
            "scope": "internal",
            "modes": ["synthetic"],
            "datasets": ["syn-gas-network-html54-0.1.0"],
            "corpora": [PUBLIC_CORPUS_ID],
        },
        "limited": {
            "actor_id": "limited",
            "scope": "internal",
            "modes": ["synthetic"],
            "datasets": ["syn-gas-network-html54-0.1.0"],
            "corpora": [],
        },
    }))


def test_phmsa_dryad_quality_and_evidence(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    reader = resolve_actor("reader", "internal")
    service = GasPublicDataService(root=tmp_path)

    catalog = service.catalog(reader)
    assert catalog.status == "ready"
    assert {item.dataset_id for item in catalog.datasets} == {PHMSA_DATASET_ID, DRYAD_DATASET_ID}

    phmsa = service.phmsa_incidents(reader, category="gas_distribution", year_from=2020)
    assert phmsa.status == "succeeded"
    assert phmsa.total == 2
    assert phmsa.items[0]["record_id"] == "R-1"
    assert phmsa.items[0]["data_mode"] == "historical_us"
    assert phmsa.evidence_refs[0].startswith("phmsa:")

    dryad = service.dryad_quality(reader)
    assert dryad.status == "checked"
    assert dryad.total_records == 2
    assert dryad.experiments[0].missing_counts["[CH4]_ppm"] == 1
    report = service.report(reader, DRYAD_DATASET_ID)
    assert report.status == "checked"
    assert report.report_sha256
    assert report.evidence_refs


def test_phmsa_analytics_and_similar_are_deterministic_and_evidence_bound(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    reader = resolve_actor("reader", "internal")
    service = GasPublicDataService(root=tmp_path)

    analytics = service.phmsa_analytics(reader, category="gas_distribution")
    assert analytics.status == "succeeded"
    assert analytics.total_matched == 2
    assert [(item.year, item.count) for item in analytics.year_counts] == [(2020, 1), (2021, 1)]
    assert analytics.cause_counts[0].count == 1
    assert analytics.missing_year == 0
    assert analytics.missing_cause == 0
    assert analytics.archive_evidence_refs
    assert analytics.analytics_sha256
    repeated = service.phmsa_analytics(reader, category="gas_distribution")
    assert repeated.analytics_sha256 == analytics.analytics_sha256

    similar = service.phmsa_similar(reader, "corrosion", category="gas_distribution")
    assert similar.status == "succeeded"
    assert similar.total == 1
    assert similar.items[0].record_id == "R-2"
    assert similar.items[0].match_score > 0
    assert similar.items[0].matched_terms
    assert similar.items[0].evidence_ref.startswith("phmsa:")


def test_dryad_series_returns_bounded_real_rows_and_keeps_missing_values(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    reader = resolve_actor("reader", "internal")
    service = GasPublicDataService(root=tmp_path)

    series = service.dryad_series(reader, "Experiment_1", offset=0, limit=2)
    assert series.status == "succeeded"
    assert series.filename == "Experiment_1.UGGA.MET.2022-04-25.csv"
    assert series.total_matched == 2
    assert len(series.items) == 2
    assert series.timestamp_column == "Date+Time"
    assert series.time_basis == "dataset_local_unverified"
    assert series.timezone_status == "unverified"
    assert series.run_id == "Experiment_1.UGGA.MET.2022-04-25"
    assert series.items[0].values["[CH4]_ppm"] == "2.1"
    assert series.items[1].values["[CH4]_ppm"] is None
    assert series.items[1].missing_fields == ["[CH4]_ppm"]
    assert series.items[1].quality_flags == ["missing:[CH4]_ppm"]
    assert series.parsed_timestamp_count == 2
    assert series.series_sha256
    assert series.evidence_refs[0].startswith("dryad:Experiment_1")
    assert service.dryad_experiment(reader, series.run_id).record_count == 2

    window = service.dryad_series(
        reader, "Experiment_1", offset=0, limit=10,
        time_from=datetime(2022, 4, 25, 12, 0, 1),
        time_to=datetime(2022, 4, 25, 12, 0, 1),
    )
    assert window.status == "succeeded"
    assert window.total_matched == 1
    assert len(window.items) == 1
    assert window.items[0].row_number == 3
    with pytest.raises(HTTPException) as invalid:
        service.dryad_series(
            reader, "Experiment_1",
            time_from=datetime(2022, 4, 26, tzinfo=UTC),
            time_to=datetime(2022, 4, 25, tzinfo=UTC),
        )
    assert invalid.value.status_code == 422
    with pytest.raises(HTTPException) as aware:
        service.dryad_series(
            reader, "Experiment_1",
            time_from=datetime(2022, 4, 25, 12, 0, 1, tzinfo=UTC),
        )
    assert aware.value.status_code == 422

    unknown = service.dryad_series(reader, "Experiment_404")
    assert unknown.status == "not_found"
    assert unknown.items == []
    condition = service.dryad_experiment(reader, "Experiment_1").conditions
    assert condition is not None
    assert condition.condition_kind == "baseline"
    assert condition.total_flow_slpm == 10
    assert condition.leak_depth_m == 0.9
    assert condition.composition_percent == {"CH4": 85, "AIR": 15}
    assert condition.evidence_ref.startswith("dryad:README.md:line:")


def test_dryad_duplicate_group_requires_unique_run_id(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    reader = resolve_actor("reader", "internal")
    first = (
        "Date,Time,[CH4]_ppm\n"
        "2022-04-25,12:00:00,2.1\n"
        "2022-04-25,12:00:01,2.2\n"
    ).encode()
    second = (
        "Date,Time,[CH4]_ppm\n"
        "2022-04-26,12:00:00,3.1\n"
        "2022-04-26,12:00:01,3.2\n"
    ).encode()
    path = tmp_path / "raw/US-DRYAD-CH4/dryad.zip"
    digest = _zip(path, {
        "Experiment_1.UGGA.MET.2022-04-25.csv": first,
        "Experiment_1.UGGA.MET.2022-04-26.csv": second,
    })
    (tmp_path / "receipts/dryad_manual_download_20261124.json").write_text(json.dumps({
        "path": "US-DRYAD-CH4/dryad.zip", "sha256": digest, "version": "collision-test",
    }), encoding="utf-8")
    service = GasPublicDataService(root=tmp_path)

    with pytest.raises(HTTPException) as ambiguous:
        service.dryad_series(reader, "Experiment_1")
    assert ambiguous.value.status_code == 409
    assert ambiguous.value.detail == "dryad_experiment_ambiguous"

    agent = GasAgentService(GasFixtureService(), public_data_service=service)
    ambiguous_agent = agent.query(
        GasAgentQueryRequest(
            question="回放Dryad甲烷实验 Experiment_1 的原始时序",
            tool_hint="dryad.series.query",
        ),
        principal=reader,
    )
    assert ambiguous_agent.status == "unavailable"
    assert ambiguous_agent.tools[0].tool_name == "dryad.series.query"
    assert len(ambiguous_agent.tools[0].data["candidates"]) == 2
    assert "run_id" in ambiguous_agent.limitations[0]

    exact_agent = agent.query(
        GasAgentQueryRequest(
            question=(
                "回放Dryad甲烷实验 "
                "Experiment_1.UGGA.MET.2022-04-26 的原始时序"
            ),
            tool_hint="dryad.series.query",
        ),
        principal=reader,
    )
    assert exact_agent.status == "succeeded"
    assert exact_agent.tools[0].data["run_id"] == "Experiment_1.UGGA.MET.2022-04-26"

    run = service.dryad_series(reader, "Experiment_1.UGGA.MET.2022-04-26")
    assert run.status == "succeeded"
    assert run.run_id == "Experiment_1.UGGA.MET.2022-04-26"
    assert run.items[0].values["[CH4]_ppm"] == "3.1"

    monkeypatch.setenv("GAS_PUBLIC_DATA_ROOT", str(tmp_path))
    monkeypatch.setenv("WATER_RUNTIME_MODE", "controlled")
    monkeypatch.setenv("WATER_TRUSTED_HOSTS", "testserver,127.0.0.1")
    with TestClient(create_gas_app()) as client:
        ambiguous_http = client.get(
            "/api/v1/gas/engineering/public-data/dryad/experiments/Experiment_1/series",
            headers={"X-Water-Token": "reader"},
        )
        assert ambiguous_http.status_code == 409
        exact_http = client.get(
            "/api/v1/gas/engineering/public-data/dryad/experiments/"
            "Experiment_1.UGGA.MET.2022-04-26/series?limit=1",
            headers={"X-Water-Token": "reader"},
        )
        assert exact_http.status_code == 200
        assert exact_http.json()["run_id"] == "Experiment_1.UGGA.MET.2022-04-26"


def test_local_demo_can_read_only_public_research_data(tmp_path):
    write_fixture(tmp_path)
    from src.platform.authz import Principal

    local = Principal(
        actor_id="local-demo", authenticated=False,
        modes=frozenset({"synthetic"}), scope="local",
    )
    service = GasPublicDataService(root=tmp_path)
    assert service.catalog(local).status == "ready"
    assert service.phmsa_analytics(local).status == "succeeded"
    assert service.dryad_series(local, "Experiment_1", limit=1).status == "succeeded"


def test_public_agent_queries_are_read_only_and_acl_scoped(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    reader = resolve_actor("reader", "internal")
    agent = GasAgentService(
        GasFixtureService(),
        public_data_service=GasPublicDataService(root=tmp_path),
    )

    phmsa = agent.query(
        GasAgentQueryRequest(question="查询PHMSA美国历史燃气事故", tool_hint="phmsa.incident.query"),
        principal=reader,
    )
    assert phmsa.status == "succeeded"
    assert phmsa.data_mode == "public_reference"
    assert phmsa.dataset_id == PHMSA_DATASET_ID
    assert phmsa.tools[0].tool_name == "phmsa.incident.query"
    assert phmsa.evidence_refs

    analytics = agent.query(
        GasAgentQueryRequest(
            question="统计PHMSA配气历史事故的年度趋势和原因分布",
            tool_hint="phmsa.analytics.query",
        ),
        principal=reader,
    )
    assert analytics.status == "succeeded"
    assert analytics.intent == "phmsa_analytics_query"
    assert analytics.tools[0].tool_name == "phmsa.analytics.query"
    assert analytics.tools[0].data["total_matched"] == 2

    similar = agent.query(
        GasAgentQueryRequest(question="查找PHMSA相似腐蚀事故案例", tool_hint="phmsa.similar.query"),
        principal=reader,
    )
    assert similar.status == "succeeded"
    assert similar.intent == "phmsa_similar_query"
    assert similar.tools[0].tool_name == "phmsa.similar.query"
    assert similar.tools[0].data["items"][0]["record_id"] == "R-2"

    chinese_preset = agent.query(
        GasAgentQueryRequest(question="查询 PHMSA 历史燃气事故中与管道腐蚀相关的案例"),
        principal=reader,
    )
    assert chinese_preset.intent == "phmsa_similar_query"
    assert chinese_preset.tools[0].tool_name == "phmsa.similar.query"
    assert chinese_preset.tools[0].data["items"][0]["record_id"] == "R-2"

    dryad = agent.query(
        GasAgentQueryRequest(question="回放Dryad甲烷实验 Experiment_1"),
        principal=reader,
    )
    assert dryad.status == "succeeded"
    assert dryad.dataset_id == DRYAD_DATASET_ID
    assert dryad.tools[0].tool_name == "dryad.experiment.query"

    series = agent.query(
        GasAgentQueryRequest(
            question="读取Dryad Experiment_1 的原始观测时序和缺测",
            tool_hint="dryad.series.query",
        ),
        principal=reader,
    )
    assert series.status == "succeeded"
    assert series.intent == "dryad_series_query"
    assert series.tools[0].tool_name == "dryad.series.query"
    assert len(series.tools[0].data["items"]) == 2

    compound = agent.query(
        GasAgentQueryRequest(question="PHMSA历史事故统计趋势，并说明来源许可和口径"),
        principal=reader,
    )
    assert compound.status == "partial"
    assert [tool.tool_name for tool in compound.tools] == [
        "phmsa.analytics.query", "knowledge.query",
    ]
    assert compound.error_code == "compound_partial_failure"

    limited = resolve_actor("limited", "internal")
    with pytest.raises(HTTPException) as denied:
        GasPublicDataService(root=tmp_path).catalog(limited)
    assert denied.value.status_code == 403


def test_public_data_hash_mismatch_is_unavailable(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    path = tmp_path / "raw/US-PHMSA/GAS-DISTRIBUTION/gas.zip"
    path.write_bytes(path.read_bytes() + b"tampered")
    reader = resolve_actor("reader", "internal")
    quality = GasPublicDataService(root=tmp_path).phmsa_quality(reader)
    assert quality.status == "unavailable"
    assert quality.total_records == 0


def test_public_data_fastapi_routes_are_read_only_and_acl_scoped(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    monkeypatch.setenv("GAS_PUBLIC_DATA_ROOT", str(tmp_path))
    monkeypatch.setenv("WATER_RUNTIME_MODE", "controlled")
    monkeypatch.setenv("WATER_TRUSTED_HOSTS", "testserver,127.0.0.1")
    app = create_gas_app()
    with TestClient(app) as client:
        headers = {"X-Water-Token": "reader"}
        catalog = client.get("/api/v1/gas/engineering/public-data/catalog", headers=headers)
        assert catalog.status_code == 200
        assert catalog.json()["status"] == "ready"
        incidents = client.get(
            "/api/v1/gas/engineering/public-data/phmsa/incidents?category=gas_distribution",
            headers=headers,
        )
        assert incidents.status_code == 200
        assert incidents.json()["total"] == 2
        report = client.get("/api/v1/gas/engineering/public-data/reports/US-DRYAD-CH4", headers=headers)
        assert report.status_code == 200
        assert report.json()["report_sha256"]
        analytics = client.get(
            "/api/v1/gas/engineering/public-data/phmsa/analytics?category=gas_distribution",
            headers=headers,
        )
        assert analytics.status_code == 200
        assert analytics.json()["total_matched"] == 2
        similar = client.get(
            "/api/v1/gas/engineering/public-data/phmsa/similar?query=corrosion",
            headers=headers,
        )
        assert similar.status_code == 200
        assert similar.json()["items"][0]["record_id"] == "R-2"
        series = client.get(
            "/api/v1/gas/engineering/public-data/dryad/experiments/Experiment_1/series?limit=1",
            headers=headers,
        )
        assert series.status_code == 200
        assert len(series.json()["items"]) == 1
        denied = client.get(
            "/api/v1/gas/engineering/public-data/catalog", headers={"X-Water-Token": "limited"}
        )
        assert denied.status_code == 403
