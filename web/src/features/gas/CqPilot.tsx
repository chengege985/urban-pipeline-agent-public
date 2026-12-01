import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AmapMap, AmapSdk } from "./amapLoader";
import { GasApiError } from "./engineeringApi";
import { useGasCockpit } from "./GasCockpitProvider";
import { useGasRead } from "./useGasRead";
import { addCqAmapImagery } from "./cqAmapImagery";
import { CQ_GEO, type CqGeoPoint } from "./cqGeoCoordinates";
import { CurrentObjectPanel } from "./CurrentObjectPanel";
import "./cq-pilot.css";

type Scope = "main" | "site";
type Point = [number, number];
type Node = { id: string; name: string; label: string; kind: string; x: number; y: number; dx: number; dy: number };
type Pipe = { id: string; a: string; b: string; kind: string; category: string; via: Point[] };
type Reference = { record_id: string; source: object; original: { k_mm: number }; parameters: {
  material_family: string | null; inner_diameter_mm: number; outer_diameter_mm: number | null; length_m: number };
  history: { statistics: Record<string, { statistic: { count: number; reporting_year: number; unit: string } | null }> };
  knowledge: { topic: { topic: string }; case: { source_ref: string } }[] };
type Population =
  | { status: "estimated"; identity: string; reference_date: string; model_residential_buildings: number;
      derived_rates: { dwellings_per_residential_building: number; persons_per_private_household: number;
        residents_per_residential_building: number };
      estimated_households: number; estimated_households_rounded: number;
      estimated_residents: number; estimated_residents_rounded: number;
      assumptions: string[]; sources: { program: string; fields: string[]; url: string }[] }
  | { status: "unavailable"; reason: string };
type Area = { scope: Scope; name: string; version: string; w: number; h: number; source: string; nodes: Node[]; pipes: Pipe[];
  references: Record<string, Reference>; risk: { missing: [string, string, string][] }; monitoring: { missing: null; events: [] };
  population: Population; hydraulics: { reason: string };
  recovery: { year: number; scope: string; duration_hms: string; customer_minutes: number; source: string } | null };
type Option = { duration: number; node_hours: number; target_hours: number; resident_hours: number | null;
  resilience: number; curve: [number, number][] };
type Residents = { status: string; identity: string; affected_residential_buildings: number;
  affected_residents: number; affected_residents_rounded: number; total_estimated_residents: number;
  assumptions: string[]; sources: { program: string; fields: string[]; url: string }[] } | null;
type Scenario = { version: string; pipe: string; baseline: number; restored: number; total: number; affected: number;
  lost: string[]; window: number; a: Option; b: Option; residents: Residents };
type Reading = { asset_id: string; version: string; status: string; inlet_bar: number | null; outlet_bar: number | null; flow_kg_s: number | null; result_sha256: string };
type Inspection = {version: string; scope: Scope; task: string; object: Pipe | Node | null; risk: Area["risk"] | null; reference: Reference["knowledge"]};
type CqChannelEvent = { kind: "limit_exceeded" | "data_missing"; at: string; cause: string;
  previous_state: string; value?: number; unit: string; reason?: string; last_reference?: number;
  source_junction?: number; source_pipe?: number };
type CqChannel = { asset_id: string; sensor_id: string; metric: "pressure" | "flow"; unit: string;
  value: number | null; lower: number | null; upper: number | null; state: string;
  source: { dataset: string; record: string; snapshot: string }; events: CqChannelEvent[] };
type CqCategoryStat = { cohort: string; event_kind: string; year: number; count: number; denominator: number; source_ref: string };
type CqCase = { title: string; date: string; mechanism_summary: string; report_number: string; source_ref: string;
  evidence_topics: Array<{ evidence_id: string; topic: string; section: string; summary: string; source_ref: string }> } | null;
type CqMonitoring = { status: string; data_mode: string; dataset_id: string; dataset_version: string;
  result_sha256: string; window_start: string; evaluated_at: string; cadence_seconds: number;
  band: { metric: string; unit: string; lower: number; upper: number };
  census: { exceedance: number; missing: number; objects: number };
  alert_anchor_scope?: "site";
  evidence: { category_stats: CqCategoryStat[]; case: CqCase }; channels: CqChannel[] };
type CqFeedFilter = "all" | "exceedance" | "missing";
type CqFeedRow = { id: string; assetId: string; metric: "pressure" | "flow"; kind: "limit_exceeded" | "data_missing";
  cause: string; at: string; value: number | null; unit: string; reason?: string };
const base = "/api/v1/gas/engineering/research-pilot/cq/";
async function get<T>(path: string, signal?: AbortSignal) {
  const res = await fetch(base + path, {signal, credentials: "same-origin", cache: "no-store"});
  if (!res.ok) throw new GasApiError("http", "试点接口暂不可用", res.status);
  return await res.json() as T;
}

