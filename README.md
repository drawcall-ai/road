# @drawcall/road

Roads and railways for Three.js, generated and drawn by the GPU: describe a network of junctions and ways, bake it once into streamed tiles, and draw it from street level to a whole region, phones first. A railway is one more kind of road.

Requires Three.js `WebGPURenderer` (`three/webgpu`) on a device with full WebGPU.

```sh
npm install @drawcall/road @drawcall/cache three
```

Describe the network as plain data in a module of its own:

```ts
// city.ts
import { street, type RoadNetwork } from "@drawcall/road";

export const city = (): RoadNetwork => ({
  junctions: [
    { id: "a", at: [0, 0] },
    { id: "b", at: [300, 0] },
  ],
  ways: [{ from: "a", to: "b", via: [{ at: [150, 40], radius: 200 }], section: street() }],
});
```

Bake it with `CachedRoadLoader` and add a `Roads` to the scene. The renderer updates it with each camera, as it does three's `LOD`: it streams the tiles the view needs and draws everything with a few indirect draws.

```ts
import { CachedRoadLoader, Roads } from "@drawcall/road";

const index = await new CachedRoadLoader().loadAsync({
  source: async () => (await import("./city.ts")).city(),
});
scene.add(new Roads(index, { terrain }));
```

Add the [@drawcall/cache](https://github.com/drawcall-ai/cache) Vite plugin to the app: it bakes the network in Node during development and `vite build`, and pages load the tiles it saved. Ways follow a terrain given as one height function written twice, in JS and in TSL, and draw their own embankments, cuttings and bridge decks down to it. Lamp posts, sleepers and other objects repeated along ways come out as GPU instance buffers that three's `InstancedMesh` and [@drawcall/lod](https://github.com/drawcall-ai/lod) draw.

The [road skill](https://github.com/drawcall-ai/road/blob/main/packages/road/skills/road/SKILL.md) covers authoring networks, junctions, sections and markings, terrain, repeats, materials and complete frames. It also ships with the package at `skills/road/SKILL.md`.

The [valley example](https://github.com/drawcall-ai/road/tree/main/examples/valley), [live here](https://drawcall-ai.github.io/road/), draws a town of tree-lined avenues and side streets with parked cars, a motorway with guard rails, an exit and an entry, and an electrified railway under a road bridge over rolling hills, its repeats drawn by @drawcall/lod.
