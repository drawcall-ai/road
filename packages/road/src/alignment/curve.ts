import type { Point, Via } from "../network/types.js";

// A way's plan curve: straight tangents between its via points, turned at each via point on an arc entered and left
// through clothoids, the classic layout of road and rail design. Every piece's curvature changes linearly with
// distance, so lines, arcs and clothoids are one kind of piece. Headings are angles in the xz plane from +x towards
// +z; a positive curvature turns right, towards +z when heading along +x.

/** A piece of the curve, starting at station `s0`, whose curvature runs linearly from `k0` to `k1` over `length`. */
interface Piece {
  s0: number;
  length: number;
  x: number;
  z: number;
  heading: number;
  k0: number;
  k1: number;
}

/** Where a way must leave its first point or reach its last one: with `heading`, turning on an arc of `radius`. */
export interface Tangent {
  heading: number;
  radius: number;
}

export class PlanCurve {
  readonly length: number;

  constructor(
    private readonly pieces: readonly Piece[],
    /** The station of the middle of the turn at each via point, in the order of the via points. */
    readonly turns: readonly number[],
  ) {
    const last = pieces.at(-1);
    this.length = last ? last.s0 + last.length : 0;
  }

  /** A full circle of `radius` around `centre`, driven anticlockwise seen from above, from its southernmost point heading east. */
  static circle(centre: Point, radius: number): PlanCurve {
    const [x, z] = centre;
    return new PlanCurve([{ s0: 0, length: 2 * Math.PI * radius, x, z: z + radius, heading: 0, k0: -1 / radius, k1: -1 / radius }], []);
  }

  /** The stations where pieces meet, inner ones only. */
  get joints(): number[] {
    return this.pieces.slice(1).map((piece) => piece.s0);
  }

  point(s: number): [number, number] {
    const piece = this.at(s);
    return pointOn(piece, s - piece.s0);
  }

  heading(s: number): number {
    const piece = this.at(s);
    return headingOn(piece, s - piece.s0);
  }

  private at(s: number): Piece {
    let low = 0;
    let high = this.pieces.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (piece(this.pieces, mid).s0 <= s) low = mid;
      else high = mid - 1;
    }
    return piece(this.pieces, low);
  }
}

/**
 * The curve from `start` through `via` to `end`. `leave` and `reach` make it leave `start` or reach `end` on a given
 * heading, turning there on an arc onto the line towards the next point. Throws where neighbouring turns overlap.
 */
export function planCurve(start: Point, via: readonly Via[], end: Point, leave?: Tangent, reach?: Tangent): PlanCurve {
  let corners: Corner[] = [
    { at: start, radius: 0, spiral: 0 },
    ...via.map((v, i) => ({ at: v.at, radius: v.radius ?? 0, spiral: v.spiral ?? 0, via: i })),
    { at: end, radius: 0, spiral: 0 },
  ];
  const back = reach && { heading: reach.heading + Math.PI, radius: reach.radius };
  // With a tangent at both ends and no via point between, each end's virtual corner turns onto the other's: solve
  // them in turn until they settle.
  for (let pass = 0; pass < (leave && back && via.length === 0 ? 8 : 1); pass++) {
    if (leave) corners = withTangent(corners, leave, "leave");
    if (back) corners = withTangent(corners.slice().reverse(), back, "reach").reverse();
  }
  return curveThrough(corners, via.length);
}

interface Corner {
  at: Point;
  radius: number;
  spiral: number;
  /** The via point it is, if it is one. */
  via?: number;
  /** Which end's tangent it is the virtual corner of, if it is one: `withTangent` places it anew. */
  virtual?: "leave" | "reach";
}

/** A turn at a corner between incoming direction `u` and outgoing `v`: its signed deflection and tangent length. */
interface Turn {
  deflection: number;
  radius: number;
  spiral: number;
  tangent: number;
}

