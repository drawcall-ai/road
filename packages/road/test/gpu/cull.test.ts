import { afterAll, expect, it } from "vitest";
import { JUNCTION, SEGMENT, WAY } from "../../src/format.js";
import { DRAWS } from "../../src/gpu/buffers.js";
import { cullPass, cullRegions, drawsPass } from "../../src/gpu/cull.js";
import { planesPass } from "../../src/gpu/prepare.js";
import type { Resident } from "../../src/gpu/tiles.js";
import { bakedTown } from "../fixtures/baked.js";
import { terrain } from "../fixtures/town.js";
import { headless } from "./renderer.js";

const gpu = await headless();
afterAll(() => gpu.dispose());

it("draws what the resident tiles' records hold, and nothing of the records no tile owns", async () => {
  const { buffers, tiles, leaves, add, dispose } = bakedTown(terrain);
  const [leaf] = leaves;
  if (!leaf) throw new Error("no leaf");
  const camera = [leaf.origin[0], 50, leaf.origin[1]] as const;
  // Every leaf, so that plates and gores draw too, with the pools' free records between them.
  const residents = leaves.map(add);
  for (const resident of residents) tiles.show(resident, true, [camera[0], camera[2]]);
  tiles.commit();
  // A view that holds everything and sees it so large that nothing merges or is left out.
  const { uniforms } = buffers;
  uniforms.camera.value.set(...camera);
  uniforms.pixels.value = 1e6;
  for (const plane of uniforms.frustum) plane.value.set(0, 0, 0, 1);
  const work = tiles.takeWork();
  uniforms.work.value.set(work.planes[0], work.planes[1], 0, 0);
  await gpu.renderer.computeAsync(planesPass(buffers), work.planes[1]);
  await gpu.renderer.computeAsync(cullPass(buffers), cullRegions(buffers));
  await gpu.renderer.computeAsync(drawsPass(buffers), 1);
  const args = new Uint32Array(await gpu.renderer.getArrayBufferAsync(buffers.args));
  const drawn = (family: (typeof DRAWS)[number]["family"]) => DRAWS.reduce((sum, draw, d) => sum + (draw.family === family ? (args[d * 4 + 1] ?? 0) : 0), 0);

  // What the tiles' records ask for: each segment's strips present, its two flanks or a ring's outer one, its extrusions;
  // each junction's plate and skirt where it has arms; every gore.
  const expected = { strips: 0, flanks: 0, extrusions: 0, plates: 0, gores: 0 };
  const count = ({ ranges }: Resident) => {
    const [first, segments] = ranges.segments;
    const [ways] = ranges.ways;
    const [sections] = ranges.sections;
    const records = buffers.segments.attribute.array;
    const wayRecords = buffers.ways.attribute.array;
    const sectionRecords = buffers.sections.attribute.array;
    for (let i = first; i < first + segments; i++) {
      const stations = (i * SEGMENT.size + SEGMENT.stations) * 4;
      const way = (ways + (records[stations + 2] ?? 0)) * WAY.size * 4;
      const section = (sections + (wayRecords[way + 1] ?? 0)) * 4;
      for (let mask = records[stations + 3] ?? 0; mask > 0; mask >>= 1) expected.strips += mask & 1;
      expected.flanks += wayRecords[way + WAY.drawn * 4 + 3] === 0 ? 2 : 1;
      expected.extrusions += sectionRecords[section + 2] ?? 0;
    }
    const [junctions, junctionCount] = ranges.junctions;
    const junctionRecords = buffers.junctions.attribute.array;
    for (let j = junctions; j < junctions + junctionCount; j++) if ((junctionRecords[(j * JUNCTION.size + JUNCTION.head) * 4 + 2] ?? 0) > 0) expected.plates++;
    expected.gores += ranges.gores[1];
  };
  residents.forEach(count);
  expect(expected.plates).toBeGreaterThan(0);
  expect(expected.gores).toBeGreaterThan(0);
  expect(drawn("strips")).toBe(expected.strips);
  expect(drawn("flanks")).toBe(expected.flanks);
  expect(drawn("extrusions")).toBe(expected.extrusions);
  expect(drawn("plates")).toBe(expected.plates);
  expect(drawn("skirts")).toBe(expected.plates);
  expect(drawn("gores")).toBe(expected.gores);
  dispose();
});