const metricName = { pressure: "压力", flow: "流量" } as const;
// Localized presentation for external benchmark evidence. Underlying ids stay in the data
// for audit; the UI never shows foreign place names or claims an external event happened locally.
const cohortName: Record<string, string> = { MAIN: "干管", SERVICE: "入户支管" };
const topicName: Record<string, string> = {
  "ntsb:topic:consequences": "事故后果",
  "ntsb:topic:emergency_response": "应急响应",
  "ntsb:topic:engineering_management": "工程管理",
  "ntsb:topic:operating_procedure": "操作规程",
  "ntsb:topic:overpressure_protection": "过压保护",
  "ntsb:topic:pressure_control": "压力控制",
};
function buildCqFeed(report: CqMonitoring | null | undefined, filter: CqFeedFilter): CqFeedRow[] {
  const rows: CqFeedRow[] = [];
  for (const channel of report?.channels ?? []) {
    for (const event of channel.events) {
      if (filter === "exceedance" && event.kind !== "limit_exceeded") continue;
      if (filter === "missing" && event.kind !== "data_missing") continue;
      rows.push({
        id: `${channel.asset_id}:${channel.sensor_id}:${event.kind}:${event.at}`,
        assetId: channel.asset_id, metric: channel.metric, kind: event.kind,
        cause: event.cause, at: event.at, value: event.value ?? channel.value,
        unit: channel.unit, reason: event.reason,
      });
    }
  }
  return rows;
}

function cqClock(iso: string) {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function cqReadingText(row: CqFeedRow) {
  const direction = row.kind === "data_missing" ? "缺数"
    : row.cause === "below_lower" ? "偏低" : "偏高";
  const value = row.kind === "data_missing" ? "" : ` ${row.value} ${row.unit}`;
  return `${metricName[row.metric]}${direction}${value}`;
}

// Cross-scope handoff: a regional (main) alert carries a micro-area object id, so
// the site scope can select it immediately after navigation instead of waiting for
// another click. Module-level because the same CqProvider instance persists across
// the scope change.
let pendingSiteSelection = "";

function usePilot(scope: Scope | undefined) {
  const read = useCallback((signal: AbortSignal) => get<Area>(scope!, signal), [scope]);
  const resource = useGasRead(scope ?? null, read);
  const monRead = useCallback((signal: AbortSignal) => get<CqMonitoring>(scope! + "/monitoring", signal), [scope]);
  const monitoring = useGasRead(scope ?? null, monRead);
  const [id, select] = useState("");
  const [tab, setTab] = useState<"monitoring" | "assets" | "quality">("monitoring");
  const [feedFilter, setFeedFilter] = useState<CqFeedFilter>("all");
  const [run, setRun] = useState<Scenario>();
  const [phase, setPhase] = useState("baseline");
  const [reading, setReading] = useState<Reading>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const area = resource.data;
  const active = useRef(area);
  active.current = area;
  useEffect(() => {
    setRun(undefined); setReading(undefined); setMessage(""); setBusy(false);
    setTab("monitoring"); setPhase("baseline"); setFeedFilter("all");
    if (scope === "site" && pendingSiteSelection) {
      const wanted = pendingSiteSelection;
      pendingSiteSelection = "";
      select(wanted);
    } else {
      select("");
    }
  }, [scope]);
  const node = area?.nodes.find(row => row.id === id);
  const pipe = area?.pipes.find(row => row.id === id);

  async function execute(pipeId: string, a: string, b: string, window: string) {
    if (!area || !a.trim() || !b.trim() || !window.trim()) { setMessage("请输入两个恢复时长和共同评价窗口。"); return; }
    setBusy(true); setMessage(""); setRun(undefined);
    try {
      const params = new URLSearchParams({pipe: pipeId, a, b, window, version: area.version});
      const result = await get<Scenario>(scope + "/scenario?" + params);
      if (active.current !== area) return;
      if (result.version !== area.version || result.pipe !== pipeId) throw new Error();
      setRun(result); select(pipeId); setPhase("outage");
    } catch { if (active.current === area) setMessage("推演未完成，请核对时间范围、管段及数据版本。"); }
    finally { if (active.current === area) setBusy(false); }
  }
  async function baseline(pipeId: string) {
    if (!area) return;
    setBusy(true); setMessage(""); setReading(undefined);
    try {
      const result = await get<Reading>(scope + "/research-baseline?" + new URLSearchParams({pipe:pipeId}));
      if (active.current !== area) return;
      if (result.version !== area.version || result.asset_id !== pipeId) throw new Error();
      setReading(result);
    } catch { if (active.current === area) setMessage("独立研究模型工况暂不可用。"); }
    finally { if (active.current === area) setBusy(false); }
  }
  return { resource, area, id, node, pipe, select, run, phase, setPhase, tab, setTab, busy, execute, baseline, message,
    monitoring, feedFilter, setFeedFilter,
    reading: reading?.asset_id === id ? reading : undefined };
}
type Pilot = ReturnType<typeof usePilot>;
const Context = createContext<Pilot | null>(null);
export const useCqPilot = () => useContext(Context);
function pilot() {
  const value = useContext(Context);
  if (!value) throw new Error("CQ pilot context required");
  return value;
}
export function CqProvider({scope, children}: {scope?: Scope; children: ReactNode}) {
  const value = usePilot(scope);
  return <Context.Provider value={scope ? value : null}>{children}</Context.Provider>;
}
const print = (value: number | string | null | undefined) => value ?? "无记录";
const readingValue = (value: number | null) => value === null ? "无记录" : Number(value.toPrecision(7)).toString();
// AMap GCJ-02 POI anchors for the illustrative drawing. These locate the
// neighborhood and landmarks only. The prototype pipe routes are not surveyed.
const siteAnchor: Point = [106.523099, 29.532096]; // AMap B0017819SV
function location(area: Area, [x, y]: Point): Point {
  if (area.scope === "site") {
    return [siteAnchor[0] + (x - 250) * .0033 / area.w, siteAnchor[1] - (y - 340) * .00275 / area.h];
  }
  // Pixel anchors M-N07 (红岩), M-N14 (三峡博物馆), M-N26 (新东福花园).
  const u = (163 * (x - 260) - 141 * (y - 211)) / 90031;
  const v = (79 * (x - 260) + 484 * (y - 211)) / 90031;
  const origin: Point = [106.499192, 29.553961]; // AMap B0HU4NIJHR
  const museum: Point = [106.550513, 29.562014]; // AMap B001709RVF
  return [origin[0] + u * (museum[0] - origin[0]) + v * (siteAnchor[0] - origin[0]),
          origin[1] + u * (museum[1] - origin[1]) + v * (siteAnchor[1] - origin[1])];
}
// Verified GCJ-02 coordinate for a pilot node; falls back to the affine map only if an id is missing.
function geoLocation(area: Area, id: string): CqGeoPoint {
  return CQ_GEO[area.scope][id] ?? location(area, area.nodes.find(n => n.id === id) ? [area.nodes.find(n => n.id === id)!.x, area.nodes.find(n => n.id === id)!.y] : [0, 0]);
}
const color = (selected: boolean, lost: boolean) => selected ? "#ffd17d" : lost ? "#9ea0a9" : "#59e9e6";
type MapHandle = { sdk: AmapSdk; map: AmapMap; alive: boolean };
type Overlay = { on(event: string, handler: () => void): void; off(event: string, handler: () => void): void };

function pixelDistance(p: {x:number;y:number}, a: {x:number;y:number}, b: {x:number;y:number}) {
  const dx = b.x-a.x, dy = b.y-a.y;
  const span = dx*dx+dy*dy;
  const fraction = span ? Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/span)) : 0;
  return Math.hypot(p.x-a.x-fraction*dx,p.y-a.y-fraction*dy);
}

