import { useEffect, useMemo, useRef, useState } from "react";

type PublicTab = "phmsa" | "dryad" | "gaslib";
type JsonRecord = Record<string, unknown>;

type EvidenceEnvelope = {
  dataset_id: string;
  version: string;
  status: string;
  evidence_refs?: string[];
  limitations: string[];
};

type CountRow = { label: string; count: number; evidence_refs?: string[] };

export type PhmsaAnalytics = EvidenceEnvelope & {
  total_matched: number;
  year_counts: { year: number; count: number; evidence_refs: string[] }[];
  category_counts: CountRow[];
  cause_counts: CountRow[];
  state_counts: CountRow[];
  filters: JsonRecord;
  missing_year: number;
  missing_cause: number;
  archive_evidence_refs: string[];
  analytics_sha256: string;
};

export type PhmsaSimilar = EvidenceEnvelope & {
  total: number;
  items: JsonRecord[];
};

type DryadExperiment = {
  experiment_id: string;
  run_id: string;
  filename: string;
  record_count: number;
  columns: string[];
  missing_counts: Record<string, number>;
  evidence_ref: string;
  conditions: {
    condition_kind: "baseline" | "gas_composition" | "leak_rate" | "leak_depth" | "other";
    day_number: number | null;
    total_flow_slpm: number | null;
    leak_depth_m: number | null;
    composition_percent: Record<string, number>;
    source_text: string;
    source_line: number;
    evidence_ref: string;
  } | null;
};

export type DryadCatalog = EvidenceEnvelope & {
  file_count: number;
  total_records: number;
  columns_consistent: boolean;
  experiments: DryadExperiment[];
};

export type DryadSeries = EvidenceEnvelope & {
  experiment_id: string;
  run_id: string | null;
  filename: string | null;
  member_sha256: string | null;
  columns: string[];
  timestamp_column: string | null;
  time_basis: "dataset_local_unverified";
  timezone_status: "unverified";
  parsed_timestamp_count: number;
  unparsed_timestamp_count: number;
  total_matched: number;
  offset: number;
  limit: number;
  items: {
    row_number: number;
    timestamp: string | null;
    values: Record<string, string | null>;
    missing_fields: string[];
    quality_flags: string[];
  }[];
  series_sha256: string | null;
};

type GasLibInstance = {
  instance_id: string;
  archive_sha256: string;
  member_count: number;
  network_members: number;
  scenario_members: number;
};

export type GasLibQuality = EvidenceEnvelope & {
  instance_id: string;
  node_count: number;
  connection_count: number;
  pipe_count: number;
  valve_count: number;
  compressor_station_count: number;
  scenario_file_count: number;
  scenarios_checked: number;
  quality_issues: string[];
  normalized_nodes: JsonRecord[];
  normalized_connections: JsonRecord[];
  normalized_scenarios: JsonRecord[];
};

const tabs: { id: PublicTab; label: string }[] = [
  { id: "phmsa", label: "PHMSA 事故分析" },
  { id: "dryad", label: "Dryad 实验回放" },
  { id: "gaslib", label: "GasLib 工程基准" },
];

