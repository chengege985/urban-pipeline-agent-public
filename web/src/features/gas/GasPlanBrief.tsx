import type { GasDrillComparison } from "../../shared/contracts/platform";
import type { GasScenarioController } from "./useGasScenario";
import { useGasCockpit } from "./GasCockpitProvider";

function sideName(item: GasDrillComparison["before"]) {
  const snapshot = item.report?.scenario;
  if (!snapshot) return "同源基线";
  const name = snapshot.input.fault_kind === "synthetic_dual_source_split"
    ? "双气源分区" : snapshot.input.pipe_id.replace("syn-gas-pipe-", "");
  return `${name} · r${snapshot.transition.revision}`;
}

export function GasPlanBrief({ drill }: { drill: GasScenarioController }) {
  const c = useGasCockpit();
  const comparison = drill.comparison;
  const analysis = drill.scenario?.analysis;
  const open = () => c.go({ gasStep: "compare", gasMap: "topology", topic: undefined });
  const canCompare = Boolean(comparison || analysis || c.route.gasEventId || c.route.gasAssetId);
  return <section className="gas-plan-brief" data-testid="gas-plan-brief" aria-label="方案要点">
    <header>
      <h3>方案要点</h3>
    </header>
    {comparison ? <>
      <p>下面是同一案例下的两套处置思路。</p>
      <div className="gas-plan-brief-sides">
        {(["before", "after"] as const).map((side) => {
          const item = comparison[side];
          return <article key={side}>
            <strong>{side === "before" ? "方案 A" : "方案 B"} · {sideName(item)}</strong>
            <p>还能连通的节点 {item.graph.reachable_node_ids.length} · 分成 {item.graph.components.length} 片</p>
          </article>;
        })}
      </div>
      <p>新断开 {comparison.newly_unreachable_node_ids.length} 个节点，新连通 {comparison.newly_reachable_node_ids.length} 个节点。连通不代表真实供气。</p>
    </> : analysis ? <p>目前只算了一套情景：气源还能到达的节点从 {analysis.impact.baseline_reachable_node_count} 变为 {analysis.impact.scenario_reachable_node_count}。第二套方案还没提交。</p>
      : <p>还没有两套方案可以比较。选中左侧预警后，可以对比不同处置思路。</p>}
    <div className="gas-cuv-links">
      <button type="button" onClick={open} disabled={!canCompare} title={canCompare ? "打开方案对比" : "请先在左侧选择一条预警"}>进入方案对比</button>
    </div>
  </section>;
}