function schematicLayout(area: Area, selected: string) {
  const points = [...area.nodes.map(({ x, y }) => [x, y]), ...area.pipes.flatMap(({ via }) => via)];
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const left = Math.min(...xs) - 48, top = Math.min(...ys) - 50;
  const right = Math.max(...xs) + 48, bottom = Math.max(...ys) + 36;
  const occupied = area.nodes.map(n => ({ x: n.x - 7, y: n.y - 7, w: 14, h: 14 }));
  const labels = new Map<string, Point>();
  const nodes = [...area.nodes].sort((a,b) => Number(b.id === selected) - Number(a.id === selected));
  for (const node of nodes) {
    if (node.kind === "连接节点" && node.id !== selected) continue;
    const w = [...node.label].reduce((width, letter) => width + (/[0-9A-Za-z]/.test(letter) ? 8 : 13), 4), h = 17;
    const candidates = [
      { x: node.x + node.dx - w / 2, y: node.y + Math.min(node.dy, -10) - h, w, h },
      { x: node.x + 10, y: node.y - h / 2, w, h }, { x: node.x - w - 10, y: node.y - h / 2, w, h },
      { x: node.x - w / 2, y: node.y + 10, w, h },
      { x: node.x + 9, y: node.y - h - 9, w, h }, { x: node.x - w - 9, y: node.y - h - 9, w, h },
      { x: node.x + 9, y: node.y + 9, w, h }, { x: node.x - w - 9, y: node.y + 9, w, h },
    ];
    const box = candidates.find(box => box.x >= left && box.y >= top && box.x+w <= right && box.y+h <= bottom
      && !occupied.some(other => box.x < other.x+other.w && box.x+w > other.x && box.y < other.y+other.h && box.y+h > other.y));
    if (box) {
      labels.set(node.id, [box.x + w/2,box.y + 13]);
      occupied.push(box);
    }
  }
  return { view: [left,top,right-left,bottom-top].join(" "), labels };
}