function turnAt(u: Point, v: Point, radius: number, spiral: number): Turn {
  const deflection = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
  const angle = Math.abs(deflection);
  if (radius <= 0 || angle < 1e-9) return { deflection, radius: 0, spiral: 0, tangent: 0 };
  // A clothoid turns through spiral / (2 radius); two of them may take the whole deflection, leaving no arc.
  const length = Math.min(spiral, angle * radius);
  const spiralAngle = length / (2 * radius);
  const [xs, ys] = clothoidEnd(length, radius);
  const shift = ys - radius * (1 - Math.cos(spiralAngle));
  const along = xs - radius * Math.sin(spiralAngle);
  return { deflection, radius, spiral: length, tangent: (radius + shift) * Math.tan(angle / 2) + along };
}

/**
 * `corners` with a virtual corner on the ray from the first point along `tangent.heading`, placed so that its turn
 * starts right at the first point: the curve then leaves on that heading.
 */
function withTangent(given: Corner[], tangent: Tangent, end: "leave" | "reach"): Corner[] {
  const corners = given[1]?.virtual === end ? given.filter((_, i) => i !== 1) : given;
  const [first, next] = corners;
  if (!first || !next) throw new Error("planCurve: a curve needs two points");
  const ray: Point = [Math.cos(tangent.heading), Math.sin(tangent.heading)];
  const pointAt = (a: number): Point => [first.at[0] + ray[0] * a, first.at[1] + ray[1] * a];
  const excess = (a: number) => {
    const at = pointAt(a);
    return turnAt(ray, direction(at, next.at), tangent.radius, 0).tangent - a;
  };
  if (Math.abs(turnAt(ray, direction(first.at, next.at), tangent.radius, 0).deflection) < 1e-9) return corners;
  const reach = Math.hypot(next.at[0] - first.at[0], next.at[1] - first.at[1]);
  let low = 0;
  let high = -1;
  for (let i = 1; i <= 64; i++) {
    const a = (reach * i) / 64;
    if (excess(a) <= 0) {
      high = a;
      break;
    }
    low = a;
  }
  if (high < 0) throw new Error(`planCurve: a turn of radius ${tangent.radius} cannot leave (${first.at.join(", ")}) towards (${next.at.join(", ")})`);
  for (let i = 0; i < 60; i++) {
    const a = (low + high) / 2;
    if (excess(a) > 0) low = a;
    else high = a;
  }
  return [first, { at: pointAt(high), radius: tangent.radius, spiral: 0, virtual: end }, ...corners.slice(1)];
}

function curveThrough(corners: readonly Corner[], vias: number): PlanCurve {
  const pieces: Piece[] = [];
  const turns: number[] = new Array<number>(vias).fill(0);
  const mark = (at: Corner, s: number) => {
    if (at.via !== undefined) turns[at.via] = s;
  };
  const first = corner(corners, 0);
  let [x, z] = first.at;
  let heading = Math.atan2(corner(corners, 1).at[1] - z, corner(corners, 1).at[0] - x);
  let s = 0;
  const push = (length: number, k0: number, k1: number) => {
    if (length <= 1e-9) return;
    const added: Piece = { s0: s, length, x, z, heading, k0, k1 };
    pieces.push(added);
    [x, z] = pointOn(added, length);
    heading = headingOn(added, length);
    s += length;
  };
  for (let i = 1; i < corners.length - 1; i++) {
    const previous = corner(corners, i - 1);
    const here = corner(corners, i);
    const next = corner(corners, i + 1);
    const u = direction(previous.at, here.at);
    const v = direction(here.at, next.at);
    const turn = turnAt(u, v, here.radius, here.spiral);
    // Along the leg, signed: a turn before it may reach past this one's start, or past this point altogether.
    const line = (here.at[0] - x) * u[0] + (here.at[1] - z) * u[1] - turn.tangent;
    if (line < -1e-6) throw new Error(`planCurve: the turn at (${here.at.join(", ")}) overlaps the one before it: reduce its radius or spiral`);
    push(Math.max(line, 0), 0, 0);
    // Headings accumulate deflections rather than restart from atan2, so they never wrap: cant and Bézier handles read
    // differences of headings.
    const before = heading;
    if (turn.radius === 0) {
      mark(here, s);
      [x, z] = here.at;
      heading = before + turn.deflection;
      continue;
    }
    const k = Math.sign(turn.deflection) / turn.radius;
    const arc = turn.radius * Math.abs(turn.deflection) - turn.spiral;
    mark(here, s + turn.spiral + arc / 2);
    push(turn.spiral, 0, k);
    push(arc, k, k);
    push(turn.spiral, k, 0);
    // The next tangent starts exactly where the corner's geometry says, on its outgoing line.
    heading = before + turn.deflection;
    [x, z] = [here.at[0] + v[0] * turn.tangent, here.at[1] + v[1] * turn.tangent];
  }
  const last = corner(corners, corners.length - 1);
  const line = (last.at[0] - x) * Math.cos(heading) + (last.at[1] - z) * Math.sin(heading);
  if (line < -1e-6) throw new Error(`planCurve: the last turn reaches past (${last.at.join(", ")}): reduce its radius or spiral`);
  push(line, 0, 0);
  return new PlanCurve(pieces, turns);
}

