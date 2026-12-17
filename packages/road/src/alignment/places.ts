import type { Repeat } from "../network/types.js";
import type { LaidWay } from "../layout/laid.js";
import { rangeOf } from "./section.js";

// Where a repeat's instances stand along a way, and how each varies: the bake chooses which places a segment carries
// and counts those kept, the GPU places them. Both draw each place's chances from the same 32-bit integer hashes of
// its way, its repeat and its index along the way, so they agree exactly on which places are kept, and an instance
// stands in the same spot each time its tile loads.

/** A 32-bit integer hash (lowbias32), the same as `hashNode` on the GPU. */
export function hash(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** A hash's top 24 bits as a fraction in [0, 1), exact in f32. */
export const unit = (h: number): number => (h >>> 8) / 2 ** 24;

/** The seed of the `index`th repeat of `way`'s section: 24 bits, exact in f32. */
export function seedOf(way: LaidWay, index: number): number {
  let h = 0x811c9dc5;
  for (const char of `${way.id}#${index}`) h = Math.imul(h ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return hash(h) >>> 8;
}

/** The places kept of a repeat with `chance`, as a threshold of 24-bit hashes, exact in f32. */
export const thresholdOf = ({ chance = 1 }: Repeat): number => Math.round(chance * 2 ** 24);

/** How place `k` of a repeat with `seed` varies: whether it is kept, its jitter along and across, turn, and scale. */
export function variation(repeat: Repeat, seed: number, k: number) {
  const { along = 0, across = 0, turn = 0, scale: [low, high] = [1, 1] } = repeat.jitter ?? {};
  // One hash keeps the place, each next one varies it.
  const keep = hash((seed ^ hash(k)) >>> 0);
  const h1 = hash(keep);
  const h2 = hash(h1);
  const h3 = hash(h2);
  const h4 = hash(h3);
  const signed = (h: number) => unit(h) * 2 - 1;
  return {
    kept: (keep & 0xffffff) < thresholdOf(repeat),
    along: signed(h1) * along,
    across: signed(h2) * across,
    turn: signed(h3) * turn,
    scale: low + unit(h4) * (high - low),
  };
}

/**
 * The places of the `index`th repeat of `way`'s section whose stations, jittered, lie in [s0, s1): `places` of them
 * from `k0`, the first standing at `first` before its jitter, and how many are kept. Null where there is none. Jitter
 * along stays under half the spacing, so places keep their order and those of a segment follow one another.
 */
export function runOf(way: LaidWay, index: number, repeat: Repeat, s0: number, s1: number) {
  const { spacing } = repeat;
  const along = repeat.jitter?.along ?? 0;
  const length = way.curve.length;
  const [from, to] = rangeOf(repeat, length, `way ${way.id}: repeat ${repeat.name}`);
  const phase = (((repeat.phase ?? 0) % spacing) + spacing) % spacing;
  const seed = seedOf(way, index);
  // The places in [from, to], near the segment.
  const lowest = Math.max(Math.ceil((Math.max(from, 0) - phase) / spacing), Math.floor((s0 - along - phase) / spacing), 0);
  const highest = Math.min(Math.floor((Math.min(to, length) - phase) / spacing), Math.ceil((s1 + along - phase) / spacing));
  let k0 = -1;
  let places = 0;
  let kept = 0;
  for (let k = lowest; k <= highest; k++) {
    const { kept: keeps, along: shift } = variation(repeat, seed, k);
    const station = phase + k * spacing + shift;
    if (station < s0 || station >= s1) continue;
    if (k0 < 0) k0 = k;
    places = k - k0 + 1;
    if (keeps) kept++;
  }
  return k0 < 0 ? null : { seed, k0, places, first: phase + k0 * spacing, kept };
}
