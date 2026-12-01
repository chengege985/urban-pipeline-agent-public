"""Read-only adapters for the isolated PHMSA and Dryad gas datasets.

The raw archives are provisioned outside Git. This module validates the
provisioned receipt before parsing, keeps the two dataset identities separate,
and exposes bounded quality summaries and evidence-backed queries only.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import zipfile
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from src.platform.api_models import COMMON_ERRORS
from src.platform.authz import Principal, resolve_principal
from .gaslib import GASLIB_DATASET_ID, GasLibService, gaslib_router


PUBLIC_CORPUS_ID = "gas-public-20261124"
PHMSA_DATASET_ID = "US-PHMSA-INCIDENT"
DRYAD_DATASET_ID = "US-DRYAD-CH4"
PUBLIC_DATA_ROOT_ENV = "GAS_PUBLIC_DATA_ROOT"

PhmsaCategory = Literal[
    "gas_distribution",
    "gas_transmission_gathering",
    "lng",
    "type_r_gas_gathering",
]


class PublicStrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class PublicDatasetSummary(PublicStrictModel):
    dataset_id: str
    version: str
    title: str
    source_uri: str
    source_kind: str
    data_kind: str
    geo_scope: str
    license_status: str
    raw_archive_sha256: str
    quality_status: Literal["checked", "partial", "unavailable"]
    ingest_status: Literal["raw_only", "candidate_ready", "unavailable"]
    record_count: int | None = None
    file_count: int | None = None
    evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


class PublicCatalogResponse(PublicStrictModel):
    status: Literal["ready", "partial", "unavailable"]
    corpus_id: str
    datasets: list[PublicDatasetSummary] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


class PhmsaFileQuality(PublicStrictModel):
    category: PhmsaCategory
    path: str
    archive_sha256: str
    record_count: int
    column_count: int
    missing_record_id: int
    missing_year: int
    parse_errors: int
    evidence_ref: str


class PhmsaQualityResponse(PublicStrictModel):
    dataset_id: Literal["US-PHMSA-INCIDENT"] = PHMSA_DATASET_ID
    version: str
    status: Literal["checked", "partial", "unavailable"]
    files: list[PhmsaFileQuality] = Field(default_factory=list)
    total_records: int
    evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


class PhmsaIncidentPage(PublicStrictModel):
    dataset_id: Literal["US-PHMSA-INCIDENT"] = PHMSA_DATASET_ID
    version: str
    status: Literal["succeeded", "not_found", "unavailable"]
    category: PhmsaCategory | None = None
    total: int
    items: list[dict[str, object]] = Field(default_factory=list)
    evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


class PhmsaCount(PublicStrictModel):
    label: str
    count: int
    evidence_refs: list[str] = Field(default_factory=list)


class PhmsaYearCount(PublicStrictModel):
    year: int
    count: int
    evidence_refs: list[str] = Field(default_factory=list)


class PhmsaAnalyticsResponse(PublicStrictModel):
    dataset_id: Literal["US-PHMSA-INCIDENT"] = PHMSA_DATASET_ID
    version: str
    status: Literal["succeeded", "not_found", "unavailable"]
    total_matched: int
    filters: dict[str, str | int | None] = Field(default_factory=dict)
    year_counts: list[PhmsaYearCount] = Field(default_factory=list)
    category_counts: list[PhmsaCount] = Field(default_factory=list)
    cause_counts: list[PhmsaCount] = Field(default_factory=list)
    state_counts: list[PhmsaCount] = Field(default_factory=list)
    missing_year: int
    missing_cause: int
    archive_evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    analytics_sha256: str


class PhmsaSimilarItem(PublicStrictModel):
    record_id: str | None
    year: int | None
    event_date: str | None
    operator: str | None
    state: str | None
    city: str | None
    county: str | None
    cause: str | None
    commodity: str | None
    source_category: PhmsaCategory
    source_file: str
    source_row: int
    evidence_ref: str
    matched_terms: list[str] = Field(default_factory=list)
    match_score: int


class PhmsaSimilarResponse(PublicStrictModel):
    dataset_id: Literal["US-PHMSA-INCIDENT"] = PHMSA_DATASET_ID
    version: str
    status: Literal["succeeded", "not_found", "unavailable"]
    query: str
    total: int
    items: list[PhmsaSimilarItem] = Field(default_factory=list)
    evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    query_sha256: str


class DryadExperimentConditions(PublicStrictModel):
    condition_kind: Literal["baseline", "gas_composition", "leak_rate", "leak_depth", "other"]
    day_number: int | None = None
    total_flow_slpm: float | None = None
    leak_depth_m: float | None = None
    composition_percent: dict[str, float] = Field(default_factory=dict)
    source_text: str
    source_line: int
    evidence_ref: str


class DryadExperimentSummary(PublicStrictModel):
    experiment_id: str
    run_id: str
    filename: str
    member_sha256: str
    member_md5: str
    bytes: int
    record_count: int
    columns: list[str]
    missing_counts: dict[str, int] = Field(default_factory=dict)
    sample_rows: list[dict[str, str]] = Field(default_factory=list)
    evidence_ref: str
    conditions: DryadExperimentConditions | None = None


class DryadQualityResponse(PublicStrictModel):
    dataset_id: Literal["US-DRYAD-CH4"] = DRYAD_DATASET_ID
    version: str
    status: Literal["checked", "partial", "unavailable"]
    file_count: int
    total_records: int
    columns_consistent: bool
    experiments: list[DryadExperimentSummary] = Field(default_factory=list)
    evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


class DryadSeriesPoint(PublicStrictModel):
    row_number: int
    timestamp: str | None = None
    values: dict[str, str | None]
    missing_fields: list[str] = Field(default_factory=list)
    quality_flags: list[str] = Field(default_factory=list)


class DryadExperimentSeries(PublicStrictModel):
    dataset_id: Literal["US-DRYAD-CH4"] = DRYAD_DATASET_ID
    version: str
    status: Literal["succeeded", "partial", "not_found", "unavailable"]
    experiment_id: str
    run_id: str | None = None
    filename: str | None = None
    member_sha256: str | None = None
    columns: list[str] = Field(default_factory=list)
    timestamp_column: str | None = None
    time_basis: Literal["dataset_local_unverified"] = "dataset_local_unverified"
    timezone_status: Literal["unverified"] = "unverified"
    parsed_timestamp_count: int = 0
    unparsed_timestamp_count: int = 0
    total_matched: int = 0
    offset: int = 0
    limit: int = 0
    items: list[DryadSeriesPoint] = Field(default_factory=list)
    evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    series_sha256: str | None = None


class PublicEvidenceReport(PublicStrictModel):
    report_id: str
    dataset_id: str
    version: str
    generated_at: datetime
    status: Literal["checked", "partial", "unavailable"]
    source_kind: str
    findings: list[str] = Field(default_factory=list)
    quality_findings: list[str] = Field(default_factory=list)
    unknowns: list[str] = Field(default_factory=list)
    evidence_refs: list[str] = Field(default_factory=list)
    report_sha256: str


class PublicAgentResult(PublicStrictModel):
    status: Literal["succeeded", "partial", "not_found", "unavailable"]
    dataset_id: str
    tool_name: Literal[
        "phmsa.incident.query", "phmsa.analytics.query", "phmsa.similar.query",
        "dryad.experiment.query", "dryad.series.query", "public.report.query",
    ]
    facts: list[str] = Field(default_factory=list)
    data: dict[str, object] = Field(default_factory=dict)
    evidence_refs: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


_PHMSA_CATEGORY_BY_DIR: dict[str, PhmsaCategory] = {
    "GAS-DISTRIBUTION": "gas_distribution",
    "GAS-TRANSMISSION-GATHERING": "gas_transmission_gathering",
    "LNG": "lng",
    "TYPE-R-GAS-GATHERING": "type_r_gas_gathering",
}
_PHMSA_RECORD_KEYS = (
    "REPORT_NUMBER", "REPORT_ID", "RPTID", "UNIQUE_ID", "REPORT_ID",
)
_PHMSA_YEAR_KEYS = ("IYEAR", "REPORT_RECEIVED_YEAR", "REPORT_RECEIVED_DATE", "LOCAL_DATETIME", "IDATE", "ACCIDENT_DATE")
_PHMSA_DATE_KEYS = ("LOCAL_DATETIME", "INCIDENT_DATE", "ACCIDENT_DATE", "IDATE", "NOTIF_DATE")
_PHMSA_OPERATOR_KEYS = ("NAME", "OPERATOR_NAME", "OPERATOR_ID", "OPERATOR_CODE")
_PHMSA_STATE_KEYS = ("LOCATION_STATE_ABBREVIATION", "INCIDENT_STATE", "ACSTATE", "ACCIDENT_STATE", "OPSTATE")
_PHMSA_CITY_KEYS = ("LOCATION_CITY_NAME", "INCIDENT_CITY", "ACCITY", "ACCIDENT_CITY", "OPCITY")
_PHMSA_COUNTY_KEYS = ("LOCATION_COUNTY_NAME", "INCIDENT_COUNTY", "ACCOUNTY", "ACCIDENT_COUNTY", "OPCOUNTY")
_PHMSA_CAUSE_KEYS = ("CAUSE_TEXT", "CAUSE_IDENTIFIER", "CAUSE", "GEN_CAUSE_TXT", "PRIMARY_CAUSE_TEXT", "CAUS")
_PHMSA_COMMODITY_KEYS = ("COMMODITY_RELEASED_TYPE", "MATERIAL_LEAKED", "MATERIAL_LEAKED_OTHER", "COMMODITY", "COMM")
_PHMSA_LAT_KEYS = ("LOCATION_LATITUDE", "LATITUDE", "FACILITY_LATITUDE")
_PHMSA_LON_KEYS = ("LOCATION_LONGITUDE", "LONGITUDE", "FACILITY_LONGITUDE")
_DRYAD_TIMESTAMP_KEYS = (
    "Timestamp", "timestamp", "DateTime", "datetime", "Date Time", "date_time",
)
_DRYAD_DATE_KEYS = ("Date", "date", "DATE")
_DRYAD_CLOCK_KEYS = ("Time", "time", "TIME")
_DRYAD_MISSING = {"", "nan", "na", "n/a", "null", "none"}


def _first(row: dict[str, str], keys: tuple[str, ...]) -> str | None:
    for key in keys:
        value = row.get(key)
        if value is not None and str(value).strip():
            return str(value).strip()
    return None


def _year(value: str | None) -> int | None:
    if not value:
        return None
    match = re.search(r"(?:19|20)\d{2}", value)
    return int(match.group(0)) if match else None


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _canonical_sha(payload: object) -> str:
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _clean_text(value: object) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return None if text.casefold() in _DRYAD_MISSING else text


_DRYAD_README_LINE = re.compile(
    r"^\*\s+(?P<filename>Experiment\\?_\d+\.UGGA\.MET\.[0-9-]+\.csv): "
    r"Day\s+(?P<day>\d+)\s+data for\s+(?:a|the)\s+(?P<label>.+?),\s*"
    r"(?P<flow>[0-9.]+)\s+slpm of total (?:natural gas \(NG\)|NG),\s*"
    r"(?P<composition>.+?),\s*released at\s+(?P<depth>[0-9.]+)\s+m leak depth\.",
    re.I,
)
_DRYAD_COMPOSITION = re.compile(
    r"(?P<percent>[0-9]+(?:\.[0-9]+)?)\s*%\s*"
    r"(?P<component>methane|CH4|ethane|C2H6|propane|C3H8|butane|C4H10|air)",
    re.I,
)


def _dryad_condition_kind(label: str) -> Literal[
    "baseline", "gas_composition", "leak_rate", "leak_depth", "other"
]:
    lowered = label.casefold()
    if "baseline" in lowered:
        return "baseline"
    if "gas composition" in lowered:
        return "gas_composition"
    if "leak rate" in lowered:
        return "leak_rate"
    if "leak depth" in lowered:
        return "leak_depth"
    return "other"


def _parse_dryad_conditions(
    readme: str, *, readme_name: str, readme_sha256: str,
) -> dict[str, DryadExperimentConditions]:
    """Parse only the dataset's own experimental-design lines, with source evidence."""
    parsed: dict[str, DryadExperimentConditions] = {}
    for line_number, line in enumerate(readme.splitlines(), 1):
        match = _DRYAD_README_LINE.match(line.strip())
        if match is None:
            continue
        composition = {
            item.group("component").upper().replace("METHANE", "CH4")
            .replace("ETHANE", "C2H6").replace("PROPANE", "C3H8")
            .replace("BUTANE", "C4H10"): float(item.group("percent"))
            for item in _DRYAD_COMPOSITION.finditer(match.group("composition"))
        }
        filename = match.group("filename").replace("\\_", "_")
        parsed[filename] = DryadExperimentConditions(
            condition_kind=_dryad_condition_kind(match.group("label")),
            day_number=int(match.group("day")),
            total_flow_slpm=float(match.group("flow")),
            leak_depth_m=float(match.group("depth")),
            composition_percent=composition,
            source_text=line.strip(),
            source_line=line_number,
            evidence_ref=f"dryad:{readme_name}:line:{line_number}:sha256:{readme_sha256}",
        )
    return parsed


