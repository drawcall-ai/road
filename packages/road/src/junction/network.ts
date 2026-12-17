import type { Junction, Point, RoadNetwork, Section, Way } from "../network/types.js";
import { PlanCurve, planCurve, type Tangent } from "../alignment/curve.js";
import { boundaries, defaultReference, FAR, layStrips, type LaidStrip } from "../alignment/section.js";
import { cant, profile, type Knot, type Profile } from "../alignment/profile.js";
import { markings } from "../network/markings.js";
import { awayAt, cross, dot, endStation, intoWay, legDirection, rightOf, type Arm, type Side } from "./arms.js";
import { goreBetween, type Gore, type GoreEdge } from "./gore.js";

// The network laid out: every way's plan curve, strips, elevation and cant, and how each of its ends meets its
// junction; every junction's plane, plate and gore. Ways at ramps and turnouts are laid out against each other: the
// through ways leave the junction on one heading, and the branch starts beside, or on, the strip it continues.

/** End markings at a way's end, as bits. */
export const MARKS = { stop: 1, yield: 2, zebra: 4, arrows: 8, drop: 16 } as const;

/** How a way's end meets its junction. */
export interface End {
  /** None for a dead end, where nothing blends. */
  junction: LaidJunction | null;
  /** How far from this end the way's surface starts, cut back for the junction's plate or ring. */
  trim: number;
  /** How far from this end the way lies wholly on the junction's plane, and over how far beyond that it blends back. */
  planar: number;
  blend: number;
  /** `MARKS` bits: what is painted, and whether raised strips drop to the road at this end. */
  marks: number;
}

export interface LaidWay {
  id: string;
  curve: PlanCurve;
  section: Section;
  strips: LaidStrip[];
  reference: number;
  profile: Profile;
  cant: (s: number) => number;
  start: End;
  end: End;
  /** A roundabout's ring, drawn a little above the ways it meets. */
  ring: boolean;
}

/** A way's end at a plate, as the plate draws its mouth: centre point, direction away, half widths to its right and left. */
export interface PlateArm {
  at: Point;
  away: Point;
  right: number;
  left: number;
}

export interface LaidJunction {
  id: string;
  kind: NonNullable<Junction["kind"]>;
  at: Point;
  /** Height of a level plane; the terrain's plane without. */
  y: number | undefined;
  /** How far around its centre the terrain is sampled for its plane's slope. */
  reach: number;
  /** An intersection's arms around its plate, ordered by angle; empty for other kinds. */
  plate: PlateArm[];
  gore: Gore | null;
  /** The widest way's width and the narrowest pixel size its ways draw down to (see `minPixels`). */
  width: number;
}

export interface LaidNetwork {
  ways: LaidWay[];
  junctions: LaidJunction[];
}

const RING_WIDTH = 6.5;
const BLEND = 30;
/** A through way at a ramp or turnout bends this gently onto the junction's heading. */
const THROUGH_RADIUS = 2000;

