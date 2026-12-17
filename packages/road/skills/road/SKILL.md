---
name: road
description: Use @drawcall/road to author, bake, stream and draw road and rail networks in three.js WebGPURenderer scenes - streets, motorways with exits and entries, roundabouts, railways with turnouts, bridges, markings, and objects repeated along ways (lamp posts, sleepers, masts) drawn through @drawcall/lod or InstancedMesh. Covers networks from small towns to regions viewed from street level to high above, terrain to lay them on, custom sections and markings, materials, and capturing complete frames. Not for WebGLRenderer, networks that change while the app runs, or carving terrain under roads.
---

# Roads and railways with @drawcall/road

## Start with a network module

Describe the network as plain data returned by a function in a module of its own: junctions with positions, ways from junction to junction through via points, each way carrying a section. Bake it with `CachedRoadLoader`, passing that function inline, and draw it with a `Roads`:

```ts
import { CachedRoadLoader, Roads } from "@drawcall/road";

const index = await new CachedRoadLoader().loadAsync({
  source: async () => (await import("./city.ts")).city(),
});
const roads = new Roads(index, { terrain });
scene.add(roads);
```

Follow the [cache skill](https://github.com/drawcall-ai/cache/blob/main/packages/cache/skills/cache/SKILL.md) to add its plugin: it finds this load in the app's modules and bakes the network in Node during development and `vite build`; pages stream the tiles it saved, and a missing tile fails its load. The source runs in Node, at bake time only, and must not read the DOM or fetch: import the data it needs, such as a JSON file, so that changing it bakes again. It may generate the network procedurally, but deterministically, since the bake is keyed by its code, not its output. Deploy the warmed `_cache` directory with the page. The load works only in modules Vite transforms with that plugin: build a Node script that renders roads with `vite build --ssr`, and its load bakes on a miss and saves to the same cache, as the [valley example's shots](https://github.com/drawcall-ai/road/blob/main/examples/valley/scripts/shots.ts) do.

`Roads` needs a `WebGPURenderer` on a device with full WebGPU: on WebGPU's compatibility mode or the WebGL2 fallback it draws nothing, reports why as `roads.error` and on its loading manager, and throws it outside the render.

## Lay out ways

A way runs straight between via points and turns at those with a `radius`. Neighbouring turns must fit on the straight between their via points; a turn too wide for its legs throws, naming the via point. Coordinates may span a hundred kilometres: `Roads` draws relative to the camera. A way is at most 30 km long; split a longer one at a junction, where two ways meeting head on just continue.

A way follows the terrain until given heights, at its junctions or via points, and between a point with a height and one without it blends from one to the other along the whole leg. Keep a height local by placing via points without heights on either side of it, a few hundred metres away for a bridge. Where a way lies more than 4 m above the ground it draws a bridge deck's edge and underside; lower down it draws an embankment, or a cutting where it lies below the ground.

Ways cross only at junctions or on different levels: two ways crossing on the ground without a junction overlap and flicker. Give one of them heights to bridge the other.

## Choose junctions

The ways near a junction blend onto one surface, so they meet without steps: a plane tilted through the ground around an intersection or roundabout, the ground itself along a ramp or turnout, or a level plane at the junction's `y`. On rough ground, where the ground under an intersection rises above its tilted plane, give it a `y`.

- An intersection cuts its ways back around a plate with rounded corners, joining at most six ways. Junctions closer together than their plates and rings reach throw: move them apart.
- A roundabout lays a ring around a kerbed island and cuts its ways back to it; with a single way, it is a turning circle.
- A `ramp` joins exactly three ways: two through ways and a branch leaving or joining one of them. The branch continues the outermost strip of the through way opposite it, so give that way an extra lane ending at the junction for an exit, or starting there for an entry: `motorway({ extra: { from: [-320, -260] } })` widens one in, starting 320 m before its end. A hatched gore opens between the branch and the through way alongside it, which must have nothing outside its lanes until the gore has ended: `motorway({ shoulder: { from: [160, 220] } })` starts its hard shoulder after it. Lay the branch's first via point well off the through way, on the side it leaves to, and give it a `ramp({ side })` for that side. The junction's `branchRadius` sets the curve the branch leaves or joins with.
- A `turnout` does the same for tracks: the branch continues the outermost track on its side from its middle.

A junction is a point, so complex interchanges are built from these: ramps, ways with heights for their bridges, loops with tight radii.

## Author sections

`street`, `motorway`, `ramp` and `track` return fresh sections of German roads and railways. A section is plain data that bakes with the network: change a preset by spreading it into a new object, since its arrays are read-only, or write your own.

Everything in a section is placed in one frame. Across the way, strips lie side by side from left to right, looking along the way; boundary 0 is the left edge, `strips.length` the right edge, and a fraction lies within a strip. Markings sit on boundaries; extrusions and repeats sit on a boundary and an `offset` in metres to its right. Along the way, stations count from the way's start, and negative ones back from its end, which is how to place anything near an end without knowing the way's length. A strip may start, end or taper; extrusions and repeats do not follow it on their own: give them the strip's `from` and `to`, and they lie where it is whole, as the motorway's right guard rail follows a hard shoulder that starts past a gore.

```ts
import { street, type Extrusion, type Repeat, type Section } from "@drawcall/road";

const base = street({ lanes: 2 });
const edge = base.strips.length;
// A noise wall at the back of the right sidewalk, facing the road, from 50 m to 40 m before the way's end.
const wall: Extrusion = { outline: [[-0.25, 0], [-0.25, 2.5], [0, 2.5]], boundary: edge, from: 50, to: -40, color: 0x8a8f86 };
// Trees halfway across the left sidewalk, clear of the crossings at both ends, each a little off its place, and some missing.
const trees: Repeat = { name: "tree", spacing: 14, boundary: 0.5, extent: 7, from: 35, to: -35, jitter: { along: 2, turn: Math.PI, scale: [0.8, 1.2] }, chance: 0.8 };
const avenue: Section = { ...base, extrusions: [...(base.extrusions ?? []), wall], repeats: [...(base.repeats ?? []), trees] };
```

Keep what a section places within its strips: on an embankment or a bridge nothing lies beyond them, so a post or a beam outside floats. On a way a ramp branches from, put an edge barrier just inside its outermost strip rather than adding a verge beyond it, since the branch continues that outermost strip.

An outline's faces face to the left of the direction its points run, so the wall above, facing the road on its left, runs up its inner face; mirror an outline for the other side by negating x and reversing its points. An extrusion lowers into the road over its last 2 m at either end, as a guard rail's ends do, and at plates and rings, as kerbs do. Without an environment map, a metalness near 1 renders nearly black: keep steel's low unless the scene gives it something to reflect.

Each repeat name is one set of instances the app draws with an object of its own, so several repeats of one name, such as parked cars of different `color`s, share one Lod. `jitter` and `chance` vary each instance from its way's id, its repeat's index in the section and its place along the way: it stands in the same spot whenever its tile loads, and moves when those change.

Lanes get the end markings a junction asks for: stop lines, yield lines and arrows only on lanes driving towards that end, zebra crossings across every lane. A strip that tapers out brings its neighbours' markings together, and dashes run along the station, never restarting at tiles. `markings` holds the German styles; a marking of your own is a plain object.

## Give the terrain

A `Terrain` is one height function written twice; both must agree, since the GPU lays ways and flanks with the TSL one and queries answer with the JS one. Keep it fixed while a `Roads` draws it: junctions and repeats are placed once, as their tiles arrive. Ways lie 15 cm above it where they come closest to it, at their curve or an edge, and flanks reach below it, which hides the difference to a terrain mesh that approximates the function, as long as the mesh never rises above it: sink a coarse distant mesh a little with distance. For [@drawcall/terrain](https://github.com/drawcall-ai/terrain/blob/main/packages/terrain/skills/terrain/SKILL.md), read a height grid of the region with its `heights` and sample the same grid in both functions. The TSL one runs in compute passes too: give it the grid as a texture, read with `textureLoad` or at level 0, never as a storage buffer, which those passes have no binding left for.

## Draw repeats

`roads.repeats` holds the instances of each repeat name, placed by the GPU as the finest tiles around the camera arrive and cleared as they leave, in the shape three's `InstancedMesh` and @drawcall/lod's `Lod` take. Nothing comes back to the CPU. A repeat moves to stay near the camera, so add what draws it as its child, and tell a Lod when its clusters change:

```ts
import { Group } from "three/webgpu";
import { Lod } from "@drawcall/lod";

for (const repeat of roads.repeats.values()) {
  const lod = new Lod([{ object: models[repeat.name] }, { object: new Group(), maxPixels: 3 }], repeat.count);
  lod.instanceMatrix = repeat.instanceMatrix;
  lod.instanceColor = repeat.instanceColor;
  lod.clusters = repeat.clusters;
  repeat.addEventListener("clusterschange", () => (lod.clustersNeedUpdate = true));
  repeat.add(lod);
}
```

The finest tiles, and with them repeats, gores and extrusions, load within about as many metres of the camera as the canvas is CSS pixels tall, at `Roads.quality` 1 and a 55° field of view, where an 8 m mast spans some 8 pixels: draw objects at that size, as a Lod's coarsest level does, rather than expect them farther out.

Model each object standing at its origin, its front along -z and its +x to the way's right; an arm reaching over the way from the right side extends along -x. An `InstancedMesh` with `count` set to `repeat.count` and `frustumCulled` off draws every instance, cleared instances at scale 0; prefer a Lod, which culls by cluster and draws only live instances.

## Materials

Add to `roads.materials` before the first render, since their pipelines compile once and never change as tiles stream. `roads.surfaceNodes` gives the surface's station, offset, kind and paint coverage for that; wet asphalt darkens, paint less so:

```ts
import { mix } from "three/tsl";

const { surface } = roads.materials;
if (surface.colorNode) surface.colorNode = surface.colorNode.mul(mix(0.7, 1, roads.surfaceNodes.marking));
```

Shadow maps draw what the camera's view drew. Any other render nested in the scene's render, such as a reflector's, culls the `Roads` for its own camera, and the outer view then draws that: take the `Roads` itself, not its meshes, off the nested camera's layers, and its meshes draw what the outer view culled.

## Stream, steer quality, and capture complete frames

Tiles load as the view needs them, finer where their error would show, while coarser ones draw, paced for a phone. A tile that fails to load leaves its coarser parent drawing, is fetched again after a while, longer each time, and is reported as `roads.error` until it loads, or until no view wants it when its wait ends.

Lower `Roads.quality` together with `Lod.quality` as frame times grow, and raise them as they shrink.

To capture a complete frame, give the `Roads` a `manager` of its own, shared with the Lods drawing its repeats: each holds an item while its view lacks what it needs. Render, wait a frame, and repeat while the manager is loading, compiling with `renderer.compileAsync(scene, camera)` between renders; capture after a quiet frame. The first render only introduces the renderer, so render before trusting a quiet manager.

## Query positions

`align(network)` lays out a network on the CPU, as the finest tiles draw it: each way's `Alignment` samples its surface at a station and offset, with the frame to place vehicles, trains or signs by, and its strip boundaries give lane centres. It needs the network itself, which the cached load keeps out of pages: import the network module where a page queries, and it ships with the page and is laid out there whole.
