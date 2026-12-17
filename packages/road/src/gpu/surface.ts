import { DoubleSide, MeshStandardNodeMaterial, type Node } from "three/webgpu";
import { float, Fn, If, max, mix, normalize, select, transformNormalToView, uint, uvec4, varyingProperty, vec3, vec4, vertexIndex } from "three/tsl";
import { CLEARANCE } from "../terrain.js";
import { ENTRY, FILLET, MERGED, type Buffers } from "./buffers.js";
import { RIBBON_PIXELS } from "./cull.js";
import { corner, entryNode, isDraw, quadsNode } from "./draws.js";
import { COLORS, finishOf, goreCover, stripCover, trackCover } from "./paint.js";
import { ground, junctionOf, segmentOf, tileOf, wayOf } from "./records.js";
import { dropOf, frameAt, lagrange, raiseOf, sample, sectionAt } from "./alignment.js";
import { filletOf, junctionHeight, junctionNormal } from "./junction.js";
import { GORE } from "../format.js";
import { STRIP_KINDS } from "../alignment/section.js";

// The road surface: every strip of every drawn segment, every junction plate and gore, pulled from the pools by
// vertex and instance index, and painted from its station and offset.

/** How far a roundabout's ring lies above the ways it meets, which reach into it. */
const RING_LIFT = 0.03;

/** TSL nodes of the surface, for the app's own additions to its material (see `Roads.surfaceNodes`). */
export interface SurfaceNodes {
  /** Metres along the way. */
  station: Node<"float">;
  /** Metres right of the way's curve. */
  offset: Node<"float">;
  /** The surface's kind, numbered as `STRIP_KINDS`: a strip's, or a junction's plate or gore. */
  kind: Node<"uint">;
  /** How much of the pixel is painted, 0 to 1. */
  marking: Node<"float">;
}

