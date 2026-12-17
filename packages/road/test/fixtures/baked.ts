import { bake } from "../../src/bake/index.js";
import type { IndexFile } from "../../src/format.js";
import { RoadIndex } from "../../src/loader/road-index.js";
import type { RoadNetwork } from "../../src/network/types.js";
import { Buffers, REPEAT_BLOCKS } from "../../src/gpu/buffers.js";
import { isResident, TileStore, type Resident } from "../../src/gpu/tiles.js";
import { RoadRepeat } from "../../src/repeats.js";
import { tileTree, type TileNode } from "../../src/stream/tree.js";
import type { Terrain } from "../../src/terrain.js";
import { town } from "./town.js";

/** `network` baked here and now, without a cache, as a Roads streams it. */
export function bakeIndex(network: RoadNetwork): RoadIndex {
  const outputs = bake(network);
  const file: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  return new RoadIndex(file, async (name) => {
    const bytes = outputs[name];
    if (!bytes) throw new Error(`bakeIndex: no tile ${name}`);
    return bytes;
  });
}

/**
 * The town baked, and the GPU's pools as a Roads on `terrain` keeps them, still empty: its buffers, `blocks` blocks of
 * each repeat and the tile store; the leaves with something of their own, largest first, and a way to add one.
 */
export function bakedTown(terrain: Terrain, blocks = REPEAT_BLOCKS) {
  const network = town();
  const outputs = bake(network);
  const index: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  const buffers = new Buffers(index, terrain);
  const repeats = index.repeats.map(({ name, most, extent }) => new RoadRepeat(name, Math.max(most, 1), blocks, extent));
  const tiles = new TileStore(buffers, repeats);
  const bytes = (node: TileNode) => outputs[node.name] ?? new Uint8Array();
  const leaves: TileNode[] = [];
  const gather = (node: TileNode): void => {
    if (node.level === index.grid.leaves && outputs[node.name]) leaves.push(node);
    node.children.forEach(gather);
  };
  gather(tileTree(index));
  leaves.sort((a, b) => bytes(b).byteLength - bytes(a).byteLength);
  const add = (node: TileNode): Resident => {
    const resident = tiles.add(bytes(node), node.origin, node.box);
    if (!isResident(resident)) throw new Error(`${node.name} did not fit: ${JSON.stringify(resident)}`);
    return resident;
  };
  const dispose = () => {
    buffers.dispose();
    for (const repeat of repeats) repeat.dispose();
  };
  return { network, outputs, index, buffers, repeats, tiles, leaves, bytes, add, dispose };
}
