import { useEffect, useMemo, useRef, useState } from "react";
import { useGasCockpit } from "./GasCockpitProvider";
import { GasReadError } from "./GasDetails";
import { alertRowActive, buildAlertFeed, type AlertFilter, type AlertRow } from "./alertFeed";

const filters: Array<[AlertFilter, string]> = [
  ["all", "分类"],
  ["exceedance", "越限"],
  ["missing", "缺测"],
  ["event", "演练"],
];

function countText(error: boolean, ready: boolean, value: number) {
  if (error) return "不可用";
  if (!ready) return "—";
  return String(value);
}

function showTime(value: string) {
  const hours = /^(\d+(?:\.\d+)?) h$/.exec(value);
  if (hours) return `${hours[1]} 小时`;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const date = new Date(ms + 8 * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function showTitle(title: string) {
  return title
    .replaceAll("synthetic_observation", "")
    .replaceAll("given_isolation", "")
    .replaceAll("given_fault", "")
    .replaceAll("合成案例", "演示案例")
    .replaceAll("合成", "演示")
    .replace(/\s+/g, " ")
    .trim();
}

export function GasAlertFeed() {
  const c = useGasCockpit();
  const [filter, setFilter] = useState<AlertFilter>("all");
  const [paused, setPaused] = useState(false);
  const [hover, setHover] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const timelineHours = useMemo(() => new Map(
    (c.caseView.data?.timeline_events ?? []).map((item) => [item.event_id, item.time_hours]),
  ), [c.caseView.data]);
  const feed = useMemo(() => buildAlertFeed({
    monitoring: c.monitoring.data,
    events: c.events.data?.items ?? [],
    eventTotal: c.events.data?.total ?? null,
    timelineHours,
    districtId: c.selectedDistrictId,
    filter,
  }), [c.monitoring.data, c.events.data, timelineHours, c.selectedDistrictId, filter]);
  const moving = !paused && !hover && !c.reducedMotion && feed.rows.length > 3;

  useEffect(() => {
    const node = listRef.current;
    if (!moving || !node) return undefined;
    const timer = window.setInterval(() => {
      const next = node.scrollTop + 1;
      node.scrollTop = next >= node.scrollHeight - node.clientHeight - 1 ? 0 : next;
    }, 48);
    return () => window.clearInterval(timer);
  }, [moving, feed.rows]);

  const monitoringReady = Boolean(c.monitoring.data);
  const eventsReady = Boolean(c.events.data);
  const open = (row: AlertRow) => {
    setPaused(true);
    if (row.source === "registered_event" && row.eventId) {
      c.go({
        gasEventId: row.eventId, gasAssetId: row.assetId ?? undefined, gasSection: "events",
        gasMap: "topology", gasStep: undefined, gasCatalogueOpen: false, topic: undefined,
      });
      return;
    }
    if (row.observationId && row.manifestSha256) {
      c.go({
        gasObservation: { observation_id: row.observationId, manifest_sha256: row.manifestSha256 },
        gasAssetId: row.assetId ?? undefined, gasEventId: undefined, gasSection: "events",
        gasMap: "topology", gasStep: undefined, gasCatalogueOpen: false, topic: undefined,
      });
      return;
    }
    if (row.assetId) c.locateAssetsOnMap({ view: "topology", assetId: row.assetId });
  };
  const active = (row: AlertRow) => alertRowActive(row, {
    gasEventId: c.route.gasEventId,
    gasAssetId: c.route.gasAssetId,
    observationId: c.route.gasObservation?.observation_id,
  });

  return <div className="gas-alert-feed" data-testid="gas-alert-feed">
    <div className="gas-alert-census" aria-label="预警计数" hidden>
      <div><span>越限记录</span><strong data-testid="gas-alert-exceedance">{countText(Boolean(c.monitoring.error), monitoringReady, feed.census.exceedanceRecords)}</strong></div>
      <div><span>独立事件</span><strong data-testid="gas-alert-events">{countText(Boolean(c.events.error), eventsReady, feed.census.independentEvents)}</strong></div>
      <div><span>涉及对象</span><strong data-testid="gas-alert-objects">{countText(Boolean(c.monitoring.error || c.events.error), monitoringReady && eventsReady, feed.census.alertObjects)}</strong></div>
    </div>
    {c.mode === "risk" ? <p className="gas-mode-message">当前没有真实风险排名。下面是演示监测和已登记事件。</p> : null}
    <div className="gas-alert-toolbar">
      <div role="group" aria-label="筛选预警">{filters.map(([id, label]) =>
        <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
      <button type="button" className="gas-alert-scroll" aria-pressed={paused} onClick={() => setPaused((current) => !current)}>{paused ? "继续滚动" : "暂停滚动"}</button>
    </div>
    {c.monitoring.error ? <GasReadError error={c.monitoring.error} retry={c.monitoring.retry} label="重试监测预警" /> : null}
    {c.events.error ? <GasReadError error={c.events.error} retry={c.events.retry} label="重试事件列表" /> : null}
    {c.monitoring.status === "loading" && !c.monitoring.data ? <p role="status">正在读取监测预警…</p> : null}
    <div className="gas-alert-list" ref={listRef} role="list" aria-label="监测预警列表"
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {([
        ["监测越限", feed.rows.filter((row) => row.source === "monitoring_exceedance")],
        ["缺测记录", feed.rows.filter((row) => row.source === "monitoring_missing")],
        ["独立事件", feed.rows.filter((row) => row.source === "registered_event" && row.level !== "演练")],
        ["演练阶段", feed.rows.filter((row) => row.level === "演练")],
      ] as const).filter(([, rows]) => filter === "all" || rows.length > 0).map(([title, rows]) => <section key={title} className="gas-alert-group" aria-label={title}>
        <h3>{title}<span>{rows.length}</span></h3>
        {rows.length ? rows.map((row) => <div role="listitem" key={row.id} className="gas-alert-item" data-alert-source={row.source}>
          <button type="button" className="gas-alert-row" aria-pressed={active(row)} onClick={() => open(row)}>
            <span className="gas-alert-level" data-level={row.level}>{row.level}</span>
            <strong>{showTitle(row.title)}</strong>
            <small>{row.level === "演练" ? "演练对象" : "管段"} {row.assetId?.replace(/^syn-gas-(pipe|node|valve|event)-/, "") ?? "未关联"} · {row.level === "演练" ? "演练时刻 " : ""}{showTime(row.timeLabel)}</small>
            <small>{showTitle(row.trigger)} · {row.disposition}</small>
          </button>
        </div>) : <p className="gas-window-note">{title === "独立事件" ? "没有独立于演练的事件。" : title === "演练阶段" ? "没有演练阶段。演练时刻不是现场时钟。" : "这一类现在是空的。"}</p>}
      </section>)}
    </div>
    {monitoringReady && eventsReady && !feed.rows.length ? <p className="gas-window-note">当前筛选没有预警。不把空结果补成正常工况。</p> : null}
    <button type="button" className="gas-catalogue-entry" onClick={() => c.openTopic("assets")}>查看全部管段</button>
  </div>;
}
