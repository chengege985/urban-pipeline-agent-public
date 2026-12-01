/**
 * Build identity contract shared by the emitted build-identity.json and the
 * API's /api/v1/gas/engineering/runtime-identity response. The portal compares
 * both so a stale bundle or stale API is visible instead of silently accepted.
 */
export type GasBuildIdentityState = "match" | "mismatch" | "unknown";

export interface GasFrontendBuildIdentity {
  edition: "project" | "competition";
  sourceCommit: string | null;
  sourceTree: string | null;
  contractSha256: string | null;
  contractPath: string;
}

export interface GasRuntimeBuildIdentity {
  service: "gas-synthetic";
  data_mode: "synthetic";
  source_commit: string | null;
  source_tree: string | null;
  contract_sha256: string | null;
  contract_path: string;
  model_id: string;
  model_status: "unavailable" | "starting" | "ready";
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const optionalRevision = (value: unknown) => value === null || (typeof value === "string" && /^[a-f0-9]{40}$/.test(value));
const optionalDigest = (value: unknown) => value === null || (typeof value === "string" && /^[a-f0-9]{64}$/.test(value));

export function validGasFrontendBuildIdentity(value: unknown): value is GasFrontendBuildIdentity {
  return record(value)
    && (value.edition === "project" || value.edition === "competition")
    && optionalRevision(value.sourceCommit) && optionalRevision(value.sourceTree)
    && optionalDigest(value.contractSha256) && typeof value.contractPath === "string";
}

export function validGasRuntimeBuildIdentity(value: unknown): value is GasRuntimeBuildIdentity {
  return record(value)
    && value.service === "gas-synthetic" && value.data_mode === "synthetic"
    && optionalRevision(value.source_commit) && optionalRevision(value.source_tree)
    && optionalDigest(value.contract_sha256) && typeof value.contract_path === "string"
    && typeof value.model_id === "string" && value.model_id.length > 0
    && ["unavailable", "starting", "ready"].includes(String(value.model_status));
}

export function identityMatch(
  frontend: GasFrontendBuildIdentity | null, runtime: GasRuntimeBuildIdentity | null,
): GasBuildIdentityState {
  if (!frontend || !runtime) return "unknown";
  if (!frontend.sourceCommit || !runtime.source_commit || !frontend.contractSha256 || !runtime.contract_sha256) return "unknown";
  return frontend.sourceCommit === runtime.source_commit && frontend.contractSha256 === runtime.contract_sha256
    ? "match" : "mismatch";
}
