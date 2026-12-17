import type { Junction, Point, RoadNetwork } from "../network/types.js";
import { planCurve, type PlanCurve, type Tangent } from "../alignment/curve.js";
import { defaultReference, layStrips, type LaidStrip } from "../alignment/section.js";
import { cant, profile, type Knot } from "../alignment/profile.js";
import { legDirection, type Arm, type Side } from "./arms.js";
import { BLEND, fail, wayAt, widthOf, type LaidJunction, type LaidNetwork, type LaidWay } from "./laid.js";
import { branchPoint, meetSplit, splitOf, tangentsOf, type Split } from "./split.js";
import { meetRoundabout } from "./roundabout.js";
import { meetIntersection } from "./intersection.js";

// Laying out a network: every way's plan curve, then how it meets its junctions. Ways at ramps and turnouts meet on
// tangents, and a branch starts where the strip it continues ends, so branches are laid out after the ways they
// branch from.

export function layNetwork(network: RoadNetwork): LaidNetwork {
  const byId = new Map<string, Junction>();
  for (const junction of network.junctions) {
    if (byId.has(junction.id)) throw new Error(`network: two junctions are named ${junction.id}`);
    byId.set(junction.id, junction);
  }
  const junctionOf = (id: string, way: number) => byId.get(id) ?? fail(`network: way ${way} meets junction ${id}, which does not exist`);
  const ends = network.ways.map((way, i) => ({ from: junctionOf(way.from, i), to: junctionOf(way.to, i) }));
  const endsOf = (i: number) => ends[i] ?? fail(`network: no ends for way ${i}`);
  const arms = new Map<string, Arm[]>(network.junctions.map((junction) => [junction.id, []]));
  network.ways.forEach((way, i) => {
    const { from, to } = endsOf(i);
    const points: Point[] = [from.at, ...(way.via ?? []).map((via) => via.at), to.at];
    arms.get(from.id)?.push({ way: i, side: "start", away: legDirection(from.at, points[1] ?? to.at) });
    arms.get(to.id)?.push({ way: i, side: "end", away: legDirection(to.at, points.at(-2) ?? from.at) });
  });

  const splits = new Map<string, Split>();
  const tangents = new Map<string, Tangent>();
  const key = (way: number, side: Side) => `${way} ${side}`;
  for (const junction of network.junctions) {
    if (junction.kind !== "ramp" && junction.kind !== "turnout") continue;
    const split = splitOf(junction, arms.get(junction.id) ?? []);
    splits.set(junction.id, split);
    for (const { way, side, tangent } of tangentsOf(split)) tangents.set(key(way, side), tangent);
  }
  // A way may branch at both its ends, as a connector from one motorway to another does.
  const branches = new Map<number, Split[]>();
  for (const split of splits.values()) branches.set(split.branch.way, [...(branches.get(split.branch.way) ?? []), split]);

  const curves = new Array<PlanCurve | undefined>(network.ways.length);
  const strips = new Array<LaidStrip[] | undefined>(network.ways.length);
  const layWay = (i: number, start: Point, end: Point) => {
    const way = network.ways[i] ?? fail(`network: no way ${i}`);
    curves[i] = planCurve(start, way.via ?? [], end, tangents.get(key(i, "start")), tangents.get(key(i, "end")));
    strips[i] = layStrips(way.section, curves[i].length);
  };
  network.ways.forEach((_, i) => branches.has(i) || layWay(i, endsOf(i).from.at, endsOf(i).to.at));
  const pending = [...branches.keys()];
  const splitsOf = (i: number) => branches.get(i) ?? fail(`network: no split for way ${i}`);
  while (pending.length > 0) {
    // A branch is laid once every way it branches from is.
    const ready = pending.findIndex((i) => splitsOf(i).every((split) => curves[split.opposite.way] !== undefined));
    if (ready < 0) throw new Error("network: ramps and turnouts branch off each other in a cycle");
    const i = pending.splice(ready, 1)[0] ?? fail("network: no branch is ready");
    const laidOut = (i: number) => fail(`network: way ${i} was not laid out before its branch`);
    const pointAt = (side: Side, junction: Point): Point => {
      const split = splitsOf(i).find((candidate) => candidate.branch.side === side);
      if (!split) return junction;
      const opposite = split.opposite.way;
      const section = network.ways[opposite]?.section ?? fail(`network: no way ${opposite}`);
      return branchPoint(split, curves[opposite] ?? laidOut(opposite), strips[opposite] ?? laidOut(opposite), defaultReference(section));
    };
    const { from, to } = endsOf(i);
    layWay(i, pointAt("start", from.at), pointAt("end", to.at));
  }

  const ways: LaidWay[] = network.ways.map((way, i) => {
    const curve = curves[i] ?? fail(`network: way ${i} was not laid out`);
    const { from, to } = endsOf(i);
    const knots: Knot[] = [{ s: 0, y: from.y }, ...(way.via ?? []).map((via, k) => ({ s: curve.turns[k] ?? 0, y: via.y })), { s: curve.length, y: to.y }];
    const open = () => ({ junction: null, trim: 0, planar: 0, blend: BLEND, flags: 0 });
    return {
      id: way.id ?? `way-${i}`,
      curve,
      section: way.section,
      strips: strips[i] ?? fail(`network: way ${i} has no strips`),
      reference: defaultReference(way.section),
      profile: profile(knots),
      cant: cant(curve, way.section.speed ?? 50, way.section.maxCant ?? 0),
      start: open(),
      end: open(),
      ring: false,
    };
  });

  const junctions: LaidJunction[] = [];
  for (const junction of network.junctions) {
    const around = arms.get(junction.id) ?? [];
    const kind = junction.kind ?? "intersection";
    if (junction.control !== undefined && kind !== "intersection") throw new Error(`junction ${junction.id}: only an intersection takes a control`);
    if (junction.crossings && kind !== "intersection" && kind !== "roundabout")
      throw new Error(`junction ${junction.id}: only an intersection or roundabout takes crossings`);
    // A dead end meets no plane: the way's own elevation holds to its end. A roundabout turns it, as a turning circle.
    if (around.length < 2 && kind !== "roundabout") {
      if (junction.control !== undefined || junction.crossings) throw new Error(`junction ${junction.id}: a dead end takes no control or crossings`);
      continue;
    }
    if (around.length === 0) throw new Error(`junction ${junction.id}: a roundabout joins at least one way`);
    const width = Math.max(...around.map((arm) => widthOf(wayAt(ways, arm.way))));
    const laid: LaidJunction = { id: junction.id, kind, at: junction.at, y: junction.y, reach: 10, plate: [], gore: null, width };
    const split = splits.get(junction.id);
    if (split) meetSplit(laid, split, ways);
    else if (kind === "roundabout") ways.push(meetRoundabout(laid, junction, around, ways));
    else meetIntersection(laid, junction, around, ways);
    junctions.push(laid);
  }
  // Junctions closer together than their plates and rings reach would leave nothing of the way between them.
  network.ways.forEach(({ from, to }, i) => {
    const { id, start, end, curve } = wayAt(ways, i);
    const taken = start.trim + end.trim;
    if (taken > 0.9 * curve.length)
      throw new Error(`network: way ${id} is too short for the ${taken.toFixed(1)} m its junctions take; move ${from} and ${to} apart`);
  });
  return { ways, junctions };
}
