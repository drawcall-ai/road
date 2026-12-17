import { fitBezier, fitError, type Bezier } from "./bezier.js";
import { abruptStations, presence, type LaidStrip } from "./section.js";
import type { LaidWay } from "../junction/network.js";

// A way cut into segments: the units the GPU culls, tessellates and draws. Each holds a Bézier of its stretch of the
// plan curve and three samples (start, middle, end) of its elevation profile, blend weight and cant, which the GPU
// interpolates quadratically. Ends are exact samples of continuous functions, so segments meet without steps, also
// across levels of detail where both split at the same station.

export type Triple = readonly [number, number, number];

export interface Segment {
  bezier: Bezier;
  s0: number;
  length: number;
  height: Triple;
  weight: Triple;
  cant: Triple;
  /** Bits of the strips present in it. */
  mask: number;
  /** Whether a strip tapers within it, which needs finer tessellation to show. */
  taper: boolean;
}

/** How finely a level of detail cuts ways. */
export interface Detail {
  /** Largest distance between a Bézier and the curve, and between a quadratic and the elevation profile, in metres. */
  tolerance: number;
  maxLength: number;
  /** Whether segments also split where the curve's pieces meet (lines, arcs, clothoids), as the finest level does. */
  joints: boolean;
}

const MAX_TURN = Math.PI / 4;

/** Lagrange interpolation through `t` at u = 0, 0.5 and 1. */
export const lagrange = ([a, m, b]: Triple, u: number): number => a * (1 - u) * (1 - 2 * u) + m * 4 * u * (1 - u) + b * u * (2 * u - 1);

/** The drawn stretch of `way`: between its trims. */
export const drawnRange = (way: LaidWay): [number, number] => [way.start.trim, way.curve.length - way.end.trim];

/** `way`'s drawn stretch cut into segments at `breaks` and wherever `detail` needs. */
export function segmentsOf(way: LaidWay, breaks: readonly number[], detail: Detail): Segment[] {
  const [from, to] = drawnRange(way);
  if (!(to - from > 0.01)) return [];
  const forced = [...breaks, ...abruptStations(way.strips), ...way.curve.turns, ...(detail.joints ? way.curve.joints : [])];
  const stations = [from, ...forced.filter((s) => s > from + 0.01 && s < to - 0.01).sort((a, b) => a - b), to];
  const segments: Segment[] = [];
  for (let i = 0; i + 1 < stations.length; i++) {
    const sa = stations[i] ?? 0;
    const sb = stations[i + 1] ?? 0;
    if (sb - sa > 1e-6) cut(way, sa, sb, detail, segments);
  }
  return segments;
}

function cut(way: LaidWay, sa: number, sb: number, detail: Detail, into: Segment[]): void {
  const { curve, profile } = way;
  const bezier = fitBezier(curve, sa, sb);
  const sample = (f: (s: number) => number): Triple => [f(sa), f((sa + sb) / 2), f(sb)];
  const height = sample(profile.height);
  const weight = sample(profile.weight);
  const tilt = sample(way.cant);
  const fits =
    sb - sa <= detail.maxLength &&
    Math.abs(curve.heading(sb) - curve.heading(sa)) <= MAX_TURN &&
    fitError(curve, bezier, sa, sb) <= detail.tolerance &&
    quadraticError(profile.height, height, sa, sb) <= detail.tolerance &&
    quadraticError(profile.weight, weight, sa, sb) <= 0.02 &&
    quadraticError(way.cant, tilt, sa, sb) <= 0.002;
  if (!fits && sb - sa > 0.5) {
    const mid = (sa + sb) / 2;
    cut(way, sa, mid, detail, into);
    cut(way, mid, sb, detail, into);
    return;
  }
  into.push({
    bezier,
    s0: sa,
    length: sb - sa,
    height,
    weight,
    cant: tilt,
    mask: presence(way.strips, sa, sb),
    taper: way.strips.some((strip) => tapersWithin(strip, sa, sb)),
  });
}

/** Whether `strip` tapers in or out somewhere inside stations [sa, sb]. */
const tapersWithin = ({ a0, a1, b0, b1 }: LaidStrip, sa: number, sb: number): boolean =>
  (a1 - a0 > 0.01 && a0 < sb && a1 > sa) || (b1 - b0 > 0.01 && b0 < sb && b1 > sa);

function quadraticError(f: (s: number) => number, samples: Triple, sa: number, sb: number): number {
  let error = 0;
  for (const u of [0.25, 0.75]) error = Math.max(error, Math.abs(f(sa + (sb - sa) * u) - lagrange(samples, u)));
  return error;
}
