import { useCallback, useEffect, useMemo, useState } from "react";
import type { AmapMap, AmapSdk } from "./amapLoader";
import type { MicroArea, MicroLocation, MicroNode, MicroPipe } from "./microAreaContract";
import { useGasCockpit } from "./GasCockpitProvider";
import { useGasRead } from "./useGasRead";
import "./gas-micro-pilot.css";

type MapHandle = { sdk: AmapSdk; map: AmapMap; alive: boolean };
type ClickableOverlay = { on(event: "click", listener: () => void): void; off(event: "click", listener: () => void): void };

const roleLabel = { source: "供气入口", junction: "连接节点", load: "负荷点" };
const colors = { normal: "#3de4e6", selected: "#ffce71", disconnected: "#8998af", exited: "#ff7468", source: "#9cf587" };
const quantity = (value: number | null, unit: string, precision = 2) => value === null ? "无记录"
  : `${value.toLocaleString("zh-CN", { maximumFractionDigits: precision })} ${unit}`;

function reachable(area: MicroArea, excluded: string | null) {
  const links = new Map(area.nodes.map(({ id }) => [id, [] as string[]]));
  for (const { id, from, to } of area.pipes) {
    if (id === excluded) continue;
    links.get(from)!.push(to);
    links.get(to)!.push(from);
  }
  const queue = area.nodes.filter(({ role }) => role === "source").map(({ id }) => id);
  const visited = new Set(queue);
  for (const id of queue) {
    for (const next of links.get(id)!) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

export function GasMicroPilot({ amap, host }: { amap?: MapHandle; host: HTMLDivElement | null }) {
  const { researchApi } = useGasCockpit();
  const read = useCallback((signal: AbortSignal) => researchApi.fusionMicroArea(signal), [researchApi]);
  const resource = useGasRead("yuzhong-micro-area", read);
  if (!resource.data) return <aside className="gas-micro-panel" aria-label="微区对象和推演">
    <h3>渝中区微区</h3>
    {resource.error ? <><p role="alert">微区数据读取失败（{resource.error.status ?? "接口不可用"}）。</p>
      <button type="button" onClick={resource.retry}>重试微区数据</button></>
      : <p role="status">正在载入微区管网…</p>}
  </aside>;
  return <MicroNetwork area={resource.data} amap={amap} host={host} />;
}

function MicroNetwork({ area, amap, host }: { area: MicroArea; amap?: MapHandle; host: HTMLDivElement | null }) {
  const [selected, choose] = useState(area.pipes[0].id);
  const [excluded, exclude] = useState<string | null>(null);
  const nodes = useMemo(() => new Map(area.nodes.map((node) => [node.id, node])), [area]);
  const baseline = useMemo(() => reachable(area, null), [area]);
  const connected = useMemo(() => excluded ? reachable(area, excluded) : baseline, [area, excluded, baseline]);
  const loads = area.nodes.filter(({ role, id }) => role === "load" && baseline.has(id));
  const affected = loads.filter(({ id }) => !connected.has(id));
  const lost = affected.reduce((sum, row) => sum + (row.demand_kg_s ?? 0), 0);
  const pipe = area.pipes.find(({ id }) => id === selected);
  const node = nodes.get(selected);
  const online = Boolean(amap?.sdk.Marker && amap.sdk.Polyline);
  const focus = useCallback(() => {
    if (!amap?.alive) return;
    // Fit the complete graph when the map pane is narrow.
    const size = Math.min((host?.clientWidth ?? 680) / 680, (host?.clientHeight ?? 405) / 405);
    const zoom = Math.min(area.zoom, Math.max(15, Math.floor(area.zoom + Math.log2(Math.max(size, 0.125)))));
    amap.map.setZoomAndCenter(zoom, area.center);
  }, [area.center, area.zoom, amap, host]);
  useEffect(() => {
    if (!online) return;
    focus();
    if (!host) return;
    const observer = new ResizeObserver(focus);
    observer.observe(host);
    return () => observer.disconnect();
  }, [online, host, focus]);

  const pipeColor = useCallback((segment: MicroPipe) => {
    if (segment.id === excluded) return colors.exited;
    if (segment.id === selected) return colors.selected;
    return connected.has(segment.from) && connected.has(segment.to) ? colors.normal : colors.disconnected;
  }, [excluded, selected, connected]);
  const nodeColor = useCallback((point: MicroNode) => {
    if (point.id === selected) return colors.selected;
    if (point.role === "source") return colors.source;
    return connected.has(point.id) ? colors.normal : colors.disconnected;
  }, [selected, connected]);
  useEffect(() => {
    const Line = amap?.sdk.Polyline, Marker = amap?.sdk.Marker;
    if (!amap?.alive || !Line || !Marker) return;
    const overlays: { overlay: ClickableOverlay; click: () => void }[] = [];
    for (const segment of area.pipes) {
      const path = [nodes.get(segment.from)!.location, nodes.get(segment.to)!.location];
      const overlay = new Line({ path, strokeColor: pipeColor(segment), strokeOpacity: .95,
        strokeWeight: segment.id === selected ? 7 : segment.category === "main" ? 5 : 3,
        strokeStyle: segment.id === excluded ? "dashed" : "solid",
        strokeDasharray: [7, 4], cursor: "pointer", bubble: false, zIndex: segment.id === selected ? 24 : 22 }) as ClickableOverlay;
      overlays.push({ overlay, click: () => choose(segment.id) });
    }
    for (const point of area.nodes) {
      const glyph = document.createElement("span");
      glyph.className = "gas-micro-map-node";
      glyph.dataset.node = point.id;
      glyph.dataset.role = point.role;
      glyph.style.backgroundColor = nodeColor(point);
      const overlay = new Marker({ position: point.location, anchor: "center", content: glyph,
        cursor: "pointer", title: `${point.id} · ${roleLabel[point.role]}`, zIndex: 30 }) as ClickableOverlay;
      overlays.push({ overlay, click: () => choose(point.id) });
    }
    const items = overlays.map(({ overlay, click }) => { overlay.on("click", click); return overlay; });
    amap.map.add(items);
    return () => {
      for (const { overlay, click } of overlays) overlay.off("click", click);
      if (amap.alive) amap.map.remove(items);
    };
  }, [amap, area, nodes, nodeColor, pipeColor, excluded, selected]);

  const project = ([lon, lat]: MicroLocation) => [(lon - area.center[0]) * 165000 + 340, (area.center[1] - lat) * 190000 + 210];
  const history = pipe && area.category_history[pipe.category];
  return <>
    {!online && <svg className="gas-micro-diagram" viewBox="0 0 680 420" role="img" aria-label="渝中区微区管线连线">
      {area.pipes.map((segment) => {
        const [x1, y1] = project(nodes.get(segment.from)!.location), [x2, y2] = project(nodes.get(segment.to)!.location);
        return <g key={segment.id} className="gas-micro-svg-feature" onClick={() => choose(segment.id)}>
          <line {...{ x1, y1, x2, y2 }} stroke="transparent" strokeWidth="16" />
          <line {...{ x1, y1, x2, y2 }} stroke={pipeColor(segment)} strokeLinecap="round"
            strokeWidth={segment.id === selected ? 7 : segment.category === "main" ? 5 : 3}
            strokeDasharray={segment.id === excluded ? "8 5" : undefined} />
          <title>{segment.id}</title>
        </g>;
      })}
      {area.nodes.map((point) => {
        const [cx, cy] = project(point.location);
        return <circle key={point.id} className="gas-micro-svg-feature" data-role={point.role} data-node={point.id}
          fill={nodeColor(point)} stroke="#142738" strokeWidth="1.5" cx={cx} cy={cy}
          r={point.role === "junction" ? 5 : 8} onClick={() => choose(point.id)}><title>{point.id} · {roleLabel[point.role]}</title></circle>;
      })}
    </svg>}
    <div className="gas-micro-map-key">
      <div><strong>渝中区微区</strong><span>{online ? "重庆底图" : "离线连线图"} · 示意线位</span></div>
      <div className="gas-micro-key-legend"><span>供气入口</span><span>管段与节点</span><span>失联范围</span></div>
      {online && <div className="gas-micro-zoom">
        <button type="button" aria-label="放大微区地图" onClick={() => amap?.map.zoomIn()}>＋</button>
        <button type="button" aria-label="缩小微区地图" onClick={() => amap?.map.zoomOut()}>－</button>
        <button type="button" onClick={focus}>定位微区</button>
      </div>}
    </div>
    <aside className="gas-micro-panel" aria-label="微区对象和推演" data-testid="gas-micro-pilot" data-micro-map={online ? "amap" : "diagram"}>
      <div className="gas-micro-network-summary">
        <span><strong>{area.nodes.length}</strong> 节点</span><span><strong>{area.pipes.length}</strong> 管段</span>
        <span><strong>{loads.length}</strong> 负荷点</span>
      </div>
      <label className="gas-micro-select">管网对象
        <select value={selected} onChange={(event) => choose(event.target.value)}>
          <optgroup label="管段">{area.pipes.map((segment) => <option key={segment.id} value={segment.id}>{segment.id} · {segment.category === "main" ? "干管" : "接户支管"}</option>)}</optgroup>
          <optgroup label="节点">{area.nodes.map((point) => <option key={point.id} value={point.id}>{point.id} · {roleLabel[point.role]}</option>)}</optgroup>
        </select>
      </label>
      {pipe && <section className="gas-micro-object" aria-label="管段详情">
        <h3>{pipe.id}<span>{pipe.category === "main" ? "干管" : "接户支管"}</span></h3>
        <dl className="gas-micro-fields">
          <div><dt>连接节点</dt><dd>{pipe.from} → {pipe.to}</dd></div>
          <div><dt>材质（G02）</dt><dd>{pipe.material ?? "无记录"}</dd></div>
          <div><dt>样例管长</dt><dd>{quantity(pipe.length_m, "m")}</dd></div>
          <div><dt>内径 / 外径</dt><dd>{quantity(pipe.inner_diameter_mm, "mm")} / {quantity(pipe.outer_diameter_mm, "mm")}</dd></div>
          <div><dt>基准质量流量</dt><dd>{quantity(pipe.flow_kg_s, "kg/s", 6)}</dd></div>
          <div><dt>投用年份 / 设计压力</dt><dd>{pipe.installation_year ?? "无记录"} / 无记录</dd></div>
        </dl>
        <details className="gas-micro-risk">
          <summary>风险参考与字段缺口</summary>
          <p>本管段历史泄漏事件（G09）及健康度评分待接入。</p>
          {history && <p>{history.year} 年同类设施公开统计：修复或消除 {history.repaired.toLocaleString("zh-CN")} 起泄漏，其中危险泄漏 {history.hazardous.toLocaleString("zh-CN")} 起。统计范围独立于本管段。</p>}
        </details>
      </section>}
      {node && <section className="gas-micro-object" aria-label="节点详情">
        <h3>{node.id}<span>{roleLabel[node.role]}</span></h3>
        <dl className="gas-micro-fields">
          <div><dt>与入口连通</dt><dd>{connected.has(node.id) ? "连通" : "失联"}</dd></div>
          <div><dt>基准模型压力</dt><dd>{quantity(node.pressure_bar, "bar(g)", 4)}</dd></div>
          {node.role === "load" && <>
            <div><dt>质量需求</dt><dd>{quantity(node.demand_kg_s, "kg/s", 6)}</dd></div>
            <div><dt>模型年用量</dt><dd>{quantity(node.annual_m3, "m³/年")}</dd></div>
          </>}
        </dl>
      </section>}
      <section className="gas-micro-drill" aria-label="单段退出推演">
        <h3>单段退出推演</h3>
        <div className="gas-micro-buttons">
          <button type="button" disabled={!pipe || pipe.id === excluded} onClick={() => pipe && exclude(pipe.id)}>假设退出选中管段</button>
          <button type="button" disabled={!excluded} onClick={() => exclude(null)}>恢复基准</button>
        </div>
        <div className="gas-micro-drill-result" aria-live="polite" data-testid="gas-micro-impact">
          <strong>{excluded ? `${excluded} 已退出` : "基准连通"}</strong>
          <span>连通负荷点 {loads.length - affected.length} / {loads.length}</span>
          {excluded && <><span>失联 {affected.length} 点 · 模型需求 {quantity(lost, "kg/s", 6)}</span>
            {affected.length > 0 && <span className="gas-micro-affected">{affected.map(({ id }) => id).join("、")}</span>}</>}
        </div>
        <p>{area.baseline_status === "ok" ? "压力和流量来自原模型稳态基准。退出推演计算连通性。"
          : "当前缺少原模型稳态基准，退出推演可查看连通性。"}</p>
      </section>
    </aside>
  </>;
}
