import type { GasEvent } from "./contracts";
import type { GasMonitoringReport, MonitoringEvent } from "../../shared/contracts/platform";
import { eventKinds, eventStates } from "./presentation";

export type AlertFilter = "all" | "exceedance" | "missing" | "event";

export interface AlertCensus {
  exceedanceRecords: number;
  missingRecords: number;
  independentEvents: number;
  alertObjects: number;
}

export interface AlertRow {
  id: string;
  source: "monitoring_exceedance" | "monitoring_missing" | "registered_event";
  title: string;
  level: string;
  assetId: string | null;
  timeLabel: string;
  sortKey: string;
  trigger: string;
  trust: string;
  disposition: string;
  eventId?: string;
  observationId?: string;
  manifestSha256?: string;
}

const metricLabel = { pressure: "压力", flow: "流量" } as const;
const causeLabel = {
  above_upper: "读数连续高于样例上限",
  below_lower: "读数连续低于样例下限",
  no_usable_observation: "这段时间没有可用读数",
  within_limits: "读数回到样例范围",
  observations_resumed: "重新收到有效读数",
} as const;
const severityLabel = { critical: "严重", high: "高", medium: "中", low: "低", unknown: "待判断" } as const;

function triggerObservation(event: MonitoringEvent) {
  if (event.kind !== "limit_exceeded") return undefined;
  return event.evidence.find((item) => item.quality === "valid" && Date.parse(item.observed_at) === Date.parse(event.at));
}

function inDistrict(events: readonly GasEvent[], districtId: string | null | undefined) {
  if (!districtId) return events;
  return events.filter((item) => item.district_id === districtId);
}

export function alertRowActive(row: AlertRow, route: {
  gasEventId?: string; gasAssetId?: string; observationId?: string;
}) {
  if (route.observationId) return row.observationId === route.observationId;
  if (row.eventId) return row.eventId === route.gasEventId;
  return Boolean(row.assetId && row.assetId === route.gasAssetId);
}

export function buildAlertFeed(input: {
  monitoring: GasMonitoringReport | null;
  events: readonly GasEvent[];
  eventTotal: number | null;
  timelineHours?: ReadonlyMap<string, number>;
  districtId?: string | null;
  filter?: AlertFilter;
}): { census: AlertCensus; rows: AlertRow[] } {
  const scoped = inDistrict(input.events, input.districtId);
  const allowedAssets = input.districtId
    ? new Set(scoped.flatMap((item) => item.asset_ids ?? []))
    : null;
  const rows: AlertRow[] = [];
  const objectIds = new Set<string>();
  let exceedanceRecords = 0;
  let missingRecords = 0;

  for (const channel of input.monitoring?.channels ?? []) {
    if (allowedAssets && !allowedAssets.has(channel.asset_id)) continue;
    for (const event of channel.events) {
      if (event.kind === "recovered") continue;
      if (event.kind === "limit_exceeded") exceedanceRecords += 1;
      else missingRecords += 1;
      if (event.kind === "limit_exceeded") objectIds.add(channel.asset_id);
      const observation = triggerObservation(event);
      rows.push({
        id: `monitoring:${channel.asset_id}:${channel.sensor_id}:${channel.metric}:${event.kind}:${event.at}`,
        source: event.kind === "limit_exceeded" ? "monitoring_exceedance" : "monitoring_missing",
        title: `${metricLabel[channel.metric]}${event.kind === "limit_exceeded" ? (event.cause === "below_lower" ? "偏低" : "偏高") : "缺数"}`,
        level: event.kind === "limit_exceeded" ? "越限" : "缺数",
        assetId: channel.asset_id,
        timeLabel: event.at,
        sortKey: event.at,
        trigger: causeLabel[event.cause],
        trust: "本条尚未单独核验",
        disposition: "尚未形成处置单",
        observationId: observation?.source_record_id,
        manifestSha256: observation ? input.monitoring?.manifest_sha256 : undefined,
      });
    }
  }

  for (const item of scoped) {
    if (item.state !== "closed") {
      const primary = item.asset_ids?.[0];
      objectIds.add(primary ?? `event:${item.event_id}`);
    }
    const hours = input.timelineHours?.get(item.event_id);
    const assetId = item.asset_ids?.[0] ?? null;
    rows.push({
      id: `event:${item.event_id}`,
      source: "registered_event",
      title: item.title,
      level: "演练",
      assetId,
      timeLabel: hours === undefined ? "案例时刻未单列" : `${hours} h`,
      sortKey: hours === undefined ? "" : String(hours).padStart(8, "0"),
      trigger: eventKinds[item.event_kind],
      trust: item.risk_status === "confirmed" ? "风险已确认" : "风险尚未计算",
      disposition: item.state ? eventStates[item.state] : "状态未说明",
      eventId: item.event_id,
    });
  }

  rows.sort((a, b) => b.sortKey.localeCompare(a.sortKey) || a.id.localeCompare(b.id));
  const filter = input.filter ?? "all";
  const visible = rows.filter((row) => filter === "all"
    || (filter === "exceedance" && row.source === "monitoring_exceedance")
    || (filter === "missing" && row.source === "monitoring_missing")
    || (filter === "event" && row.source === "registered_event"));
  const independentEvents = input.districtId
    ? scoped.length
    : input.eventTotal ?? scoped.length;
  return {
    census: { exceedanceRecords, missingRecords, independentEvents, alertObjects: objectIds.size },
    rows: visible,
  };
}
