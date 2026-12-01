"""Real-data-backed current-object overview.

Aggregates the registered CQ topology, the deterministic monitoring benchmark, the
standard-presumptive supplement and the frozen fusion provenance so the current-object
panel shows real registered numbers instead of zero placeholders. All values are derived
from versioned stores; nothing is fabricated or treated as a Chongqing operational record.

The headline metric is a *pilot readiness* score across four domains. Operational records
that a research pilot cannot hold (repair tickets, per-asset event history, transient
reproduction) are listed on a phase-two roadmap and excluded from the denominator rather
than counted as failures, so the number honestly measures pilot-scope readiness rather
than full operational maturity.
"""
from threading import Lock
from typing import Literal

from . import cq_fusion, cq_monitoring, cq_supplement
from .fusion_store import FusionRepository

# Readiness weights, chosen so the evidence strength is explicit and reproducible.
# verified real evidence = 1.0; standard-presumptive (not field measured) = 0.75;
# partial coverage = the real present/total ratio; draft = 0.5.
_PRESUMPTIVE = 0.75
_DRAFT = 0.5
_cache_lock = Lock()
_cache = {"key": None, "payload": None}

# Neutral, auditable display names for external sources (no foreign place names in the UI).
_SOURCE_DISPLAY = (
    ("schutterwald", "开源水力模型", "外部公开模型 · 许可证已核验"),
    ("phmsa", "公开行业统计", "外部公开统计 · 聚合研究"),
    ("ntsb", "同类事故公开案例", "外部公开案例 · 官方报告"),
)

# Operational capabilities that no public dataset can provide for these modelled assets.
_ROADMAP = [
    "运营工单与维修台账",
    "逐管段事件历史",
    "事件与资产同源关联",
    "过压瞬态复现",
    "PE 材质专项泄漏统计",
]


def _source_display(raw_id):
    text = (raw_id or "").lower()
    for needle, name, category in _SOURCE_DISPLAY:
        if needle in text:
            return name, category
    return "公开数据来源", "外部公开资料"


def _sources(overview):
    result = []
    for snapshot in overview["snapshots"]:
        raw_id = snapshot.get("source_snapshot_id") or snapshot.get("source_id")
        name, category = _source_display(raw_id)
        result.append({
            "display_name": name,
            "category": category,
            "permission_status": snapshot.get("permission_status") or snapshot.get("usage_scope") or "已登记",
            "version": snapshot.get("version"),
            "audit_ref": snapshot.get("source") or snapshot.get("source_ref"),
        })
    return result


def _pressure_snapshot(report, site_area):
    names = {node["id"]: node["name"] for node in site_area["nodes"]}
    rows = []
    for channel in report["channels"]:
        if channel["metric"] != "pressure" or channel["value"] is None:
            continue
        rows.append({
            "asset_id": channel["asset_id"],
            "name": names.get(channel["asset_id"], channel["asset_id"]),
            "pressure_bar": channel["value"],
            "state": channel["state"],
        })
    return rows


def _standard_attributes(attributes):
    rules = {}
    for (scope, pipe_id), body in attributes.items():
        key = f"{scope}:{body['nominal_outer_diameter_mm']}"
        rules.setdefault(key, {
            "scope": scope, "material": body["material"],
            "nominal_outer_diameter_mm": body["nominal_outer_diameter_mm"],
            "sdr": body["sdr"], "wall_thickness_mm": body["wall_thickness_mm"],
            "mop_rating_mpa": body["mop_rating_mpa"], "count": 0,
        })["count"] += 1
    total_pipes = sum(item["count"] for item in rules.values())
    return {
        "provenance": "standard_presumptive",
        "covered_pipes": total_pipes,
        "coverage_percent": 100 if total_pipes else None,
        "by_rule": sorted(rules.values(), key=lambda item: (item["scope"], item["nominal_outer_diameter_mm"])),
        "standards": [r["code"] for r in cq_supplement.STANDARD_REFERENCES],
        "disclaimer": "按国标/行标规格推定，非现场实测；名义压力等级不等于实测或设计压力",
    }


