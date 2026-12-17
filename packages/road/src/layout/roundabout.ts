import type { Junction, OutlinePoint, Section } from "../network/types.js";
import { PlanCurve } from "../alignment/curve.js";
import { FAR, layStrips } from "../alignment/section.js";
import { profile } from "../alignment/profile.js";
import { markings } from "../network/markings.js";
import { endStation, type Arm } from "./arms.js";
import { BLEND, endOf, halvesOf, END_FLAGS, wayAt, type End, type LaidJunction, type LaidWay } from "./laid.js";

// A roundabout: a ring way around a kerbed island, driven anticlockwise, wholly on the junction's plane, and the ways
// cut back to its outer edge, which they reach a little into.

const RING_WIDTH = 6.5;

/** Cut `arms` back to the ring and return the ring, a way of its own. */
export function meetRoundabout(junction: LaidJunction, authored: Junction, arms: readonly Arm[], ways: readonly LaidWay[]): LaidWay {
  const radius = authored.radius ?? 14;
  const inner = radius - RING_WIDTH;
  if (inner < 3) throw new Error(`junction ${authored.id}: a roundabout's radius must exceed ${RING_WIDTH + 3} m`);
  junction.reach = radius;
  const crossings = authored.crossings ? END_FLAGS.zebra : 0;
  for (const arm of arms) {
    const way = wayAt(ways, arm.way);
    const { right, left } = halvesOf(way, arm.side, endStation(arm.side, way.curve));
    const half = Math.max(right, left);
    if (half >= radius) throw new Error(`junction ${authored.id}: a way ${2 * half} m wide is too wide for a roundabout of radius ${radius}`);
    // Its corners just inside the ring's outer edge.
    const trim = Math.sqrt(radius * radius - half * half) - 0.4;
    Object.assign(endOf(way, arm.side), { junction, trim, planar: trim, blend: BLEND, flags: END_FLAGS.yield | END_FLAGS.drop | crossings });
  }
  // The island is a strip as wide as its radius: its inner edge collapses onto the centre.
  const section: Section = {
    strips: [
      { kind: "island", width: inner },
      { kind: "lane", width: RING_WIDTH },
    ],
    markings: [null, markings.edge, null],
    reference: 1,
    extrusions: [{ outline: kerb, boundary: 1, color: 0x9a978f, roughness: 0.85 }],
  };
  const curve = PlanCurve.circle(junction.at, inner);
  const end = (): End => ({ junction, trim: 0, planar: FAR, blend: BLEND, flags: 0 });
  return {
    id: `roundabout-${authored.id}`,
    curve,
    section,
    strips: layStrips(section, curve.length),
    reference: 1,
    profile: profile([]),
    cant: () => 0,
    start: end(),
    end: end(),
    ring: true,
  };
}

/** A kerb along an island's edge, facing the ring lane to its right. */
const kerb: readonly OutlinePoint[] = [
  [-0.18, 0.17],
  [0, 0.17],
  [0, 0],
];
