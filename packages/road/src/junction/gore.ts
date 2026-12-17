import type { Point } from "../network/types.js";
import type { LaidWay } from "./network.js";
import { boundaries } from "../alignment/section.js";
import { intoWay, rightOf, type Side } from "./arms.js";
import { GORE } from "../layout.js";

/** How far apart the two edges are where the hatched gore ends in its nose. */
const NOSE = 2.5;

/**
 * A ramp junction's gore: pairs of points across it from the through way's edge to the branch's, from the junction to
 * the nose. It lies on the junction's plane.
 */
export interface Gore {
  pairs: [Point, Point][];
  /** Its length along the branch, which the junction's plane reaches past. */
  length: number;
}

/** One side of a gore: a way's outermost boundary on `facing` (1 right, -1 left of its stations' direction). */
export interface GoreEdge {
  way: LaidWay;
  side: Side;
  facing: 1 | -1;
}

/** The gore between `through`'s edge and `branch`'s, marched along the branch from the junction until they part by the nose's width. */
export function goreBetween(through: GoreEdge, branch: GoreEdge, junction: string): Gore {
  const separation = (r: number) => {
    const b = edgePoint(branch, intoWay(branch.side, branch.way.curve, r));
    return { a: edgePoint(through, nearest(through, b, r)), b };
  };
  let length = 0;
  for (let r = 1; ; r++) {
    if (r > 400) throw new Error(`junction ${junction}: its branch runs alongside the through way for 400 m without parting from it`);
    const { a, b } = separation(r);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) >= NOSE) {
      length = r;
      break;
    }
  }
  // Dense enough that the gore's straight pieces stay within millimetres of the curved edges.
  const pairs = Array.from({ length: GORE.points }, (_, k): [Point, Point] => {
    const { a, b } = separation((length * k) / (GORE.points - 1));
    return [a, b];
  });
  return { pairs, length };
}

/** The point of `edge` at station `s`. */
function edgePoint({ way, facing }: GoreEdge, s: number): Point {
  const offsets = boundaries(way.strips, way.reference, s);
  const offset = facing > 0 ? Math.max(...offsets) : Math.min(...offsets);
  const [x, z] = way.curve.point(s);
  const heading = way.curve.heading(s);
  const [rx, rz] = rightOf([Math.cos(heading), Math.sin(heading)]);
  return [x + rx * offset, z + rz * offset];
}

/** The station of `edge`'s way closest to `point`, starting from `r` metres into it. */
function nearest({ way, side }: GoreEdge, point: Point, r: number): number {
  const { curve } = way;
  let s = intoWay(side, curve, r);
  for (let i = 0; i < 8; i++) {
    const [x, z] = curve.point(s);
    const heading = curve.heading(s);
    s += (point[0] - x) * Math.cos(heading) + (point[1] - z) * Math.sin(heading);
    s = Math.min(Math.max(s, 0), curve.length);
  }
  return s;
}
