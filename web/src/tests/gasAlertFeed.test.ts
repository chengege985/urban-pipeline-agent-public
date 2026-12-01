import { describe, expect, it } from "vitest";
import { alertRowActive, buildAlertFeed } from "../features/gas/alertFeed";
import type { GasEvent } from "../features/gas/contracts";
import type { GasMonitoringReport } from "../shared/contracts/platform";

const source = { source_id: "syn-monitor-readings", source_version: "1", source_sha256: "a".repeat(64) };
const at = "2026-11-18T00:05:00Z";
const later = "2026-11-18T00:15:00Z";

function event(id: string, patch: Partial<GasEvent> = {}): GasEvent {
  return {
    event_id: id, title: id, event_kind: "given_fault", severity: "high", state: "open",
    data_mode: "synthetic", source_status: "synthetic_fixture", district_id: "500103",
    asset_ids: ["syn-gas-pipe-K-001"], risk_status: "not_computed", limitation: "合成",
    ...patch,
  };
}

const report: GasMonitoringReport = {
  data_mode: "synthetic", validation_status: "not_business_validated", dataset_id: "syn-monitor-demo",
  dataset_version: "1", manifest_sha256: "b".repeat(64), policy_id: "synthetic-demo",
  evaluated_at: later, window_start: "2026-11-18T00:00:00Z", cadence_seconds: 300,
  sustained_samples: 2, missing_samples: 2, monitoring_source: source,
  channels: [
    {
      asset_id: "syn-gas-pipe-K-001", sensor_id: "syn-pressure", metric: "pressure", unit: "MPa",
      state: "limit_exceeded", lower: null, upper: 2, off_schedule_observations: 0, last_usable_at: at,
      asset_evidence: { ...source, source_record_id: "asset", source_row: 1 },
      events: [
        {
          kind: "limit_exceeded", at, previous_state: "observing", cause: "above_upper", missing_slots: [],
          evidence: [{ ...source, source_record_id: "obs-1", source_row: 2, observed_at: at, value: 3, unit: "MPa", quality: "valid" }],
        },
        {
          kind: "limit_exceeded", at: later, previous_state: "limit_exceeded", cause: "above_upper", missing_slots: [],
          evidence: [{ ...source, source_record_id: "obs-2", source_row: 3, observed_at: later, value: 3.2, unit: "MPa", quality: "valid" }],
        },
        {
          kind: "data_missing", at: "2026-11-18T00:20:00Z", previous_state: "limit_exceeded",
          cause: "no_usable_observation", evidence: [], missing_slots: ["2026-11-18T00:20:00Z"],
        },
      ],
    },
    {
      asset_id: "syn-gas-pipe-K-009", sensor_id: "syn-flow", metric: "flow", unit: "Nm3/h",
      state: "data_missing", lower: null, upper: null, off_schedule_observations: 0, last_usable_at: null,
      asset_evidence: { ...source, source_record_id: "asset-9", source_row: 9 },
      events: [{
        kind: "data_missing", at: "2026-11-18T00:25:00Z", previous_state: "observing",
        cause: "no_usable_observation", evidence: [], missing_slots: ["2026-11-18T00:25:00Z"],
      }],
    },
  ],
};

describe("alert feed keeps three populations separate", () => {
  const events = [
    event("e-1"),
    event("e-2", { asset_ids: ["syn-gas-pipe-K-003"], district_id: "500105", state: "closed" }),
  ];

  it("does not add missing records or repeated assets into the exceedance and object counts", () => {
    const feed = buildAlertFeed({ monitoring: report, events, eventTotal: 2 });
    const wide = buildAlertFeed({
      monitoring: report,
      events: [event("e-wide", { asset_ids: ["syn-gas-pipe-K-001", "syn-gas-pipe-K-002", "syn-gas-pipe-K-003", "syn-gas-pipe-K-004", "syn-gas-pipe-K-005", "syn-gas-pipe-K-006", "syn-gas-pipe-K-007", "syn-gas-pipe-K-008", "syn-gas-pipe-K-009"] })],
      eventTotal: 1,
    });
    expect(feed.census).toEqual({ exceedanceRecords: 2, missingRecords: 2, independentEvents: 2, alertObjects: 1 });
    expect(wide.census.alertObjects).toBe(1);
    expect(feed.rows.filter((row) => row.source === "monitoring_exceedance")).toHaveLength(2);
    expect(feed.rows.filter((row) => row.source === "registered_event")).toHaveLength(2);
    expect(feed.rows.some((row) => row.disposition === "尚未形成处置单")).toBe(true);
    expect(feed.rows.some((row) => row.trust === "本条尚未单独核验")).toBe(true);
    expect(feed.rows.find((row) => row.observationId === "obs-2")?.manifestSha256).toBe(report.manifest_sha256);
  });

  it("keeps an unmapped monitoring channel out of a selected district", () => {
    const feed = buildAlertFeed({ monitoring: report, events, eventTotal: 2, districtId: "500105" });
    expect(feed.census.independentEvents).toBe(1);
    expect(feed.census.exceedanceRecords).toBe(0);
    expect(feed.census.alertObjects).toBe(0);
    expect(feed.rows.map((row) => row.eventId)).toEqual(["e-2"]);
  });

  it("highlights only the selected observation when several rows share an asset", () => {
    const feed = buildAlertFeed({ monitoring: report, events, eventTotal: 2 });
    const first = feed.rows.find((row) => row.observationId === "obs-2");
    const sameAsset = feed.rows.find((row) => row.observationId === "obs-1");
    expect(first && sameAsset).toBeTruthy();
    expect(alertRowActive(first!, { observationId: "obs-2", gasAssetId: "syn-gas-pipe-K-001" })).toBe(true);
    expect(alertRowActive(sameAsset!, { observationId: "obs-2", gasAssetId: "syn-gas-pipe-K-001" })).toBe(false);
  });

  it("filters the visible rows without rewriting the census", () => {
    const feed = buildAlertFeed({ monitoring: report, events, eventTotal: 4, filter: "event" });
    expect(feed.rows.every((row) => row.source === "registered_event")).toBe(true);
    expect(feed.census.exceedanceRecords).toBe(2);
    expect(feed.census.independentEvents).toBe(4);
  });
});