export function CqLayer({amap, host, mapStatus, satellite}: {
  amap?: MapHandle; host: HTMLDivElement | null; mapStatus?: "ready" | "loading" | "fallback";
  satellite?: string;
}) {
  const p = pilot();
  const {area, id, select, run, phase} = p;
  const layout = useMemo(() => area && schematicLayout(area, id), [area, id]);
  const viewport = useRef<{ amap: MapHandle; area: Area } | null>(null);
  const [imageryReady, setImageryReady] = useState(false);
  const lost = new Set(phase === "outage" ? run?.lost : []);
  const stopped = (pipe: Pipe) => phase === "outage" && (run?.pipe === pipe.id || (lost.has(pipe.a) && lost.has(pipe.b)));
  const path = (pipe: Pipe, graph: Area) => {
    const a = graph.nodes.find(n => n.id === pipe.a)!, b = graph.nodes.find(n => n.id === pipe.b)!;
    return [[a.x, a.y] as Point, ...pipe.via, [b.x, b.y] as Point];
  };
  useEffect(() => {
    const Line = amap?.sdk.Polyline, Marker = amap?.sdk.Marker;
    if (!amap?.alive || !area || !Line || !Marker) { viewport.current = null; return; }
    if (viewport.current?.amap !== amap || viewport.current.area !== area) {
      const points = area.nodes.map(n => geoLocation(area, n.id));
      const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      const [west, east, south, north] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const mid = (south + north) / 2;
      const lonSpan = east - west, latSpan = (north - south) / Math.cos(mid * Math.PI / 180);
      const width = Math.max((host?.clientWidth ?? 740) - 96, 120);
      const height = Math.max((host?.clientHeight ?? 470) - 90, 100);
      const zoom = Math.min(area.scope === "main" ? 15 : 18,
        Math.floor(Math.log2(360 / 256 * Math.min(width / lonSpan, height / latSpan))));
      amap.map.setZoomAndCenter(zoom, [(west + east) / 2, mid]);
      viewport.current = { amap, area };
    }
    const entries: [Overlay, () => void][] = [];
    const paths = area.pipes.map(pipe => ({ pipe, points:[geoLocation(area, pipe.a), geoLocation(area, pipe.b)] }));
    for (const {pipe, points} of paths) {
      const overlay = new Line({path:points, strokeColor:color(pipe.id === id, stopped(pipe)), bubble:false,
        strokeWeight:pipe.id === id ? 7 : 4, strokeStyle:stopped(pipe) ? "dashed" : "solid", zIndex:22, cursor:"pointer"}) as Overlay;
      entries.push([overlay, () => select(pipe.id)]);
    }
    for (const node of area.nodes) {
      const marker = document.createElement("span");
      marker.className = "cq-node";
      marker.dataset.object = node.id;
      marker.dataset.selected = String(id === node.id);
      marker.style.setProperty("--cq-point", color(id === node.id, lost.has(node.id)));
      const label = document.createElement("span");
      label.className = "cq-node-label";
      label.textContent = node.label;
      marker.dataset.label = "default";
      marker.append(label);
      const overlay = new Marker({position:geoLocation(area,node.id), anchor:"center", content:marker, bubble:false, zIndex:id === node.id ? 40 : 31,
        title:node.name, cursor:"pointer"}) as Overlay;
      entries.push([overlay, () => select(node.id)]);
    }
    entries.forEach(([o,f]) => o.on("click",f));
    const overlays = entries.map(([overlay]) => overlay);
    amap.map.add(overlays);
    const selectNearbyPipe = (event: MouseEvent) => {
      if (!host || (event.target instanceof Element && event.target.closest(".cq-node"))) return;
      const rect = host.getBoundingClientRect();
      const pixel = { x:event.clientX-rect.left, y:event.clientY-rect.top };
      let best = 8, match: string | undefined;
      for (const row of paths) {
        const projected = row.points.map(point => amap.map.lngLatToContainer(point));
        for (let i=1; i<projected.length; i++) {
          const distance = pixelDistance(pixel,projected[i-1],projected[i]);
          if (distance < best) { best = distance; match = row.pipe.id; }
        }
      }
      if (match) select(match);
    };
    host?.addEventListener("click", selectNearbyPipe, true);
    return () => {
      entries.forEach(([o,f]) => o.off("click",f));
      host?.removeEventListener("click", selectNearbyPipe, true);
      if (amap.alive) amap.map.remove(overlays);
    };
  }, [amap, area, host, id, run, phase, select]);
  useEffect(() => {
    setImageryReady(false);
    if (!amap || !satellite || !area) return;
    return addCqAmapImagery(amap.sdk, amap.map, satellite, () => setImageryReady(true), () => amap.alive);
  }, [amap, satellite, area]);
  if (!area) return <div className="cq-status">{p.resource.error ? <button onClick={p.resource.retry}>重试试点数据</button> : "正在读取试点数据…"}</div>;
  return <>
    {!amap && <svg className="cq-schematic" viewBox={layout?.view} aria-label="试点管网示意">
      {area.pipes.map(pipe => <g key={pipe.id} role="button" tabIndex={0} aria-label={pipe.id} onClick={() => select(pipe.id)}
        onKeyDown={event => { if (event.key === "Enter") select(pipe.id); }}>
        <polyline points={path(pipe,area).map(point => point.join(",")).join(" ")} fill="none" stroke="transparent" strokeWidth="15" />
        <polyline points={path(pipe,area).map(point => point.join(",")).join(" ")} fill="none" stroke={color(id === pipe.id, stopped(pipe))}
          strokeDasharray={stopped(pipe) ? "7 5" : undefined} strokeWidth={id === pipe.id ? 6 : 3} />
      </g>)}
      {area.nodes.map(node => <g key={node.id} role="button" tabIndex={0} aria-label={node.name}
        onClick={() => select(node.id)} onKeyDown={event => { if (event.key === "Enter") select(node.id); }}>
        <circle cx={node.x} cy={node.y} r={node.kind === "连接节点" ? 4 : 6} fill={color(id === node.id,lost.has(node.id))} />
        {layout?.labels.has(node.id) && <text x={layout.labels.get(node.id)![0]} y={layout.labels.get(node.id)![1]}
          data-selected={id === node.id}>{node.label}</text>}
      </g>)}
    </svg>}
    <span className="cq-status" data-imagery-ready={imageryReady}>{area.name} · {area.nodes.length} 节点 / {area.pipes.length} 管段
      {mapStatus === "loading" ? " · 底图加载中" : mapStatus === "fallback" ? " · 离线管网" : " · 管网线位"}</span>
  </>;
}