export function surfaceMaterial(buffers: Buffers): { material: MeshStandardNodeMaterial; nodes: SurfaceNodes } {
  const bindings = buffers.render;
  const { camera, pixels, ortho } = buffers.uniforms;
  const a = varyingProperty("vec4", "roadA");
  const b = varyingProperty("vec4", "roadB");
  const c = varyingProperty("uvec4", "roadC");
  const normal = varyingProperty("vec3", "roadNormal");
  const material = new MeshStandardNodeMaterial({ side: DoubleSide });
  material.name = "road surface";

  material.positionNode = Fn(() => {
    const position = vec3(0).toVar();
    a.assign(vec4(0));
    b.assign(vec4(0));
    c.assign(uvec4(0));
    normal.assign(vec3(0, 1, 0));
    const entry = entryNode(buffers);
    If(isDraw("strips0", "strips1", "strips2"), () => {
      const strip = entry.mod(ENTRY.strips).toVar();
      const merged = strip.equal(MERGED).toVar();
      const { along, across } = corner(vertexIndex);
      const u = float(vertexIndex.div(6)).add(along).div(quadsNode).toVar();
      const segment = segmentOf(bindings, entry.div(ENTRY.strips));
      const way = wayOf(bindings, segment.way, segment.tile);
      const frame = frameAt(segment, u);
      const lay = sectionAt(bindings, way.section, frame.sampled, select(merged, uint(0), strip));
      const left = select(merged, lay.first, lay.left).toVar();
      const right = select(merged, lay.last, lay.right).toVar();
      If(merged, () => {
        // A ribbon at least RIBBON_PIXELS wide, so that a far road never breaks up.
        const height = mix(ground(bindings, frame.point).add(CLEARANCE), lagrange(segment.height, u), lagrange(segment.weight, u));
        const distance = max(vec3(frame.point.x, height.sub(camera.y), frame.point.y).length(), 0.5);
        const perMetre = select(ortho.equal(1), pixels, pixels.div(distance));
        const half = max(right.sub(left).mul(0.5), float(RIBBON_PIXELS).div(perMetre).mul(0.5));
        const middle = left.add(right).mul(0.5).toVar();
        left.assign(middle.sub(half));
        right.assign(middle.add(half));
      });
      const t = mix(left, right, across).toVar();
      const shape = sample(bindings, segment, way, frame, u, t);
      const raise = select(merged, float(0), raiseOf(lay.kind).mul(dropOf(way, frame.s)));
      position.assign(vec3(shape.at.x, shape.height.add(raise).add(way.ring.mul(RING_LIFT)).sub(camera.y), shape.at.y));
      const kind = select(merged, uint(way.mergedKind), uint(lay.kind));
      const flags = kind.bitOr(select(lay.direction.greaterThan(0), uint(16), uint(0))).bitOr(select(merged, uint(32), uint(0)));
      a.assign(vec4(frame.s, t.sub(left), right.sub(left), t));
      b.assign(vec4(lay.previous, lay.next, frame.s.sub(way.drawStart), way.drawEnd.sub(frame.s)));
      c.assign(uvec4(flags, select(merged, uint(0), lay.styles), way.start.marks.bitOr(way.end.marks.shiftLeft(8)), uint(0)));
      normal.assign(shape.normal);
    })
      .ElseIf(isDraw("plates"), () => {
        const junction = junctionOf(bindings, entry);
        const perArm = 3 * (1 + FILLET);
        const arm = vertexIndex.div(perArm).toVar();
        const within = vertexIndex.mod(perArm);
        const triangle = within.div(3);
        const k = within.mod(3);
        If(arm.lessThan(junction.arms), () => {
          const fillet = filletOf(bindings, junction, entry, arm);
          const k0 = float(triangle.sub(1)).div(FILLET);
          const k1 = float(triangle).div(FILLET);
          // Both kinds of triangle run centre, then the corner further round, then the nearer one: they face up.
          const rim = select(triangle.equal(0), select(k.equal(1), fillet.start, fillet.mouth), select(k.equal(1), fillet.at(k1), fillet.at(k0)));
          const point = select(k.equal(0), junction.centre, rim);
          position.assign(vec3(point.x, junctionHeight(bindings, junction.mode, junction.plane, junction.centre, point).sub(camera.y), point.y));
        });
        c.assign(uvec4(STRIP_KINDS.plate, 0, 0, 0));
        normal.assign(junctionNormal(bindings, junction.mode, junction.plane, junction.centre));
      })
      .Else(() => {
        const { gores } = bindings;
        const base = entry.mul(GORE.size).toVar();
        const head = gores.element(base.add(GORE.head)).toVar();
        const tile = tileOf(bindings, uint(head.z));
        const junction = junctionOf(bindings, tile.junctions.add(uint(head.x)));
        const { along, across } = corner(vertexIndex);
        const pair = gores.element(base.add(GORE.pairs).add(vertexIndex.div(6)).add(uint(along))).toVar();
        const first = gores.element(base.add(GORE.pairs)).xy;
        const last = gores.element(base.add(GORE.pairs + GORE.points - 1)).xy;
        const from = pair.xy.add(tile.origin);
        const to = pair.zw.add(tile.origin);
        const point = mix(from, to, across);
        const width = to.sub(from).length();
        const direction = normalize(last.sub(first));
        position.assign(vec3(point.x, junctionHeight(bindings, junction.mode, junction.plane, junction.centre, point).sub(camera.y), point.y));
        a.assign(vec4(point.sub(first.add(tile.origin)).dot(direction), across.mul(width), width, 0));
        c.assign(uvec4(STRIP_KINDS.gore, 0, 0, 0));
        normal.assign(junctionNormal(bindings, junction.mode, junction.plane, point));
      });
    return position;
  })();

  const flags = c.x;
  const kind = flags.bitAnd(15);
  const merged = flags.bitAnd(32).notEqual(0);
  const s = a.x;
  const x = a.y;
  const width = a.z;
  const t = a.w;
  /** The surface's colour, and in w how much of it is paint. */
  const paint = Fn(() => {
    const lane = stripCover({
      styles: bindings.styles,
      kind,
      direction: select(flags.bitAnd(16).notEqual(0), float(1), float(-1)),
      s,
      x,
      width,
      t,
      previous: b.x,
      next: b.y,
      fromStart: b.z,
      toEnd: b.w,
      packedStyles: c.y,
      startMarks: c.z.bitAnd(255),
      endMarks: c.z.shiftRight(8).bitAnd(255),
    });
    const marking = select(kind.equal(STRIP_KINDS.gore), goreCover(s, x, width), select(merged.or(kind.equal(STRIP_KINDS.plate)), float(0), lane)).toVar();
    const track = trackCover(s, x, width);
    // A merged track draws the mean of ballast, sleepers and rails.
    const ballast = select(
      merged,
      mix(COLORS.ballast, COLORS.sleeper, 0.4),
      mix(mix(COLORS.ballast, COLORS.sleeper, track.sleepers), COLORS.steel, track.rails),
    );
    const color = select(kind.equal(STRIP_KINDS.track), ballast, finishOf(kind).color);
    return vec4(mix(color, COLORS.paint, marking), marking);
  })();
  const marking = paint.w;
  material.colorNode = vec4(paint.xyz, 1);
  material.roughnessNode = mix(finishOf(kind).roughness, float(0.6), marking);
  material.metalnessNode = float(0);
  material.normalNode = normalize(transformNormalToView(normal));
  return { material, nodes: { station: s, offset: t, kind, marking } };
}
