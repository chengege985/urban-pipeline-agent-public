from __future__ import annotations

import hashlib
import json

from fastapi.testclient import TestClient

from src.gas_application.identity import CONTRACT_FILE, contract_sha256, runtime_identity
from src.gas_application.standalone import create_gas_app

DATASET = "syn-gas-network-html54-0.1.0"
PATH = "/api/v1/gas/engineering/runtime-identity"
COMMIT = "1" * 40
TREE = "2" * 40


def principal() -> str:
    return json.dumps({"reader": {
        "actor_id": "reader", "scope": "internal", "modes": ["synthetic"],
        "datasets": [DATASET], "permissions": [],
    }})


def isolated(monkeypatch, **env):
    for name in ("WATER_API_TOKEN", "WATER_PRINCIPALS", "WATER_DEV_MODES", "WATER_RUNTIME_MODE",
                 "WATER_BIND_HOST", "WATER_TRUSTED_HOSTS", "WATER_CORS_ORIGINS",
                 "ALLOW_LOCAL_SYNTHETIC_ANONYMOUS", "WATER_ALLOW_LOCAL_SYNTHETIC_ANONYMOUS",
                 "WPN_SOURCE_COMMIT", "WPN_SOURCE_TREE", "GAS_AGENT_MODEL_MODE", "GAS_AGENT_MODEL_ID"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)


def test_contract_digest_matches_committed_openapi():
    digest = contract_sha256()
    assert isinstance(digest, str) and len(digest) == 64
    assert digest == hashlib.sha256(CONTRACT_FILE.read_bytes()).hexdigest()


def test_runtime_identity_accepts_only_well_formed_revisions(monkeypatch):
    isolated(monkeypatch, WPN_SOURCE_COMMIT=COMMIT, WPN_SOURCE_TREE=TREE)
    identity = runtime_identity("ready")
    assert identity.source_commit == COMMIT
    assert identity.source_tree == TREE
    assert identity.contract_sha256 == contract_sha256()
    assert identity.model_status == "ready"
    monkeypatch.setenv("WPN_SOURCE_COMMIT", "not-a-commit")
    monkeypatch.setenv("WPN_SOURCE_TREE", "3" * 39)
    untrusted = runtime_identity("starting")
    assert untrusted.source_commit is None
    assert untrusted.source_tree is None


def test_runtime_identity_http_requires_server_identity(monkeypatch):
    isolated(monkeypatch, WPN_SOURCE_COMMIT=COMMIT, WPN_SOURCE_TREE=TREE)
    with TestClient(create_gas_app()) as client:
        assert client.get(PATH).status_code == 401


def test_runtime_identity_http_reports_build_and_model(monkeypatch):
    isolated(monkeypatch, WATER_PRINCIPALS=principal(), WPN_SOURCE_COMMIT=COMMIT, WPN_SOURCE_TREE=TREE)
    with TestClient(create_gas_app()) as client:
        response = client.get(PATH, headers={"X-Water-Token": "reader"})
    assert response.status_code == 200
    body = response.json()
    assert body["service"] == "gas-synthetic"
    assert body["data_mode"] == "synthetic"
    assert body["source_commit"] == COMMIT
    assert body["source_tree"] == TREE
    assert body["contract_sha256"] == contract_sha256()
    assert body["model_id"] == "Qwen3.8-27B"
    assert body["model_status"] in {"unavailable", "starting", "ready"}


def test_runtime_identity_reports_configured_model_id(monkeypatch):
    isolated(monkeypatch, WATER_PRINCIPALS=principal(), GAS_AGENT_MODEL_MODE="disabled",
             GAS_AGENT_MODEL_ID="Qwen3.6-35B-A3B")
    with TestClient(create_gas_app()) as client:
        body = client.get(PATH, headers={"X-Water-Token": "reader"}).json()
    assert body["model_id"] == "Qwen3.6-35B-A3B"
    assert body["model_status"] == "unavailable"
