import { afterAll, expect, it } from "vitest";
import { float, Fn, If, instanceIndex, storage, uint, vec4 } from "three/tsl";
import { StorageBufferAttribute, type Node } from "three/webgpu";
import { Alignment } from "../../src/alignment/alignment.js";
import { finestWays } from "../../src/align.js";
import { SEGMENT } from "../../src/format.js";
import { planesPass } from "../../src/gpu/prepare.js";
import { segmentOf, wayOf } from "../../src/gpu/records.js";
import { dropOf, frameAt, kindAt, raiseOf, sample } from "../../src/gpu/alignment.js";
import { terrain } from "../fixtures/town.js";
import { headless } from "./renderer.js";
import { bakedTown } from "../fixtures/baked.js";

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
  const { network, index, buffers, tiles, leaves, add, dispose } = bakedTown(terrain);
  const { grid } = index;
  const camera = [grid.x + grid.size / 2 + 31.5, 4, grid.z + grid.size / 2 - 17.25] as const;
  buffers.uniforms.camera.value.set(...camera);
  // Every leaf, so that ways meet every kind of junction.
  const residents = leaves.map((leaf) => {
    const resident = add(leaf);
    tiles.show(resident, true, [camera[0], camera[2]]);
    return { resident, origin: leaf.origin };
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
  // Per sample, its position and station, then its normal.
  const out = new StorageBufferAttribute(new Float32Array(total * 2 * 4), 4);
  const results = storage(out, "vec4", total * 2);
  const slotList = new StorageBufferAttribute(new Uint32Array(slots.map(({ slot }) => slot)), 1);
  const slotNode = storage(slotList, "uint", slots.length).toReadOnly();
  const bindings = buffers.compute;
  const evaluate = Fn(() => {
    If(instanceIndex.lessThan(uint(total)), () => {
      const slot = slotNode.element(instanceIndex.div(SAMPLES.length)).toVar();
      const which = instanceIndex.mod(SAMPLES.length);
      let u: Node<"float"> = float(0);
      let offset: Node<"float"> = float(0);
      SAMPLES.forEach(([su, so], k) => {
        u = which.equal(k).select(float(su), u);
        offset = which.equal(k).select(float(so), offset);
      });
      const segment = segmentOf(bindings, slot);
      const way = wayOf(bindings, segment.way, segment.tile);
      const frame = frameAt(segment, u);
      const spot = sample(bindings, segment, way, frame, u, offset);
      const raise = raiseOf(kindAt(bindings, way.section, frame.s, offset)).mul(dropOf(way, frame.s));
      results.element(instanceIndex.mul(2)).assign(vec4(spot.at.x, spot.height.add(raise), spot.at.y, frame.s));
      results.element(instanceIndex.mul(2).add(1)).assign(vec4(spot.normal, 0));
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
    const [s0, length] = [records[at + SEGMENT.stations * 4] ?? 0, records[at + SEGMENT.stations * 4 + 1] ?? 0];
    const found = finest.find(({ segments }) =>
      segments.some((segment) => Math.abs(segment.s0 - s0) < 1e-3 && Math.abs(segment.bezier[0] - p0x) < 1e-2 && Math.abs(segment.bezier[1] - p0z) < 1e-2),
    );
    if (!found) throw new Error(`no way has the segment at station ${s0}`);
    const alignment = new Alignment(found.way, found.segments);
    SAMPLES.forEach(([u, offset], k) => {
      const station = s0 + length * u;
      // The CPU samples the same segment, a millimetre inside its ends, where the f32 stations of its record may round
      // across them: a grade break at a joint, as where a cant starts to lift a way, turns the normals either side.
      const { position: cpu, normal } = alignment.sample(Math.min(Math.max(station, s0 + 1e-3), s0 + length - 1e-3), offset, terrain);
      const base = (i * SAMPLES.length + k) * 2 * 4;
      const [x, y, z, s] = [(values[base] ?? 0) + camera[0], values[base + 1] ?? 0, (values[base + 2] ?? 0) + camera[2], values[base + 3] ?? 0];
      expect(Math.abs(s - station)).toBeLessThan(1e-3);
      expect(Math.hypot(x - cpu.x, z - cpu.z)).toBeLessThan(0.01);
      expect(Math.abs(y - cpu.y)).toBeLessThan(0.01);
      // Normals within a fifth of a degree: both take the grade from heights a metre either side, which at a segment's
      // ends on a steep vertical curve reach one side only.
      const facing = (values[base + 4] ?? 0) * normal.x + (values[base + 5] ?? 0) * normal.y + (values[base + 6] ?? 0) * normal.z;
      expect(facing).toBeGreaterThan(Math.cos((0.2 * Math.PI) / 180));
      blended += Number(found.way.end.junction !== null && station > found.way.curve.length - 40);
    });
  }
  expect(blended).toBeGreaterThan(20);
  dispose();
});
