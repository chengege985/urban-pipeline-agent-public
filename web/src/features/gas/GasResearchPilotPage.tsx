import { useCallback, useEffect, useMemo, useState } from "react";
import { GasPageBack } from "./GasBusinessPages";
import { useGasCockpit } from "./GasCockpitProvider";
import type { FusionAsset, FusionDraft, FusionDraftInput, FusionMode, FusionModel, FusionPhase, FusionRun, HydraulicChanges } from "./fusionContracts";
import { useGasRead } from "./useGasRead";
import "./gas-research-pilot.css";

const phases: Record<FusionPhase, string> = { baseline: "基准", outage: "假设退出", restored: "恢复原模型" };
const modes: Record<FusionMode, string> = { topology: "拓扑可达性", steady_hydraulics: "稳态水力" };
const status: Record<string, string> = { mapped: "已映射", unknown: "未知", reference_only: "类别参考", unavailable: "不可用",
  failed: "求解失败", not_requested: "未选水力计算", not_applicable: "不适用", ok: "通过收敛和质量平衡校验" };
const num = (value?: number | null, unit = "") => value == null ? "不可用" : `${value.toLocaleString("zh-CN", { maximumSignificantDigits: 7 })}${unit ? ` ${unit}` : ""}`;
const ratio = (value?: { numerator: number; denominator: number } | null) => value && value.denominator > 0
  ? `${num(value.numerator)} / ${num(value.denominator)}（${(100 * value.numerator / value.denominator).toFixed(2)}%）` : "不可用";

