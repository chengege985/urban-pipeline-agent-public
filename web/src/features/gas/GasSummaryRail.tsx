import type { GasM2Binding } from "../../shared/contracts/platform";
import type { GasTopic } from "../../shared/routing/gasRoutes";
import { useGasCockpit } from "./GasCockpitProvider";

interface SummaryCard {
  topic: GasTopic;
  label: string;
  value: string;
  detail: string;
  tone?: "warning" | "muted";
}

function stateLabel(status: string | undefined) {
  return ({ ready: "就绪", loading: "读取中", error: "不可用" } as Record<string, string>)[status ?? ""] ?? "未就绪";
}

/**
 * The six cockpit summaries are projections of already-loaded resources.
 * They never invent a figure: every number comes from the case, catalogue,
 * monitoring report or evidence resources owned by the single provider.
 */
export function GasSummaryRail({ binding }: { binding: GasM2Binding | null }) {
  const c = useGasCockpit();
  const value = c.caseView.data;
  const incidents = c.monitoring.data
    ? c.monitoring.data.channels.flatMap((channel) => channel.events).filter((item) => item.kind === "limit_exceeded").length
    : null;
  const eventItems = c.events.data?.items ?? [];
  const openEvents = eventItems.filter((item) => item.state !== "closed").length;
  const cuvStatus = c.cuvReplay.data ? "已就绪" : stateLabel(c.cuvReplay.status);
  const cards: SummaryCard[] = [
    {
      topic: "assets",
      label: "资产台账",
      value: value ? String(value.counts.pipes + value.counts.nodes + value.valves.length) : "—",
      detail: value ? `${value.counts.pipes} 管段 · ${value.counts.nodes} 节点 · ${value.valves.length} 阀门` : "案例登记读取中",
    },
    {
      topic: "monitoring",
      label: "监测预警",
      value: incidents === null ? "—" : String(incidents),
      detail: c.monitoring.data ? `${c.monitoring.data.channels.length} 个合成通道 · 最新越限 ${incidents} 条` : c.monitoring.error ? "监测资源不可用" : "打开专题后加载",
      tone: incidents ? "warning" : undefined,
    },
    {
      topic: "alerts",
      label: "事件处置",
      value: c.events.data ? String(c.events.data.total) : "—",
      detail: c.events.data ? `未关闭 ${openEvents} 条 · 合成分级` : "事件目录读取中",
    },
    {
      topic: "cuv",
      label: "CUV 推演",
      value: c.cuvReplay.data ? "已就绪" : "待加载",
      detail: c.cuvReplay.data ? `图连通推演 · ${c.cuvReplay.data.topology_evidence.replay_content_sha256.slice(0, 12)}…` : "两案对比按需加载",
      tone: c.cuvReplay.data ? undefined : "muted",
    },
    {
      topic: "governance",
      label: "数据治理",
      value: binding ? "已绑定" : "未绑定",
      detail: binding ? `${binding.dataset_id} · ${binding.version ?? "版本未标"}` : "GAS-M0 数据登记未就绪",
      tone: binding ? undefined : "warning",
    },
    {
      topic: "report",
      label: "证据报告",
      value: c.caseView.data?.evidence.case_content_sha256?.slice(0, 8) ?? "—",
      detail: c.caseView.data ? "案例哈希 · 可打印与 JSON 导出" : "证据读取中",
      tone: c.caseView.data ? undefined : "muted",
    },
  ];
  return <section className="gas-summary-rail" aria-label="燃气中控专题摘要" data-testid="gas-summary-rail">
    {cards.map((card) => <button type="button" key={card.topic} className="gas-summary-card"
      data-topic={card.topic} data-tone={card.tone} onClick={() => c.openTopic(card.topic)}>
      <span className="gas-summary-label">{card.label}</span>
      <strong>{card.value}</strong>
      <small>{card.detail}</small>
    </button>)}
    <button type="button" className="gas-summary-card is-research" data-topic="research"
      onClick={() => c.openTopic("research")}>
      <span className="gas-summary-label">科研与公共数据</span>
      <strong>{binding ? "已登记" : "待登记"}</strong>
      <small>PHMSA · Dryad · GasLib 按数据登记只读查看</small>
    </button>
  </section>;
}
