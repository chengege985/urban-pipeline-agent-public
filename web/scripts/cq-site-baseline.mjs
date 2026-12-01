import { readFileSync } from "node:fs";

const topo = JSON.parse(readFileSync("../engineering/configs/cq_topology.json", "utf8"));
const anchor = [106.523099, 29.532096];
const { w, h, nodes } = topo.scopes.site;
const rows = nodes.map((n) => {
  const lng = anchor[0] + (n.x - 250) * 0.0033 / w;
  const lat = anchor[1] - (n.y - 340) * 0.00275 / h;
  return [n.id, n.name, lng.toFixed(6), lat.toFixed(6)];
});
rows.forEach((r) => console.log(r.join("\t")));
