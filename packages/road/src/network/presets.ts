import { markings } from "./markings.js";
import { RAISE } from "../alignment/section.js";
import type { Extrusion, Marking, OutlinePoint, Repeat, Section, Station, Strip } from "./types.js";

// Sections of German roads and railways, built from strips, markings, extrusions and repeats. Each returns a fresh
// Section the app may change before handing it to a way.

export interface StreetOptions {
  /** Lanes in each direction; 1 by default. */
  lanes?: number;
  /** Sidewalk width on each side, 0 for none; 2.5 by default. */
  sidewalk?: number;
  /** Cycle lane width on each side, 0 for none; 0 by default. */
  cycle?: number;
  /** Spacing of lamp posts on alternate sidewalks, named `lamp`, 0 for none; 30 by default. */
  lamps?: number;
}

/**
 * A town street: lanes in both directions split by a dashed line, optional cycle lanes, and raised sidewalks behind
 * kerbs carrying lamp posts. Lamp posts face the street with their -x.
 */
export function street({ lanes = 1, sidewalk = 2.5, cycle = 0, lamps = 30 }: StreetOptions = {}): Section {
  const strips: Strip[] = [];
  const marks: (Marking | null)[] = [null];
  const add = (strip: Strip, right: Marking | null) => {
    strips.push(strip);
    marks.push(right);
  };
  if (sidewalk > 0) add({ kind: "sidewalk", width: sidewalk }, null);
  if (cycle > 0) add({ kind: "cycle", width: cycle }, markings.edge);
  for (let i = 0; i < lanes; i++)
    add({ kind: "lane", width: 3.25, direction: -1 }, i === lanes - 1 ? (lanes > 1 ? markings.double : markings.lane) : markings.lane);
  for (let i = 0; i < lanes; i++) add({ kind: "lane", width: 3.25, direction: 1 }, i === lanes - 1 ? null : markings.lane);
  if (cycle > 0) {
    marks[marks.length - 1] = markings.edge;
    add({ kind: "cycle", width: cycle }, null);
  }
  if (sidewalk > 0) add({ kind: "sidewalk", width: sidewalk }, null);
  const extrusions: Extrusion[] = [];
  const repeats: Repeat[] = [];
  if (sidewalk > 0) {
    extrusions.push(kerb(1, 1), kerb(strips.length - 1, -1));
    if (lamps > 0) {
      repeats.push({ name: "lamp", spacing: lamps, boundary: 1, offset: -0.5, extent: 6, turn: Math.PI });
      repeats.push({ name: "lamp", spacing: lamps, phase: lamps / 2, boundary: strips.length - 1, offset: 0.5, extent: 6 });
    }
  }
  return { strips, markings: marks, extrusions, repeats, speed: 50, maxCant: 0.025 };
}

export interface MotorwayOptions {
  /** Lanes in each direction; 3 by default. */
  lanes?: number;
  /**
   * An extra lane outside the right carriageway's lanes, an exit's or an entry's, present from `from` or up to `to`;
   * the hard shoulder gives way to it, so give one of the two.
   */
  extra?: { from: Station; to?: never } | { to: Station; from?: never };
  /**
   * Where the right hard shoulder starts and ends, as beside a gore; along the whole way by default. The right guard
   * rail runs where the shoulder is whole.
   */
  shoulder?: { from?: Station; to?: Station };
}

/**
 * A dual carriageway: 3.75 m lanes, hard shoulders, a grass median with a concrete safety wall, steel guard rails on
 * both edges on posts named `guard post` every 2 m, and delineator posts named `post` every 50 m. The way's direction
 * is the right carriageway's.
 */
