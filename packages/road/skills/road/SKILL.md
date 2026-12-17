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

## Sections and markings

`street`, `motorway`, `ramp` and `track` return fresh sections of German roads and railways; change them, or write your own. Lanes get the end markings a junction asks for: stop lines, yield lines and arrows only on lanes driving towards that end, zebra crossings across every lane. Markings sit on strip boundaries, so a strip that tapers out brings its neighbours' markings together, and dashes run along the station, never restarting at tiles. `markings` holds the German styles; a marking of your own is a plain object.

To mirror an extrusion's outline, as for a kerb on the other side, negate its x and reverse its points, so that its faces still face out. Repeats of one name share one set of instances across every section that names it.

## Give the terrain

A `Terrain` is one height function written twice; both must agree, since the GPU lays ways and flanks with the TSL one and queries answer with the JS one. Keep it fixed while a `Roads` draws it: junctions and repeats are placed once, as their tiles arrive. Ways lie 15 cm above it, a canted way raised so that its low edge does, and flanks reach below it, which hides the difference to a terrain mesh that approximates the function, as long as the mesh never rises above it: sink a coarse distant mesh a little with distance. For [@drawcall/terrain](https://github.com/drawcall-ai/terrain/blob/main/packages/terrain/skills/terrain/SKILL.md), read a height grid of the region with its `heights` and sample the same grid in both functions. The TSL one runs in compute passes too: give it the grid as a texture, read with `textureLoad` or at level 0, never as a storage buffer, which those passes have no binding left for.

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

Vary a repeat at random with `jitter` and `chance`: rows of trees, a few askew and some missing, or cars parked along a kerb, about half the spaces taken. Each instance draws its variation from its way, its repeat and its place along the way, so it stands in the same spot whenever its tile loads, but changes when the way's id or its section's repeats change. `from` and `to` keep a repeat to stations of a way, such as clear of the crossings at its ends; negative ones count back from its end. Several repeats of one name, such as cars of different `color`, share one set of instances and one Lod:

```ts
const tree: Repeat = {
  name: "tree", spacing: 14, boundary: 0.5, extent: 7, from: 35, to: -35,
  jitter: { along: 2, across: 0.3, turn: Math.PI, scale: [0.75, 1.25] },
  chance: 0.8,
};
const avenue = street({ lanes: 2 });
const section = { ...avenue, repeats: [...(avenue.repeats ?? []), tree] };
```

`extent` is the object's radius at scale 1: the clusters grow it by the largest scale, and their `minScale` and `maxScale` tell a Lod how large instances can be. Jitter along a way stays under half the spacing.

Stand repeats within their section's strips, as the presets' posts, masts and sleepers do: beyond them, nothing is under them on an embankment or a bridge. Model each object standing at its origin, its front along -z and its +x to the way's right; an arm reaching over the way from the right side extends along -x. An `InstancedMesh` with `count` set to `repeat.count` and `frustumCulled` off draws every instance, cleared instances at scale 0; prefer a Lod, which culls by cluster and draws only live instances.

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
