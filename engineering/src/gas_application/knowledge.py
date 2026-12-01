"""Read-only gas source catalog and RAG service.

The corpus is injected by deployment configuration and stays outside Git. No
raw dataset is returned through this service. Retrieval returns only verified
source-card excerpts with corpus and document identity.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from src.platform.authz import Principal

GAS_KNOWLEDGE_CORPUS = "gas-public-20261124"


class GasKnowledgeQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=1000, pattern=r"\S")
    limit: int = Field(default=5, ge=1, le=10)


class GasKnowledgeCitation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evidence_id: str
    citation_id: str
    corpus_id: str
    document_id: str
    document_version: str
    document_title: str
    location: str
    title: str
    scope: str
    sensitivity: str
    rule_status: str
    score: float
    chunk_id: str
    content_hash: str
    source_hash: str
    source_length: int | None = None
    source_truncated: bool = False
    provenance_status: str
    stored_hash: str
    stored_length: int
    content_length: int
    content_truncated: bool = False
    sent_truncated: bool = False
    sent_length: int
    sent_hash: str
    excerpts: list[dict[str, object]] = Field(default_factory=list)
    integrity_status: str
    verification_status: str
    snippet: str
    content: str
    retrieval_mode: str


class GasKnowledgeCatalogResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ready", "unavailable"]
    corpus_id: str
    corpus_version: str | None = None
    retrieval_mode: Literal["bm25", "hybrid", "none"]
    vector_status: dict[str, object] = Field(default_factory=dict)
    documents: list[dict[str, object]] = Field(default_factory=list)
    wiki_path: str | None = None
    limitation: str


class GasKnowledgeQueryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["succeeded", "not_found", "unavailable"]
    corpus_id: str
    query: str
    retrieval_mode: Literal["bm25", "hybrid", "none"]
    citations: list[GasKnowledgeCitation] = Field(default_factory=list)
    evidence_refs: list[str] = Field(default_factory=list)
    limitation: str


class GasKnowledgeService:
    """Lazy, ACL-bound reader for a separately provisioned gas corpus."""

    def __init__(self, root: str | Path | None = None, *, manifest_path: str | None = None,
                 corpus_id: str = GAS_KNOWLEDGE_CORPUS):
        configured_root = root if root is not None else os.getenv("GAS_KNOWLEDGE_ROOT", "")
        self.root = Path(configured_root).expanduser() if configured_root else None
        self.manifest_path = manifest_path or os.getenv(
            "GAS_KNOWLEDGE_MANIFEST", "data/knowledge/manifest.json"
        )
        self.corpus_id = corpus_id
        self._retriever = None
        self._manifest = None
        self._load_error: str | None = None

    def _authorize(self, principal: Principal) -> None:
        # 本地合成演示（仅回环、只读）只能检索公开语料；其他主体仍要求 internal + 显式语料授权。
        if principal.scope == "local" and self.corpus_id == GAS_KNOWLEDGE_CORPUS:
            return
        if not principal.authenticated:
            raise HTTPException(401, "未完成服务端身份认证")
        if principal.scope != "internal" or self.corpus_id not in principal.corpora:
            raise HTTPException(403, "当前主体无权检索燃气公开语料")

    def _load(self) -> bool:
        if self._retriever is not None and self._manifest is not None:
            return True
        if self._load_error is not None:
            return False
        if self.root is None:
            self._load_error = "GAS_KNOWLEDGE_ROOT未配置"
            return False
        try:
            from .knowledge_index import GasSourceIndex, load_chunks

            self._manifest, chunks, skipped = load_chunks(
                self.root, self.manifest_path, self.corpus_id
            )
            if skipped and not chunks:
                self._load_error = "语料文件缺失"
                return False
            self._retriever = GasSourceIndex(chunks, self.corpus_id)
            return True
        except (OSError, ValueError, RuntimeError, ImportError) as exc:
            self._load_error = type(exc).__name__
            return False

    def catalog(self, principal: Principal) -> GasKnowledgeCatalogResponse:
        self._authorize(principal)
        if not self._load():
            return GasKnowledgeCatalogResponse(
                status="unavailable", corpus_id=self.corpus_id, retrieval_mode="none",
                vector_status={"available": False, "mode": "none", "reason": self._load_error or "语料不可用"},
                limitation="燃气来源语料尚未配置或无法读取。",
            )
        documents = [document.model_dump(mode="json") for document in self._manifest.documents]
        return GasKnowledgeCatalogResponse(
            status="ready", corpus_id=self.corpus_id, corpus_version="gas-public-catalog-20261124",
            retrieval_mode=self._retriever.vector_status.get("mode", "bm25"),
            vector_status=self._retriever.vector_status, documents=documents,
            wiki_path=os.getenv("GAS_KNOWLEDGE_WIKI", ""),
            limitation="仅检索来源卡和元数据，不返回原始数据，也不生成工程压力、流量或风险结论。",
        )

    def query(self, principal: Principal, question: str, limit: int = 5) -> GasKnowledgeQueryResponse:
        self._authorize(principal)
        if not self._load():
            return GasKnowledgeQueryResponse(
                status="unavailable", corpus_id=self.corpus_id, query=question,
                retrieval_mode="none", limitation="燃气来源语料尚未配置或无法读取。",
            )
        hits, mode = self._retriever.search(question, scope=principal.scope, limit=limit)
        from .knowledge_index import citations

        rows = [GasKnowledgeCitation.model_validate(row) for row in citations(hits)]
        evidence = [row.evidence_id for row in rows if row.verification_status == "verified"]
        return GasKnowledgeQueryResponse(
            status="succeeded" if rows else "not_found", corpus_id=self.corpus_id,
            query=question, retrieval_mode=mode, citations=rows, evidence_refs=evidence,
            limitation="结果来自受控来源卡。外部研究、实验和合成数据不能直接代表重庆真实管网。",
        )
