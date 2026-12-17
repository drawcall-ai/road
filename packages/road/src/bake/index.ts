import type { RoadNetwork } from "../network/types.js";
import { layNetwork } from "../junction/network.js";
import type { LaidJunction, LaidWay } from "../junction/laid.js";
import { segmentsOf } from "../alignment/segments.js";
import { crossings, detailOf, errorOf, gridOf, keeps, leafCrossings, tileSize, type Grid } from "./pyramid.js";
import { TableBuilder, type Tables } from "./tables.js";
import { encodeTile, midpoint, type TileContent, type TileSummary } from "./tile.js";
import { RoadIndex } from "../loader/road-index.js";

// Baking: the network laid out, cut into the tile pyramid's levels, and written as `index.json` and one GPU-ready file
// per tile. Pure computation on plain data: it runs wherever the app does, in Node for the cache or in a browser.

/** What `index.json` holds: the pyramid, its tiles, the tables every tile shares, and the most any tile holds. */
export interface IndexFile extends Tables {
  format: typeof INDEX_FORMAT;
  grid: Grid;
  tiles: TileEntry[];
  most: TileSummary["counts"];
}

/**
 * A tile: its level and cell, its geometry's extent in x and z, the range of its absolute heights (null where none),
 * whether anything follows the terrain, its geometric error and its file's size, 0 for a tile with nothing of its own
 * above tiles that do.
 */
export type TileEntry = [
  level: number,
  x: number,
  z: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  low: number | null,
  high: number | null,
  follows: 0 | 1,
  error: number,
  bytes: number,
];

export const INDEX_FORMAT = 1;

export const tileName = (level: number, x: number, z: number): string => `tile-${level}-${x}-${z}.bin`;

/**
 * Bake `network` here and now, without a cache: for tools, tests and editors. Apps load baked networks with
 * `CachedRoadLoader`, which bakes once and serves the files.
 */
export function bakeRoads(network: RoadNetwork): RoadIndex {
  const outputs = bake(network);
  const file: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  return new RoadIndex(file, async (name) => {
    const bytes = outputs[name];
    if (!bytes) throw new Error(`bakeRoads: no tile ${name}`);
    return bytes;
  });
}

/** `network` baked into named outputs: `index.json` and a file per tile. */
export function bake(network: RoadNetwork): Record<string, Uint8Array> {
  const laid = layNetwork(network);
  const grid = gridOf(laid);
  const tables = new TableBuilder();
  // Every repeat name first: each tile's header counts instances for all of them.
  for (const way of laid.ways) for (const repeat of way.section.repeats ?? []) tables.repeat(repeat);
  const leaf = laid.ways.map((way) => leafCrossings(grid, way));
  const waysOf = new Map<LaidJunction, LaidWay[]>();
  for (const way of laid.ways)
    for (const end of [way.start, way.end]) {
      if (!end.junction) continue;
      const list = waysOf.get(end.junction) ?? [];
      list.push(way);
      waysOf.set(end.junction, list);
    }

  const contents = new Map<string, TileContent & { level: number; x: number; z: number }>();
  const tileAt = (level: number, px: number, pz: number) => {
    const size = tileSize(grid, level);
    const x = Math.floor((px - grid.x) / size);
    const z = Math.floor((pz - grid.z) / size);
    const key = tileName(level, x, z);
    let content = contents.get(key);
    if (!content) {
      content = { level, x, z, origin: [grid.x + (x + 0.5) * size, grid.z + (z + 0.5) * size], segments: [], junctions: [], close: level === grid.leaves };
      contents.set(key, content);
    }
    return content;
  };
  for (let level = 0; level <= grid.leaves; level++) {
    const detail = detailOf(grid, level);
    laid.ways.forEach((way, i) => {
      if (!keeps(grid, level, way)) return;
      for (const segment of segmentsOf(way, crossings(grid, level, leaf[i] ?? []), detail)) tileAt(level, ...midpoint(segment)).segments.push({ way, segment });
    });
    for (const junction of laid.junctions)
      if ((waysOf.get(junction) ?? []).some((way) => keeps(grid, level, way))) tileAt(level, ...junction.at).junctions.push(junction);
  }

  const outputs: Record<string, Uint8Array> = {};
  const entries = new Map<string, TileEntry>();
  const most: TileSummary["counts"] = { segments: 0, ways: 0, sections: 0, junctions: 0, gores: 0, spans: 0 };
  for (const [name, content] of contents) {
    const summary = encodeTile(content, tables);
    outputs[name] = summary.bytes;
    for (const key of Object.keys(most) as (keyof typeof most)[]) most[key] = Math.max(most[key], summary.counts[key]);
    const { level, x, z } = content;
    entries.set(name, [
      level,
      x,
      z,
      ...summary.box,
      summary.heights?.[0] ?? null,
      summary.heights?.[1] ?? null,
      summary.follows ? 1 : 0,
      errorOf(grid, level),
      summary.bytes.byteLength,
    ]);
  }
  // Tiles with nothing of their own above tiles that have something, so that every tile is reached from the root.
  for (const entry of [...entries.values()]) {
    let [level, x, z] = entry;
    while (level > 0) {
      [level, x, z] = [level - 1, x >> 1, z >> 1];
      const name = tileName(level, x, z);
      const parent = entries.get(name) ?? [level, x, z, Infinity, Infinity, -Infinity, -Infinity, null, null, 0, errorOf(grid, level), 0];
      parent[3] = Math.min(parent[3], entry[3]);
      parent[4] = Math.min(parent[4], entry[4]);
      parent[5] = Math.max(parent[5], entry[5]);
      parent[6] = Math.max(parent[6], entry[6]);
      entries.set(name, parent);
    }
  }
  const index: IndexFile = { format: INDEX_FORMAT, grid, tiles: [...entries.values()], ...tables.tables, most };
  outputs["index.json"] = new TextEncoder().encode(JSON.stringify(index));
  return outputs;
}
