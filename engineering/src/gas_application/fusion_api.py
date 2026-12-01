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

from src.platform.authz import LOCAL_RUNTIME_MODES, LOOPBACK_BIND_HOSTS, require_authenticated
from . import schutterwald
from .fusion_service import ACTION, FusionResearchService, ScenarioConfirmation, compare_completed
from .fusion_store import FusionRepository
from .yuzhong_fields import PILOT, project_fields
from .yuzhong_micro import micro_area
from . import cq_fusion

PILOT_CORPUS = "gas-yuzhong-research"
PILOT_PREFIX = "/research-pilot"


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


def fusion_router():
    router = APIRouter(prefix=PILOT_PREFIX)
    drafts = OrderedDict()
    runs = OrderedDict()
    lock = Lock()

    def actor(request):
        if os.getenv("GAS_YUZHONG_RESEARCH_PREVIEW") != "1":
            raise HTTPException(404, "渝中区研究试点未开启")
        peer = request.client.host if request.client else None
        proxy = any(name in {"forwarded", "via", "x-real-ip"} or name.startswith("x-forwarded-") for name in request.headers)
        if (os.getenv("WATER_RUNTIME_MODE", "").strip().lower() not in LOCAL_RUNTIME_MODES | {"controlled"}
                or os.getenv("WATER_BIND_HOST", "").strip().lower() not in LOOPBACK_BIND_HOSTS
                or peer not in LOOPBACK_BIND_HOSTS | {"testclient"} or proxy):
            raise HTTPException(403, "融合研究接口仅在本地回环模式开放")
        principal = require_authenticated(request)
        if principal.scope != "internal" or PILOT_CORPUS not in principal.corpora:
            raise HTTPException(403, "未获得公开研究试点访问权限")
        return principal.actor_id

    @router.get("/overview")
    def overview(request: Request):
        actor(request)
        with service_errors():
            repo = FusionRepository()
            stable = repo.audit()
            data = repo.overview()
            if stable != data["stable_sha256"]:
                raise ValueError("融合快照已变化，请刷新")
            return response({**data, "pilot": PILOT})

    @router.get("/model")
    def model(request: Request):
        actor(request)
        with service_errors():
            result = schutterwald.overview()
            boundaries = [{"node": str(row["junction"]), "pressure_bar": row["p_bar"], "basis": "model_gauge"}
                          for row in schutterwald.load_model()["ext_grid"].values() if row["in_service"]]
            return response({**result, "source_boundaries": boundaries})

    @router.get("/micro-area")
    def micro(request: Request):
        actor(request)
        with service_errors():
            return response(micro_area(FusionRepository()))

    @router.get("/cq/{scope}")
    def cq(request: Request, scope: Literal["main", "site"]):
        actor(request)
        with service_errors():
            return response(cq_fusion.load(scope))

    @router.get("/cq/{scope}/scenario")
    def cq_scenario(request: Request, scope: Literal["main", "site"], pipe: str,
                    a: float = Query(ge=0, le=168), b: float = Query(ge=0, le=168),
                    window: float = Query(gt=0, le=168), version: str = Query(pattern=r"^[a-f0-9]{64}$")):
        actor(request)
        with service_errors():
            area = cq_fusion.load(scope)
            if area["version"] != version:
                raise ValueError("试点数据版本变化，请刷新后重试")
            return response(cq_fusion.scenario(area, pipe, a, b, window))

    @router.get("/cq/{scope}/inspect")
    def cq_inspect(request: Request, scope: Literal["main", "site"], asset: str,
                   task: Literal["asset", "quality", "evidence"], version: str = Query(pattern=r"^[a-f0-9]{64}$")):
        actor(request)
        with service_errors():
            area = cq_fusion.load(scope)
            if version != area["version"]:
                raise ValueError("试点数据版本变化，请刷新后重试")
            row = next((obj for obj in (*area["nodes"], *area["pipes"]) if obj["id"] == asset), None)
            if row is None and task == "asset":
                raise KeyError(asset)
            ref = area["references"].get((row or {}).get("category"))
            evidence = ref["knowledge"] if ref and task == "evidence" else []
            return response({"version": version, "task": task, "object": row, "risk": area["risk"] if task == "quality" else None,
                             "reference": evidence, "source_scope": "illustrative", "scope": scope})

    @router.get("/cq/{scope}/research-baseline")
    def cq_baseline(request: Request, scope: Literal["main", "site"], pipe: str):
        actor(request)
        with service_errors():
            area = cq_fusion.load(scope)
            segment = next((row for row in area["pipes"] if row["id"] == pipe), None)
            if segment is None:
                raise KeyError(pipe)
            ref = area["references"][segment["category"]]
            if ref["source"]["model_file_sha256"] != schutterwald.SHA:
                raise ValueError("独立研究模型与资料版本不一致")
            from .yuzhong_micro import _baseline
            result, digest = _baseline(schutterwald.VERSION, os.getenv("SCHUTTERWALD_SOLVER_PYTHON"))
            source_pipe = ref["record_id"]
            return response({"version": area["version"], "asset_id": pipe, "kind": "model_calculation",
                             "status": result["status"], "observed_at": None, "source": ref["source"],
                             "record_id": source_pipe, "result_sha256": digest,
                             "flow_kg_s": result.get("mass_flow_kg_s", {}).get(source_pipe),
                             "inlet_bar": result.get("pressure_bar", {}).get(str(ref["original"]["from_junction"])),
                             "outlet_bar": result.get("pressure_bar", {}).get(str(ref["original"]["to_junction"]))})

    @router.get("/cq/{scope}/monitoring")
    def cq_monitoring_endpoint(request: Request, scope: Literal["main", "site"]):
        actor(request)
        with service_errors():
            from . import cq_monitoring
            return response(cq_monitoring.build_monitoring(cq_fusion.load(scope)))

    @router.get("/current-object")
    def current_object_endpoint(request: Request, scope: Literal["citywide", "main", "site"] = "citywide"):
        actor(request)
        with service_errors():
            from .current_object import cached_build
            return response(cached_build(scope))

    @router.get("/asset/{pipe}")
    def asset(request: Request, pipe: str):
        actor(request)
        with service_errors():
            asset = FusionResearchService(FusionRepository()).query(pipe=pipe)
            return response({**asset, "project_fields": project_fields(asset)})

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
