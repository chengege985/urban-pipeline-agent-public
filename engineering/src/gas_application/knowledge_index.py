"""Gas-owned offline BM25 source-card index.

The legacy water Agent kernel keeps its frozen hybrid retriever in
``src/agents/rag``. The gas business domain owns this independent,
network-free implementation so the gas API never imports ``src.agents``
(module-boundary rule). It only indexes source cards and verified Markdown
metadata; raw dataset files are never returned.
"""
from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

try:
    import jieba
    from rank_bm25 import BM25Plus
except ImportError:
    jieba = None
    BM25Plus = None

MIN_BM25_SCORE = 0.5
MIN_COVERAGE = 0.34
STORE_LIMIT = 6000

COVERAGE_STOPWORDS = {
    "如何", "怎么", "什么", "哪些", "这个", "那个", "可以", "请", "帮我", "看看",
    "一下", "为什么", "是否", "以及", "相关", "进行", "需要", "今天", "现在",
}

HEADING = re.compile(r"^(#{1,6})\s+(.+)$")
LOCATOR = re.compile(r"^\[(P\d{4}|T\d{3}R\d{3})\]")


class GasKnowledgeDocument(BaseModel):
    """One source-card entry of the ``knowledge-1`` manifest."""

    model_config = ConfigDict(extra="forbid")

    document_id: str = Field(min_length=1, max_length=64)
    path: str
    title: str = Field(min_length=1, max_length=200)
    version: str = Field(min_length=1, max_length=64)
    scope: Literal["internal", "competition"]
    rule_status: Literal["current", "draft_reference", "deprecated"]
    sensitivity: Literal["internal", "public", "synthetic"]
    effective_from: AwareDatetime | None = None
    effective_to: AwareDatetime | None = None

    @field_validator("path")
    @classmethod
    def safe_path(cls, value: str) -> str:
        if Path(value).is_absolute() or ".." in Path(value).parts:
            raise ValueError("语料路径必须是工程内相对路径")
        if Path(value).suffix.lower() not in {".md", ".txt"}:
            raise ValueError("只索引 Markdown 或已核验文本")
        return value


class GasKnowledgeManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["knowledge-1"] = "knowledge-1"
    documents: list[GasKnowledgeDocument] = Field(min_length=1)

    @field_validator("documents")
    @classmethod
    def unique_ids(cls, docs: list[GasKnowledgeDocument]) -> list[GasKnowledgeDocument]:
        if len({doc.document_id for doc in docs}) != len(docs):
            raise ValueError("document_id 不能重复")
        return docs


@dataclass(frozen=True)
class GasSourceChunk:
    chunk_id: str
    document_id: str
    document_version: str
    document_title: str
    location: str
    title: str
    content: str
    content_hash: str
    scope: str
    rule_status: str
    sensitivity: str
    corpus_id: str
    source_content: str | None
    source_length: int | None
    source_truncated: bool
    score: float = 0.0
    retrieval_mode: str = "bm25"


def load_manifest(root: Path, relative: str) -> GasKnowledgeManifest:
    root = root.resolve()
    path = (root / relative).resolve()
    if not path.is_relative_to(root):
        raise ValueError("清单路径超出工程")
    return GasKnowledgeManifest.model_validate_json(path.read_text(encoding="utf-8"))


def _flush(
    doc: GasKnowledgeDocument,
    title: str,
    lines: list[str],
    start: int,
    end: int,
    corpus_id: str,
) -> GasSourceChunk | None:
    content = "\n".join(lines).strip()
    if not content:
        return None
    locator = next((match.group(1) for line in lines if (match := LOCATOR.match(line.strip()))), None)
    location = locator or f"L{start}-{end}"
    digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
    stored = content[:STORE_LIMIT]
    return GasSourceChunk(
        chunk_id=f"{doc.document_id}-{digest[:12]}",
        document_id=doc.document_id,
        document_version=doc.version,
        document_title=doc.title,
        location=location,
        title=title or doc.title,
        content=stored,
        content_hash=digest,
        scope=doc.scope,
        rule_status=doc.rule_status,
        sensitivity=doc.sensitivity,
        corpus_id=corpus_id,
        source_content=content,
        source_length=len(content),
        source_truncated=len(content) > len(stored),
    )


