import type { Marking } from "./types.js";

/**
 * German markings (RMS): line widths, dash and gap lengths. A section names one per strip boundary; markings of your
 * own are plain `Marking` objects.
 */
export const markings = {
  /** Leitlinie in towns and on rural roads: 3 m dashes, 6 m gaps. */
  lane: { lines: [{ width: 0.12, dash: [3, 6] }] },
  /** Leitlinie on motorways: 6 m dashes, 12 m gaps. */
  motorwayLane: { lines: [{ width: 0.15, dash: [6, 12] }] },
  /** Fahrbahnbegrenzung: a narrow solid edge line, also a Fahrstreifenbegrenzung between lanes. */
  edge: { lines: [{ width: 0.12 }] },
  /** Fahrbahnbegrenzung on motorways: a broad solid edge line. */
  motorwayEdge: { lines: [{ width: 0.3 }] },
  /** Blockmarkierung beside exit and entry lanes: broad 6 m dashes, 6 m gaps. */
  exit: { lines: [{ width: 0.3, dash: [6, 6] }] },
  /** Doppelte Fahrstreifenbegrenzung: two narrow solid lines. */
  double: {
    lines: [
      { width: 0.12, offset: -0.12 },
      { width: 0.12, offset: 0.12 },
    ],
  },
} as const satisfies Record<string, Marking>;
