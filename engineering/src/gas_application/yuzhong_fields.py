"""Map published research attributes to the project's gas indicator inputs."""

PILOT = {
    "district_id": "500103",
    "name": "渝中区",
    "role": "local_demo_entry",
    "model_geography": "德国 Schutterwald",
    "model_coordinate_system": "source_model_coordinates",
    "local_asset_mapping_status": "unavailable",
}

# Identifiers and names from 健康度智评指标数据备注需补充0924.xlsx, sheet 燃气.
MISSING_INPUTS = (
    ("G01", "服役年限/设计寿命比", "投用或建设日期、经确认的材质设计寿命"),
    ("G03", "阴极保护/防腐", "同管段有效阴保或防腐检测记录"),
    ("G04", "压力等级", "管段设计压力、经确认的管线等级；模型入口设定另列"),
    ("G05", "燃气浓度/泄漏报警", "测点与管段绑定、带时刻和单位的浓度或报警记录"),
    ("G06", "压力流量异常", "同测点观测、可比较的运行基线及阈值；模型求解值另列"),
    ("G07", "阀门井环境", "阀门井与管段关系及现场环境观测"),
    ("G08", "风险隐患点密度", "同网隐患点、位置、发现与销号状态、统计期"),
    ("G10", "第三方施工/占压", "同网附近施工、占压记录及有效时期"),
    ("G11", "土壤腐蚀性", "对应管段位置、介质与土壤环境检测"),
    ("G12", "沉降/地质灾害", "对应地理位置、监测或灾害记录"),
    ("G13", "覆土及交通振动", "埋深、敷设方式和覆盖该管段的交通或振动观测"),
    ("G14", "巡检维护", "同管段巡检、检验及维护工单"),
    ("G15", "隔离关断能力", "阀门、控制关系及状态；单管段退出的模型可达性另列"),
)


def project_fields(query):
    asset = query["model"]["asset"]
    source = query["model"]["source"]
    material = asset["material_family"]
    references = query["historical_reference"]["statistics_by_id"]
    fields = [{"code": code, "label": label, "status": "unavailable", "value": None,
               "required_input": required} for code, label, required in MISSING_INPUTS]
    fields.append({"code": "G02", "label": "材质", "status": "mapped" if material else "unknown",
                   "value": material, "source_field": "material_family", "source_snapshot_id": source["source_snapshot_id"]})
    fields.append({"code": "G09", "label": "历史泄漏事件", "status": "reference_only" if references else "unavailable",
                   "value": None, "required_input": "同管段确认泄漏事件、有效长度和观察期间",
                   "stat_ids": list(references)})
    return {
        "contract": "gas-pilot-project-fields/1",
        "district_asset_id": None,
        "model_asset_id": asset["pipe_id"],
        "model_snapshot_id": source["source_snapshot_id"],
        "indicators": sorted(fields, key=lambda row: row["code"]),
        "health_score": {"status": "unavailable", "value": None,
                         "reason": "服役年限及管段设计压力等输入缺失，公开统计仅作为来源独立的研究参考。"},
    }
