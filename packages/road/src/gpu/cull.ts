import { atomicAdd, atomicLoad, atomicStore, dot, float, Fn, If, instanceIndex, Loop, max, min, select, sqrt, storage, uint, vec3 } from "three/tsl";
import type { ComputeNode, Node } from "three/webgpu";
import { GORE, JUNCTION, SEGMENT, sectionParts } from "../layout.js";
import { DRAWS, MAX_TILES, drawIndex, type Buffers } from "./buffers.js";
import { ground, junctionOf, lagrange, segmentOf, tileOf, wayOf } from "./spec.js";
import { CLEARANCE } from "../terrain.js";

// Each frame, for the camera: which segments, junctions and gores draw, how finely, and as what. One invocation per
// pool record sorts it into the lists of the indirect draws, all by the same rules: inside the frustum, and at least
// its minimum width on screen. A second pass hands the counts to the draws.

/** On-screen width below which a segment draws as one ribbon of its whole section, without markings. */
export const MERGE_PIXELS = 24;
/** Narrowest a merged ribbon draws, so that thin far roads never break up. */
export const RIBBON_PIXELS = 1.6;
/** How far, in pixels, a tessellated curve may stray from its Bézier. */
const TOLERANCE_PIXELS = 0.5;
/** Width on screen below which flanks are left out. */
const FLANK_PIXELS = 3;
/** Size on screen below which an extrusion is left out. */
const EXTRUSION_PIXELS = 0.5;

/** Strip index in a strips list entry that stands for the merged ribbon. */
export const MERGED = 16;

