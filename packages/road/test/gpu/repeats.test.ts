import { afterAll, expect, it } from "vitest";
import { Vector3 } from "three/webgpu";
import { Alignment } from "../../src/alignment/alignment.js";
import { finestWays } from "../../src/align.js";
import { HEADER, SEGMENT, SPAN } from "../../src/format.js";
import { variation } from "../../src/alignment/places.js";
import type { Repeat } from "../../src/network/types.js";
import { livePass, placePass, planesPass } from "../../src/gpu/prepare.js";
import { type Resident } from "../../src/gpu/tiles.js";
import { type TileNode } from "../../src/stream/tree.js";
import { terrain } from "../fixtures/town.js";
import { headless } from "./renderer.js";
import { bakedTown } from "../fixtures/baked.js";

const gpu = await headless();
afterAll(() => gpu.dispose());

/** The town baked with one block per repeat, and a way to place a resident leaf's `name` instances on the GPU. */
function placing(name: string) {
  const baked = bakedTown(terrain, 1);
  const { buffers, repeats, tiles, bytes } = baked;
  const r = repeats.findIndex((repeat) => repeat.name === name);
  const repeat = repeats[r];
  const cluster = repeat?.clusters[0];
  if (!repeat || !cluster) throw new Error(`no ${name}`);
  const instancesOf = (node: TileNode) => new Uint32Array(bytes(node).slice().buffer, HEADER.words * 4, repeats.length)[r] ?? 0;
  const leaves = baked.leaves.filter((leaf) => instancesOf(leaf) > 0).sort((a, b) => instancesOf(b) - instancesOf(a));
  let camera: [number, number, number] = [0, 30, 0];
  const look = (node: TileNode) => {
    camera = [node.origin[0], 30, node.origin[1]];
    buffers.uniforms.camera.value.set(...camera);
    buffers.uniforms.shift.value.set(...camera).sub(tiles.origin);
  };
  const run = async (resident: Resident) => {
    tiles.show(resident, true, [camera[0], camera[2]]);
    tiles.commit();
    const work = tiles.takeWork();
    const { uniforms } = buffers;
    uniforms.work.value.set(work.planes[0], work.planes[1], 0, 0);
    await gpu.renderer.computeAsync(planesPass(buffers), Math.max(work.planes[1], 1));
    const { clears, placements } = work.repeats[r] ?? { clears: [0, 0], placements: [0, 0] };
    for (const [first, count] of [clears, placements]) {
      uniforms.work.value.set(first, count, 0, 0);
      await gpu.renderer.computeAsync(placePass(buffers, repeat), Math.max(count, 1));
      await gpu.renderer.computeAsync(livePass(buffers, repeat), Math.max(count, 1));
    }
    return {
      matrices: new Float32Array(await gpu.renderer.getArrayBufferAsync(repeat.instanceMatrix)),
      live: new Uint32Array(await gpu.renderer.getArrayBufferAsync(cluster.liveCount.attribute))[cluster.liveCount.index] ?? 0,
    };
  };
  return { ...baked, r, repeat, cluster, instancesOf, leaves, look, run };
}

/** Where the CPU expects each of `resident`'s instances of repeat `r`, by slot in its block, as `variation` varies them. */
function expected(baked: ReturnType<typeof placing>, resident: Resident, node: TileNode) {
  const { network, buffers, tiles, r } = baked;
  const finest = finestWays(network);
  const spans = buffers.spans.attribute.array;
  const records = buffers.segments.attribute.array;
  const instances: { station: number; way: string; length: number; position: Vector3; tangent: Vector3; up: Vector3; turn: number; scale: number }[] = [];
  const [firstSpan, spanCount] = resident.ranges.spans;
  for (let i = firstSpan; i < firstSpan + spanCount; i++) {
    const record = Array.from(spans.subarray(i * SPAN.size * 4, (i + 1) * SPAN.size * 4));
    const [segment = 0, of, k0 = 0, places = 0, spacing = 0, first = 0, boundary = 0, offset = 0, turn = 0, upright = 1] = record;
    const [slot = 0, along = 0, across = 0, jitterTurn = 0, threshold = 0, low = 1, high = 1, seed = 0] = record.slice(11);
    if (of !== r) continue;
    const at = (resident.ranges.segments[0] + segment) * SEGMENT.size * 4;
    const [p0x, p0z, s0] = [
      (records[at + SEGMENT.p01 * 4] ?? 0) + node.origin[0],
      (records[at + SEGMENT.p01 * 4 + 1] ?? 0) + node.origin[1],
      records[at + SEGMENT.stations * 4] ?? 0,
    ];
    const found = finest.find(({ segments }) =>
      segments.some(
        (candidate) => Math.abs(candidate.s0 - s0) < 1e-3 && Math.abs(candidate.bezier[0] - p0x) < 1e-2 && Math.abs(candidate.bezier[1] - p0z) < 1e-2,
      ),
    );
    if (!found) throw new Error(`no way has the segment at station ${s0}`);
    const alignment = new Alignment(found.way, found.segments);
    const repeat: Repeat = {
      name: "",
      spacing,
      boundary,
      extent: 0,
      jitter: { along, across, turn: jitterTurn, scale: [low, high] },
      chance: threshold / 2 ** 24,
    };
    let kept = 0;
    for (let k = 0; k < places; k++) {
      const v = variation(repeat, seed, k0 + k);
      if (!v.kept) continue;
      const s = first + k * spacing + v.along;
      const edges = alignment.boundaries(s);
      const [left, right] = [edges[Math.floor(boundary)] ?? 0, edges[Math.floor(boundary) + 1] ?? 0];
      const frame = alignment.sample(s, left + (right - left) * (boundary - Math.floor(boundary)) + offset + v.across, terrain);
      instances[slot + kept++] = {
        station: s,
        way: found.way.id,
        length: found.way.curve.length,
        position: frame.position.sub(tiles.origin),
        tangent: frame.tangent,
        up: upright === 1 ? new Vector3(0, 1, 0) : frame.normal,
        turn: turn + v.turn,
        scale: v.scale,
      };
    }
  }
  return instances;
}

