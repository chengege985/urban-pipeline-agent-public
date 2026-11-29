"""Loopback adapter for the frozen fusion research workflow."""
from collections import OrderedDict
from contextlib import contextmanager
import os
import sqlite3
from threading import Lock
from time import monotonic
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from src.platform.authz import LOCAL_RUNTIME_MODES, LOOPBACK_BIND_HOSTS, resolve_principal
from . import schutterwald
from .fusion_service import ACTION, FusionResearchService, ScenarioConfirmation, compare_completed
from .fusion_store import FusionRepository


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pipe: str = Field(pattern=r"^p-\d{1,10}$")
    cohort: Literal["MAIN", "SERVICE", "MAIN_PE"]
    action: str = ACTION
    mode: Literal["topology", "steady_hydraulics"]
    model_version: str = Field(max_length=100)
    fusion_snapshot_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class ConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    draft_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    draft_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    confirmed: StrictBool


class CompareRequest(BaseModel):
    first: str = Field(pattern=r"^[a-f0-9]{64}$")
    second: str = Field(pattern=r"^[a-f0-9]{64}$")


def response(data):
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


@contextmanager
def service_errors():
    try:
        yield
    except KeyError:
        raise HTTPException(404, "融合对象不存在") from None
    except (OSError, sqlite3.Error):
        raise HTTPException(503, "冻结融合库或研究模型暂不可用") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


def fusion_router(authorize_read):
    router = APIRouter(prefix="/fusion")
    drafts = OrderedDict()
    runs = OrderedDict()
    lock = Lock()

    def actor(request):
        peer = request.client.host if request.client else None
        proxy = any(name in {"forwarded", "via", "x-real-ip"} or name.startswith("x-forwarded-") for name in request.headers)
        if (os.getenv("WATER_RUNTIME_MODE", "").strip().lower() not in LOCAL_RUNTIME_MODES
                or os.getenv("WATER_BIND_HOST", "").strip().lower() not in LOOPBACK_BIND_HOSTS
                or peer not in LOOPBACK_BIND_HOSTS | {"testclient"} or proxy):
            raise HTTPException(403, "融合研究接口仅在本地回环模式开放")
        authorize_read(request, schutterwald.ID)
        authorize_read(request, "merrimack_2018")
        return resolve_principal(request).actor_id

    @router.get("/overview")
    def overview(request: Request):
        actor(request)
        with service_errors():
            repo = FusionRepository()
            stable = repo.audit()
            data = repo.overview()
            if stable != data["stable_sha256"]:
                raise ValueError("融合快照已变化，请刷新")
            return response(data)

    @router.get("/asset/{pipe}")
    def asset(request: Request, pipe: str):
        actor(request)
        with service_errors():
            return response(FusionResearchService(FusionRepository()).query(pipe=pipe))

    @router.get("/cohort/{cohort}")
    def cohort_query(request: Request, cohort: Literal["MAIN", "SERVICE", "MAIN_PE"],
                     offset: int = Query(0, ge=0, le=2147483647), limit: int = Query(50, ge=1, le=200)):
        actor(request)
        with service_errors():
            return response(FusionResearchService(FusionRepository()).query(cohort=cohort, offset=offset, limit=limit))

    @router.get("/topic/{topic_id}")
    def topic(request: Request, topic_id: str):
        actor(request)
        with service_errors():
            return response(FusionResearchService(FusionRepository()).topic(topic_id))

    @router.post("/draft")
    def prepare(request: Request, body: DraftRequest):
        owner = actor(request)
        with service_errors():
            draft = FusionResearchService(FusionRepository()).prepare(**body.model_dump(), history=True, cases=True)
            draft_id = uuid4().hex
            with lock:
                drafts[owner, draft_id] = (monotonic() + 900, draft)
                if len(drafts) > 64:
                    drafts.popitem(last=False)
            return response({"draft_id": draft_id, "draft_sha256": draft.input_sha256, "draft": vars(draft),
                             "expires_in_seconds": 900})

    @router.post("/run")
    def run(request: Request, body: ConfirmRequest):
        owner = actor(request)
        with service_errors():
            with lock:
                record = drafts.get((owner, body.draft_id))
                if record is None or record[0] <= monotonic():
                    raise ValueError("草案已过期、已使用或不可访问，请重新生成")
                draft = record[1]
                if not body.confirmed or body.draft_sha256 != draft.input_sha256:
                    raise ValueError("请明确确认当前草案")
                del drafts[owner, body.draft_id]
            confirmed = ScenarioConfirmation(True, body.draft_sha256, owner, body.draft_id)
            result = FusionResearchService(FusionRepository()).execute(draft, confirmed)
            with lock:
                runs[owner, result["result_sha256"]] = result
                if len(runs) > 24:
                    runs.popitem(last=False)
            return response(result)

    @router.post("/compare")
    def compare(request: Request, body: CompareRequest):
        owner = actor(request)
        with service_errors():
            if body.first == body.second:
                raise ValueError("请选择两条已完成的研究记录")
            with lock:
                first, second = runs[owner, body.first], runs[owner, body.second]
            return response(compare_completed(first, second))

    return router