export function cullPass(buffers: Buffers): ComputeNode {
  const reads = buffers.writes;
  const lists = storage(buffers.lists, "uint", 0).setName("roadLists");
  const counts = storage(buffers.counts, "uint", 0).setName("roadCounts").toAtomic();
  const { camera, pixels, ortho, planes } = buffers.uniforms;
  const segmentCount = buffers.segments.capacity;
  const junctionCount = buffers.junctions.capacity;
  const goreCount = buffers.gores.capacity;

  /** Reserve `n` entries of `draw`'s list, returning the first; entries past its capacity are dropped. */
  const reserve = (draw: Node<"uint">, n: Node<"uint"> | number) => atomicAdd(counts.element(draw), typeof n === "number" ? uint(n) : n).toVar();
  const put = (draw: Node<"uint">, at: Node<"uint">, entry: Node<"uint">) => {
    If(at.lessThan(capacityOf(buffers, draw)), () => {
      lists.element(startOf(buffers, draw).add(at)).assign(entry);
    });
  };
  /** Pixels per metre at a sphere's nearest point; 0 when it lies wholly outside the frustum. */
  const onScreen = (centre: Node<"vec3">, radius: Node<"float">) => {
    const [first, ...rest] = planes;
    if (!first) throw new Error("cull: no frustum planes");
    const inside = dot(first.xyz, centre).add(first.w).greaterThanEqual(radius.negate()).toVar();
    for (const plane of rest) inside.assign(inside.and(dot(plane.xyz, centre).add(plane.w).greaterThanEqual(radius.negate())));
    const distance = max(centre.length().sub(radius), 0.5);
    return select(inside, select(ortho.greaterThan(0.5), pixels, pixels.div(distance)), float(0));
  };

  return Fn(() => {
    const i = instanceIndex.toVar();
    If(i.lessThan(uint(segmentCount)), () => {
      const tileSlot = uint(reads.segments.element(i.mul(SEGMENT.size).add(SEGMENT.weight)).w);
      If(tileSlot.lessThan(uint(MAX_TILES)), () => {
        const segment = segmentOf(reads, i);
        If(segment.tile.drawn.greaterThan(0.5), () => {
          const way = wayOf(reads, segment.way, segment.tile);
          const [p0, p1, p2, p3] = segment.points;
          const middle = p0.add(p1).add(p2).add(p3).mul(0.25).toVar();
          const radius = max(max(p0.sub(middle).length(), p1.sub(middle).length()), max(p2.sub(middle).length(), p3.sub(middle).length()))
            .add(way.width.mul(0.5))
            .add(12);
          const height = lagrange(segment.height, float(0.5))
            .mul(lagrange(segment.weight, float(0.5)))
            .add(
              ground(reads, middle)
                .add(CLEARANCE)
                .mul(float(1).sub(lagrange(segment.weight, float(0.5)))),
            );
          const ppm = onScreen(vec3(middle.x, height.sub(camera.y), middle.y), radius).toVar();
          const wide = way.width.mul(ppm).toVar();
          If(wide.greaterThanEqual(way.minPixels).and(ppm.greaterThan(0)), () => {
            const merged = wide.lessThan(MERGE_PIXELS).toVar();
            const bend = max(p1.sub(p0.mul(2).add(p3).div(3)).length(), p2.sub(p0.add(p3.mul(2)).div(3)).length());
            const n = sqrt(bend.mul(0.75).mul(ppm).div(TOLERANCE_PIXELS)).toVar();
            If(segment.taper.greaterThan(0.5).and(merged.not()), () => void n.assign(max(n, min(segment.length.mul(ppm).div(30), segment.length.div(2.5)))));
            const followsTerrain = min(min(segment.weight.x, segment.weight.y), segment.weight.z).lessThan(1);
            If(followsTerrain, () => void n.assign(max(n, segment.length.mul(min(0.25, ppm.div(16))))));
            const bucket = select(n.lessThanEqual(2), uint(0), select(n.lessThanEqual(8), uint(1), uint(2))).toVar();
            const strips = uint(drawIndex("strips0")).add(bucket);
            If(merged, () => {
              put(strips, reserve(strips, 1), i.mul(32).add(MERGED));
            }).Else(() => {
              const present = uint(0).toVar();
              const eachStrip = (body: (bit: Node<"uint">) => void) =>
                Loop({ start: uint(0), end: uint(16), type: "uint", condition: "<" }, ({ i: bit }) => {
                  If(segment.mask.shiftRight(bit).bitAnd(1).equal(1), () => body(bit));
                });
              eachStrip(() => void present.addAssign(1));
              const first = reserve(strips, present);
              const k = uint(0).toVar();
              eachStrip((bit) => {
                put(strips, first.add(k), i.mul(32).add(bit));
                k.addAssign(1);
              });
              const head = reads.sections.element(way.section).toVar();
              const extrusions = uint(head.z).toVar();
              const at = way.section.add(sectionParts(0, 0).markings).add(uint(head.x).mul(2)).add(uint(head.x).add(4).div(4)).toVar();
              const shown = uint(0).toVar();
              Loop({ start: uint(0), end: extrusions, type: "uint", condition: "<" }, ({ i: e }) => {
                If(
                  reads.sections
                    .element(at.add(e.mul(2)).add(1))
                    .w.mul(ppm)
                    .greaterThanEqual(EXTRUSION_PIXELS),
                  () => void shown.addAssign(1),
                );
              });
              const kind = uint(drawIndex("extrusions0")).add(bucket);
              const start = reserve(kind, shown);
              const j = uint(0).toVar();
              Loop({ start: uint(0), end: extrusions, type: "uint", condition: "<" }, ({ i: e }) => {
                If(
                  reads.sections
                    .element(at.add(e.mul(2)).add(1))
                    .w.mul(ppm)
                    .greaterThanEqual(EXTRUSION_PIXELS),
                  () => {
                    put(kind, start.add(j), i.mul(8).add(e));
                    j.addAssign(1);
                  },
                );
              });
            });
            If(wide.greaterThanEqual(FLANK_PIXELS).and(way.ring.lessThan(0.5)), () => {
              const flanks = uint(drawIndex("flanks0")).add(bucket);
              const first = reserve(flanks, 2);
              put(flanks, first, i.mul(2));
              put(flanks, first.add(1), i.mul(2).add(1));
            });
          });
        });
      });
    })
      .ElseIf(i.lessThan(uint(segmentCount + junctionCount)), () => {
        const j = i.sub(uint(segmentCount)).toVar();
        const tileSlot = uint(reads.junctions.element(j.mul(JUNCTION.size).add(JUNCTION.head)).w);
        If(tileSlot.lessThan(uint(MAX_TILES)), () => {
          const junction = junctionOf(reads, j);
          If(junction.tile.drawn.greaterThan(0.5).and(junction.arms.greaterThan(0)), () => {
            const ppm = onScreen(
              vec3(junction.centre.x, junction.plane.x.sub(camera.y), junction.centre.y),
              junction.reach.add(junction.width.mul(0.5)).add(5),
            );
            If(junction.width.mul(ppm).greaterThanEqual(junction.minPixels).and(ppm.greaterThan(0)), () => {
              const plates = uint(drawIndex("plates"));
              put(plates, reserve(plates, 1), j);
              If(junction.width.mul(ppm).greaterThanEqual(FLANK_PIXELS), () => {
                const skirts = uint(drawIndex("skirts"));
                put(skirts, reserve(skirts, 1), j);
              });
            });
          });
        });
      })
      .ElseIf(i.lessThan(uint(segmentCount + junctionCount + goreCount)), () => {
        const g = i.sub(uint(segmentCount + junctionCount)).toVar();
        const head = reads.gores.element(g.mul(GORE.size).add(GORE.head)).toVar();
        const tileSlot = uint(head.z);
        If(tileSlot.lessThan(uint(MAX_TILES)), () => {
          const tile = tileOf(reads, tileSlot);
          const junction = junctionOf(reads, tile.junctions.add(uint(head.x)));
          If(tile.drawn.greaterThan(0.5), () => {
            const ppm = onScreen(vec3(junction.centre.x, junction.plane.x.sub(camera.y), junction.centre.y), junction.reach.mul(2).add(20));
            If(ppm.mul(3).greaterThanEqual(1), () => {
              const gores = uint(drawIndex("gores"));
              put(gores, reserve(gores, 1), g);
            });
          });
        });
      });
  })().computeKernel([64]);
}

/** Hands each draw its count, at most its list's capacity, and clears the counts for the next frame. */
export function drawsPass(buffers: Buffers): ComputeNode {
  const counts = storage(buffers.counts, "uint", 0).setName("roadCounts").toAtomic();
  const args = storage(buffers.args, "uint", 0).setName("roadArgs");
  return Fn(() => {
    If(instanceIndex.equal(0), () => {
      for (const draw of DRAWS) {
        const d = drawIndex(draw);
        const held = atomicLoad(counts.element(d)).toVar();
        const capacity = uint(buffers.capacities[d] ?? 0);
        args.element(d * 4 + 1).assign(select(held.lessThan(capacity), held, capacity));
        atomicStore(counts.element(d), uint(0));
      }
    });
  })().computeKernel([1]);
}

/** The first entry of `draw`'s list. */
function startOf(buffers: Buffers, draw: Node<"uint">): Node<"uint"> {
  let node: Node<"uint"> = uint(0);
  for (const name of DRAWS) node = select(draw.equal(drawIndex(name)), uint(buffers.starts[drawIndex(name)] ?? 0), node);
  return node;
}

function capacityOf(buffers: Buffers, draw: Node<"uint">): Node<"uint"> {
  let node: Node<"uint"> = uint(0);
  for (const name of DRAWS) node = select(draw.equal(drawIndex(name)), uint(buffers.capacities[drawIndex(name)] ?? 0), node);
  return node;
}
