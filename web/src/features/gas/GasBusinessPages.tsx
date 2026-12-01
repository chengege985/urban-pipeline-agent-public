import { GasAlertFeed } from "./GasAlertFeed";
import { GasDrillComparison } from "./GasDrillComparison";
import { GasStepJump } from "./GasStepJump";
import { useGasCockpit } from "./GasCockpitProvider";
import { eventLabel, faultDemoRoute } from "./presentation";
import type { GasScenarioController } from "./useGasScenario";

export function GasPageBack({ label, onBack }: { label: string; onBack(): void }) {
  return <nav className="gas-business-crumb" aria-label="当前位置">
    <button type="button" onClick={onBack}>返回中控</button>
    <span>{label}</span>
  </nav>;
}

export function GasTriggerBoard() {
  const c = useGasCockpit();
  const assetId = c.route.gasAssetId;
  const channels = (c.monitoring.data?.channels ?? []).filter((channel) => !assetId || channel.asset_id === assetId);
  return <section data-testid="gas-step-trigger" aria-label="证据核验">
    <h3>证据核验</h3>
    <p>这里只看当前对象的监测通道。没有读数时不改贴拓扑图，也不借用其他管段的曲线。</p>
    {channels.length === 0 ? <p>没有与当前对象对应的监测通道。曲线待补。</p> : <ul>
      {channels.map((channel) => <li key={channel.asset_id + channel.metric}>
        {channel.metric === "pressure" ? "压力" : channel.metric === "flow" ? "流量" : channel.metric}
        {" · "}{channel.events.length} 条记录
      </li>)}
    </ul>}
  </section>;
}

export function GasExplainBoard() {
  const c = useGasCockpit();
  const assetId = c.route.gasAssetId;
  const events = (c.events.data?.items ?? []).filter((item) =>
    (c.route.gasEventId ? item.event_id === c.route.gasEventId : true)
    && (assetId ? (item.asset_ids ?? []).includes(assetId) : true));
  const target = faultDemoRoute(c.events.data?.items ?? []);
  if ((assetId || c.route.gasEventId) && events.length === 0) {
    return <section data-testid="gas-step-explain" aria-label="解释与报告">
      <h3>解释与报告</h3>
      <p>这条管段没有关联事件，无法展开解释叙事。</p>
      {target ? <button type="button" onClick={() => c.go({
        gasEventId: target.gasEventId, gasAssetId: target.gasAssetId, gasSection: "events",
        gasMap: "topology", gasStep: "explain", topic: undefined,
      })}>转到故障演示</button> : null}
    </section>;
  }
  const current = events[0];
  return <section data-testid="gas-step-explain" aria-label="解释与报告">
    <h3>解释与报告</h3>
    <p>{current ? `当前事件：${eventLabel(current)}。` : "还没有选定事件。"}图上连通不代表真实供气，这里不能当作现场处置结论。</p>
    <p>恢复时长和实际供气未计算。</p>
    <button type="button" onClick={() => {
      c.setAssistantInput(current
        ? `请根据事件「${eventLabel(current)}」说明图连通变化。不要把图可达说成实际供气。`
        : "请只根据当前画面已有的证据说明，不要补充未计算的供气结论。");
      c.openAssistantDialog();
    }}>让助手说明当前事件</button>
  </section>;
}

