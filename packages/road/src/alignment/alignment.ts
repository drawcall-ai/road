import { Vector3 } from "three/webgpu";
import { bezierPoint, bezierTangent } from "./bezier.js";
import { boundaries, RAISE, RING_LIFT, smoothstep, stripWidth, UNDER, type LaidStrip } from "./section.js";
import { drawnRange, lagrange, type Segment } from "./segments.js";
import { END_FLAGS, bedOf, leftOf, widthOf, type End, type LaidJunction, type LaidWay } from "../layout/laid.js";
import type { StripKind } from "../network/types.js";
import { CLEARANCE, flatTerrain, type Terrain } from "../terrain.js";

// The CPU specification of a way's surface: where a station and an offset lie, from its segments as the GPU gets them.
// gpu/alignment.ts and gpu/junction.ts write the same in TSL, their functions named alike, and a test compares them.

/** A junction's plane: height at its centre and slope along x and z. */
type Plane = readonly [y: number, gx: number, gz: number];

/** The plane of `junction` on `terrain`: level at its height, or through the terrain at its centre with the terrain's mean slope there. */
export function planeOf({ at: [x, z], y, reach }: LaidJunction, terrain: Terrain): Plane {
  if (y !== undefined) return [y, 0, 0];
  const h = (dx: number, dz: number) => terrain.height(x + dx, z + dz);
  return [h(0, 0) + CLEARANCE, (h(reach, 0) - h(-reach, 0)) / (2 * reach), (h(0, reach) - h(0, -reach)) / (2 * reach)];
}

/** The height of `junction`'s bed (see `bedOf`) at (x, z). */
export function junctionHeight(junction: LaidJunction, terrain: Terrain, x: number, z: number): number {
  if (bedOf(junction) === "ground") return terrain.height(x, z) + CLEARANCE;
  const [y, gx, gz] = planeOf(junction, terrain);
  return y + gx * (x - junction.at[0]) + gz * (z - junction.at[1]);
}

/** The normal of `junction`'s surface at (x, z). */
export function junctionNormal(junction: LaidJunction, terrain: Terrain, x: number, z: number): Vector3 {
  const [, gx, gz] =
    bedOf(junction) === "ground"
      ? [0, (terrain.height(x + 1, z) - terrain.height(x - 1, z)) / 2, (terrain.height(x, z + 1) - terrain.height(x, z - 1)) / 2]
      : planeOf(junction, terrain);
  return new Vector3(-gx, 1, -gz).normalize();
}

/** The kind of the strip under `offset` at station `s`: the first whose span holds it; null for none. */
export function kindAt(strips: readonly LaidStrip[], reference: number, s: number, offset: number): StripKind | null {
  const offsets = boundaries(strips, reference, s);
  const strip = strips.find((strip, k) => stripWidth(strip, s) > 0 && offset >= (offsets[k] ?? 0) && offset <= (offsets[k + 1] ?? 0));
  return strip?.kind ?? null;
}

/** How far a strip of `kind` stands above the way. */
export const raiseOf = (kind: StripKind | null): number => (kind ? RAISE[kind] : 0);

/** How much the plane of the junction at `end` counts at station `s` of a way of `length`, `from` its start or end. */
export function endWeight(end: End, s: number, length: number, from: "start" | "end"): number {
  if (!end.junction) return 0;
  const d = from === "start" ? s : length - s;
  return 1 - smoothstep(end.planar, end.planar + end.blend, d);
}

/** How much of a raised strip's height remains at station `s`: kerbs drop to the road where a way enters a plate or ring. */
export function dropOf({ start, end, curve }: LaidWay, s: number): number {
  const at = (e: End, d: number) => (e.flags & END_FLAGS.drop ? smoothstep(e.trim, e.trim + 2, d) : 1);
  return at(start, s) * at(end, curve.length - s);
}

/** A point on a way's surface and its frame: along the way (with its grade), up from the surface, and to the right. */
export interface RoadFrame {
  position: Vector3;
  tangent: Vector3;
  normal: Vector3;
  right: Vector3;
}

