import { float, If, Loop, mix, normalize, select, smoothstep, uint, vec2, vec3 } from "three/tsl";
import type { Node, StorageBufferNode, UniformNode } from "three/webgpu";
import { CLEARANCE, type Terrain } from "../terrain.js";
import { JUNCTION, PLANE, SEGMENT, WAY, sectionParts } from "../layout.js";
import { RAISE, STRIP_KINDS } from "../alignment/section.js";
import { MARKS } from "../junction/network.js";

// The CPU specification of alignment/alignment.ts, written again in TSL: decode a segment, its way and section from
// the pools, and evaluate the surface at a parameter and offset. Everything is relative to the camera: x and z from
// each tile's origin moved by the camera, y absolute, the terrain read at the camera's position plus the offset.

/** What every road shader reads. */
export interface Reads {
  segments: StorageBufferNode<"vec4">;
  ways: StorageBufferNode<"vec4">;
  sections: StorageBufferNode<"vec4">;
  junctions: StorageBufferNode<"vec4">;
  gores: StorageBufferNode<"vec4">;
  /** Per tile slot: origin relative to the camera, drawn; then bases of segments, ways, sections and junctions. */
  tiles: StorageBufferNode<"vec4">;
  styles: StorageBufferNode<"vec4">;
  outlines: StorageBufferNode<"vec4">;
  /** The camera's position in the Roads' space. */
  camera: UniformNode<"vec3">;
  terrain: Terrain;
}

type F = Node<"float">;
type V2 = Node<"vec2">;
type V3 = Node<"vec3">;
type U = Node<"uint">;

export const TILE_STRIDE = 2;

/** Terrain height under `point`, a position relative to the camera. */
export const ground = (reads: Reads, point: V2): F => reads.terrain.heightNode(reads.camera.x.add(point.x), reads.camera.z.add(point.y));

/** A tile's origin relative to the camera, whether it draws, and its bases in the pools (records; sections in vec4s). */
export function tileOf(reads: Reads, slot: U) {
  const head = reads.tiles.element(slot.mul(TILE_STRIDE)).toVar();
  const bases = reads.tiles.element(slot.mul(TILE_STRIDE).add(1)).toVar();
  return { origin: head.xy, drawn: head.z, segments: uint(bases.x), ways: uint(bases.y), sections: uint(bases.z), junctions: uint(bases.w) };
}

export type Tile = ReturnType<typeof tileOf>;

/** Segment `slot` of the segment pool, with its tile, and the way and section it belongs to. */
export function segmentOf(reads: Reads, slot: U) {
  const at = (k: number) => reads.segments.element(slot.mul(SEGMENT.size).add(k)).toVar();
  const p01 = at(SEGMENT.p01);
  const p23 = at(SEGMENT.p23);
  const span = at(SEGMENT.span);
  const height = at(SEGMENT.height);
  const weight = at(SEGMENT.weight);
  const cant = at(SEGMENT.cant);
  const tileSlot = uint(weight.w).toVar();
  const tile = tileOf(reads, tileSlot);
  const o = tile.origin;
  return {
    tileSlot,
    tile,
    points: [p01.xy.add(o), p01.zw.add(o), p23.xy.add(o), p23.zw.add(o)] as const,
    s0: span.x,
    length: span.y,
    way: tile.ways.add(uint(span.z)),
    mask: uint(span.w),
    height: height.xyz,
    taper: height.w,
    weight: weight.xyz,
    cant: cant.xyz,
  };
}

export type Segment = ReturnType<typeof segmentOf>;

/** Way `index` of the way pool, its ends relative to the camera through its tile's origin. */
export function wayOf(reads: Reads, index: U, tile: Tile) {
  const at = (k: number) => reads.ways.element(index.mul(WAY.size).add(k)).toVar();
  const head = at(WAY.head);
  const drawn = at(WAY.drawn);
  const end = (place: number, blend: number, plane: number) => {
    const p = at(place);
    const b = at(blend);
    const solved = at(plane);
    return { centre: p.xy.add(tile.origin), reach: p.z, mode: p.w, y: b.x, planar: b.y, blend: b.z, marks: uint(b.w), plane: solved.xyz };
  };
  return {
    length: head.x,
    section: tile.sections.add(uint(head.y)),
    width: head.z,
    minPixels: head.w,
    drawStart: drawn.x,
    drawEnd: drawn.y,
    mergedKind: drawn.z,
    ring: drawn.w,
    start: end(WAY.start, WAY.startBlend, WAY.startPlane),
    end: end(WAY.end, WAY.endBlend, WAY.endPlane),
  };
}

export type Way = ReturnType<typeof wayOf>;
type End = Way["start"];

