import { expect, it, vi } from "vitest";
import { Frustum, Matrix4, Vector3 } from "three/webgpu";
import { bake } from "../../src/bake/index.js";
import { byRegion, tileName, type IndexFile } from "../../src/format.js";
import { RoadIndex } from "../../src/loader/road-index.js";
import { Loads } from "../../src/stream/loads.js";
import { refine } from "../../src/stream/refine.js";
import { tileTree, type TileNode } from "../../src/stream/tree.js";
import type { Resident, Shortage } from "../../src/gpu/tiles.js";
import { flatTerrain } from "../../src/terrain.js";
import { street } from "../../src/index.js";
import { town } from "../fixtures/town.js";

const outputs = bake(town());
const file: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));

/** A store with room for `room` tiles, which counts what it holds. */
function store(room: number) {
  const held = new Set<Resident>();
  return {
    held,
    add(_: Uint8Array, origin: readonly [number, number], box: Resident["box"]): Resident | Shortage {
      if (held.size >= room) return { slot: true, regions: [], repeats: [] };
      const resident: Resident = { slot: held.size, origin, ranges: byRegion(() => [0, 0] as const), blocks: [], instances: [], box };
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
    loads.fetch(refinement.want, frame);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (refinement.complete && !loads.busy) return refinement;
  }
  throw new Error("the view never settled");
}

it("draws the parent of a tile that fails, fetches it again after a while, and draws it once it arrives", async () => {
  const root = tileTree(file);
  const leaf = file.tiles.find(([level, , , , , , , , , , , bytes]) => level === file.grid.leaves && bytes > 0);
  if (!leaf) throw new Error("no leaf");
  const flaky = tileName(leaf[0], leaf[1], leaf[2]);
  let offline = true;
  const index = new RoadIndex(file, async (name) => {
    if (name === flaky && offline) throw new Error("offline");
    return outputs[name] ?? new Uint8Array();
  });
  const errors: Error[] = [];
  const loads = new Loads(index, store(Infinity), (error) => errors.push(error));
  const size = file.grid.size;
  const at = view([file.grid.x + size / 2, file.grid.z + size / 2], size);
  const first = await settle(root, loads, at, 0);
  // Its parent draws in its place meanwhile.
  expect(first.draw.some((node) => node.name === flaky)).toBe(false);
  expect(first.draw.some((node) => node.name === tileName(leaf[0] - 1, leaf[1] >> 1, leaf[2] >> 1))).toBe(true);
  offline = false;
  // Rounds later, the failed tile is fetched again.
  loads.fetch([], 1000);
  const later = await settle(root, loads, at, 1001);
  expect(later.draw.some((node) => node.name === flaky)).toBe(true);
  expect(errors.map((error) => error.message)).toEqual(["offline"]);
  // Loaded, it fails no more.
  expect(loads.error).toBeUndefined();
});

it("fetches a tile that keeps failing ever less often, reporting it once and all along", async () => {
  const root = tileTree(file);
  const leaf = file.tiles.find(([level, , , , , , , , , , , bytes]) => level === file.grid.leaves && bytes > 0);
  if (!leaf) throw new Error("no leaf");
  const failing = tileName(leaf[0], leaf[1], leaf[2]);
  let round = 0;
  const fetches: number[] = [];
  const index = new RoadIndex(file, async (name) => {
    if (name !== failing) return outputs[name] ?? new Uint8Array();
    fetches.push(round);
    throw new Error("offline");
  });
  const errors: Error[] = [];
  const loads = new Loads(index, store(Infinity), (error) => errors.push(error));
  const size = file.grid.size;
  const at = view([file.grid.x + size / 2, file.grid.z + size / 2], size);
  for (; round < 1000; round++) {
    const refinement = refine(root, at, flatTerrain, round);
    loads.upload(refinement.want, round);
    loads.fetch(refinement.want, round);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (fetches.length > 0) expect(loads.error?.message).toBe("offline");
  }
  const waits = fetches.slice(1).map((at, i) => at - (fetches[i] ?? 0));
  expect(waits.length).toBeGreaterThanOrEqual(3);
  for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThan(1.9 * (waits[i - 1] ?? 0));
  expect(errors).toHaveLength(1);
});

it("forgets the failure of a tile no view wants once its wait is over, though a view still sees it", async () => {
  const root = tileTree(file);
  const leaf = file.tiles.find(([level, , , , , , , , , , , bytes]) => level === file.grid.leaves && bytes > 0);
  if (!leaf) throw new Error("no leaf");
  const failing = tileName(leaf[0], leaf[1], leaf[2]);
  const index = new RoadIndex(file, async (name) => {
    if (name === failing) throw new Error("offline");
    return outputs[name] ?? new Uint8Array();
  });
  const loads = new Loads(index, store(Infinity), () => undefined);
  const size = file.grid.size;
  const at = view([file.grid.x + size / 2, file.grid.z + size / 2], size);
  await settle(root, loads, at, 0);
  expect(loads.error?.message).toBe("offline");
  // The view backs off: it still sees the tile, with coarser ones drawing, but wants it no more.
  at.pixels = 1e-3;
  for (let round = 200; round < 400; round++) {
    const refinement = refine(root, at, flatTerrain, round);
    loads.upload(refinement.want, round);
    loads.fetch(refinement.want, round);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(loads.error).toBeUndefined();
});

it("draws the ready children of a tile with nothing of its own while one of them fails", async () => {
  // Four streets in the corners of an 8 km square: too narrow for the root, which has nothing of its own.
  const corners = [
    [-3500, -3500],
    [3300, -3500],
    [-3500, 3300],
    [3300, 3300],
  ] as const;
  const sparse = bake({
    junctions: corners.flatMap(([x, z], i) => [
      { id: `a${i}`, at: [x, z] as const },
      { id: `b${i}`, at: [x + 200, z] as const },
    ]),
    ways: corners.map((_, i) => ({ from: `a${i}`, to: `b${i}`, section: street() })),
  });
  const index: IndexFile = JSON.parse(new TextDecoder().decode(sparse["index.json"]));
  const root = tileTree(index);
  expect(root.state).toBe("empty");
  const [failing, ...others] = root.children;
  if (!failing || others.length === 0) throw new Error("the root has no children");
  const loads = new Loads(
    new RoadIndex(index, async (name) => {
      if (name === failing.name) throw new Error("offline");
      return sparse[name] ?? new Uint8Array();
    }),
    store(Infinity),
    () => undefined,
  );
  const size = index.grid.size;
  const at = view([index.grid.x + size / 2, index.grid.z + size / 2], size);
  // Fine enough to want the root's children, not theirs.
  at.pixels = 2 / root.geometricError;
  const refinement = await settle(root, loads, at, 0);
  expect(refinement.draw.map((node) => node.name).sort()).toEqual(others.map((node) => node.name).sort());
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
      loads.fetch(later.want, frame);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect([...fetched.values()].every((times) => times === 1)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
  expect(errors).toEqual([]);
});

it("frees, for an arrival short of a repeat's blocks, one tile holding a block of that repeat", async () => {
  const root = tileTree(file);
  // The finest tiles each place one of two repeats, alternating, in a block of their own; the store holds a few blocks of each.
  const repeatOf = new Map(
    file.tiles.filter(([level]) => level === file.grid.leaves).map(([level, x, z]) => [outputs[`tile-${level}-${x}-${z}.bin`], (x + z) % 2] as const),
  );
  const held = new Set<Resident>();
  const blocks = new Map([
    [0, 3],
    [1, 3],
  ]);
  let short: number | null = null;
  let removed = 0;
  const removals: number[] = [];
  const room = {
    add(data: Uint8Array, origin: readonly [number, number], box: Resident["box"]): Resident | Shortage {
      const r = repeatOf.get(data);
      if (r !== undefined && blocks.get(r) === 0) {
        short = r;
        return { slot: false, regions: [], repeats: [r] };
      }
      if (r !== undefined) blocks.set(r, (blocks.get(r) ?? 0) - 1);
      const resident: Resident = {
        slot: held.size,
        origin,
        ranges: byRegion(() => [0, 0] as const),
        blocks: [r === 0 ? 0 : null, r === 1 ? 0 : null],
        instances: [],
        box,
      };
      held.add(resident);
      removals.push(removed);
      removed = 0;
      return resident;
    },
    remove(resident: Resident) {
      held.delete(resident);
      resident.blocks.forEach((block, r) => block !== null && blocks.set(r, (blocks.get(r) ?? 0) + 1));
      expect(short !== null && resident.blocks[short] !== null).toBe(true);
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

it("keeps what each of two cameras uses, fetching nothing again once both views settle", async () => {
  const root = tileTree(file);
  const fetched = new Map<string, number>();
  const index = new RoadIndex(file, async (name) => {
    fetched.set(name, (fetched.get(name) ?? 0) + 1);
    return outputs[name] ?? new Uint8Array();
  });
  const loads = new Loads(index, store(6), (error) => {
    throw error;
  });
  const views = [view([0, 0], 300), view([0, 900], 300)];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    // Each round, each camera updates once, as a main view and a minimap do.
    for (let round = 0; round < 300; round++) {
      if (round === 100) fetched.clear();
      for (const at of views) {
        const refinement = refine(root, at, flatTerrain, round);
        loads.upload(refinement.want, round);
        loads.fetch(refinement.want, round);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    warn.mockRestore();
  }
  expect(fetched.size).toBe(0);
  expect(loads.busy).toBe(false);
});

it("makes room only for tiles a view wants, letting one that arrived too late go", async () => {
  const [a, b, late] = tileTree(file)
    .children.flatMap((child) => child.children)
    .filter((node) => node.state === "absent");
  if (!a || !b || !late) throw new Error("too few tiles");
  let land: () => void = () => undefined;
  const landed = new Promise<void>((resolve) => (land = resolve));
  const index = new RoadIndex(file, async (name) => {
    if (name === late.name) await landed;
    return outputs[name] ?? new Uint8Array();
  });
  const room = store(2);
  const loads = new Loads(index, room, () => undefined);
  // A view wants all three; two land and fill the store.
  for (const node of [a, b, late]) node.wanted = 0;
  loads.fetch([a, b, late], 0);
  await new Promise((resolve) => setTimeout(resolve, 0));
  loads.upload([a, b], 0);
  expect(room.held.size).toBe(2);
  // Long after the views moved on, the third lands: it takes no tile's room, and lets its bytes go.
  land();
  await new Promise((resolve) => setTimeout(resolve, 0));
  loads.upload([], 100);
  expect([a, b].every((node) => node.state === "resident")).toBe(true);
  expect(late.state).toBe("absent");
});

it("lets the children of a tile that draws in their place go, to make room for what a view wants", async () => {
  // An avenue 6 km long, with many leaves.
  const avenue = bake({
    junctions: Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, at: [i * 250, 0] as const })),
    ways: Array.from({ length: 24 }, (_, i) => ({ from: `j${i}`, to: `j${i + 1}`, section: street() })),
  });
  const index: IndexFile = JSON.parse(new TextDecoder().decode(avenue["index.json"]));
  const root = tileTree(index);
  const room = store(10);
  const loads = new Loads(new RoadIndex(index, async (name) => avenue[name] ?? new Uint8Array()), room, () => undefined);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    // Up close over its west end, then the whole avenue, one level coarser than the leaves.
    await settle(root, loads, view([800, 0], 800), 0);
    const whole = view([3000, 0], 3200);
    whole.pixels = 0.9;
    const refinement = await settle(root, loads, whole, 1000);
    expect(refinement.draw.every((node) => node.state === "resident" || node.state === "empty")).toBe(true);
    expect([...loads.residents.keys()].every((node) => refinement.draw.includes(node) || node.level < (refinement.draw[0]?.level ?? 0))).toBe(true);
  } finally {
    warn.mockRestore();
  }
});
