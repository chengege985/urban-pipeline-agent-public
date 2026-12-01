import type { GasAsset, GasEvent } from "./contracts";

export const assetTypes: Record<GasAsset["asset_type"], string> = {
  pipe: "管段", valve: "阀门", node: "节点", source: "气源", consumer: "消费对象",
  regulator: "调压节点", junction: "普通节点",
};
export const eventKinds: Record<GasEvent["event_kind"], string> = {
  given_fault: "假设故障", given_isolation: "假设关阀", synthetic_observation: "在线监测",
};
export const eventStates: Record<NonNullable<GasEvent["state"]>, string> = {
  synthetic_given: "监测设定", open: "待处理", acknowledged: "已确认", closed: "已关闭",
};
type LocatedObject = Pick<GasAsset, "data_mode" | "source_status" | "location_status" | "location">;
export function hasAuthorizedGasLocation(item: LocatedObject): boolean {
  const point = item.location;
  return item.data_mode === "real_authorized" && item.source_status === "authorized"
    && item.location_status === "authorized" && point != null
    && ["wgs84", "gcj02"].includes(point.coordinate_system)
    && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
    && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90;
}
export function gasLocationReason(item: LocatedObject): string {
  if (item.data_mode !== "real_authorized" || item.source_status !== "authorized") return "没有经授权的真实 GIS 点位；未获授权的坐标不能用于地图定位。";
  if (!hasAuthorizedGasLocation(item)) return "坐标缺失、无效或未获授权，地图定位已禁用。";
  return "接口提供了合法授权坐标，但当前未接入 GIS 定位能力，定位仍不可用。";
}
export function relatedAssetIds(event: GasEvent): string[] {
  return [...new Set(event.asset_ids ?? [])];
}

/** The case fault used as the official explanation demo. Returns null when that event is not loaded. */
export function faultDemoRoute(events: readonly GasEvent[]): { gasEventId: string; gasAssetId: string } | null {
  const fault = events.find((item) => item.event_kind === "given_fault" && (item.asset_ids ?? []).includes("syn-gas-pipe-K-001"))
    ?? events.find((item) => item.event_kind === "given_fault");
  if (!fault) return null;
  const assetId = (fault.asset_ids ?? []).find((id) => id.includes("-pipe-")) ?? fault.asset_ids?.[0];
  return assetId ? { gasEventId: fault.event_id, gasAssetId: assetId } : null;
}

/** Chinese label for an event. The API title can contain raw enum names, so prefer the kind and pipe id. */
export function eventLabel(event: GasEvent): string {
  const kind = eventKinds[event.event_kind];
  const pipe = (event.asset_ids ?? []).find((id) => id.includes("-pipe-"))?.replace(/^syn-gas-pipe-/, "");
  const title = event.title && /[\u4e00-\u9fa5]/.test(event.title) && !/given_|synthetic_|syn-gas-/.test(event.title)
    ? event.title : undefined;
  return title ?? (pipe ? `${kind} · ${pipe}` : kind);
}
