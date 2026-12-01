import type { GasCaseResponse } from "./types";

/** Simulated GCJ-02 box for range checks only. Do not draw these coordinates on the Chongqing administrative map. */
export const SYNTHETIC_DEMO_BOUNDS = {
  minLon: 106.42,
  maxLon: 106.72,
  minLat: 29.45,
  maxLat: 29.72,
} as const;

export interface SyntheticDemoNode {
  nodeId: string;
  nodeType: string;
  lon: number;
  lat: number;
}

export interface SyntheticDemoEdge {
  edgeId: string;
  pipeId: string;
  fromNodeId: string;
  toNodeId: string;
  path: [[number, number], [number, number]];
}

export interface SyntheticDemoNetwork {
  coordinateSystem: "gcj02";
  placement: "simulated_chongqing_demo";
  authorized: false;
  nodes: SyntheticDemoNode[];
  edges: SyntheticDemoEdge[];
}

function project(x: number, y: number, minX: number, maxX: number, minY: number, maxY: number) {
  const sx = maxX === minX ? 0.5 : (x - minX) / (maxX - minX);
  const sy = maxY === minY ? 0.5 : (y - minY) / (maxY - minY);
  const lon = SYNTHETIC_DEMO_BOUNDS.minLon + sx * (SYNTHETIC_DEMO_BOUNDS.maxLon - SYNTHETIC_DEMO_BOUNDS.minLon);
  const lat = SYNTHETIC_DEMO_BOUNDS.maxLat - sy * (SYNTHETIC_DEMO_BOUNDS.maxLat - SYNTHETIC_DEMO_BOUNDS.minLat);
  return { lon: Number(lon.toFixed(6)), lat: Number(lat.toFixed(6)) };
}

export function syntheticDemoNetwork(value: GasCaseResponse | null): SyntheticDemoNetwork | null {
  if (!value?.nodes.length) return null;
  const points = value.nodes.map((node) => node.layout).filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  if (!points.length) return null;
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const nodes = value.nodes.flatMap((node) => {
    if (!Number.isFinite(node.layout.x) || !Number.isFinite(node.layout.y)) return [];
    const point = project(node.layout.x, node.layout.y, minX, maxX, minY, maxY);
    return [{ nodeId: node.node_id, nodeType: node.node_type, ...point }];
  });
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const edges = value.edges.flatMap((edge) => {
    const from = byId.get(edge.from_node_id);
    const to = byId.get(edge.to_node_id);
    if (!from || !to) return [];
    return [{
      edgeId: edge.edge_id,
      pipeId: edge.pipe_id,
      fromNodeId: edge.from_node_id,
      toNodeId: edge.to_node_id,
      path: [[from.lon, from.lat], [to.lon, to.lat]] as [[number, number], [number, number]],
    }];
  });
  return { coordinateSystem: "gcj02", placement: "simulated_chongqing_demo", authorized: false, nodes, edges };
}
