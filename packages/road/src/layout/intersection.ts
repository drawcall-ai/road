import type { Junction } from "../network/types.js";
import { awayAt, dot, endStation, intoWay, type Arm } from "./arms.js";
import { BLEND, endOf, halvesOf, MARKS, wayOf, widthOf, type LaidJunction, type LaidWay } from "./laid.js";

// An intersection: the ways cut back until their edges clear each other's, around a plate whose rim rounds each corner
// between neighbouring ways. Two ways meeting head on just continue into each other.

/** Cut `arms` back around `junction`'s plate and give them their end markings. */
export function meetIntersection(junction: LaidJunction, authored: Junction, arms: readonly Arm[], ways: readonly LaidWay[]): void {
  const sorted = [...arms].sort((a, b) => Math.atan2(a.away[1], a.away[0]) - Math.atan2(b.away[1], b.away[0]));
  const [first, second] = sorted;
  if (sorted.length === 2 && first && second && dot(first.away, second.away) < -0.98) {
    for (const arm of sorted) Object.assign(endOf(wayOf(ways, arm.way), arm.side), { junction, trim: 0, planar: 0, blend: BLEND, marks: 0 });
    return;
  }
  const half = sorted.map((arm) => {
    const way = wayOf(ways, arm.way);
    return halvesOf(way, arm.side, endStation(arm.side, way.curve));
  });
  // Each way's right edge meets the next way's left edge, turning right around the junction, unless they part by more
  // than a half turn: cut both back to where they meet, plus a corner growing with their widths.
  const trims = sorted.map(() => 2);
  sorted.forEach((arm, i) => {
    const j = (i + 1) % sorted.length;
    const next = sorted[j];
    if (!next || next === arm) return;
    let angle = Math.atan2(next.away[1], next.away[0]) - Math.atan2(arm.away[1], arm.away[0]);
    if (angle <= 0) angle += 2 * Math.PI;
    if (angle >= Math.PI) return;
    const right = half[i]?.right ?? 0;
    const left = half[j]?.left ?? 0;
    const corner = 3 + 0.1 * Math.max(widthOf(wayOf(ways, arm.way)), widthOf(wayOf(ways, next.way)));
    trims[i] = Math.max(trims[i] ?? 0, (left + right * Math.cos(angle)) / Math.sin(angle) + corner);
    trims[j] = Math.max(trims[j] ?? 0, (right + left * Math.cos(angle)) / Math.sin(angle) + corner);
  });
  const widths = sorted.map((arm) => widthOf(wayOf(ways, arm.way)));
  const widest = Math.max(...widths);
  const control = authored.control ?? (widths.some((width) => width < widest - 0.5) ? "priority" : "none");
  const crossings = authored.crossings ? MARKS.zebra : 0;
  sorted.forEach((arm, i) => {
    const way = wayOf(ways, arm.way);
    const trim = Math.min(trims[i] ?? 0, 0.45 * way.curve.length);
    let marks = MARKS.drop | crossings;
    if (control === "signals") marks |= MARKS.stop | MARKS.arrows;
    if (control === "priority" && (widths[i] ?? 0) < widest - 0.5) marks |= MARKS.yield;
    Object.assign(endOf(way, arm.side), { junction, trim, planar: trim, blend: BLEND, marks });
    const s = intoWay(arm.side, way.curve, trim);
    junction.plate.push({ at: way.curve.point(s), away: awayAt(arm.side, way.curve, s), ...halvesOf(way, arm.side, s) });
    junction.reach = Math.max(junction.reach, trim);
  });
}
