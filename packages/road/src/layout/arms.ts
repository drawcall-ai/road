import type { Point } from "../network/types.js";
import type { PlanCurve } from "../alignment/curve.js";

// Where a way meets a junction: an arm, pointing away from the junction along the way.

/** Which end of a way meets the junction. */
export type Side = "start" | "end";

export interface Arm {
  /** The way's index in the network. */
  way: number;
  side: Side;
  /** Unit direction away from the junction, along the way's first leg there. */
  away: Point;
}

/** The unit direction of the leg leaving `at` towards `next`. */
export function legDirection(at: Point, next: Point): Point {
  const dx = next[0] - at[0];
  const dz = next[1] - at[1];
  const length = Math.hypot(dx, dz);
  if (length === 0) throw new Error(`junction at (${at.join(", ")}): a way's first via point lies on it`);
  return [dx / length, dz / length];
}

/** The station of the arm's end on its way's curve. */
export const endStation = (side: Side, curve: PlanCurve): number => (side === "start" ? 0 : curve.length);

/** Moves `distance` from the arm's end into the way: forwards from its start, backwards from its end. */
export const intoWay = (side: Side, curve: PlanCurve, distance: number): number => (side === "start" ? distance : curve.length - distance);

/** Unit direction away from the junction at station `s` of the curve, for an arm on `side`. */
export function awayAt(side: Side, curve: PlanCurve, s: number): Point {
  const heading = curve.heading(s);
  const sign = side === "start" ? 1 : -1;
  return [Math.cos(heading) * sign, Math.sin(heading) * sign];
}

/** The right of a direction: `d` turned towards +z. */
export const rightOf = (d: Point): Point => [-d[1], d[0]];

export const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1];

/** Positive when `b` lies to the right of `a`. */
export const cross = (a: Point, b: Point): number => a[0] * b[1] - a[1] * b[0];
