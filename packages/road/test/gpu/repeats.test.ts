import { afterAll, expect, it } from "vitest";
import { Vector3 } from "three/webgpu";
import { Alignment } from "../../src/alignment/alignment.js";
import { finestWays } from "../../src/align.js";
import { bake } from "../../src/bake/index.js";
import { HEADER, SEGMENT, SPAN, type IndexFile } from "../../src/format.js";
import { Buffers } from "../../src/gpu/buffers.js";
import { livePass, placePass, planesPass } from "../../src/gpu/prepare.js";
import { isResident, TileStore, type Resident } from "../../src/gpu/tiles.js";
import { RoadRepeat } from "../../src/repeats.js";
import { tileTree, type TileNode } from "../../src/stream/tree.js";
import { terrain, town } from "../fixtures/town.js";
import { headless } from "./renderer.js";

const gpu = await headless();
afterAll(() => gpu.dispose());

it("places a leaf's repeats where the CPU samples them, and clears them when another leaf takes the block", async () => {
  const network = town();
  const outputs = bake(network);
  const index: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  const buffers = new Buffers(index, terrain);
  // One block per repeat, so that the second leaf takes the first one's block.
  const repeats = index.repeats.map(({ name, most, extent }) => new RoadRepeat(name, Math.max(most, 1), 1, extent));
  const tiles = new TileStore(buffers, repeats);
  const r = repeats.findIndex((repeat) => repeat.name === "lamp");
  const repeat = repeats[r];
  const cluster = repeat?.clusters[0];
  if (!repeat || !cluster) throw new Error("no lamps");
  const instancesOf = (node: TileNode) => {
    const bytes = (outputs[node.name] ?? new Uint8Array()).slice();
    return new Uint32Array(bytes.buffer, HEADER.words * 4, repeats.length)[r] ?? 0;
  };
  const leaves: TileNode[] = [];
  const gather = (node: TileNode): void => {
    if (node.level === index.grid.leaves && outputs[node.name] && instancesOf(node) > 0) leaves.push(node);
    node.children.forEach(gather);
  };
  gather(tileTree(index));
  leaves.sort((a, b) => instancesOf(b) - instancesOf(a));
  const [most, fewer] = [leaves[0], leaves.find((leaf) => instancesOf(leaf) < instancesOf(leaves[0] ?? leaf))];
  if (!most || !fewer) throw new Error("the town lacks leaves with different numbers of lamps");

  const camera = [most.origin[0], 30, most.origin[1]] as const;
  buffers.uniforms.camera.value.set(...camera);
  buffers.uniforms.shift.value.set(...camera).sub(tiles.origin);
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
  const add = (node: TileNode) => {
    const resident = tiles.add(outputs[node.name] ?? new Uint8Array(), node.origin, node.box);
    if (!isResident(resident)) throw new Error(`the leaf did not fit: ${JSON.stringify(resident)}`);
    return resident;
  };

  const first = add(most);
  const placed = await run(first);
  expect(placed.live).toBe(instancesOf(most));
  // Each span's instances stand on their boundary, where the CPU samples the way.
  const finest = finestWays(network);
  const spans = buffers.spans.attribute.array;
  const records = buffers.segments.attribute.array;
  let checked = 0;
  const [firstSpan, spanCount] = first.ranges.spans;
  for (let i = firstSpan; i < firstSpan + spanCount; i++) {
    const [segment, of, station, count, spacing, boundary, offset, slot] = Array.from(spans.subarray(i * SPAN.size * 4, i * SPAN.size * 4 + 8));
    if (of !== r) continue;
    const at = (first.ranges.segments[0] + (segment ?? 0)) * SEGMENT.size * 4;
    const [p0x, p0z, s0] = [
      (records[at + SEGMENT.p01 * 4] ?? 0) + most.origin[0],
      (records[at + SEGMENT.p01 * 4 + 1] ?? 0) + most.origin[1],
      records[at + SEGMENT.span * 4] ?? 0,
    ];
    const found = finest.find(({ segments }) =>
      segments.some(
        (candidate) => Math.abs(candidate.s0 - s0) < 1e-3 && Math.abs(candidate.bezier[0] - p0x) < 1e-2 && Math.abs(candidate.bezier[1] - p0z) < 1e-2,
      ),
    );
    if (!found) throw new Error(`no way has the segment at station ${s0}`);
    const alignment = new Alignment(found.way, found.segments);
    for (let k = 0; k < (count ?? 0); k++) {
      const s = (station ?? 0) + k * (spacing ?? 0);
      const edges = alignment.boundaries(s);
      const b = boundary ?? 0;
      const [left, right] = [edges[Math.floor(b)] ?? 0, edges[Math.floor(b) + 1] ?? 0];
      const across = left + (right - left) * (b - Math.floor(b)) + (offset ?? 0);
      const expected = alignment.sample(s, across, terrain).position.sub(tiles.origin);
      const m = ((slot ?? 0) + k) * 16;
      expect(Math.hypot((placed.matrices[m + 12] ?? 0) - expected.x, (placed.matrices[m + 14] ?? 0) - expected.z)).toBeLessThan(0.02);
      expect(Math.abs((placed.matrices[m + 13] ?? 0) - expected.y)).toBeLessThan(0.02);
      // Unit scale: the up column is a unit vector.
      expect(Math.hypot(placed.matrices[m + 4] ?? 0, placed.matrices[m + 5] ?? 0, placed.matrices[m + 6] ?? 0)).toBeCloseTo(1, 4);
      checked++;
    }
  }
  expect(checked).toBe(instancesOf(most));

  // The second leaf takes the freed block: its instances replace the first's, and the rest are cleared to scale 0.
  tiles.remove(first);
  const second = await run(add(fewer));
  expect(second.live).toBe(instancesOf(fewer));
  for (let k = instancesOf(fewer); k < instancesOf(most); k++) expect(second.matrices.subarray(k * 16, k * 16 + 16).every((value) => value === 0)).toBe(true);
  // Its last instance stands upright, as lamps do.
  const last = (instancesOf(fewer) - 1) * 16;
  expect(second.matrices[last + 5] ?? 0).toBeCloseTo(1, 4);

  // Moving the origin moves the repeats' matrices at once, for the render already under way.
  tiles.rebase(new Vector3(1000, 0, -1000));
  expect(repeat.matrixWorld.elements.slice(12, 15)).toEqual([1000, 0, -1000]);
  buffers.dispose();
  for (const each of repeats) each.dispose();
});
