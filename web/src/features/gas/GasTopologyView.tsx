import { GasGisView } from "./GasGisView";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useGasCockpit } from "./GasCockpitProvider";
import { DEFAULT_VIEWPORT, fitGasMapping, zoomGasViewport } from "./cockpitModel";
import { GAS_NODE_LABELS } from "./assetRecords";
import { GasReadError } from "./GasDetails";
import type { GasDrillComparison, GasSyntheticScenario } from "../../shared/contracts/platform";
import type { GasNode } from "./types";

type SpatialMode = "2d" | "2.5d" | "3d";
type Point = { x: number; y: number };

function nodeLift(type: GasNode["node_type"], mode: SpatialMode) {
  if (mode === "2d") return 0;
  const scale = mode === "3d" ? 2.8 : 1;
  if (type === "source") return 46 * scale;
  if (type === "regulator") return 34 * scale;
  if (type === "valve") return 24 * scale;
  return 14 * scale;
}

function projectGround(x: number, y: number, mode: SpatialMode): Point {
  if (mode === "2d") return { x, y };
  const dx = x - 500;
  const dy = y - 320;
  if (mode === "2.5d") return { x: 500 + (dx - dy) * 0.78, y: 340 + (dx + dy) * 0.38 };
  const yaw = 0.9;
  const rx = dx * Math.cos(yaw) - dy * Math.sin(yaw);
  const ry = dy * Math.cos(yaw);
  return { x: 520 + rx, y: 390 + ry * 0.34 };
}

function fitSpatial(points: Point[], mode: SpatialMode) {
  if (mode === "2d" || points.length === 0) return (point: Point) => point;
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const width = Math.max(maxX - minX, 1);
  const height = Math.max(maxY - minY, 1);
  const scale = Math.min(820 / width, mode === "3d" ? 300 / height : 390 / height);
  const offsetX = 90 + (820 - width * scale) / 2 - minX * scale;
  const offsetY = (mode === "3d" ? 210 : 150) + (mode === "3d" ? 300 : 390) - height * scale - minY * scale;
  return (point: Point) => ({ x: point.x * scale + offsetX, y: point.y * scale + offsetY });
}

const spatialCopy: Record<SpatialMode, string> = {
  "2d": "平面 · 虚线表示管段，不代表真实气流",
  "2.5d": "沙盘 · 节点立了起来",
  "3d": "立体 · 高度抬升显示",
};

