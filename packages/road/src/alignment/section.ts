import type { Section, Station, Strip, StripKind } from "../network/types.js";

// A section as a way carries it: each strip's width times its presence window, a smoothstep in and a smoothstep out
// over absolute stations, laid side by side from the left. The GPU evaluates the same layout (see gpu/alignment.ts).

/** Stands for "no start" and "no end" in a presence window; small enough for f32 to keep its 1 m ramp. */
export const FAR = 1e6;
/**
 * An abrupt start or end is a ramp this long, placed so that the strip is whole on the side it is present: more than
 * two f32 steps at the longest way's stations, so that the GPU's ramp never collapses to a step.
 */
export const ABRUPT = 0.005;

/** Strip kinds as the GPU numbers them, with the plate and gore surfaces junctions draw. */
export const STRIP_KINDS = {
  lane: 0,
  shoulder: 1,
  cycle: 2,
  sidewalk: 3,
  median: 4,
  verge: 5,
  island: 6,
  track: 7,
  plate: 8,
  gore: 9,
} as const satisfies Record<StripKind | "plate" | "gore", number>;

/** How far a roundabout's ring lies above the ways it meets, which reach into it. */
export const RING_LIFT = 0.03;
/** How far a turnout's branch lies under the track it shares at first, so that the two never draw at one depth. */
export const UNDER = 0.02;

/** How far a strip's surface stands above the way's: kerbed sidewalks and islands. */
export const RAISE: Record<StripKind, number> = { lane: 0, shoulder: 0, cycle: 0, sidewalk: 0.12, median: 0, verge: 0, island: 0.15, track: 0 };

/** A strip with its presence window in absolute stations: width × smoothstep(a0, a1, s) × (1 - smoothstep(b0, b1, s)). */
export interface LaidStrip {
  kind: StripKind;
  width: number;
  direction: 1 | -1;
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

/** `section`'s strips with their windows resolved on a way of `length`. */
export function layStrips(section: Section, length: number): LaidStrip[] {
  return section.strips.map((strip: Strip) => {
    const [a0, a1] = strip.from === undefined ? [-FAR, -FAR + 1] : window(strip.from, length, "start");
    const [b0, b1] = strip.to === undefined ? [FAR, FAR + 1] : window(strip.to, length, "end");
    return { kind: strip.kind, width: strip.width, direction: strip.direction ?? 1, a0, a1, b0, b1 };
  });
}

/** Station `s` of a way of `length`, a negative one counting back from its end. */
export const stationOn = (s: number, length: number): number => (s < 0 ? length + s : s);

/**
 * The stations an extrusion or a repeat lies between on a way of `length`, past a taper where it starts and before one
 * where it ends: `[-FAR, FAR]` without `from` or `to`.
 */
export function rangeOf({ from, to }: { from?: Station; to?: Station }, length: number, what: string): [number, number] {
  const start = typeof from === "object" ? from[1] : from;
  const end = typeof to === "object" ? to[0] : to;
  const range: [number, number] = [start === undefined ? -FAR : stationOn(start, length), end === undefined ? FAR : stationOn(end, length)];
  if (!(range[1] > range[0])) throw new Error(`${what}: from must come before to, not ${range[0]} m and ${range[1]} m along its way`);
  return range;
}

function window(station: Station, length: number, side: "start" | "end"): [number, number] {
  const at = (s: number) => stationOn(s, length);
  if (typeof station === "number") {
    const s = at(station);
    return side === "start" ? [s, s + ABRUPT] : [s - ABRUPT, s];
  }
  const [first, second] = [at(station[0]), at(station[1])];
  if (!(second > first)) throw new Error(`section: a strip's taper must run forwards, not from ${first} to ${second}`);
  return [first, second];
}

/** The stations where a strip starts or ends abruptly: segments split there, so that no segment straddles one. */
export function abruptStations(strips: readonly LaidStrip[]): number[] {
  const stations: number[] = [];
  for (const { a0, a1, b0, b1 } of strips) {
    if (a1 - a0 <= ABRUPT * 1.5 && a0 > -FAR) stations.push(a0);
    if (b1 - b0 <= ABRUPT * 1.5 && b1 < FAR) stations.push(b1);
  }
  return stations;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

export function stripWidth({ width, a0, a1, b0, b1 }: LaidStrip, s: number): number {
  return width * smoothstep(a0, a1, s) * (1 - smoothstep(b0, b1, s));
}

/**
 * The offsets of every strip boundary from the way's curve at station `s`, left to right, for `reference` (see
 * `Section.reference`).
 */
export function boundaries(strips: readonly LaidStrip[], reference: number, s: number): number[] {
  const offsets = [0];
  let at = 0;
  let centre = 0;
  strips.forEach((strip, i) => {
    const width = stripWidth(strip, s);
    if (i === Math.floor(reference)) centre = at + (reference - i) * width;
    at += width;
    offsets.push(at);
  });
  if (Math.floor(reference) >= strips.length) centre = at;
  return offsets.map((offset) => offset - centre);
}

/** The bits of the strips present anywhere in stations [s0, s1]. */
export function presence(strips: readonly LaidStrip[], s0: number, s1: number): number {
  let mask = 0;
  strips.forEach(({ width, a0, b1 }, i) => {
    if (width > 0 && a0 < s1 && b1 > s0) mask |= 1 << i;
  });
  return mask;
}

/** The middle of a section, where its curve runs by default (see `Section.reference`). */
export const defaultReference = (section: Section): number => section.reference ?? section.strips.length / 2;
