import { useEffect, useState } from "react";
import type { GasAgentHealthResponse, GasAgentQueryResponse } from "./gasAgentApi";

export type GasTheme = "dark" | "light";
export const GAS_THEME_KEY = "wpn-gas-theme";
const GAS_THEME_EVENT = "wpn-gas-theme-change";
export function readGasTheme(storage?: Pick<Storage, "getItem">): GasTheme {
  try { return storage?.getItem(GAS_THEME_KEY) === "light" ? "light" : "dark"; }
  catch { return "dark"; }
}
export function useGasTheme() {
  const [theme, setTheme] = useState<GasTheme>(() => {
    try { return readGasTheme(window.localStorage); } catch { return "dark"; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(GAS_THEME_KEY, theme); } catch { /* Preference is optional. */ }
  }, [theme]);
  useEffect(() => {
    const onThemeChange = (event: Event) => {
      const next = (event as CustomEvent<GasTheme>).detail;
      if (next === "dark" || next === "light") setTheme(next);
    };
    window.addEventListener(GAS_THEME_EVENT, onThemeChange);
    return () => window.removeEventListener(GAS_THEME_EVENT, onThemeChange);
  }, []);
  const toggleTheme = () => setTheme((current) => {
    const next = current === "dark" ? "light" : "dark";
    window.dispatchEvent(new CustomEvent<GasTheme>(GAS_THEME_EVENT, { detail: next }));
    return next;
  });
  return { theme, toggleTheme };
}
export function gasAgentPresentation(agent: {
  health: GasAgentHealthResponse | null; result: GasAgentQueryResponse | null;
  healthError: unknown; error: unknown; probing: boolean;
}) {
  if (agent.healthError || agent.error) return { tone: "error", label: "服务异常", detail: "当前请求未成功，请在助手中查看错误并重试。" };
  if (agent.probing) return { tone: "pending", label: "检测中", detail: "正在检测模型和只读工具状态。" };
  const model = agent.health?.model_status;
  const parser = agent.health?.parser_source;
  if (model === "ready" && parser === "qwen_intent" && agent.result?.model_status !== "unavailable")
    return { tone: "ready", label: "助手在线", detail: "可以提问。回答会附上查到的证据，不能代替现场判断。" };
  if (model === "starting") return { tone: "pending", label: "助手启动中", detail: "启动期间仍可查询已登记的管网和事件。" };
  if (agent.health?.tools_status === "ready")
    return { tone: "fallback", label: "可以查询", detail: "当前按已登记资料回答，不把规则结果说成模型推断。" };
  return { tone: "pending", label: "状态待确认", detail: "尚未确认模型与工具是否可用。" };
}
