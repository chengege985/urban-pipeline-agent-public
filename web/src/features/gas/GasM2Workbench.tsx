import { useCallback, useMemo, useState } from "react";
import { useGasCockpit } from "./GasCockpitProvider";
import { faultDemoRoute, eventLabel } from "./presentation";
import { GasReadError } from "./GasDetails";
import type { GasM2Binding, GasM2Kind, GasM2RecordPage } from "./dataM2Contract";
import { useGasRead } from "./useGasRead";
import { GasDrillTrend } from "./GasDrillTrend";
import { GasTopicPanel, type useGasTopic } from "./GasTopicPanel";
import type { GasScenarioController } from "./useGasScenario";
import { CurrentObjectPanel } from "./CurrentObjectPanel";

type RecordRow = GasM2RecordPage["items"][number];
const views = [
  { label: "管段", kind: "assets", type: "pipe" },
  { label: "节点", kind: "assets", type: "node" },
  { label: "阀门", kind: "assets", type: "valve" },
  { label: "事件", kind: "events", type: undefined },
] as const;
const metrics = [
  ["资产总数", "assets"], ["管段", "pipes"], ["节点", "nodes"], ["阀门", "valves"], ["合成事件", "events"],
] as const;
const labels: Record<string, string> = {
  material: "材质", diameter_mm: "管径（mm）", pressure_class: "压力等级", asset_status: "资产状态",
  edge_id: "拓扑边", name: "名称", node_type: "节点类型", node_id: "关联节点", initial_state: "初始状态",
  cut_semantics: "阀门语义", incident_edge_ids: "关联拓扑边", event_kind: "事件类型", state: "处置状态",
  source_status: "来源状态", time_hours: "案例时刻（h）", location_status: "坐标状态", district_id: "区县映射",
  consumer_kind: "用气组类型", count: "规模", count_unit: "计量口径",
};
const displayFields = Object.keys(labels);