export function GasTopologyView({ drill, comparison, highlighted = "after" }: {
  drill?: GasSyntheticScenario; comparison?: GasDrillComparison; highlighted?: "before" | "after";
}) {
  const c = useGasCockpit();
  const value = c.caseView.data;
  const svg = useRef<SVGSVGElement>(null);
  const [viewport, setViewport] = useState(DEFAULT_VIEWPORT);
  const [spatialMode, setSpatialMode] = useState<SpatialMode>("2d");
  useEffect(() => {
    if (c.route.gasStep === "explain" || c.route.gasStep === "impact") setSpatialMode("2.5d");
  }, [c.route.gasStep, c.route.gasEventId, c.route.gasAssetId]);
  const pan = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
  const active = c.timelineEvents[c.timeline.index];
  const current = comparison ? comparison[highlighted].report?.scenario : drill;
  const pinned = current ?? comparison?.before.report?.scenario ?? comparison?.after.report?.scenario;
  const showDrill = comparison !== undefined || current?.transition.current_status === "analyzed";
  const ready = showDrill && Boolean(value) && pinned?.source.network_content_sha256 === value?.evidence.network_content_sha256;
  const analysis = ready ? current?.analysis : undefined;
  const impact = analysis?.impact;
  const graph = analysis?.graph;
  const excluded = new Set(graph?.excluded_edge_ids ?? (impact ? [impact.fault_edge_id] : []));
  const alternate = new Set(graph?.alternative_path_edge_ids);
  const sourcedParts = graph?.scenario.components.filter(group => group.source_ids.length) ?? [];
  const partitions = new Map(sourcedParts.length > 1 ? sourcedParts.flatMap((group, index) =>
    group.node_ids.map(id => [id, index + 1] as const)) : []);
  const drillEdges = new Set(impact?.affected_edge_ids);
  const selectedEdges = new Set(c.mapping.edgeIds), selectedNodes = new Set(c.mapping.nodeIds);
  const linkedEdges = new Set(c.eventMapping.edgeIds), linkedNodes = new Set(c.eventMapping.nodeIds);
  const isolationIndex = c.timelineEvents.findIndex((item) => item.kind === "given_isolation");
  const replayFaults = value ? isolationIndex >= 0 && c.timeline.index >= isolationIndex ? value.isolation_plan.disabled_edge_ids : value.scenario.fault_edge_ids : [];
  const objectBound = Boolean(c.route.gasAssetId || c.route.gasEventId);
  const relatedEventIds = new Set((c.events.data?.items ?? [])
    .filter((item) => !c.route.gasEventId || item.event_id === c.route.gasEventId)
    .filter((item) => !c.route.gasAssetId || (item.asset_ids ?? []).includes(c.route.gasAssetId))
    .map((item) => item.event_id));
  const phase = objectBound ? c.timelineEvents.find((item) => relatedEventIds.has(item.event_id)) ?? null : active ?? null;
  const showCaseFaults = !objectBound || (phase != null && (phase.kind === "given_fault" || phase.kind === "given_isolation"));
  const unreachable = new Set(showDrill ? impact?.newly_unreachable_node_ids : showCaseFaults ? phase?.current_unreachable_node_ids : undefined);
  const disabledEdges = showDrill ? excluded : showCaseFaults ? new Set(replayFaults) : new Set<string>();
  const signature = c.mapping.edgeIds.join("|") + ":" + c.mapping.nodeIds.join("|");
  const context = comparison ? comparison.comparison_sha256 + "/" + highlighted : analysis?.analysis_sha256 ?? "";
  const previousContext = useRef("");
  const spatial = useMemo(() => {
    if (!value) return null;
    const raw = value.nodes.map((node) => {
      const ground = projectGround(node.layout.x, node.layout.y, spatialMode);
      return { id: node.node_id, type: node.node_type, ground };
    });
    const fit = fitSpatial(raw.map((item) => item.ground), spatialMode);
    const placed = raw.map((item) => {
      const ground = fit(item.ground);
      const lift = nodeLift(item.type, spatialMode);
      const lean = spatialMode === "3d" ? lift * 0.22 : 0;
      return { id: item.id, ground, top: { x: ground.x + lean, y: ground.y - lift } };
    });
    const grounds = placed.map((item) => item.ground);
    const minX = Math.min(...grounds.map((point) => point.x));
    const maxX = Math.max(...grounds.map((point) => point.x));
    const minY = Math.min(...grounds.map((point) => point.y));
    const maxY = Math.max(...grounds.map((point) => point.y));
    return {
      byId: new Map(placed.map((item) => [item.id, item])),
      floor: { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 + (spatialMode === "3d" ? 18 : 8), rx: (maxX - minX) / 2 + 36, ry: (maxY - minY) / 2 + 22 },
    };
  }, [value, spatialMode]);
  useEffect(() => {
    if (!value) return;
    const changed = context !== previousContext.current;
    previousContext.current = context;
    if (changed && showDrill) {
      setViewport(impact && sourcedParts.length < 2
        ? fitGasMapping(value, { edgeIds: [...excluded, ...alternate], nodeIds: impact.newly_unreachable_node_ids, unmappedIds: [] })
        : DEFAULT_VIEWPORT);
    } else {
      setViewport(signature === ":" ? DEFAULT_VIEWPORT : fitGasMapping(value, c.mapping));
    }
  }, [value, signature, c.focusRevision, context]);
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const matrix = element.getScreenCTM();
      const point = matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : { x: 500, y: 320 };
      setViewport((current) => zoomGasViewport(current, event.deltaY > 0 ? .92 : 1.08, point));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [Boolean(value), c.route.gasMap]);
  const point = (event: ReactPointerEvent<SVGSVGElement>) => {
    const matrix = event.currentTarget.getScreenCTM();
    return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : { x: event.clientX, y: event.clientY };
  };
  if (c.route.gasMap === "gis" || c.route.cqScope) return <GasGisView />;
  return <div className="gas-topology-shell" data-testid="gas-topology-view" data-case-id={value?.case_id ?? "unknown"}>
    <div className="gas-map-toolbar"><span className="gas-map-toolbar-title">{value ? `${value.counts.nodes} 拓扑节点 / ${value.counts.pipes} 管段` : "拓扑数据尚未就绪"}<span className={`gas-mode-pill is-${c.mode}`}>{({ overview: "全网总览", risk: "风险聚焦 · 模型未接入", emergency: "隔离与图影响视角" })[c.mode]}</span></span>
      <span className="gas-map-toolbar-actions"><button type="button" aria-label="放大合成拓扑" onClick={() => setViewport((current) => zoomGasViewport(current, 1.15))} disabled={!value}>＋</button>
        <button type="button" aria-label="缩小合成拓扑" onClick={() => setViewport((current) => zoomGasViewport(current, .85))} disabled={!value}>－</button>
        <button type="button" onClick={() => setViewport(DEFAULT_VIEWPORT)} disabled={!value}>适配视图</button>
        <span className="gas-spatial-mode-group" role="group" aria-label="合成空间视图">
          {(["2d", "2.5d", "3d"] as const).map((mode) => (
            <button key={mode} type="button" aria-pressed={spatialMode === mode} data-testid={"gas-spatial-mode-" + mode.replace(".", "-")}
              onClick={() => setSpatialMode(mode)}>{mode === "2d" ? "平面" : mode === "2.5d" ? "沙盘" : "立体"}</button>
          ))}
        </span>
      </span></div>
    <div className="gas-map-legend"><span><i className="gas-swatch-line" />正常管段</span><span><i className="gas-swatch-line gas-swatch-fault" />故障或关阀</span>
      <span><i className="gas-swatch-dot source" />气源</span><span><i className="gas-swatch-diamond" />阀门</span><span className="gas-swatch-regulator">调压</span><span className="gas-legend-note">{spatialCopy[spatialMode]} · 不是真实高程</span></div>
    {showDrill && <div className="gas-drill-map-caption" role="status" data-testid="gas-drill-overlay" data-ready={ready}
      data-comparison-sha={comparison?.comparison_sha256} data-comparison-side={comparison ? highlighted : undefined}
      data-analysis-sha={analysis?.analysis_sha256} data-revision={current?.transition.revision}>
      {ready ? <>DEMO · {comparison ? (highlighted === "before" ? "对比前侧 · " : "对比后侧 · ") : ""}
        {current ? <>演练 r{current.transition.revision} · 虚线为排除图边。
          {alternate.size > 0 ? " 点线为替代路径。" : ""}
          {sourcedParts.length > 1 ? " 分区描边区分独立气源连通组。" : ""}</> : "同源基线"}</>
        : <>当前拓扑与演练证据尚未对齐，未叠加分析结果。</>}
    </div>}
    <div className="gas-map-canvas" data-testid="gas-central-view">
      <div className={"gas-spatial-stage is-" + spatialMode.replace(".", "_")} data-spatial-mode={spatialMode} data-testid="gas-synthetic-spatial-stage">
        <span className="gas-spatial-demo-badge" role="status">管网拓扑 · {spatialCopy[spatialMode]}</span>
      {c.caseView.status === "loading" ? <div className="gas-map-state" role="status">正在读取同一份GAS-M0案例…</div> : null}
      {c.caseView.error ? <div className="gas-map-state"><GasReadError error={c.caseView.error} retry={c.caseView.retry} label="重试拓扑" /></div> : null}
      {value && spatial ? <svg ref={svg} viewBox="0 0 1000 640" role="img" aria-label="燃气合成管网拓扑图"
        onPointerDown={(event) => { const target = event.target as Element; if (target !== event.currentTarget && !target.classList.contains("gas-map-background")) return;
          const start = point(event); pan.current = { x: viewport.x, y: viewport.y, startX: start.x, startY: start.y }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={(event) => { if (pan.current) { const next = point(event), start = pan.current; setViewport((current) => ({ ...current, x: start.x + next.x - start.startX, y: start.y + next.y - start.startY })); } }}
        onPointerUp={() => { pan.current = null; }} onPointerCancel={() => { pan.current = null; }}>
        <rect className="gas-map-background" width="1000" height="640" fill="var(--gas-surface-0)" />
        <g data-testid="gas-viewport-transform" data-zoom={viewport.zoom} transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`}>
          {spatialMode !== "2d" ? <ellipse className="gas-spatial-floor" cx={spatial.floor.cx} cy={spatial.floor.cy} rx={spatial.floor.rx} ry={spatial.floor.ry} /> : null}
          {spatialMode === "3d" ? [0.2, 0.4, 0.6, 0.8].map((step) => <line key={step} className="gas-spatial-grid" x1={spatial.floor.cx - spatial.floor.rx} x2={spatial.floor.cx + spatial.floor.rx} y1={spatial.floor.cy - spatial.floor.ry + spatial.floor.ry * 2 * step} y2={spatial.floor.cy - spatial.floor.ry + spatial.floor.ry * 2 * step} />) : null}
          {c.layers.edges && value.edges.map((edge) => { const from = spatial.byId.get(edge.from_node_id), to = spatial.byId.get(edge.to_node_id); if (!from || !to) return null;
            const select = () => c.selectTopologyAsset(edge.pipe_id);
            const selected = selectedEdges.has(edge.edge_id), linked = linkedEdges.has(edge.edge_id);
            const disabled = disabledEdges.has(edge.edge_id);
            const drillState = excluded.has(edge.edge_id) ? "excluded" : alternate.has(edge.edge_id) ? "alternate" : drillEdges.has(edge.edge_id) ? "affected" : undefined;
            const part = partitions.get(edge.from_node_id);
            const mid = { x: (from.top.x + to.top.x) / 2, y: (from.top.y + to.top.y) / 2 };
            const pipeTag = edge.pipe_id.replace(/^syn-gas-pipe-/, "");
            return <g key={edge.edge_id} data-edge-id={edge.edge_id} data-asset-id={edge.pipe_id} data-drill-state={drillState}
              data-drill-component={part === partitions.get(edge.to_node_id) ? part : undefined}
              data-asset-focus={selected ? "selected" : linked ? "related" : undefined}
              role="button" tabIndex={0} aria-label={`管段资产 ${edge.pipe_id}`} onClick={select}
              onKeyDown={(event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); select(); } }}>
              {spatialMode !== "2d" ? <line className="gas-edge-shadow" x1={from.ground.x} y1={from.ground.y} x2={to.ground.x} y2={to.ground.y} /> : null}
              <line className="gas-topology-edge-hit" x1={from.top.x} y1={from.top.y} x2={to.top.x} y2={to.top.y} />
              {selected ? <line className="gas-topology-edge-halo" x1={from.top.x} y1={from.top.y} x2={to.top.x} y2={to.top.y} /> : null}
              <line className={`gas-topology-edge${disabled ? " is-disabled" : ""}${selected ? " is-selected" : linked ? " is-associated" : ""}`} x1={from.top.x} y1={from.top.y} x2={to.top.x} y2={to.top.y} />
              {disabled ? <><circle className="gas-fault-ring" cx={mid.x} cy={mid.y} r="12" /><circle className="gas-fault-core" cx={mid.x} cy={mid.y} r="3.5" /></> : selected ? null : <line className="gas-pipe-flow" x1={from.top.x} y1={from.top.y} x2={to.top.x} y2={to.top.y} />}
              {(selected || disabled) ? <>
                <circle className={disabled ? "gas-pipe-end is-fault" : "gas-pipe-end"} cx={from.top.x} cy={from.top.y} r="5.5" />
                <circle className={disabled ? "gas-pipe-end is-fault" : "gas-pipe-end"} cx={to.top.x} cy={to.top.y} r="5.5" />
                <text className="gas-pipe-tag" x={mid.x} y={mid.y - 12} textAnchor="middle">{pipeTag}</text>
              </> : null}
              <title>{edge.pipe_id} / {edge.edge_id} · 模拟管网关系</title></g>; })}
          {c.layers.impact && [...unreachable].map((id) => { const placed = spatial.byId.get(id); return placed ? <circle key={id} cx={placed.top.x} cy={placed.top.y} r="17" className="gas-impact-halo" /> : null; })}
          {c.layers.nodes && value.nodes.map((node) => { const placed = spatial.byId.get(node.node_id); if (!placed) return null;
            const valve = value.valves.find((item) => item.node_id === node.node_id);
            const select = () => c.selectTopologyAsset(valve?.valve_id ?? node.node_id);
            const selected = selectedNodes.has(node.node_id), linked = linkedNodes.has(node.node_id);
            const { x, y } = placed.top;
            return <g key={node.node_id}>
              {spatialMode !== "2d" ? <line className="gas-node-stem" x1={placed.ground.x} y1={placed.ground.y} x2={x} y2={y} /> : null}
              <g data-node-id={node.node_id} data-asset-id={valve?.valve_id ?? node.node_id}
              data-drill-state={impact && unreachable.has(node.node_id) ? "unreachable" : undefined}
              data-drill-component={partitions.get(node.node_id)}
              data-asset-focus={selected ? "selected" : linked ? "related" : undefined}
              className={`gas-topology-node gas-node-${node.node_type}${unreachable.has(node.node_id) ? " is-unreachable" : ""}${selected ? " is-selected" : linked ? " is-associated" : ""}`}
              role="button" tabIndex={0} aria-label={`${GAS_NODE_LABELS[node.node_type]} ${node.node_id}`} onClick={select}
              onKeyDown={(event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); select(); } }}>
              {node.node_type === "source" ? <rect x={x - 8} y={y - 8} width="16" height="16" rx="4" />
                : node.node_type === "valve" ? <rect x={x - 6} y={y - 6} width="12" height="12" transform={`rotate(45 ${x} ${y})`} />
                : node.node_type === "regulator" ? <><circle cx={x} cy={y} r="6.5" /><circle cx={x} cy={y} r="2.2" className="gas-node-core" /></>
                : <circle cx={x} cy={y} r="4" />}
              {c.layers.labels && (node.node_type === "source" || selectedNodes.has(node.node_id)) ? <text x={x} y={y - 14} textAnchor="middle">{node.name ?? node.node_id}</text> : null}
              <title>{GAS_NODE_LABELS[node.node_type]} {node.node_id} · 模拟位置，不是地理坐标</title></g></g>; })}
        </g>
      </svg> : null}
      </div>
      <div className="gas-map-gesture-hint">滚轮缩放 · 空白处拖动 · 点击管段/阀门读真实详情</div>
    </div>
    <div className="gas-map-bottombar"><div className="gas-layer-toggles" aria-label="拓扑图层">{(["edges", "nodes", "impact", "labels"] as const).map((layer) => <label key={layer}><input type="checkbox" checked={c.layers[layer]} onChange={() => c.toggleLayer(layer)} />{({ edges: "管段", nodes: "节点", impact: "图不可达覆盖", labels: "关键标签" })[layer]}</label>)}</div>
      <p className="gas-map-selection" role="status" data-testid="gas-map-selection">
        当前高亮 {c.mapping.edgeIds.length} 条管段、{c.mapping.nodeIds.length} 个节点。{c.mapping.unmappedIds.length ? `${c.mapping.unmappedIds.length} 项无拓扑映射。` : "仅为拓扑定位。"}
        {c.asset.data && c.event.data ? " 浅色轮廓标记同一事件的其他关联对象。" : null}
      </p></div>
  </div>;
}
