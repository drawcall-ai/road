import { afterAll, expect, it } from "vitest";
import { cos, float, Fn, If, instanceIndex, sin, storage, uint, vec4 } from "three/tsl";
import { StorageBufferAttribute, type Node } from "three/webgpu";
import { Alignment, type Terrain } from "../../src/index.js";
import { finestWays } from "../../src/align.js";
import { SEGMENT } from "../../src/format.js";
import { bake } from "../../src/bake/index.js";
import type { IndexFile } from "../../src/format.js";
import { tileTree, type TileNode } from "../../src/stream/tree.js";
import { Buffers, REPEAT_BLOCKS } from "../../src/gpu/buffers.js";
import { RoadRepeat } from "../../src/repeats.js";
import { TileStore } from "../../src/gpu/tiles.js";
import { planesPass } from "../../src/gpu/prepare.js";
import { segmentOf, wayOf } from "../../src/gpu/records.js";
import { drop, frameAt, kindAt, raiseOf, surface } from "../../src/gpu/alignment.js";
import { ground, town } from "../fixtures/town.js";
import { headless } from "./renderer.js";

const terrain: Terrain = {
  height: ground,
  heightNode: (x: Node<"float">, z: Node<"float">) =>
    sin(x.mul(0.004))
      .mul(cos(z.mul(0.003)))
      .mul(6),
};
const gpu = await headless();
afterAll(() => gpu.dispose());

/** Points across each segment as the GPU evaluates them: parameter and offset from the curve. */
const SAMPLES = [
  [0, 0],
  [0.37, 1.3],
  [1, -2.1],
  [0.81, 6.5],
] as const;

it("evaluates the surface on the GPU as the CPU specification does", async () => {
  const network = town();
  const outputs = bake(network);
  const index: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  const buffers = new Buffers(index, terrain);
  const tiles = new TileStore(
    buffers,
    index.repeats.map(({ name, most, extent }) => new RoadRepeat(name, Math.max(most, 1), REPEAT_BLOCKS, extent)),
  );
  const { grid } = index;
  const camera = [grid.x + grid.size / 2 + 31.5, 4, grid.z + grid.size / 2 - 17.25] as const;
  buffers.uniforms.camera.value.set(...camera);
  // Every leaf, so that ways meet every kind of junction.
  const leaves: TileNode[] = [];
  const gather = (node: TileNode): void => {
    if (node.level === grid.leaves && node.bytes > 0) leaves.push(node);
    node.children.forEach(gather);
  };
  gather(tileTree(index));
  const residents = leaves.map(({ name, origin, box }) => {
    const resident = tiles.add(outputs[name] ?? new Uint8Array(), origin, box);
    if (!resident) throw new Error("a tile did not fit");
    tiles.show(resident, true, [camera[0], camera[2]]);
    return { resident, origin };
  });
  tiles.commit();
  const work = tiles.takeWork();
  buffers.uniforms.work.value.set(work.planes[0], work.planes[1], 0, 0);
  await gpu.renderer.computeAsync(planesPass(buffers), work.planes[1]);

  const slots = residents.flatMap(({ resident, origin }) => {
    const [first, count] = resident.ranges.segments;
    return Array.from({ length: count }, (_, i) => ({ slot: first + i, origin }));
  });
  const total = slots.length * SAMPLES.length;
  const out = new StorageBufferAttribute(new Float32Array(total * 4), 4);
  const results = storage(out, "vec4", total);
  const slotList = new StorageBufferAttribute(new Uint32Array(slots.map(({ slot }) => slot)), 1);
  const slotNode = storage(slotList, "uint", slots.length).toReadOnly();
  const reads = buffers.writes;
  const evaluate = Fn(() => {
    If(instanceIndex.lessThan(uint(total)), () => {
      const slot = slotNode.element(instanceIndex.div(SAMPLES.length)).toVar();
      const sample = instanceIndex.mod(SAMPLES.length);
      let u: Node<"float"> = float(0);
      let offset: Node<"float"> = float(0);
      SAMPLES.forEach(([su, so], k) => {
        u = sample.equal(k).select(float(su), u);
        offset = sample.equal(k).select(float(so), offset);
      });
      const segment = segmentOf(reads, slot);
      const way = wayOf(reads, segment.way, segment.tile);
      const frame = frameAt(segment, u);
      const spot = surface(reads, segment, way, frame, u, offset);
      const raise = raiseOf(kindAt(reads, way.section, frame.s, offset)).mul(drop(way, frame.s));
      results.element(instanceIndex).assign(vec4(spot.at.x, spot.height.add(raise), spot.at.y, frame.s));
    });
  })().computeKernel([64]);
  await gpu.renderer.computeAsync(evaluate, total);
  const values = new Float32Array(await gpu.renderer.getArrayBufferAsync(out));

  const finest = finestWays(network);
  const records = buffers.segments.attribute.array;
  let blended = 0;
  for (const [i, { slot, origin }] of slots.entries()) {
    const at = slot * SEGMENT.size * 4;
    const [p0x, p0z] = [(records[at + SEGMENT.p01 * 4] ?? 0) + origin[0], (records[at + SEGMENT.p01 * 4 + 1] ?? 0) + origin[1]];
    const [s0, length] = [records[at + SEGMENT.span * 4] ?? 0, records[at + SEGMENT.span * 4 + 1] ?? 0];
    const found = finest.find(({ segments }) =>
      segments.some((segment) => Math.abs(segment.s0 - s0) < 1e-3 && Math.abs(segment.bezier[0] - p0x) < 1e-2 && Math.abs(segment.bezier[1] - p0z) < 1e-2),
    );
    if (!found) throw new Error(`no way has the segment at station ${s0}`);
    const alignment = new Alignment(found.way, found.segments);
    SAMPLES.forEach(([u, offset], k) => {
      const station = s0 + length * u;
      const cpu = alignment.sample(station, offset, terrain).position;
      const base = (i * SAMPLES.length + k) * 4;
      const [x, y, z, s] = [(values[base] ?? 0) + camera[0], values[base + 1] ?? 0, (values[base + 2] ?? 0) + camera[2], values[base + 3] ?? 0];
      expect(Math.abs(s - station)).toBeLessThan(1e-3);
      expect(Math.hypot(x - cpu.x, z - cpu.z)).toBeLessThan(0.01);
      expect(Math.abs(y - cpu.y)).toBeLessThan(0.01);
      blended += Number(found.way.end.junction !== null && station > found.way.curve.length - 40);
    });
  }
  expect(blended).toBeGreaterThan(20);
  buffers.dispose();
});