/** Expect the GPU's matrices to place every instance of `wanted` where the CPU does, turned and scaled as it does. */
function expectPlaced(matrices: Float32Array, wanted: ReturnType<typeof expected>) {
  wanted.forEach(({ position, tangent, up, turn, scale }, slot) => {
    const m = matrices.subarray(slot * 16, slot * 16 + 16);
    expect(Math.hypot((m[12] ?? 0) - position.x, (m[14] ?? 0) - position.z)).toBeLessThan(0.02);
    expect(Math.abs((m[13] ?? 0) - position.y)).toBeLessThan(0.02);
    const [x, y, z] = [0, 4, 8].map((c) => new Vector3(m[c] ?? 0, m[c + 1] ?? 0, m[c + 2] ?? 0));
    for (const axis of [x, y, z]) expect(axis?.length()).toBeCloseTo(scale, 3);
    expect(y?.clone().normalize().dot(up)).toBeCloseTo(1, 3);
    // Its -z faces along the way, turned about up by `turn`.
    const back = tangent.clone().sub(up.clone().multiplyScalar(tangent.dot(up))).normalize().negate();
    const facing = back.clone().multiplyScalar(Math.cos(turn)).add(up.clone().cross(back).multiplyScalar(Math.sin(turn)));
    expect(z?.clone().normalize().dot(facing)).toBeCloseTo(1, 3);
  });
}

it("places a leaf's repeats where the CPU samples them, and clears them when another leaf takes the block", async () => {
  const baked = placing("lamp");
  const { repeat, cluster, instancesOf, leaves, look, run, add, tiles, dispose } = baked;
  const [most, fewer] = [leaves[0], leaves.find((leaf) => instancesOf(leaf) < instancesOf(leaves[0] ?? leaf))];
  if (!most || !fewer) throw new Error("the town lacks leaves with different numbers of lamps");
  look(most);
  const first = add(most);
  const placed = await run(first);
  expect(placed.live).toBe(instancesOf(most));
  const wanted = expected(baked, first, most);
  expect(wanted.filter(Boolean)).toHaveLength(instancesOf(most));
  expectPlaced(placed.matrices, wanted);

  // The second leaf takes the freed block: its instances replace the first's, and the rest are cleared to scale 0.
  tiles.remove(first);
  const secondResident = add(fewer);
  const second = await run(secondResident);
  expect(second.live).toBe(instancesOf(fewer));
  for (let k = instancesOf(fewer); k < instancesOf(most); k++) expect(second.matrices.subarray(k * 16, k * 16 + 16).every((value) => value === 0)).toBe(true);
  // Its last instance stands upright, as lamps do.
  const last = (instancesOf(fewer) - 1) * 16;
  expect(second.matrices[last + 5] ?? 0).toBeCloseTo(1, 4);

  // Moving the origin moves the repeats' matrices at once, for the render already under way, and places every instance
  // and cluster box again relative to it.
  const before = Array.from(second.matrices.subarray(last + 12, last + 15));
  const box = cluster.boundingBox.clone();
  tiles.rebase(new Vector3(1000, 0, -1000));
  expect(repeat.matrixWorld.elements.slice(12, 15)).toEqual([1000, 0, -1000]);
  look(most);
  const rebased = await run(secondResident);
  expect(rebased.matrices[last + 12] ?? 0).toBeCloseTo((before[0] ?? 0) - 1000, 2);
  expect(rebased.matrices[last + 13] ?? 0).toBeCloseTo(before[1] ?? 0, 2);
  expect(rebased.matrices[last + 14] ?? 0).toBeCloseTo((before[2] ?? 0) + 1000, 2);
  expect(cluster.boundingBox.min.x).toBeCloseTo(box.min.x - 1000, 6);
  expect(cluster.boundingBox.max.z).toBeCloseTo(box.max.z + 1000, 6);
  dispose();
});

it("varies a repeat's instances as the CPU draws them: kept by chance, jittered, turned and scaled, within its stations", async () => {
  const baked = placing("tree");
  const { repeat, cluster, leaves, look, run, add, dispose } = baked;
  let checked = 0;
  let places = 0;
  for (const leaf of leaves) {
    look(leaf);
    const resident = add(leaf);
    const placed = await run(resident);
    const wanted = expected(baked, resident, leaf);
    expect(placed.live).toBe(wanted.length);
    expectPlaced(placed.matrices, wanted);
    for (const { station, length } of wanted) {
      expect(station).toBeGreaterThanOrEqual(30 - 3);
      expect(station).toBeLessThanOrEqual(length - 40 + 3);
    }
    checked += wanted.length;
    const spans = baked.buffers.spans.attribute.array;
    const [firstSpan, spanCount] = resident.ranges.spans;
    for (let i = firstSpan; i < firstSpan + spanCount; i++) if (spans[i * SPAN.size * 4 + 1] === baked.r) places += spans[i * SPAN.size * 4 + 3] ?? 0;
    baked.tiles.remove(resident);
  }
  // About 0.6 of the places keep a tree; the clusters know their scales.
  expect(checked / places).toBeGreaterThan(0.4);
  expect(checked / places).toBeLessThan(0.8);
  expect([cluster.minScale, cluster.maxScale]).toEqual([0.6, 1.4]);
  expect(repeat.extent).toBeCloseTo(3 * 1.4, 6);
  dispose();
});
