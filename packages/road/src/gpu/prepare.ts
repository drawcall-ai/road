import { cos, cross, float, Fn, If, instanceIndex, Loop, mat4, normalize, select, sin, storage, uint, vec3, vec4 } from "three/tsl";
import type { ComputeNode, Node } from "three/webgpu";
import { JUNCTION, SURFACE, SPAN, WAY } from "../format.js";
import type { RoadRepeat } from "../repeats.js";
import type { Buffers } from "./buffers.js";
import { junctionOf, linearColor, segmentOf, tileOf, wayOf } from "./records.js";
import { dropOf, frameAt, kindAt, raiseOf, sample, sectionAt } from "./alignment.js";
import { planeOf } from "./junction.js";

// What an arriving tile needs computed once, rather than every frame: the planes of its junctions, which need the
// terrain, and the instances of its repeats, which the app draws from the GPU. Each frame's work items run in passes:
// planes first, then for each repeat name a pass placing and clearing instances, which reads the planes, and one setting
// live counts. Live counts have a pass of their own to keep the placing pass within eight storage buffers.

/** A work item's kind: the first word of its uvec4. */
export const WORK_KIND = {
  /** way index, tile slot: solve both end planes */
  wayPlanes: 0,
  /** junction index: solve its plane */
  junctionPlane: 1,
  /** span index, tile slot, first instance of the tile's block: place the span's instances */
  scatter: 2,
  /** block, count: set the block's live count */
  live: 3,
  /** first instance, count: clear instances, so that an InstancedMesh drawing every one shows nothing there */
  clear: 4,
} as const;

/** The pass solving junction planes, over work items [first, first + count) as `buffers.uniforms.work` gives them. */
export function planesPass(buffers: Buffers): ComputeNode {
  const bindings = buffers.compute;
  const work = storage(buffers.work, "uvec4", 0).setName("roadWork").toReadOnly();
  const range = buffers.uniforms.work;
  return Fn(() => {
    If(instanceIndex.lessThan(uint(range.y)), () => {
      const item = work.element(uint(range.x).add(instanceIndex)).toVar();
      If(item.x.equal(WORK_KIND.wayPlanes), () => {
        const way = wayOf(bindings, item.y, tileOf(bindings, item.z));
        for (const [end, slot] of [
          [way.start, WAY.startPlane],
          [way.end, WAY.endPlane],
        ] as const) {
          If(end.mode.notEqual(SURFACE.none), () => {
            bindings.ways.element(item.y.mul(WAY.size).add(slot)).assign(vec4(planeOf(bindings, end.centre, end.reach, end.mode, end.y), 0));
          });
        }
      });
      If(item.x.equal(WORK_KIND.junctionPlane), () => {
        const junction = junctionOf(bindings, item.y);
        const plane = planeOf(bindings, junction.centre, junction.reach, junction.mode, junction.y);
        bindings.junctions.element(item.y.mul(JUNCTION.size).add(JUNCTION.solved)).assign(vec4(plane, junction.minPixels));
      });
    });
  })().computeKernel([64]);
}

/** The pass placing and clearing `repeat`'s instances. */
export function placePass(buffers: Buffers, repeat: RoadRepeat): ComputeNode {
  const bindings = buffers.compute;
  const work = storage(buffers.work, "uvec4", 0).setName("roadWork").toReadOnly();
  const spans = storage(buffers.spans.attribute, "vec4", 0).setName("roadSpans").toReadOnly();
  const matrices = storage(repeat.instanceMatrix, "mat4", 0).setName("roadRepeatMatrices");
  const colors = storage(repeat.instanceColor, "vec4", 0).setName("roadRepeatColors");
  const range = buffers.uniforms.work;
  const shift = buffers.uniforms.shift;
  return Fn(() => {
    If(instanceIndex.lessThan(uint(range.y)), () => {
      const item = work.element(uint(range.x).add(instanceIndex)).toVar();
      If(item.x.equal(WORK_KIND.scatter), () => {
        const head = spans.element(item.y.mul(SPAN.size).add(SPAN.head)).toVar();
        const place = spans.element(item.y.mul(SPAN.size).add(SPAN.place)).toVar();
        const look = spans.element(item.y.mul(SPAN.size).add(SPAN.look)).toVar();
        const segment = segmentOf(bindings, tileOf(bindings, item.z).segments.add(uint(head.x)));
        const way = wayOf(bindings, segment.way, segment.tile);
        const color = vec4(linearColor(look.z), 1);
        Loop({ start: uint(0), end: uint(head.w), type: "uint", condition: "<" }, ({ i }) => {
          const station = head.z.add(float(i).mul(place.x));
          const u = station.sub(segment.s0).div(segment.length).clamp(0, 1).toVar();
          const frame = frameAt(segment, u);
          const offset = sectionAt(bindings, way.section, frame.sampled, uint(0), place.y).anchor.add(place.z).toVar();
          const spot = sample(bindings, segment, way, frame, u, offset);
          const raise = raiseOf(kindAt(bindings, way.section, frame.s, offset)).mul(dropOf(way, frame.s));
          const position = vec3(spot.at.x, spot.height.add(raise).sub(bindings.camera.y), spot.at.y).add(shift);
          const tangent = vec3(frame.tangent.x, 0, frame.tangent.y);
          const upright = look.y.equal(1);
          const up = select(upright, vec3(0, 1, 0), spot.normal).toVar();
          const along = normalize(select(upright, tangent, tangent.add(vec3(0, spot.grade, 0)))).toVar();
          const back = normalize(along.sub(up.mul(along.dot(up))))
            .negate()
            .toVar();
          const turned = (axis: Node<"vec3">) => axis.mul(cos(look.x)).add(cross(up, axis).mul(sin(look.x)));
          const z = turned(back);
          const x = cross(up, z);
          const slot = item.w.add(uint(place.w)).add(i);
          matrices.element(slot).assign(mat4(vec4(x, 0), vec4(up, 0), vec4(z, 0), vec4(position, 1)));
          colors.element(slot).assign(color);
        });
      });
      If(item.x.equal(WORK_KIND.clear), () => {
        Loop({ start: uint(0), end: item.z, type: "uint", condition: "<" }, ({ i }) => {
          matrices.element(item.y.add(i)).assign(mat4(vec4(0), vec4(0), vec4(0), vec4(0)));
          colors.element(item.y.add(i)).assign(vec4(0));
        });
      });
    });
  })().computeKernel([64]);
}

/** The pass setting `repeat`'s live counts, over the same work items as its placing pass. */
export function livePass(buffers: Buffers, repeat: RoadRepeat): ComputeNode {
  const work = storage(buffers.work, "uvec4", 0).setName("roadWork").toReadOnly();
  const counts = repeat.clusters[0]?.liveCount.attribute;
  if (!counts) throw new Error(`Roads: repeat ${repeat.name} has no clusters`);
  const live = storage(counts, "uint", 0).setName("roadRepeatLive");
  const range = buffers.uniforms.work;
  return Fn(() => {
    If(instanceIndex.lessThan(uint(range.y)), () => {
      const item = work.element(uint(range.x).add(instanceIndex)).toVar();
      If(item.x.equal(WORK_KIND.live), () => {
        live.element(item.y).assign(item.z);
      });
    });
  })().computeKernel([64]);
}
