import { GasCockpitProvider } from "./GasCockpitProvider";
import { GasCockpit } from "./GasCockpit";
import { CqProvider } from "./CqPilot";
import { PRODUCT_EDITION } from "../../shared/config/productEdition";
import type { GasEngineeringRoute } from "../../shared/routing/gasRoutes";

// The sole gas container. Compatibility routes are normalized before reaching it.
export function GasPage({ baseUrl, onNavigate, route }: { baseUrl: string; onNavigate(path: string, replace?: boolean): void; route?: GasEngineeringRoute }) {
  const scope = PRODUCT_EDITION === "project" ? route?.cqScope : undefined;
  const cockpit = <GasCockpit onNavigate={onNavigate} />;
  return <GasCockpitProvider baseUrl={baseUrl} route={route} onNavigate={onNavigate}>
    <CqProvider scope={scope}>{cockpit}</CqProvider>
  </GasCockpitProvider>;
}