const corner = (corners: readonly Corner[], i: number): Corner => {
  const found = corners[i];
  if (!found) throw new Error(`planCurve: no point ${i}`);
  return found;
};

const piece = (pieces: readonly Piece[], i: number): Piece => {
  const found = pieces[i];
  if (!found) throw new Error("PlanCurve: the curve has no pieces");
  return found;
};

function direction(from: Point, to: Point): Point {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const length = Math.hypot(dx, dz);
  if (length === 0) throw new Error(`planCurve: two consecutive points coincide at (${from.join(", ")})`);
  return [dx / length, dz / length];
}

function headingOn({ heading, k0, k1, length }: Piece, d: number): number {
  return heading + k0 * d + ((k1 - k0) * d * d) / (2 * length);
}

function pointOn(piece: Piece, d: number): [number, number] {
  const { x, z, heading, k0, k1 } = piece;
  if (k0 === 0 && k1 === 0) return [x + Math.cos(heading) * d, z + Math.sin(heading) * d];
  if (k0 === k1) {
    const end = heading + k0 * d;
    return [x + (Math.sin(end) - Math.sin(heading)) / k0, z - (Math.cos(end) - Math.cos(heading)) / k0];
  }
  const [dx, dz] = integrate((t) => headingOn(piece, t), d);
  return [x + dx, z + dz];
}

/** Where a clothoid of `length` from curvature 0 to 1 / `radius` ends, in its own frame: along its start, and across. */
function clothoidEnd(length: number, radius: number): [number, number] {
  if (length <= 0) return [0, 0];
  return integrate((t) => (t * t) / (2 * radius * length), length);
}

const NODES = [-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664];
const WEIGHTS = [0.2369268850561891, 0.4786286704993665, 0.5688888888888889, 0.4786286704993665, 0.2369268850561891];

/** ∫ (cos, sin) of `heading` from 0 to `d`, by Gauss–Legendre over steps of at most 5 m. */
function integrate(heading: (t: number) => number, d: number): [number, number] {
  const steps = Math.max(1, Math.ceil(Math.abs(d) / 5));
  const h = d / steps;
  let dx = 0;
  let dz = 0;
  for (let i = 0; i < steps; i++) {
    const mid = (i + 0.5) * h;
    NODES.forEach((node, j) => {
      const angle = heading(mid + (node * h) / 2);
      const weight = (WEIGHTS[j] ?? 0) * (h / 2);
      dx += weight * Math.cos(angle);
      dz += weight * Math.sin(angle);
    });
  }
  return [dx, dz];
}