export function GasImpactBoard() {
  const c = useGasCockpit();
  const assetId = c.route.gasAssetId;
  const eventId = c.route.gasEventId;
  const events = (c.events.data?.items ?? []).filter((item) =>
    (eventId ? item.event_id === eventId : true)
    && (assetId ? (item.asset_ids ?? []).includes(assetId) : true));
  const ids = new Set(events.map((item) => item.event_id));
  const phase = c.timelineEvents.find((item) => ids.has(item.event_id));
  const target = faultDemoRoute(c.events.data?.items ?? []);
  if (!phase) {
    return <section data-testid="gas-step-impact" aria-label="影响分析">
      <h3>影响分析</h3>
      <p>没有可计算的事件影响。</p>
      {target ? <button type="button" onClick={() => c.go({
        gasEventId: target.gasEventId, gasAssetId: target.gasAssetId, gasSection: "events",
        gasMap: "topology", gasStep: "impact", topic: "cuv",
      })}>转到故障演示</button> : null}
    </section>;
  }
  return <section data-testid="gas-step-impact" aria-label="影响分析">
    <h3>影响分析</h3>
    <p>演示时点 {phase.time_hours === 0 ? "开始" : `${phase.time_hours} 小时`} · {phase.kind === "given_fault" ? "假设故障" : phase.kind === "given_isolation" ? "假设关阀" : "模拟监测"}</p>
    <dl className="gas-fields">
      <div><dt>图不可达节点</dt><dd>{phase.current_unreachable_node_ids.length} 个</dd></div>
      <div><dt>新增图不可达服务</dt><dd>{phase.newly_affected_service_ids.length} 项</dd></div>
    </dl>
    <p>这只是图上的连通结果，不是实际停气范围。物理供气未计算。</p>
    <button type="button" onClick={() => c.go({ gasMap: "topology", gasStep: "impact" })}>在管网示意图中看这一阶段</button>
  </section>;
}

export function GasMonitoringPage({ onBack }: { onBack(): void }) {
  return <section className="gas-business gas-business-monitoring" data-testid="gas-page-monitoring" data-page="monitoring">
    <GasPageBack label="监测预警专题" onBack={onBack} />
    <header className="gas-business-intro">
      <h2>监测预警</h2>
      <p>越限、缺测、独立事件和演练阶段分开列出。演练使用相对时刻，不和现场时钟混在一起。</p>
    </header>
    <GasAlertFeed />
  </section>;
}

