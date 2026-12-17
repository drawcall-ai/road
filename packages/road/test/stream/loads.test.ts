import { expect, it, vi } from "vitest";
import { Frustum, Matrix4, Vector3 } from "three/webgpu";
import { bake } from "../../src/bake/index.js";
import { byKind, type IndexFile } from "../../src/format.js";
import { RoadIndex } from "../../src/loader/road-index.js";
import { Loads } from "../../src/stream/loads.js";
import { refine } from "../../src/stream/refine.js";
import { tileTree, type TileNode } from "../../src/stream/tree.js";
import type { Resident, Shortage } from "../../src/gpu/tiles.js";
import { flatTerrain } from "../../src/index.js";
import { town } from "../fixtures/town.js";

const outputs = bake(town());
const file: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));

/** A store with room for `room` tiles, which counts what it holds. */
function store(room: number) {
  const held = new Set<Resident>();
  return {
    held,
    add(_: Uint8Array, origin: readonly [number, number], box: Resident["box"]): Resident | Shortage {
      if (held.size >= room) return "room";
      const resident: Resident = { slot: held.size, origin, ranges: byKind(() => [0, 0] as const), blocks: [], instances: [], box };
      held.add(resident);
      return resident;
    },
    remove: (resident: Resident) => void held.delete(resident),
  };
}

/** A view of the whole network from straight above, fine enough to want every leaf around `centre`. */
function view(centre: [number, number], reach: number) {
  const projection = new Matrix4().makeOrthographic(centre[0] - reach, centre[0] + reach, -centre[1] + reach, -centre[1] - reach, -1e4, 1e4);
  const look = new Matrix4().makeRotationX(Math.PI / 2);
  const eye = new Vector3(centre[0], 1000, centre[1]);
  return { eye, ahead: eye, frustum: new Frustum().setFromProjectionMatrix(projection.multiply(look)), pixels: 1e5, ortho: true };
}

/** Run frames of `view` until nothing more arrives, as a Roads does. */
async function settle(root: TileNode, loads: Loads, at: ReturnType<typeof view>, from: number) {
  for (let frame = from; frame < from + 200; frame++) {
    const refinement = refine(root, at, flatTerrain, frame);
    loads.upload(refinement.want, frame);
    loads.fetch(refinement.want);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (refinement.complete && !loads.busy) return refinement;
  }
  throw new Error("the view never settled");
}

it("draws the parent of a tile that fails to load, settles, and reports the failure", async () => {
  const root = tileTree(file);
  const leaf = file.tiles.find(([level, , , , , , , , , , , bytes]) => level === file.grid.leaves && bytes > 0);
  if (!leaf) throw new Error("no leaf");
  const failing = `tile-${leaf[0]}-${leaf[1]}-${leaf[2]}.bin`;
  const index = new RoadIndex(file, async (name) => {
    if (name === failing) throw new Error("offline");
    return outputs[name] ?? new Uint8Array();
  });
  const errors: Error[] = [];
  const loads = new Loads(index, store(Infinity), (error) => errors.push(error));
  const size = file.grid.size;
  const refinement = await settle(root, loads, view([file.grid.x + size / 2, file.grid.z + size / 2], size), 0);
  expect(errors.map((error) => error.message)).toEqual(["offline"]);
  expect(loads.error?.message).toBe("offline");
  expect(refinement.draw.some((node) => node.name === failing)).toBe(false);
  const parent = `tile-${leaf[0] - 1}-${leaf[1] >> 1}-${leaf[2] >> 1}.bin`;
  expect(refinement.draw.some((node) => node.name === parent)).toBe(true);
});

it("makes room from the tiles used longest ago, never from those the view wants", async () => {
  const root = tileTree(file);
  const fetched = new Map<string, number>();
  const index = new RoadIndex(file, async (name) => {
    fetched.set(name, (fetched.get(name) ?? 0) + 1);
    return outputs[name] ?? new Uint8Array();
  });
  const room = store(24);
  const loads = new Loads(index, room, (error) => {
    throw error;
  });
  // The crossroads, then the motorway exit: each view needs fewer tiles than the store holds, both together more.
  await settle(root, loads, view([0, 0], 300), 0);
  const first = new Set([...room.held].map((resident) => resident.origin.join()));
  fetched.clear();
  const second = await settle(root, loads, view([0, 900], 300), 1000);
  expect([...fetched.values()].every((times) => times === 1)).toBe(true);
  expect(second.draw.every((node) => node.state === "resident")).toBe(true);
  expect([...room.held].some((resident) => !first.has(resident.origin.join()))).toBe(true);
});

it("draws coarser tiles while the tiles a view needs do not fit, fetches each once, and warns once", async () => {
  const root = tileTree(file);
  const fetched = new Map<string, number>();
  const index = new RoadIndex(file, async (name) => {
    fetched.set(name, (fetched.get(name) ?? 0) + 1);
    return outputs[name] ?? new Uint8Array();
  });
  const errors: Error[] = [];
  const loads = new Loads(index, store(3), (error) => errors.push(error));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const at = view([0, 0], 300);
    const refinement = await settle(root, loads, at, 0);
    expect(refinement.draw.length).toBeGreaterThan(0);
    // The crowded tiles keep their bytes while the view needs them, waiting for room rather than fetching again.
    for (let frame = 200; frame < 260; frame++) {
      const later = refine(root, at, flatTerrain, frame);
      loads.upload(later.want, frame);
      loads.fetch(later.want);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect([...fetched.values()].every((times) => times === 1)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
  expect(errors).toEqual([]);
});

it("frees one tile holding repeat blocks for each arrival short of blocks, and no other", async () => {
  const root = tileTree(file);
  // The finest tiles each place repeats in a block of their own, and the store holds a handful of blocks.
  const leaves = new Set(file.tiles.filter(([level]) => level === file.grid.leaves).map(([level, x, z]) => outputs[`tile-${level}-${x}-${z}.bin`]));
  const held = new Set<Resident>();
  let blocks = 6;
  let removed = 0;
  const removals: number[] = [];
  const room = {
    add(data: Uint8Array, origin: readonly [number, number], box: Resident["box"]): Resident | Shortage {
      const leaf = leaves.has(data);
      if (leaf && blocks === 0) return "blocks";
      if (leaf) blocks--;
      const resident: Resident = { slot: held.size, origin, ranges: byKind(() => [0, 0] as const), blocks: leaf ? [0] : [], instances: [], box };
      held.add(resident);
      removals.push(removed);
      removed = 0;
      return resident;
    },
    remove(resident: Resident) {
      held.delete(resident);
      blocks += resident.blocks.length;
      removed++;
    },
  };
  const index = new RoadIndex(file, async (name) => outputs[name] ?? new Uint8Array());
  const loads = new Loads(index, room, (error) => {
    throw error;
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await settle(root, loads, view([0, 0], 300), 0);
    removals.length = 0;
    await settle(root, loads, view([0, 900], 300), 1000);
  } finally {
    warn.mockRestore();
  }
  expect(removals.some((count) => count === 1)).toBe(true);
  expect(removals.every((count) => count <= 1)).toBe(true);
});
