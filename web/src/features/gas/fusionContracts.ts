export const FUSION_PATH = "/api/v1/gas/engineering/research-pilot";
export type FusionMode = "topology" | "steady_hydraulics";
export type FusionCohort = "MAIN" | "SERVICE" | "MAIN_PE";
export type FusionPhase = "baseline" | "outage" | "restored";

type Source = {
  version?: string; source_ref?: string; source_snapshot_id?: string; snapshot?: string;
  source_version?: string; source_sha256?: string; model_file_sha256?: string;
};
export type FusionModel = {
  dataset_id: "schutterwald"; data_version: string; source_refs: string[];
  nodes: { id: string; coordinates: [number, number] }[];
  edges: { id: string; from_node_id: string; to_node_id: string; edge_type: string }[];
  presets: { id: string; label: string }[];
  source_boundaries: { node: string; pressure_bar: number; basis: string }[];
};
type Ratio = { numerator: number; denominator: number; scope: string };
type Ref = { source: Source; source_share: Ratio | null; statistic: { cohort_id: FusionCohort; reporting_year: number; event_kind: string } };
type Topic = {
  relationship: { topic_id: string; relation_scope: string };
  topic: { topic_id: string; topic: string; summary?: string };
  case: { case_id: string; source_ref: string };
  evidence: { evidence_id: string; section: string; summary?: string; source_ref?: string }[];
};
export type FusionOverview = {
  stable_sha256: string; manifest: { schema_version: number };
  counts: Record<string, number>; snapshots: Source[];
  capabilities: { capability_id: string; status: string; reason: string }[];
  pilot: { district_id: "500103"; name: string; model_geography: string; local_asset_mapping_status: string };
};
export type FusionAsset = {
  model: { status: string; fusion_snapshot_sha256: string; source: Source;
    asset: { execution_pipe_id: string; original_pipe_id: number; facility_type: "MAIN" | "SERVICE";
      from_node_id: string; to_node_id: string; material_grade: number | string | null;
      length_m: number | null; material_family: string | null; inner_diameter_mm: number | null;
      outer_diameter_mm: number | null; sdr: number | null; installation_year: number | null; in_service: boolean };
    cohorts: { cohort_id: FusionCohort; parent_cohort_id: FusionCohort | null }[] };
  historical_reference: { statistics_by_id: Record<string, Ref>; cohorts: Partial<Record<FusionCohort,
    { status: string; within_cohort_hazardous_share: Ratio | null }>> };
  case_knowledge: { cohorts: Partial<Record<FusionCohort, { status: string; topics: Topic[] }>> };
  project_fields: {
    contract: string; district_asset_id: null; model_asset_id: string; model_snapshot_id: string;
    health_score: { status: string; value: null; reason: string };
    indicators: { code: string; label: string; status: string; value: string | null; required_input?: string; source_field?: string }[];
  };
};
export type FusionContext = Pick<FusionAsset, "historical_reference" | "case_knowledge">;
export type FusionDraftInput = { pipe: string; cohort: FusionCohort; model_version: string; fusion_snapshot_sha256: string; mode: FusionMode };
export type FusionDraft = {
  draft_id: string; draft_sha256: string; expires_in_seconds: number;
  draft: { target_pipe_id: string; model_version: string; model_snapshot_id: string; fusion_snapshot_sha256: string;
    mode: FusionMode; execution_status: "not_run"; confirmation_status: "pending_user_confirmation";
    historical_references: string[]; case_references: string[] };
};
type Change = { common_count: number; reference_only_count: number; current_only_count: number; max_abs_delta: number | null };
export type HydraulicChanges = { status: string; pressure_bar?: Change; mass_flow_kg_s?: Change };
export type FusionRun = {
  result_sha256: string; input_sha256: string; execution_status: "completed" | "partial";
  input: FusionDraft["draft"];
  confirmation: { confirmed: true; evidence_ref: string };
  algorithms: { topology: string; hydraulics: string | null };
  units: { pressure: string; mass_flow: string; demand: string };
  restoration: { input_verified: boolean; topology_verified: boolean; baseline_result_reused: boolean };
  evidence: { model: { source: string; model_sha256: string; stage_result_hashes: string[] } };
  stages: { phase: FusionPhase; reachable_load_points: number; baseline_disconnected: number;
    newly_disconnected_load_points: number; demand_loss_kg_s: number; newly_disconnected_demand_kg_s: number;
    hydraulics: { status: string; reason?: string; mass_balance_error_kg_s?: number;
      pressure_bar?: Record<string, number>; mass_flow_kg_s?: Record<string, number> } }[];
  hydraulic_changes: Record<FusionPhase, HydraulicChanges>;
};
export type FusionComparison = { run_result_hashes: [string, string]; hydraulic_changes: HydraulicChanges;
  second_minus_first: { reachable_load_points: number; newly_disconnected_load_points: number; newly_disconnected_demand_kg_s: number } };
