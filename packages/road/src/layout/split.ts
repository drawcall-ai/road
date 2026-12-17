import type { Junction, Point } from "../network/types.js";
import type { PlanCurve, Tangent } from "../alignment/curve.js";
import { boundaries, type LaidStrip } from "../alignment/section.js";
import { cross, dot, endStation, rightOf, type Arm, type Side } from "./arms.js";
import { goreBetween, type GoreEdge } from "./gore.js";
import { END_FLAGS, endOf, fail, wayAt, type LaidJunction, type LaidWay } from "./laid.js";

// Ramps and turnouts: two through ways and a branch. The through ways meet on one heading, and the branch leaves (or
// joins) tangentially, continuing the outermost strip of the through way opposite it: beside it at its inner edge for
// a ramp, whose lane goes on as the branch's, or from its middle for a turnout, whose track does. A ramp's gore lies
// between the branch and the other through way, the one alongside it.

/** A through way bends this gently onto the junction's heading. */
const THROUGH_RADIUS = 2000;

/** A ramp's or turnout's arms: `along` runs on from the branch's side, `opposite` comes from the other side. */
export interface Split {
  junction: Junction;
  along: Arm;
  opposite: Arm;
  branch: Arm;
  /** Unit heading from `opposite` through the junction into `along`. */
  heading: Point;
  /** Which hand of `heading` the branch lies on: 1 right, -1 left. */
  hand: 1 | -1;
}

export function splitOf(junction: Junction, arms: readonly Arm[]): Split {
  if (arms.length !== 3) throw new Error(`junction ${junction.id}: a ${junction.kind} joins three ways, not ${arms.length}`);
  // The through ways are the two most nearly opposite.
  const arm = (i: number) => arms[i % 3] ?? fail(`junction ${junction.id}: no arm ${i % 3}`);
  const triples = arms.map((_, i): [Arm, Arm, Arm] => [arm(i), arm(i + 1), arm(i + 2)]);
  const [a, b, branch] = triples.reduce((best, triple) => (dot(triple[0].away, triple[1].away) < dot(best[0].away, best[1].away) ? triple : best));
  const [along, opposite] = dot(a.away, branch.away) > dot(b.away, branch.away) ? [a, b] : [b, a];
  const sum: Point = [along.away[0] - opposite.away[0], along.away[1] - opposite.away[1]];
  const length = Math.hypot(sum[0], sum[1]);
  const heading: Point = [sum[0] / length, sum[1] / length];
  return { junction, along, opposite, branch, heading, hand: cross(heading, branch.away) >= 0 ? 1 : -1 };
}

/** The tangent each of the split's ways meets the junction on, by way and side. */
export function tangentsOf(split: Split): { way: number; side: Side; tangent: Tangent }[] {
  const { junction, heading, along, opposite, branch } = split;
  const radius = junction.branchRadius ?? (junction.kind === "ramp" ? 250 : 190);
  // A way starting at the junction leaves it heading away; one ending there reaches it heading in.
  const towards = (away: Point, side: Side): number => (side === "start" ? Math.atan2(away[1], away[0]) : Math.atan2(-away[1], -away[0]));
  const back: Point = [-heading[0], -heading[1]];
  return [
    { way: along.way, side: along.side, tangent: { heading: towards(heading, along.side), radius: THROUGH_RADIUS } },
    { way: opposite.way, side: opposite.side, tangent: { heading: towards(back, opposite.side), radius: THROUGH_RADIUS } },
    { way: branch.way, side: branch.side, tangent: { heading: towards(heading, branch.side), radius } },
  ];
}

/** Where the branch meets the junction, on the opposite way's outermost strip on the branch's side. */
export function branchPoint(split: Split, curve: PlanCurve, strips: readonly LaidStrip[], reference: number): Point {
  const { opposite } = split;
  const s = endStation(opposite.side, curve);
  // The opposite way travels along `heading` where it ends at the junction, against it where it starts there.
  const hand = opposite.side === "end" ? split.hand : -split.hand;
  const offsets = boundaries(strips, reference, s);
  // Verges lie beside the way: a branch continues what is driven on.
  const present = strips
    .map(({ kind }, i) => ({ i, kind, width: (offsets[i + 1] ?? 0) - (offsets[i] ?? 0) }))
    .filter(({ kind, width }) => kind !== "verge" && width > 0.01);
  const outer = hand > 0 ? present.at(-1) : present[0];
  if (!outer) throw new Error(`junction ${split.junction.id}: the way it branches from has no strips there`);
  const inner = offsets[hand > 0 ? outer.i : outer.i + 1] ?? 0;
  const middle = ((offsets[outer.i] ?? 0) + (offsets[outer.i + 1] ?? 0)) / 2;
  const offset = split.junction.kind === "turnout" ? middle : inner;
  const [x, z] = curve.point(s);
  const [rx, rz] = rightOf([Math.cos(curve.heading(s)), Math.sin(curve.heading(s))]);
  return [x + rx * offset, z + rz * offset];
}

/** Join the split's ways to `junction`: all of them on its plane past a ramp's gore or a turnout's switch, none cut back. */
export function meetSplit(junction: LaidJunction, split: Split, ways: readonly LaidWay[]): void {
  let planar = 30;
  if (split.junction.kind === "ramp") {
    // `along` travels along `heading` where it starts at the junction; the branch lies on `hand` of it there.
    const flip = (hand: 1 | -1): 1 | -1 => (hand > 0 ? -1 : 1);
    const through: GoreEdge = {
      way: wayAt(ways, split.along.way),
      side: split.along.side,
      facing: split.along.side === "start" ? split.hand : flip(split.hand),
    };
    const edge: GoreEdge = {
      way: wayAt(ways, split.branch.way),
      side: split.branch.side,
      facing: split.branch.side === "start" ? flip(split.hand) : split.hand,
    };
    junction.gore = goreBetween(through, edge, junction.id);
    planar = junction.gore.length + 15;
  }
  junction.reach = Math.max(10, planar / 2);
  for (const arm of [split.along, split.opposite, split.branch]) {
    const under = arm === split.branch && split.junction.kind === "turnout" ? END_FLAGS.under : 0;
    Object.assign(endOf(wayAt(ways, arm.way), arm.side), { junction, trim: 0, planar, blend: 40, flags: under });
  }
}
