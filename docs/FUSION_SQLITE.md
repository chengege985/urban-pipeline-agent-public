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

## 本地三源工作区

使用 `python -m src.gas_application` 启动燃气后端，并显式设置 `WATER_RUNTIME_MODE=local`、`WATER_BIND_HOST=127.0.0.1`、`WATER_GAS_PORT`、`GAS_FUSION_DB` 和模型环境。沿用既有公开数据授权。本地匿名验收需要同时启用 `WATER_ALLOW_LOCAL_SYNTHETIC_ANONYMOUS` 和 `GAS_PUBLIC_DATA_READONLY`，这两个启动开关沿用现有公开数据授权机制。跨端口开发时将前端地址列入 `WATER_CORS_ORIGINS`，并在构建项目版时配置 `VITE_WATERPULSE_PLATFORM_URL`。

在 `#/gas` 通过数据集选择器打开“三源融合研究工作区”。融合请求经 `/api/v1/gas/public-data/fusion`，模型地图沿用对应的 Schutterwald 接口。草案有效期 15 分钟，确认后单次消费。比较使用服务进程内按授权主体隔离的运行记录，服务重启会清空记录。运行证据可从页面下载，冻结库始终只读。

项目版和燃气后端启动后，在 `web` 运行 `node scripts/fusion-workspace.browser.mjs` 验收真实接口。默认前端为 `127.0.0.1:5176`、后端为 `127.0.0.1:18106`，可通过 `FUSION_FRONTEND_URL`、`FUSION_BACKEND_URL` 调整。有已安装的 Chromium 时可通过 `BROWSER_EXECUTABLE` 指定路径。