function record(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function evidence(value: JsonRecord): boolean {
  return typeof value.dataset_id === "string" && typeof value.version === "string"
    && typeof value.status === "string" && strings(value.limitations)
    && (strings(value.evidence_refs) || strings(value.archive_evidence_refs));
}

function countRows(value: unknown): value is CountRow[] {
  return Array.isArray(value) && value.every((item) => record(item)
    && typeof item.label === "string" && count(item.count)
    && (item.evidence_refs === undefined || strings(item.evidence_refs)));
}

function dryadConditions(value: unknown): boolean {
  return value === null || (record(value)
    && ["baseline", "gas_composition", "leak_rate", "leak_depth", "other"].includes(String(value.condition_kind))
    && (value.day_number === null || count(value.day_number))
    && (value.total_flow_slpm === null
      || (typeof value.total_flow_slpm === "number" && Number.isFinite(value.total_flow_slpm) && value.total_flow_slpm >= 0))
    && (value.leak_depth_m === null
      || (typeof value.leak_depth_m === "number" && Number.isFinite(value.leak_depth_m) && value.leak_depth_m >= 0))
    && record(value.composition_percent) && Object.values(value.composition_percent)
      .every((item) => typeof item === "number" && Number.isFinite(item) && item >= 0)
    && typeof value.source_text === "string" && count(value.source_line)
    && typeof value.evidence_ref === "string");
}

export function phmsaAnalytics(value: unknown): value is PhmsaAnalytics {
  return record(value) && evidence(value) && value.dataset_id === "US-PHMSA-INCIDENT"
    && count(value.total_matched) && Array.isArray(value.year_counts)
    && value.year_counts.every((item) => record(item) && count(item.year) && count(item.count)
      && strings(item.evidence_refs))
    && countRows(value.category_counts) && countRows(value.cause_counts) && countRows(value.state_counts)
    && record(value.filters) && count(value.missing_year) && count(value.missing_cause)
    && strings(value.archive_evidence_refs) && typeof value.analytics_sha256 === "string";
}

export function phmsaSimilar(value: unknown): value is PhmsaSimilar {
  return record(value) && evidence(value) && value.dataset_id === "US-PHMSA-INCIDENT"
    && count(value.total) && Array.isArray(value.items) && value.items.every(record);
}

export function dryadCatalog(value: unknown): value is DryadCatalog {
  return record(value) && evidence(value) && value.dataset_id === "US-DRYAD-CH4"
    && count(value.file_count) && count(value.total_records) && typeof value.columns_consistent === "boolean"
    && Array.isArray(value.experiments) && value.experiments.every((item) => record(item)
      && typeof item.experiment_id === "string" && typeof item.run_id === "string"
      && typeof item.filename === "string"
      && count(item.record_count) && strings(item.columns) && record(item.missing_counts)
      && typeof item.evidence_ref === "string" && dryadConditions(item.conditions));
}

export function dryadSeries(value: unknown): value is DryadSeries {
  return record(value) && evidence(value) && value.dataset_id === "US-DRYAD-CH4"
    && typeof value.experiment_id === "string"
    && (value.run_id === null || typeof value.run_id === "string")
    && (value.filename === null || typeof value.filename === "string")
    && (value.member_sha256 === null || typeof value.member_sha256 === "string")
    && strings(value.columns)
    && (value.timestamp_column === null || typeof value.timestamp_column === "string")
    && value.time_basis === "dataset_local_unverified" && value.timezone_status === "unverified"
    && count(value.parsed_timestamp_count) && count(value.unparsed_timestamp_count)
    && count(value.total_matched) && count(value.offset) && count(value.limit)
    && Array.isArray(value.items) && value.items.every((item) => record(item)
      && count(item.row_number) && (item.timestamp === null || typeof item.timestamp === "string")
      && record(item.values) && strings(item.missing_fields) && strings(item.quality_flags))
    && (value.series_sha256 === null || typeof value.series_sha256 === "string");
}

function gasLibInstances(value: unknown): value is GasLibInstance[] {
  return Array.isArray(value) && value.every((item) => record(item) && typeof item.instance_id === "string"
    && typeof item.archive_sha256 === "string" && count(item.member_count)
    && count(item.network_members) && count(item.scenario_members));
}

export function gasLibQuality(value: unknown): value is GasLibQuality {
  return record(value) && evidence(value) && value.dataset_id === "DE-GASLIB"
    && typeof value.instance_id === "string" && count(value.node_count) && count(value.pipe_count)
    && count(value.connection_count)
    && count(value.valve_count) && count(value.compressor_station_count)
    && count(value.scenario_file_count) && count(value.scenarios_checked)
    && strings(value.quality_issues) && Array.isArray(value.normalized_nodes)
    && value.normalized_nodes.every(record) && Array.isArray(value.normalized_connections)
    && value.normalized_connections.every(record) && Array.isArray(value.normalized_scenarios)
    && value.normalized_scenarios.every(record);
}

export function publicHttpStatus(status: number): string {
  if (status === 401) return "需要服务端身份认证";
  if (status === 403) return "当前主体没有该公共语料授权";
  if (status === 404) return "指定数据集、实验或基准不存在";
  if (status === 409) return "数据版本已变化，请刷新后重试";
  if (status === 503) return "只读数据服务暂时不可用";
  return `只读数据请求失败（HTTP ${status}）`;
}

export function dryadUtcBound(value: string): string {
  // Frozen for callers. The source README does not declare a timezone, so
  // datetime-local is forwarded as an unverified dataset-local clock.
  return value.trim();
}

async function readJson(path: string, signal: AbortSignal, validate: (value: unknown) => boolean): Promise<unknown> {
  const response = await fetch(path, { credentials: "same-origin", headers: { Accept: "application/json" }, signal });
  if (response.status !== 200) throw new Error(publicHttpStatus(response.status));
  const value: unknown = await response.json();
  if (!validate(value)) throw new Error("公共数据响应不符合合同；已停止渲染");
  return value;
}

function Evidence({ value }: { value: EvidenceEnvelope }) {
  const refs = [...(value.evidence_refs ?? []), ...((value as PhmsaAnalytics).archive_evidence_refs ?? [])];
  return <div className="gas-public-evidence" data-testid="gas-public-evidence">
    <span>{value.dataset_id} · {value.version} · {value.status}</span>
    {refs.slice(0, 12).map((ref) => <code key={ref}>{ref}</code>)}
    {value.limitations.map((item) => <p key={item}>{item}</p>)}
  </div>;
}

function Bars({ rows, label }: { rows: { label: string; count: number }[]; label: string }) {
  const maximum = Math.max(1, ...rows.map((row) => row.count));
  return <div className="gas-public-bars" aria-label={label}>
    {rows.slice(0, 12).map((row) => <div key={row.label}>
      <span>{row.label}</span><i style={{ width: `${Math.max(2, row.count / maximum * 100)}%` }} />
      <b>{row.count}</b>
    </div>)}
  </div>;
}

function DryadChart({ series, metric }: { series: DryadSeries; metric: string }) {
  const points = series.items.flatMap((item, index) => {
    if (!item.timestamp || item.missing_fields.includes(metric)) return [];
    const raw = item.values[metric];
    const value = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(value) ? [{ x: index, y: value, row: item.row_number, timestamp: item.timestamp }] : [];
  });
  if (points.length < 2) return <p className="gas-window-note" role="status">
    {metric || "当前指标"} 在可解析时间轴内不足两个有效数值；不绘制推测曲线。
  </p>;
  const width = 820, height = 190, left = 45, right = 16, top = 16, bottom = 34;
  const minimum = Math.min(...points.map((point) => point.y));
  const maximum = Math.max(...points.map((point) => point.y));
  const range = maximum - minimum || 1;
  const x = (index: number) => left + (index / Math.max(1, series.items.length - 1)) * (width - left - right);
  const y = (value: number) => top + (1 - (value - minimum) / range) * (height - top - bottom);
  const path = points.map((point, index) => `${index ? "L" : "M"}${x(point.x).toFixed(2)},${y(point.y).toFixed(2)}`).join(" ");
  return <div className="gas-public-chart" data-testid="gas-dryad-chart">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${metric} 原始实验观测时序`}>
      <line x1={left} y1={height - bottom} x2={width - right} y2={height - bottom} />
      <line x1={left} y1={top} x2={left} y2={height - bottom} />
      <text x={4} y={top + 5}>{maximum}</text>
      <text x={4} y={height - bottom}>{minimum}</text>
      <path d={path} />
      {points.map((point) => <circle key={`${point.row}-${point.x}`} cx={x(point.x)} cy={y(point.y)} r="2.3">
        <title>{`${point.timestamp} · ${metric} ${point.y} · 第 ${point.row} 行`}</title>
      </circle>)}
    </svg>
    <p className="gas-window-note">曲线只连接原始CSV中的有效数值；缺测点不插值、不以零替代。</p>
  </div>;
}

function PhmsaWorkbench() {
  const [category, setCategory] = useState("");
  const [yearFrom, setYearFrom] = useState("");
  const [yearTo, setYearTo] = useState("");
  const [stateCode, setStateCode] = useState("");
  const [keyword, setKeyword] = useState("腐蚀");
  const [request, setRequest] = useState({ category: "", yearFrom: "", yearTo: "", stateCode: "" });
  const [analytics, setAnalytics] = useState<PhmsaAnalytics | null>(null);
  const [similar, setSimilar] = useState<PhmsaSimilar | null>(null);
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState<string | null>(null);
  const similarController = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (request.category) query.set("category", request.category);
    if (request.yearFrom) query.set("year_from", request.yearFrom);
    if (request.yearTo) query.set("year_to", request.yearTo);
    if (request.stateCode) query.set("state", request.stateCode.toUpperCase());
    setStatus("loading"); setError(null);
    readJson(`/api/v1/gas/engineering/public-data/phmsa/analytics?${query}`, controller.signal, phmsaAnalytics)
      .then((value) => { setAnalytics(value as PhmsaAnalytics); setStatus("succeeded"); })
      .catch((caught: unknown) => { if (!controller.signal.aborted) { setAnalytics(null); setStatus("failed"); setError(caught instanceof Error ? caught.message : "请求失败"); } });
    return () => controller.abort();
  }, [request]);

  useEffect(() => () => similarController.current?.abort(), []);

  const submit = () => setRequest({ category, yearFrom, yearTo, stateCode });
  const findSimilar = async () => {
    if (!keyword.trim()) return;
    setError(null); setSimilar(null); setStatus("loading");
    similarController.current?.abort();
    const controller = new AbortController();
    similarController.current = controller;
    const query = new URLSearchParams({ query: keyword.trim(), limit: "8" });
    if (category) query.set("category", category);
    try {
      const value = await readJson(`/api/v1/gas/engineering/public-data/phmsa/similar?${query}`, controller.signal, phmsaSimilar);
      setSimilar(value as PhmsaSimilar); setStatus("succeeded");
    } catch (caught: unknown) {
      if (!controller.signal.aborted) {
        setStatus("failed"); setError(caught instanceof Error ? caught.message : "请求失败");
      }
    }
  };

  return <section className="gas-public-workbench" data-testid="gas-phmsa-workbench">
    <form className="gas-public-filters" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <label>事故类别<select value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="">全部</option><option value="gas_distribution">配气</option>
        <option value="gas_transmission_gathering">输气/集输</option><option value="lng">LNG</option>
        <option value="type_r_gas_gathering">Type R</option>
      </select></label>
      <label>起始年<input inputMode="numeric" maxLength={4} value={yearFrom} onChange={(event) => setYearFrom(event.target.value.replace(/\D/g, ""))} /></label>
      <label>结束年<input inputMode="numeric" maxLength={4} value={yearTo} onChange={(event) => setYearTo(event.target.value.replace(/\D/g, ""))} /></label>
      <label>州<input maxLength={2} value={stateCode} onChange={(event) => setStateCode(event.target.value.replace(/[^A-Za-z]/g, "").toUpperCase())} /></label>
      <button type="submit" disabled={status === "loading"}>应用筛选</button>
    </form>
    {status === "loading" ? <p role="status">正在读取 PHMSA 原件并计算确定性统计……</p> : null}
    {error ? <div role="alert" className="gas-public-error">{error}</div> : null}
    {analytics ? <>
      <div className="gas-public-stat-grid">
        <article><span>匹配记录</span><strong>{analytics.total_matched}</strong><small>公开历史档案</small></article>
        <article><span>覆盖年份</span><strong>{analytics.year_counts.length}</strong><small>缺年份 {analytics.missing_year}</small></article>
        <article><span>原因类别</span><strong>{analytics.cause_counts.length}</strong><small>按来源字段归一</small></article>
        <article><span>缺原因</span><strong>{analytics.missing_cause}</strong><small>不以零值补缺</small></article>
      </div>
      <div className="gas-public-two-col">
        <article><h4>年度趋势</h4><Bars label="PHMSA年度事故记录数" rows={analytics.year_counts.map((row) => ({ label: String(row.year), count: row.count }))} /></article>
        <article><h4>事故类别</h4><Bars label="PHMSA事故类别统计" rows={analytics.category_counts} /></article>
      </div>
      <div className="gas-public-two-col">
        <article><h4>主要原因</h4><Bars label="PHMSA事故原因统计" rows={analytics.cause_counts} /></article>
        <article><h4>州分布</h4><Bars label="PHMSA州分布统计" rows={analytics.state_counts} /></article>
      </div>
      <Evidence value={analytics} />
    </> : null}
    <section className="gas-public-similar" aria-label="相似历史事故检索">
      <h4>相似历史案例</h4>
      <div><input value={keyword} maxLength={120} onChange={(event) => setKeyword(event.target.value)} placeholder="腐蚀、第三方破坏、设备失效" />
        <button type="button" onClick={() => void findSimilar()} disabled={!keyword.trim()}>检索证据</button></div>
      {similar ? <>
        <p>返回 {similar.total} 条有界结果；按来源文件和行号保留证据。</p>
        <div className="gas-public-table-wrap"><table><thead><tr><th>年份</th><th>州</th><th>城市</th><th>原因</th><th>来源行</th></tr></thead>
          <tbody>{similar.items.map((item, index) => <tr key={String(item.record_id ?? index)}>
            <td>{String(item.year ?? "unknown")}</td><td>{String(item.state ?? "unknown")}</td>
            <td>{String(item.city ?? "unknown")}</td><td>{String(item.cause ?? "unavailable")}</td>
            <td><code>{String(item.evidence_ref ?? "missing")}</code></td></tr>)}</tbody></table></div>
        <Evidence value={similar} />
      </> : null}
    </section>
  </section>;
}

function DryadWorkbench() {
  const [catalog, setCatalog] = useState<DryadCatalog | null>(null);
  const [selected, setSelected] = useState("");
  const [compareId, setCompareId] = useState("");
  const [metric, setMetric] = useState("");
  const [timeFrom, setTimeFrom] = useState("");
  const [timeTo, setTimeTo] = useState("");
  const [series, setSeries] = useState<DryadSeries | null>(null);
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    readJson("/api/v1/gas/engineering/public-data/dryad/experiments", controller.signal, dryadCatalog)
      .then((value) => {
        const data = value as DryadCatalog;
        setCatalog(data);
        setSelected(data.experiments[0]?.run_id ?? "");
        setCompareId(data.experiments[1]?.run_id ?? "");
        setStatus("succeeded");
      })
      .catch((caught: unknown) => { if (!controller.signal.aborted) { setStatus("failed"); setError(caught instanceof Error ? caught.message : "请求失败"); } });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ offset: "0", limit: "120" });
    if (timeFrom) query.set("time_from", dryadUtcBound(timeFrom));
    if (timeTo) query.set("time_to", dryadUtcBound(timeTo));
    setStatus("loading"); setError(null); setSeries(null);
    readJson(`/api/v1/gas/engineering/public-data/dryad/experiments/${encodeURIComponent(selected)}/series?${query}`, controller.signal, dryadSeries)
      .then((value) => { setSeries(value as DryadSeries); setStatus("succeeded"); })
      .catch((caught: unknown) => { if (!controller.signal.aborted) { setStatus("failed"); setError(caught instanceof Error ? caught.message : "请求失败"); } });
    return () => controller.abort();
  }, [selected, timeFrom, timeTo]);

  const active = catalog?.experiments.find((item) => item.run_id === selected) ?? null;
  const compare = catalog?.experiments.find((item) => item.run_id === compareId) ?? null;
  const numericColumns = useMemo(() => {
    if (!series) return [];
    return series.columns.filter((column) => series.items.filter((item) =>
      item.values[column] !== null && Number.isFinite(Number(item.values[column]))).length >= 2);
  }, [series]);
  useEffect(() => {
    if (!numericColumns.includes(metric)) setMetric(numericColumns[0] ?? "");
  }, [metric, numericColumns]);
  return <section className="gas-public-workbench" data-testid="gas-dryad-workbench">
    {catalog ? <div className="gas-public-stat-grid">
      <article><span>实验文件</span><strong>{catalog.file_count - 1}</strong><small>CSV 成员</small></article>
      <article><span>观测记录</span><strong>{catalog.total_records}</strong><small>只读原始行</small></article>
      <article><span>字段一致</span><strong>{catalog.columns_consistent ? "YES" : "NO"}</strong><small>跨实验表头</small></article>
      <article><span>版本</span><strong>{catalog.version}</strong><small>Dryad 公开研究</small></article>
    </div> : null}
    <div className="gas-public-filters is-dryad">
      <label>实验<select value={selected} onChange={(event) => setSelected(event.target.value)}>
        {catalog?.experiments.map((item) => <option key={item.run_id} value={item.run_id}>
          {item.experiment_id} · {item.filename.replace(/^.*MET\./, "").replace(/\.csv$/, "")} · {item.record_count} 行
        </option>)}
      </select></label>
      <label>对比实验<select value={compareId} onChange={(event) => setCompareId(event.target.value)}>
        <option value="">不对比</option>
        {catalog?.experiments.map((item) => <option key={item.run_id} value={item.run_id}>
          {item.experiment_id} · {item.filename.replace(/^.*MET\./, "").replace(/\.csv$/, "")}
        </option>)}
      </select></label>
      <label>曲线指标<select value={metric} onChange={(event) => setMetric(event.target.value)}>
        {numericColumns.length ? numericColumns.map((column) => <option key={column} value={column}>{column}</option>)
          : <option value="">无可绘制的数值字段</option>}
      </select></label>
      <label>开始时间（数据集本地）<input type="datetime-local" value={timeFrom} onChange={(event) => setTimeFrom(event.target.value)} /></label>
      <label>结束时间（数据集本地）<input type="datetime-local" value={timeTo} onChange={(event) => setTimeTo(event.target.value)} /></label>
      <button type="button" onClick={() => { setTimeFrom(""); setTimeTo(""); }}>清空时间窗</button>
    </div>
    {error ? <div role="alert" className="gas-public-error">{error}</div> : null}
    {status === "loading" ? <p role="status">正在校验实验原件并读取时间窗口……</p> : null}
    {active ? <article className="gas-public-experiment">
      <h4>{active.experiment_id}</h4><p>{active.filename} · 原件成员 SHA-256 <code>{active.evidence_ref}</code></p>
      <Bars label="Dryad字段缺测计数" rows={Object.entries(active.missing_counts).map(([label, value]) => ({ label, count: value }))} />
    </article> : null}
    {active && compare ? <article className="gas-public-experiment" data-testid="gas-dryad-compare">
      <h4>实验条件对比 · {active.run_id} / {compare.run_id}</h4>
      <div className="gas-public-table-wrap"><table><thead><tr><th>指标</th><th>{active.run_id}</th><th>{compare.run_id}</th></tr></thead>
        <tbody>
          <tr><td>观测行数</td><td>{active.record_count}</td><td>{compare.record_count}</td></tr>
          <tr><td>字段数</td><td>{active.columns.length}</td><td>{compare.columns.length}</td></tr>
          <tr><td>实验类型</td><td>{active.conditions?.condition_kind ?? "unknown"}</td>
            <td>{compare.conditions?.condition_kind ?? "unknown"}</td></tr>
          <tr><td>释放流量 / slpm</td><td>{active.conditions?.total_flow_slpm ?? "unknown"}</td>
            <td>{compare.conditions?.total_flow_slpm ?? "unknown"}</td></tr>
          <tr><td>泄漏埋深 / m</td><td>{active.conditions?.leak_depth_m ?? "unknown"}</td>
            <td>{compare.conditions?.leak_depth_m ?? "unknown"}</td></tr>
          <tr><td>气体组成 / %</td>
            <td>{active.conditions ? Object.entries(active.conditions.composition_percent)
              .map(([key, value]) => `${key} ${value}`).join(" · ") : "unknown"}</td>
            <td>{compare.conditions ? Object.entries(compare.conditions.composition_percent)
              .map(([key, value]) => `${key} ${value}`).join(" · ") : "unknown"}</td></tr>
          <tr><td>缺测字段项</td><td>{Object.values(active.missing_counts).reduce((sum, value) => sum + value, 0)}</td>
            <td>{Object.values(compare.missing_counts).reduce((sum, value) => sum + value, 0)}</td></tr>
        </tbody></table></div>
      <details><summary>README 工况原文与证据</summary>
        <p>{active.conditions?.source_text ?? "当前实验未登记工况说明"}</p>
        <code>{active.conditions?.evidence_ref ?? "unavailable"}</code>
        <p>{compare.conditions?.source_text ?? "当前实验未登记工况说明"}</p>
        <code>{compare.conditions?.evidence_ref ?? "unavailable"}</code>
      </details>
      <p className="gas-window-note">工况来自 Dryad README 原件；这里只比较登记条件，不推断重庆管网物理影响。</p>
    </article> : null}
    {series ? <>
      <p>时间列 {series.timestamp_column ?? "未识别"} · 口径 {series.time_basis} · 时区 {series.timezone_status} ·
        返回 {series.items.length}/{series.total_matched} 行 ·
        可解析时间 {series.parsed_timestamp_count} · 不可解析 {series.unparsed_timestamp_count}</p>
      {metric ? <DryadChart series={series} metric={metric} /> : null}
      <div className="gas-public-table-wrap"><table><thead><tr>{series.columns.slice(0, 10).map((column) => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>{series.items.map((item) => <tr key={item.row_number}>{series.columns.slice(0, 10).map((column) =>
          <td key={column}>{item.missing_fields.includes(column)
            ? <mark>缺失</mark> : String(item.values[column] ?? "缺失")}</td>)}</tr>)}</tbody></table></div>
      <Evidence value={series} />
    </> : null}
  </section>;
}

function GasLibTopology({ quality }: { quality: GasLibQuality }) {
  const [selectedId, setSelectedId] = useState("");
  const nodes = quality.normalized_nodes.slice(0, 220);
  const nodeIds = new Set(nodes.map((node) => String(node.id)));
  const connections = quality.normalized_connections.filter((item) =>
    nodeIds.has(String(item.from)) && nodeIds.has(String(item.to))).slice(0, 360);
  const width = 820, height = 420, padding = 34;
  const numeric = nodes.filter((node) => typeof node.x === "number" && typeof node.y === "number"
    && Number.isFinite(Number(node.x)) && Number.isFinite(Number(node.y)));
  const useSourceCoordinates = numeric.length >= Math.max(2, Math.floor(nodes.length * 0.8));
  const xValues = numeric.map((node) => Number(node.x));
  const yValues = numeric.map((node) => Number(node.y));
  const minX = Math.min(...xValues), maxX = Math.max(...xValues);
  const minY = Math.min(...yValues), maxY = Math.max(...yValues);
  const positions = new Map<string, { x: number; y: number }>();
  nodes.forEach((node, index) => {
    const id = String(node.id);
    if (useSourceCoordinates && typeof node.x === "number" && typeof node.y === "number") {
      positions.set(id, {
        x: padding + ((node.x - minX) / Math.max(1, maxX - minX)) * (width - padding * 2),
        y: padding + ((node.y - minY) / Math.max(1, maxY - minY)) * (height - padding * 2),
      });
    } else {
      const angle = (index / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2;
      positions.set(id, {
        x: width / 2 + Math.cos(angle) * Math.min(width - padding * 2, height - padding * 2) / 2,
        y: height / 2 + Math.sin(angle) * Math.min(width - padding * 2, height - padding * 2) / 2,
      });
    }
  });
  const selected = connections.find((item) => String(item.id) === selectedId) ?? null;
  return <div className="gas-public-topology" data-testid="gas-gaslib-topology">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="GasLib网络拓扑">
      {connections.map((item) => {
        const from = positions.get(String(item.from)), to = positions.get(String(item.to));
        if (!from || !to) return null;
        const kind = String(item.type);
        return <line key={String(item.id)} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
          className={`is-${kind}${selectedId === String(item.id) ? " is-selected" : ""}`}
          onClick={() => setSelectedId(String(item.id))}>
          <title>{`${item.id} · ${kind} · ${item.from} → ${item.to}`}</title>
        </line>;
      })}
      {nodes.map((node) => {
        const id = String(node.id), point = positions.get(id);
        if (!point) return null;
        const type = String(node.type ?? "node");
        return <g key={id} className={`is-${type}`}>
          <circle cx={point.x} cy={point.y} r={type === "source" || type === "sink" ? 6 : 4.5}>
            <title>{`${id} · ${type}`}</title>
          </circle>
          {nodes.length <= 80 ? <text x={point.x + 7} y={point.y - 6}>{id}</text> : null}
        </g>;
      })}
    </svg>
    <div className="gas-public-topology-meta">
      <span>{useSourceCoordinates ? "使用原件X/Y坐标" : "使用确定性环形布局"}</span>
      <span>显示 {nodes.length}/{quality.node_count} 节点 · {connections.length}/{quality.connection_count} 连接</span>
      {selected ? <strong>{String(selected.id)} · {String(selected.type)} · {String(selected.from)} → {String(selected.to)}
        {" · "}{String(selected.length ?? "unknown")} {String(selected.length_unit ?? "")}</strong>
        : <em>点击管段或设备查看原件字段</em>}
    </div>
  </div>;
}

function GasLibWorkbench() {
  const [instances, setInstances] = useState<GasLibInstance[]>([]);
  const [selected, setSelected] = useState("");
  const [quality, setQuality] = useState<GasLibQuality | null>(null);
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    readJson("/api/v1/gas/engineering/public-data/gaslib/instances", controller.signal, gasLibInstances)
      .then((value) => { const items = value as GasLibInstance[]; setInstances(items); setSelected(items[0]?.instance_id ?? ""); setStatus("succeeded"); })
      .catch((caught: unknown) => { if (!controller.signal.aborted) { setStatus("failed"); setError(caught instanceof Error ? caught.message : "请求失败"); } });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setStatus("loading"); setError(null); setQuality(null);
    readJson(`/api/v1/gas/engineering/public-data/gaslib/instances/${encodeURIComponent(selected)}/quality?scenario_limit=2000`, controller.signal, gasLibQuality)
      .then((value) => { setQuality(value as GasLibQuality); setStatus("succeeded"); })
      .catch((caught: unknown) => { if (!controller.signal.aborted) { setStatus("failed"); setError(caught instanceof Error ? caught.message : "请求失败"); } });
    return () => controller.abort();
  }, [selected]);

  const active = instances.find((item) => item.instance_id === selected);
  return <section className="gas-public-workbench" data-testid="gas-gaslib-workbench">
    <label className="gas-public-select">GasLib 实例<select value={selected} onChange={(event) => setSelected(event.target.value)}>
      {instances.map((item) => <option key={item.instance_id} value={item.instance_id}>{item.instance_id} · {item.scenario_members} 场景</option>)}
    </select></label>
    {active ? <p>原件成员 {active.member_count} 个 · ZIP SHA-256 <code>{active.archive_sha256}</code></p> : null}
    {error ? <div role="alert" className="gas-public-error">{error}</div> : null}
    {status === "loading" ? <p role="status">正在核对 GasLib XML 跨文件引用和成员哈希……</p> : null}
    {quality ? <>
      <div className="gas-public-stat-grid">
        <article><span>节点</span><strong>{quality.node_count}</strong><small>公开基准</small></article>
        <article><span>管段</span><strong>{quality.pipe_count}</strong><small>XML 连接</small></article>
        <article><span>阀门/压气站</span><strong>{quality.valve_count} / {quality.compressor_station_count}</strong><small>设备边界</small></article>
        <article><span>场景</span><strong>{quality.scenarios_checked}/{quality.scenario_file_count}</strong><small>已检查边界</small></article>
      </div>
      {quality.quality_issues.length ? <article className="gas-public-error"><h4>质量异常</h4><ul>{quality.quality_issues.slice(0, 20).map((item) => <li key={item}>{item}</li>)}</ul></article>
        : <p className="gas-public-ok">当前实例通过成员哈希、XML 解析、端点引用与场景边界检查。</p>}
      <GasLibTopology quality={quality} />
      <section className="gas-public-two-col" data-testid="gas-gaslib-boundaries">
        <article>
          <h4>场景边界条件</h4>
          {quality.normalized_scenarios.slice(0, 3).map((scenario) => <details key={String(scenario.scenario_id)}>
            <summary>{String(scenario.scenario_id ?? "unknown")} · {String(scenario.file ?? "unknown")}</summary>
            {Array.isArray(scenario.nodes) ? scenario.nodes.slice(0, 30).map((node, nodeIndex) => {
              const value = record(node) ? node : {};
              const boundaries = Array.isArray(value.boundaries) ? value.boundaries : [];
              return <p key={`${String(value.node_id)}-${nodeIndex}`}>
                <strong>{String(value.node_id ?? "unknown")}</strong> · {String(value.type ?? "unknown")}
                {" · "}{boundaries.map((boundary) => record(boundary)
                  ? `${String(boundary.kind)} ${String(boundary.value ?? "unknown")} ${String(boundary.unit ?? "")}`
                  : "unknown").join("；") || "无边界"}
              </p>;
            }) : <p>unavailable</p>}
          </details>)}
          {quality.normalized_scenarios.length ? <p className="gas-window-note">
            仅显示前 {Math.min(3, quality.normalized_scenarios.length)} 个已核验场景，完整场景数量见上方统计。
          </p> : <p>当前实例没有可展示的场景边界。</p>}
        </article>
        <article data-testid="gas-gaslib-validation-status">
          <h4>工程计算状态</h4>
          <p><strong>原件、成员哈希、XML、端点引用和场景边界：</strong>{quality.status}</p>
          <p><strong>真实管网压力/流量/供气计算：</strong>unavailable</p>
          <p className="gas-window-note">
            尚未建立该 GasLib 实例与重庆授权管网及专业模型之间的校核关系。
            已验证的计算只包含确定性质检查，不输出物理工程结论。
          </p>
        </article>
      </section>
      <div className="gas-public-table-wrap"><table><thead><tr><th>连接ID</th><th>类型</th><th>起点</th><th>终点</th><th>长度/管径</th></tr></thead>
        <tbody>{quality.normalized_connections.slice(0, 80).map((item, index) => <tr key={String(item.id ?? index)}>
          <td>{String(item.id ?? "unknown")}</td><td>{String(item.type ?? "unknown")}</td>
          <td>{String(item.from ?? "unknown")}</td><td>{String(item.to ?? "unknown")}</td>
          <td>{String(item.length ?? "unknown")} / {String(item.diameter ?? "unknown")}</td></tr>)}</tbody></table></div>
      <Evidence value={quality} />
    </> : null}
  </section>;
}

export function GasPublicDataWorkbench() {
  const [tab, setTab] = useState<PublicTab>("phmsa");
  const activeLabel = useMemo(() => tabs.find((item) => item.id === tab)?.label ?? "", [tab]);
  return <section className="gas-public-workbench-shell" data-testid="gas-public-data-workbench">
    <nav className="gas-public-tabs" aria-label="公共数据工作台">
      {tabs.map((item) => <button type="button" key={item.id} aria-pressed={tab === item.id}
        className={tab === item.id ? "is-active" : ""} onClick={() => setTab(item.id)}>{item.label}</button>)}
    </nav>
    <div className="gas-public-workbench-identity">
      <strong>{activeLabel}</strong><span>公开研究 / 历史档案 · 只读 · 与重庆运营管网隔离</span>
    </div>
    {tab === "phmsa" ? <PhmsaWorkbench /> : tab === "dryad" ? <DryadWorkbench /> : <GasLibWorkbench />}
  </section>;
}