export function CqSummary() {
  const p = pilot();
  const entityCount = p.area ? p.area.nodes.length + p.area.pipes.length : "—";
  const census = p.monitoring.data?.census;
  const cards = [["管网实体",entityCount,"当前层级的节点及管段","assets"],
    ["登记资产",entityCount,"当前试点资产","assets"], ["监测越限",census?.exceedance ?? "—","稳态评估越限记录","monitoring"],
    ["缺测记录",census?.missing ?? "—","源数据时序缺测记录","monitoring"], ["演练阶段",p.run ? 3 : "—","基准 / 中断 / 假设恢复","quality"]] as const;
  return <section className="gas-summary-rail" aria-label="燃气运行指标">
    {cards.map(([label,value,detail,tab]) => <button type="button" className="gas-summary-card" key={label} onClick={() => p.setTab(tab)}>
      <span className="gas-summary-label">{label}</span><strong>{value}</strong><small>{detail}</small>
    </button>)}
  </section>;
}

export function CqCitySummary({fallback}: {fallback: ReactNode}) {
  const c = useGasCockpit();
  const read = useCallback((signal: AbortSignal) => get<Area>("main", signal), []);
  const {data} = useGasRead(c.route.gasMap === "gis" && !c.route.gasDistrictId ? "cq-city-summary" : null, read);
  if (!data) return fallback;
  const count = data.nodes.length + data.pipes.length;
  const open = () => c.go({cqScope:"main",gasDistrictId:"500103",gasMap:"gis"});
  return <section className="gas-summary-rail" aria-label="燃气运行指标">
    { [["管网实体",count,"渝中试点节点及管段"],["登记资产",count,"全市仅汇总已启用试点，不重复计入下钻范围"],
      ["监测越限","—","进入试点查看稳态评估"],["缺测记录","—","进入试点查看缺测记录"],["演练阶段","—","进入渝中试点执行"]].map(([label,value,detail]) =>
      <button type="button" key={label} className="gas-summary-card" onClick={open}>
        <span className="gas-summary-label">{label}</span><strong>{value}</strong><small>{detail}</small>
      </button>)}
  </section>;
}

