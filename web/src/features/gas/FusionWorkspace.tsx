import { useCallback, useEffect, useMemo, useState } from "react";
import { AssetPicker, Fields } from "./ExtendedDatasetWindows";
import { useGasCockpit } from "./GasCockpitProvider";
import { projectNetwork } from "./GasLibWorkspace";
import { GasTopologyView } from "./GasTopologyView";
import { useGasRead } from "./useGasRead";
import type { GasWindowId } from "./cockpitModel";
import type { FusionCohort, FusionContext, FusionDraft, FusionDraftInput, FusionMode, FusionPhase, FusionRun, HydraulicChanges } from "./fusionContracts";

const phases: Record<FusionPhase, string> = { baseline: "基准", outage: "假设退出", restored: "恢复原始模型" };
const modes: Record<FusionMode, string> = { topology: "拓扑可达", steady_hydraulics: "稳态水力" };
const cohorts: Record<FusionCohort, string> = { MAIN: "主管 MAIN", SERVICE: "接户支线 SERVICE", MAIN_PE: "PE 主管 MAIN_PE" };
const labels: Record<string, string> = { historical_aggregate: "全国聚合统计", main_pe_historical: "PE 专属统计", charlottesville: "Charlottesville 融合",
  record_history: "逐条事件记录", record_repairs: "逐条维修记录", event_asset_link: "事故与模型资产关联", l3_dimensions: "跨源尺寸关联",
  accident_knowledge: "NTSB 事故知识", model_topology: "研究模型拓扑", model_steady_hydraulics: "稳态水力",
  overpressure_reproduction: "超压瞬态复现", fusion_scenarios: "冻结库情景合同" };
const states: Record<string, string> = { ok: "收敛，质量平衡通过", failed: "求解失败", unavailable: "不可用", not_requested: "未请求",
  not_applicable: "不适用", available: "可用", draft_only: "草案合同" };

const number = (value: number | null | undefined, unit = "") => value == null ? "未知" : `${value.toLocaleString("zh-CN", { maximumSignificantDigits: 8 })}${unit ? ` ${unit}` : ""}`;
const ratio = (value?: { numerator: number; denominator: number } | null) => value && value.denominator > 0
  ? `${number(value.numerator)} / ${number(value.denominator)} · ${(100 * value.numerator / value.denominator).toFixed(2)}%` : "不可用";

