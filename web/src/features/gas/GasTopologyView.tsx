import { GasGisView } from "./GasGisView";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useGasCockpit } from "./GasCockpitProvider";
import { DEFAULT_VIEWPORT, fitGasMapping, zoomGasViewport } from "./cockpitModel";
import { GAS_NODE_LABELS } from "./assetRecords";
import { GasReadError } from "./GasDetails";
import type { GasDrillComparison, GasSyntheticScenario } from "../../shared/contracts/platform";

export function GasTopologyView({ drill, comparison, highlighted = "after" }: {
  drill?: GasSyntheticScenario; comparison?: GasDrillComparison; highlighted?: "before" | "after";
}) {
  const c = useGasCockpit();
  const value = c.caseView.data;
  const svg = useRef<SVGSVGElement>(null);
  const [viewport, setViewport] = useState(DEFAULT_VIEWPORT);
  const [spatialMode, setSpatialMode] = useState<"2d" | "2.5d" | "3d">("2d");
  const pan = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
  const nodes = useMemo(() => new Map(value?.nodes.map((node) => [node.node_id, node]) ?? []), [value]);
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
  const unreachable = new Set(showDrill ? impact?.newly_unreachable_node_ids : active?.current_unreachable_node_ids);
  const selectedEdges = new Set(c.mapping.edgeIds), selectedNodes = new Set(c.mapping.nodeIds);
  const linkedEdges = new Set(c.eventMapping.edgeIds), linkedNodes = new Set(c.eventMapping.nodeIds);
  const isolationIndex = c.timelineEvents.findIndex((item) => item.kind === "given_isolation");
  const replayFaults = value ? isolationIndex >= 0 && c.timeline.index >= isolationIndex ? value.isolation_plan.disabled_edge_ids : value.scenario.fault_edge_ids : [];
  const disabledEdges = showDrill ? excluded : new Set(replayFaults);
  const signature = c.mapping.edgeIds.join("|") + ":" + c.mapping.nodeIds.join("|");
  const context = comparison ? comparison.comparison_sha256 + "/" + highlighted : analysis?.analysis_sha256 ?? "";
  const previousContext = useRef("");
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
  if (c.route.gasMap === "gis") return <GasGisView />;
  return <div className="gas-topology-shell" data-testid="gas-topology-view" data-case-id={value?.case_id ?? "unknown"}>
    <div className="gas-map-toolbar"><span className="gas-map-toolbar-title">{value ? `${value.counts.nodes} 拓扑节点 / ${value.counts.pipes} 管段` : "拓扑数据尚未就绪"}<span className={`gas-mode-pill is-${c.mode}`}>{({ overview: "全网总览", risk: "风险聚焦 · 模型未接入", emergency: "隔离与图影响视角" })[c.mode]}</span></span>
      <span className="gas-map-toolbar-actions"><button type="button" aria-label="放大合成拓扑" onClick={() => setViewport((current) => zoomGasViewport(current, 1.15))} disabled={!value}>＋</button>
        <button type="button" aria-label="缩小合成拓扑" onClick={() => setViewport((current) => zoomGasViewport(current, .85))} disabled={!value}>－</button>
        <button type="button" onClick={() => setViewport(DEFAULT_VIEWPORT)} disabled={!value}>适配视图</button>
        <span className="gas-spatial-mode-group" role="group" aria-label="合成空间视图">
          {(["2d", "2.5d", "3d"] as const).map((mode) => (
            <button key={mode} type="button" aria-pressed={spatialMode === mode} data-testid={"gas-spatial-mode-" + mode.replace(".", "-")}
              onClick={() => setSpatialMode(mode)}>{mode === "2d" ? "2D平面" : mode === "2.5d" ? "2.5D示范" : "3D示范"}</button>
          ))}
        </span>
      </span></div>
    <div className="gas-map-legend"><span><i className="gas-swatch-line" />候选管段</span><span><i className="gas-swatch-line gas-swatch-fault" />给定故障/隔离</span>
      <span><i className="gas-swatch-dot source" />气源节点</span><span><i className="gas-swatch-diamond" />阀门节点</span><span>⊙ 调压 / ○ 普通节点</span><span className="gas-legend-note">schematic / px · 非重庆GIS</span></div>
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
        <span className="gas-spatial-demo-badge" role="status">DEMO / SYNTHETIC · {spatialMode === "2d" ? "2D平面" : spatialMode === "2.5d" ? "2.5D示范" : "3D示范"} · 非重庆地下管线</span>
      {c.caseView.status === "loading" ? <div className="gas-map-state" role="status">正在读取同一份GAS-M0案例…</div> : null}
      {c.caseView.error ? <div className="gas-map-state"><GasReadError error={c.caseView.error} retry={c.caseView.retry} label="重试合成拓扑" /></div> : null}
      {value ? <svg ref={svg} viewBox="0 0 1000 640" role="img" aria-label="燃气合成管网拓扑图"
        onPointerDown={(event) => { const target = event.target as Element; if (target !== event.currentTarget && !target.classList.contains("gas-map-background")) return;
          const start = point(event); pan.current = { x: viewport.x, y: viewport.y, startX: start.x, startY: start.y }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={(event) => { if (pan.current) { const next = point(event), start = pan.current; setViewport((current) => ({ ...current, x: start.x + next.x - start.startX, y: start.y + next.y - start.startY })); } }}
        onPointerUp={() => { pan.current = null; }} onPointerCancel={() => { pan.current = null; }}>
        <rect className="gas-map-background" width="1000" height="640" fill="var(--gas-surface-0)" />
        <g data-testid="gas-viewport-transform" data-zoom={viewport.zoom} transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`}>
          {c.layers.edges && value.edges.map((edge) => { const from = nodes.get(edge.from_node_id), to = nodes.get(edge.to_node_id); if (!from || !to) return null;
            const select = () => c.selectTopologyAsset(edge.pipe_id);
            const selected = selectedEdges.has(edge.edge_id), linked = linkedEdges.has(edge.edge_id);
            const drillState = excluded.has(edge.edge_id) ? "excluded" : alternate.has(edge.edge_id) ? "alternate" : drillEdges.has(edge.edge_id) ? "affected" : undefined;
            const part = partitions.get(edge.from_node_id);
            return <g key={edge.edge_id} data-edge-id={edge.edge_id} data-asset-id={edge.pipe_id} data-drill-state={drillState}
              data-drill-component={part === partitions.get(edge.to_node_id) ? part : undefined}
              data-asset-focus={selected ? "selected" : linked ? "related" : undefined}
              role="button" tabIndex={0} aria-label={`管段资产 ${edge.pipe_id}`} onClick={select}
              onKeyDown={(event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); select(); } }}>
              <line className="gas-topology-edge-hit" x1={from.layout.x} y1={from.layout.y} x2={to.layout.x} y2={to.layout.y} />
              {selected ? <line className="gas-topology-edge-halo" x1={from.layout.x} y1={from.layout.y} x2={to.layout.x} y2={to.layout.y} /> : null}
              <line className={`gas-topology-edge${disabledEdges.has(edge.edge_id) ? " is-disabled" : ""}${selected ? " is-selected" : linked ? " is-associated" : ""}`} x1={from.layout.x} y1={from.layout.y} x2={to.layout.x} y2={to.layout.y} />
              <title>{edge.pipe_id} / {edge.edge_id} · 合成图关系</title></g>; })}
          {c.layers.impact && [...unreachable].map((id) => { const node = nodes.get(id); return node ? <circle key={id} cx={node.layout.x} cy={node.layout.y} r="17" className="gas-impact-halo" /> : null; })}
          {c.layers.nodes && value.nodes.map((node) => { const valve = value.valves.find((item) => item.node_id === node.node_id);
            const select = () => c.selectTopologyAsset(valve?.valve_id ?? node.node_id);
            const selected = selectedNodes.has(node.node_id), linked = linkedNodes.has(node.node_id);
            return <g key={node.node_id} data-node-id={node.node_id} data-asset-id={valve?.valve_id ?? node.node_id}
              data-drill-state={impact && unreachable.has(node.node_id) ? "unreachable" : undefined}
              data-drill-component={partitions.get(node.node_id)}
              data-asset-focus={selected ? "selected" : linked ? "related" : undefined}
              className={`gas-topology-node gas-node-${node.node_type}${unreachable.has(node.node_id) ? " is-unreachable" : ""}${selected ? " is-selected" : linked ? " is-associated" : ""}`}
              role="button" tabIndex={0} aria-label={`${GAS_NODE_LABELS[node.node_type]} ${node.node_id}`} onClick={select}
              onKeyDown={(event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); select(); } }}>
              {node.node_type === "source" ? <rect x={node.layout.x - 8} y={node.layout.y - 8} width="16" height="16" rx="4" />
                : node.node_type === "valve" ? <rect x={node.layout.x - 6} y={node.layout.y - 6} width="12" height="12" transform={`rotate(45 ${node.layout.x} ${node.layout.y})`} />
                : node.node_type === "regulator" ? <><circle cx={node.layout.x} cy={node.layout.y} r="6.5" /><circle cx={node.layout.x} cy={node.layout.y} r="2.2" className="gas-node-core" /></>
                : <circle cx={node.layout.x} cy={node.layout.y} r="4" />}
              {c.layers.labels && (node.node_type === "source" || selectedNodes.has(node.node_id)) ? <text x={node.layout.x} y={node.layout.y - 14} textAnchor="middle">{node.name ?? node.node_id}</text> : null}
              <title>{GAS_NODE_LABELS[node.node_type]} {node.node_id} · 合成坐标，不是地理位置</title></g>; })}
        </g>
      </svg> : null}
      </div>
      <div className="gas-map-gesture-hint">滚轮缩放 · 空白处拖动 · 点击管段/阀门读真实详情</div>
    </div>
    <div className="gas-map-bottombar"><div className="gas-layer-toggles" aria-label="拓扑图层">{(["edges", "nodes", "impact", "labels"] as const).map((layer) => <label key={layer}><input type="checkbox" checked={c.layers[layer]} onChange={() => c.toggleLayer(layer)} />{({ edges: "管段", nodes: "节点", impact: "图不可达覆盖", labels: "关键标签" })[layer]}</label>)}</div>
      <p className="gas-map-selection" role="status" data-testid="gas-map-selection">
        当前高亮 {c.mapping.edgeIds.length} 条管段、{c.mapping.nodeIds.length} 个节点。{c.mapping.unmappedIds.length ? `${c.mapping.unmappedIds.length} 项无拓扑映射。` : "仅为合成拓扑定位。"}
        {c.asset.data && c.event.data ? " 浅色轮廓标记同一事件的其他关联对象。" : null}
      </p></div>
  </div>;
}