def _parse_dryad_timestamp(row: dict[str, object]) -> tuple[str | None, str | None]:
    """Return an observed timestamp text and its source column without inventing time."""
    for key in _DRYAD_TIMESTAMP_KEYS:
        value = _clean_text(row.get(key))
        if value:
            return value, key
    date_key = next((key for key in _DRYAD_DATE_KEYS if _clean_text(row.get(key))), None)
    clock_key = next((key for key in _DRYAD_CLOCK_KEYS if _clean_text(row.get(key))), None)
    if date_key and clock_key:
        return f"{_clean_text(row.get(date_key))} {_clean_text(row.get(clock_key))}", f"{date_key}+{clock_key}"
    return None, date_key or clock_key


def _parse_timestamp_text(value: str | None) -> datetime | None:
    if not value:
        return None
    normalized = value.strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
        return parsed
    except ValueError:
        pass
    for pattern in (
        "%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%m/%d/%Y %H:%M:%S",
        "%Y-%m-%d %H:%M", "%Y/%m/%d %H:%M", "%m/%d/%Y %H:%M",
    ):
        try:
            return datetime.strptime(value.strip(), pattern)
        except ValueError:
            continue
    return None


def _top_counts(records: list[dict[str, object]], key: str, *, limit: int = 12) -> list[PhmsaCount]:
    evidence: dict[str, list[str]] = {}
    counts: Counter[str] = Counter()
    for row in records:
        label = _clean_text(row.get(key))
        if label is None:
            continue
        normalized = label[:180]
        counts[normalized] += 1
        refs = evidence.setdefault(normalized, [])
        if len(refs) < 5 and row.get("evidence_ref"):
            refs.append(str(row["evidence_ref"]))
    return [
        PhmsaCount(label=label, count=count, evidence_refs=evidence.get(label, []))
        for label, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:limit]
    ]