export function layNetwork(network: RoadNetwork): LaidNetwork {
  const byId = new Map<string, Junction>();
  for (const junction of network.junctions) {
    if (byId.has(junction.id)) throw new Error(`network: two junctions are named ${junction.id}`);
    byId.set(junction.id, junction);
  }
  const junctionOf = (id: string, way: number) => {
    const found = byId.get(id);
    if (!found) throw new Error(`network: way ${way} meets junction ${id}, which does not exist`);
    return found;
  };
  const ends = network.ways.map((way, i) => ({ from: junctionOf(way.from, i), to: junctionOf(way.to, i) }));
  const arms = new Map<string, Arm[]>(network.junctions.map((junction) => [junction.id, []]));
  network.ways.forEach((way, i) => {
    const { from, to } = ends[i] ?? fail(`network: no ends for way ${i}`);
    const points = [from.at, ...(way.via ?? []).map((via) => via.at), to.at];
    arms.get(from.id)?.push({ way: i, side: "start", away: legDirection(from.at, points[1] ?? to.at) });
    arms.get(to.id)?.push({ way: i, side: "end", away: legDirection(to.at, points.at(-2) ?? from.at) });
  });

  // Ramps and turnouts: which ways run through, which branches off, and the headings they meet on.
  const tangents = new Map<string, Tangent>();
  const tangentKey = (way: number, side: Side) => `${way}:${side}`;
  const splits = new Map<string, Split>();
  for (const junction of network.junctions) {
    if (junction.kind !== "ramp" && junction.kind !== "turnout") continue;
    const split = splitOf(junction, arms.get(junction.id) ?? []);
    splits.set(junction.id, split);
    const radius = junction.radius ?? (junction.kind === "ramp" ? 250 : 190);
    const towards = (away: Point, side: Side): number => (side === "start" ? Math.atan2(away[1], away[0]) : Math.atan2(-away[1], -away[0]));
    const back: Point = [-split.heading[0], -split.heading[1]];
    tangents.set(tangentKey(split.along.way, split.along.side), { heading: towards(split.heading, split.along.side), radius: THROUGH_RADIUS });
    tangents.set(tangentKey(split.opposite.way, split.opposite.side), { heading: towards(back, split.opposite.side), radius: THROUGH_RADIUS });
    tangents.set(tangentKey(split.branch.way, split.branch.side), { heading: towards(split.heading, split.branch.side), radius });
  }

  // Lay out every way but the branches, then the branches beside what they continue.
  const curves = new Array<PlanCurve | undefined>(network.ways.length);
  const strips = new Array<LaidStrip[] | undefined>(network.ways.length);
  const branches = new Map<number, Split>();
  for (const split of splits.values()) branches.set(split.branch.way, split);
  const layWay = (i: number, start: Point, end: Point) => {
    const way = network.ways[i] ?? fail(`network: no way ${i}`);
    const curve = planCurve(start, way.via ?? [], end, tangents.get(tangentKey(i, "start")), tangents.get(tangentKey(i, "end")));
    curves[i] = curve;
    strips[i] = layStrips(way.section, curve.length);
  };
  network.ways.forEach((_, i) => {
    if (branches.has(i)) return;
    const { from, to } = ends[i] ?? fail(`network: no ends for way ${i}`);
    layWay(i, from.at, to.at);
  });
  const pending = [...branches.keys()];
  while (pending.length > 0) {
    const ready = pending.findIndex((i) => {
      const split = branches.get(i);
      return split !== undefined && curves[split.opposite.way] !== undefined;
    });
    if (ready < 0) throw new Error("network: ramps and turnouts branch off each other in a cycle");
    const [i] = pending.splice(ready, 1);
    if (i === undefined) break;
    const split = branches.get(i) ?? fail(`network: no split for way ${i}`);
    const { from, to } = ends[i] ?? fail(`network: no ends for way ${i}`);
    const at = branchPoint(split, network.ways, curves, strips);
    layWay(i, split.branch.side === "start" ? at : from.at, split.branch.side === "end" ? at : to.at);
  }

  const laid: LaidWay[] = network.ways.map((way, i) => {
    const curve = curves[i] ?? fail(`network: way ${i} was not laid out`);
    const { from, to } = ends[i] ?? fail(`network: no ends for way ${i}`);
    const knots: Knot[] = [{ s: 0, y: from.y }, ...(way.via ?? []).map((via, k) => ({ s: curve.turns[k] ?? 0, y: via.y })), { s: curve.length, y: to.y }];
    const section = way.section;
    return {
      id: way.id ?? `way-${i}`,
      curve,
      section,
      strips: strips[i] ?? fail(`network: way ${i} has no strips`),
      reference: defaultReference(section),
      profile: profile(knots),
      cant: cant(curve, section.speed ?? 50, section.maxCant ?? 0),
      start: openEnd(),
      end: openEnd(),
      ring: false,
    };
  });

  const junctions: LaidJunction[] = [];
  for (const junction of network.junctions) {
    const around = arms.get(junction.id) ?? [];
    if (around.length === 0) continue;
    const kind = junction.kind ?? "intersection";
    const laidJunction: LaidJunction = { id: junction.id, kind, at: junction.at, y: junction.y, reach: 10, plate: [], gore: null, width: 0 };
    for (const arm of around) laidJunction.width = Math.max(laidJunction.width, widthOf(wayOf(laid, arm.way)));
    const split = splits.get(junction.id);
    if (split) meetSplit(laidJunction, split, laid);
    else if (kind === "roundabout") laid.push(meetRoundabout(laidJunction, junction, around, laid));
    else if (around.length === 1) {
      const [arm] = around;
      if (arm) endOf(wayOf(laid, arm.way), arm.side).junction = null;
      continue;
    } else meetIntersection(laidJunction, junction, around, laid);
    junctions.push(laidJunction);
  }
  return { ways: laid, junctions };
}