export function CqLeft() {
  const p = pilot();
  const c = useGasCockpit();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("pipe");
  const area = p.area;
  if (!area) return <p>{p.resource.error ? "试点数据暂不可用。" : "正在读取数据…"}</p>;
  const name = (id: string) => area.nodes.find(node => node.id === id)?.name ?? id;
  const items = kind === "pipe" ? area.pipes.map(row => [row.id, name(row.a) + " → " + name(row.b)]) : area.nodes.map(row => [row.id,row.name]);
  return <div className="cq-panel">
    <div className="gas-cuv-links">
      <button onClick={() => p.setTab("monitoring")} aria-pressed={p.tab === "monitoring"}>监测预警</button>
      <button onClick={() => p.setTab("assets")} aria-pressed={p.tab === "assets"}>资产目录</button>
      <button onClick={() => p.setTab("quality")} aria-pressed={p.tab === "quality"}>资料质量</button>
    </div>
    {p.tab === "assets" ? <>
      <div className="gas-cuv-links"><button onClick={() => setKind("pipe")}>管段</button><button onClick={() => setKind("node")}>节点</button></div>
      <input aria-label="搜索试点资产" value={query} onChange={e => setQuery(e.target.value)} placeholder="编号或地点" />
      {items.filter(row => row.join(" ").toLowerCase().includes(query.trim().toLowerCase())).map(([id,label]) =>
        <button className="cq-list-row" key={id} aria-pressed={id === p.id} onClick={() => p.select(id)}>{id} · {label}</button>)}
    </> : p.tab === "quality" || c.mode === "risk" ? <>
      <h3>资料覆盖与风险依据</h3>
      <p>拓扑与管段类别已登记，历史事件与材料按类别参考，风险依据已部分核验。</p>
      <details><summary>评分缺项</summary><ul>{area.risk.missing.map(([code,label,needs]) => <li key={code}>{code} {label} · {needs}</li>)}</ul></details>
    </> : <>
      <h3>监测与计算工况</h3>
      {area.scope === "main" && p.monitoring.data?.alert_anchor_scope === "site" &&
        <p className="gas-window-note">以下预警来自渝中微小区研究基准，点击预警进入新东福花园查看。</p>}
      <div className="gas-alert-toolbar">
        <div role="group" aria-label="筛选预警">
          {([["all", "分类"], ["exceedance", "越限"], ["missing", "缺测"]] as const).map(([id, label]) =>
            <button type="button" key={id} aria-pressed={p.feedFilter === id} onClick={() => p.setFeedFilter(id)}>{label}</button>)}
        </div>
      </div>
      <div className="gas-alert-list" role="list" aria-label="监测预警列表">
        {buildCqFeed(p.monitoring.data, p.feedFilter).map(row => {
          const openAlert = () => {
            if (area.scope === "main") {
              pendingSiteSelection = row.assetId;
              c.go({cqScope: "site", gasDistrictId: "500103", gasMap: "gis"});
            } else {
              p.select(row.assetId);
            }
          };
          return <div role="listitem" key={row.id} className="gas-alert-item">
            <button type="button" className="gas-alert-row" aria-pressed={row.assetId === p.id} onClick={openAlert}>
              <span className="gas-alert-level">{row.kind === "limit_exceeded" ? "越限" : "缺数"}</span>
              <strong>{cqReadingText(row)}</strong>
              <small>{row.assetId} · {cqClock(row.at)}</small>
              <small>{row.reason ?? (row.cause === "below_lower" ? "读数低于服务区稳态下限" : "读数高于服务区稳态上限")}</small>
            </button>
          </div>;})}
        {!buildCqFeed(p.monitoring.data, p.feedFilter).length && <p className="gas-window-note">当前筛选没有预警。</p>}
      </div>
      {area.scope === "site" && <details>
        <summary>选中管段稳态工况回放</summary>
        <button disabled={!p.pipe || p.busy} onClick={() => p.pipe && void p.baseline(p.pipe.id)}>计算工况回放</button>
        {p.reading && <p>模型计算 · {p.reading.status === "ok" ? `入口 ${readingValue(p.reading.inlet_bar)} bar(g)，出口 ${readingValue(p.reading.outlet_bar)} bar(g)，质量流量 ${readingValue(p.reading.flow_kg_s)} kg/s` : "水力基准暂不可用"}</p>}
      </details>}
    </>}
    <p role="status">{p.message}</p>
  </div>;
}