function ModelMap({ model, pipe, phase, onPick }: { model: FusionModel; pipe: string; phase?: FusionPhase; onPick(id: string): void }) {
  const points = useMemo(() => {
    const xs = model.nodes.map(row => row.coordinates[0]);
    const ys = model.nodes.map(row => row.coordinates[1]);
    const west = Math.min(...xs), east = Math.max(...xs), south = Math.min(...ys), north = Math.max(...ys);
    const scale = Math.min(904 / Math.max(east - west, 1e-9), 450 / Math.max(north - south, 1e-9));
    const left = (960 - (east - west) * scale) / 2, top = (500 - (north - south) * scale) / 2;
    return new Map(model.nodes.map(({ id, coordinates: [x, y] }) => [id, { x: left + (x - west) * scale, y: top + (north - y) * scale }]));
  }, [model]);
  const selected = model.edges.find(row => row.id === pipe);
  const edges = selected ? [...model.edges.filter(row => row !== selected), selected] : model.edges;
  return <svg className="gas-research-map" viewBox="0 0 960 500" aria-label="Schutterwald 研究管网" data-testid="research-model-map" role="img">
    {edges.map(edge => {
      const from = points.get(edge.from_node_id), to = points.get(edge.to_node_id);
      if (!from || !to) return null;
      const active = edge.id === pipe;
      return <line key={edge.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
        data-pipe={edge.id} className={active ? phase === "outage" ? "is-outage" : "is-selected" : edge.edge_type === "pipe" ? "is-main" : "is-service"}
        onClick={() => onPick(edge.id)}><title>{edge.id}</title></line>;
    })}
    {model.source_boundaries.map(row => {
      const position = points.get(row.node);
      return position && <circle key={row.node} cx={position.x} cy={position.y} r="5"><title>模型入口 {row.node}</title></circle>;
    })}
  </svg>;
}

function SourcePanels({ asset }: { asset: FusionAsset }) {
  const history = asset.historical_reference;
  const cohorts = Object.entries(history.cohorts);
  const topics = new Map(Object.values(asset.case_knowledge.cohorts).flatMap(group => group.topics)
    .map(topic => [topic.relationship.topic_id, topic]));
  return <div className="gas-research-grid" data-testid="research-source-panels">
    <section className="gas-research-card">
      <h3>PHMSA 2020 · 美国全国配气泄漏参考</h3>
      <p>分母为同口径已修复或消除的报告泄漏。美国全国构成与同类危险泄漏占比分开显示。</p>
      {Object.entries(history.statistics_by_id).map(([id, row]) => <p key={id}>
        <strong>{row.statistic.cohort_id} {row.statistic.event_kind.includes("hazardous") ? "危险泄漏" : "总泄漏"}</strong> · 全国构成 {ratio(row.source_share)}
        {row.source.source_ref && <> · <a href={row.source.source_ref} target="_blank" rel="noreferrer">原表</a></>}
      </p>)}
      {cohorts.map(([id, row]) => <p key={id}>{id} · {row.status === "unavailable" ? "专属统计不可用" : `同类危险泄漏占比 ${ratio(row.within_cohort_hazardous_share)}`}</p>)}
    </section>
    <section className="gas-research-card">
      <h3>NTSB · Merrimack Valley</h3><p>下列是同类别的一般事故知识。模型管段的历史事件需有同网记录。</p>
      {[...topics.values()].map(row => <details key={row.topic.topic_id}>
        <summary>{row.topic.topic}</summary>
        <a href={row.case.source_ref} target="_blank" rel="noreferrer">NTSB 官方事故报告</a>
        <ul>{row.evidence.map(item => <li key={item.evidence_id}>
          {item.source_ref ? <a href={item.source_ref} target="_blank" rel="noreferrer">{item.section}</a> : item.section} {item.summary}
        </li>)}</ul>
      </details>)}
      {!topics.size && <p>此类别暂无一般知识关联。</p>}
    </section>
  </div>;
}

function Changes({ changes }: { changes: HydraulicChanges }) {
  if (changes.status !== "available") return <p>水力变化 {status[changes.status] ?? changes.status}</p>;
  return <p>最大压力变化 {num(changes.pressure_bar?.max_abs_delta, "bar")}（{num(changes.pressure_bar?.common_count)} 个共同位置） ·
    最大质量流量变化 {num(changes.mass_flow_kg_s?.max_abs_delta, "kg/s")}（{num(changes.mass_flow_kg_s?.common_count)} 条共同管段）</p>;
}

function CompareRuns({ runs }: { runs: FusionRun[] }) {
  const { researchApi: api } = useGasCockpit();
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [request, setRequest] = useState<{ a: string; b: string; revision: number } | null>(null);
  const first = runs.find(row => row.result_sha256 === a), second = runs.find(row => row.result_sha256 === b);
  const canCompare = !!(first && second && a !== b && first.input.mode === second.input.mode);
  const active = canCompare && request?.a === a && request.b === b ? request : null;
  const read = useCallback((signal: AbortSignal) => api.fusionCompare(active!.a, active!.b, signal), [api, active]);
  const result = useGasRead(active ? `${active.a}:${active.b}:${active.revision}` : null, read);
  return <section className="gas-research-card" data-testid="research-compare">
    <h3>同基准情景对比</h3>
    {runs.length < 2 ? <p>完成两条同模式的研究情景后可比较。</p> : <div className="gas-research-controls">
      {([[a, setA, "参考情景 A"], [b, setB, "比较情景 B"]] as const).map(([value, set, label]) =>
        <label key={label}>{label}<select value={value} onChange={event => set(event.target.value)}>
          <option value="">选择记录</option>{runs.map(row => <option key={row.result_sha256} value={row.result_sha256}>
            {row.input.target_pipe_id} · {modes[row.input.mode]} · {row.result_sha256.slice(0, 6)}</option>)}
        </select></label>)}
      <button type="button" disabled={!canCompare || result.status === "loading"} onClick={() => setRequest(old => ({ a, b, revision: (old?.revision ?? 0) + 1 }))}>比较情景</button>
    </div>}
    {result.error && <p role="alert">{result.error.message}</p>}
    {result.data && <><p data-testid="research-comparison-result">B 相对 A 的新增断连变化 {result.data.second_minus_first.newly_disconnected_load_points} 个模型负荷点 ·
      新增断连需求变化 {num(result.data.second_minus_first.newly_disconnected_demand_kg_s, "kg/s")}</p><Changes changes={result.data.hydraulic_changes} /></>}
  </section>;
}

export function GasResearchPilotPage({ onBack }: { onBack(): void }) {
  const { researchApi: api } = useGasCockpit();
  const readOverview = useCallback((signal: AbortSignal) => api.fusionOverview(signal), [api]);
  const overview = useGasRead("yuzhong-pilot", readOverview);
  const snapshot = overview.data?.stable_sha256;
  const readModel = useCallback((signal: AbortSignal) => api.fusionModel(signal), [api]);
  const map = useGasRead(snapshot ?? null, readModel);
  const model = map.data;
  const [pipe, setPipe] = useState("");
  const [mode, setMode] = useState<FusionMode>("steady_hydraulics");
  const [input, setInput] = useState<{ value: FusionDraftInput; revision: number } | null>(null);
  const [confirmed, setConfirmed] = useState<FusionDraft | null>(null);
  const [phase, setPhase] = useState<FusionPhase>("outage");
  const [completed, setCompleted] = useState<FusionRun[]>([]);
  const readAsset = useCallback((signal: AbortSignal) => api.fusionAsset(pipe, signal), [api, pipe]);
  const resource = useGasRead(snapshot && model && pipe ? `${snapshot}:${model.data_version}:${pipe}` : null, readAsset);
  const asset = resource.data?.model.fusion_snapshot_sha256 === snapshot && resource.data?.model.source.version === model?.data_version ? resource.data : null;
  const currentInput = input && input.value.pipe === pipe && input.value.mode === mode
    && input.value.fusion_snapshot_sha256 === snapshot && input.value.model_version === model?.data_version ? input : null;
  const readDraft = useCallback((signal: AbortSignal) => api.fusionDraft(currentInput!.value, signal), [api, currentInput]);
  const draft = useGasRead(currentInput ? `${pipe}:${mode}:${snapshot}:${currentInput.revision}` : null, readDraft);
  const currentConfirmation = confirmed?.draft_id === draft.data?.draft_id ? confirmed : null;
  const readRun = useCallback((signal: AbortSignal) => api.fusionRun(currentConfirmation!, signal), [api, currentConfirmation]);
  const run = useGasRead(currentConfirmation?.draft_id ?? null, readRun);
  const data = run.data;
  useEffect(() => {
    if (data?.execution_status === "completed") setCompleted(rows => [data, ...rows.filter(row => row.result_sha256 !== data.result_sha256)].slice(0, 10));
  }, [data]);
  const stage = data?.stages.find(row => row.phase === phase);
  const hydraulic = stage?.hydraulics.status === "ok" ? stage.hydraulics : undefined;
  const current = asset?.model.asset;
  const clearDraft = () => { setInput(null); setConfirmed(null); setPhase("outage"); };
  const pick = (id: string) => { if (id !== pipe) { clearDraft(); setPipe(id); } };
  const error = overview.error ?? map.error;
  const eligible = current?.facility_type === "MAIN" && current.in_service;
  const prepare = () => {
    if (!model || !snapshot || !eligible) return;
    setConfirmed(null);
    setInput(old => ({ value: { pipe, cohort: "MAIN", model_version: model.data_version, fusion_snapshot_sha256: snapshot, mode },
      revision: (old?.revision ?? 0) + 1 }));
  };
  return <section className="gas-business gas-research-pilot" data-testid="yuzhong-research-pilot">
    <GasPageBack label="渝中区公开数据试点" onBack={onBack} />
    <h2>渝中区公开数据试点</h2>
    <p>试点入口 500103 · 本地演示 · Schutterwald 研究模型位于德国。重庆管段和事件的资产映射当前不可用。</p>
    {error && <p role="alert">{error.status === 404 ? "当前服务未启用本地研究试点。" : error.message}</p>}
    {!model && !error && <p role="status">正在读取研究模型与冻结快照…</p>}
    {model && <><section className="gas-research-card">
      <h3>Schutterwald 管网 · 模型原坐标</h3>
      <p>{num(model.edges.length)} 条管段 · {num(overview.data?.counts.building_loads)} 个模型负荷点 · 入口表压 {model.source_boundaries.map(row => num(row.pressure_bar, "bar")).join("、")} · <a href={model.source_refs[0]} target="_blank" rel="noreferrer">原始模型</a></p>
      <div className="gas-research-controls">
        <label>模型管段<select value={pipe} onChange={event => pick(event.target.value)}><option value="">选择管段</option>
          {model.edges.map(edge => <option key={edge.id} value={edge.id}>{edge.id} · {edge.edge_type === "pipe" ? "主管" : "接户支线"}</option>)}
        </select></label>
        {model.presets.filter(row => row.id !== "baseline").map(row => <button key={row.id} aria-pressed={pipe === row.id} onClick={() => pick(row.id)}>{row.label} · {row.id}</button>)}
      </div>
      <ModelMap model={model} pipe={pipe} phase={stage?.phase} onPick={pick} />
    </section>
    {resource.error && <p role="alert">{resource.error.message}</p>}
    {resource.status === "loading" && <p role="status">正在核对模型资产和项目映射…</p>}
    {asset && current && <><section className="gas-research-card" data-testid="research-field-map">
      <h3>{current.execution_pipe_id} · 项目字段映射</h3>
      <p>原始索引 {current.original_pipe_id} · {current.facility_type} · 长度 {num(current.length_m, "m")} · 材质 {current.material_family ?? "未知"} {current.material_grade ?? ""} ·
        内径 {num(current.inner_diameter_mm, "mm")} · 外径 {num(current.outer_diameter_mm, "mm")} · 安装年份 {current.installation_year ?? "未知"}</p>
      <p>端点 {current.from_node_id} ↔ {current.to_node_id} · 正式健康评分不可用。{asset.project_fields.health_score.reason}</p>
      <details open><summary>项目燃气指标 G01–G15</summary><table>
        <thead><tr><th>项目指标</th><th>状态</th><th>实值、来源字段或所缺输入</th></tr></thead>
        <tbody>{asset.project_fields.indicators.map(item => <tr key={item.code}><th scope="row">{item.code} {item.label}</th>
          <td>{status[item.status] ?? item.status}</td><td>{item.value ? `${item.value} · ${item.source_field}` : item.required_input}</td></tr>)}</tbody>
      </table></details>
    </section><SourcePanels asset={asset} /></>}
    <section className="gas-research-card" data-testid="research-scenario">
      <h3>模型情景与恢复状态</h3>
      <div className="gas-research-controls"><label>计算模式<select value={mode} onChange={event => { clearDraft(); setMode(event.target.value as FusionMode); }}>
        {Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label><button disabled={!eligible || draft.status === "loading" || run.status === "loading"} onClick={prepare}>生成研究草案</button></div>
      {!eligible && <p>选择在役主管后可执行单管段退出研究。</p>}
      {draft.data && <><p>目标 {draft.data.draft.target_pipe_id} · {modes[draft.data.draft.mode]} · 模型版本 {draft.data.draft.model_version}</p>
        <p>草案哈希 <code>{draft.data.draft_sha256}</code></p>
        <button disabled={run.status !== "idle"} onClick={() => setConfirmed(draft.data)}>确认并运行模型</button></>}
      {run.status === "loading" && <p role="status">正在计算模型基准、退出与恢复状态…</p>}
      {(run.error ?? draft.error) && <p role="alert">{(run.error ?? draft.error)?.message}</p>}
      {data && <><div className="gas-research-controls">{data.stages.map(row => <button key={row.phase} aria-pressed={phase === row.phase}
        onClick={() => setPhase(row.phase)}>{phases[row.phase]} · {num(row.reachable_load_points)}</button>)}</div>
        {stage && <div data-testid="research-current-stage"><p>可达负荷点 {num(stage.reachable_load_points)} · 基准原有断连 {stage.baseline_disconnected} ·
          新增断连 {stage.newly_disconnected_load_points} · 新增断连需求 {num(stage.newly_disconnected_demand_kg_s, "kg/s")}</p>
          <p>水力状态 {status[stage.hydraulics.status] ?? stage.hydraulics.status} · 质量平衡误差 {stage.hydraulics.mass_balance_error_kg_s?.toExponential(3) ?? "不可用"} kg/s</p>
          {hydraulic && current && <p>当前模型管段流量 {num(hydraulic.mass_flow_kg_s?.[pipe], "kg/s")} · 两端压力 {num(hydraulic.pressure_bar?.[current.from_node_id.split(":").at(-1)!], "bar")} / {num(hydraulic.pressure_bar?.[current.to_node_id.split(":").at(-1)!], "bar")}</p>}
          <Changes changes={data.hydraulic_changes[phase]} />
          {phase === "restored" && data.restoration.input_verified && data.restoration.topology_verified && <p>恢复输入与拓扑已核验，与基准一致。</p>}
        </div>}
        <p>结果哈希 <code>{data.result_sha256}</code></p>
        <a download={`schutterwald-${pipe}.json`} href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(data))}>下载情景计算证据</a>
      </>}
    </section>
    <CompareRuns key={snapshot} runs={completed.filter(row => row.input.fusion_snapshot_sha256 === snapshot && row.input.model_version === model.data_version)} />
    <details className="gas-research-card"><summary>版本与能力缺项</summary>
      <p>模型版本 {model.data_version} · 冻结快照 <code>{snapshot}</code></p>
      <p>重庆真实资产、真实用气户数、阀门操作、超压瞬态和正式风险评分不可用。</p>
      <ul>{overview.data?.capabilities.filter(row => row.status === "unavailable").map(row => <li key={row.capability_id}>{row.reason}</li>)}</ul>
    </details></>}
  </section>;
}