/** A way's alignment, at the finest level of detail: plan curve, elevation and cant, and its section. */
export class Alignment {
  /** @internal */
  constructor(
    private readonly way: LaidWay,
    private readonly segments: readonly Segment[],
  ) {}

  /** The stations the way's surface spans: from where it leaves its start junction's plate to where it reaches its end's. */
  get drawn(): [number, number] {
    return drawnRange(this.way);
  }

  /** The offsets of its strip boundaries at `station`, left to right, as `Section.markings` numbers them. */
  boundaries(station: number): number[] {
    return boundaries(this.way.strips, this.way.reference, station);
  }

  /**
   * The surface at `station`, `offset` metres right of the way's curve, on `terrain` (level at 0 by default, as a
   * `Roads` draws without one): on a raised strip, its raised surface. Stations outside `drawn` are clamped to it.
   */
  sample(station: number, offset: number, terrain: Terrain = flatTerrain): RoadFrame {
    const { way } = this;
    const [first, last] = this.drawn;
    const s = Math.min(Math.max(station, first), last);
    const segment = this.segmentAt(s);
    const { bezier, s0, length } = segment;
    const u = Math.min(Math.max((s - s0) / length, 0), 1);
    const [left, across] = [leftOf(way), widthOf(way) - leftOf(way)];
    const reference = (v: number) => {
      const [x, z] = bezierPoint(bezier, v);
      const [dx, dz] = bezierTangent(bezier, v);
      const cant = lagrange(segment.cant, v);
      // Where it follows the ground, it keeps clear of it at its curve and at both edges, as the cant turns them.
      const edges = Math.max(terrain.height(x + dz * left, z - dx * left) + cant * left, terrain.height(x - dz * across, z + dx * across) - cant * across);
      const ground = Math.max(terrain.height(x, z), edges) + CLEARANCE;
      return ground + (lagrange(segment.height, v) - ground) * lagrange(segment.weight, v);
    };
    const [px, pz] = bezierPoint(bezier, u);
    const [tx, tz] = bezierTangent(bezier, u);
    const [rx, rz] = [-tz, tx];
    const cant = lagrange(segment.cant, u);
    const x = px + rx * offset;
    const z = pz + rz * offset;
    const [before, after] = [Math.max(u - 1 / length, 0), Math.min(u + 1 / length, 1)];
    const grade = (reference(after) - reference(before)) / ((after - before) * length);
    let height = reference(u) + cant * offset;
    const normal = new Vector3(-rx * cant - tx * grade, 1, -rz * cant - tz * grade).normalize();
    for (const [end, from] of [
      [way.start, "start"],
      [way.end, "end"],
    ] as const) {
      const w = endWeight(end, s, way.curve.length, from);
      if (!end.junction || w <= 0) continue;
      height += (junctionHeight(end.junction, terrain, x, z) - height) * w;
      normal.lerp(junctionNormal(end.junction, terrain, x, z), w).normalize();
    }
    if (way.ring) height += RING_LIFT;
    for (const [end, from] of [
      [way.start, "start"],
      [way.end, "end"],
    ] as const)
      if (end.flags & END_FLAGS.under) height -= UNDER * endWeight(end, s, way.curve.length, from);
    height += raiseOf(kindAt(way.strips, way.reference, s, offset)) * dropOf(way, s);
    const tangent = new Vector3(tx, grade, tz);
    tangent.addScaledVector(normal, -tangent.dot(normal)).normalize();
    return { position: new Vector3(x, height, z), tangent, normal, right: new Vector3().crossVectors(tangent, normal) };
  }

  private segmentAt(s: number): Segment {
    const { segments } = this;
    let low = 0;
    let high = segments.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((segments[mid]?.s0 ?? 0) <= s) low = mid;
      else high = mid - 1;
    }
    const found = segments[low];
    if (!found) throw new Error(`Alignment ${this.way.id}: it has no surface to sample`);
    return found;
  }
}
