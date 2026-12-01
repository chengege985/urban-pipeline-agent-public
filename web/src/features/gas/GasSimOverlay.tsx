import { useGasCockpit } from "./GasCockpitProvider";

const DEMO_QUESTIONS = [
  "查看K-001管段的信息",
  "查看当前有哪些燃气事件",
  "定位隔离事件关联的管段",
  "当前有哪些能力和只读工具可用？",
] as const;

export function GasSimOverlay() {
  const c = useGasCockpit();
  const value = c.caseView.data;
  const ask = (question: string) => {
    c.setAssistantInput(question);
    c.openAssistantDialog();
    void c.submitAgent(question);
  };
  if (!value) return <aside className="gas-sim-overlay" data-testid="gas-sim-overlay"><p>合成仿真子网仍在读取。</p></aside>;
  return <aside className="gas-sim-overlay" data-testid="gas-sim-overlay" aria-label="重庆底图上的合成仿真子网">
    <p>模拟演示已落在主城地图上 · {value.counts.pipes} 管段 · 非真实管位 · 滚轮缩放地图</p>
    <div className="gas-sim-actions">
      {DEMO_QUESTIONS.map((question) => <button type="button" key={question} onClick={() => ask(question)}
        disabled={c.agent.status === "loading"}>{question}</button>)}
    </div>
  </aside>;
}