/** A ramp's or turnout's arms: `along` runs on from the branch's side, `opposite` comes from the other side. */
interface Split {
  junction: Junction;
  along: Arm;
  opposite: Arm;
  branch: Arm;
  /** Unit heading from `opposite` through the junction into `along`. */
  heading: Point;
  /** Which side of `heading` the branch lies on: 1 right, -1 left. */
  side: 1 | -1;
}

function splitOf(junction: Junction, arms: readonly Arm[]): Split {
  if (arms.length !== 3) throw new Error(`junction ${junction.id}: a ${junction.kind} joins three ways, not ${arms.length}`);
  let best: [Arm, Arm, Arm] | undefined;
  let bestDot = Infinity;
  for (let i = 0; i < 3; i++) {
    const a = arms[i];
    const b = arms[(i + 1) % 3];
    const c = arms[(i + 2) % 3];
    if (!a || !b || !c) continue;
    const d = dot(a.away, b.away);
    if (d < bestDot) {
      bestDot = d;
      best = [a, b, c];
    }
  }
  if (!best) throw new Error(`junction ${junction.id}: no through ways`);
  const [a, b, branch] = best;
  const [along, opposite] = dot(a.away, branch.away) > dot(b.away, branch.away) ? [a, b] : [b, a];
  const sum: Point = [along.away[0] - opposite.away[0], along.away[1] - opposite.away[1]];
  const length = Math.hypot(sum[0], sum[1]);
  const heading: Point = [sum[0] / length, sum[1] / length];
  const side = cross(heading, branch.away) >= 0 ? 1 : -1;
  return { junction, along, opposite, branch, heading, side };
}

/**
 * Where the branch meets the junction: beside the opposite way's outermost strip on the branch's side, at its inner
 * edge for a ramp, which the branch's lane continues, or at its middle for a turnout, whose track the branch continues.
 */
function branchPoint(split: Split, ways: readonly Way[], curves: readonly (PlanCurve | undefined)[], strips: readonly (LaidStrip[] | undefined)[]): Point {
  const { opposite } = split;
  const curve = curves[opposite.way] ?? fail(`network: way ${opposite.way} was not laid out`);
  const laid = strips[opposite.way] ?? fail(`network: way ${opposite.way} has no strips`);
  const section = ways[opposite.way]?.section ?? fail(`network: no way ${opposite.way}`);
  const s = endStation(opposite.side, curve);
  // The opposite way travels along `heading` where it ends at the junction, against it where it starts there.
  const side = opposite.side === "end" ? split.side : -split.side;
  const offsets = boundaries(laid, defaultReference(section), s);
  const present = laid.map((_, i) => ({ i, width: (offsets[i + 1] ?? 0) - (offsets[i] ?? 0) })).filter(({ width }) => width > 0.01);
  const outer = side > 0 ? present.at(-1) : present[0];
  if (!outer) throw new Error(`junction ${split.junction.id}: the way it branches from has no strips there`);
  const inner = offsets[side > 0 ? outer.i : outer.i + 1] ?? 0;
  const middle = ((offsets[outer.i] ?? 0) + (offsets[outer.i + 1] ?? 0)) / 2;
  const offset = split.junction.kind === "turnout" ? middle : inner;
  const [x, z] = curve.point(s);
  const heading = curve.heading(s);
  const [rx, rz] = rightOf([Math.cos(heading), Math.sin(heading)]);
  return [x + rx * offset, z + rz * offset];
}

function meetSplit(junction: LaidJunction, split: Split, ways: LaidWay[]): void {
  let planar = 30;
  if (split.junction.kind === "ramp") {
    const along = wayOf(ways, split.along.way);
    const branch = wayOf(ways, split.branch.way);
    // `along` travels along `heading` where it starts at the junction; the branch lies on `side` of it there.
    const throughFacing = split.along.side === "start" ? split.side : flip(split.side);
    const branchFacing = split.branch.side === "start" ? flip(split.side) : split.side;
    const through: GoreEdge = { way: along, side: split.along.side, facing: throughFacing };
    const edge: GoreEdge = { way: branch, side: split.branch.side, facing: branchFacing };
    junction.gore = goreBetween(through, edge, junction.id);
    planar = junction.gore.length + 15;
  }
  junction.reach = Math.max(10, planar / 2);
  for (const arm of [split.along, split.opposite, split.branch]) {
    Object.assign(endOf(wayOf(ways, arm.way), arm.side), { junction, trim: 0, planar, blend: 40, marks: 0 });
  }
}

