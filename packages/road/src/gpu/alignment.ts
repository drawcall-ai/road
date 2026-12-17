import { float, If, Loop, max, mix, normalize, select, smoothstep, uint, vec3 } from "three/tsl";
import type { Node } from "three/webgpu";
import { CLEARANCE } from "../terrain.js";
import { BED } from "../format.js";
import { ABRUPT, RAISE, RING_LIFT, STRIP_KINDS, UNDER } from "../alignment/section.js";
import { END_FLAGS } from "../layout/laid.js";
import { ground, stripOf, styleOf, type Bindings, type SegmentRecord, type WayRecord } from "./records.js";
import { junctionHeight, junctionNormal, rightOf } from "./junction.js";

// The CPU specification of alignment/alignment.ts, written again in TSL, its functions named alike: a segment's
// surface at a parameter and an offset, and its section's strips there. Everything is relative to the camera: x and z
// through each tile's origin, y absolute, the terrain read at the camera's position plus the offset.

type F = Node<"float">;
type V2 = Node<"vec2">;
type V3 = Node<"vec3">;
type U = Node<"uint">;
type End = WayRecord["start"];

export const lagrange = (v: V3, u: F): F =>
  v.x
    .mul(float(1).sub(u))
    .mul(float(1).sub(u.mul(2)))
    .add(v.y.mul(u.mul(4).mul(float(1).sub(u))))
    .add(v.z.mul(u).mul(u.mul(2).sub(1)));

/** The Bézier's point and unit tangent at `u`. */
export function bezier([p0, p1, p2, p3]: readonly [V2, V2, V2, V2], u: F): { point: V2; tangent: V2 } {
  const v = float(1).sub(u);
  const point = p0
    .mul(v.mul(v).mul(v))
    .add(p1.mul(v.mul(v).mul(u).mul(3)))
    .add(p2.mul(v.mul(u).mul(u).mul(3)))
    .add(p3.mul(u.mul(u).mul(u)));
  const tangent = normalize(
    p1
      .sub(p0)
      .mul(v.mul(v).mul(3))
      .add(p2.sub(p1).mul(v.mul(u).mul(6)))
      .add(p3.sub(p2).mul(u.mul(u).mul(3))),
  );
  return { point, tangent };
}

/** Where the segment is at `u`: point, tangent, right, station, and the station strip widths are sampled at. */
export function frameAt(segment: SegmentRecord, u: F) {
  const { point, tangent } = bezier(segment.points, u);
  const s = segment.s0.add(segment.length.mul(u)).toVar();
  // Widths are sampled past an abrupt ramp inside a segment, so that a strip starting or ending abruptly at its end is
  // whole or absent.
  const inside = 2 * ABRUPT;
  const sampled = s.add(select(u.lessThan(1e-4), float(inside), select(u.greaterThan(1 - 1e-4), float(-inside), float(0))));
  return { point: point.toVar(), tangent: tangent.toVar(), right: rightOf(tangent).toVar(), s, sampled };
}

type Frame = ReturnType<typeof frameAt>;

/** The height of the way's own profile at the curve, at `u`: the terrain, the absolute profile, or a blend. */
function reference(bindings: Bindings, segment: SegmentRecord, way: WayRecord, u: F): F {
  const { point, tangent } = bezier(segment.points, u);
  const right = rightOf(tangent);
  const cant = lagrange(segment.cant, u);
  const [left, across] = [segment.left, way.width.sub(segment.left)];
  // Where it follows the ground, it keeps clear of it at its curve and at both edges, as the cant turns them.
  const edges = max(ground(bindings, point.sub(right.mul(left))).add(cant.mul(left)), ground(bindings, point.add(right.mul(across))).sub(cant.mul(across)));
  const terrain = max(ground(bindings, point), edges).add(CLEARANCE);
  return mix(terrain, lagrange(segment.height, u), lagrange(segment.weight, u));
}

/** How much the junction at `end` counts at `distance` from that end, as `endWeight`. */
const endWeight = (end: End, distance: F): F =>
  select(end.bed.notEqual(BED.none), float(1).sub(smoothstep(end.planar, end.planar.add(end.blend), distance)), float(0));

/** The surface at `offset` from the curve at the frame's `u`, as `Alignment.sample`: point, height and normal, before raised strips. */
export function sample(bindings: Bindings, segment: SegmentRecord, way: WayRecord, frame: Frame, u: F, offset: F) {
  const { point, tangent, right, s } = frame;
  const step = float(1).div(segment.length);
  const before = u.sub(step).max(0);
  const after = u.add(step).min(1);
  const grade = reference(bindings, segment, way, after)
    .sub(reference(bindings, segment, way, before))
    .div(after.sub(before).mul(segment.length));
  const cant = lagrange(segment.cant, u);
  const at = point.add(right.mul(offset)).toVar();
  const own = reference(bindings, segment, way, u).add(cant.mul(offset));
  const wStart = endWeight(way.start, s).toVar();
  const wEnd = endWeight(way.end, way.length.sub(s)).toVar();
  const height = own.toVar();
  const normal = normalize(vec3(right.x.mul(cant).add(tangent.x.mul(grade)).negate(), 1, right.y.mul(cant).add(tangent.y.mul(grade)).negate())).toVar();
  // Each end's surface only where it counts, as most of a way lies past both ends' blends.
  for (const [end, weight] of [
    [way.start, wStart],
    [way.end, wEnd],
  ] as const) {
    If(weight.greaterThan(0), () => {
      height.assign(mix(height, junctionHeight(bindings, end.bed, end.plane, end.centre, at), weight));
      normal.assign(normalize(mix(normal, junctionNormal(bindings, end.bed, end.plane, at), weight)));
    });
  }
  const under = (end: End, weight: F) => select(end.flags.bitAnd(END_FLAGS.under).notEqual(0), weight.mul(UNDER), float(0));
  height.addAssign(way.ring.mul(RING_LIFT).sub(under(way.start, wStart)).sub(under(way.end, wEnd)));
  return { at, height, normal, grade };
}

