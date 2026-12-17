import type { Junction, Point, Section } from "../network/types.js";
import type { PlanCurve } from "../alignment/curve.js";
import { boundaries, type LaidStrip } from "../alignment/section.js";
import type { Profile } from "../alignment/profile.js";
import type { Side } from "./arms.js";
import type { Gore } from "./gore.js";

// The network laid out: every way's plan curve, strips, elevation and cant, and how each of its ends meets its
// junction; every junction's plane, plate and gore.

/** What a way's end has, as bits: its end markings, raised strips dropping to the road, and lying under the way it leaves. */
export const END_FLAGS = { stop: 1, yield: 2, zebra: 4, arrows: 8, drop: 16, under: 32 } as const;

/** How a way's end meets its junction. */
export interface End {
  /** None for a dead end, where nothing blends. */
  junction: LaidJunction | null;
  /** How far from this end the way's surface starts, cut back for the junction's plate or ring. */
  trim: number;
  /** How far from this end the way lies wholly on the junction's plane, and over how far beyond that it blends back. */
  planar: number;
  blend: number;
  /**
   * `END_FLAGS` bits: what is painted, whether raised strips drop to the road at this end, and whether the way lies just
   * under the one it leaves there, as a turnout's branch does under the track it shares at first.
   */
  flags: number;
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
interface PlateArm {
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
  /** How far around its centre its ways meet it: its extent, and how far the terrain is sampled for a tilted plane's slope. */
  reach: number;
  /** An intersection's arms around its plate, ordered by angle; empty for other kinds. */
  plate: PlateArm[];
  gore: Gore | null;
  /** The widest way's width, which sizes it on screen. */
  width: number;
}

export interface LaidNetwork {
  ways: LaidWay[];
  junctions: LaidJunction[];
}

/**
 * What a junction's ways meet on near it, its bed: a level plane at its `y`; else, for a ramp or turnout, whose ways
 * run on it for a long stretch, the ground itself; else a plane tilted through the terrain around it.
 */
export function bedOf({ y, kind }: LaidJunction): "level" | "ground" | "tilted" {
  if (y !== undefined) return "level";
  return kind === "ramp" || kind === "turnout" ? "ground" : "tilted";
}

/** Over how far a way blends from a junction's surface back to its own elevation. */
export const BLEND = 30;

/** A way's widest full width, every strip at its width. */
export const widthOf = (way: LaidWay): number => way.strips.reduce((sum, strip) => sum + strip.width, 0);

/** How far `way`'s left edge lies from its curve, every strip at its full width. */
export function leftOf({ strips, reference }: LaidWay): number {
  const i = Math.floor(reference);
  return strips.slice(0, i).reduce((sum, strip) => sum + strip.width, 0) + (strips[i]?.width ?? 0) * (reference - i);
}

/**
 * How far a way that follows the terrain rises where it is canted, so that its low edge, `left` metres left of its
 * curve or `width - left` right of it, keeps its clearance above the ground: as `liftNode` on the GPU.
 */
export const liftOf = (cant: number, left: number, width: number): number => Math.max(0, cant * left, -cant * (width - left));

/** Half widths of `way` at station `s`, to the right and left of the direction away from the junction at its `side`. */
export function halvesOf(way: LaidWay, side: Side, s: number): { right: number; left: number } {
  const offsets = boundaries(way.strips, way.reference, s);
  const right = Math.max(...offsets);
  const left = -Math.min(...offsets);
  return side === "start" ? { right, left } : { right: left, left: right };
}

export const endOf = (way: LaidWay, side: Side): End => (side === "start" ? way.start : way.end);

export const wayAt = (ways: readonly LaidWay[], i: number): LaidWay => ways[i] ?? fail(`network: no way ${i}`);

export function fail(message: string): never {
  throw new Error(message);
}
