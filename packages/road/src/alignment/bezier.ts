import type { PlanCurve } from "./curve.js";

// The GPU draws a way's plan curve as cubic Béziers, each standing for the stretch of stations [s0, s0 + length] with
// station s0 + length * u at parameter u. A Bézier's ends and end tangents are exact, so neighbouring stretches, and
// those of different levels that share a station, meet at the same point.

/** Control points p0..p3, x and z each. */
export type Bezier = readonly [number, number, number, number, number, number, number, number];

/** The Bézier for stations [sa, sb] of `curve`: exact ends and tangents, handles sized as for an arc of the turn between them. */
export function fitBezier(curve: PlanCurve, sa: number, sb: number): Bezier {
  const [x0, z0] = curve.point(sa);
  const [x3, z3] = curve.point(sb);
  const ha = curve.heading(sa);
  const hb = curve.heading(sb);
  const length = sb - sa;
  const turn = hb - ha;
  // An arc of angle a has handles 4/3 tan(a/4) times its radius: exact for arcs, close for clothoids and lines.
  const handle = Math.abs(turn) < 1e-9 ? length / 3 : ((4 / 3) * Math.tan(turn / 4) * length) / turn;
  return [x0, z0, x0 + Math.cos(ha) * handle, z0 + Math.sin(ha) * handle, x3 - Math.cos(hb) * handle, z3 - Math.sin(hb) * handle, x3, z3];
}

/** How far `bezier` strays from `curve` over [sa, sb], comparing parameter u with station sa + (sb - sa) u. */
export function fitError(curve: PlanCurve, bezier: Bezier, sa: number, sb: number): number {
  let error = 0;
  for (const u of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
    const [bx, bz] = bezierPoint(bezier, u);
    const [cx, cz] = curve.point(sa + (sb - sa) * u);
    error = Math.max(error, Math.hypot(bx - cx, bz - cz));
  }
  return error;
}

export function bezierPoint(b: Bezier, u: number): [number, number] {
  const v = 1 - u;
  const a = v * v * v;
  const c = 3 * v * v * u;
  const d = 3 * v * u * u;
  const e = u * u * u;
  return [b[0] * a + b[2] * c + b[4] * d + b[6] * e, b[1] * a + b[3] * c + b[5] * d + b[7] * e];
}

/** The unit tangent at `u`. */
export function bezierTangent(b: Bezier, u: number): [number, number] {
  const v = 1 - u;
  const a = 3 * v * v;
  const c = 6 * v * u;
  const d = 3 * u * u;
  const x = (b[2] - b[0]) * a + (b[4] - b[2]) * c + (b[6] - b[4]) * d;
  const z = (b[3] - b[1]) * a + (b[5] - b[3]) * c + (b[7] - b[5]) * d;
  const length = Math.hypot(x, z);
  return [x / length, z / length];
}
