# 三源研究数据库

在 `engineering` 下运行。输入根目录包含 FUSION-01、02、02A、03 的原目录结构。

```powershell
python -m src.gas_application.fusion_cli --db outputs/fusion/fusion.sqlite3 build --inputs $env:GAS_FUSION_INPUT_ROOT --model $env:SCHUTTERWALD_MODEL_FILE
python -m src.gas_application.fusion_cli --db outputs/fusion/fusion.sqlite3 audit
python -m src.gas_application.fusion_cli --db outputs/fusion/fusion.sqlite3 cohort MAIN
```

`GAS_FUSION_DB` 可配置冻结融合库路径。内部调用使用 `FusionRepository`。数据库按只读事务查询，成员分页最多 200 条。`audit` 检查 SQLite 完整性、外键和稳定逻辑哈希。构建发布目标应位于专用、可写的运行目录。发布前校验临时库，发布失败时原库继续可读。

历史结果保留美国 PHMSA 年度报告的来源、分母和观察范围。事故证据按 NTSB 主题查询。情景校验返回待确认草案，不写入冻结库。模型计算继续使用 Schutterwald 原执行接口。供内部研究调用，未开放 HTTP 路由。

## 研究情景服务

`src.gas_application.fusion_service.FusionResearchService` 接收已配置的 `FusionRepository`。可信调用方应沿用现有 Schutterwald 研究数据只读授权，并从已授权会话取得操作者标识及草案确认记录。服务保持为内网调用边界。

```python
from src.gas_application.fusion_service import FusionResearchService, ScenarioConfirmation
from src.gas_application.fusion_store import FusionRepository

research = FusionResearchService(FusionRepository())
context = research.query(pipe=selected_model_pipe)
model = context["model"]
draft = research.prepare(
    cohort=selected_cohort,
    pipe=selected_model_pipe,
    model_version=model["source"]["version"],
    fusion_snapshot_sha256=model["fusion_snapshot_sha256"],
    mode="steady_hydraulics",
    history=True,
    cases=True,
)
# 可信调用方展示草案，并在收到对该草案哈希的人工确认后继续。
confirmation = ScenarioConfirmation(True, confirmed_draft_sha256, actor_id, confirmation_ref)
result = research.execute(draft, confirmation)
```

类别查询通过 `query(cohort=..., offset=..., limit=...)` 返回分页成员和按统计主键索引的历史引用。`topic(topic_id)` 查询 NTSB 主题证据。水力使用 `SCHUTTERWALD_SOLVER_PYTHON` 配置的独立环境。执行结果为可序列化的运行记录，可存入可信调用方的独立存储。`compare_completed(first, second)` 接收同基准的已确认、已完成记录。恢复阶段验证原始模型字节、状态输入及拓扑，并复用同一有效基准计算。三阶段表述模型状态，阶段序号没有时间单位。