export function motorway({ lanes = 3, extra, shoulder }: MotorwayOptions = {}): Section {
  const strips: Strip[] = [];
  const marks: (Marking | null)[] = [null];
  const add = (strip: Strip, right: Marking | null) => {
    strips.push(strip);
    marks.push(right);
  };
  add({ kind: "shoulder", width: 2.5 }, markings.motorwayEdge);
  for (let i = 0; i < lanes; i++) add({ kind: "lane", width: 3.75, direction: -1 }, i === lanes - 1 ? markings.edge : markings.motorwayLane);
  add({ kind: "shoulder", width: 0.75 }, null);
  add({ kind: "median", width: 2.5 }, null);
  add({ kind: "shoulder", width: 0.75 }, markings.edge);
  for (let i = 0; i < lanes; i++)
    add({ kind: "lane", width: 3.75, direction: 1 }, i === lanes - 1 ? (extra ? markings.exit : markings.motorwayEdge) : markings.motorwayLane);
  if (extra) add({ kind: "lane", width: 3.75, direction: 1, ...extra }, markings.motorwayEdge);
  const right: Strip = { kind: "shoulder", width: 2.5 };
  if (extra?.from !== undefined) Object.assign(right, { to: extra.from });
  if (extra?.to !== undefined) Object.assign(right, { from: extra.to });
  if (shoulder !== undefined) {
    if (extra) throw new Error("motorway: give the right hard shoulder its own stretch or an extra lane, not both");
    Object.assign(right, shoulder);
  }
  add(right, null);
  const median = lanes + 2;
  // Where the right shoulder is whole: after its taper in, before its taper out.
  const whole = { from: last(shoulder?.from), to: first(shoulder?.to) };
  const rails = [guardRail(0, -1), guardRail(strips.length, 1, whole)];
  return {
    strips,
    markings: marks,
    reference: median + 0.5,
    extrusions: [wall(median + 0.5), ...rails.map(([rail]) => rail)],
    repeats: [
      { name: "post", spacing: 50, boundary: 0, extent: 1, turn: Math.PI },
      { name: "post", spacing: 50, boundary: strips.length, extent: 1 },
      ...rails.map(([, posts]) => posts),
    ],
    speed: 120,
    maxCant: 0.06,
  };
}

export interface RampOptions {
  /** The side of the through way the ramp lies on; `right` by default. */
  side?: "left" | "right";
}

/**
 * A one-lane motorway ramp for a `ramp` junction: its curve runs along the lane's edge facing the through way, so that
 * the junction can lay it beside the lane it continues. Its shoulder widens over its first 60 m and narrows over its
 * last, where it meets lanes without one; a guard rail runs along its outer edge, away from the gore.
 */
export function ramp({ side = "right" }: RampOptions = {}): Section {
  const lane: Strip = { kind: "lane", width: 3.75, direction: 1 };
  const shoulder: Strip = { kind: "shoulder", width: 1.5, from: [0, 60], to: [-61, -1] };
  const strips = side === "right" ? [lane, shoulder] : [shoulder, lane];
  const marks = side === "right" ? [markings.motorwayEdge, markings.motorwayEdge, null] : [null, markings.motorwayEdge, markings.motorwayEdge];
  const [rail, posts] = side === "right" ? guardRail(2, 1) : guardRail(0, -1);
  return {
    strips,
    markings: marks,
    reference: side === "right" ? 0 : 2,
    extrusions: [rail],
    repeats: [posts],
    speed: 60,
    maxCant: 0.06,
  };
}

/**
 * Standard-gauge track as `track` lays it, which a track strip's surface also paints, to show it from afar: each rail's
 * centre from the track's, a rail's width, and sleepers every `spacing` metres from the way's start, `length` across
 * and `width` along.
 */
export const TRACK = { rail: 0.75, railWidth: 0.08, sleepers: { spacing: 0.6, length: 2.6, width: 0.26 } } as const;

export interface TrackOptions {
  /** Parallel tracks, 4 m apart; 1 by default. */
  tracks?: number;
  /** Catenary masts named `mast` every 60 m beside the outer tracks; true by default. */
  electrified?: boolean;
}

/**
 * Standard-gauge track on ballast between verges: two rails per track, sleepers named `sleeper` every 0.6 m, which
 * follow the track's cant, and optionally catenary masts in the verges, 2.6 m from the outer tracks' centres. The
 * curve runs along the middle track, or between the middle two.
 */
