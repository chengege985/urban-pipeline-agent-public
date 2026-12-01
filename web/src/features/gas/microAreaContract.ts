export type MicroLocation = [number, number];
export type MicroNode = {
  id: string; location: MicroLocation; role: "source" | "junction" | "load";
  pressure_bar: number | null; demand_kg_s: number | null; annual_m3: number | null;
};
export type MicroPipe = {
  id: string; from: string; to: string; category: "main" | "service";
  material: string | null; length_m: number; inner_diameter_mm: number | null;
  outer_diameter_mm: number | null; installation_year: number | null;
  flow_kg_s: number | null; design_pressure: null; health_score: null;
};
export type MicroArea = {
  center: MicroLocation; zoom: number; nodes: MicroNode[]; pipes: MicroPipe[];
  district_id: "500103"; geometry_status: "illustrative";
  baseline_status: "ok" | "not_requested" | "unavailable" | "failed";
  category_history: Partial<Record<MicroPipe["category"], { year: number; repaired: number; hazardous: number }>>;
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const measured = (value: unknown) => value === null || number(value);
const location = (value: unknown): value is MicroLocation => Array.isArray(value) && value.length === 2
  && number(value[0]) && Math.abs(value[0]) <= 180 && number(value[1]) && Math.abs(value[1]) <= 90;
const node = (value: unknown): value is MicroNode => record(value) && typeof value.id === "string" && /^YZ-N\d{2}$/.test(value.id)
  && location(value.location) && (value.role === "source" || value.role === "junction" || value.role === "load")
  && measured(value.pressure_bar) && measured(value.annual_m3)
  && (value.role === "load" ? number(value.demand_kg_s) && value.demand_kg_s >= 0 : value.demand_kg_s === null);
const pipe = (value: unknown): value is MicroPipe => record(value) && typeof value.id === "string" && /^YZ-P\d{2}$/.test(value.id)
  && typeof value.from === "string" && typeof value.to === "string" && value.from !== value.to
  && (value.category === "main" || value.category === "service") && (value.material === null || typeof value.material === "string")
  && number(value.length_m) && value.length_m > 0 && measured(value.inner_diameter_mm) && measured(value.outer_diameter_mm)
  && measured(value.installation_year) && measured(value.flow_kg_s) && value.design_pressure === null && value.health_score === null;

export function gasMicroArea(value: unknown): value is MicroArea {
  if (!record(value) || value.district_id !== "500103" || value.geometry_status !== "illustrative"
    || !location(value.center) || !number(value.zoom) || value.zoom < 3 || value.zoom > 20
    || !["ok", "not_requested", "unavailable", "failed"].some((status) => status === value.baseline_status)
    || !Array.isArray(value.nodes) || !value.nodes.every(node) || !Array.isArray(value.pipes) || !value.pipes.every(pipe)
    || !record(value.category_history) || !Object.values(value.category_history).every((entry) => record(entry)
      && number(entry.year) && number(entry.repaired) && number(entry.hazardous)
      && entry.hazardous >= 0 && entry.hazardous <= entry.repaired)) return false;
  const nodes = new Set(value.nodes.map(({ id }) => id));
  return nodes.size === value.nodes.length && value.nodes.some(({ role }) => role === "source")
    && value.pipes.length > 0 && new Set(value.pipes.map(({ id }) => id)).size === value.pipes.length
    && value.pipes.every(({ from, to }) => nodes.has(from) && nodes.has(to));
}