/** Junction `index` of the junction pool, relative to the camera. */
export function junctionOf(reads: Reads, index: U) {
  const head = reads.junctions.element(index.mul(JUNCTION.size).add(JUNCTION.head)).toVar();
  const plane = reads.junctions.element(index.mul(JUNCTION.size).add(JUNCTION.plane)).toVar();
  const solved = reads.junctions.element(index.mul(JUNCTION.size).add(JUNCTION.solved)).toVar();
  const tile = tileOf(reads, uint(head.w));
  return {
    tile,
    centre: head.xy.add(tile.origin),
    arms: uint(head.z),
    reach: plane.x,
    y: plane.y,
    mode: plane.z,
    width: plane.w,
    plane: solved.xyz,
    minPixels: solved.w,
  };
}

/**
 * The rim of a junction's plate past arm `arm`: from its right corner round to the next arm's left corner, on a
 * quadratic through where their edges meet, and the arm's left corner, which closes its mouth.
 */
export function filletOf(reads: Reads, junction: ReturnType<typeof junctionOf>, index: U, arm: U) {
  const armOf = (i: U) => {
    const base = index.mul(JUNCTION.size).add(JUNCTION.arms).add(i.mul(2));
    const p = reads.junctions.element(base).toVar();
    const q = reads.junctions.element(base.add(1)).toVar();
    return { at: p.xy.add(junction.tile.origin), away: p.zw, right: q.x, left: q.y };
  };
  const here = armOf(arm);
  const next = armOf(arm.add(1).mod(junction.arms));
  const start = here.at.add(rightOf(here.away).mul(here.right)).toVar();
  const mouth = here.at.sub(rightOf(here.away).mul(here.left)).toVar();
  const end = next.at.sub(rightOf(next.away).mul(next.left)).toVar();
  const cross2 = (p: V2, q: V2) => p.x.mul(q.y).sub(p.y.mul(q.x));
  const turn = cross2(here.away, next.away);
  const gap = end.sub(start);
  const reachHere = cross2(gap, next.away).div(turn);
  const reachNext = cross2(gap, here.away).div(turn);
  const meets = turn.abs().greaterThan(0.15).and(reachHere.lessThanEqual(0)).and(reachNext.lessThanEqual(0));
  const control = select(meets, start.add(here.away.mul(reachHere)), start.add(end).mul(0.5)).toVar();
  return {
    start,
    mouth,
    at: (f: F): V2 => {
      const g = float(1).sub(f);
      return start
        .mul(g.mul(g))
        .add(control.mul(f.mul(g).mul(2)))
        .add(end.mul(f.mul(f)));
    },
  };
}

/** The plane through the terrain around `centre`, or level at `y` (mode PLANE.level), as `planeOf` makes it. */
export function solvePlane(reads: Reads, centre: V2, reach: F, mode: F, y: F): V3 {
  const at = (dx: F | number, dz: F | number) => ground(reads, centre.add(vec2(dx, dz)));
  const terrain = vec3(
    at(0, 0).add(CLEARANCE),
    at(reach, 0).sub(at(reach.negate(), 0)).div(reach.mul(2)),
    at(0, reach).sub(at(0, reach.negate())).div(reach.mul(2)),
  );
  return select(mode.equal(PLANE.level), vec3(y, 0, 0), terrain);
}

/** Height of `plane` (y gx gz around `centre`) at `point`. */
export const planeHeight = (plane: V3, centre: V2, point: V2): F => plane.x.add(plane.y.mul(point.x.sub(centre.x))).add(plane.z.mul(point.y.sub(centre.y)));

export const planeNormal = (plane: V3): V3 => normalize(vec3(plane.y.negate(), 1, plane.z.negate()));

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

export const rightOf = (tangent: V2): V2 => vec2(tangent.y.negate(), tangent.x);

/** Where the segment is at `u`: point, tangent, right, station, and the station strip widths are sampled at. */
export function frameAt(segment: Segment, u: F) {
  const { point, tangent } = bezier(segment.points, u);
  const s = segment.s0.add(segment.length.mul(u)).toVar();
  // Widths are sampled 2 mm inside a segment, so that a strip starting or ending abruptly at its end is whole or absent.
  const sampled = s.add(select(u.lessThan(1e-4), float(0.002), select(u.greaterThan(1 - 1e-4), float(-0.002), float(0))));
  return { point: point.toVar(), tangent: tangent.toVar(), right: rightOf(tangent).toVar(), s, sampled };
}

export type Frame = ReturnType<typeof frameAt>;

/** The height of the way's own profile at the curve, at `u`: the terrain, the absolute profile, or a blend. */
function reference(reads: Reads, segment: Segment, u: F): F {
  const { point } = bezier(segment.points, u);
  const terrain = ground(reads, point).add(CLEARANCE);
  return mix(terrain, lagrange(segment.height, u), lagrange(segment.weight, u));
}

/** How much the plane of `end` counts at station `s`, `distance` from that end. */
const endWeight = (end: End, distance: F): F =>
  select(end.mode.greaterThan(0.5), float(1).sub(smoothstep(end.planar, end.planar.add(end.blend), distance)), float(0));

