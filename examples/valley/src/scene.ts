import { Color, DirectionalLight, Fog, HemisphereLight, LoadingManager, Scene, type Camera } from "three/webgpu";
import { CachedRoadLoader, Roads } from "@drawcall/road";
import { terrain } from "./terrain.ts";
import { ground } from "./ground.ts";
import { drawRepeats } from "./props.ts";

// The valley's scene, without a page: the page draws it on its canvas, the screenshot script in Node, both through Vite,
// whose cache plugin bakes the network once.

const SKY = new Color(0xb9cbd9);

export async function valleyScene() {
  const index = await new CachedRoadLoader().loadAsync({
    source: async () => (await import("./network.ts")).valley(),
  });
  const scene = new Scene();
  scene.background = SKY;
  scene.fog = new Fog(SKY, 3000, 26000);
  scene.add(new HemisphereLight(0xe6efff, 0x4c5240, 1.4));
  const sun = new DirectionalLight(0xfff2df, 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -120, right: 120, top: 120, bottom: -120, near: 1, far: 1200 });
  sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target);
  // Everything that streams holds an item here while the view misses what it needs.
  const manager = new LoadingManager();
  const roads = new Roads(index, { terrain, manager });
  drawRepeats(roads, manager);
  const land = ground();
  scene.add(land, roads);
  return {
    scene,
    roads,
    manager,
    /** Keep the ground and the sun's shadows around `camera`. */
    follow(camera: Camera) {
      land.follow(camera);
      const { x, z } = camera.position;
      const y = terrain.height(x, z);
      sun.target.position.set(x, y, z);
      sun.position.set(x + 300, y + 600, z + 200);
    },
  };
}

/** Places to look from: a position and a target, x and z, each with a height above the ground. */
export const views = [
  { name: "street", from: [-38, 9, -342], to: [0, 0, -300] },
  { name: "roundabout", from: [70, 50, 80], to: [0, 0, 0] },
  { name: "parking", from: [165, 5, -292], to: [290, 0, -300] },
  { name: "barrier", from: [300, 1.8, 1294], to: [200, 0.6, 1299.5] },
  { name: "ramp", from: [95, 2.2, 1120], to: [215, 0.5, 1262] },
  { name: "gore", from: [330, 12, 1250], to: [420, 0, 1282] },
  { name: "exit", from: [700, 26, 1262], to: [540, 0, 1282] },
  { name: "railway", from: [1064, 13, -770], to: [1112, 0, -672] },
  { name: "bridge", from: [1040, 4, 72], to: [1100, 6, 10] },
  { name: "valley", from: [-2600, 3200, 4600], to: [300, 0, 200] },
] as const satisfies readonly { name: string; from: readonly [number, number, number]; to: readonly [number, number, number] }[];

export type View = (typeof views)[number];

/** Where `view` looks from and to, heights above the ground made absolute. */
export function placeOf({ from, to }: View): { from: [number, number, number]; to: [number, number, number] } {
  const at = ([x, y, z]: readonly [number, number, number]): [number, number, number] => [x, terrain.height(x, z) + y, z];
  return { from: at(from), to: at(to) };
}
