import { DoubleSide, MeshStandardNodeMaterial } from "three/webgpu";
import { abs, clamp, float, Fn, If, mix, normalize, select, transformNormalToView, uint, varyingProperty, vec3, vertexIndex } from "three/tsl";
import { FLANK_REACH } from "../terrain.js";
import { ENTRY, FILLET, type Buffers } from "./buffers.js";
import { corner, entryNode, isDraw, quadsNode } from "./draws.js";
import { ground, junctionOf, segmentOf, wayOf } from "./records.js";
import { dropOf, frameAt, raiseOf, sample, sectionAt } from "./alignment.js";
import { filletOf, junctionHeight } from "./junction.js";

// What closes a way down to the ground at its outer edges: an embankment where it lies above the terrain, a cutting
// where it lies below, the edge and underside of a deck where it lies high above; and the skirt under a plate's rim.

/** Height above the terrain from which a way's edge is a deck's rather than an embankment's. */
const DECK_ABOVE = 4;
const DECK_DEPTH = 1.2;
/** Run of a slope per metre of rise. */
const SLOPE = 1.5;
/** How far slopes and skirts reach into the ground, below a terrain mesh's approximation of it. */
const SINK = 0.5;

/** What a flank's fragment is: a slope (filled or cut) or part of a deck. */
const PART = { fill: 0, cut: 1, edge: 2, underside: 3 } as const;

export function flankMaterial(buffers: Buffers): MeshStandardNodeMaterial {
  const bindings = buffers.render;
  const { camera } = buffers.uniforms;
  const normal = varyingProperty("vec3", "roadFlankNormal");
  const part = varyingProperty("uint", "roadFlankPart");
  const material = new MeshStandardNodeMaterial({ side: DoubleSide });
  material.name = "road flank";
  material.positionNode = Fn(() => {
    const position = vec3(0).toVar();
    normal.assign(vec3(0, 1, 0));
    part.assign(uint(PART.fill));
    const entry = entryNode(buffers);
    If(isDraw("skirts"), () => {
      const junction = junctionOf(bindings, entry);
      const per = FILLET * 6;
      const arm = vertexIndex.div(per).toVar();
      const { along, across } = corner(vertexIndex.mod(6));
      If(arm.lessThan(junction.arms), () => {
        const fillet = filletOf(bindings, junction, entry, arm);
        const point = fillet.at(float(vertexIndex.mod(per).div(6)).add(along).div(FILLET)).toVar();
        const top = junctionHeight(bindings, junction.bed, junction.plane, junction.centre, point).toVar();
        // As a way's flank: a deck's edge high above the ground, else down into it, filled or cut.
        const above = top.sub(ground(bindings, point)).toVar();
        const deck = above.greaterThan(DECK_ABOVE);
        const bottom = select(deck, top.sub(DECK_DEPTH), ground(bindings, point).sub(SINK * 2));
        position.assign(vec3(point.x, mix(top, bottom, across).sub(camera.y), point.y));
        const outward = normalize(point.sub(junction.centre));
        normal.assign(vec3(outward.x, 0, outward.y));
        part.assign(select(deck, uint(PART.edge), select(above.greaterThanEqual(0), uint(PART.fill), uint(PART.cut))));
      });
    }).Else(() => {
      const right = entry.mod(ENTRY.flanks).equal(1).toVar();
      const outward = select(right, float(1), float(-1));
      const within = vertexIndex.mod(12);
      const { along, across } = corner(within.mod(6));
      const row = within.div(6).add(uint(across)).toVar();
      const u = float(vertexIndex.div(12)).add(along).div(quadsNode).toVar();
      const segment = segmentOf(bindings, entry.div(ENTRY.flanks));
      const way = wayOf(bindings, segment.way, segment.tile);
      const frame = frameAt(segment, u);
      const lay = sectionAt(bindings, way.section, frame.sampled, uint(0));
      const edge = select(right, lay.last, lay.first);
      const shape = sample(bindings, segment, way, frame, u, edge);
      const top = shape.height.add(raiseOf(select(right, lay.lastKind, lay.firstKind)).mul(dropOf(way, frame.s))).toVar();
      const out = frame.right.mul(outward).toVar();
      const above = top.sub(ground(bindings, shape.at.add(out.mul(1.5)))).toVar();
      const deck = above.greaterThan(DECK_ABOVE).toVar();
      const run = clamp(abs(above).mul(SLOPE), 1, FLANK_REACH);
      const foot = shape.at.add(out.mul(run)).toVar();
      const footY = ground(bindings, foot).sub(SINK).toVar();
      const deckY = top.sub(DECK_DEPTH);
      const point = select(row.equal(0), shape.at, select(deck, select(row.equal(1), shape.at, frame.point), foot));
      const y = select(row.equal(0), top, select(deck, deckY, footY));
      position.assign(vec3(point.x, y.sub(camera.y), point.y));
      const outward3 = vec3(out.x, 0, out.y);
      const slope = normalize(
        vec3(0, 1, 0)
          .mul(run)
          .sub(outward3.mul(footY.sub(top))),
      );
      normal.assign(select(deck, select(row.equal(2), vec3(0, -1, 0), outward3), slope));
      part.assign(
        select(deck, select(row.equal(2), uint(PART.underside), uint(PART.edge)), select(above.greaterThanEqual(0), uint(PART.fill), uint(PART.cut))),
      );
    });
    return position;
  })();
  const grass = vec3(0.07, 0.11, 0.035);
  const soil = vec3(0.13, 0.1, 0.07);
  const concrete = vec3(0.3, 0.29, 0.27);
  material.colorNode = select(part.equal(PART.fill), grass, select(part.equal(PART.cut), soil, select(part.equal(PART.edge), concrete, concrete.mul(0.7))));
  material.roughnessNode = float(0.95);
  material.metalnessNode = float(0);
  material.normalNode = normalize(transformNormalToView(normal));
  return material;
}
