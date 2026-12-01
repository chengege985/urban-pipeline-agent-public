from __future__ import annotations

import json
from pathlib import Path

import pytest

from src.gas_application.agent import GasAgentQueryRequest, GasAgentService
from src.gas_application.knowledge import GAS_KNOWLEDGE_CORPUS, GasKnowledgeService
from src.gas_application.public_data import PUBLIC_CORPUS_ID, GasPublicDataService
from src.gas_application.service import GasFixtureService
from src.platform.authz import resolve_actor
from test_gas_public_data import configure_principals, write_fixture


def _write_knowledge(root: Path) -> None:
    directory = root / "data/knowledge"
    directory.mkdir(parents=True)
    (directory / "phmsa-source.md").write_text(
        "# PHMSA source card\n\n"
        "PHMSA 历史事故原因统计。来源许可属于公开档案元数据。"
        "Cause statistics must retain the original archive evidence.\n",
        encoding="utf-8",
    )
    (directory / "manifest.json").write_text(json.dumps({
        "schema_version": "knowledge-1",
        "documents": [{
            "document_id": "PHMSA-SOURCE",
            "path": "data/knowledge/phmsa-source.md",
            "title": "PHMSA source and licence",
            "version": "test-1",
            "scope": "internal",
            "rule_status": "current",
            "sensitivity": "public",
        }],
    }), encoding="utf-8")


def test_asset_and_event_are_composed_in_fixed_order(monkeypatch) -> None:
    monkeypatch.setenv("GAS_AGENT_MODEL_MODE", "disabled")
    result = GasAgentService(GasFixtureService()).query(
        GasAgentQueryRequest(question="查询 K-003 管段属性及关联事件")
    )

    assert result.status == "succeeded"
    assert result.intent == "event_query"
    assert [tool.tool_name for tool in result.tools] == ["event.query", "asset.query"]
    assert result.tools[0].data["asset_id"] == "syn-gas-pipe-K-003"
    assert result.tools[1].data["asset"]["asset_id"] == "syn-gas-pipe-K-003"
    assert result.evidence_refs == list(dict.fromkeys(result.evidence_refs))
    assert result.model_calls == 0


def test_asset_and_current_cuv_keep_deterministic_result(monkeypatch) -> None:
    monkeypatch.setenv("GAS_AGENT_MODEL_MODE", "disabled")
    result = GasAgentService(GasFixtureService()).query(
        GasAgentQueryRequest(question="查询K-001管段属性并比较推演两案的取舍")
    )

    assert result.intent == "cuv_query"
    assert [tool.tool_name for tool in result.tools] == ["cuv.query", "asset.query"]
    assert result.status == "partial"
    assert result.error_code == "compound_partial_failure"
    assert result.evidence_scope is not None
    assert result.evidence_scope.scope == "gas_m0_graph_cuv"
    assert "拓扑可达不代表实际供气" in "\n".join(result.limitations)


def test_public_statistics_and_source_card_are_composed(tmp_path, monkeypatch) -> None:
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    _write_knowledge(tmp_path)
    reader = resolve_actor("reader", "internal")
    service = GasAgentService(
        GasFixtureService(),
        public_data_service=GasPublicDataService(root=tmp_path),
        knowledge_service=GasKnowledgeService(
            root=tmp_path, manifest_path="data/knowledge/manifest.json"
        ),
    )
    result = service.query(
        GasAgentQueryRequest(question="结合来源许可解释 PHMSA 历史事故原因统计"),
        principal=reader,
    )

    assert result.intent == "phmsa_analytics_query"
    assert [tool.tool_name for tool in result.tools] == [
        "phmsa.analytics.query",
        "knowledge.query",
    ]
    assert result.tools[0].status == "succeeded"
    assert result.tools[1].status == "succeeded"
    assert result.status == "succeeded"
    assert result.reference_mode == "public_reference"
    assert result.reference_corpus_id == PUBLIC_CORPUS_ID
    assert any(ref.startswith("phmsa:") for ref in result.evidence_refs)
    assert any(ref.startswith("doc:PHMSA-SOURCE") for ref in result.evidence_refs)