export function GasCuvPage({ drill, onBack }: { drill: GasScenarioController; onBack(): void }) {
  const c = useGasCockpit();
  const assetId = c.route.gasAssetId;
  const eventId = c.route.gasEventId;
  const versions = (drill.workspace.data?.versions ?? []).filter((row) => !assetId || row.pipe_id === assetId);
  const presets = (drill.workspace.data?.presets ?? []).filter((row) => !assetId || row.pipe_ids.includes(assetId));
  const comparison = drill.comparison;
  const bound = Boolean(assetId || eventId);
  const name = (id?: string) => id?.replace(/^syn-gas-(pipe|node|valve)-/, "") ?? "未选择";
  const step = c.route.gasStep ?? "compare";
  const stepLabel = step === "select" ? "事件选择" : step === "trigger" ? "证据核验" : step === "impact" ? "影响分析"
    : step === "explain" ? "解释与报告" : "方案对比";
  return <section className="gas-business gas-business-cuv" data-testid="gas-page-cuv" data-page="cuv" data-step={step}>
    <GasPageBack label={`决策支持专题 · ${stepLabel}`} onBack={onBack} />
    <header className="gas-business-intro">
      <h2>{stepLabel}</h2>
      <p>{step === "trigger" ? "先看当前对象有没有可核验的监测读数。没有就不往下编。" : step === "impact"
        ? "只看给定故障在图上的连通变化。图不可达不等于实际停气。" : step === "explain"
        ? "把能核对的说清楚，把没算的留空。" : step === "select"
        ? "从这里挑一条已经登记的事件，或者回到中控按管段进入。" : "只比较同一管段、同一数据版本下已经算出的结果。图上连通不代表真实供气。"}</p>
    </header>
    <GasStepJump />
    {drill.busy ? <p role="status">{drill.busy}中…</p> : null}
    {drill.error ? <p role="alert">{drill.error.message} 公开演示是只读的，不开放新建演练方案。</p> : null}
    {!bound ? <p className="gas-business-empty">还没有进入某一条事件或管段。请从中控的预警或资产进来，这里不会另造两套方案。</p> : null}
    {bound ? <>
      <p className="gas-cuv-bound">当前对象 {name(assetId)} {eventId ? "· 事件已绑定" : "· 没有绑定事件"}</p>
      {step === "trigger" ? <GasTriggerBoard /> : null}
      {step === "impact" ? <GasImpactBoard /> : null}
      {step === "explain" ? <GasExplainBoard /> : null}
    </> : null}
    {step === "select" ? <>
      <p className="gas-business-empty">先从当前预警里选定一条演练事件；没有事件的管段不会进入后面的步骤。</p>
      <GasAlertFeed />
    </> : null}
    {step === "compare" ? <>
    {bound && !versions.length && !presets.length && !comparison ? <p className="gas-business-empty">没有符合当前条件的方案。不会借用其他对象的计算结果。</p> : null}
    {presets.length > 0 && !comparison ? <div className="gas-cuv-pick">
      {presets.map((row) => <article key={row.name}>
        <h3>{row.label}</h3>
        <p>管段 {name(row.pipe_ids[0])}。计算走当前接口，不使用比赛里的静态人口和时长。</p>
        <button type="button" disabled={Boolean(drill.busy)} onClick={() => void drill.create(row.pipe_ids[0], row.fault_kind)}>计算这一方案</button>
      </article>)}
    </div> : null}
    {drill.scenario && drill.scenario.transition.current_status !== "analyzed" ? <p><button type="button" disabled={Boolean(drill.busy)} onClick={() => void drill.advance("analyze")}>执行图连通分析</button></p> : null}
    {drill.scenario?.analysis && !comparison ? <p><button type="button" disabled={Boolean(drill.busy)} onClick={() => {
      const ref = { scenario_id: drill.scenario!.scenario_id, revision: drill.scenario!.transition.revision, analysis_sha256: drill.scenario!.analysis!.analysis_sha256 };
      void drill.compare(null, ref, () => undefined);
    }}>与基线比较</button></p> : null}
    {versions.length > 0 && !comparison ? <div className="gas-cuv-pick">
      {versions.map((row) => <article key={row.reference.scenario_id + row.reference.revision}>
        <h3>{row.fault_kind === "synthetic_dual_source_split" ? "双气源分区" : name(row.pipe_id)} · 第 {row.reference.revision} 次计算</h3>
        <p>{row.latest ? "当前保留的计算" : "较早的计算"}</p>
        <button type="button" disabled={Boolean(drill.busy)} onClick={() => void drill.compare(null, row.reference, () => undefined)}>与基线比较</button>
      </article>)}
    </div> : null}
    {comparison ? <div className="gas-cuv-board" data-testid="gas-cuv-board">
      {(["before", "after"] as const).map((side) => {
        const item = comparison[side];
        const scenario = item.report?.scenario;
        return <article key={side} aria-current={drill.highlighted === side ? "true" : undefined}>
          <h3>{side === "before" ? "方案 A · 基线" : "方案 B · 修订"}</h3>
          <p>{scenario ? `${name(scenario.input.pipe_id)} · 第 ${scenario.transition.revision} 次计算` : "同源基线，尚未叠加故障"}</p>
          <p>还能连通的节点 {item.graph.reachable_node_ids.length}</p>
          <p>分成 {item.graph.components.length} 片</p>
          <button type="button" onClick={() => drill.selectSide(side)}>看这一侧</button>
        </article>;
      })}
      <p>新断开 {comparison.newly_unreachable_node_ids.length} 个节点，新连通 {comparison.newly_reachable_node_ids.length} 个节点。</p>
      <div className="gas-cuv-links">
        <button type="button" onClick={() => void drill.download("html")}>导出这次比较</button>
        <button type="button" onClick={() => { c.go({ gasStep: "explain" }); c.openAssistantDialog(); }}>让助手说明</button>
      </div>
      <GasDrillComparison controller={drill} showTopology={() => c.go({ gasMap: "topology", topic: "cuv", gasStep: "impact" })} />
    </div> : null}
    </> : null}
  </section>;
}
