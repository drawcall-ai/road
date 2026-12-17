import { Vector3 } from "three/webgpu";
import { bezierPoint, bezierTangent } from "./bezier.js";
import { boundaries, RAISE, smoothstep, stripWidth } from "./section.js";
import { drawnRange, lagrange, type Segment } from "./segments.js";
import { MARKS, type End, type LaidJunction, type LaidWay } from "../layout/laid.js";
import { CLEARANCE, type Terrain } from "../terrain.js";

// The CPU specification of a way's surface: where a station and an offset lie, from its segments as the GPU gets them.
// gpu/spec.ts writes the same in TSL, and a test compares the two.

/** A junction's plane: height at its centre and slope along x and z. */
export type Plane = readonly [y: number, gx: number, gz: number];

/** The plane of `junction` on `terrain`: level at its height, or through the terrain at its centre with the terrain's mean slope there. */
export function planeOf({ at: [x, z], y, reach }: LaidJunction, terrain: Terrain): Plane {
  if (y !== undefined) return [y, 0, 0];
  const h = (dx: number, dz: number) => terrain.height(x + dx, z + dz);
  return [h(0, 0) + CLEARANCE, (h(reach, 0) - h(-reach, 0)) / (2 * reach), (h(0, reach) - h(0, -reach)) / (2 * reach)];
}

/** How much the plane of the junction at `end` counts at station `s` of a way of `length`, `from` its start or end. */
export function endWeight(end: End, s: number, length: number, from: "start" | "end"): number {
  if (!end.junction) return 0;
  const d = from === "start" ? s : length - s;
  return 1 - smoothstep(end.planar, end.planar + end.blend, d);
}

/** How much of a raised strip's height remains at station `s`: kerbs drop to the road where a way enters a plate or ring. */
export function dropOf({ start, end, curve }: LaidWay, s: number): number {
  const at = (e: End, d: number) => (e.marks & MARKS.drop ? smoothstep(e.trim, e.trim + 2, d) : 1);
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
  constructor(
    private readonly way: LaidWay,
    private readonly segments: readonly Segment[],
  ) {}

  get id(): string {
    return this.way.id;
  }

  /** The stations the way's surface spans: from where it leaves its start junction's plate to where it reaches its end's. */
  get drawn(): [number, number] {
    return drawnRange(this.way);
  }

  /** The offsets of its strip boundaries at `station`, left to right, as `Section.markings` numbers them. */
  boundaries(station: number): number[] {
    return boundaries(this.way.strips, this.way.reference, station);
  }

  /**
   * The surface at `station`, `offset` metres right of the way's curve, on `terrain`: on a raised strip, its raised
   * surface. Stations outside `drawn` are clamped to it.
   */
  sample(station: number, offset: number, terrain: Terrain): RoadFrame {
    const { way } = this;
    const [first, last] = this.drawn;
    const s = Math.min(Math.max(station, first), last);
    const segment = this.segmentAt(s);
    const { bezier, s0, length } = segment;
    const u = Math.min(Math.max((s - s0) / length, 0), 1);
    const reference = (v: number) => {
      const [x, z] = bezierPoint(bezier, v);
      const ground = terrain.height(x, z) + CLEARANCE;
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
      const [y, gx, gz] = planeOf(end.junction, terrain);
      const [cx, cz] = end.junction.at;
      height += (y + gx * (x - cx) + gz * (z - cz) - height) * w;
      normal.lerp(new Vector3(-gx, 1, -gz).normalize(), w).normalize();
    }
    height += this.raiseAt(s, offset) * dropOf(way, s);
    const tangent = new Vector3(tx, grade, tz);
    tangent.addScaledVector(normal, -tangent.dot(normal)).normalize();
    return { position: new Vector3(x, height, z), tangent, normal, right: new Vector3().crossVectors(tangent, normal) };
  }

  private raiseAt(s: number, offset: number): number {
    const { strips, reference } = this.way;
    const offsets = boundaries(strips, reference, s);
    const i = strips.findIndex((strip, k) => stripWidth(strip, s) > 0 && offset >= (offsets[k] ?? 0) && offset <= (offsets[k + 1] ?? 0));
    const strip = strips[i];
    return strip ? RAISE[strip.kind] : 0;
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
