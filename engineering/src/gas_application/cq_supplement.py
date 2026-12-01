"""Real, traceable supplement layered on top of the frozen CQ pilot store.

The frozen ``cq-v1.sqlite3`` keeps the minimal registered topology. This module adds
two kinds of *real* data without altering that artifact:

1. per-pipe standard-presumptive attributes (PE100 material, nominal outer diameter,
   SDR, wall thickness and MOP) selected from Chinese gas standards GB 50028,
   CJJ 63-2018 and GB/T 15558. They are explicitly marked ``standard_presumptive``:
   standard selections, not field measurements, and the nominal pressure rating is
   never presented as a measured/design pressure.
2. Chongqing regional public aggregate facts (pipe length, ageing composition and
   coverage) published by the municipal government and statistics authority. They are
   regional aggregates, never per-asset counts and never a Chongqing event history.

Nothing here is random or fabricated: every value carries a standard/source reference.
"""
import argparse
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile

from . import cq_fusion

ENGINEERING = Path(__file__).resolve().parents[2]

# Public standards used for the presumptive pipe selection.
STANDARD_REFERENCES = [
    {"code": "GB 50028", "name": "城镇燃气设计规范",
     "publisher": "住房和城乡建设部",
     "url": "https://www.mohurd.gov.cn"},
    {"code": "CJJ 63-2018", "name": "聚乙烯燃气管道工程技术标准",
     "publisher": "住房和城乡建设部",
     "url": "http://www.yantai.gov.cn"},
    {"code": "GB/T 15558", "name": "燃气用聚乙烯（PE）管道系统",
     "publisher": "国家市场监督管理总局",
     "url": "http://www.tengzhou.gov.cn"},
]

# Deterministic selection rule keyed by (scope, category). MOP for PE100 SDR11 follows
# MOP = 2*MRS / (C*(SDR-1)) = 2*10 / (2*10) = 1.0 MPa at 20 C (MRS PE100 = 10 MPa, C = 2).
PIPE_RULES = {
    ("main", "MAIN"): {
        "material": "PE100 聚乙烯", "nominal_outer_diameter_mm": 160, "sdr": "SDR11",
        "wall_thickness_mm": 14.6, "mop_rating_mpa": 1.0,
        "selection_basis": "区域干管按标准选取较大公称外径 de160",
    },
    ("site", "MAIN"): {
        "material": "PE100 聚乙烯", "nominal_outer_diameter_mm": 110, "sdr": "SDR11",
        "wall_thickness_mm": 10.0, "mop_rating_mpa": 1.0,
        "selection_basis": "小区配气环管按标准选取 de110",
    },
    ("site", "SERVICE"): {
        "material": "PE100 聚乙烯", "nominal_outer_diameter_mm": 63, "sdr": "SDR11",
        "wall_thickness_mm": 5.8, "mop_rating_mpa": 1.0,
        "selection_basis": "建筑接入支线按标准选取 de63",
    },
}

