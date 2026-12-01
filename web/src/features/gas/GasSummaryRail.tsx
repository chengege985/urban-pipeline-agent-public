import { useMemo } from "react";
import type { GasM2Binding } from "../../shared/contracts/platform";
import type { GasTopic } from "../../shared/routing/gasRoutes";
import { buildAlertFeed } from "./alertFeed";
import { useGasCockpit } from "./GasCockpitProvider";

interface SummaryCard {
  topic: GasTopic;
  label: string;
  value: string;
  detail: string;
  tone?: "warning" | "muted";
}

/**
 * Seven cockpit entries. Counts shown here are the same census as the alert
 * feed: exceedance records, registered events and deduplicated objects stay separate.
 */
export function GasSummaryRail({ binding }: { binding: GasM2Binding | null }) {
  const c = useGasCockpit();
  const value = c.caseView.data;
  const timelineHours = useMemo(() => new Map(
    (value?.timeline_events ?? []).map((item) => [item.event_id, item.time_hours]),
  ), [value]);
  const census = useMemo(() => buildAlertFeed({
    monitoring: c.monitoring.data,
    events: c.events.data?.items ?? [],
    eventTotal: c.events.data?.total ?? null,
    timelineHours,
    districtId: c.selectedDistrictId,
  }).census, [c.monitoring.data, c.events.data, timelineHours, c.selectedDistrictId]);
  const entities = value ? value.counts.pipes + value.counts.nodes + value.valves.length : null;
  const registry = c.summary.data?.total ?? null;
  const drills = (c.events.data?.items ?? []).filter((item) =>
    item.event_kind === "given_fault" || item.event_kind === "given_isolation" || item.event_kind === "synthetic_observation").length;
  const counted = Boolean(c.monitoring.data);
  const count = (n: number) => counted ? String(n) : "—";
  const cards: SummaryCard[] = [
    { topic: "assets", label: "管网实体", value: entities === null ? "—" : String(entities), detail: "案例拓扑中的管段、节点和阀门" },
    { topic: "assets", label: "登记资产", value: registry === null ? "—" : String(registry), detail: binding ? "登记册条数，含用户对象，不是实体数" : "登记册尚未装入" },
    { topic: "monitoring", label: "监测越限", value: count(census.exceedanceRecords), detail: "压力或流量超出样例", tone: census.exceedanceRecords > 0 ? "warning" : undefined },
    { topic: "monitoring", label: "缺测记录", value: count(census.missingRecords), detail: "这段时间没有可用读数" },
    { topic: "alerts", label: "演练阶段", value: c.events.data ? String(drills) : "—", detail: "演示设定的相对时刻，不是现场告警" },
  ];
  return <section className="gas-summary-rail" aria-label="燃气运行指标" data-testid="gas-summary-rail">
    {cards.map((card) => <button type="button" key={card.label} className="gas-summary-card"
      data-topic={card.topic} data-tone={card.tone} onClick={() => c.openTopic(card.topic)}>
      <span className="gas-summary-label">{card.label}</span>
      <strong>{card.value}</strong>
      <small>{card.detail}</small>
    </button>)}
  </section>;
}
