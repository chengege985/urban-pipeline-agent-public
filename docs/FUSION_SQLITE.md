# 三源研究数据库

在 `engineering` 下运行。输入根目录包含 FUSION-01、02、02A、03 的原目录结构。

```powershell
python -m src.gas_application.fusion_cli --db outputs/fusion/fusion.sqlite3 build --inputs $env:GAS_FUSION_INPUT_ROOT --model $env:SCHUTTERWALD_MODEL_FILE
python -m src.gas_application.fusion_cli --db outputs/fusion/fusion.sqlite3 audit
python -m src.gas_application.fusion_cli --db outputs/fusion/fusion.sqlite3 cohort MAIN
```

`GAS_FUSION_DB` 可配置运行数据库路径。内部调用使用 `FusionRepository`。数据库按只读事务查询，成员分页最多 200 条。`audit` 检查 SQLite 完整性、外键和稳定逻辑哈希。构建发布目标应位于专用、可写的运行目录。发布前校验临时库，发布失败时原库继续可读。

历史结果保留美国 PHMSA 年度报告的来源、分母和观察范围。事故证据按 NTSB 主题查询。情景校验返回待确认草案，不写入冻结库。模型计算继续使用 Schutterwald 原执行接口。供内部研究调用，未开放 HTTP 路由。