def test_partial_public_compound_keeps_successful_data_tool(tmp_path, monkeypatch) -> None:
    configure_principals(monkeypatch)
    write_fixture(tmp_path)
    reader = resolve_actor("reader", "internal")
    service = GasAgentService(
        GasFixtureService(),
        public_data_service=GasPublicDataService(root=tmp_path),
    )
    result = service.query(
        GasAgentQueryRequest(question="结合来源许可解释 PHMSA 历史事故原因统计"),
        principal=reader,
    )

    assert result.status == "partial"
    assert result.error_code == "compound_partial_failure"
    assert [tool.status for tool in result.tools] == ["succeeded", "unavailable"]
    assert result.tools[0].data["total_matched"] == 2
    assert result.evidence_refs


@pytest.mark.parametrize("question", [
    "联合比较 PHMSA 事故和 Dryad 甲烷实验并给出统一结论",
    "比较 PHMSA 事故和 GasLib 网络质量并分别说明",
    "比较 Dryad 甲烷实验和 GasLib 网络质量并分别说明",
])
def test_public_cross_dataset_is_rejected_before_tools(question: str) -> None:
    result = GasAgentService(GasFixtureService()).query(GasAgentQueryRequest(question=question))

    assert result.status == "unavailable"
    assert result.intent == "clarify"
    assert result.error_code == "cross_dataset_unverified"
    assert result.tools == []
    assert result.evidence_refs == []


def test_qwen_only_selects_server_evidence_sentences(monkeypatch) -> None:
    from src.gas_application.model_provider import LocalGasModel

    class Provider:
        model_id = "Qwen3.8-27B"
        calls = 1
        elapsed_ms = 12.0
        usage = {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}

        def explain(self, sentences, *, question=None):
            assert question is not None
            assert 0 < len(sentences) <= 12
            assert any("资产编号 syn-gas-pipe-K-003" in sentence for sentence in sentences)
            assert any("工具 event.query" in sentence for sentence in sentences)
            return next(sentence for sentence in sentences if "资产编号 syn-gas-pipe-K-003" in sentence)

    monkeypatch.setattr(LocalGasModel, "from_environment", classmethod(lambda cls: Provider()))
    result = GasAgentService(GasFixtureService()).query(
        GasAgentQueryRequest(question="查询 K-003 管段属性及关联事件")
    )

    assert result.model_status == "ready"
    assert result.parser_source == "qwen_intent"
    assert result.explanation_source == "qwen_evidence_selection"
    assert result.model_id == "Qwen3.8-27B"
    assert "资产编号 syn-gas-pipe-K-003" in (result.explanation or "")
    assert [tool.tool_name for tool in result.tools] == ["event.query", "asset.query"]
    assert not any(item.startswith("model_status=") for item in result.limitations)


def test_multiturn_asset_context_does_not_leak_between_calls(monkeypatch) -> None:
    monkeypatch.setenv("GAS_AGENT_MODEL_MODE", "disabled")
    service = GasAgentService(GasFixtureService())
    first = service.query(GasAgentQueryRequest(
        question="查询管段属性及关联事件", asset_id="syn-gas-pipe-K-001"
    ))
    second = service.query(GasAgentQueryRequest(
        question="查询管段属性及关联事件", asset_id="syn-gas-pipe-K-003"
    ))

    assert first.tools[1].data["asset"]["asset_id"] == "syn-gas-pipe-K-001"
    assert second.tools[1].data["asset"]["asset_id"] == "syn-gas-pipe-K-003"
    assert first.request_id != second.request_id


def test_control_request_never_selects_compound_tools() -> None:
    result = GasAgentService(GasFixtureService()).query(GasAgentQueryRequest(
        question="查询 K-001 管段属性及关联事件并关闭阀门"
    ))

    assert result.intent == "clarify"
    assert result.tools == []
    assert result.model_calls == 0
