import { afterAll, expect, it, vi } from "vitest";
import { AmbientLight, DirectionalLight, LoadingManager, PerspectiveCamera, Scene, Vector3 } from "three/webgpu";
import { Roads, type Extrusion, type RoadNetwork } from "../../src/index.js";
import { bakeIndex } from "../fixtures/baked.js";
import { terrain, town } from "../fixtures/town.js";
import { drawnPixels, headless } from "./renderer.js";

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
  const roads = new Roads(bakeIndex(town()), { terrain, manager });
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
    expect(await drawnPixels(gpu, scene, camera, () => loading)).toBeGreaterThan(1000);
  }
  expect(roads.error).toBeUndefined();
  // The leaves its views streamed placed lamps, counted live on the GPU as a Lod reads them.
  const lamps = roads.repeats.get("lamp")?.clusters[0]?.liveCount.attribute;
  if (!lamps) throw new Error("the town has no lamps");
  const live = new Uint32Array(await gpu.renderer.getArrayBufferAsync(lamps));
  expect(live.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(0);
  // Disposed while still in the scene, it draws nothing more, nor what draws its repeats.
  roads.dispose();
  expect([...roads.repeats.values()].every((repeat) => !repeat.visible)).toBe(true);
  expect(() => gpu.renderer.render(scene, camera)).not.toThrow();
});

it("stops when another renderer draws it, reporting why outside the render, and leaves the first renderer able to render", async () => {
  const manager = new LoadingManager();
  const reported: string[] = [];
  manager.onError = (name) => reported.push(name);
  const roads = new Roads(bakeIndex(town()), { terrain, manager });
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

it("draws in a shadow map what the camera's view drew, leaving the view's draws as they were", async () => {
  const manager = new LoadingManager();
  let loading = false;
  manager.onStart = () => (loading = true);
  manager.onLoad = () => (loading = false);
  const roads = new Roads(bakeIndex(town()), { terrain, manager });
  // A sun whose shadow camera sees only a few metres: culling for it would leave the view nearly empty.
  const sun = new DirectionalLight(0xffffff, 2);
  sun.position.set(10, 50, 10);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -5;
  sun.shadow.camera.right = sun.shadow.camera.top = 5;
  const scene = new Scene().add(new AmbientLight(0xffffff, 1.2), sun, roads);
  camera.position.set(30, 45, -60);
  camera.lookAt(0, 0, 0);
  const drawn = () => drawnPixels(gpu, scene, camera, () => loading);
  const without = await drawn();
  sun.castShadow = true;
  gpu.renderer.shadowMap.enabled = true;
  try {
    expect(await drawn()).toBeGreaterThan(without * 0.95);
  } finally {
    gpu.renderer.shadowMap.enabled = false;
  }
  roads.dispose();
});

it("refuses to be cloned with its scene, saying what to do instead", () => {
  const roads = new Roads(bakeIndex(town()), { terrain });
  expect(() => new Scene().add(roads).clone()).toThrow(/make another from the same RoadIndex/);
  roads.dispose();
});

it("draws no more of the screen at a lower quality, only less detail", async () => {
  const manager = new LoadingManager();
  let loading = false;
  manager.onStart = () => (loading = true);
  manager.onLoad = () => (loading = false);
  const roads = new Roads(bakeIndex(town()), { terrain, manager });
  const scene = new Scene().add(new AmbientLight(0xffffff, 1.2), roads);
  // From afar, where ways draw as ribbons at least a pixel or two wide.
  camera.position.set(-3000, 3000, 4000);
  camera.lookAt(0, 0, 0);
  const covered = (quality: number) => {
    Roads.quality = quality;
    return drawnPixels(gpu, scene, camera, () => loading);
  };
  try {
    const full = await covered(1);
    expect(full).toBeGreaterThan(0);
    expect(await covered(0.35)).toBeLessThanOrEqual(full);
  } finally {
    Roads.quality = 1;
    roads.dispose();
  }
});

it("stops on a device offering only WebGPU's compatibility mode, reporting why outside the render", async () => {
  const manager = new LoadingManager();
  const reported: string[] = [];
  manager.onError = (name) => reported.push(name);
  const roads = new Roads(bakeIndex(town()), { terrain, manager });
  const scene = new Scene().add(roads);
  const backend: unknown = gpu.renderer.backend;
  const thrown: unknown[] = [];
  const queued = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
    try {
      task();
    } catch (error) {
      thrown.push(error);
    }
  });
  // As three's backend says on such a device.
  Reflect.set(Object(backend), "compatibilityMode", true);
  try {
    gpu.renderer.render(scene, camera);
  } finally {
    Reflect.set(Object(backend), "compatibilityMode", false);
    queued.mockRestore();
  }
  expect(roads.error?.message).toMatch(/compatibility mode/);
  expect(thrown).toEqual([roads.error]);
  expect(reported).toHaveLength(1);
  expect([...roads.repeats.values()].every((repeat) => !repeat.visible)).toBe(true);
  roads.dispose();
});

it("draws an extrusion only between its stations", async () => {
  // A 3 m wall, 1 m thick, from 100 m along a 300 m way to 100 m before its end, seen from above its side, close enough for the leaves
  // that carry extrusions, with nothing else drawn.
  const wall: Extrusion = { outline: [[-0.5, 0], [-0.5, 3], [0.5, 3], [0.5, 0]], boundary: 0.5, from: 100, to: -100, color: 0xffffff };
  const network: RoadNetwork = {
    junctions: [
      { id: "a", at: [0, 0] },
      { id: "b", at: [300, 0] },
    ],
    ways: [{ from: "a", to: "b", section: { strips: [{ kind: "verge", width: 4 }], extrusions: [wall] } }],
  };
  const manager = new LoadingManager();
  let loading = false;
  manager.onStart = () => (loading = true);
  manager.onLoad = () => (loading = false);
  const roads = new Roads(bakeIndex(network), { manager });
  roads.materials.surface.visible = roads.materials.flank.visible = false;
  const scene = new Scene().add(new AmbientLight(0xffffff, 2), roads);
  camera.position.set(150, 25, -80);
  camera.lookAt(150, 0, 0);
  camera.updateMatrixWorld();
  expect(await drawnPixels(gpu, scene, camera, () => loading)).toBeGreaterThan(0);
  const pixels = await gpu.canvas.readPixels();
  // Anything in the column of the screen at a station: its wall inside its ends, nothing outside them.
  const drawnAt = (station: number) => {
    const column = Math.round(((new Vector3(station, 1.5, 0).project(camera).x + 1) / 2) * width);
    return Array.from({ length: height }, (_, row) => pixels[(row * width + column) * 4 + 3] ?? 0).some((alpha) => alpha > 0);
  };
  expect([92, 97, 103, 150, 197, 203, 208].map(drawnAt)).toEqual([false, false, true, true, true, false, false]);
  roads.dispose();
});