def chunk_document(doc: GasKnowledgeDocument, text: str, corpus_id: str) -> list[GasSourceChunk]:
    """Split by headings and paragraphs; never hard-cut a table row without a marker."""
    lines = text.replace("\r\n", "\n").splitlines()
    chunks, title, block, start = [], doc.title, [], 1
    for number, line in enumerate(lines, 1):
        heading = HEADING.match(line)
        starts_paragraph = bool(LOCATOR.match(line.strip()))
        starts_table = line.startswith("|")
        if heading or (not line.strip() and block) or (starts_paragraph and block) or (
            starts_table and block and len("\n".join(block)) > 1200
        ):
            chunk = _flush(doc, title, block, start, number - 1, corpus_id)
            if chunk:
                chunks.append(chunk)
            block = []
            start = number
        if heading:
            title = heading.group(2).strip()
            continue
        block.append(line)
        if len("\n".join(block)) >= 2400:
            chunk = _flush(doc, title, block, start, number, corpus_id)
            if chunk:
                chunks.append(chunk)
            block = block[-3:]
            start = max(start, number - 2)
    chunk = _flush(doc, title, block, start, len(lines), corpus_id)
    if chunk:
        chunks.append(chunk)
    return chunks


def load_chunks(root: Path, manifest_path: str, corpus_id: str) -> tuple[GasKnowledgeManifest, list[GasSourceChunk], int]:
    """Load the manifest and every in-project source card; return skipped count."""
    root = root.resolve()
    manifest = load_manifest(root, manifest_path)
    chunks: list[GasSourceChunk] = []
    skipped = 0
    for doc in manifest.documents:
        path = (root / doc.path).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            skipped += 1
            continue
        chunks.extend(chunk_document(doc, path.read_text(encoding="utf-8-sig"), corpus_id))
    return manifest, chunks, skipped


def _query_coverage(query: str, text: str) -> float:
    terms = [token for token in tokenize(query)
             if len(token) >= 2 and token not in COVERAGE_STOPWORDS and not token.isdigit()]
    if not terms:
        return 0.0
    lowered = text.lower()
    return sum(1 for term in terms if term in lowered) / len(terms)


def tokenize(text: str) -> list[str]:
    """Tokenize Chinese and Latin text without a network or model download."""
    if jieba is not None:
        return list(jieba.cut(text.lower()))
    tokens: list[str] = []
    for segment in re.findall(r"[a-z0-9][a-z0-9_.-]*|[\u4e00-\u9fff]+", text.lower()):
        if re.fullmatch(r"[a-z0-9_.-]+", segment):
            tokens.append(segment)
            continue
        tokens.extend(segment)
        tokens.extend(segment[index:index + 2] for index in range(len(segment) - 1))
    return tokens


class _OfflineBM25:
    """Small BM25 implementation used when optional retrieval packages are absent."""

    def __init__(self, documents: list[list[str]]):
        self.documents = documents
        self.average_length = (
            sum(len(document) for document in documents) / len(documents)
            if documents else 0.0
        )
        document_frequency: dict[str, int] = {}
        for document in documents:
            for token in set(document):
                document_frequency[token] = document_frequency.get(token, 0) + 1
        count = len(documents)
        self.idf = {
            token: math.log(1 + (count - frequency + 0.5) / (frequency + 0.5))
            for token, frequency in document_frequency.items()
        }

    def get_scores(self, query: list[str]) -> list[float]:
        scores: list[float] = []
        for document in self.documents:
            length = len(document)
            frequencies: dict[str, int] = {}
            for token in document:
                frequencies[token] = frequencies.get(token, 0) + 1
            score = 0.0
            for token in query:
                frequency = frequencies.get(token, 0)
                if not frequency:
                    continue
                normalizer = 1.2 * (
                    1 - 0.75 + 0.75 * length / self.average_length
                ) if self.average_length else 1
                score += self.idf.get(token, 0.0) * (
                    frequency * 2.2 / (frequency + normalizer)
                )
            scores.append(score)
        return scores


def _visible(chunk: GasSourceChunk, scope: str) -> bool:
    if chunk.scope == scope:
        return True
    # 本地匿名演示只读公开/合成来源卡；内部语料不因 local 身份放宽。
    return scope == "local" and chunk.sensitivity in {"public", "synthetic"}


