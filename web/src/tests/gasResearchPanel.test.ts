import { describe, expect, it } from "vitest";
import { GAS_PUBLIC_INTENTS, gasKnowledgeCatalog, researchSources } from "../features/gas/GasResearchPanel";
import {
  dryadCatalog,
  dryadSeries,
  dryadUtcBound,
  gasLibQuality,
  phmsaAnalytics,
  phmsaSimilar,
  publicHttpStatus,
} from "../features/gas/GasPublicDataWorkbench";

const catalog = {
  status: "ready" as const, corpus_id: "gas-public-20261124", corpus_version: "gas-public-catalog-20261124",
  retrieval_mode: "bm25" as const, vector_status: { available: false }, wiki_path: null, limitation: "只读公开语料",
  documents: [
    { document_id: "GAS-GASLIB", title: "GasLib 公开燃气网络基准", version: "20261124", scope: "internal", sensitivity: "public" },
    { document_id: "GAS-K001", title: "K-001 GAS-M0 合成拓扑", version: "20261124", scope: "internal", sensitivity: "synthetic" },
  ],
};

describe("gas research topic contract", () => {
  it("validates the knowledge catalog and derives source identity from registry fields", () => {
    expect(gasKnowledgeCatalog(catalog)).toBe(true);
    expect(researchSources(catalog)).toEqual([
      { id: "GAS-GASLIB", title: "GasLib 公开燃气网络基准", version: "20261124", scope: "internal", identity: "public" },
      { id: "GAS-K001", title: "K-001 GAS-M0 合成拓扑", version: "20261124", scope: "internal", identity: "synthetic" },
    ]);
    expect(researchSources(null)).toEqual([]);
  });
  it("rejects malformed catalogs instead of rendering guessed cards", () => {
    expect(gasKnowledgeCatalog({ ...catalog, documents: [{ title: "无ID" }] })).toBe(false);
    expect(gasKnowledgeCatalog({ ...catalog, retrieval_mode: "semantic" })).toBe(false);
    expect(gasKnowledgeCatalog({ ...catalog, status: "ready", limitation: undefined })).toBe(false);
  });
  it("keeps the public-data intent set aligned with the backend contract", () => {
    expect([...GAS_PUBLIC_INTENTS].sort()).toEqual([
      "dryad_query", "dryad_series_query", "gaslib_quality_query", "knowledge_query",
      "phmsa_analytics_query", "phmsa_query", "phmsa_similar_query",
      "public_report_query", "simulation_query",
    ]);
  });
});

const evidence = {
  version: "test",
  status: "checked",
  evidence_refs: ["archive:sha256:abc"],
  limitations: ["公开研究数据不代表重庆管网"],
};

describe("gas public-data workbench contracts", () => {
  it("accepts only deterministic PHMSA aggregate and similar-case payloads", () => {
    const analytics = {
      version: "test", status: "succeeded", limitations: evidence.limitations,
      dataset_id: "US-PHMSA-INCIDENT", total_matched: 2,
      year_counts: [{ year: 2020, count: 2, evidence_refs: ["phmsa:row:2"] }],
      category_counts: [{ label: "gas_distribution", count: 2 }],
      cause_counts: [{ label: "Corrosion", count: 1 }],
      state_counts: [{ label: "TX", count: 1 }],
      filters: { category: "gas_distribution" },
      missing_year: 0, missing_cause: 0, archive_evidence_refs: evidence.evidence_refs,
      analytics_sha256: "a".repeat(64),
    };
    expect(phmsaAnalytics(analytics)).toBe(true);
    expect(phmsaAnalytics({ ...analytics, total_matched: -1 })).toBe(false);
    expect(phmsaSimilar({ ...evidence, dataset_id: "US-PHMSA-INCIDENT", total: 1,
      items: [{ record_id: "R-1", evidence_ref: "phmsa:row:2" }] })).toBe(true);
    expect(phmsaSimilar({ ...evidence, dataset_id: "US-PHMSA-INCIDENT", total: 1, items: "bad" })).toBe(false);
  });

  it("keeps Dryad experiment identity, missing values and bounded windows explicit", () => {
    const experiment = {
      experiment_id: "Experiment_1", run_id: "Experiment_1.2022-04-25",
      filename: "Experiment_1.csv", record_count: 2,
      columns: ["Date", "CH4"], missing_counts: { CH4: 1 }, evidence_ref: "dryad:Experiment_1.csv:sha256:abc",
      conditions: {
        condition_kind: "baseline", day_number: 1, total_flow_slpm: 10, leak_depth_m: 0.9,
        composition_percent: { CH4: 85, AIR: 15 }, source_text: "Baseline experiment",
        source_line: 10, evidence_ref: "dryad:README.md:line:10:sha256:abc",
      },
    };
    expect(dryadCatalog({ ...evidence, dataset_id: "US-DRYAD-CH4", file_count: 2,
      total_records: 2, columns_consistent: true, experiments: [experiment] })).toBe(true);
    expect(dryadSeries({ ...evidence, dataset_id: "US-DRYAD-CH4", experiment_id: "Experiment_1",
      run_id: "Experiment_1.2022-04-25",
      filename: "Experiment_1.csv", member_sha256: "b".repeat(64), columns: ["Date", "CH4"],
      timestamp_column: "Date", time_basis: "dataset_local_unverified", timezone_status: "unverified",
      parsed_timestamp_count: 1, unparsed_timestamp_count: 0,
      total_matched: 1, offset: 0, limit: 120, items: [{ row_number: 2, timestamp: "2022-04-25",
        values: { Date: "2022-04-25", CH4: null }, missing_fields: ["CH4"], quality_flags: ["missing:CH4"] }],
      series_sha256: "c".repeat(64) })).toBe(true);
    expect(dryadSeries({ ...evidence, dataset_id: "US-DRYAD-CH4", experiment_id: "Experiment_1" })).toBe(false);
    expect(dryadUtcBound("2022-04-25T12:00")).toBe("2022-04-25T12:00");
    expect(dryadUtcBound("2022-04-25T12:00+08:00")).toBe("2022-04-25T12:00+08:00");
    expect(dryadCatalog({ ...evidence, dataset_id: "US-DRYAD-CH4", file_count: 2,
      total_records: 2, columns_consistent: true,
      experiments: [{ ...experiment, conditions: { ...experiment.conditions, leak_depth_m: -1 } }] })).toBe(false);
  });

  it("validates GasLib topology counts and maps read-only errors to explicit Chinese states", () => {
    expect(gasLibQuality({ ...evidence, dataset_id: "DE-GASLIB", instance_id: "GasLib-11",
      node_count: 11, connection_count: 11, pipe_count: 8, valve_count: 1, compressor_station_count: 1,
      scenario_file_count: 3, scenarios_checked: 3, quality_issues: [],
      normalized_nodes: [{ id: "N1" }], normalized_connections: [{ id: "P1" }],
      normalized_scenarios: [{ scenario_id: "scenario-1", nodes: [] }] })).toBe(true);
    expect(gasLibQuality({ ...evidence, dataset_id: "DE-GASLIB", instance_id: "GasLib-11" })).toBe(false);
    expect(publicHttpStatus(401)).toContain("身份认证");
    expect(publicHttpStatus(403)).toContain("授权");
    expect(publicHttpStatus(409)).toContain("版本");
    expect(publicHttpStatus(503)).toContain("不可用");
  });
});