def _filter_phmsa(
    records: list[dict[str, object]], *, category: PhmsaCategory | None,
    year_from: int | None, year_to: int | None, state: str | None,
) -> list[dict[str, object]]:
    return [
        row for row in records
        if (category is None or row["source_category"] == category)
        and (year_from is None or (row["year"] is not None and row["year"] >= year_from))
        and (year_to is None or (row["year"] is not None and row["year"] <= year_to))
        and (state is None or str(row.get("state") or "").upper() == state.upper())
    ]


class GasPublicDataService:
    """Read-only service for raw public research and historical archives."""

    def __init__(self, root: str | Path | None = None):
        configured = root if root is not None else os.getenv(PUBLIC_DATA_ROOT_ENV, "")
        self.root = Path(configured).expanduser().resolve() if configured else None
        self._phmsa: dict[str, object] | None = None
        self._dryad: dict[str, object] | None = None
        self._errors: dict[str, str] = {}
        self.gaslib_service = GasLibService(root=self.root)

    def _authorize(self, principal: Principal) -> None:
        # 回环匿名演示只能读取已登记的公开研究语料，不能借此读取任何内部数据。
        if principal.scope == "local":
            return
        if not principal.authenticated:
            raise HTTPException(401, "未完成服务端身份认证")
        if principal.scope != "internal":
            raise HTTPException(403, "公共燃气研究数据仅允许内部主体读取")
        if PUBLIC_CORPUS_ID not in principal.corpora:
            raise HTTPException(403, "当前主体无权读取燃气公共研究数据")

    def _required_root(self) -> Path:
        if self.root is None:
            raise RuntimeError("GAS_PUBLIC_DATA_ROOT未配置")
        return self.root

    def _receipt(self, filename: str) -> dict[str, object]:
        path = self._required_root() / "receipts" / filename
        return json.loads(path.read_text(encoding="utf-8"))

    def _archive_path(self, relative: str, base_dir: str = "") -> Path:
        root = self._required_root()
        path = (root / "raw" / base_dir / relative).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise RuntimeError("原始数据路径不存在或越界")
        return path

    def _verify_receipt_archive(self, receipt: dict[str, object], relative: str,
                                base_dir: str = "") -> tuple[Path, str]:
        path = self._archive_path(relative, base_dir)
        expected = next((row for row in receipt.get("rows", receipt.get("member_rows", []))
                         if isinstance(row, dict) and row.get("path") == relative), None)
        if expected is None:
            expected_sha = receipt.get("sha256") if receipt.get("path") == relative else None
        else:
            expected_sha = expected.get("sha256")
        actual = _sha256(path)
        if not isinstance(expected_sha, str) or actual != expected_sha:
            raise RuntimeError("原始数据哈希与接收回执不一致")
        return path, actual

    def _load_phmsa(self) -> dict[str, object]:
        if self._phmsa is not None:
            return self._phmsa
        try:
            receipt = self._receipt("phmsa_manual_download_20261124.json")
            files: list[PhmsaFileQuality] = []
            records: list[dict[str, object]] = []
            for row in receipt.get("rows", []):
                if not isinstance(row, dict):
                    continue
                category = _PHMSA_CATEGORY_BY_DIR.get(str(row.get("category", "")))
                relative = str(row.get("path", ""))
                if category is None or not relative:
                    continue
                path, archive_sha = self._verify_receipt_archive(receipt, relative, "US-PHMSA")
                with zipfile.ZipFile(path) as archive:
                    if archive.testzip() is not None:
                        raise RuntimeError("PHMSA ZIP CRC校验失败")
                    text_names = [name for name in archive.namelist()
                                  if name.lower().endswith(".txt") and "field" not in name.lower()]
                    if len(text_names) != 1:
                        raise RuntimeError("PHMSA ZIP数据文件数量不唯一")
                    text = archive.read(text_names[0]).decode("utf-8-sig", errors="replace")
                reader = csv.DictReader(io.StringIO(text, newline=""), delimiter="\t")
                columns = list(reader.fieldnames or [])
                missing_id = 0
                missing_year = 0
                parse_errors = 0
                count = 0
                for source_row, raw in enumerate(reader, 2):
                    count += 1
                    row_map = {str(k): ("" if v is None else str(v)) for k, v in raw.items() if k is not None}
                    record_id = _first(row_map, _PHMSA_RECORD_KEYS)
                    year_value = _first(row_map, _PHMSA_YEAR_KEYS)
                    year = _year(year_value)
                    if record_id is None:
                        missing_id += 1
                    if year is None:
                        missing_year += 1
                    try:
                        item = {
                            "record_id": record_id,
                            "year": year,
                            "event_date": _first(row_map, _PHMSA_DATE_KEYS),
                            "operator": _first(row_map, _PHMSA_OPERATOR_KEYS),
                            "state": _first(row_map, _PHMSA_STATE_KEYS),
                            "city": _first(row_map, _PHMSA_CITY_KEYS),
                            "county": _first(row_map, _PHMSA_COUNTY_KEYS),
                            "cause": _first(row_map, _PHMSA_CAUSE_KEYS),
                            "commodity": _first(row_map, _PHMSA_COMMODITY_KEYS),
                            "latitude": _first(row_map, _PHMSA_LAT_KEYS),
                            "longitude": _first(row_map, _PHMSA_LON_KEYS),
                            "source_file": relative,
                            "source_row": source_row,
                            "source_category": category,
                            "source_archive_sha256": archive_sha,
                            "data_mode": "historical_us",
                            "evidence_ref": f"phmsa:{relative}:row:{source_row}:sha256:{archive_sha}",
                        }
                        records.append(item)
                    except (AttributeError, TypeError, ValueError):
                        parse_errors += 1
                files.append(PhmsaFileQuality(
                    category=category, path=relative, archive_sha256=archive_sha,
                    record_count=count, column_count=len(columns), missing_record_id=missing_id,
                    missing_year=missing_year, parse_errors=parse_errors,
                    evidence_ref=f"phmsa:archive:{relative}:sha256:{archive_sha}",
                ))
            self._phmsa = {"version": "20261124", "records": records, "files": files}
            return self._phmsa
        except (OSError, KeyError, RuntimeError, ValueError, json.JSONDecodeError, zipfile.BadZipFile) as exc:
            self._errors[PHMSA_DATASET_ID] = type(exc).__name__
            raise

    def _load_dryad(self) -> dict[str, object]:
        if self._dryad is not None:
            return self._dryad
        try:
            receipt = self._receipt("dryad_manual_download_20261124.json")
            relative = str(receipt["path"])
            path, archive_sha = self._verify_receipt_archive({"path": relative, "sha256": receipt["sha256"]}, relative)
            with zipfile.ZipFile(path) as archive:
                if archive.testzip() is not None:
                    raise RuntimeError("Dryad ZIP CRC校验失败")
                rows: list[DryadExperimentSummary] = []
                members: dict[str, dict[str, str]] = {}
                readme_name = next(
                    (name for name in archive.namelist() if Path(name).name.casefold() == "readme.md"),
                    "",
                )
                readme_sha = ""
                conditions_by_file: dict[str, DryadExperimentConditions] = {}
                if readme_name:
                    readme_bytes = archive.read(readme_name)
                    readme_sha = hashlib.sha256(readme_bytes).hexdigest()
                    conditions_by_file = _parse_dryad_conditions(
                        readme_bytes.decode("utf-8-sig", errors="replace"),
                        readme_name=readme_name,
                        readme_sha256=readme_sha,
                    )
                expected_columns: list[str] | None = None
                for member in archive.infolist():
                    if not member.filename.lower().endswith(".csv"):
                        continue
                    content = archive.read(member.filename)
                    member_sha = hashlib.sha256(content).hexdigest()
                    member_md5 = hashlib.md5(content).hexdigest()
                    reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig", errors="replace"), newline=""))
                    columns = list(reader.fieldnames or [])
                    if expected_columns is None:
                        expected_columns = columns
                    missing: Counter[str] = Counter()
                    sample: list[dict[str, str]] = []
                    count = 0
                    for raw in reader:
                        count += 1
                        row = {str(k): ("" if v is None else str(v)) for k, v in raw.items() if k is not None}
                        for key, value in row.items():
                            if not value.strip() or value.strip().lower() == "nan":
                                missing[key] += 1
                        if len(sample) < 3:
                            sample.append(row)
                    run_id = Path(member.filename).stem
                    experiment_id = run_id.split(".")[0]
                    members[run_id] = {
                        "experiment_id": experiment_id,
                        "filename": member.filename,
                        "member_sha256": member_sha,
                    }
                    rows.append(DryadExperimentSummary(
                        experiment_id=experiment_id, run_id=run_id, filename=member.filename,
                        member_sha256=member_sha, member_md5=member_md5, bytes=len(content),
                        record_count=count, columns=columns, missing_counts=dict(missing),
                        sample_rows=sample,
                        evidence_ref=f"dryad:{member.filename}:sha256:{member_sha}",
                        conditions=conditions_by_file.get(member.filename),
                    ))
            self._dryad = {
                "version": str(receipt.get("version", "20231105")),
                "archive_sha": archive_sha,
                "archive_path": path,
                "rows": rows,
                "columns": expected_columns or [],
                "members": members,
                "readme_name": readme_name or None,
                "readme_sha256": readme_sha or None,
                "conditions": conditions_by_file,
            }
            return self._dryad
        except (OSError, KeyError, RuntimeError, ValueError, json.JSONDecodeError, zipfile.BadZipFile) as exc:
            self._errors[DRYAD_DATASET_ID] = type(exc).__name__
            raise

    def catalog(self, principal: Principal) -> PublicCatalogResponse:
        self._authorize(principal)
        summaries: list[PublicDatasetSummary] = []
        limitations = [
            "公开历史和实验数据保持独立身份，不代表重庆运营管网。",
            "本服务只返回确定性摘要和证据，不输出压力、流量、风险或处置结论。",
        ]
        try:
            phmsa = self._load_phmsa()
            files = phmsa["files"]
            assert isinstance(files, list)
            summaries.append(PublicDatasetSummary(
                dataset_id=PHMSA_DATASET_ID, version=str(phmsa["version"]), title="PHMSA美国历史燃气事故档案",
                source_uri="https://www.phmsa.dot.gov/data-and-statistics/pipeline/distribution-transmission-gathering-lng-and-liquid-accident-and-incident-data",
                source_kind="public_us_regulatory_archive", data_kind="official_incidents", geo_scope="United States",
                license_status="official_public_archive_pending_republication_review", raw_archive_sha256="multiple",
                quality_status="checked", ingest_status="candidate_ready", record_count=sum(x.record_count for x in files),
                file_count=len(files), evidence_refs=[x.evidence_ref for x in files], limitations=["美国历史数据，不是重庆当前事件"]
            ))
        except Exception:
            limitations.append("PHMSA原始档案未能通过接收回执或解析校验。")
        try:
            dryad = self._load_dryad()
            rows = dryad["rows"]
            assert isinstance(rows, list)
            summaries.append(PublicDatasetSummary(
                dataset_id=DRYAD_DATASET_ID, version=str(dryad["version"]), title="Dryad地下天然气释放甲烷与气象实验",
                source_uri="https://datadryad.org/dataset/doi:10.5061/dryad.ncjsxkt15",
                source_kind="public_research_experiment", data_kind="experimental_measurement", geo_scope="Colorado METEC, US",
                license_status="CC0-1.0", raw_archive_sha256=str(dryad["archive_sha"]), quality_status="checked",
                ingest_status="candidate_ready", record_count=sum(x.record_count for x in rows), file_count=len(rows) + 1,
                evidence_refs=[x.evidence_ref for x in rows], limitations=["甲烷和气象实验，不是管网压力流量"]
            ))
        except Exception:
            limitations.append("Dryad原始档案未能通过接收回执或解析校验。")
        gaslib_expected = (self.root / "raw/DE-GASLIB").exists() or (self.root / "receipts/gaslib_quality_acceptance_20261125.json").exists()
        if gaslib_expected:
            try:
                gaslib_instances = self.gaslib_service.catalog(principal)
                if gaslib_instances:
                    summaries.append(PublicDatasetSummary(
                        dataset_id=GASLIB_DATASET_ID, version="20261124",
                        title="GasLib公开燃气网络XML基准",
                        source_uri="https://gaslib.zib.de/data.html",
                        source_kind="public_research_benchmark", data_kind="historical_network",
                        geo_scope="Germany/research benchmark", license_status="CC-BY-3.0",
                        raw_archive_sha256="multiple", quality_status="checked",
                        ingest_status="candidate_ready", file_count=len(gaslib_instances),
                        evidence_refs=[f"gaslib:archive:{item.archive_path}:sha256:{item.archive_sha256}" for item in gaslib_instances],
                        limitations=["公开研究基准，不代表重庆实际管网。"],
                    ))
            except Exception:
                limitations.append("GasLib原始ZIP未能通过接收回执或哈希校验。")
        expected_catalog_count = 3 if gaslib_expected else 2
        status: Literal["ready", "partial", "unavailable"] = "ready" if len(summaries) == expected_catalog_count else "partial" if summaries else "unavailable"
        return PublicCatalogResponse(status=status, corpus_id=PUBLIC_CORPUS_ID, datasets=summaries, limitations=limitations)

    def phmsa_quality(self, principal: Principal) -> PhmsaQualityResponse:
        self._authorize(principal)
        try:
            data = self._load_phmsa()
        except Exception:
            return PhmsaQualityResponse(version="20261124", status="unavailable", files=[], total_records=0,
                                        limitations=["PHMSA原始档案不可用或回执校验失败。"])
        files = data["files"]
        assert isinstance(files, list)
        status = "checked" if all(item.parse_errors == 0 for item in files) else "partial"
        return PhmsaQualityResponse(version=str(data["version"]), status=status, files=files,
                                    total_records=sum(item.record_count for item in files),
                                    evidence_refs=[item.evidence_ref for item in files],
                                    limitations=["记录来自美国历史档案，跨年份字段合同不同。", "缺失值保留为null，不以零替代。"])

    def phmsa_incidents(self, principal: Principal, *, category: PhmsaCategory | None = None,
                        year_from: int | None = None, year_to: int | None = None,
                        state: str | None = None, limit: int = 100, offset: int = 0) -> PhmsaIncidentPage:
        self._authorize(principal)
        try:
            data = self._load_phmsa()
        except Exception:
            return PhmsaIncidentPage(version="20261124", status="unavailable", category=category, total=0,
                                     limitations=["PHMSA原始档案不可用或回执校验失败。"])
        records = data["records"]
        assert isinstance(records, list)
        filtered = _filter_phmsa(
            records, category=category, year_from=year_from, year_to=year_to, state=state,
        )
        page = filtered[offset:offset + limit]
        return PhmsaIncidentPage(version=str(data["version"]), status="succeeded" if page else "not_found",
                                 category=category, total=len(filtered), items=page,
                                 evidence_refs=list(dict.fromkeys(str(row["evidence_ref"]) for row in page)),
                                 limitations=["PHMSA数据是美国历史事故，不可映射为重庆当前事件。", "字段合同按历史文件版本变化。"])

    def phmsa_analytics(self, principal: Principal, *, category: PhmsaCategory | None = None,
                        year_from: int | None = None, year_to: int | None = None,
                        state: str | None = None) -> PhmsaAnalyticsResponse:
        self._authorize(principal)
        filters = {
            "category": category, "year_from": year_from, "year_to": year_to,
            "state": state.upper() if state else None,
        }
        try:
            data = self._load_phmsa()
        except Exception:
            return PhmsaAnalyticsResponse(
                version="20261124", status="unavailable", total_matched=0, filters=filters,
                missing_year=0, missing_cause=0,
                limitations=["PHMSA原始档案不可用或回执校验失败。"],
                analytics_sha256=_canonical_sha({"status": "unavailable", "filters": filters}),
            )
        files = data["files"]
        records = data["records"]
        assert isinstance(files, list) and isinstance(records, list)
        filtered = _filter_phmsa(
            records, category=category, year_from=year_from, year_to=year_to, state=state,
        )
        year_evidence: dict[int, list[str]] = {}
        year_counts: Counter[int] = Counter()
        for row in filtered:
            year = row.get("year")
            if not isinstance(year, int):
                continue
            year_counts[year] += 1
            refs = year_evidence.setdefault(year, [])
            if len(refs) < 5 and row.get("evidence_ref"):
                refs.append(str(row["evidence_ref"]))
        result = {
            "filters": filters,
            "total_matched": len(filtered),
            "year_counts": [[year, count] for year, count in sorted(year_counts.items())],
            "category_counts": [[item.label, item.count] for item in _top_counts(filtered, "source_category")],
            "cause_counts": [[item.label, item.count] for item in _top_counts(filtered, "cause")],
            "state_counts": [[item.label, item.count] for item in _top_counts(filtered, "state")],
            "missing_year": sum(row.get("year") is None for row in filtered),
            "missing_cause": sum(_clean_text(row.get("cause")) is None for row in filtered),
            "archive_evidence_refs": [item.evidence_ref for item in files],
        }
        status: Literal["succeeded", "not_found", "unavailable"] = "succeeded" if filtered else "not_found"
        return PhmsaAnalyticsResponse(
            version=str(data["version"]), status=status, total_matched=len(filtered),
            filters=filters,
            year_counts=[
                PhmsaYearCount(year=year, count=count, evidence_refs=year_evidence.get(year, []))
                for year, count in sorted(year_counts.items())
            ],
            category_counts=_top_counts(filtered, "source_category"),
            cause_counts=_top_counts(filtered, "cause"),
            state_counts=_top_counts(filtered, "state"),
            missing_year=int(result["missing_year"]),
            missing_cause=int(result["missing_cause"]),
            archive_evidence_refs=list(result["archive_evidence_refs"]),
            limitations=[
                "统计值只来自接收回执与原件哈希校验通过的 PHMSA 历史记录。",
                "这是美国历史事故统计，不支持重庆当前告警、风险或因果结论。",
                "缺失年份和原因单独计数，不以零值补缺。",
            ],
            analytics_sha256=_canonical_sha(result),
        )

    def phmsa_similar(self, principal: Principal, query: str, *, category: PhmsaCategory | None = None,
                      year_from: int | None = None, year_to: int | None = None,
                      state: str | None = None, limit: int = 20) -> PhmsaSimilarResponse:
        self._authorize(principal)
        text = query.strip()
        query_sha = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if not text:
            raise HTTPException(422, "相似事故检索词不能为空")
        try:
            data = self._load_phmsa()
        except Exception:
            return PhmsaSimilarResponse(
                version="20261124", status="unavailable", query=text, total=0,
                limitations=["PHMSA原始档案不可用或回执校验失败。"],
                query_sha256=query_sha,
            )
        records = data["records"]
        assert isinstance(records, list)
        terms = [value.casefold() for value in re.findall(r"[\w\u4e00-\u9fff-]{2,}", text)][:12]
        aliases = {
            "腐蚀": "corrosion",
            "外力": "outside force",
            "第三方": "third party",
            "施工": "construction",
            "开挖": "excavation damage",
            "材料失效": "material failure",
            "设备失效": "equipment failure",
        }
        terms.extend(english for chinese, english in aliases.items() if chinese in text)
        terms = list(dict.fromkeys(terms))
        weighted_fields = (
            ("cause", 5, "原因"),
            ("commodity", 3, "介质"),
            ("operator", 2, "运营方"),
            ("city", 1, "城市"),
            ("county", 1, "县"),
            ("state", 1, "州"),
            ("record_id", 1, "记录"),
        )
        ranked: list[tuple[int, dict[str, object], list[str]]] = []
        for row in _filter_phmsa(
            records, category=category, year_from=year_from, year_to=year_to, state=state,
        ):
            score = 0
            matched: list[str] = []
            for field, weight, label in weighted_fields:
                value = _clean_text(row.get(field))
                if value is None:
                    continue
                lowered = value.casefold()
                hits = [term for term in terms if term in lowered]
                if hits:
                    score += weight
                    matched.append(f"{label}:{','.join(hits[:3])}")
            if score:
                ranked.append((score, row, matched))
        ranked.sort(key=lambda item: (-item[0], -(item[1].get("year") or 0), str(item[1].get("record_id") or "")))
        selected = ranked[:limit]
        items = [
            PhmsaSimilarItem(
                record_id=_clean_text(row.get("record_id")),
                year=row.get("year") if isinstance(row.get("year"), int) else None,
                event_date=_clean_text(row.get("event_date")),
                operator=_clean_text(row.get("operator")),
                state=_clean_text(row.get("state")),
                city=_clean_text(row.get("city")),
                county=_clean_text(row.get("county")),
                cause=_clean_text(row.get("cause")),
                commodity=_clean_text(row.get("commodity")),
                source_category=row["source_category"],  # type: ignore[arg-type]
                source_file=str(row["source_file"]),
                source_row=int(row["source_row"]),
                evidence_ref=str(row["evidence_ref"]),
                matched_terms=matched,
                match_score=score,
            )
            for score, row, matched in selected
        ]
        return PhmsaSimilarResponse(
            version=str(data["version"]), status="succeeded" if items else "not_found",
            query=text, total=len(ranked), items=items,
            evidence_refs=[item.evidence_ref for item in items],
            limitations=[
                "相似度是字段词项匹配的确定性研究排序，不是事故原因判断或预测模型。",
                "PHMSA为美国历史数据，不能映射为重庆当前事件。",
            ],
            query_sha256=query_sha,
        )

    def dryad_quality(self, principal: Principal) -> DryadQualityResponse:
        self._authorize(principal)
        try:
            data = self._load_dryad()
        except Exception:
            return DryadQualityResponse(version="20231105", status="unavailable", file_count=0, total_records=0,
                                        columns_consistent=False, limitations=["Dryad原始档案不可用或回执校验失败。"])
        rows = data["rows"]
        assert isinstance(rows, list)
        columns = data["columns"]
        status = "checked" if rows and all(item.columns == columns for item in rows) else "partial"
        return DryadQualityResponse(version=str(data["version"]), status=status, file_count=len(rows) + 1,
                                    total_records=sum(item.record_count for item in rows),
                                    columns_consistent=all(item.columns == columns for item in rows), experiments=rows,
                                    evidence_refs=[item.evidence_ref for item in rows],
                                    limitations=["实验数据来自Colorado METEC，不含重庆资产关联。", "缺测和NaN保持质量统计，不补零。"])

    def dryad_experiment(self, principal: Principal, experiment_id: str) -> DryadExperimentSummary:
        self._authorize(principal)
        data = self._load_dryad()
        rows = data["rows"]
        assert isinstance(rows, list)
        item = next((row for row in rows if row.run_id == experiment_id), None)
        if item is None:
            matches = [row for row in rows if row.experiment_id == experiment_id]
            if len(matches) > 1:
                raise HTTPException(409, "dryad_experiment_ambiguous")
            item = matches[0] if matches else None
        if item is None:
            raise HTTPException(404, "Dryad实验不存在")
        return item

    def dryad_series(self, principal: Principal, experiment_id: str, *, offset: int = 0,
                     limit: int = 200, time_from: datetime | None = None,
                     time_to: datetime | None = None) -> DryadExperimentSeries:
        self._authorize(principal)
        if offset < 0 or limit < 1 or limit > 1000:
            raise HTTPException(422, "Dryad时序窗口越界")
        if any(value is not None and value.tzinfo is not None for value in (time_from, time_to)):
            raise HTTPException(422, "dryad_timezone_unverified_requires_local_time")
        if time_from is not None and time_to is not None and time_from > time_to:
            raise HTTPException(422, "Dryad时序起始时间晚于结束时间")
        try:
            data = self._load_dryad()
        except Exception:
            return DryadExperimentSeries(
                version="20231105", status="unavailable", experiment_id=experiment_id,
                offset=offset, limit=limit,
                limitations=["Dryad原始档案不可用或回执校验失败。"],
            )
        members = data["members"]
        assert isinstance(members, dict)
        member = members.get(experiment_id)
        if member is None:
            matches = [item for item in members.values() if item.get("experiment_id") == experiment_id]
            if len(matches) > 1:
                raise HTTPException(409, "dryad_experiment_ambiguous")
            member = matches[0] if matches else None
        if not isinstance(member, dict):
            return DryadExperimentSeries(
                version=str(data["version"]), status="not_found", experiment_id=experiment_id,
                offset=offset, limit=limit, limitations=["指定实验不存在。"],
            )
        filename = str(member["filename"])
        run_id = Path(filename).stem
        experiment_group = str(member["experiment_id"])
        member_sha = str(member["member_sha256"])
        archive_path = Path(str(data["archive_path"]))
        try:
            with zipfile.ZipFile(archive_path) as archive:
                content = archive.read(filename)
            if hashlib.sha256(content).hexdigest() != member_sha:
                raise RuntimeError("Dryad成员哈希不一致")
            reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig", errors="replace"), newline=""))
            columns = list(reader.fieldnames or [])
            collected: list[DryadSeriesPoint] = []
            total = 0
            parsed_count = 0
            unparsed_count = 0
            timestamp_columns: Counter[str] = Counter()
            for row_number, raw in enumerate(reader, 2):
                values: dict[str, str | None] = {}
                missing_fields: list[str] = []
                flags: list[str] = []
                normalized: dict[str, object] = {}
                for key, raw_value in raw.items():
                    if key is None:
                        continue
                    value = _clean_text(raw_value)
                    values[str(key)] = value
                    normalized[str(key)] = value
                    if value is None:
                        missing_fields.append(str(key))
                        raw_text = "" if raw_value is None else str(raw_value).strip().casefold()
                        kind = "missing" if raw_text == "" else "non_numeric" if raw_text in _DRYAD_MISSING else "invalid"
                        flags.append(f"{kind}:{key}")
                timestamp, timestamp_column = _parse_dryad_timestamp(normalized)
                parsed = _parse_timestamp_text(timestamp)
                if timestamp_column:
                    timestamp_columns[timestamp_column] += 1
                if parsed is None:
                    unparsed_count += 1
                    if timestamp is not None:
                        flags.append("time_unparsed")
                else:
                    parsed_count += 1
                if (time_from is not None or time_to is not None) and parsed is None:
                    continue
                if time_from is not None and parsed is not None and parsed < time_from:
                    continue
                if time_to is not None and parsed is not None and parsed > time_to:
                    continue
                total += 1
                if offset <= total - 1 < offset + limit:
                    collected.append(DryadSeriesPoint(
                        row_number=row_number, timestamp=timestamp, values=values,
                        missing_fields=missing_fields, quality_flags=flags,
                    ))
        except (OSError, RuntimeError, ValueError, zipfile.BadZipFile) as exc:
            return DryadExperimentSeries(
                version=str(data["version"]), status="unavailable", experiment_id=experiment_id,
                run_id=run_id,
                filename=filename, offset=offset, limit=limit,
                limitations=[f"Dryad成员不可用：{type(exc).__name__}。"],
            )
        timestamp_column = timestamp_columns.most_common(1)[0][0] if timestamp_columns else None
        time_filter_requested = time_from is not None or time_to is not None
        limitations = (
            ["实验文件没有可解析的时间列，不能执行指定时窗过滤或绘制时间曲线。"]
            if time_filter_requested and parsed_count == 0
            else [
                "逐行值和缺测标记直接来自Dryad成员CSV，空值/Nan保持缺失。",
                "Dryad README未登记时区；时窗使用数据集本地时间口径，时区状态保持unverified。",
                "实验工况与甲烷/气象测量不能解释为重庆管网压力、流量或泄漏概率。",
            ]
        )
        window_sha = _canonical_sha({
            "member_sha256": member_sha, "offset": offset, "limit": limit,
            "time_from": time_from.isoformat() if time_from else None,
            "time_to": time_to.isoformat() if time_to else None,
            "row_numbers": [item.row_number for item in collected],
        })
        status: Literal["succeeded", "partial"] = (
            "partial" if time_filter_requested and (parsed_count == 0 or unparsed_count > 0) else "succeeded"
        )
        return DryadExperimentSeries(
            version=str(data["version"]), status=status, experiment_id=experiment_group,
            run_id=run_id,
            filename=filename, member_sha256=member_sha, columns=columns,
            timestamp_column=timestamp_column, parsed_timestamp_count=parsed_count,
            unparsed_timestamp_count=unparsed_count, total_matched=total,
            offset=offset, limit=limit, items=collected,
            evidence_refs=[f"dryad:{filename}:sha256:{member_sha}"],
            limitations=limitations, series_sha256=window_sha,
        )

    def report(self, principal: Principal, dataset_id: str) -> PublicEvidenceReport:
        self._authorize(principal)
        if dataset_id == PHMSA_DATASET_ID:
            quality = self.phmsa_quality(principal)
            findings = [f"PHMSA燃气历史档案解析 {quality.total_records} 条记录，覆盖 {len(quality.files)} 个来源文件。"]
            unknowns = ["不支持重庆资产、当前运营状态、实时压力、流量或风险判断。"]
            evidence = quality.evidence_refs
            status = quality.status
            source_kind = "public_us_regulatory_archive"
            version = quality.version
        elif dataset_id == DRYAD_DATASET_ID:
            quality = self.dryad_quality(principal)
            findings = [f"Dryad实验档案解析 {quality.total_records} 条观测，包含 {quality.file_count - 1} 个实验CSV。"]
            unknowns = ["不支持管段资产关联、运营压力、流量、泄漏概率或重庆地理结论。"]
            evidence = quality.evidence_refs
            status = quality.status
            source_kind = "public_research_experiment"
            version = quality.version
        else:
            raise HTTPException(404, "公共燃气数据集不存在")
        base = {"dataset_id": dataset_id, "version": version, "status": status,
                "findings": findings, "quality_findings": ["原件哈希、成员结构和字段解析已完成。"],
                "unknowns": unknowns, "evidence_refs": evidence}
        return PublicEvidenceReport(report_id=f"public-report-{dataset_id}-{version}", generated_at=datetime.now(UTC),
                                    source_kind=source_kind, report_sha256=_canonical_sha(base), **base)

    def agent_query(self, principal: Principal, question: str, tool: str) -> PublicAgentResult:
        self._authorize(principal)
        text = question.strip()
        if tool == "phmsa.incident.query":
            year_values = [int(value) for value in re.findall(r"\b(?:19|20)\d{2}\b", text)]
            state_match = re.search(r"\b([A-Z]{2})\b", text)
            category: PhmsaCategory | None = None
            if "配气" in text or "distribution" in text.lower(): category = "gas_distribution"
            elif "输气" in text or "集输" in text or "transmission" in text.lower(): category = "gas_transmission_gathering"
            elif "LNG" in text.upper(): category = "lng"
            elif "Type R" in text or "R类" in text: category = "type_r_gas_gathering"
            page = self.phmsa_incidents(principal, category=category,
                                        year_from=min(year_values) if year_values else None,
                                        year_to=max(year_values) if len(year_values) > 1 else None,
                                        state=state_match.group(1) if state_match else None, limit=20)
            facts = [f"PHMSA查询返回 {page.total} 条符合条件的美国历史记录。", "结果按历史来源文件和源行保留证据引用。"]
            return PublicAgentResult(status=page.status, dataset_id=PHMSA_DATASET_ID, tool_name=tool,
                                     facts=facts, data=page.model_dump(mode="json"), evidence_refs=page.evidence_refs,
                                     limitations=page.limitations)
        if tool == "phmsa.analytics.query":
            year_values = [int(value) for value in re.findall(r"\b(?:19|20)\d{2}\b", text)]
            state_match = re.search(r"\b([A-Z]{2})\b", text)
            category: PhmsaCategory | None = None
            if "配气" in text or "distribution" in text.lower():
                category = "gas_distribution"
            elif "输气" in text or "集输" in text or "transmission" in text.lower():
                category = "gas_transmission_gathering"
            elif "LNG" in text.upper():
                category = "lng"
            elif "Type R" in text or "R类" in text:
                category = "type_r_gas_gathering"
            analytics = self.phmsa_analytics(
                principal, category=category,
                year_from=min(year_values) if year_values else None,
                year_to=max(year_values) if len(year_values) > 1 else None,
                state=state_match.group(1) if state_match else None,
            )
            top_cause = analytics.cause_counts[0] if analytics.cause_counts else None
            facts = [
                f"PHMSA确定性统计命中 {analytics.total_matched} 条历史记录。",
                f"缺失年份 {analytics.missing_year} 条，缺失原因 {analytics.missing_cause} 条。",
            ]
            if top_cause is not None:
                facts.append(f"当前筛选范围内计数最高的原因标签为“{top_cause.label}”，共 {top_cause.count} 条。")
            return PublicAgentResult(
                status=analytics.status, dataset_id=PHMSA_DATASET_ID, tool_name=tool,
                facts=facts, data=analytics.model_dump(mode="json"),
                evidence_refs=list(analytics.archive_evidence_refs),
                limitations=analytics.limitations,
            )
        if tool == "phmsa.similar.query":
            similarity_query = text
            quoted = re.search(r"[“\"](.+?)[”\"]", text)
            if quoted:
                similarity_query = quoted.group(1)
            else:
                cleaned = re.sub(r"PHMSA|美国|历史|燃气|事故|相似|类似|案例|查询|检索|请|帮我", " ", text, flags=re.I)
                if cleaned.strip():
                    similarity_query = cleaned.strip()
            similar = self.phmsa_similar(principal, similarity_query, limit=20)
            facts = [f"PHMSA确定性词项匹配返回 {similar.total} 条有证据的历史案例。",
                     "排序只依据原因、介质、运营方和地点字段的匹配分数，不代表事故因果。"]
            return PublicAgentResult(
                status=similar.status, dataset_id=PHMSA_DATASET_ID, tool_name=tool,
                facts=facts, data=similar.model_dump(mode="json"),
                evidence_refs=similar.evidence_refs, limitations=similar.limitations,
            )
        if tool == "dryad.experiment.query":
            full_match = re.search(
                r"(Experiment[_ -]?\d+(?:\.UGGA\.MET\.\d{4}-\d{2}-\d{2})?)",
                text,
                re.I,
            )
            match = full_match
            if match:
                run_ref = match.group(1).replace(" ", "_")
                if re.fullmatch(r"Experiment_\d+", run_ref, re.I):
                    quality = self.dryad_quality(principal)
                    candidates = [
                        item for item in quality.experiments
                        if item.experiment_id.casefold() == run_ref.casefold()
                    ]
                    if len(candidates) > 1:
                        return PublicAgentResult(
                            status="unavailable",
                            dataset_id=DRYAD_DATASET_ID,
                            tool_name=tool,
                            facts=[f"{run_ref} 对应 {len(candidates)} 个独立实验运行，未自动选择其中一个。"],
                            data={
                                "candidates": [
                                    {"run_id": item.run_id, "filename": item.filename}
                                    for item in candidates[:20]
                                ]
                            },
                            limitations=["请使用目录中的唯一 run_id 指定实验运行后再查询。"],
                        )
                item = self.dryad_experiment(principal, run_ref)
                data = item.model_dump(mode="json")
                facts = [
                    f"{item.run_id} 包含 {item.record_count} 条观测，字段数为 {len(item.columns)}。"
                ]
                return PublicAgentResult(status="succeeded", dataset_id=DRYAD_DATASET_ID, tool_name=tool,
                                         facts=facts, data=data, evidence_refs=[item.evidence_ref],
                                         limitations=["Dryad为甲烷和气象实验数据，不是重庆管网运行数据。"])
            quality = self.dryad_quality(principal)
            return PublicAgentResult(status="succeeded", dataset_id=DRYAD_DATASET_ID, tool_name=tool,
                                     facts=[f"Dryad包含 {quality.file_count - 1} 个实验CSV，共 {quality.total_records} 条观测。"],
                                     data=quality.model_dump(mode="json"), evidence_refs=quality.evidence_refs,
                                     limitations=quality.limitations)
        if tool == "dryad.series.query":
            match = re.search(
                r"(Experiment[_ -]?\d+(?:\.UGGA\.MET\.\d{4}-\d{2}-\d{2})?)",
                text, re.I,
            )
            if not match:
                return PublicAgentResult(
                    status="unavailable", dataset_id=DRYAD_DATASET_ID, tool_name=tool,
                    facts=["未指定可核验的 Dryad 实验ID。"], limitations=["请提供 Experiment_N 后再读取原始时序。"],
                )
            run_ref = match.group(1).replace(" ", "_")
            if run_ref.casefold().startswith("experiment-"):
                run_ref = "Experiment_" + run_ref.split("-", 1)[1]
            if re.fullmatch(r"Experiment_\d+", run_ref, re.I):
                quality = self.dryad_quality(principal)
                candidates = [
                    item for item in quality.experiments
                    if item.experiment_id.casefold() == run_ref.casefold()
                ]
                if len(candidates) > 1:
                    return PublicAgentResult(
                        status="unavailable",
                        dataset_id=DRYAD_DATASET_ID,
                        tool_name=tool,
                        facts=[f"{run_ref} 对应 {len(candidates)} 个独立实验运行，未自动选择其中一个。"],
                        data={
                            "candidates": [
                                {"run_id": item.run_id, "filename": item.filename}
                                for item in candidates[:20]
                            ]
                        },
                        limitations=["请使用目录中的唯一 run_id 指定实验运行后再读取原始时序。"],
                    )
            series = self.dryad_series(principal, run_ref, offset=0, limit=200)
            evidence = list(series.evidence_refs)
            if series.series_sha256:
                evidence.append(f"dryad:series:sha256:{series.series_sha256}")
            facts = [
                f"{series.experiment_id} 返回 {len(series.items)} 条原始CSV观测，窗口内共 {series.total_matched} 条。",
                f"可解析时间 {series.parsed_timestamp_count} 条，不可解析时间 {series.unparsed_timestamp_count} 条。",
                "空值和Nan保留为缺失状态，未以零替换。",
            ]
            return PublicAgentResult(
                status=series.status,
                dataset_id=DRYAD_DATASET_ID, tool_name=tool, facts=facts,
                data=series.model_dump(mode="json"), evidence_refs=evidence,
                limitations=series.limitations,
            )
        if tool == "public.report.query":
            dataset_id = PHMSA_DATASET_ID if "PHMSA" in text.upper() or "事故" in text else DRYAD_DATASET_ID
            report = self.report(principal, dataset_id)
            return PublicAgentResult(status="succeeded", dataset_id=dataset_id, tool_name=tool,
                                     facts=report.findings + report.quality_findings, data=report.model_dump(mode="json"),
                                     evidence_refs=report.evidence_refs, limitations=report.unknowns)
        raise HTTPException(422, "公共数据工具不支持")