export function useFusionWorkspace() {
  const c = useGasCockpit();
  const api = c.publicApi;
  const active = c.activeDatasetId === "fusion";
  const map = active && c.publicOverview.data?.dataset_id === "schutterwald" ? c.publicOverview.data : null;
  const graph = useMemo(() => projectNetwork(map, "published"), [map]);
  const readOverview = useCallback((signal: AbortSignal) => api.fusionOverview(signal), [api]);
  const overview = useGasRead(active ? "fusion-overview" : null, readOverview);
  const snapshot = overview.data?.stable_sha256;
  const version = map?.data_version;
  const pipe = active && /^p-\d+$/.test(c.selectedPublicAssetId ?? "") ? c.selectedPublicAssetId : null;
  const readAsset = useCallback((signal: AbortSignal) => api.fusionAsset(pipe!, signal), [api, pipe]);
  const asset = useGasRead(snapshot && pipe ? `${snapshot}:${pipe}` : null, readAsset);
  const context = asset.data?.model.fusion_snapshot_sha256 === snapshot && asset.data?.model.source.version === version ? asset.data : null;
  const [mode, setMode] = useState<FusionMode>("steady_hydraulics");
  const [request, setRequest] = useState<{ input: FusionDraftInput; key: string; revision: number } | null>(null);
  const [accepted, setAccepted] = useState<{ draft: FusionDraft; key: string } | null>(null);
  const [expired, setExpired] = useState<string | null>(null);
  const [history, setHistory] = useState<FusionRun[]>([]);
  const [phase, setPhase] = useState<FusionPhase>("outage");
  const [pair, setPair] = useState<{ first: string; second: string; scope: string } | null>(null);
  const scope = active && snapshot && version ? `${snapshot}:${version}` : "";
  const selection = scope && pipe ? `${scope}:${pipe}:${mode}` : null;
  const currentRequest = selection && request?.key === selection ? request : null;
  const currentAccepted = selection && accepted?.key === selection ? accepted : null;
  const readDraft = useCallback((signal: AbortSignal) => api.fusionDraft(currentRequest!.input, signal), [api, currentRequest]);
  const draft = useGasRead(currentRequest ? `${currentRequest.key}:${currentRequest.revision}` : null, readDraft);
  const readRun = useCallback((signal: AbortSignal) => api.fusionRun(currentAccepted!.draft, signal), [api, currentAccepted]);
  const run = useGasRead(currentAccepted?.draft.draft_id ?? null, readRun);
  const readCompare = useCallback((signal: AbortSignal) => api.fusionCompare(pair!.first, pair!.second, signal), [api, pair]);
  const comparison = useGasRead(pair && scope && pair.scope === scope ? `${scope}:${pair.first}:${pair.second}` : null, readCompare);
  useEffect(() => {
    setRequest(null); setAccepted(null); setPair(null); setHistory([]); setExpired(null); setPhase("outage");
  }, [scope]);
  useEffect(() => {
    const data = draft.data;
    if (!data) return;
    const timer = window.setTimeout(() => setExpired(data.draft_id), data.expires_in_seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [draft.data]);
  useEffect(() => {
    const data = run.data;
    if (data?.execution_status === "completed") setHistory(rows => [data, ...rows.filter(row => row.result_sha256 !== data.result_sha256)].slice(0, 12));
  }, [run.data]);

  const clearSelectionResults = () => { setRequest(null); setAccepted(null); setExpired(null); setPhase("outage"); };
  const pick = (id: string) => { if (/^p-\d+$/.test(id)) { clearSelectionResults(); c.selectPublicAsset(id); } };
  const available = overview.data?.capabilities.some(cap => cap.capability_id === (mode === "topology" ? "model_topology" : "model_steady_hydraulics") && cap.status === "available");
  const supported = !!(selection && context?.model.asset.facility_type === "MAIN" && context.model.asset.in_service && available);
  return { active, map, graph, overview, asset, context, pipe, mode, supported, draft, run, phase, setPhase, version,
    history: history.filter(item => item.input.model_version === version && item.input.fusion_snapshot_sha256 === snapshot), comparison,
    pick, changeMode: (value: FusionMode) => { clearSelectionResults(); setMode(value); },
    isExpired: !!draft.data && draft.data.draft_id === expired,
    prepare: () => {
      if (!supported || !selection || !pipe || !snapshot || !version) return;
      setAccepted(null); setExpired(null);
      setRequest(old => ({ input: { pipe, cohort: "MAIN", model_version: version, fusion_snapshot_sha256: snapshot, mode },
        key: selection, revision: (old?.revision ?? 0) + 1 }));
    },
    confirm: () => {
      if (supported && selection && draft.data && draft.data.draft_id !== expired) {
        setPhase("outage"); setAccepted({ draft: draft.data, key: selection });
      }
    },
    compare: (first: string, second: string) => setPair({ first, second, scope }),
  };
}

type Workspace = ReturnType<typeof useFusionWorkspace>;

export function FusionSummary({ w }: { w: Workspace }) {
  const counts = w.overview.data?.counts;
  return <section className="gas-record-summary public-gas-record-summary" aria-label="融合数据摘要" data-testid="fusion-summary">
    {counts ? <dl>{[["模型管段", number(counts.pipes)], ["类别", counts.pipe_cohorts],
      ["有效统计", counts.historical_cohort_stats], ["事故 / 主题 / 证据", `${counts.accident_cases} / ${counts.case_topics} / ${counts.case_evidence}`]]
      .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      : <p role={w.overview.error ? "alert" : "status"}>{w.overview.error?.message ?? "正在读取融合快照…"}</p>}
    <details className="gas-count-explanation"><summary>数据来源与口径</summary>
      <p>Schutterwald 研究模型 · PHMSA 美国全国统计 · NTSB 事故知识</p></details>
  </section>;
}

function History({ context }: { context: FusionContext }) {
  const rows = Object.values(context.historical_reference.statistics_by_id);
  return <section className="public-dataset-view" data-testid="fusion-statistics">
    <h3>PHMSA 2020 · 美国全国历史参考</h3>
    <p>统计对象为报告中已修复或消除的泄漏。危险泄漏是其中的子集。这些比例只描述美国全国报告口径。</p>
    {rows.map(row => {
      const hazardous = row.statistic.event_kind === "reported_hazardous_leaks_repaired_or_eliminated";
      return <div key={`${row.statistic.cohort_id}:${row.statistic.event_kind}`}>
        <strong>{cohorts[row.statistic.cohort_id]} · {hazardous ? "危险泄漏" : "总泄漏"}</strong>
        <p>全国构成占比 {ratio(row.source_share)}</p>
        {row.source.source_ref && <a href={row.source.source_ref} target="_blank" rel="noreferrer">PHMSA 官方汇总 · 第 8–10 页</a>}
      </div>;
    })}
    {Object.entries(context.historical_reference.cohorts).map(([id, group]) => <p key={id}>
      {cohorts[id as FusionCohort]} · {group.status === "unavailable" ? "专属历史统计不可用" : `同类危险泄漏占比 ${ratio(group.within_cohort_hazardous_share)}`}
    </p>)}
    {context.historical_reference.cohorts.MAIN_PE && context.historical_reference.cohorts.MAIN &&
      <p>此处 MAIN 统计为上级类别参考，口径覆盖全部主管。</p>}
  </section>;
}

function Knowledge({ context }: { context: FusionContext }) {
  const topics = new Map(Object.values(context.case_knowledge.cohorts).flatMap(group => group.topics)
    .map(topic => [topic.relationship.topic_id, topic]));
  return <section className="public-dataset-view" data-testid="fusion-knowledge">
    <h3>NTSB · Merrimack Valley 事故知识</h3><p>按类别提供一般知识参考。事故和研究模型资产没有身份对应关系。</p>
    {!topics.size && <p>当前类别无关联主题。</p>}
    {[...topics.values()].map(topic => <details key={topic.relationship.topic_id}><summary>{topic.topic.topic}</summary>
      <a href={topic.case.source_ref} target="_blank" rel="noreferrer">NTSB 官方事故报告</a>
      <ul>{topic.evidence.map(item => <li key={item.evidence_id}>
        {item.source_ref ? <a href={item.source_ref} target="_blank" rel="noreferrer">{item.section}</a> : item.section} {item.summary}
      </li>)}</ul>
    </details>)}
  </section>;
}

function HistoricalWindow({ w }: { w: Workspace }) {
  const { publicApi } = useGasCockpit();
  const [selected, setSelected] = useState<FusionCohort | null>(null);
  const cohort = selected ?? w.context?.model.asset.facility_type ?? "MAIN";
  const snapshot = w.overview.data?.stable_sha256;
  const read = useCallback((signal: AbortSignal) => publicApi.fusionCohort(cohort, snapshot!, signal), [cohort, publicApi, snapshot]);
  const resource = useGasRead(snapshot ? `${snapshot}:${cohort}` : null, read);
  return <section className="public-dataset-view">
    <label>参考类别 <select value={cohort} onChange={event => setSelected(event.target.value as FusionCohort)}>
      {Object.entries(cohorts).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    {resource.data ? <History context={resource.data} /> : <p role={resource.error ? "alert" : "status"}>{resource.error?.message ?? "正在读取类别统计…"}</p>}
  </section>;
}

function Changes({ data }: { data: HydraulicChanges }) {
  if (data.status !== "available") return <p>压力与流量对比 {states[data.status] ?? data.status}</p>;
  return <Fields values={[["共同有效压力位置", data.pressure_bar?.common_count], ["压力最大绝对变化", number(data.pressure_bar?.max_abs_delta, "bar")],
    ["共同有效流量位置", data.mass_flow_kg_s?.common_count], ["流量最大绝对变化", number(data.mass_flow_kg_s?.max_abs_delta, "kg/s")]]} />;
}

function Comparison({ w }: { w: Workspace }) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const left = w.history.find(row => row.result_sha256 === first);
  const right = w.history.find(row => row.result_sha256 === second);
  const comparable = left && right && left !== right && left.input.mode === right.input.mode;
  const result = w.comparison.data?.run_result_hashes[0] === first && w.comparison.data?.run_result_hashes[1] === second ? w.comparison.data : null;
  return <section className="public-dataset-view" data-testid="fusion-comparison">
    <h3>已完成情景对比</h3>
    {w.history.length < 2 && <p>完成两个情景后可对比。</p>}
    {([[first, setFirst, "基准参考情景 A"], [second, setSecond, "比较情景 B"]] as const).map(([value, change, label]) =>
      <label key={label}>{label} <select value={value} onChange={event => change(event.target.value)}><option value="">选择记录</option>
        {w.history.map(row => <option key={row.result_sha256} value={row.result_sha256}>
          {row.input.target_pipe_id} · {modes[row.input.mode]} · {row.result_sha256.slice(0, 8)}
        </option>)}
      </select></label>)}
    {left && right && !comparable && <p>请选择两条相同计算模式的不同记录。</p>}
    <button disabled={!comparable || w.comparison.status === "loading"} onClick={() => w.compare(first, second)}>比较两个情景</button>
    {w.comparison.status === "loading" && <p role="status">正在核验对比条件…</p>}
    {w.comparison.error && <p role="alert">{w.comparison.error.message}</p>}
    {result && <><Fields values={[["B 相对 A 可达点变化", result.second_minus_first.reachable_load_points],
      ["新增断连点变化", result.second_minus_first.newly_disconnected_load_points],
      ["新增断连需求变化", number(result.second_minus_first.newly_disconnected_demand_kg_s, "kg/s")]]} />
      <Changes data={result.hydraulic_changes} /></>}
  </section>;
}

export function FusionWindow({ id, w, mapMode }: { id: GasWindowId; w: Workspace; mapMode: "map" | "records" }) {
  const c = useGasCockpit();
  const result = w.run.data;
  if (id === "topology" && mapMode === "map") return w.map ? <GasTopologyView benchmark={{
    nodes: w.graph.viewNodes, edges: w.graph.viewEdges, version: w.version ?? "", selectedId: w.pipe,
    focusRevision: 0, onSelect: w.pick, coordinateLabel: "Schutterwald 模型坐标 · CRS 未确认",
    focusEdgeId: result?.input.target_pipe_id,
    disabledEdges: result && w.phase === "outage" ? [result.input.target_pipe_id] : [],
    unreachableNodes: [], possibleUnreachableNodes: [],
  }} /> : <p role={c.publicOverview.error ? "alert" : "status"}>{c.publicOverview.error?.message ?? "正在读取 Schutterwald 模型…"}</p>;
  if (id === "topology" || id === "data") return w.map ? <AssetPicker data={w.map} select={w.pick} /> : <p>模型目录不可用。</p>;
  if (id === "impact") return <HistoricalWindow w={w} />;
  if (id === "services") return <Comparison w={w} />;
  if (id === "layers") return <div className="gas-layer-toggles">{(["edges", "nodes", "labels"] as const).map(layer =>
    <label key={layer}><input type="checkbox" checked={c.layers[layer]} onChange={() => c.toggleLayer(layer)} />
      {{ edges: "管段", nodes: "节点", labels: "标签" }[layer]}</label>)}</div>;
  if (id === "boundary") return <section className="public-dataset-view"><h3>融合能力与版本</h3>
    <Fields values={[["SQLite 合同版本", w.overview.data?.manifest.schema_version], ["冻结快照 SHA-256", w.overview.data?.stable_sha256],
      ["Schutterwald 模型版本", w.version], ["阀门操作与真实户数", "不可用"]]} />
    <ul>{w.overview.data?.snapshots.map(source => <li key={source.snapshot ?? source.source_snapshot_id}>{source.snapshot ?? source.source_snapshot_id}</li>)}</ul>
    <Fields values={(w.overview.data?.capabilities ?? []).map(cap => [labels[cap.capability_id] ?? cap.capability_id, states[cap.status] ?? cap.status])} />
  </section>;
  if (id === "scenario") return <section className="public-dataset-view" data-testid="fusion-scenario">
    <h3>研究模型管段退出</h3>
    <div className="gas-event-list">{w.map?.presets?.filter(preset => preset.id !== "baseline").map(preset =>
      <button key={preset.id} aria-pressed={w.pipe === preset.id} onClick={() => w.pick(preset.id)}>{preset.label} · {preset.id}</button>)}</div>
    <label>计算模式 <select value={w.mode} onChange={event => w.changeMode(event.target.value as FusionMode)}>
      {Object.entries(modes).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
    </select></label>
    <button disabled={!w.supported || w.draft.status === "loading" || w.run.status === "loading"} onClick={w.prepare}>生成研究草案</button>
    {!w.supported && <p>{w.pipe ? "等待资产核验。当前仅支持在役主管，且所选模式需可用。" : "从地图、目录或预设选择模型管段。"}</p>}
    {w.draft.status === "loading" && <p role="status">正在校验草案…</p>}
    {w.draft.data && <><Fields values={[["目标管段", w.draft.data.draft.target_pipe_id], ["模型版本", w.draft.data.draft.model_version],
      ["冻结快照 SHA-256", w.draft.data.draft.fusion_snapshot_sha256], ["计算模式", modes[w.draft.data.draft.mode]],
      ["确认状态", w.isExpired ? "草案已过期" : w.run.status === "idle" ? "待确认 · 尚未执行" : "已提交确认"]]} />
      <button disabled={!w.supported || w.isExpired || w.run.status !== "idle"} onClick={w.confirm}>确认并执行研究情景</button></>}
    {(w.run.error || w.draft.error) && <p role="alert">{(w.run.error ?? w.draft.error)?.message}</p>}
    {w.run.status === "loading" && <p role="status">正在计算基准和研究情景…</p>}
    {result && <p role="status">{result.execution_status === "completed" ? "研究情景已完成" : "拓扑完成，水力不可用或失败"}</p>}
  </section>;
  if (id === "timeline") return <section className="public-dataset-view" data-testid="fusion-stages"><h3>模型恢复状态</h3>
    <p>三阶段按模型状态排列。可达点为模型负荷点，阶段无实际时间单位。</p>
    {result ? <><div className="gas-timeline-track">{result.stages.map(stage =>
      <button className="gas-timeline-event" key={stage.phase} aria-pressed={w.phase === stage.phase} onClick={() => w.setPhase(stage.phase)}>
        <strong>{phases[stage.phase]}</strong><small>可达 {number(stage.reachable_load_points)}</small></button>)}</div>
      {result.stages.filter(stage => stage.phase === w.phase).map(stage => <div key={stage.phase} data-testid="fusion-current-stage">
        <Fields values={[["可达模型负荷点", number(stage.reachable_load_points)], ["基准原有断连", stage.baseline_disconnected],
          ["新增断连", stage.newly_disconnected_load_points], ["断连需求", number(stage.demand_loss_kg_s, "kg/s")],
          ["新增断连需求", number(stage.newly_disconnected_demand_kg_s, "kg/s")],
          ["水力状态", states[stage.hydraulics.status] ?? stage.hydraulics.status],
          ["质量平衡误差", stage.hydraulics.mass_balance_error_kg_s?.toExponential(3)]]} />
        {stage.hydraulics.reason && <p>{stage.hydraulics.reason}</p>}
        <Changes data={result.hydraulic_changes[stage.phase]} />
        {stage.phase === "restored" && result.restoration.input_verified && result.restoration.topology_verified && <p>恢复输入和可达拓扑与基准一致。</p>}
      </div>)}</> : <p>执行研究情景后可查看三阶段结果。</p>}
  </section>;
  if (id === "selected" || id === "evidence") return <section className="public-dataset-view" data-testid={id === "selected" ? "fusion-asset" : "fusion-evidence"}>
    {w.context ? <><h3>Schutterwald · {w.pipe}</h3>
      {id === "selected" && <><Fields values={[["原始模型索引", w.context.model.asset.original_pipe_id],
        ["管段类别", w.context.model.cohorts.map(row => cohorts[row.cohort_id]).join("、")],
        ["长度", number(w.context.model.asset.length_m, "m")], ["材质", w.context.model.asset.material_family ?? "未知"],
        ["内径", number(w.context.model.asset.inner_diameter_mm, "mm")], ["外径", number(w.context.model.asset.outer_diameter_mm, "mm")],
        ["安装年", w.context.model.asset.installation_year ?? "未知"], ["模型版本", w.version]]} /><History context={w.context} /></>}
      <Knowledge context={w.context} /></> : <p role={w.asset.error ? "alert" : "status"}>{w.asset.error?.message ??
        (w.asset.data ? "快照或模型版本已变化，请刷新数据。" : w.pipe ? "正在读取融合资产详情…" : "选择管段后查看来源与证据。")}</p>}
    {id === "evidence" && result && <><Fields values={[["输入 SHA-256", result.input_sha256], ["结果 SHA-256", result.result_sha256],
      ["模型原文件 SHA-256", result.evidence.model.model_sha256], ["稳态算法", result.algorithms.hydraulics ?? "未请求"]]} />
      <a href={result.evidence.model.source} target="_blank" rel="noreferrer">Schutterwald 原始模型</a>
      <a download="fusion-research-run.json" href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(result))}>下载本次运行证据</a></>}
  </section>;
  return <section className="gas-task-list">
    <button onClick={() => c.openWindow("data")}>模型资产目录</button>
    <button onClick={() => c.openWindow("impact")}>PHMSA 历史风险参考</button>
    <button onClick={() => c.openWindow("services")}>已完成情景对比</button>
    <button onClick={() => c.openWindow("evidence")}>事故知识与运行证据</button>
    <button onClick={() => c.openWindow("boundary")}>融合能力与版本</button>
  </section>;
}
