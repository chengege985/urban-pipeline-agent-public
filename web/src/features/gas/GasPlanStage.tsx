import type { GasScenarioController } from "./useGasScenario";
import { useGasCockpit } from "./GasCockpitProvider";

export function GasPlanStage({ drill }: { drill: GasScenarioController }) {
  const c = useGasCockpit();
  const assetId = c.route.gasAssetId;
  const eventId = c.route.gasEventId;
  const presets = (drill.workspace.data?.presets ?? []).filter((preset) => !assetId || preset.pipe_ids.includes(assetId));
  const current = drill.scenario;
  const analysis = current?.input.pipe_id === assetId || !assetId ? current?.analysis : undefined;
  const bound = Boolean(eventId || assetId);
  return <section className="gas-plan-stage" data-testid="gas-trae-compare" aria-label="方案对比">
    <header>
      <h3>方案对比</h3>
      <button type="button" onClick={() => c.go({ gasStep: "impact", gasMap: "topology" })}>返回影响范围</button>
    </header>
    <p>沿用当前 GAS-M0 案例的合成演练。只展示已经算出的图连通、影响对象和替代路径。覆盖人口、恢复时长和作业风险未计算。</p>
    {drill.workspace.error ? <p role="alert">{drill.workspace.error.message}</p> : null}
    {drill.busy ? <p role="status">{drill.busy}中…</p> : null}
    {!bound ? <p>请先选择同一案例下的事件或管段。没有适用对象时，不生成两套方案。</p> : null}
    {bound && !presets.length && !drill.workspace.error ? <p>没有符合当前条件的方案。不会改用其他对象的演练结果。</p> : null}
    <div className="gas-trae-plans">
      {presets.map((preset) => {
        const selected = current?.input.pipe_id === preset.pipe_ids[0] && current.input.fault_kind === preset.fault_kind;
        const shown = selected ? analysis : undefined;
        return <article key={preset.name} data-preset={preset.name} aria-current={selected ? "true" : undefined}>
          <h4>{preset.label}</h4>
          <p>{preset.pipe_ids[0]} · {preset.fault_kind === "synthetic_dual_source_split" ? "双气源分区" : "合成边排除"}</p>
          {shown ? <>
            <p>气源图可达 {shown.impact.baseline_reachable_node_count} → {shown.impact.scenario_reachable_node_count}</p>
            <p>新增图不可达节点 {shown.impact.newly_unreachable_node_ids.length}</p>
            <p>涉及管段 {shown.impact.affected_pipe_ids.length}</p>
            <p>替代路径 {shown.graph?.alternative_path_edge_ids.length ?? 0} 条</p>
          </> : <p>此方案尚未执行图连通分析。</p>}
          <button type="button" disabled={Boolean(drill.busy)} onClick={() => void drill.create(preset.pipe_ids[0], preset.fault_kind)}>选择此方案</button>
          {selected && !shown ? <button type="button" disabled={Boolean(drill.busy)} onClick={() => void drill.advance("analyze", () => c.go({ gasMap: "topology", gasAssetId: preset.pipe_ids[0], gasSection: "assets" }))}>执行图连通分析</button> : null}
        </article>;
      })}
    </div>
    <div className="gas-cuv-links">
      <button type="button" onClick={() => c.openTopic("cuv")}>打开完整演练与人工复核</button>
      <button type="button" onClick={() => { c.go({ gasStep: "explain" }); c.openAssistantDialog(); }}>生成风险说明</button>
    </div>
  </section>;
}