def gas_public_data_router(service: GasPublicDataService | None = None) -> APIRouter:
    public = service or GasPublicDataService()
    router = APIRouter(prefix="/public-data", tags=["gas-public-data"])

    def principal(request: Request) -> Principal:
        value = resolve_principal(request)
        public._authorize(value)
        return value

    security = {"openapi_extra": {"security": [{"WaterToken": []}]}, "responses": COMMON_ERRORS}

    @router.get("/catalog", response_model=PublicCatalogResponse, **security)
    def catalog(request: Request):
        return public.catalog(principal(request))

    @router.get("/phmsa/quality", response_model=PhmsaQualityResponse, **security)
    def phmsa_quality(request: Request):
        return public.phmsa_quality(principal(request))

    @router.get("/phmsa/incidents", response_model=PhmsaIncidentPage, **security)
    def phmsa_incidents(request: Request, category: PhmsaCategory | None = None,
                        year_from: int | None = Query(default=None, ge=1900, le=2100),
                        year_to: int | None = Query(default=None, ge=1900, le=2100),
                        state: str | None = Query(default=None, min_length=2, max_length=2),
                        limit: int = Query(default=100, ge=1, le=100), offset: int = Query(default=0, ge=0)):
        return public.phmsa_incidents(principal(request), category=category, year_from=year_from,
                                      year_to=year_to, state=state, limit=limit, offset=offset)

    @router.get("/phmsa/analytics", response_model=PhmsaAnalyticsResponse, **security)
    def phmsa_analytics(request: Request, category: PhmsaCategory | None = None,
                        year_from: int | None = Query(default=None, ge=1900, le=2100),
                        year_to: int | None = Query(default=None, ge=1900, le=2100),
                        state: str | None = Query(default=None, min_length=2, max_length=2)):
        return public.phmsa_analytics(
            principal(request), category=category, year_from=year_from,
            year_to=year_to, state=state,
        )

    @router.get("/phmsa/similar", response_model=PhmsaSimilarResponse, **security)
    def phmsa_similar(request: Request,
                      query: str = Query(min_length=2, max_length=200),
                      category: PhmsaCategory | None = None,
                      year_from: int | None = Query(default=None, ge=1900, le=2100),
                      year_to: int | None = Query(default=None, ge=1900, le=2100),
                      state: str | None = Query(default=None, min_length=2, max_length=2),
                      limit: int = Query(default=20, ge=1, le=50)):
        return public.phmsa_similar(
            principal(request), query, category=category, year_from=year_from,
            year_to=year_to, state=state, limit=limit,
        )

    @router.get("/dryad/quality", response_model=DryadQualityResponse, **security)
    def dryad_quality(request: Request):
        return public.dryad_quality(principal(request))

    @router.get("/dryad/experiments", response_model=DryadQualityResponse, **security)
    def dryad_experiments(request: Request):
        return public.dryad_quality(principal(request))

    @router.get("/dryad/experiments/{experiment_id}", response_model=DryadExperimentSummary, **security)
    def dryad_experiment(experiment_id: str, request: Request):
        return public.dryad_experiment(principal(request), experiment_id)

    @router.get("/dryad/experiments/{experiment_id}/series", response_model=DryadExperimentSeries, **security)
    def dryad_series(experiment_id: str, request: Request,
                     offset: int = Query(default=0, ge=0, le=1_000_000),
                     limit: int = Query(default=200, ge=1, le=1000),
                     time_from: datetime | None = Query(default=None),
                     time_to: datetime | None = Query(default=None)):
        return public.dryad_series(
            principal(request), experiment_id, offset=offset, limit=limit,
            time_from=time_from, time_to=time_to,
        )

    @router.get("/reports/{dataset_id}", response_model=PublicEvidenceReport, **security)
    def report(dataset_id: str, request: Request):
        return public.report(principal(request), dataset_id)

    router.include_router(gaslib_router(public.gaslib_service))
    return router


__all__ = [
    "DRYAD_DATASET_ID", "PHMSA_DATASET_ID", "PUBLIC_CORPUS_ID", "GasPublicDataService",
    "PublicCatalogResponse", "PublicEvidenceReport", "PhmsaIncidentPage", "PhmsaQualityResponse",
    "PhmsaAnalyticsResponse", "PhmsaSimilarResponse", "PhmsaCount", "PhmsaYearCount",
    "PhmsaSimilarItem", "DryadExperimentConditions", "DryadExperimentSummary", "DryadQualityResponse",
    "DryadExperimentSeries", "DryadSeriesPoint", "gas_public_data_router",
]
