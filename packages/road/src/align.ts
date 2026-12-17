import type { RoadNetwork } from "./network/types.js";
import { layNetwork } from "./junction/network.js";
import { segmentsOf } from "./alignment/segments.js";
import { Alignment } from "./alignment/alignment.js";
import { crossings, detailOf, gridOf, leafCrossings } from "./bake/pyramid.js";

/**
 * Every way of `network` laid out as the finest tiles draw it, by id: authored ids, `way-<index>` for ways without
 * one, `roundabout-<junction id>` for roundabout rings. Runs on the CPU, wherever the app does.
 */
export function align(network: RoadNetwork): Map<string, Alignment> {
  const laid = layNetwork(network);
  const grid = gridOf(laid);
  const detail = detailOf(grid, grid.leaves);
  const alignments = new Map<string, Alignment>();
  for (const way of laid.ways) {
    if (alignments.has(way.id)) throw new Error(`align: two ways are named ${way.id}`);
    alignments.set(way.id, new Alignment(way, segmentsOf(way, crossings(grid, grid.leaves, leafCrossings(grid, way)), detail)));
  }
  return alignments;
}
