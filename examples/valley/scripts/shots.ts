// Renders each view of the valley in Node, on a WebGPU device of @drawcall/webgpu, into shots/<view>.png once
// everything the view needs has loaded: `pnpm shots`, which builds it with Vite first, as the page is built, so that the
// cache plugin's transform lets its load bake the network, once, into the page's cache.
import { mkdir } from "node:fs/promises";
import { createCanvas } from "@drawcall/webgpu";
import { PerspectiveCamera, WebGPURenderer } from "three/webgpu";
import sharp from "sharp";
import { placeOf, valleyScene, views } from "../src/scene.ts";

const [width, height] = [1280, 720];
const canvas = await createCanvas(width, height);
// three types its canvas as a DOM canvas; @drawcall/webgpu's implements what the renderer uses.
const renderer: unknown = Reflect.construct(WebGPURenderer, [{ canvas, antialias: true, reversedDepthBuffer: true }]);
if (!(renderer instanceof WebGPURenderer)) throw new Error("three did not make a WebGPURenderer");
await renderer.init();
renderer.shadowMap.enabled = true;
const world = await valleyScene();
const camera = new PerspectiveCamera(55, width / height, 0.5, 40000);
let loading = false;
world.manager.onStart = () => (loading = true);
world.manager.onLoad = () => (loading = false);
const frame = async () => {
  world.follow(camera);
  renderer.render(world.scene, camera);
  await new Promise((resolve) => setTimeout(resolve, 16));
};
await mkdir("shots", { recursive: true });
for (const view of views) {
  const { from, to } = placeOf(view);
  camera.position.set(...from);
  camera.lookAt(...to);
  // A quiet frame, after the first render that starts the loads: see the lod skill's complete frame.
  await frame();
  await frame();
  while (loading) {
    await renderer.compileAsync(world.scene, camera);
    await frame();
  }
  await frame();
  const pixels = await canvas.readPixels();
  await sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toFile(`shots/${view.name}.png`);
  console.log(`shots/${view.name}.png`);
}
if (world.roads.error) throw world.roads.error;
renderer.dispose();
await canvas.dispose();