function meetRoundabout(junction: LaidJunction, authored: Junction, arms: readonly Arm[], ways: LaidWay[]): LaidWay {
  const radius = authored.radius ?? 14;
  const inner = radius - RING_WIDTH;
  if (inner < 3) throw new Error(`junction ${authored.id}: a roundabout's radius must exceed ${RING_WIDTH + 3} m`);
  junction.reach = radius;
  const crossings = authored.crossings ? MARKS.zebra : 0;
  for (const arm of arms) {
    const way = wayOf(ways, arm.way);
    const half = halfWidth(way, endStation(arm.side, way.curve));
    if (half >= radius) throw new Error(`junction ${authored.id}: a way ${2 * half} m wide is too wide for a roundabout of radius ${radius}`);
    const trim = Math.sqrt(radius * radius - half * half) - 0.4;
    Object.assign(endOf(way, arm.side), { junction, trim, planar: trim, blend: BLEND, marks: MARKS.yield | MARKS.drop | crossings });
  }
  const section: Section = {
    strips: [
      { kind: "island", width: inner },
      { kind: "lane", width: RING_WIDTH },
    ],
    markings: [null, markings.edge, null],
    reference: 1,
    extrusions: [{ outline: kerbOutline, at: 1, color: 0x9a978f, roughness: 0.85 }],
  };
  const curve = PlanCurve.circle(junction.at, inner);
  const end = (): End => ({ junction, trim: 0, planar: FAR, blend: BLEND, marks: 0 });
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
const kerbOutline: readonly Point[] = [
  [-0.18, 0.17],
  [0, 0.17],
  [0, 0],
];

function meetIntersection(junction: LaidJunction, authored: Junction, arms: readonly Arm[], ways: LaidWay[]): void {
  const sorted = [...arms].sort((a, b) => Math.atan2(a.away[1], a.away[0]) - Math.atan2(b.away[1], b.away[0]));
  const half = sorted.map((arm) => halvesOf(wayOf(ways, arm.way), arm.side, endStation(arm.side, wayOf(ways, arm.way).curve)));
  // Two ways meeting head on continue into each other: no plate, nothing cut back.
  const [first, second] = sorted;
  if (sorted.length === 2 && first && second && dot(first.away, second.away) < -0.98) {
    for (const arm of sorted) Object.assign(endOf(wayOf(ways, arm.way), arm.side), { junction, trim: 0, planar: 0, blend: BLEND, marks: 0 });
    return;
  }
  // Cut each way back until its edges clear its neighbours', plus a corner.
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
    const { right, left } = halvesOf(way, arm.side, s);
    junction.plate.push({ at: way.curve.point(s), away: awayAt(arm.side, way.curve, s), right, left });
    junction.reach = Math.max(junction.reach, trim);
  });
}

/** Half widths of `way` at station `s`, to the right and left of the direction away from the junction at its `side`. */
function halvesOf(way: LaidWay, side: Side, s: number): { right: number; left: number } {
  const offsets = boundaries(way.strips, way.reference, s);
  const right = Math.max(...offsets);
  const left = -Math.min(...offsets);
  return side === "start" ? { right, left } : { right: left, left: right };
}

const halfWidth = (way: LaidWay, s: number): number => {
  const { right, left } = halvesOf(way, "start", s);
  return Math.max(right, left);
};

/** A way's widest full width, every strip at its width. */
export const widthOf = (way: LaidWay): number => way.strips.reduce((sum, strip) => sum + strip.width, 0);

const flip = (side: 1 | -1): 1 | -1 => (side > 0 ? -1 : 1);

const openEnd = (): End => ({ junction: null, trim: 0, planar: 0, blend: BLEND, marks: 0 });

const endOf = (way: LaidWay, side: Side): End => (side === "start" ? way.start : way.end);

const wayOf = (ways: readonly LaidWay[], i: number): LaidWay => ways[i] ?? fail(`network: no way ${i}`);

function fail(message: string): never {
  throw new Error(message);
}
