import { GAS_STEPS, type GasStep } from "../../shared/routing/gasRoutes";
import { useGasCockpit } from "./GasCockpitProvider";

const labels: Record<GasStep, string> = {
  select: "事件选择",
  trigger: "证据核验",
  impact: "影响分析",
  compare: "方案对比",
  explain: "解释与报告",
};

function currentStep(step: GasStep | undefined, hasObject: boolean, onTopology: boolean): GasStep {
  if (step) return step;
  if (onTopology && hasObject) return "impact";
  if (hasObject) return "trigger";
  return "select";
}

export function GasStepJump() {
  const c = useGasCockpit();
  const hasObject = Boolean(c.route.gasEventId || c.route.gasAssetId || c.route.gasObservation);
  const inside = c.topic === "cuv";
  const active = inside && !c.route.gasStep ? "compare" : currentStep(c.route.gasStep, hasObject, c.route.gasMap === "topology");
  const jump = (step: GasStep) => {
    if (inside) {
      c.go({ gasStep: step });
      return;
    }
    if (step === "select" || step === "trigger") {
      c.go({ gasStep: step, topic: undefined });
      return;
    }
    if (step === "impact" || step === "compare") {
      c.go({ gasStep: step, topic: undefined, gasMap: "topology" });
      return;
    }
    c.go({ gasStep: "explain", topic: undefined });
    c.openAssistantDialog();
  };
  return <nav className="gas-step-jump" aria-label="演练步骤跳转" data-testid="gas-step-jump">
    {GAS_STEPS.map((step, index) => <button type="button" key={step} aria-current={active === step ? "step" : undefined}
      onClick={() => jump(step)}>
      <span>{String(index + 1).padStart(2, "0")}</span>{labels[step]}
    </button>)}
  </nav>;
}
