from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import HTTPException

from src.agents.rag.manifest import KnowledgeDocument, KnowledgeManifest
from src.gas_application.agent import GasAgentQueryRequest, GasAgentService
from src.gas_application.knowledge import GAS_KNOWLEDGE_CORPUS, GasKnowledgeService
from src.gas_application.service import GasFixtureService
from src.platform.authz import resolve_actor


def write_corpus(root: Path) -> None:
    path = root / "data/knowledge"
    path.mkdir(parents=True)
    (path / "README.md").write_text(
        "# GasLib source card\n\nGasLib official benchmark with compressor and scenario files.\n",
        encoding="utf-8",
    )
    manifest = KnowledgeManifest(
        documents=[KnowledgeDocument(
            document_id="GAS-TEST",
            path="data/knowledge/README.md",
            title="GasLib source card",
            version="test-1",
            scope="internal",
            rule_status="draft_reference",
            sensitivity="public",
        )]
    )
    (path / "manifest.json").write_text(manifest.model_dump_json(), encoding="utf-8")


def configure_principals(monkeypatch):
    monkeypatch.setenv("WATER_PRINCIPALS", json.dumps({
        "reader": {
            "actor_id": "reader", "scope": "internal", "modes": ["synthetic"],
            "datasets": ["syn-gas-network-html54-0.1.0"],
            "corpora": [GAS_KNOWLEDGE_CORPUS],
        },
        "limited": {
            "actor_id": "limited", "scope": "internal", "modes": ["synthetic"],
            "datasets": ["syn-gas-network-html54-0.1.0"], "corpora": [],
        },
    }))


def test_local_scope_reads_only_the_public_corpus(tmp_path):
    from src.platform.authz import Principal
    write_corpus(tmp_path)
    local = Principal(actor_id="local-demo", authenticated=False, modes=frozenset({"synthetic"}), scope="local")
    assert GasKnowledgeService(root=tmp_path).catalog(local).status == "ready"
    # 本地匿名主体对非公开语料不享受放行：未认证即 401，而不是静默读取。
    with pytest.raises(HTTPException) as denied:
        GasKnowledgeService(root=tmp_path, corpus_id="private-corpus").catalog(local)
    assert denied.value.status_code == 401

def test_catalog_query_and_corpus_acl(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_corpus(tmp_path)
    service = GasKnowledgeService(root=tmp_path)
    reader = resolve_actor("reader", "internal")
    catalog = service.catalog(reader)
    assert catalog.status == "ready"
    assert catalog.corpus_id == GAS_KNOWLEDGE_CORPUS
    result = service.query(reader, "GasLib source card", limit=3)
    assert result.status == "succeeded"
    assert result.citations[0].verification_status == "verified"
    assert result.citations[0].document_id == "GAS-TEST"
    limited = resolve_actor("limited", "internal")
    with pytest.raises(HTTPException) as denied:
        service.query(limited, "GasLib")
    assert denied.value.status_code == 403


def test_agent_knowledge_tool_requires_server_identity(tmp_path, monkeypatch):
    configure_principals(monkeypatch)
    write_corpus(tmp_path)
    reader = resolve_actor("reader", "internal")
    agent = GasAgentService(GasFixtureService(), knowledge_service=GasKnowledgeService(root=tmp_path))
    response = agent.query(
        GasAgentQueryRequest(question="GasLib source card", tool_hint="knowledge.query"),
        principal=reader,
    )
    assert response.status == "succeeded"
    assert response.intent == "knowledge_query"
    assert response.reference_mode == "public_reference"
    assert response.reference_corpus_id == GAS_KNOWLEDGE_CORPUS
    assert response.tools[0].tool_name == "knowledge.query"
    assert response.tools[0].evidence_refs


def test_agent_knowledge_without_injected_service_is_unavailable():
    agent = GasAgentService(GasFixtureService())
    response = agent.query(GasAgentQueryRequest(question="GasLib 来源", tool_hint="knowledge.query"))
    assert response.status == "unavailable"
    assert response.error_code == "knowledge_unavailable"
