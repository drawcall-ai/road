import type { RoadNetwork } from "./network/types.js";
import { layNetwork } from "./layout/network.js";
import type { LaidWay } from "./layout/laid.js";
import { segmentsOf, type Segment } from "./alignment/segments.js";
import { Alignment } from "./alignment/alignment.js";
import { crossings, detailOf, gridOf, leafCrossings } from "./bake/pyramid.js";

/**
 * Every way of `network` laid out as the finest tiles draw it, by id: authored ids, `way-<index>` for ways without
 * one, `roundabout-<junction id>` for roundabout rings. Runs on the CPU, wherever the app does.
 */
export function align(network: RoadNetwork): Map<string, Alignment> {
  const alignments = new Map<string, Alignment>();
  for (const { way, segments } of finestWays(network)) {
    if (alignments.has(way.id)) throw new Error(`align: two ways are named ${way.id}`);
    alignments.set(way.id, new Alignment(way, segments));
  }
  return alignments;
}

/** Every way of `network` with its segments at the finest level, as its leaf tiles hold them. */
export function finestWays(network: RoadNetwork): { way: LaidWay; segments: Segment[] }[] {
  const laid = layNetwork(network);
  const grid = gridOf(laid);
  const detail = detailOf(grid, grid.leaves);
  return laid.ways.map((way) => ({ way, segments: segmentsOf(way, crossings(grid, grid.leaves, leafCrossings(grid, way)), detail) }));
}