export function CqRight() {
  const p = pilot();
  const c = useGasCockpit();
  const [a,setA] = useState("");
  const [b,setB] = useState("");
  const [window,setWindow] = useState("");
  const area = p.area;
  if (!area) return null;
  const ref = p.pipe && area.references[p.pipe.category];
  const nodeName = (id: string) => area.nodes.find(row => row.id === id)?.name ?? id;
  const links = p.node ? area.pipes.filter(row => row.a === p.id || row.b === p.id) : [];
  const exportData = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify({area, selected:p.id, scenario:p.run, research:p.reading}, null, 2)], {type:"application/json"}));
    link.download = `重庆试点-${area.scope}-${area.version.slice(0,12)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const objectChannels = p.monitoring.data?.channels.filter(ch => ch.asset_id === p.id) ?? [];
  const report = p.monitoring.data;
  if (!p.node && !p.pipe) {
    return <CurrentObjectPanel scope={area.scope === "main" ? "main" : "site"} />;
  }
  return <div className="cq-panel">
    <h3>{p.node?.name ?? p.pipe?.id ?? "选择地图对象"}</h3>
    {objectChannels.length > 0 && <section aria-label="实时监测">
      <p>监测状态 · {objectChannels.every(ch => ch.state === "normal") ? "运行正常" : "需要关注"}</p>
      <dl className="gas-fields">
        {objectChannels.map(ch => <div key={ch.sensor_id}><dt>{metricName[ch.metric]}{ch.state === "data_missing" ? "（缺测）" : ""}</dt>
          <dd>{ch.value === null ? "暂无有效读数" : `${ch.value} ${ch.unit}`}</dd></div>)}
      </dl>
      {report && <p>服务区压力带 {report.band.lower}–{report.band.upper} {report.band.unit} · 评估窗口 {cqClock(report.evaluated_at)}</p>}
    </section>}
    {p.node && <><p>{p.node.id} · {p.node.kind}</p>
      {links.map(row => <button className="cq-list-row" key={row.id} onClick={() => p.select(row.id)}>{row.id} · {nodeName(row.a === p.id ? row.b : row.a)}</button>)}
      {p.id === "M-N26" && <button onClick={() => c.go({cqScope:"site"})}>进入新东福花园</button>}
    </>}
    {p.pipe && ref && <>
      <p>{p.pipe.kind} · {nodeName(p.pipe.a)} → {nodeName(p.pipe.b)}</p>
      <dl className="gas-fields">
        <div><dt>材质类别参考</dt><dd>{print(ref.parameters.material_family)}</dd></div>
        <div><dt>样本内径</dt><dd>{print(ref.parameters.inner_diameter_mm)} mm</dd></div>
        <div><dt>样本长度</dt><dd>{print(ref.parameters.length_m)} m</dd></div>
        <div><dt>样本粗糙度</dt><dd>{print(ref.original.k_mm)} mm</dd></div>
        <div><dt>实际长度 / 设计压力</dt><dd>以登记参数为准</dd></div>
      </dl>
      <details><summary>历史类别参考与事故证据</summary>
        {Object.entries(ref.history.statistics).map(([key,{statistic}]) => statistic && <p key={key}>{statistic.reporting_year} 年{key.includes("hazardous") ? "危险" : ""}修复或消除泄漏 {statistic.count.toLocaleString("zh-CN")} 起</p>)}
        {ref.knowledge.map((row,i) => <p key={i}>{row.topic.topic}</p>)}
        <p>类别统计独立于管段事件；原始记录 {ref.record_id}。</p>
      </details>
    </>}
    {(c.mode === "emergency" || p.pipe) && <form onSubmit={event => {
      event.preventDefault();
      if (p.pipe) void p.execute(p.pipe.id,a,b,window);
    }}>
      <h3>单段退出与恢复比较</h3>
      {area.recovery && <details><summary>历史中断参考</summary>
        <p>{area.recovery.year} 年{area.recovery.scope}，历史中断时长 {area.recovery.duration_hms}，累计 {area.recovery.customer_minutes.toLocaleString("zh-CN")} 客户·分钟。</p>
        <p>方案时长由当前评估手动确认。<a href={area.recovery.source} target="_blank" rel="noreferrer">原表 A.2</a></p>
      </details>}
      <label>方案 A 恢复小时<input aria-label="方案 A 恢复小时" value={a} type="number" onChange={e => setA(e.target.value)} /></label>
      <label>方案 B 恢复小时<input aria-label="方案 B 恢复小时" value={b} type="number" onChange={e => setB(e.target.value)} /></label>
      <label>共同评价窗口小时<input aria-label="共同评价窗口小时" value={window} type="number" onChange={e => setWindow(e.target.value)} /></label>
      <button disabled={!p.pipe || p.busy}>计算并比较</button>
    </form>}
    {p.run && <section aria-label="推演结果">
      <h3>{p.run.pipe} 推演结果</h3>
      <div className="gas-cuv-links">{[["baseline","基准"],["outage","研究中断"],["restored","假设恢复"]].map(([key,label]) =>
        <button key={key} type="button" aria-pressed={p.phase === key} onClick={() => p.setPhase(key)}>{label}</button>)}</div>
      <p>新增断连 {p.run.lost.length} 节点 · 影响 {p.run.affected}/{p.run.total} {area.scope === "site" ? "建筑" : "区域节点"}</p>
      {p.run.residents && <p>估算受影响居民 {p.run.residents.affected_residents_rounded} 人（共 {p.run.residents.affected_residential_buildings} 栋，全试点估算 {Math.round(p.run.residents.total_estimated_residents)} 人，非精确停气人数）</p>}
      <p>基准 {p.run.baseline} → 中断 {p.run.baseline-p.run.lost.length} → 恢复 {p.run.restored}</p>
      <svg viewBox="0 0 270 95" aria-label="服务保持率曲线 A 和 B">
        <path d="M12 10 V82 H258" fill="none" stroke="#658093"/>
        {[p.run.a,p.run.b].map((item,i) => <polyline key={i} points={item.curve.map(([time,rate]) => `${12 + time / p.run!.window * 245},${80-rate*67}`).join(" ")}
          fill="none" stroke={i ? "#ffd17d" : "#59e9e6"} strokeWidth="2" strokeDasharray={i ? "5 3" : undefined} />)}
      </svg>
      {[p.run.a,p.run.b].map((item,i) => <p key={i}>方案 {i ? "B" : "A"} · {item.node_hours} 节点·小时 · {item.target_hours} {area.scope === "site" ? "建筑" : "区域"}·小时{item.resident_hours !== null ? ` · 居民·小时 ${item.resident_hours.toFixed(1)}` : ""} · 韧性 {(item.resilience*100).toFixed(1)}%</p>)}
      {area.population.status === "estimated" ? <details><summary>居民估算口径与来源</summary>
        <p>{area.population.model_residential_buildings} 栋模型住宅 · 估算 {area.population.estimated_households_rounded} 个家庭 / {area.population.estimated_residents_rounded} 位居民。</p>
        <p>每栋 {area.population.derived_rates.dwellings_per_residential_building.toFixed(3)} 套公寓 · 每户 {area.population.derived_rates.persons_per_private_household.toFixed(3)} 人。</p>
        {area.population.assumptions.map((line,i) => <p key={i}>{line}</p>)}
        {area.population.sources.map((row,i) => <p key={i}>{row.program} · <a href={row.url} target="_blank" rel="noreferrer">来源</a></p>)}
      </details> : <p>居民估算不适用：{area.population.reason}</p>}
    </section>}
    {report && area.scope === "site" && <details open>
      <summary>数据来源与核验证据</summary>
      {report.evidence.category_stats.map(stat => <p key={stat.cohort + stat.event_kind}>
        {cohortName[stat.cohort] ?? stat.cohort} · {stat.year} 年{stat.event_kind.includes("hazardous") ? "危险" : ""}
        {stat.event_kind.includes("hazardous") ? "" : "修复或消除"}泄漏 {stat.count.toLocaleString("zh-CN")} 起
        （分母 {stat.denominator.toLocaleString("zh-CN")}）
      </p>)}
      {report.evidence.case && <>
        <p>同类低压配气系统过压事故公开案例 · 公开报告编号 {report.evidence.case.report_number}（外部资料，非本地事件）</p>
        {report.evidence.case.evidence_topics.map(topic => <p key={topic.evidence_id}>
          {topicName[topic.topic] ?? topic.topic} · {topic.section}
        </p>)}
      </>}
    </details>}
    <p role="status">{p.message}</p>
    <button onClick={exportData}>导出试点数据与证据</button>
  </div>;
}

export function CqAssistant() {
  const p = pilot();
  const [question,setQuestion] = useState("");
  const [answer,setAnswer] = useState<string[]>([]);
  const [pending,setPending] = useState(false);
  return <form className="cq-panel" onSubmit={async event => {
    event.preventDefault();
    const area = p.area;
    if (!area || !question.trim() || pending) return;
    const explicit = question.toUpperCase().match(/[MB]-[NP]\d{2}/)?.[0];
    const id = explicit ?? p.id;
    const pipe = area.pipes.find(row => row.id === id);
    const node = area.nodes.find(row => row.id === id);
    if (pipe || node) p.select(id);
    const impact = /影响|恢复|比较|推演/.test(question);
    const evidence = /事故|证据|依据/.test(question);
    const quality = /资料|质量|风险|核验/.test(question);
    setPending(true); setAnswer([]);
    try {
      let result: string, tool: string;
      if (impact) {
        const confirmed = p.run?.pipe === id ? p.run : undefined;
        if (!confirmed) {
          setAnswer(["请在当前对象面板确认管段、恢复时长及评价窗口，执行后可查询同一结果。"]);
          return;
        }
        tool = "scenario";
        const params = new URLSearchParams({pipe:id, a:String(confirmed.a.duration), b:String(confirmed.b.duration),
          window:String(confirmed.window), version:area.version});
        const run = await get<Scenario>(area.scope + "/scenario?" + params);
        if (run.version !== area.version || run.pipe !== id) throw new Error();
        result = `实际图计算：新增断连 ${run.lost.length} 节点；A/B 累计 ${run.a.node_hours}/${run.b.node_hours} 节点·小时。`;
      } else {
        const task = evidence ? "evidence" : quality ? "quality" : "asset";
        tool = "inspect/" + task;
        const checked = await get<Inspection>(area.scope + "/inspect?" + new URLSearchParams({asset:id,task,version:area.version}));
        if (checked.version !== area.version || checked.scope !== area.scope || checked.task !== task
          || (checked.object && checked.object.id !== id)) throw new Error();
        const object = checked.object;
        result = checked.risk ? `风险依据已部分核验；${checked.risk.missing.length} 类指标依赖运营资料。`
          : evidence ? checked.reference.map(row => topicName[row.topic.topic] ?? row.topic.topic).join("；") || "当前对象无匹配的事故知识主题。"
          : object && "a" in object ? `${object.id} 连接 ${object.a} 与 ${object.b}。`
          : object ? `${object.id} · ${object.name} · ${object.kind}` : "请在当前范围选择有效对象。";
      }
      setAnswer([`C · ${area.name} / ${id || "待选对象"}`, `U · ${tool} · ${result}`,
        `V · 数据版本 ${area.version.slice(0,12)}。类别参考及连通性适用于当前评估。`]);
    } catch { setAnswer(["工具查询未通过对象或版本核验，请在当前范围重新选择对象。"]); }
    finally {setPending(false);}
  }}>
    <h3>智能问答</h3>
    <input aria-label="试点问答" value={question} onChange={e => setQuestion(e.target.value)} />
    <button disabled={pending}>查询</button>
    {answer.map(line => <p key={line}>{line}</p>)}
  </form>;
}
