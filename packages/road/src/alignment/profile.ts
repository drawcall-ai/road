import type { PlanCurve } from "./curve.js";

// A way's elevation away from junctions, as two functions of station: `height`, an absolute profile through the heights
// given at its ends and via points, and `weight`, how much of it counts against the terrain under the curve. A way
// follows the terrain where no height is given, holds the profile between given heights, and blends from one to the
// other between a point with a height and one without. Its cant tilts it across, from the curve's curvature averaged
// over a run-off length, so that it never steps.

/** A station with an absolute height, or none where the way follows the terrain. */
export interface Knot {
  s: number;
  y: number | undefined;
}

export interface Profile {
  height(s: number): number;
  weight(s: number): number;
}

export function profile(knots: readonly Knot[]): Profile {
  const fixed = knots.filter((knot): knot is { s: number; y: number } => knot.y !== undefined);
  const height = monotoneCubic(
    fixed.map((knot) => knot.s),
    fixed.map((knot) => knot.y),
  );
  return {
    height,
    weight(s) {
      const next = knots.findIndex((knot) => knot.s > s);
      if (next <= 0) return knots[next === 0 ? 0 : knots.length - 1]?.y === undefined ? 0 : 1;
      const a = knots[next - 1];
      const b = knots[next];
      if (!a || !b) return 0;
      const wa = a.y === undefined ? 0 : 1;
      const wb = b.y === undefined ? 0 : 1;
      if (wa === wb) return wa;
      const t = Math.min(Math.max((s - a.s) / (b.s - a.s), 0), 1);
      const smooth = t * t * (3 - 2 * t);
      return wa + (wb - wa) * smooth;
    },
  };
}

/** Fritsch–Carlson monotone cubic through the points: no overshoot, so a level bridge stays level. Flat beyond the ends. */
function monotoneCubic(xs: readonly number[], ys: readonly number[]): (x: number) => number {
  const n = xs.length;
  if (n === 0) return () => 0;
  const x = (i: number) => xs[i] ?? 0;
  const y = (i: number) => ys[i] ?? 0;
  if (n === 1) return () => y(0);
  const slopes = Array.from({ length: n - 1 }, (_, i) => (y(i + 1) - y(i)) / (x(i + 1) - x(i)));
  const slope = (i: number) => slopes[i] ?? 0;
  const tangents = Array.from({ length: n }, (_, i) => {
    if (i === 0) return slope(0);
    if (i === n - 1) return slope(n - 2);
    const [a, b] = [slope(i - 1), slope(i)];
    if (a * b <= 0) return 0;
    const wa = 2 * (x(i + 1) - x(i)) + (x(i) - x(i - 1));
    const wb = x(i + 1) - x(i) + 2 * (x(i) - x(i - 1));
    return (wa + wb) / (wa / a + wb / b);
  });
  return (s) => {
    if (s <= x(0)) return y(0);
    if (s >= x(n - 1)) return y(n - 1);
    let i = 0;
    while (s > x(i + 1)) i++;
    const h = x(i + 1) - x(i);
    const t = (s - x(i)) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * y(i) + (t3 - 2 * t2 + t) * h * (tangents[i] ?? 0) + (-2 * t3 + 3 * t2) * y(i + 1) + (t3 - t2) * h * (tangents[i + 1] ?? 0);
  };
}

/**
 * The cant at each station, as the rise per metre to the right: curves lean inwards with speed² × curvature / 2g,
 * capped at `maxCant`. Curvature is averaged over two seconds of travel, at least 20 m, which ramps cant in and out.
 */
export function cant(curve: PlanCurve, speed: number, maxCant: number): (s: number) => number {
  if (maxCant <= 0) return () => 0;
  const v = speed / 3.6;
  const gain = (v * v) / (2 * 9.81);
  const runOff = Math.max(20, 2 * v);
  return (s) => {
    const a = Math.max(0, s - runOff / 2);
    const b = Math.min(curve.length, s + runOff / 2);
    if (b - a < 1e-6) return 0;
    const curvature = (curve.heading(b) - curve.heading(a)) / (b - a);
    return -Math.min(Math.max(gain * curvature, -maxCant), maxCant);
  };
}