/** The surface at `offset` from the curve at the frame's `u`: height and normal, before raised strips. */
export function surface(reads: Reads, segment: Segment, way: Way, frame: Frame, u: F, offset: F) {
  const { point, tangent, right, s } = frame;
  const step = float(1).div(segment.length);
  const before = u.sub(step).max(0);
  const after = u.add(step).min(1);
  const grade = reference(reads, segment, after)
    .sub(reference(reads, segment, before))
    .div(after.sub(before).mul(segment.length));
  const cant = lagrange(segment.cant, u);
  const at = point.add(right.mul(offset)).toVar();
  const own = reference(reads, segment, u).add(cant.mul(offset));
  const wStart = endWeight(way.start, s).toVar();
  const wEnd = endWeight(way.end, way.length.sub(s)).toVar();
  const height = mix(mix(own, planeHeight(way.start.plane, way.start.centre, at), wStart), planeHeight(way.end.plane, way.end.centre, at), wEnd);
  const ownNormal = normalize(vec3(right.x.mul(cant).add(tangent.x.mul(grade)).negate(), 1, right.y.mul(cant).add(tangent.y.mul(grade)).negate()));
  const normal = normalize(mix(normalize(mix(ownNormal, planeNormal(way.start.plane), wStart)), planeNormal(way.end.plane), wEnd));
  return { at, height: height.toVar(), normal: normal.toVar(), grade };
}

/** How much of raised strips' height remains at station `s`: kerbs drop to the road at plates and rings. */
export function drop(way: Way, s: F): F {
  const at = (end: End, distance: F, trim: F) => select(end.marks.bitAnd(MARKS.drop).notEqual(0), smoothstep(trim, trim.add(2), distance), float(1));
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
export function layout(reads: Reads, section: U, s: F, strip: U, at: F = float(0)) {
  const head = reads.sections.element(section).toVar();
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
    const a = reads.sections.element(section.add(1).add(i.mul(2))).toVar();
    const b = reads.sections.element(section.add(2).add(i.mul(2))).toVar();
    const width = a.x
      .mul(smoothstep(a.y, a.z, s))
      .mul(float(1).sub(smoothstep(a.w, b.x, s)))
      .toVar();
    If(i.equal(refIndex), () => void centre.assign(edge.add(refShare.mul(width))));
    If(i.equal(atIndex), () => void anchor.assign(edge.add(atShare.mul(width))));
    If(i.equal(strip), () => {
      left.assign(edge);
      right.assign(edge.add(width));
      kind.assign(b.y);
      direction.assign(b.z);
    });
    If(i.add(1).equal(strip), () => void previous.assign(width));
    If(i.equal(strip.add(1)), () => void next.assign(width));
    If(width.greaterThan(0), () => {
      If(firstKind.lessThan(0), () => void firstKind.assign(b.y));
      lastKind.assign(b.y);
    });
    edge.addAssign(width);
  });
  If(refIndex.greaterThanEqual(count), () => void centre.assign(edge));
  If(atIndex.greaterThanEqual(count), () => void anchor.assign(edge));
  const markings = section.add(sectionParts(0, 0).markings).add(count.mul(2));
  const style = (j: U) => {
    const four = reads.sections.element(markings.add(j.div(4))).toVar();
    const k = j.mod(4);
    return uint(select(k.equal(0), four.x, select(k.equal(1), four.y, select(k.equal(2), four.z, four.w))));
  };
  const styleAt = (offset: number) =>
    select(
      strip
        .add(offset)
        .greaterThanEqual(1)
        .and(strip.add(offset).lessThanEqual(count.add(1))),
      style(strip.add(offset).sub(1)),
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
    extrusions: uint(head.z),
  };
}

export type Layout = ReturnType<typeof layout>;

/** The kind of the strip under `offset` at station `s`, the first whose span holds it as `Alignment.sample` finds it; -1 for none. */
export function kindAt(reads: Reads, section: U, s: F, offset: F): F {
  const { count, first } = layout(reads, section, s, uint(0));
  const edge = first.toVar();
  const kind = float(-1).toVar();
  Loop({ start: uint(0), end: count, type: "uint", condition: "<" }, ({ i }) => {
    const a = reads.sections.element(section.add(1).add(i.mul(2))).toVar();
    const b = reads.sections.element(section.add(2).add(i.mul(2))).toVar();
    const width = a.x
      .mul(smoothstep(a.y, a.z, s))
      .mul(float(1).sub(smoothstep(a.w, b.x, s)))
      .toVar();
    If(
      width
        .greaterThan(0)
        .and(kind.lessThan(0))
        .and(offset.greaterThanEqual(edge))
        .and(offset.lessThanEqual(edge.add(width))),
      () => void kind.assign(b.y),
    );
    edge.addAssign(width);
  });
  return kind;
}

/** Unpacks a 24-bit sRGB hex into linear RGB. */
export function linearColor(hex: F): V3 {
  const value = uint(hex);
  const srgb = vec3(float(value.shiftRight(16).bitAnd(255)), float(value.shiftRight(8).bitAnd(255)), float(value.bitAnd(255))).div(255);
  return srgb.pow(vec3(2.2));
}