class GasSourceIndex:
    """Offline BM25 index with the same citation contract as the legacy retriever."""

    def __init__(self, chunks: list[GasSourceChunk], corpus_id: str):
        self.chunks = chunks
        self.corpus_id = corpus_id
        self.vector_status = {
            "available": False,
            "reason": (
                "未配置向量索引（燃气业务离线 BM25 模式）"
                if BM25Plus is not None
                else "未配置向量索引；使用内置无依赖离线 BM25 回退"
            ),
            "mode": "bm25",
        }
        self._tokens = [
            tokenize(f"{chunk.document_title} {chunk.title} {chunk.content}")
            for chunk in chunks
        ]
        ranker = BM25Plus if BM25Plus is not None else _OfflineBM25
        self._bm25 = ranker(self._tokens) if chunks else None

    def search(self, query: str, *, scope: str, limit: int = 5) -> tuple[list[GasSourceChunk], str]:
        if not self.chunks or self._bm25 is None:
            return [], "none"
        scores = self._bm25.get_scores(tokenize(query))
        ranked = sorted(
            ((chunk, float(score)) for chunk, score in zip(self.chunks, scores)
             if _visible(chunk, scope) and score > 0),
            key=lambda item: (-item[1], item[0].chunk_id),
        )[:10]
        if not ranked:
            return [], "none"
        coverage = max(
            _query_coverage(query, f"{chunk.document_title} {chunk.title} {chunk.content}")
            for chunk, _ in ranked[:5]
        )
        if ranked[0][1] < MIN_BM25_SCORE or coverage < MIN_COVERAGE:
            return [], "none"
        return [replace(chunk, score=score, retrieval_mode="bm25") for chunk, score in ranked[:limit]], "bm25"


def _excerpts(content: str) -> list[dict]:
    rows = []
    cursor = 0
    for block in content.split("\n\n"):
        text = block.strip()
        if text:
            start = content.find(text, cursor)
            end = start + len(text)
            rows.append({
                "text": text,
                "start": start,
                "end": end,
                "hash": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            })
            cursor = end
    return rows


def _provenance(hit: GasSourceChunk) -> tuple[str, str, str, str, bool]:
    stored_hash = hashlib.sha256(hit.content.encode("utf-8")).hexdigest()
    source = hit.source_content
    source_truncated = bool(hit.source_truncated)
    declared_length = hit.source_length
    if source is None:
        hash_ok = (stored_hash == hit.content_hash) if not source_truncated else True
        return "unverified_source", "", stored_hash, str(len(hit.content)), hash_ok
    source_hash = hashlib.sha256(source.encode("utf-8")).hexdigest()
    hash_ok = source_hash == hit.content_hash
    actual_truncated = len(source) > len(hit.content)
    length_ok = declared_length is None or (
        isinstance(declared_length, int)
        and not isinstance(declared_length, bool)
        and declared_length == len(source)
    )
    truncation_ok = source_truncated == actual_truncated
    prefix_ok = hit.content == source[: len(hit.content)]
    if not (hash_ok and prefix_ok and length_ok and truncation_ok):
        return "invalid_provenance", source_hash, stored_hash, str(len(hit.content)), hash_ok
    return "verified", source_hash, stored_hash, str(len(hit.content)), hash_ok


def citations(hits: list[GasSourceChunk]) -> list[dict]:
    """Verified citation rows; a failed provenance check is never marked verified."""
    rows = []
    for hit in hits:
        sent = hit.content[:2000]
        provenance, source_hash, stored_hash, stored_length, hash_ok = _provenance(hit)
        if provenance == "invalid_provenance":
            integrity = "invalid_content_hash" if not hash_ok else "invalid_provenance"
        elif not hit.content_hash:
            integrity = "unknown"
        elif not hash_ok:
            integrity = "invalid_content_hash"
        elif hit.source_content is None and hit.source_truncated:
            integrity = "unknown"
        else:
            integrity = "verified"
        trusted = integrity == "verified"
        rows.append({
            "evidence_id": f"doc:{hit.document_id}:{hit.location}",
            "citation_id": f"doc:{hit.document_id}:{hit.document_version}:{hit.location}:{hit.content_hash[:12]}",
            "chunk_id": hit.chunk_id,
            "corpus_id": hit.corpus_id,
            "document_id": hit.document_id,
            "document_version": hit.document_version,
            "document_title": hit.document_title,
            "location": hit.location,
            "title": hit.title,
            "scope": hit.scope,
            "sensitivity": hit.sensitivity,
            "rule_status": hit.rule_status,
            "score": hit.score,
            "content_hash": hit.content_hash,
            "source_hash": source_hash,
            "source_length": hit.source_length,
            "source_truncated": hit.source_truncated,
            "provenance_status": provenance,
            "stored_hash": stored_hash,
            "stored_length": int(stored_length),
            "content_length": len(hit.content),
            "content_truncated": len(hit.content) > len(sent),
            "sent_truncated": len(hit.content) > len(sent),
            "sent_length": len(sent),
            "sent_hash": hashlib.sha256(sent.encode("utf-8")).hexdigest(),
            "integrity_status": integrity,
            "verification_status": "verified" if trusted else "unverified",
            "excerpts": _excerpts(sent) if trusted else [],
            "snippet": hit.content[:900],
            "content": sent,
            "retrieval_mode": hit.retrieval_mode,
        })
    return rows
