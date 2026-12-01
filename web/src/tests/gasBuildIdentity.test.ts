import { describe, expect, it } from "vitest";
import {
  identityMatch,
  validGasFrontendBuildIdentity,
  validGasRuntimeBuildIdentity,
  type GasFrontendBuildIdentity,
  type GasRuntimeBuildIdentity,
} from "../features/gas/gasBuildIdentityContract";

const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const CONTRACT = "c".repeat(64);

const frontend: GasFrontendBuildIdentity = {
  edition: "project", sourceCommit: COMMIT, sourceTree: "d".repeat(40),
  contractSha256: CONTRACT, contractPath: "engineering/contract.json",
};
const runtime: GasRuntimeBuildIdentity = {
  service: "gas-synthetic", data_mode: "synthetic",
  source_commit: COMMIT, source_tree: "d".repeat(40), contract_sha256: CONTRACT,
  contract_path: "engineering/contract.json", model_id: "Qwen3.8-27B", model_status: "ready",
};

describe("gas build identity", () => {
  it("accepts the emitted frontend and runtime shapes", () => {
    expect(validGasFrontendBuildIdentity(frontend)).toBe(true);
    expect(validGasRuntimeBuildIdentity(runtime)).toBe(true);
    expect(validGasFrontendBuildIdentity({ ...frontend, sourceCommit: "not-a-commit" })).toBe(false);
    expect(validGasRuntimeBuildIdentity({ ...runtime, model_status: "probing" })).toBe(false);
  });

  it("matches only identical commit and contract digests", () => {
    expect(identityMatch(frontend, runtime)).toBe("match");
    expect(identityMatch(frontend, { ...runtime, source_commit: OTHER })).toBe("mismatch");
    expect(identityMatch(frontend, { ...runtime, contract_sha256: "e".repeat(64) })).toBe("mismatch");
    expect(identityMatch(frontend, { ...runtime, source_commit: null })).toBe("unknown");
    expect(identityMatch(null, runtime)).toBe("unknown");
  });
});
