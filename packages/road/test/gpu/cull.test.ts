import { afterAll, expect, it } from "vitest";
import { bake } from "../../src/bake/index.js";
import { SEGMENT, sectionParts, WAY, type IndexFile } from "../../src/format.js";
import { Buffers, DRAWS, drawIndex, REPEAT_BLOCKS } from "../../src/gpu/buffers.js";
import { cullPass, drawsPass } from "../../src/gpu/cull.js";
import { planesPass } from "../../src/gpu/prepare.js";
import { TileStore } from "../../src/gpu/tiles.js";
import { RoadRepeat } from "../../src/repeats.js";
import { tileTree, type TileNode } from "../../src/stream/tree.js";
import { terrain, town } from "../fixtures/town.js";
import { headless } from "./renderer.js";

const gpu = await headless();
afterAll(() => gpu.dispose());

it("draws what a resident tile's records hold, and nothing of the records no tile owns", async () => {
  const outputs = bake(town());
  const index: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  const buffers = new Buffers(index, terrain);
  const tiles = new TileStore(
    buffers,
    index.repeats.map(({ name, most, extent }) => new RoadRepeat(name, Math.max(most, 1), REPEAT_BLOCKS, extent)),
  );
  const leaves: TileNode[] = [];
  const gather = (node: TileNode): void => {
    if (node.level === index.grid.leaves && outputs[node.name]) leaves.push(node);
    node.children.forEach(gather);
  };
  gather(tileTree(index));
  const leaf = leaves.sort((a, b) => (outputs[b.name]?.byteLength ?? 0) - (outputs[a.name]?.byteLength ?? 0))[0];
  if (!leaf) throw new Error("no leaf");
  const resident = tiles.add(outputs[leaf.name] ?? new Uint8Array(), leaf.origin, leaf.box);
  if (typeof resident === "string") throw new Error(`the tile lacked ${resident}`);
  const camera = [leaf.origin[0], 50, leaf.origin[1]] as const;
  tiles.show(resident, true, [camera[0], camera[2]]);
  tiles.commit();
  // A view that holds everything and sees it so large that nothing merges or is left out.
  const { uniforms } = buffers;
  uniforms.camera.value.set(...camera);
  uniforms.pixels.value = 1e6;
  for (const plane of uniforms.planes) plane.value.set(0, 0, 0, 1);
  const work = tiles.takeWork();
  uniforms.work.value.set(work.planes[0], work.planes[1], 0, 0);
  await gpu.renderer.computeAsync(planesPass(buffers), work.planes[1]);
  await gpu.renderer.computeAsync(cullPass(buffers), buffers.segments.capacity + buffers.junctions.capacity + buffers.gores.capacity);
  await gpu.renderer.computeAsync(drawsPass(buffers), 1);
  const args = new Uint32Array(await gpu.renderer.getArrayBufferAsync(buffers.args));
  const drawn = (prefix: string) => DRAWS.filter((draw) => draw.startsWith(prefix)).reduce((sum, draw) => sum + (args[drawIndex(draw) * 4 + 1] ?? 0), 0);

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
  expect(sectionParts(0, 0).markings).toBe(1);
  expect(drawn("strips")).toBe(strips);
  expect(drawn("flanks")).toBe(flanks);
  expect(drawn("extrusions")).toBe(extrusions);
  buffers.dispose();
});