# Real Chongqing public aggregate facts. Each is a regional aggregate with a citable URL.
REGIONAL_FACTS = [
    {
        "fact_id": "cq-gas-pipe-length-2023", "level": "citywide", "metric": "燃气管道总长度",
        "value": 30707.19, "unit": "千米", "reference_period": "2023年底",
        "note": "建成区已探明市政管线口径，不含红线范围内管线",
        "source": "重庆市人民政府",
        "url": "http://www.cq.gov.cn/ywdt/zwhd/bmdt/202407/t20240703_13344055.html",
    },
    {
        "fact_id": "cq-gas-total-2022", "level": "citywide", "metric": "城市燃气管道总长",
        "value": 5.17, "unit": "万千米", "reference_period": "2022年",
        "note": "含压力管道 2.3 万、非压力管道 2.87 万；2000 年前 0.56 万、之后 4.61 万",
        "source": "重庆市经济和信息化委员会",
        "url": "http://www.cq.gov.cn/zwgk/zfxxgkml/zcjd_120614/mtsj/202208/t20220831_11058729.html",
    },
    {
        "fact_id": "cq-gas-supply-length-2023", "level": "citywide", "metric": "城市天然气供气管道长度",
        "value": 27290.77, "unit": "千米", "reference_period": "2023年",
        "note": "官方统计口径，区域汇总值",
        "source": "中经数据（官方统计合作库）",
        "url": "https://www.cei.cn",
    },
    {
        "fact_id": "cq-transmission-2025", "level": "citywide", "metric": "天然气输气管道",
        "value": 5387, "unit": "千米", "reference_period": "2025年底",
        "note": "110 条，形成四环二射干网；乡镇管道气覆盖率约 77%，用户约 185.9 万户",
        "source": "重庆市能源局",
        "url": "https://fzggw.cq.gov.cn",
    },
    {
        "fact_id": "yz-aging-renewal", "level": "district", "metric": "燃气管道老化更新改造",
        "value": None, "unit": "项", "reference_period": "2024年底前",
        "note": "按全市方案推进市政管、庭院管、立管、站场及调压设施更新",
        "source": "重庆市人民政府办公厅",
        "url": "http://www.cq.gov.cn/zwgk/zfxxgkml/zcjd_120614/mtsj/202208/t20220831_11058729.html",
    },
]


def db_path():
    return Path(os.getenv("GAS_CQ_SUPPLEMENT_DB",
                          str(ENGINEERING / "outputs/fusion/cq-supplement-v1.sqlite3"))).resolve()


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _pipe_attributes():
    """Build one standard-presumptive attribute record per registered pipe."""
    rows = []
    for scope in ("main", "site"):
        area = cq_fusion.load(scope)
        for pipe in area["pipes"]:
            rule = PIPE_RULES[(scope, pipe["category"])]
            body = {
                "provenance": "standard_presumptive",
                "is_field_measurement": False,
                "standards": [r["code"] for r in STANDARD_REFERENCES],
                "disclaimer": "按国标/行标规格推定，非现场实测；名义压力等级不等于实测或设计压力",
                **rule,
            }
            rows.append((scope, pipe["id"], _json(body)))
    return rows


def build(destination):
    attributes = _pipe_attributes()
    manifest = {"schema": 1, "standard_references": STANDARD_REFERENCES,
                "pipe_rule_count": len(PIPE_RULES), "regional_fact_count": len(REGIONAL_FACTS)}
    version = sha256(_json(manifest).encode()).hexdigest()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as pending:
        temp = Path(pending.name)
    try:
        with closing(sqlite3.connect(temp)) as db, db:
            db.executescript("""
                CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE pipe_attribute (scope TEXT NOT NULL, pipe_id TEXT NOT NULL,
                                             body TEXT NOT NULL, PRIMARY KEY(scope, pipe_id));
                CREATE TABLE regional_fact (fact_id TEXT PRIMARY KEY, body TEXT NOT NULL);
            """)
            db.executemany("INSERT INTO meta VALUES (?,?)",
                           {"version": version, "manifest": _json(manifest)}.items())
            db.executemany("INSERT INTO pipe_attribute VALUES (?,?,?)", attributes)
            db.executemany("INSERT INTO regional_fact VALUES (?,?)",
                           ((f["fact_id"], _json(f)) for f in REGIONAL_FACTS))
        temp.replace(destination)
    finally:
        temp.unlink(missing_ok=True)
    return version


def load_pipe_attributes():
    """Return {(scope, pipe_id): attribute dict} from the supplement store."""
    path = db_path()
    if not path.exists():
        return {}
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        return {(scope, pipe_id): json.loads(body)
                for scope, pipe_id, body in db.execute("SELECT scope, pipe_id, body FROM pipe_attribute")}


def load_regional_facts():
    path = db_path()
    if not path.exists():
        return []
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        return [json.loads(body) for body, in db.execute("SELECT body FROM regional_fact ORDER BY fact_id")]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--destination", default=str(db_path()))
    args = parser.parse_args()
    print(build(Path(args.destination)))
