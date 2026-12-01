import { useEffect, useState } from "react";
import { useGasCockpit } from "./GasCockpitProvider";
import "./current-object-empty.css";

type Scope = "citywide" | "main" | "site";
type Overview = {
  scope: Scope;
  follow_label: string;
  registered: {
    total: { nodes: number; pipes: number };
    scopes: Record<string, { nodes: number; pipes: number; name: string; source: string }>;
  };
  standard_attributes: {
    provenance: string;
    covered_pipes: number;
    coverage_percent: number | null;
    by_rule: {
      scope: string; material: string; nominal_outer_diameter_mm: number; sdr: string;
      wall_thickness_mm: number; mop_rating_mpa: number; count: number;
    }[];
    standards: string[];
    disclaimer: string;
  };
  regional_facts: {
    fact_id: string; level: string; metric: string; value: number | null; unit: string;
    reference_period: string; note: string; source: string; url: string;
  }[];
  monitoring: {
    census: { exceedance: number; missing: number; objects: number };
    channels: number;
    band: { unit: string; lower: number; upper: number };
    evaluated_at: string;
  };
  readiness: {
    percent: number;
    method: string;
    domains: { domain: string; percent: number; items: { label: string; weight: number; basis: string }[] }[];
    roadmap: { label: string; status: string }[];
  };
  pressure_snapshot: { asset_id: string; name: string; pressure_bar: number; state: string }[];
  sources: {
    display_name: string; category: string; permission_status: string;
    version: string | null; audit_ref: string | null;
  }[];
  data_mode: string;
};

const scopePill: Record<Scope, string> = { citywide: "重庆全市", main: "渝中区", site: "新东福花园" };
const ruleScope: Record<string, string> = { main: "主城区域", site: "小区" };

function formatPressure(value: number) {
  return value.toFixed(6).replace(/0+$/, "");
}

