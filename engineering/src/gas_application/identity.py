"""Runtime build identity shared by the API, the frontend bundle and release checks.

Source commit/tree are injected by the launcher (``WPN_SOURCE_COMMIT`` /
``WPN_SOURCE_TREE``) and otherwise stay ``None`` so a stale or unregistered
deployment is visible instead of guessed. The contract digest is always
recomputed from the committed OpenAPI document, which lets the frontend detect
a bundle built against a different contract than the running API.
"""
from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict

from .model_provider import MODEL_ID

CONTRACT_RELATIVE_PATH = Path("04_实施方案/02_接口与数据/openapi/waterpipnet-platform.openapi.json")
CONTRACT_FILE = Path(__file__).resolve().parents[2] / CONTRACT_RELATIVE_PATH
ModelStatus = Literal["unavailable", "starting", "ready"]
_SHA1 = re.compile(r"^[0-9a-f]{40}$")


class GasRuntimeIdentity(BaseModel):
    model_config = ConfigDict(extra="forbid")

    service: Literal["gas-synthetic"] = "gas-synthetic"
    data_mode: Literal["synthetic"] = "synthetic"
    source_commit: str | None = None
    source_tree: str | None = None
    contract_sha256: str | None = None
    contract_path: str = CONTRACT_RELATIVE_PATH.as_posix()
    model_id: str
    model_status: ModelStatus


def _revision(name: str) -> str | None:
    value = os.getenv(name, "").strip().lower()
    return value if _SHA1.fullmatch(value) else None


def contract_sha256() -> str | None:
    try:
        return hashlib.sha256(CONTRACT_FILE.read_bytes()).hexdigest()
    except OSError:
        return None


def runtime_identity(model_status: ModelStatus) -> GasRuntimeIdentity:
    return GasRuntimeIdentity(
        source_commit=_revision("WPN_SOURCE_COMMIT"),
        source_tree=_revision("WPN_SOURCE_TREE"),
        contract_sha256=contract_sha256(),
        model_id=os.getenv("GAS_AGENT_MODEL_ID", MODEL_ID) or MODEL_ID,
        model_status=model_status,
    )
