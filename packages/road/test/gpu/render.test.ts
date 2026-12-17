import { afterAll, expect, it } from "vitest";
import { createCanvas } from "@drawcall/webgpu";
import { cos, sin } from "three/tsl";
import { AmbientLight, DirectionalLight, LoadingManager, PerspectiveCamera, Scene, WebGPURenderer, type Node } from "three/webgpu";
import { RoadIndex, Roads, type Terrain } from "../../src/index.js";
import { bake, type IndexFile } from "../../src/bake/index.js";
import { ground, town } from "../fixtures/town.js";

const terrain: Terrain = {
  height: ground,
  heightNode: (x: Node<"float">, z: Node<"float">) =>
    sin(x.mul(0.004))
      .mul(cos(z.mul(0.003)))
      .mul(6),
};
const width = 640;
const height = 400;
const canvas = await createCanvas(width, height);
const made: unknown = Reflect.construct(WebGPURenderer, [{ canvas, antialias: true }]);
if (!(made instanceof WebGPURenderer)) throw new Error("no renderer");
const renderer = made;
await renderer.init();
// Transparent where nothing draws, so that the roads' pixels can be counted.
renderer.setClearColor(0x000000, 0);
afterAll(async () => {
  renderer.dispose();
  await canvas.dispose();
});

it("draws roads once the tiles its view needs have arrived", async () => {
  const outputs = bake(town());
  const file: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  const index = new RoadIndex(file, async (name) => outputs[name] ?? new Uint8Array());
  const manager = new LoadingManager();
  let loading = false;
  manager.onStart = () => (loading = true);
  manager.onLoad = () => (loading = false);
  const roads = new Roads(index, { terrain, manager });
  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 1.2), new DirectionalLight(0xffffff, 2));
  scene.add(roads);
  const camera = new PerspectiveCamera(55, width / height, 0.5, 20000);
  // Up close, every tile down to the leaves; from afar, coarse tiles with only the wider ways.
  const views: [[number, number, number], [number, number, number]][] = [
    [
      [30, 45, -60],
      [0, 0, 0],
    ],
    [
      [-900, 900, 1300],
      [0, 0, 0],
    ],
  ];
  for (const [at, target] of views) {
    camera.position.set(...at);
    camera.lookAt(...target);
    // Render until a frame starts and ends no item: the first frame learns the renderer, the next ones load.
    const frame = async () => {
      renderer.render(scene, camera);
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    await frame();
    await frame();
    while (loading) await frame();
    await frame();
    const pixels = await canvas.readPixels();
    let road = 0;
    for (let i = 0; i < pixels.length; i += 4) if ((pixels[i + 3] ?? 0) > 0) road++;
    expect(road).toBeGreaterThan(1000);
  }
  expect(roads.error).toBeUndefined();
  roads.dispose();
});
