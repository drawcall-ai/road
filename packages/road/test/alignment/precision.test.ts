import { expect, it } from "vitest";
import { ABRUPT } from "../../src/alignment/section.js";
import { MAX_WAY_LENGTH } from "../../src/format.js";

it("keeps abrupt ramps, and sampling past them, apart in f32 at every station of the longest way", () => {
  let collapsed = 0;
  for (let s = 0; s <= MAX_WAY_LENGTH; s += 0.37) {
    const [start, end, sampled] = [Math.fround(s), Math.fround(s + ABRUPT), Math.fround(s + 2 * ABRUPT)];
    if (!(start < end && end < sampled)) collapsed++;
  }
  expect(collapsed).toBe(0);
});