/** How much of raised strips' height remains at station `s`, as `dropOf`: kerbs drop to the road at plates and rings. */
export function dropOf(way: WayRecord, s: F): F {
  const at = (end: End, distance: F, trim: F) => select(end.flags.bitAnd(END_FLAGS.drop).notEqual(0), smoothstep(trim, trim.add(2), distance), float(1));
  return at(way.start, s, way.drawStart).mul(at(way.end, way.length.sub(s), way.length.sub(way.drawEnd)));
}

/** How far a strip of `kind` stands above the way (see RAISE). */
export const raiseOf = (kind: F): F =>
  select(kind.equal(STRIP_KINDS.sidewalk), float(RAISE.sidewalk), select(kind.equal(STRIP_KINDS.island), float(RAISE.island), float(0)));

/**
 * The section at station `s` as strip `strip` sees it: its edges' offsets from the curve, its neighbours' widths, the
 * marking styles of the four boundaries around it (packed a byte each from the one left of its left edge), the
 * section's outer edges and the kinds of the outermost strips present, and boundary `at` (fractional, as
 * `Section.reference`).
 */
export function sectionAt(bindings: Bindings, section: U, s: F, strip: U, at: F = float(0)) {
  const head = bindings.sections.element(section).toVar();
  const count = uint(head.x).toVar();
  const reference = head.y;
  const refIndex = uint(reference.floor());
  const refShare = reference.fract();
  const atIndex = uint(at.floor());
  const atShare = at.fract();
  const edge = float(0).toVar();
  const centre = float(0).toVar();
  const anchor = float(0).toVar();
  const left = float(0).toVar();
  const right = float(0).toVar();
  const previous = float(0).toVar();
  const next = float(0).toVar();
  const kind = float(0).toVar();
  const direction = float(1).toVar();
  const firstKind = float(-1).toVar();
  const lastKind = float(-1).toVar();
  Loop({ start: uint(0), end: count, type: "uint", condition: "<" }, ({ i }) => {
    const { width, kind: kindOf, direction: directionOf } = stripOf(bindings, section, i, s);
    If(i.equal(refIndex), () => void centre.assign(edge.add(refShare.mul(width))));
    If(i.equal(atIndex), () => void anchor.assign(edge.add(atShare.mul(width))));
    If(i.equal(strip), () => {
      left.assign(edge);
      right.assign(edge.add(width));
      kind.assign(kindOf);
      direction.assign(directionOf);
    });
    If(i.add(1).equal(strip), () => void previous.assign(width));
    If(i.equal(strip.add(1)), () => void next.assign(width));
    If(width.greaterThan(0), () => {
      If(firstKind.lessThan(0), () => void firstKind.assign(kindOf));
      lastKind.assign(kindOf);
    });
    edge.addAssign(width);
  });
  If(refIndex.greaterThanEqual(count), () => void centre.assign(edge));
  If(atIndex.greaterThanEqual(count), () => void anchor.assign(edge));
  const styleAt = (offset: number) =>
    select(
      strip
        .add(offset)
        .greaterThanEqual(1)
        .and(strip.add(offset).lessThanEqual(count.add(1))),
      styleOf(bindings, section, count, strip.add(offset).sub(1)),
      uint(0),
    );
  const styles = styleAt(0).bitOr(styleAt(1).shiftLeft(8)).bitOr(styleAt(2).shiftLeft(16)).bitOr(styleAt(3).shiftLeft(24));
  return {
    count,
    left: left.sub(centre),
    right: right.sub(centre),
    previous,
    next,
    kind,
    direction,
    styles,
    first: centre.negate(),
    last: edge.sub(centre),
    anchor: anchor.sub(centre),
    firstKind,
    lastKind,
  };
}

/** The kind of the strip under `offset` at station `s`, the first whose span holds it as `Alignment.sample` finds it; -1 for none. */
export function kindAt(bindings: Bindings, section: U, s: F, offset: F): F {
  const { count, first } = sectionAt(bindings, section, s, uint(0));
  const edge = first.toVar();
  const kind = float(-1).toVar();
  Loop({ start: uint(0), end: count, type: "uint", condition: "<" }, ({ i }) => {
    const strip = stripOf(bindings, section, i, s);
    If(
      strip.width
        .greaterThan(0)
        .and(kind.lessThan(0))
        .and(offset.greaterThanEqual(edge))
        .and(offset.lessThanEqual(edge.add(strip.width))),
      () => void kind.assign(strip.kind),
    );
    edge.addAssign(strip.width);
  });
  return kind;
}
