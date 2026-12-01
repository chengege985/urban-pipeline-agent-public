"""Local CQ topology and category references, built from separate source identities."""
import argparse
from contextlib import closing
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile

from .fusion_store import FusionRepository
from .network import _walk
from .yuzhong_fields import MISSING_INPUTS

ENGINEERING = Path(__file__).resolve().parents[2]
TOPOLOGY = ENGINEERING / "configs/cq_topology.json"
SAMPLES = {"MAIN": "p-1714", "SERVICE": "p-1869"}
SIZES = {"main": (26, 29), "site": (19, 19)}
RECOVERY_REFERENCE = {
    "record_id": "GT-250065:A.2:2024", "year": 2024, "kind": "historical_reference",
    "scope": "荷兰燃气基础设施非计划中断汇总",
    "duration_hms": "05:07:43", "affected_customer_records": 20064, "customer_minutes": 6173959,
    "source": "https://www.netbeheernederland.nl/sites/default/files/2025-04/03.03._betrouwbaarheid_van_gasdistributienetten_in_nederland_-_rapportbladen_2024.pdf#page=3",
}
# Same-caliber national statistics for the German research model (reference date 2022-05-15).
# Two official Destatis programs are used; each input keeps its own provenance. The output is a
# category-level statistical estimate for model buildings, never an actual resident count.
POPULATION_INPUTS = {
    "reference_date": "2022-05-15",
    "residential_buildings_million": 20.0,
    "dwellings_million": 43.11,
    "private_households_thousand": 41126,
    "household_members_thousand": 82739,
    "sources": [
        {
            "program": "Zensus 2022 Gebäude- und Wohnungszählung",
            "fields": ["residential_buildings_million", "dwellings_million"],
            "url": "https://www.destatis.de/DE/Presse/Pressemitteilungen/Zensus2022-Pressemitteilungen/PM_zenus2022_45.html",
        },
        {
            "program": "Mikrozensus 2022 (auf Zensus 2022 revidiert)",
            "fields": ["private_households_thousand", "household_members_thousand"],
            "url": "https://www.destatis.de/DE/Themen/Gesellschaft-Umwelt/Bevoelkerung/Haushalte-Familien/Tabellen/1-1-privathaushalte-haushaltsmitglieder.html",
        },
    ],
}
SITE_BUILDING_COUNT = 12


def population_estimate(model_buildings):
    """Build a traceable household/resident estimate for model residential buildings."""
    dwellings_per_building = (
        POPULATION_INPUTS["dwellings_million"] / POPULATION_INPUTS["residential_buildings_million"]
    )
    persons_per_household = (
        POPULATION_INPUTS["household_members_thousand"] / POPULATION_INPUTS["private_households_thousand"]
    )
    households = model_buildings * dwellings_per_building
    residents = households * persons_per_household
    return {
        "status": "estimated",
        "identity": "statistical_estimate",
        "reference_date": POPULATION_INPUTS["reference_date"],
        "model_residential_buildings": model_buildings,
        "derived_rates": {
            "dwellings_per_residential_building": dwellings_per_building,
            "persons_per_private_household": persons_per_household,
            "residents_per_residential_building": residents / model_buildings,
        },
        "estimated_households": households,
        "estimated_households_rounded": round(households),
        "estimated_residents": residents,
        "estimated_residents_rounded": round(residents),
        "assumptions": [
            "每个模型建筑节点对应一栋带住宅建筑，并套用德国全国平均公寓/建筑比",
            "一套公寓对应一个私人家庭，家庭规模套用 Mikrozensus 2022 全国均值",
            "未考虑空置率、机构性人口与本地差异，结果为类别级统计估算而非实测或精确停气人数",
        ],
        "sources": POPULATION_INPUTS["sources"],
    }
