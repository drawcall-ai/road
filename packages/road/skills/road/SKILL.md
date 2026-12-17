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

Follow the [cache skill](https://github.com/drawcall-ai/cache/blob/main/packages/cache/skills/cache/SKILL.md) to add its plugin: it finds this load in the app's modules and bakes the network in Node during development and `vite build`; pages load the index and stream the tiles it saved, and a missing tile fails its load. The source runs in Node, at bake time only, and must not read the DOM or fetch: import data it needs, such as a JSON file, so that changing it bakes again. It may generate the network procedurally, but deterministically: the bake is keyed by its code, not its output. Deploy the warmed `_cache` directory with the page.

`bakeRoads(network)` bakes in the current process without a cache, for tools, tests and scripts that render in Node.

`Roads` draws with the first `WebGPURenderer` that renders it, on WebGPU only and on a device with full WebGPU: its shaders read storage buffers while placing vertices, which WebGPU's compatibility mode lacks, and it throws a clear error there and on the WebGL2 fallback.

## Lay out ways

Coordinates are local metres, x east and z south as in three.js; `Roads` draws relative to the camera, so a network can span a hundred kilometres. A way's station runs from 0 at its first junction along its curve. Between via points a way runs straight; at a via point with a `radius` it turns on an arc, entered and left through clothoids of length `spiral`. Neighbouring turns must fit on the straight between their via points: a turn too wide for its legs throws, naming the via point. A via point without a radius bends the way sharply, which suits nothing a vehicle drives.

A way follows the terrain until given heights: a junction's `y` or a via point's `y` holds the way at that height there, and between a point with a height and one without, the way blends from one to the other along the whole leg. Keep a height local by placing via points without heights on either side of it, a few hundred metres away for a bridge. Where a way lies more than 4 m above the ground it draws a bridge deck's edge and underside; lower down it draws an embankment, or a cutting where it lies below the ground.

Ways cross only at junctions or on different levels: two ways crossing on the ground without a junction overlap and flicker. Give one of them heights to bridge the other.

## Choose junctions

Every way ends at junctions, and every junction lies on a plane, the terrain's around it or level at its `y`; the ways near it blend onto that plane, so they meet without steps.

- An intersection cuts its ways back and joins them with a plate whose rim rounds each corner. Two ways meeting head on just continue, so a long way can be split into several. `control` paints stop lines and arrows (`signals`) or yield teeth on the narrower ways (`priority`, the default where widths differ); `crossings` adds zebras.
- A roundabout draws a ring of its `radius` around a kerbed island and cuts its ways back to the ring, whose entries yield.
- A `ramp` joins exactly three ways: two through ways and a branch leaving or joining one of them tangentially. The branch continues the outermost strip of the through way opposite it, on its side, so give that way an extra lane ending at the junction for an exit, or starting there for an entry: `motorway({ extra: { from: [-320, -260] } })` widens one in over its last 320 m. A hatched gore opens between the branch and the through way alongside it, which must have nothing outside its lanes until the gore has ended: `motorway({ shoulder: { from: [160, 220] } })` starts its hard shoulder after it. Lay the branch's first via point well off the through way, on the side it leaves to, and use `ramp({ side })` matching that side.
- A `turnout` is the same for tracks: the branch continues the outermost track on its side from its middle.

A junction is a point, so complex interchanges are built from these: ramps, ways with heights for their bridges, loops with tight radii.

## Sections and markings

`street`, `motorway`, `ramp` and `track` return fresh sections of German roads and railways; change them, or write sections of your own. A section's strips lie side by side from the left, looking along the way; `reference` says where the way's curve runs across them, as a boundary index that may be fractional. Strip kinds set the surface and whether a strip is raised behind a kerb; lanes get the end markings, painted only on lanes driving towards that end.

Markings belong to boundaries, `strips.length + 1` of them from the left edge, each a list of painted lines, solid or dashed; dashes are laid along the station, so they never restart at tiles or segments. `markings` holds the German styles; a marking of your own is a plain object.

A strip present along part of a way gets `from` and `to`: a station for an abrupt start or end, a pair for a taper, negative stations counting back from the way's end. Its neighbours close the gap as it narrows, and their markings meet.

Extrusions sweep an outline along a boundary: heights count from the way's surface below any raise, and each face faces to the left of the direction its points run in, so mirror an outline by reversing its points. Repeats place objects at stations `phase + k * spacing` from the way's start, standing upright or, as sleepers do, following the surface; repeats of one name share one set of instances across sections.

## Give the terrain

A `Terrain` is one height function written twice, `height` in JS and `heightNode` in TSL; both must agree, since the GPU lays ways and flanks with the TSL one and queries answer with the JS one. Ways lie 15 cm above it and flanks reach below it, which hides the difference to a terrain mesh that approximates the function, as long as the mesh never rises above it: sink a coarse distant mesh a little with distance. For [@drawcall/terrain](https://github.com/drawcall-ai/terrain/blob/main/packages/terrain/skills/terrain/SKILL.md), read a height grid of the region with its `heights` and sample the same grid in both functions. Without a terrain, the ground is level at 0.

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

Model each object standing at its origin, its front along -z and its +x to the way's right; an arm reaching over the way from the right side extends along -x. An `InstancedMesh` with `count` set to `repeat.count` draws every instance, culling nothing: cleared instances have zero scale. Prefer a Lod, which culls by cluster and draws only live instances.

## Materials

`roads.materials` holds the node materials of the surfaces, flanks and extrusions, and `roads.nodes` the surface's station, offset, strip kind and paint coverage. Add to their nodes before the first render, since their pipelines compile once and never change as tiles stream; for example, darken wet asphalt but not paint with `material.colorNode = material.colorNode.mul(mix(0.7, 1, roads.nodes.marking))`. Surfaces receive shadows and extrusions cast them; shadow maps draw what the camera's view drew.

## Stream, steer quality, and capture complete frames

Tiles load as the camera's view needs them, finer where their error would show, while coarser ones draw; fetches and uploads are paced for a phone. A tile that fails to load leaves its coarser parent drawing and is reported as `roads.error`.

`Roads.quality` scales every on-screen size it measures, as `Lod.quality` does: lower both together as frame times grow, and raise them again as they shrink.

To capture a complete frame, give the `Roads` a `manager` of its own, shared with the Lods drawing its repeats: each holds an item while its view lacks what it needs. Render, wait a frame, and repeat while the manager is loading, compiling with `renderer.compileAsync(scene, camera)` between renders; capture after a quiet frame. The first render only introduces the renderer, so render before trusting a quiet manager.

## Query positions

`align(network)` lays out a network on the CPU, as the finest tiles draw it, and maps each way's id to its `Alignment`: `sample(station, offset, terrain)` gives a point on the surface with its tangent, normal and right, to place vehicles, trains or signs along ways. Its strip boundaries at a station give lane centres.