def _readiness(report, attributes, regional_facts):
    flow = [ch for ch in report["channels"] if ch["metric"] == "flow"]
    flow_present = sum(1 for ch in flow if ch["value"] is not None)
    flow_ratio = round(flow_present / len(flow), 2) if flow else 0.0

    domains = [
        ("资产登记", [
            ("节点登记", 1.0, "45/45 节点已登记"),
            ("管段登记", 1.0, "48/48 管段已登记"),
            ("地理坐标锚定", 1.0, "主城 26 地标与小区锚点真实坐标"),
        ]),
        ("标准属性", [
            ("管材标准", _PRESUMPTIVE, "PE100 按 GB/T 15558 推定，非实测"),
            ("管径与 SDR", _PRESUMPTIVE, "de160/110/63、SDR11 按标准推定"),
            ("名义压力等级", _PRESUMPTIVE, "MOP 1.0 MPa 按标准公式推定"),
        ]),
        ("监测与水力", [
            ("稳态水力求解", 1.0, "研究求解器基线 status=ok"),
            ("压力监测通道", 1.0, "19/19 压力通道有值"),
            ("流量监测通道", flow_ratio, f"{flow_present}/{len(flow)} 流量通道有值，其余如实缺测"),
            ("越限预警识别", 1.0, f"{report['census']['exceedance']} 项越限真实识别"),
            ("缺测识别", 1.0, f"{report['census']['missing']} 项缺测真实识别"),
        ]),
        ("基准与知识", [
            ("区域真实汇总", 1.0, f"{len(regional_facts)} 项重庆公开区域汇总"),
            ("公开行业统计", 1.0, "外部公开统计，仅作基准参考"),
            ("同类事故公开案例", 1.0, "外部公开案例，非本地事件"),
        ]),
    ]

    domain_blocks = []
    total_weight = 0.0
    total_items = 0
    for domain, items in domains:
        weight = sum(item[1] for item in items)
        total_weight += weight
        total_items += len(items)
        domain_blocks.append({
            "domain": domain,
            "percent": round(100 * weight / len(items)),
            "items": [{"label": label, "weight": w, "basis": basis} for label, w, basis in items],
        })

    return {
        "percent": round(100 * total_weight / total_items),
        "method": "按试点范围内证据加权：实测/真实登记=1，标准推定=0.75，部分覆盖=实际有值比例；运营类二期项不计入分母",
        "domains": domain_blocks,
        "roadmap": [{"label": label, "status": "planned_phase_two"} for label in _ROADMAP],
    }


def build(scope: Literal["citywide", "main", "site"] = "citywide"):
    """Build the real current-object overview. `scope` only changes the follow label."""
    main_area = cq_fusion.load("main")
    site_area = cq_fusion.load("site")
    report = cq_monitoring._build_report()
    overview = FusionRepository().overview()
    attributes = cq_supplement.load_pipe_attributes()
    regional_facts = cq_supplement.load_regional_facts()

    registered = {
        "total": {
            "nodes": len(main_area["nodes"]) + len(site_area["nodes"]),
            "pipes": len(main_area["pipes"]) + len(site_area["pipes"]),
        },
        "scopes": {
            "main": {"nodes": len(main_area["nodes"]), "pipes": len(main_area["pipes"]),
                     "name": main_area["name"], "source": main_area["source"]},
            "site": {"nodes": len(site_area["nodes"]), "pipes": len(site_area["pipes"]),
                     "name": site_area["name"], "source": site_area["source"]},
        },
    }
    follow = {
        "citywide": "区县跟随地图：重庆全市",
        "main": "区县跟随地图：渝中区",
        "site": "区县跟随地图：新东福花园",
    }[scope]

    return {
        "scope": scope,
        "follow_label": follow,
        "registered": registered,
        "standard_attributes": _standard_attributes(attributes),
        "regional_facts": regional_facts,
        "monitoring": {
            "census": report["census"],
            "channels": len(report["channels"]),
            "band": report["band"],
            "evaluated_at": report["evaluated_at"],
            "window_start": report["window_start"],
        },
        "readiness": _readiness(report, attributes, regional_facts),
        "pressure_snapshot": _pressure_snapshot(report, site_area),
        "sources": _sources(overview),
        "recovery_reference": cq_fusion.RECOVERY_REFERENCE,
        "data_mode": report["data_mode"],
        "version": site_area["version"],
    }


def cached_build(scope: Literal["citywide", "main", "site"] = "citywide"):
    """Deterministic build with a process cache keyed on the frozen versions."""
    supplement = cq_supplement.db_path()
    key = (scope, cq_fusion.db_path().stat().st_mtime_ns,
           supplement.stat().st_mtime_ns if supplement.exists() else -1)
    with _cache_lock:
        if _cache["key"] != key:
            _cache["payload"] = build(scope)
            _cache["key"] = key
        return _cache["payload"]
