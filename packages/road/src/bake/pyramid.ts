import type { LaidNetwork, LaidWay } from "../junction/network.js";
import { widthOf } from "../junction/network.js";
import type { Detail } from "../alignment/segments.js";

// The tile pyramid: a quadtree over the network's square, its root at level 0 and its leaves, LEAF metres across, at
// level `leaves`. Every level cuts ways at its own grid lines, which finer levels cut at too: where tiles of different
// levels meet, both have a segment end at the same station, and so draw the same point.

export const LEAF = 256;
/** Each level's geometric error is its tile size over this: what it may leave out or simplify. */
const ERROR_SCALE = 512;

export interface Grid {
  /** The root tile's south-west corner (smallest x and z) and size. */
  x: number;
  z: number;
  size: number;
  /** The leaves' level. */
  leaves: number;
}

/** The pyramid covering every way and junction of `network`, with room for flanks. */
export function gridOf({ ways, junctions }: LaidNetwork): Grid {
  let [minX, minZ, maxX, maxZ] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (x: number, z: number, pad: number) => {
    minX = Math.min(minX, x - pad);
    minZ = Math.min(minZ, z - pad);
    maxX = Math.max(maxX, x + pad);
    maxZ = Math.max(maxZ, z + pad);
  };
  for (const way of ways) {
    const pad = widthOf(way) + 40;
    for (let s = 0; s <= way.curve.length; s += 10) add(...way.curve.point(s), pad);
    add(...way.curve.point(way.curve.length), pad);
  }
  for (const junction of junctions) add(...junction.at, junction.reach + 40);
  if (!Number.isFinite(minX)) return { x: -LEAF / 2, z: -LEAF / 2, size: LEAF, leaves: 0 };
  const extent = Math.max(maxX - minX, maxZ - minZ);
  const leaves = Math.max(0, Math.ceil(Math.log2(extent / LEAF)));
  const size = LEAF * 2 ** leaves;
  return { x: (minX + maxX - size) / 2, z: (minZ + maxZ - size) / 2, size, leaves };
}

export const tileSize = (grid: Grid, level: number): number => grid.size / 2 ** level;

/** Level `level`'s geometric error: 0 at the leaves, which leave nothing out. */
export const errorOf = (grid: Grid, level: number): number => (level >= grid.leaves ? 0 : tileSize(grid, level) / ERROR_SCALE);

/** How finely level `level` cuts ways: to a centimetre at the leaves, coarser with the tile size above. */
export function detailOf(grid: Grid, level: number): Detail {
  const size = tileSize(grid, level);
  const leaf = level >= grid.leaves;
  return { tolerance: Math.max(0.01, size / 25600), maxLength: leaf ? 32 : size / 8, joints: leaf };
}

/**
 * The smallest width on screen, in CSS pixels, at which a way still draws: wide roads and railway lines read from far
 * away, narrow streets give way first. Junctions and every other draw follow their ways' sizes.
 */
export const minPixels = (way: LaidWay): number =>
  pixelsFor(
    widthOf(way),
    way.strips.some((strip) => strip.kind === "track"),
  );

/** `minPixels` of anything `width` metres wide, a railway or not. */
export const pixelsFor = (width: number, railway: boolean): number => (railway ? 0.8 : width >= 20 ? 0.6 : width >= 9 ? 1 : 1.5);

/** Whether level `level` keeps `way`: it does where the way could still draw at the distances the level draws from. */
export const keeps = (grid: Grid, level: number, way: LaidWay): boolean => widthOf(way) >= minPixels(way) * errorOf(grid, level);

/** The stations where `way`'s curve crosses a grid line of the leaves, each with the line's index, for `crossings`. */
export function leafCrossings(grid: Grid, way: LaidWay): { s: number; line: number }[] {
  const { curve } = way;
  const cell = tileSize(grid, grid.leaves);
  const index = (s: number): [number, number] => {
    const [x, z] = curve.point(s);
    return [Math.floor((x - grid.x) / cell), Math.floor((z - grid.z) / cell)];
  };
  const found: { s: number; line: number }[] = [];
  const step = Math.min(2, cell / 8);
  let s0 = 0;
  let [i0, j0] = index(0);
  for (let s1 = step; s0 < curve.length; s1 += step) {
    s1 = Math.min(s1, curve.length);
    const [i1, j1] = index(s1);
    for (const axis of [0, 1] as const) {
      const [a, b] = axis === 0 ? [i0, i1] : [j0, j1];
      if (a === b) continue;
      let [low, high] = [s0, s1];
      for (let k = 0; k < 50; k++) {
        const mid = (low + high) / 2;
        if (index(mid)[axis] === a) low = mid;
        else high = mid;
      }
      found.push({ s: (low + high) / 2, line: Math.max(a, b) });
    }
    [s0, i0, j0] = [s1, i1, j1];
  }
  return found;
}

/** The crossings at level `level`: its grid lines are every 2^(leaves - level)-th line of the leaves. */
export const crossings = (grid: Grid, level: number, leaf: readonly { s: number; line: number }[]): number[] =>
  leaf.filter(({ line }) => line % 2 ** (grid.leaves - level) === 0).map(({ s }) => s);