FIELD_MAPPING = [
    ["地图和目录", "对象 ID、类型、起终点", "节点/管段", "示意像素", "必需", "原型拓扑", "按层级保留原 ID", "已导入", "GET /cq/{scope}"],
    ["资产参数", "材质、内外径、样本长度、粗糙度", "管段", "mm/m", "增强", "冻结研究模型", "仅按类别整行引用", "待运营关联", "GET /cq/{scope}"],
    ["风险", "G02 材质、G09 历史泄漏", "设施类别", "记录/年", "增强", "冻结模型及年度统计", "独立历史统计", "评分 partial", "GET /cq/{scope}"],
    ["监测", "时间、压力、质量流量、质量标志", "测点", "bar(g)/kg/s", "运营门禁", "独立研究基准", "工况无观测时间及报警", "独立模型可计算", "GET /cq/{scope}/research-baseline"],
    ["影响", "模型供给边界、断开管段、恢复假设", "情景", "h", "必需", "原型和用户输入", "独立层级可达性、共同窗口比较", "已接入", "GET /cq/{scope}/scenario"],
    ["恢复参考", "历史中断时长、受影响客户次数、客户分钟", "历史汇总", "时:分:秒/客户分钟", "增强", "GT-250065 表 A.2", "仅提供历史参考", "已导入", "GET /cq/{scope}"],
    ["居民", "住宅建筑、家庭数和家庭人口", "统计口径", "栋/户/人", "估算门禁", "Zensus/Mikrozensus 2022", "仅小区住宅建筑类别估算", "小区已估算/主城不适用", "GET /cq/{scope}"],
    ["事故证据", "知识主题与原报告摘录索引", "设施类别", "—", "增强", "事故调查资料", "类别主题关系", "部分覆盖", "GET /cq/{scope}"],
]


def db_path():
    return Path(os.getenv("GAS_CQ_DB", str(ENGINEERING / "outputs/fusion/cq-v1.sqlite3"))).resolve()


