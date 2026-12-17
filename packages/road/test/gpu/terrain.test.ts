import { afterAll, expect, it, vi } from "vitest";
import { ivec2, textureLoad, vec2 } from "three/tsl";
import { DataTexture, FloatType, RedFormat } from "three/webgpu";
import { DRAWS } from "../../src/gpu/buffers.js";
import { cullPass, cullRegions, drawsPass } from "../../src/gpu/cull.js";
import { livePass, placePass, planesPass } from "../../src/gpu/prepare.js";
import type { Terrain } from "../../src/terrain.js";
import { headless } from "./renderer.js";
import { bakedTown } from "../fixtures/baked.js";

const gpu = await headless();
afterAll(() => gpu.dispose());

/** Level ground at 3 m, read from a height grid in a texture, as a terrain sampled from a grid would. */
const grid = new DataTexture(new Float32Array(4 * 4).fill(3), 4, 4, RedFormat, FloatType);
grid.needsUpdate = true;
const textured: Terrain = {
  height: () => 3,
  heightNode: (x, z) => textureLoad(grid, ivec2(vec2(x, z).div(1000).clamp(0, 3))).x,
};

it("culls and places with a terrain read from a texture", async () => {
  const { buffers, repeats, tiles, leaves, add, dispose } = bakedTown(textured, 1);
  const [leaf] = leaves;
  if (!leaf) throw new Error("no leaf");
  const resident = add(leaf);
  const camera = [leaf.origin[0], 50, leaf.origin[1]] as const;
  tiles.show(resident, true, [camera[0], camera[2]]);
  tiles.commit();
  const { uniforms } = buffers;
  uniforms.camera.value.set(...camera);
  uniforms.shift.value.set(...camera);
  uniforms.pixels.value = 1e6;
  for (const plane of uniforms.frustum) plane.value.set(0, 0, 0, 1);
  const errors = vi.spyOn(console, "error");
  try {
    const work = tiles.takeWork();
    uniforms.work.value.set(work.planes[0], work.planes[1], 0, 0);
    await gpu.renderer.computeAsync(planesPass(buffers), Math.max(work.planes[1], 1));
    let lamps = 0;
    for (const [r, repeat] of repeats.entries()) {
      const { placements } = work.repeats[r] ?? { placements: [0, 0] as const };
      uniforms.work.value.set(placements[0], placements[1], 0, 0);
      await gpu.renderer.computeAsync(placePass(buffers, repeat), Math.max(placements[1], 1));
      await gpu.renderer.computeAsync(livePass(buffers, repeat), Math.max(placements[1], 1));
      const cluster = repeat.clusters[0];
      if (cluster) lamps += new Uint32Array(await gpu.renderer.getArrayBufferAsync(cluster.liveCount.attribute))[0] ?? 0;
    }
    await gpu.renderer.computeAsync(cullPass(buffers), cullRegions(buffers));
    await gpu.renderer.computeAsync(drawsPass(buffers), 1);
    const args = new Uint32Array(await gpu.renderer.getArrayBufferAsync(buffers.args));
    const strips = DRAWS.reduce((sum, { family }, d) => sum + (family === "strips" ? (args[d * 4 + 1] ?? 0) : 0), 0);
    expect(strips).toBeGreaterThan(0);
    expect(lamps).toBeGreaterThan(0);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
    dispose();
  }
});
