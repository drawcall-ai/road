import type { RoadNetwork } from "../network/types.js";
import { layNetwork } from "../layout/network.js";
import type { LaidJunction, LaidWay } from "../layout/laid.js";
import { segmentsOf } from "../alignment/segments.js";
import { cuts, detailOf, errorOf, gridOf, keeps, leafCuts, tileSize } from "./pyramid.js";
import { TableBuilder } from "./tables.js";
import { encodeTile, midpoint, type TileContent } from "./tile.js";
import { byRegion, REGIONS, tileName, type Counts, type IndexFile, type TileEntry, TILE_ENTRY, MAX_WAY_LENGTH } from "../format.js";
import { RoadIndex } from "../loader/road-index.js";

// Baking: the network laid out, cut into the tile pyramid's levels, and written as `index.json` and one GPU-ready file
// per tile. Pure computation on plain data: it runs wherever the app does, in Node for the cache or in a browser.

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
  for (const way of laid.ways)
    if (way.curve.length > MAX_WAY_LENGTH)
      throw new Error(`way ${way.id} is ${Math.round(way.curve.length)} m long, longer than ${MAX_WAY_LENGTH} m: split it at a junction`);
  const grid = gridOf(laid);
  const tables = new TableBuilder();
  // Every repeat name first: each tile's header counts instances for all of them.
  for (const way of laid.ways) for (const repeat of way.section.repeats ?? []) tables.repeat(repeat);
  const leaf = laid.ways.map((way) => leafCuts(grid, way));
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
      content = { level, x, z, origin: [grid.x + (x + 0.5) * size, grid.z + (z + 0.5) * size], segments: [], junctions: [], leaf: level === grid.leaves };
      contents.set(key, content);
    }
    return content;
  };
  for (let level = 0; level <= grid.leaves; level++) {
    const detail = detailOf(grid, level);
    laid.ways.forEach((way, i) => {
      if (!keeps(grid, level, way)) return;
      for (const segment of segmentsOf(way, cuts(grid, level, leaf[i] ?? []), detail)) tileAt(level, ...midpoint(segment)).segments.push({ way, segment });
    });
    for (const junction of laid.junctions)
      if ((waysOf.get(junction) ?? []).some((way) => keeps(grid, level, way))) tileAt(level, ...junction.at).junctions.push(junction);
  }

  const outputs: Record<string, Uint8Array> = {};
  const entries = new Map<string, TileEntry>();
  const most: Counts = byRegion(() => 0);
  const total: Counts = byRegion(() => 0);
  for (const [name, content] of contents) {
    const summary = encodeTile(content, tables);
    outputs[name] = summary.bytes;
    for (const region of REGIONS) {
      most[region] = Math.max(most[region], summary.counts[region]);
      total[region] += summary.counts[region];
    }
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
      parent[TILE_ENTRY.minX] = Math.min(parent[TILE_ENTRY.minX], entry[TILE_ENTRY.minX]);
      parent[TILE_ENTRY.minZ] = Math.min(parent[TILE_ENTRY.minZ], entry[TILE_ENTRY.minZ]);
      parent[TILE_ENTRY.maxX] = Math.max(parent[TILE_ENTRY.maxX], entry[TILE_ENTRY.maxX]);
      parent[TILE_ENTRY.maxZ] = Math.max(parent[TILE_ENTRY.maxZ], entry[TILE_ENTRY.maxZ]);
      // Its heights too: culling a parent culls its children.
      const [low, high] = [entry[TILE_ENTRY.low], entry[TILE_ENTRY.high]];
      if (low !== null) parent[TILE_ENTRY.low] = Math.min(parent[TILE_ENTRY.low] ?? Infinity, low);
      if (high !== null) parent[TILE_ENTRY.high] = Math.max(parent[TILE_ENTRY.high] ?? -Infinity, high);
      if (entry[TILE_ENTRY.follows] === 1) parent[TILE_ENTRY.follows] = 1;
      entries.set(name, parent);
    }
  }
  // A network with nothing in it still has a root, which draws nothing.
  const root = tileName(0, 0, 0);
  if (!entries.has(root)) entries.set(root, [0, 0, 0, grid.x, grid.z, grid.x + grid.size, grid.z + grid.size, null, null, 0, errorOf(grid, 0), 0]);
  const largest = {
    strips: laid.ways.reduce((most, way) => Math.max(most, way.strips.length), 0),
    extrusions: laid.ways.reduce((most, way) => Math.max(most, way.section.extrusions?.length ?? 0), 0),
  };
  const index: IndexFile = { grid, tiles: [...entries.values()], ...tables.tables, most, total, largest };
  outputs["index.json"] = new TextEncoder().encode(JSON.stringify(index));
  return outputs;
}
