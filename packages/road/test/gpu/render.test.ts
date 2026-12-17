import { afterAll, expect, it, vi } from "vitest";
import { AmbientLight, DirectionalLight, LoadingManager, PerspectiveCamera, Scene } from "three/webgpu";
import { bakeRoads, Roads } from "../../src/index.js";
import { terrain, town } from "../fixtures/town.js";
import { headless } from "./renderer.js";

const [width, height] = [640, 400];
const gpu = await headless(width, height);
// Transparent where nothing draws, so that the roads' pixels can be counted.
gpu.renderer.setClearColor(0x000000, 0);
afterAll(() => gpu.dispose());

const camera = new PerspectiveCamera(55, width / height, 0.5, 20000);

it("draws roads once the tiles its view needs have arrived", async () => {
  const manager = new LoadingManager();
  let loading = false;
  manager.onStart = () => (loading = true);
  manager.onLoad = () => (loading = false);
  const roads = new Roads(bakeRoads(town()), { terrain, manager });
  const scene = new Scene().add(new AmbientLight(0xffffff, 1.2), new DirectionalLight(0xffffff, 2), roads);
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
      gpu.renderer.render(scene, camera);
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    await frame();
    await frame();
    while (loading) await frame();
    await frame();
    const pixels = await gpu.canvas.readPixels();
    let road = 0;
    for (let i = 0; i < pixels.length; i += 4) if ((pixels[i + 3] ?? 0) > 0) road++;
    expect(road).toBeGreaterThan(1000);
  }
  expect(roads.error).toBeUndefined();
  roads.dispose();
});

it("stops when another renderer draws it, reporting why outside the render, and leaves the first renderer able to render", async () => {
  const manager = new LoadingManager();
  const reported: string[] = [];
  manager.onError = (name) => reported.push(name);
  const roads = new Roads(bakeRoads(town()), { terrain, manager });
  const scene = new Scene().add(roads);
  camera.position.set(30, 45, -60);
  camera.lookAt(0, 0, 0);
  gpu.renderer.render(scene, camera);
  const other = await headless();
  // Run what it queues at once, catching what it throws there rather than as an uncaught error.
  const thrown: unknown[] = [];
  const queued = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
    try {
      task();
    } catch (error) {
      thrown.push(error);
    }
  });
  try {
    other.renderer.render(scene, camera);
  } finally {
    queued.mockRestore();
    await other.dispose();
  }
  expect(roads.error?.message).toMatch(/another renders it/);
  expect(thrown).toEqual([roads.error]);
  expect(reported).toHaveLength(1);
  // It draws nothing more, its repeats' last instances included.
  expect([...roads.repeats.values()].every((repeat) => !repeat.visible)).toBe(true);
  expect(() => gpu.renderer.render(scene, camera)).not.toThrow();
  roads.dispose();
});
