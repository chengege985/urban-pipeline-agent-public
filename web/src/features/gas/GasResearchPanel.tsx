import { useCallback } from "react";
import type { GasKnowledgeCatalogResponse } from "../../shared/contracts/platform";
import { useGasCockpit } from "./GasCockpitProvider";
import { useGasRead } from "./useGasRead";
import { GasPublicDataWorkbench } from "./GasPublicDataWorkbench";

/** 只读公共研究数据意图：与后端 agent.py 的 GasAgentIntent 保持一致。 */
export const GAS_PUBLIC_INTENTS = new Set([
  "phmsa_query", "phmsa_analytics_query", "phmsa_similar_query",
  "dryad_query", "dryad_series_query", "public_report_query",
  "simulation_query", "gaslib_quality_query", "knowledge_query",
]);

const PRESETS = [
  { label: "PHMSA 事故检索", question: "查询 PHMSA 历史燃气事故中与管道腐蚀相关的案例" },
  { label: "Dryad 实验条件", question: "Dryad 甲烷释放实验的释放条件和测量指标有哪些" },
  { label: "GasLib 网络质量", question: "GasLib 公开燃气网络基准的数据质量如何" },
  { label: "来源与适用范围", question: "当前知识库有哪些来源，各自适用范围是什么" },
] as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 严格校验 knowledge catalog 合同；不猜测字段，不合合同即失败降级。 */
export function gasKnowledgeCatalog(value: unknown): value is GasKnowledgeCatalogResponse {
  return record(value)
    && (value.status === "ready" || value.status === "unavailable")
    && typeof value.corpus_id === "string"
    && (value.retrieval_mode === "bm25" || value.retrieval_mode === "hybrid" || value.retrieval_mode === "none")
    && Array.isArray(value.documents)
    && value.documents.every((doc) => record(doc) && typeof doc.document_id === "string"
      && typeof doc.title === "string")
    && typeof value.limitation === "string";
}

export type GasResearchSource = {
  id: string; title: string; version: string; scope: string; identity: "public" | "synthetic" | "internal";
};

/** 目录卡片：来源身份只由登记字段推出，不从标题推断。 */
export function researchSources(catalog: GasKnowledgeCatalogResponse | null): GasResearchSource[] {
  if (!catalog || catalog.status !== "ready") return [];
  return (catalog.documents ?? []).filter(record).map((doc) => {
    const sensitivity = String(doc.sensitivity ?? "internal");
    const identity: GasResearchSource["identity"] = sensitivity === "synthetic"
      ? "synthetic" : sensitivity === "public" ? "public" : "internal";
    return {
      id: String(doc.document_id),
      title: String(doc.title),
      version: String(doc.version ?? "版本未标"),
      scope: String(doc.scope ?? "scope 未标"),
      identity,
    };
  });
}

async function readCatalog(signal: AbortSignal): Promise<GasKnowledgeCatalogResponse> {
  const response = await fetch("/api/v1/gas/engineering/knowledge/catalog", {
    credentials: "same-origin", headers: { Accept: "application/json" }, signal,
  });
  if (response.status !== 200) throw new Error(`gas knowledge catalog HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!gasKnowledgeCatalog(body)) throw new Error("gas knowledge catalog contract mismatch");
  return body;
}

const CATALOG_KEY = "gas-public-catalog";

export function GasResearchPanel() {
  const c = useGasCockpit();
  const read = useCallback((signal: AbortSignal) => readCatalog(signal), []);
  const catalog = useGasRead(CATALOG_KEY, read);
  const sources = researchSources(catalog.data);
  const result = c.agent.result;
  const publicResult = result && GAS_PUBLIC_INTENTS.has(result.intent) ? result : null;
  return <section className="gas-research" data-testid="gas-research-panel">
    <header className="gas-research-head">
      <div>
        <h3>科研与公共数据 · 只读专题</h3>
        <p>公开研究数据独立展示，不进入重庆领导演示主线；包含合成来源，均不代表正式业务验收。</p>
      </div>
      <div className="gas-topic-meta">
        <span className="gas-topic-badge">语料 {catalog.data?.corpus_id ?? "未加载"}</span>
        <span className="gas-topic-badge">检索 {catalog.data?.retrieval_mode ?? "unknown"}</span>
        <span className="gas-topic-badge is-synthetic">公开研究 · 未授权区域留空</span>
      </div>
    </header>

    {catalog.status === "loading" ? <p role="status">正在读取已登记的公开数据来源……</p> : null}
    {catalog.status === "failed" ? <div role="alert" data-testid="gas-research-error">
      <p>公开数据目录暂不可用：{catalog.error?.message ?? "服务未响应"}。</p>
      <button type="button" onClick={catalog.retry}>重试目录</button>
    </div> : null}
    {catalog.status === "succeeded" && catalog.data?.status === "unavailable" ? <p role="status">
      目录登记已存在但检索未就绪：{catalog.data.limitation}
    </p> : null}
    {sources.length ? <ul className="gas-research-sources" aria-label="公开数据来源">
      {sources.map((source) => <li key={source.id} data-identity={source.identity} data-testid="gas-research-source">
        <strong>{source.title}</strong>
        <span>{source.id} · {source.version} · {source.scope}</span>
        <em>{source.identity === "public" ? "公开研究" : source.identity === "synthetic" ? "内部合成" : "内部登记"}</em>
      </li>)}
    </ul> : catalog.status === "succeeded" ? <p role="status">当前没有通过授权登记的公开数据来源。</p> : null}

    <GasPublicDataWorkbench />

    <section className="gas-research-ask" aria-label="公共数据只读问答">
      <h4>向智能体询问公开数据</h4>
      <p>问题经服务端意图校验后调用只读工具；没有证据时明确降级，不生成事故统计或实验数值。</p>
      <div className="gas-agent-chips">
        {PRESETS.map((preset) => <button key={preset.label} type="button"
          disabled={c.agent.status === "loading"}
          onClick={() => void c.submitAgent(preset.question)}>{preset.label}</button>)}
      </div>
      {c.agent.status === "loading" ? <p role="status">已发送只读查询，等待模型意图校验与工具结果……</p> : null}
      {c.agent.error ? <div role="alert" data-testid="gas-research-agent-error">
        <p>{c.agent.error.message}</p>
        <button type="button" onClick={() => void c.agent.retry()}>重试当前查询</button>
      </div> : null}
      {result && !publicResult ? <p className="gas-window-note" role="status">
        最近一次回答属于“{result.intent}”，不属于公共数据专题；可在右上角智能助手查看。
      </p> : null}
      {publicResult ? <article className="gas-research-answer" data-testid="gas-research-answer" data-intent={publicResult.intent}>
        <div className="gas-research-answer-head">
          <strong>{publicResult.intent} · {publicResult.status}</strong>
          <span>{publicResult.parser_source} · {publicResult.model_status}</span>
        </div>
        {publicResult.explanation ? <p>{publicResult.explanation}</p> : null}
        {publicResult.tools.map((tool, index) => <details key={index} data-testid="gas-research-tool">
          <summary>{tool.tool_name} · {tool.status}</summary>
          <p>{tool.limitation}</p>
        </details>)}
        {(publicResult.evidence_refs ?? []).length ? <div className="gas-research-evidence" aria-label="证据引用">
          <span>证据引用（{(publicResult.evidence_refs ?? []).length}）</span>
          {(publicResult.evidence_refs ?? []).map((ref) => <code key={ref}>{ref}</code>)}
        </div> : null}
        {(publicResult.limitations ?? []).map((item) => <p className="gas-window-note" key={item}>{item}</p>)}
      </article> : null}
    </section>
  </section>;
}