def json_text(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def reached(nodes, pipes, source, excluded=None):
    adjacency = {node["id"]: [] for node in nodes}
    for pipe in pipes:
        if pipe["id"] != excluded:
            a, b = pipe["a"], pipe["b"]
            adjacency[a].append((b, pipe["id"]))
            adjacency[b].append((a, pipe["id"]))
    return set(_walk(adjacency, [source]))


def build(destination, repo, samples=SAMPLES):
    topology = json.loads(TOPOLOGY.read_text(encoding="utf-8"))
    snapshot = repo.audit()
    references = {}
    for category, token in samples.items():
        record = repo.asset(token)
        asset = record["asset"]
        if asset["facility_type"] != category:
            raise ValueError("研究样本与设施类别不一致")
        cohort = repo.cohort(category)
        references[category] = {
            "match": "category_reference", "record_id": token, "source": record["source"],
            "original": asset["raw_attributes"],
            "parameters": {k: asset.get(k) for k in
                           ("material_family", "inner_diameter_mm", "outer_diameter_mm", "length_m")},
            "history": cohort["history"], "knowledge": cohort["knowledge"],
        }
    if repo.audit() != snapshot:
        raise ValueError("导入期间来源快照变化")
    version = sha256(json_text({"schema": 1, "topology": topology, "fusion": snapshot,
                                "samples": samples, "references": references, "recovery": RECOVERY_REFERENCE}).encode()).hexdigest()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as pending:
        temp = Path(pending.name)
    try:
        with closing(sqlite3.connect(temp)) as db, db:
            db.executescript("""
                PRAGMA foreign_keys=ON;
                CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE reference (category TEXT PRIMARY KEY, body TEXT NOT NULL);
                CREATE TABLE scope (id TEXT PRIMARY KEY, body TEXT NOT NULL);
                CREATE TABLE node (scope TEXT REFERENCES scope(id), id TEXT, body TEXT NOT NULL,
                                   PRIMARY KEY(scope,id));
                CREATE TABLE pipe (scope TEXT REFERENCES scope(id), id TEXT, a TEXT, b TEXT,
                                   category TEXT REFERENCES reference(category), body TEXT NOT NULL,
                                   PRIMARY KEY(scope,id), FOREIGN KEY(scope,a) REFERENCES node(scope,id),
                                   FOREIGN KEY(scope,b) REFERENCES node(scope,id), CHECK(a<>b));
            """)
            db.executemany("INSERT INTO meta VALUES (?,?)",
                           {"version": version, "prototype": topology["prototype_sha256"], "fusion": snapshot,
                            "recovery": json_text(RECOVERY_REFERENCE)}.items())
            db.executemany("INSERT INTO reference VALUES (?,?)",
                           ((key, json_text(value)) for key, value in references.items()))
            for key, graph in topology["scopes"].items():
                nodes, pipes = graph["nodes"], graph["pipes"]
                if (len(nodes), len(pipes)) != SIZES[key] or len(reached(nodes, pipes, graph["source"])) != len(nodes):
                    raise ValueError("示意拓扑与原型规模或连通性不符")
                scope = {k: v for k, v in graph.items() if k not in {"nodes", "pipes"}}
                db.execute("INSERT INTO scope VALUES (?,?)", (key, json_text(scope)))
                db.executemany("INSERT INTO node VALUES (?,?,?)",
                               ((key, n["id"], json_text(n)) for n in nodes))
                db.executemany("INSERT INTO pipe VALUES (?,?,?,?,?,?)", (
                    (key, p["id"], p["a"], p["b"], "SERVICE" if p["kind"] == "建筑接入支线" else "MAIN",
                     json_text(p)) for p in pipes))
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("试点数据库外键无效")
        temp.replace(destination)
    finally:
        temp.unlink(missing_ok=True)
    return version


def load(scope):
    with closing(sqlite3.connect(db_path().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        meta = dict(db.execute("SELECT key,value FROM meta"))
        selected = db.execute("SELECT body FROM scope WHERE id=?", (scope,)).fetchone()
        if selected is None:
            raise KeyError(scope)
        nodes = [json.loads(body) for body, in db.execute("SELECT body FROM node WHERE scope=? ORDER BY id", (scope,))]
        pipes = [{**json.loads(body), "category": category} for body, category in
                 db.execute("SELECT body,category FROM pipe WHERE scope=? ORDER BY id", (scope,))]
        refs = {key: json.loads(body) for key, body in db.execute("SELECT category,body FROM reference")}
    recovery = json.loads(meta.pop("recovery", "null"))
    if scope == "site":
        population = population_estimate(SITE_BUILDING_COUNT)
    else:
        population = {
            "status": "unavailable",
            "reason": "主城节点为区域节点而非住宅建筑，不按家庭/居民口径估算",
        }
    return {**json.loads(selected[0]), **meta, "scope": scope, "nodes": nodes, "pipes": pipes, "references": refs, "recovery": recovery,
            "geometry": "illustrative", "field_mapping": FIELD_MAPPING,
            "monitoring": {"status": "unavailable", "events": [], "missing": None},
            "risk": {"status": "partial", "scores": None, "missing": MISSING_INPUTS},
            "hydraulics": {"status": "unavailable", "reason": "示意拓扑缺少物理边界条件"},
            "population": population}


def scenario(area, pipe_id, hours_a, hours_b, window):
    if not all(math.isfinite(n) and 0 <= n <= 168 for n in (hours_a, hours_b, window)) or not 0 < window >= max(hours_a, hours_b):
        raise ValueError("恢复时间必须在同一正数评价窗口内，最大 168 小时")
    nodes, pipes, source = (area[k] for k in ("nodes", "pipes", "source"))
    if not any(p["id"] == pipe_id for p in pipes):
        raise KeyError(pipe_id)
    base = reached(nodes, pipes, source)
    lost = base - reached(nodes, pipes, source, pipe_id)
    targets = {node["id"] for node in nodes if node["kind"] == ("建筑节点" if area["scope"] == "site" else "区域节点")}
    total, affected = len(base & targets), len(lost & targets)
    retention = (total - affected) / total if total else None

    population = area.get("population") or {}
    if population.get("status") == "estimated":
        residents_per_building = population["derived_rates"]["residents_per_residential_building"]
        affected_residents = affected * residents_per_building
        residents_block = {
            "status": "estimated", "identity": "statistical_estimate",
            "affected_residential_buildings": affected,
            "affected_residents": affected_residents,
            "affected_residents_rounded": round(affected_residents),
            "total_estimated_residents": population["estimated_residents"],
            "assumptions": population["assumptions"], "sources": population["sources"],
        }
    else:
        affected_residents = None
        residents_block = None

    def alternative(duration):
        return {"duration": duration, "node_hours": len(lost) * duration, "target_hours": affected * duration,
                "resident_hours": affected_residents * duration if affected_residents is not None else None,
                "resilience": 1 - affected * duration / (total * window) if total else None,
                "curve": [[0, 1], [0, retention], [duration, retention], [duration, 1], [window, 1]]}

    return {"version": area["version"], "scope": area["scope"], "pipe": pipe_id, "lost": sorted(lost),
            "baseline": len(base), "affected": affected, "total": total, "retention": retention,
            "restored": len(reached(nodes, pipes, source)), "window": window,
            "a": alternative(hours_a), "b": alternative(hours_b), "hydraulics": None,
            "residents": residents_block}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--main-sample", default=SAMPLES["MAIN"])
    parser.add_argument("--service-sample", default=SAMPLES["SERVICE"])
    args = parser.parse_args()
    print(build(db_path(), FusionRepository(), {"MAIN": args.main_sample, "SERVICE": args.service_sample}))
