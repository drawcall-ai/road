import { DoubleSide, MeshStandardNodeMaterial, type Node } from "three/webgpu";
import { float, Fn, If, normalize, select, transformNormalToView, uint, varyingProperty, vec3, vec4, vertexIndex } from "three/tsl";
import { MAX_FACES } from "../format.js";
import { ENTRY, type Buffers } from "./buffers.js";
import { corner, entryNode, quadsNode } from "./draws.js";
import { extrusionOf, linearColor, segmentOf, wayOf } from "./records.js";
import { dropOf, frameAt, sample, sectionAt } from "./alignment.js";

// Outlines swept along ways: rails, barriers, kerbs. Each instance is one extrusion of one segment, MAX_FACES faces of
// quads along it, its outline read from the shared table; faces past the outline's end collapse.

export function extrusionMaterial(buffers: Buffers): MeshStandardNodeMaterial {
  const bindings = buffers.render;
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
    const segment = segmentOf(bindings, entry.div(ENTRY.extrusions));
    const way = wayOf(bindings, segment.way, segment.tile);
    const extrusion = extrusionOf(bindings, way.section, uint(bindings.sections.element(way.section).x), entry.mod(ENTRY.extrusions));
    If(face.add(1).lessThan(extrusion.points), () => {
      const pointAt = (i: Node<"uint">) => {
        const four = bindings.outlines.element(i.div(2)).toVar();
        return select(i.mod(2).equal(0), four.xy, four.zw);
      };
      const start = extrusion.outline.add(face);
      const from = pointAt(start).toVar();
      const to = pointAt(start.add(1)).toVar();
      const point = select(across.greaterThan(0.5), to, from);
      const frame = frameAt(segment, u);
      const anchor = sectionAt(bindings, way.section, frame.sampled, uint(0), extrusion.boundary).anchor;
      const shape = sample(bindings, segment, way, frame, u, anchor.add(extrusion.offset).add(point.x));
      position.assign(vec3(shape.at.x, shape.height.add(point.y.mul(dropOf(way, frame.s))).sub(camera.y), shape.at.y));
      const d = to.sub(from);
      const right = vec3(frame.right.x, 0, frame.right.y);
      normal.assign(normalize(right.mul(d.y.negate()).add(vec3(0, 1, 0).mul(d.x))));
      look.assign(vec4(linearColor(extrusion.color), extrusion.roughness));
      metalness.assign(extrusion.metalness);
    });
    return position;
  })();
  material.colorNode = vec4(look.xyz, 1);
  material.roughnessNode = look.w;
  material.metalnessNode = metalness;
  material.normalNode = normalize(transformNormalToView(normal));
  return material;
}
