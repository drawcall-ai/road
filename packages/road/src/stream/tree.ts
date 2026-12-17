import { Box3, Vector3 } from "three/webgpu";
import { tileName, type IndexFile } from "../format.js";
import type { Resident } from "../gpu/tiles.js";
import type { Terrain } from "../terrain.js";

// The index as a quadtree of tiles, each with its bounds and what streaming knows of it.

export interface TileNode {
  name: string;
  level: number;
  /** Its geometry's bounds in the Roads' space; heights from the terrain under it once it is first needed. */
  box: Box3;
  /** Its origin, which its records are relative to. */
  origin: readonly [number, number];
  error: number;
  children: TileNode[];
  /**
   * Empty: nothing of its own to load, above tiles that have. Crowded: arrived, with no room beside the tiles the views
   * use. Failed: its load failed; it is fetched again after a while.
   */
  state: "empty" | "absent" | "loading" | "arrived" | "crowded" | "resident" | "failed";
  data: Uint8Array | null;
  resident: Resident | null;
  /** The last round a camera's view held it, which keeps it from eviction. */
  used: number;
  /** The last round a camera's view wanted it loaded. */
  wanted: number;
  /** Whether its box has its heights yet. */
  measured: boolean;
  low: number | null;
  high: number | null;
  follows: boolean;
}

/** The tree of `file`'s tiles, its root first. */
export function tileTree(file: IndexFile): TileNode {
  const { grid } = file;
  const nodes = new Map<string, TileNode>();
  for (const [level, x, z, minX, minZ, maxX, maxZ, low, high, follows, error, bytes] of file.tiles) {
    const size = grid.size / 2 ** level;
    nodes.set(tileName(level, x, z), {
      name: tileName(level, x, z),
      level,
      box: new Box3(new Vector3(minX, 0, minZ), new Vector3(maxX, 0, maxZ)),
      origin: [grid.x + (x + 0.5) * size, grid.z + (z + 0.5) * size],
      error,
      children: [],
      state: bytes > 0 ? "absent" : "empty",
      data: null,
      resident: null,
      used: -1,
      wanted: -1,
      measured: false,
      low,
      high,
      follows: follows === 1,
    });
  }
  for (const [level, x, z] of file.tiles) {
    if (level === 0) continue;
    const parent = nodes.get(tileName(level - 1, x >> 1, z >> 1));
    const node = nodes.get(tileName(level, x, z));
    if (!parent || !node) throw new Error(`Roads: the index lists ${tileName(level, x, z)} without its parent`);
    parent.children.push(node);
  }
  const root = nodes.get(tileName(0, 0, 0));
  if (!root) throw new Error("Roads: the index has no root tile");
  return root;
}

/** Give `node`'s box the heights of what it holds: its absolute heights, and the terrain under it where something follows it. */
export function measure(node: TileNode, terrain: Terrain): void {
  if (node.measured) return;
  node.measured = true;
  const { min, max } = node.box;
  let [low, high] = [node.low ?? Infinity, node.high ?? -Infinity];
  if (node.follows || node.low === null) {
    for (let i = 0; i <= 8; i++)
      for (let j = 0; j <= 8; j++) {
        const h = terrain.height(min.x + ((max.x - min.x) * i) / 8, min.z + ((max.z - min.z) * j) / 8);
        low = Math.min(low, h);
        high = Math.max(high, h);
      }
  }
  // Room for terrain between the samples, more the farther apart they lie, flanks reaching below and extrusions above.
  const room = 10 + 0.05 * Math.max(max.x - min.x, max.z - min.z);
  min.y = low - room;
  max.y = high + room;
}
