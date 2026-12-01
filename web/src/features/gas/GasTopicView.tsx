import type { GasM2Binding } from "../../shared/contracts/platform";
import type { GasTopic } from "../../shared/routing/gasRoutes";
import { useGasCockpit } from "./GasCockpitProvider";
import { GasDataM2Panel } from "./GasDataM2Panel";
import { GasCuvBenchmarkPanel } from "./GasCuvBenchmarkPanel";
import { GasCuvCollaborationPanel } from "./GasCuvCollaborationPanel";
import { GasCuvEngineeringPanel } from "./GasCuvEngineeringPanel";
import { GasCuvReplayPanel } from "./GasCuvReplayPanel";
import { GasQualityWorkbench } from "./GasQualityWorkbench";
import { GasDataPanel, GasEventPanel, GasEvidencePanel, GasImpactPanel } from "./GasPanels";
import { GasMonitoringPanel } from "./GasMonitoringPanel";
import { GasResearchPanel } from "./GasResearchPanel";
import { GasM2RecordsPane, useGasM2Workbench } from "./GasM2Workbench";
import { GasScenarioPanel } from "./GasScenarioPanel";
import type { GasScenarioController } from "./useGasScenario";

const TOPIC_META: Record<GasTopic, { title: string; description: string }> = {
  "research-pilot": { title: "渝中区公开数据试点", description: "在研究模型原坐标中查看字段映射、公开证据和稳态推演。" },
  assets: { title: "资产与空间管理", description: "按管段、阀门、节点与事件查询当前 GAS-M0 合成登记，返回中控后保持选中对象。" },
  monitoring: { title: "监测预警与可信核验", description: "合成压力/流量观测、阈值版本、越限与恢复。TrustShield 回执只在已核验的演练工作区出现。" },
  alerts: { title: "事件处置", description: "合成事件身份、状态、来源证据与关联资产；人工处置不连接真实设施。" },
  cuv: { title: "CUV风险推演及方案决策", description: "同一案例、同一事件、同一数据版本上的图连通两案对比。拓扑可达不代表实际供气。" },
  governance: { title: "数据治理与数据护照", description: "数据集登记、字段质量、版本与来源追溯，真实数据未授权时不展示。" },
  report: { title: "报告与审计中心", description: "案例、算法与数据身份的可追溯证据，可打印或导出 JSON。" },
  research: { title: "科研与公共数据专题", description: "PHMSA、Dryad、GasLib 等已登记数据按使用范围只读查看，不进入领导演示主线。" },
  assistant: { title: "全局行业智能体", description: "当前选中对象与数据集上下文内的只读问答。" },
};

export function GasTopicView({ binding, workspace, drill }: {
  binding: GasM2Binding | null;
  workspace: ReturnType<typeof useGasM2Workbench>;
  drill: GasScenarioController;
}) {
  const c = useGasCockpit();
  const topic = c.topic;
  if (!topic) return null;
  const meta = TOPIC_META[topic];
  const selected = c.route.gasAssetId ?? c.route.gasEventId;
  const cuv = c.cuvReplay.data;
  const backToCockpit = () => c.closeTopic();
  const showSelection = () => c.closeTopic({ keepSelection: true });
  return <section className="gas-topic-page" data-testid="gas-topic-page" data-topic={topic}>
    <header className="gas-topic-head">
      <button type="button" className="gas-topic-back" data-testid="gas-topic-back" onClick={backToCockpit}>
        ← 返回中控
      </button>
      <div className="gas-topic-title">
        <h2>{meta.title}</h2>
        <p>{meta.description}</p>
      </div>
      <div className="gas-topic-meta">
        <span className="gas-topic-badge">{binding ? `${binding.dataset_id} · ${binding.version ?? "版本未标"}` : "数据登记未就绪"}</span>
        <span className="gas-topic-badge is-synthetic">合成数据 · DEMO · 不代表真实工况</span>
      </div>
      {selected ? <button type="button" className="gas-topic-selection" onClick={showSelection}>
        到中控查看选中对象 <code>{selected}</code>
      </button> : null}
    </header>
    <div className="gas-topic-body" role="region" aria-label={meta.title}>
      {topic === "assets" && <>
        <p className="gas-topic-note">选择记录后可点击顶部“到中控查看选中对象”回到地图与详情面板。</p>
        <GasM2RecordsPane workspace={workspace} />
      </>}
      {topic === "monitoring" && <>
        <GasMonitoringPanel resource={c.monitoring} onOpenObservation={c.openObservation}
          onOpenAsset={(id) => { c.selectAsset(id, false); c.closeTopic({ keepSelection: true }); }} />
        <GasDataPanel />
      </>}
      {topic === "alerts" && <GasEventPanel />}
      {topic === "cuv" && <>
        <ol className="gas-cuv-flow" aria-label="方案对比流程">
          <li>选择同一案例事件</li>
          <li>认知理解当前对象</li>
          <li>执行图连通技能</li>
          <li>方案 A/B 对比</li>
          <li>价值与约束解释</li>
          <li>人工复核</li>
          <li>导出证据报告</li>
        </ol>
        <p className="gas-topic-note">可展示已计算的图连通、影响对象、替代路径、可行性和未知项。未确认的价值权重、真实供气能力和风险概率不生成数值。</p>
        <GasScenarioPanel controller={drill} selectedPipe={c.route.gasAssetId?.includes("pipe") ? c.route.gasAssetId : undefined} />
        <GasCuvReplayPanel resource={c.cuvReplay}
          onOpenAsset={(id) => { c.selectAsset(id, true); c.closeTopic({ keepSelection: true }); }}
          onOpenEvent={(id) => { c.selectEvent(id); c.closeTopic({ keepSelection: true }); }}
          onAskQwen={(report) => void c.askCuvAgent(report)}>
          {cuv && <GasCuvCollaborationPanel key={[c.caseIdentity, cuv.topology_evidence.replay_content_sha256,
            cuv.monitoring_evidence.manifest_sha256].join(":")}
            report={cuv} api={c.cuvApi}
            monitoringRef={c.selectedObservation?.event ? c.selectedObservation.reference : undefined}
            onOpenObservation={c.openObservation}
            onAskDraft={(draft) => void c.askCuvAgent(cuv, { draft })}
            onAskConfirmed={(comparison) => void c.askCuvAgent(cuv, { comparison })} />}
          {cuv && <GasCuvEngineeringPanel report={cuv} api={c.cuvApi} onAsk={() => void c.askCuvAgent(cuv, { engineering: true })} />}
          <GasCuvBenchmarkPanel api={c.cuvApi} onAsk={(item) => void c.askCuvBenchmark(item)} />
        </GasCuvReplayPanel>
        <GasImpactPanel />
      </>}
      {topic === "governance" && <>
        <GasDataM2Panel />
        {binding ? <GasQualityWorkbench binding={binding} /> : <p className="gas-topic-note">当前 M2 登记不可用，质量指标暂不可计算。</p>}
      </>}
      {topic === "report" && <GasEvidencePanel />}
      {topic === "research" && <>
        <p className="gas-topic-note">只显示数据登记中已授权使用范围的公开/科研数据；没有登记的区域保持空态。</p>
        <GasResearchPanel />
        <GasDataM2Panel />
      </>}
      {topic === "assistant" && <div className="gas-topic-assistant">
        <p>智能体专用工作区在中控右侧抽屉中继续回答；本专题保留当前数据集与对象上下文。</p>
        <button type="button" onClick={() => c.openAssistantTools()}>打开智能体工作区</button>
      </div>}
    </div>
  </section>;
}