export function track({ tracks = 1, electrified = true }: TrackOptions = {}): Section {
  const verge: Strip = { kind: "verge", width: 1.2 };
  const strips: Strip[] = [verge, ...Array.from({ length: tracks }, (): Strip => ({ kind: "track", width: 4 })), { ...verge }];
  const extrusions: Extrusion[] = [];
  const repeats: Repeat[] = [];
  for (let i = 0; i < tracks; i++) {
    const centre = i + 1.5;
    extrusions.push(rail(centre, -TRACK.rail), rail(centre, TRACK.rail));
    repeats.push({ name: "sleeper", spacing: TRACK.sleepers.spacing, boundary: centre, extent: 1.4, upright: false });
  }
  if (electrified) {
    repeats.push({ name: "mast", spacing: 60, boundary: 0.5, extent: 8, turn: Math.PI });
    if (tracks > 1) repeats.push({ name: "mast", spacing: 60, boundary: tracks + 1.5, extent: 8 });
  }
  return { strips, extrusions, repeats, speed: 160, maxCant: 0.1 };
}

/**
 * A kerb along `boundary`, `height` above the road, facing the lane on its `side` side: -1 when the lane lies to its
 * left. It stands 2 cm above a sidewalk by default.
 */
export function kerb(boundary: number, side: -1 | 1, height = RAISE.sidewalk + 0.02): Extrusion {
  const outline: OutlinePoint[] = [
    [0, 0],
    [0, height],
    [0.18, height],
  ];
  return { outline: side < 0 ? outline : mirror(outline), boundary, color: 0x9a978f, roughness: 0.85 };
}

/** A steel rail sitting on the sleepers, `offset` metres right of `boundary`. */
function rail(boundary: number, offset: number): Extrusion {
  const half = TRACK.railWidth / 2;
  const outline: OutlinePoint[] = [
    [-half, 0.08],
    [-half, 0.25],
    [half, 0.25],
    [half, 0.08],
  ];
  return { outline, boundary, offset, color: 0x8d8a86, roughness: 0.35, metalness: 1 };
}

/** A concrete safety wall along `boundary`, 0.8 m high, wide at its foot. */
function wall(boundary: number): Extrusion {
  const outline: OutlinePoint[] = [
    [-0.29, 0],
    [-0.12, 0.27],
    [-0.09, 0.81],
    [0.09, 0.81],
    [0.12, 0.27],
    [0.29, 0],
  ];
  return { outline, boundary, color: 0xbdb9ae, roughness: 0.9 };
}

/**
 * A steel guard rail along the edge `boundary` of a way, the left edge for `side` -1, the right for 1, between the
 * stations of `range`: its W-beam 0.45 to 0.76 m above the road just inside the edge, facing the traffic, and its posts
 * named `guard post` every 2 m behind it.
 */
function guardRail(boundary: number, side: -1 | 1, range: { from?: number; to?: number } = {}): [Extrusion, Repeat] {
  // Top to bottom, so that its faces face across to the right, towards the traffic beside a left edge.
  const outline: OutlinePoint[] = [
    [0.02, 0.76],
    [0.1, 0.71],
    [0.1, 0.65],
    [0.05, 0.605],
    [0.1, 0.56],
    [0.1, 0.5],
    [0.02, 0.45],
  ];
  const beam: Extrusion = { outline: side < 0 ? outline : mirror(outline), boundary, offset: -side * 0.1, ...range, color: 0xb4b8bb, roughness: 0.45, metalness: 0.25 };
  return [beam, { name: "guard post", spacing: 2, boundary, offset: -side * 0.05, ...range, extent: 1, turn: side < 0 ? Math.PI : 0 }];
}

/** Where a strip starting at `station` is whole, past any taper. */
const last = (station: Station | undefined): number | undefined => (typeof station === "object" ? station[1] : station);
/** Where a strip ending at `station` is still whole, before any taper. */
const first = (station: Station | undefined): number | undefined => (typeof station === "object" ? station[0] : station);

/** `outline` mirrored across, its points reversed so that its faces still face out. */
const mirror = (outline: readonly OutlinePoint[]): OutlinePoint[] => outline.map(([across, up]): OutlinePoint => [-across, up]).reverse();
