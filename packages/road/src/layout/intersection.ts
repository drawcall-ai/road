import type { Junction } from "../network/types.js";
import { awayAt, dot, endStation, intoWay, type Arm } from "./arms.js";
import { BLEND, endOf, halvesOf, END_FLAGS, wayAt, widthOf, type LaidJunction, type LaidWay } from "./laid.js";

// An intersection: the ways cut back until their edges clear each other's, around a plate whose rim rounds each corner
// between neighbouring ways. Two ways meeting head on just continue into each other.

/** The cosine below which two arms count as head on: within about 11° of a straight line. */
const HEAD_ON = -0.98;

/** Cut `arms` back around `junction`'s plate and give them their end markings. */
export function meetIntersection(junction: LaidJunction, authored: Junction, arms: readonly Arm[], ways: readonly LaidWay[]): void {
  const legs = arms
    .map((arm) => {
      const way = wayAt(ways, arm.way);
      const angle = Math.atan2(arm.away[1], arm.away[0]);
      return { arm, way, angle, width: widthOf(way), half: halvesOf(way, arm.side, endStation(arm.side, way.curve)), trim: 2 };
    })
    .sort((a, b) => a.angle - b.angle);
  const [first, second] = legs;
  if (legs.length === 2 && first && second && dot(first.arm.away, second.arm.away) < HEAD_ON) {
    for (const { arm, way } of legs) Object.assign(endOf(way, arm.side), { junction, trim: 0, planar: 0, blend: BLEND, flags: 0 });
    return;
  }
  // Each way's right edge meets the next way's left edge, turning right around the junction, unless they part by a
  // half turn or more, or nearly, where their edges meet far away or never: cut both back to where they meet, plus a
  // corner growing with their widths.
  legs.forEach((leg, i) => {
    const next = legs[(i + 1) % legs.length];
    if (!next || next === leg) return;
    let angle = next.angle - leg.angle;
    if (angle <= 0) angle += 2 * Math.PI;
    if (angle >= Math.PI || Math.cos(angle) < HEAD_ON) return;
    const [right, left] = [leg.half.right, next.half.left];
    const corner = 3 + 0.1 * Math.max(leg.width, next.width);
    leg.trim = Math.max(leg.trim, (left + right * Math.cos(angle)) / Math.sin(angle) + corner);
    next.trim = Math.max(next.trim, (right + left * Math.cos(angle)) / Math.sin(angle) + corner);
  });
  const widest = Math.max(...legs.map((leg) => leg.width));
  // Narrower ways yield where ways cross, not where one way bends into another.
  const control = authored.control ?? (legs.length > 2 && legs.some((leg) => leg.width < widest - 0.5) ? "priority" : "none");
  const crossings = authored.crossings ? END_FLAGS.zebra : 0;
  for (const { arm, way, width, trim } of legs) {
    // Junctions closer together than their plates reach would overlap, on planes of their own.
    if (trim > 0.45 * way.curve.length)
      throw new Error(`junction ${junction.id}: way ${way.id} is too short for the ${trim.toFixed(1)} m its plate takes; move its junctions apart`);
    let flags = END_FLAGS.drop | crossings;
    if (control === "signals") flags |= END_FLAGS.stop | END_FLAGS.arrows;
    if (control === "priority" && width < widest - 0.5) flags |= END_FLAGS.yield;
    Object.assign(endOf(way, arm.side), { junction, trim, planar: trim, blend: BLEND, flags });
    const s = intoWay(arm.side, way.curve, trim);
    junction.plate.push({ at: way.curve.point(s), away: awayAt(arm.side, way.curve, s), ...halvesOf(way, arm.side, s) });
    junction.reach = Math.max(junction.reach, trim);
  }
}
