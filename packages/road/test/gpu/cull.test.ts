import { afterAll, expect, it } from "vitest";
import { SEGMENT, WAY } from "../../src/format.js";
import { DRAWS } from "../../src/gpu/buffers.js";
import { cullPass, cullRegions, drawsPass } from "../../src/gpu/cull.js";
import { planesPass } from "../../src/gpu/prepare.js";
import { terrain } from "../fixtures/town.js";
import { headless } from "./renderer.js";
import { bakedTown } from "./town.js";

const gpu = await headless();
afterAll(() => gpu.dispose());

it("draws what a resident tile's records hold, and nothing of the records no tile owns", async () => {
  const { buffers, tiles, leaves, add, dispose } = bakedTown(terrain);
  const [leaf] = leaves;
  if (!leaf) throw new Error("no leaf");
  const resident = add(leaf);
  const camera = [leaf.origin[0], 50, leaf.origin[1]] as const;
  tiles.show(resident, true, [camera[0], camera[2]]);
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

  // What the tile's records ask for: each segment's strips present, its flanks unless it is a ring's, its extrusions.
  const [first, count] = resident.ranges.segments;
  const [ways] = resident.ranges.ways;
  const [sections] = resident.ranges.sections;
  const records = buffers.segments.attribute.array;
  const wayRecords = buffers.ways.attribute.array;
  const sectionRecords = buffers.sections.attribute.array;
  let [strips, flanks, extrusions] = [0, 0, 0];
  for (let i = first; i < first + count; i++) {
    const span = (i * SEGMENT.size + SEGMENT.span) * 4;
    const way = (ways + (records[span + 2] ?? 0)) * WAY.size * 4;
    const section = (sections + (wayRecords[way + 1] ?? 0)) * 4;
    let mask = records[span + 3] ?? 0;
    for (; mask > 0; mask >>= 1) strips += mask & 1;
    if (wayRecords[way + WAY.drawn * 4 + 3] === 0) flanks += 2;
    extrusions += sectionRecords[section + 2] ?? 0;
  }
  expect(drawn("strips")).toBe(strips);
  expect(drawn("flanks")).toBe(flanks);
  expect(drawn("extrusions")).toBe(extrusions);
  dispose();
});
