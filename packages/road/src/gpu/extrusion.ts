import { DoubleSide, MeshStandardNodeMaterial, type Node } from "three/webgpu";
import { float, Fn, If, normalize, select, transformNormalToView, uint, varyingProperty, vec3, vec4, vertexIndex } from "three/tsl";
import { MAX_FACES, sectionParts, SECTION } from "../layout.js";
import type { Buffers } from "./buffers.js";
import { corner, entryNode, quadsNode } from "./draws.js";
import { drop, frameAt, layout, linearColor, segmentOf, surface, wayOf } from "./spec.js";

// Outlines swept along ways: rails, barriers, kerbs. Each instance is one extrusion of one segment, MAX_FACES faces of
// quads along it, its outline read from the shared table; faces past the outline's end collapse.

export function extrusionMaterial(buffers: Buffers): MeshStandardNodeMaterial {
  const reads = buffers.reads;
  const { camera } = buffers.uniforms;
  const normal = varyingProperty("vec3", "roadExtrusionNormal");
  // Colour and roughness, decoded per vertex: an interpolated hex may come out a bit off.
  const look = varyingProperty("vec4", "roadExtrusionLook");
  const metalness = varyingProperty("float", "roadExtrusionMetalness");
  const material = new MeshStandardNodeMaterial({ side: DoubleSide });
  material.name = "road extrusion";
  material.positionNode = Fn(() => {
    const position = vec3(0).toVar();
    normal.assign(vec3(0, 1, 0));
    look.assign(vec4(0));
    metalness.assign(0);
    const entry = entryNode(buffers);
    const perQuad = MAX_FACES * 6;
    const face = vertexIndex.mod(perQuad).div(6).toVar();
    const { along, across } = corner(vertexIndex.mod(6));
    const u = float(vertexIndex.div(perQuad)).add(along).div(quadsNode).toVar();
    const segment = segmentOf(reads, entry.shiftRight(3));
    const way = wayOf(reads, segment.way, segment.tile);
    const head = reads.sections.element(way.section).toVar();
    const strips = uint(head.x);
    const parts = sectionParts(0, 0);
    // Extrusions follow the markings: 1 + 2 strips vec4s, then ceil((strips + 1) / 4).
    const record = way.section.add(parts.markings).add(strips.mul(2)).add(strips.add(4).div(4)).add(entry.bitAnd(7).mul(SECTION.extrusion)).toVar();
    const place = reads.sections.element(record).toVar();
    const style = reads.sections.element(record.add(1)).toVar();
    const count = uint(place.w);
    If(face.add(1).lessThan(count), () => {
      const pointAt = (i: Node<"uint">) => {
        const four = reads.outlines.element(i.div(2)).toVar();
        return select(i.mod(2).equal(0), four.xy, four.zw);
      };
      const start = uint(place.z).add(face);
      const from = pointAt(start).toVar();
      const to = pointAt(start.add(1)).toVar();
      const point = select(across.greaterThan(0.5), to, from);
      const frame = frameAt(segment, u);
      const anchor = layout(reads, way.section, frame.sampled, uint(0), place.x).anchor;
      const shape = surface(reads, segment, way, frame, u, anchor.add(place.y).add(point.x));
      position.assign(vec3(shape.at.x, shape.height.add(point.y.mul(drop(way, frame.s))).sub(camera.y), shape.at.y));
      const d = to.sub(from);
      const right = vec3(frame.right.x, 0, frame.right.y);
      normal.assign(normalize(right.mul(d.y.negate()).add(vec3(0, 1, 0).mul(d.x))));
      look.assign(vec4(linearColor(style.x), style.y));
      metalness.assign(style.z);
    });
    return position;
  })();
  material.colorNode = vec4(look.xyz, 1);
  material.roughnessNode = look.w;
  material.metalnessNode = metalness;
  material.normalNode = normalize(transformNormalToView(normal));
  return material;
}