function text(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function showField(key: string, value: unknown) {
  const raw = Array.isArray(value) ? strings(value).join("、") : text(value);
  if (!raw) return "未提供";
  if (key === "asset_status") return "模拟登记，尚未业务验收";
  if (key === "location_status") return "没有真实坐标";
  if (key === "source_status") return "模拟资料";
  return raw;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function recordTitle(row: RecordRow) {
  return text(row.title) || text(row.name) || text(row.record_id).replace(/^syn-gas-(?:pipe|node|valve|event)-/, "");
}

export function useGasM2Workbench(enabled: boolean) {
  const { dataM2Api: api } = useGasCockpit();
  const read = useCallback((signal: AbortSignal) => api.m2Catalog(signal), [api]);
  const catalog = useGasRead(enabled ? "gas-m2-workspace" : null, read);
  const dataset = catalog.data?.datasets.find(entry =>
    entry.dataset_id === "OWN-K001" && entry.usage_scope === "synthetic_demo" && entry.synthetic_flag === true);
  const digest = catalog.data?.registry_sha256;
  const binding = useMemo<GasM2Binding | null>(() => dataset && digest && dataset.version
    ? { dataset_id: dataset.dataset_id, registry_sha256: digest, version: dataset.version }
    : null, [dataset, digest]);
  const key = binding ? JSON.stringify([binding.dataset_id, binding.version, binding.registry_sha256]) : null;
  return { api, catalog, dataset, binding, key };
}

type Workspace = ReturnType<typeof useGasM2Workbench>;

function useRecords(workspace: Workspace, kind: GasM2Kind, type?: "pipe" | "node" | "valve", id?: string) {
  const { api, binding, key } = workspace;
  const read = useCallback((signal: AbortSignal) => api.m2Records(binding!, kind, type, signal, id),
    [api, binding, kind, type, id]);
  return useGasRead(key ? JSON.stringify([key, kind, type, id]) : null, read);
}

function ReadState({ workspace, resource }: { workspace: Workspace; resource?: ReturnType<typeof useRecords> }) {
  const error = workspace.catalog.error ?? resource?.error;
  if (error) {
    const refresh = !resource || error.status === 409 || workspace.catalog.error;
    return <GasReadError error={error} retry={refresh ? workspace.catalog.retry : resource.retry}
      label={refresh ? "刷新数据登记" : "重试记录查询"} />;
  }
  if (workspace.catalog.status === "loading" || resource?.status === "loading") return <p role="status">正在读取演示数据…</p>;
  if (!workspace.binding) return <p className="gas-sprint-empty">演示数据暂时读不出来</p>;
  return null;
}

export function GasM2Indicators({ workspace }: { workspace: Workspace }) {
  const counts = workspace.dataset?.record_counts;
  // "assets" is not a record type in the registry; it is the sum of the three
  // asset families plus topology nodes. Keep the KPI derived, never hard-coded.
  const total = counts ? (counts.pipes ?? 0) + (counts.nodes ?? 0) + (counts.valves ?? 0) : null;
  return <section className="gas-sprint-metrics" aria-label="GAS-M0 数据指标" data-testid="gas-m2-indicators">
    <dl>
      {metrics.map(([label, key]) => <div key={key}><dt>{label}</dt>
        <dd>{key === "assets" ? total ?? "—" : counts?.[key] ?? "—"}</dd></div>)}
      <div className="gas-sprint-health"><dt>正式健康评分</dt><dd>unavailable</dd></div>
    </dl>
  </section>;
}

export function GasM2RecordsPane({ workspace }: { workspace: Workspace }) {
  const c = useGasCockpit();
  const [view, setView] = useState(0);
  const [filter, setFilter] = useState("");
  const selected = views[view];
  const records = useRecords(workspace, selected.kind, selected.type);
  const query = filter.trim().toLowerCase();
  const matches = records.data?.items.filter(row => {
    const district = text(row.district_id).trim();
    const inDistrict = !c.selectedDistrictId || district === c.selectedDistrictId;
    return inDistrict && (recordTitle(row) + " " + text(row.record_id)).toLowerCase().includes(query);
  });
  return <div className="gas-sprint-records" data-testid="gas-m2-directory">
    <div role="group" aria-label="查询资产与事件" className="gas-sprint-tabs">
      {views.map(({ label }, index) => <button type="button" key={label} aria-pressed={index === view}
        onClick={() => { setView(index); setFilter(""); }}>{label}</button>)}
    </div>
    <label className="gas-sprint-search">
      <span className="gas-sr-only">搜索记录</span><input type="search" value={filter}
        onChange={event => setFilter(event.target.value)} placeholder="按名称或编号搜索" />
    </label>
    <ReadState workspace={workspace} resource={records} />
    {records.data && <p className="gas-sprint-result-count" role="status">
      <strong>{matches?.length ?? 0}</strong> / {records.data.total} 条 · {c.selectedDistrictId ? `区县 ${c.selectedDistrictId} 作用域` : "合成登记"}
    </p>}
    {matches?.length === 0 && <p className="gas-sprint-empty">没有匹配的记录{c.selectedDistrictId ? "；未登记区县映射的合成记录不会混入当前专题。" : ""}</p>}
    {!!matches?.length && <ul className="gas-sprint-record-list">
      {matches.map(row => {
        const id = String(row.record_id);
        const isEvent = selected.kind === "events";
        const state = text(row.state ?? row.asset_status ?? row.initial_state ?? row.node_type);
        const active = isEvent ? c.route.gasEventId === id && !c.route.gasAssetId : c.route.gasAssetId === id;
        return <li key={id}><button type="button" aria-pressed={active} data-m2-record-id={id}
          onClick={() => {
            if (isEvent) c.selectEvent(id);
            else if (c.route.gasMap === "gis") c.locateAssetsOnMap({ view: "topology", assetId: id });
            else c.selectAsset(id, false);
          }}>
          <span><strong>{recordTitle(row)}</strong><small>{id}</small></span>
          {state && <span className="gas-sprint-record-state">{state}</span>}
        </button></li>;
      })}
    </ul>}
  </div>;
}

function RelatedRecords({ row, workspace }: { row: RecordRow; workspace: Workspace }) {
  const c = useGasCockpit();
  const isNode = row.asset_type === "node";
  const topology = useRecords(isNode ? workspace : { ...workspace, key: null }, "topology");
  const connected = topology.data?.items.filter(item =>
    item.record_type === "edge" && (item.from_node_id === row.record_id || item.to_node_id === row.record_id));
  const related = strings(row.asset_ids);
  if (isNode) return <section className="gas-sprint-related" aria-label="节点连接关系">
    <h4>节点连接关系</h4>
    <ReadState workspace={workspace} resource={topology} />
    {connected?.map(edge => <div key={String(edge.record_id)} className="gas-sprint-connection">
      <span>{text(edge.from_node_id)} → {text(edge.to_node_id)}</span>
      <button type="button" onClick={() => c.selectAsset(String(edge.pipe_id), false)}>{text(edge.pipe_id)}</button>
    </div>)}
    {connected?.length === 0 && <p className="gas-sprint-empty">该节点没有关联管段</p>}
  </section>;
  if (row.event_id) return <section className="gas-sprint-related" aria-label="关联资产">
    <h4>关联资产 <small>{related.length}</small></h4>
    {related.length ? <ul>{related.map(id => <li key={id}><button type="button" onClick={() => c.selectAsset(id, true)}>{id}</button></li>)}</ul>
      : <p className="gas-sprint-empty">无关联资产</p>}
  </section>;
  return null;
}

export function GasM2Inspector({ workspace, topic, drill, openQuality, openQualityWorkbench }: {
  workspace: Workspace; topic: ReturnType<typeof useGasTopic>; drill: GasScenarioController;
  openQuality(): void; openQualityWorkbench(): void;
}) {
  const c = useGasCockpit();
  const id = c.route.gasAssetId ?? c.route.gasEventId;
  const catalogUnavailable = !workspace.binding && Boolean(workspace.catalog.error);
  if (!id && catalogUnavailable) {
    return <section className="gas-sprint-inspector" data-testid="gas-m2-inspector">
      <CurrentObjectPanel scope="citywide" />
    </section>;
  }
  return <section className="gas-sprint-inspector" data-testid="gas-m2-inspector">
    {!id && workspace.binding && <GasTopicPanel workspace={topic} openQuality={openQualityWorkbench} />}
    {!id && drill.workspace.data && <GasDrillTrend binding={drill.workspace.data.binding} count={drill.workspace.data.trust.observation_count} />}
    {id ? <AssetActions id={id} /> : null}
    {id && workspace.binding ? <RecordDetail key={JSON.stringify([workspace.key, id, c.route.gasEventId])}
      workspace={workspace} id={id} kind={c.route.gasAssetId ? "assets" : "events"} /> : <>
      <ReadState workspace={workspace} />
      {workspace.binding && <div className="gas-sprint-selection-empty">
        <span className="gas-sprint-empty-icon" aria-hidden="true"><i /></span>
        <strong>请选择对象</strong><p>从左侧预警或地图上选择管段、事件。全部管段在“查看全部管段”里。</p>
      </div>}
      {workspace.dataset && <section className="gas-sprint-quality" aria-label="数据源与质量">
        <h4>数据源与质量</h4>
        <dl className="gas-fields">
          <div><dt>资料</dt><dd>模拟管网 · {workspace.dataset.version}</dd></div>
          <div><dt>字段</dt><dd>{{ unverified: "尚未核对", documented: "已有说明", verified: "已核对" }[workspace.dataset.schema_status]}</dd></div>
          <div><dt>质量</dt><dd>{{ unavailable: "还不能判断", partial: "部分可用", checked: "已检查" }[workspace.dataset.quality_status]}</dd></div>
        </dl>
        <button type="button" onClick={openQuality}>查看来源与 {workspace.dataset.issues.length} 项异常</button>
      </section>}
    </>}
  </section>;
}

function AssetActions({ id }: { id: string }) {
  const c = useGasCockpit();
  const related = (c.events.data?.items ?? []).filter((item) => item.asset_ids?.includes(id));
  const event = related[0];
  const short = id.replace(/^syn-gas-(pipe|node|valve|consumer)-/, "");
  const kind = id.includes("-valve-") ? "阀门" : id.includes("-node-") ? "节点" : id.includes("-consumer-") ? "用户" : id.includes("-pipe-") ? "管段" : "对象";
  return <div className="gas-asset-actions">
    <p className="gas-asset-lead">{short} · {kind} · {event ? "有关联演练" : "无关联事件"}</p>
    {c.route.gasSection !== "assets" ? <button type="button" onClick={() => c.go({ gasSection: "assets", gasAssetId: id, gasMap: "topology", gasStep: undefined, topic: undefined })}>查看资产</button> : null}
    <button type="button" disabled={!event} title={event ? "用这条管段自己的事件做方案对比" : "这条管段没有关联事件，不能生成方案"}
      onClick={() => event && c.go({ gasEventId: event.event_id, gasAssetId: id, gasSection: "assets", gasMap: "topology", gasStep: "compare", topic: "cuv" })}>方案对比</button>
    {!event ? <p>方案对比不可用：这条管段没有关联事件，不能生成方案。</p> : null}
    <button type="button" onClick={() => {
      c.setAssistantInput(event
        ? `说明事件「${eventLabel(event)}」里 ${short} 的图连通变化，并区分图连通与实际供气。`
        : `${short} 没有关联事件。只核对已有登记，不要编一套解释。`);
      c.openAssistantDialog();
    }}>询问助手</button>
  </div>;
}

function AssetContext({ id }: { id: string }) {
  const c = useGasCockpit();
  const edge = c.caseView.data?.edges.find((item) => item.pipe_id === id);
  const events = (c.events.data?.items ?? []).filter((item) => item.asset_ids?.includes(id));
  const channel = c.monitoring.data?.channels.find((item) => item.asset_id === id);
  const from = c.caseView.data?.nodes.find((item) => item.node_id === edge?.from_node_id);
  const to = c.caseView.data?.nodes.find((item) => item.node_id === edge?.to_node_id);
  const label = (node: { name?: string | null; node_id: string } | undefined, fallback?: string) =>
    (node?.name && !node.name.startsWith("syn-gas-") ? node.name : (node?.node_id ?? fallback ?? "")).replace(/^syn-gas-(node|pipe|valve|edge)-/, "");
  return <div className="gas-asset-context">
    <p>{edge ? `连通 ${label(from, edge.from_node_id)} 和 ${label(to, edge.to_node_id)}` : "拓扑边尚未读到。不根据编号猜测位置。"}</p>
    {channel ? <p>监测 {channel.events.length} 条。最近状态：{channel.state === "limit_exceeded" ? "有越限" : channel.state === "data_missing" ? "有缺数" : "没有越限"}。</p>
      : <p>没有与这条管段对应的监测记录。</p>}
    {events.length ? <p>关联演练 {events.length} 条：{events.map((item) => eventLabel(item)).join("、")}</p>
      : <p>没有关联事件，因此这里不展示方案对比。</p>}
    {c.route.gasStep === "explain" && events.length === 0 ? <div className="gas-explain-gap" role="status">
      <p>这条管段没有关联事件，无法展开解释叙事。</p>
      {(() => {
        const target = faultDemoRoute(c.events.data?.items ?? []);
        return target ? <button type="button" onClick={() => c.go({
          gasEventId: target.gasEventId, gasAssetId: target.gasAssetId, gasSection: "events",
          gasMap: "topology", gasStep: "explain", topic: undefined,
        })}>转到故障演示</button> : null;
      })()}
    </div> : null}
  </div>;
}

function RecordDetail({ workspace, id, kind }: {
  workspace: Workspace; id: string; kind: "assets" | "events";
}) {
  const c = useGasCockpit();
  const record = useRecords(workspace, kind, undefined, id);
  const row = record.data?.items.find(item => item.record_id === id);
  const evidence = strings(row?.evidence_refs);
  if (!row) return <ReadState workspace={workspace} resource={record} />;
  const title = kind === "events" ? "事件详情" : "资产详情";
  function close() {
    if (kind === "assets") c.go({ gasAssetId: undefined, gasEventId: undefined, gasObservation: undefined, gasSection: "events", gasStep: undefined, topic: undefined, gasMap: "gis" });
    else c.go({ gasEventId: undefined, gasSection: "events" });
  }
  return <article className="gas-sprint-record-detail" aria-label={title} data-testid="gas-m2-detail-drawer" data-record-id={id}>
    <div className="gas-sprint-detail-head">
      <div><span className="gas-sprint-kind">{title}</span><h3>{recordTitle(row)}</h3></div>
      <button type="button" aria-label={c.route.gasAssetId && c.route.gasEventId ? "返回事件详情" : "返回中控"} onClick={close}>
        {c.route.gasAssetId && c.route.gasEventId ? "返回事件" : "返回中控"}
      </button>
    </div>
    <AssetContext id={id} />
    <div className="gas-sprint-detail-meta"><span>模拟管网 · {workspace.binding?.version}</span>
      <button type="button" onClick={c.focusTopology}>在管网示意图中定位</button></div>
    <dl className="gas-fields">
      {displayFields.filter(key => Object.hasOwn(row, key)).map(key => <div key={key}><dt>{labels[key]}</dt>
        <dd>{showField(key, row[key])}</dd></div>)}
    </dl>
    <RelatedRecords row={row} workspace={workspace} />
    <details className="gas-m2-provenance"><summary>编号与来源</summary>
      <p><code>{id}</code></p>
      {evidence.length > 0 ? <ul>{evidence.map(ref => <li key={ref}><code>{ref}</code></li>)}</ul> : <p>没有单独的证据编号。</p>}
    </details>
  </article>;
}
