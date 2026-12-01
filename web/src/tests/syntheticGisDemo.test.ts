import { describe, expect, it } from "vitest";
import fixtureJson from "./fixtures/gasCaseResponse.json";
import type { GasCaseResponse } from "../features/gas/types";
import { SYNTHETIC_DEMO_BOUNDS, syntheticDemoNetwork } from "../features/gas/syntheticGisDemo";

const value = fixtureJson as unknown as GasCaseResponse;

describe("simulated Chongqing demo coordinates", () => {
  const network = syntheticDemoNetwork(value);

  it("places every schematic node inside the labeled main-city demo box", () => {
    expect(network).not.toBeNull();
    expect(network!.authorized).toBe(false);
    expect(network!.placement).toBe("simulated_chongqing_demo");
    expect(network!.nodes.length).toBe(value.nodes.length);
    for (const node of network!.nodes) {
      expect(node.lon).toBeGreaterThanOrEqual(SYNTHETIC_DEMO_BOUNDS.minLon);
      expect(node.lon).toBeLessThanOrEqual(SYNTHETIC_DEMO_BOUNDS.maxLon);
      expect(node.lat).toBeGreaterThanOrEqual(SYNTHETIC_DEMO_BOUNDS.minLat);
      expect(node.lat).toBeLessThanOrEqual(SYNTHETIC_DEMO_BOUNDS.maxLat);
    }
  });

  it("keeps pipe connectivity and does not mark the result as an authorized survey", () => {
    expect(network!.edges.length).toBe(value.edges.length);
    expect(network).not.toHaveProperty("data_mode", "real_authorized");
    const again = syntheticDemoNetwork(value);
    expect(again!.nodes.map((node) => [node.lon, node.lat])).toEqual(network!.nodes.map((node) => [node.lon, node.lat]));
  });
});