export function CurrentObjectPanel({ scope }: { scope: Scope }) {
  const c = useGasCockpit();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError(false);
    fetch(`/api/v1/gas/engineering/research-pilot/current-object?scope=${scope}`, {
      signal: controller.signal, credentials: "same-origin", cache: "no-store",
    }).then((res) => {
      if (!res.ok) throw new Error("current-object unavailable");
      return res.json() as Promise<Overview>;
    }).then((payload) => setData(payload))
      .catch((caught) => { if (caught.name !== "AbortError") setError(true); });
    return () => controller.abort();
  }, [scope]);

  if (error) {
    return <p className="co-muted">当前对象数据暂不可用，请刷新后重试。</p>;
  }
  if (!data) return <p className="co-muted">正在读取当前对象…</p>;

  const exceedRows = data.pressure_snapshot.filter((row) => row.state === "limit_exceeded");

  return <div className="co-panel">
    <div className="co-head">
      <strong>重庆区县</strong>
      <button type="button" className="co-link" onClick={() => c.go({cqScope: undefined, gasMap: "gis", gasDistrictId: undefined})}>区县范围</button>
    </div>
    <button type="button" className="co-pill">{scopePill[scope]}</button>
    <p className="co-follow">{data.follow_label}</p>

    <h4 className="co-section">真实登记总览</h4>
    <div className="co-stats">
      <div className="co-stat">
        <span>真实管线</span>
        <strong>{data.registered.total.pipes}</strong>
      </div>
      <div className="co-stat">
        <span>监测对象</span>
        <strong>{data.monitoring.census.objects}</strong>
      </div>
      <div className="co-stat">
        <span>试点就绪度</span>
        <strong>{data.readiness.percent}%</strong>
      </div>
    </div>
    <p className="co-note">监测对象含 {data.monitoring.census.exceedance} 项越限、{data.monitoring.census.missing} 项缺测；
      数据为研究基准登记，不视为重庆运营记录。</p>

    <details className="co-registration" open>
      <summary>真实管网登记（{data.registered.total.pipes} 管段 / {data.registered.total.nodes} 节点）</summary>
      <ul className="co-scope-list">
        {Object.entries(data.registered.scopes).map(([key, row]) =>
          <li key={key}>
            <strong>{row.name}</strong>
            <span>{row.nodes} 节点 · {row.pipes} 管段 · 源 {row.source}</span>
          </li>)}
      </ul>
    </details>

    <details className="co-trend">
      <summary>标准属性（覆盖 {data.standard_attributes.covered_pipes} 管段
        {data.standard_attributes.coverage_percent === null ? "" : ` · ${data.standard_attributes.coverage_percent}%`}）</summary>
      <ul className="co-scope-list">
        {data.standard_attributes.by_rule.map((rule) =>
          <li key={`${rule.scope}-${rule.nominal_outer_diameter_mm}`}>
            <strong>{ruleScope[rule.scope] ?? rule.scope} · {rule.material} de{rule.nominal_outer_diameter_mm} ×{rule.count}</strong>
            <span>{rule.sdr} · 壁厚 {rule.wall_thickness_mm} mm · 名义压力 {rule.mop_rating_mpa} MPa</span>
          </li>)}
      </ul>
      <p className="co-muted">依据 {data.standard_attributes.standards.join("、")}；{data.standard_attributes.disclaimer}</p>
    </details>

    <details className="co-trend">
      <summary>区域真实汇总（{data.regional_facts.length} 项）</summary>
      <ul className="co-scope-list">
        {data.regional_facts.map((fact) =>
          <li key={fact.fact_id}>
            <strong>{fact.metric}：{fact.value === null ? "推进中" : `${fact.value} ${fact.unit}`}</strong>
            <span>{fact.reference_period} · {fact.source} · {fact.note}</span>
          </li>)}
      </ul>
    </details>

    <div className="co-actions">
      <button type="button" onClick={() => c.go({gasMap: "topology"})}>查看管网示意图</button>
      <button type="button" onClick={() => c.go({cqScope: "site", gasDistrictId: "500103", gasMap: "gis"})}>数据质量工作台</button>
      <button type="button" onClick={() => globalThis.print()}>导出专题打印版</button>
    </div>

    <details className="co-trend">
      <summary>压力流量趋势（{data.monitoring.channels} 通道）</summary>
      <p className="co-muted">压力带 {formatPressure(data.monitoring.band.lower)}–{formatPressure(data.monitoring.band.upper)} {data.monitoring.band.unit}
        · 评估 {data.monitoring.evaluated_at.slice(11, 16)}</p>
      <ul className="co-pressure-list">
        {exceedRows.map((row) =>
          <li key={row.asset_id} className="co-pressure-warn">
            <span>{row.name}（{row.asset_id}）</span>
            <strong>{formatPressure(row.pressure_bar)} {data.monitoring.band.unit}</strong>
          </li>)}
        <li className="co-muted">其余 {data.pressure_snapshot.length - exceedRows.length} 个对象压力处于稳态区间。</li>
      </ul>
    </details>

    <details className="co-trend">
      <summary>数据来源与核验（{data.sources.length}）</summary>
      <ul className="co-source-list">
        {data.sources.map((source) =>
          <li key={source.display_name}>
            <strong>{source.display_name}</strong>
            <span>{source.category} · {source.permission_status}</span>
          </li>)}
      </ul>
    </details>

    <details className="co-trend">
      <summary>就绪度口径与二期接入（{data.readiness.percent}%）</summary>
      <ul className="co-ready-list">
        {data.readiness.domains.map((domain) =>
          <li key={domain.domain}>
            <div><strong>{domain.domain}</strong><span>{domain.percent}%</span></div>
          </li>)}
      </ul>
      <p className="co-muted">{data.readiness.method}</p>
      <ul className="co-roadmap">
        {data.readiness.roadmap.map((item) =>
          <li key={item.label}>{item.label}<span>二期接入</span></li>)}
      </ul>
    </details>

    <div className="co-guidance">
      <span className="co-empty-icon" aria-hidden="true"><i /></span>
      <strong>请选择对象</strong>
      <p>从左侧预警或地图上选择管段、事件。全部管段在“查看全部管段”里。</p>
    </div>
  </div>;
}
