import { useEffect, useState } from "react";
import { BrowserGasTransport } from "./engineeringApi";
import {
  identityMatch,
  validGasFrontendBuildIdentity,
  validGasRuntimeBuildIdentity,
  type GasFrontendBuildIdentity,
  type GasRuntimeBuildIdentity,
} from "./gasBuildIdentityContract";
import "./gas-build-identity.css";

/** Compact source/contract/model identity badge. Same-origin GETs only. */
export function GasBuildIdentity() {
  const [frontend, setFrontend] = useState<GasFrontendBuildIdentity | null>(null);
  const [runtime, setRuntime] = useState<GasRuntimeBuildIdentity | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    void (async () => {
      const [asset, identity] = await Promise.all([
        fetch(`${import.meta.env.BASE_URL}build-identity.json`, { cache: "no-store", signal: controller.signal })
          .then((response) => (response.ok ? response.json() : null)).catch(() => null),
        new BrowserGasTransport().send({ method: "GET", path: "/api/v1/gas/engineering/runtime-identity", signal: controller.signal })
          .then((response) => (response.status === 200 ? response.body : null)).catch(() => null),
      ]);
      if (controller.signal.aborted) return;
      setFrontend(validGasFrontendBuildIdentity(asset) ? asset : null);
      setRuntime(validGasRuntimeBuildIdentity(identity) ? identity : null);
      setLoaded(true);
      window.clearTimeout(timer);
    })();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, []);
  const state = identityMatch(frontend, runtime);
  const commit = frontend?.sourceCommit ?? runtime?.source_commit ?? null;
  const contract = frontend?.contractSha256 ?? runtime?.contract_sha256 ?? null;
  const short = (value: string | null, fallback: string) => value ? value.slice(0, 8) : fallback;
  const label = !loaded ? "构建身份检测中"
    : state === "mismatch" ? `版本不一致 · ${short(commit, "未登记")}`
    : `构建 ${short(commit, "未登记")} · 合同 ${short(contract, "未登记")} · ${runtime?.model_id ?? "模型未探测"}`;
  return <span className="gas-build-identity" role="status" data-testid="gas-build-identity"
    data-identity-state={state} data-source-commit={commit ?? ""} data-contract-sha256={contract ?? ""}
    data-model-id={runtime?.model_id ?? ""} data-model-status={runtime?.model_status ?? "unknown"}
    title={[
      `前端源码 ${frontend?.sourceCommit ?? "未登记"}`,
      `后端源码 ${runtime?.source_commit ?? "未登记"}`,
      `源码 Tree ${runtime?.source_tree ?? frontend?.sourceTree ?? "未登记"}`,
      `合同 SHA-256 ${contract ?? "未登记"}`,
      `模型 ${runtime?.model_id ?? "未探测"} · ${runtime?.model_status ?? "unknown"}`,
    ].join("\n")}>
    {label}
  </span>;
}
