// The GPU layout of a tile, which the baker writes and the shaders read in place: records of vec4s of f32, laid out
// in a tile's file as the storage pools hold them, so that loading a tile copies its bytes and parses nothing but its
// header. Indices within a record are tile-local; the shaders add the bases the tile got in each pool, found through
// the tile slot that loading stamps into each segment, junction and gore. Integers are stored as exact f32 values,
// colours as their 24-bit sRGB hex.

/** The tile slot stamped into records no loaded tile owns. */
export const NO_TILE = 65535;

/** The tile file's header: u32 words, then one u32 per repeat name, padded to whole vec4s. */
export const HEADER = {
  magic: 0,
  version: 1,
  segments: 2,
  ways: 3,
  sections: 4,
  junctions: 5,
  gores: 6,
  spans: 7,
  repeats: 8,
  words: 16,
} as const;
export const MAGIC = 0x44414f52;
export const FORMAT = 1;

/** vec4s of the header with `repeats` repeat totals after its words. */
export const headerSize = (repeats: number): number => Math.ceil((HEADER.words + repeats) / 4);

/** A segment: its Bézier relative to the tile's origin, stations, way, strips present, and quadratic profiles. */
export const SEGMENT = {
  size: 6,
  /** p0x p0z p1x p1z */
  p01: 0,
  /** p2x p2z p3x p3z */
  p23: 1,
  /** s0 length way mask */
  span: 2,
  /** height at u = 0, 0.5, 1; taper (1 when a strip tapers within it) */
  height: 3,
  /** weight of the height against the terrain at u = 0, 0.5, 1; the tile slot that holds it, stamped on loading */
  weight: 4,
  /** cant at u = 0, 0.5, 1 */
  cant: 5,
} as const;

/** A way: its length, section, size and ends; the plane of each end is written on the GPU once the tile arrives. */
export const WAY = {
  size: 8,
  /** length section width minPixels */
  head: 0,
  /** drawStart drawEnd mergedKind ring */
  drawn: 1,
  /** cx cz reach mode, of the start; then y planar blend marks */
  start: 2,
  startBlend: 3,
  end: 4,
  endBlend: 5,
  /** y gx gz, written on the GPU */
  startPlane: 6,
  endPlane: 7,
} as const;

/** How a way's end meets a junction's plane. */
export const PLANE = { none: 0, terrain: 1, level: 2 } as const;

/** The most ways a junction's plate joins. */
export const MAX_ARMS = 6;

/** A junction: centre and plane, and for a plate, its arms by angle. */
export const JUNCTION = {
  size: 3 + 2 * MAX_ARMS,
  /** cx cz arms (0 for no plate) tile (stamped on loading) */
  head: 0,
  /** reach y mode width */
  plane: 1,
  /** y gx gz, written on the GPU; minPixels */
  solved: 2,
  /** per arm: ax az dx dz, then right left */
  arms: 3,
} as const;

/** A gore: its junction and pairs of points across it. */
export const GORE = {
  points: 24,
  size: 25,
  /** junction count tile (stamped on loading) */
  head: 0,
  pairs: 1,
} as const;

/** A run of repeats along a segment: where they start, how many, and where their instances go. */
export const SPAN = {
  size: 3,
  /** segment repeat first count */
  head: 0,
  /** spacing at offset slot */
  place: 1,
  /** turn upright color */
  look: 2,
} as const;

/** A section, variable in size: a header, two vec4s per strip, the boundary marking styles four to a vec4, two vec4s per extrusion. */
export const SECTION = {
  /** strips reference extrusions */
  head: 0,
  /** width a0 a1 b0, then b1 kind direction */
  strip: 2,
  /** at offset outlineStart outlineCount, then color roughness metalness size */
  extrusion: 2,
} as const;

/** vec4s of a section of `strips` strips and `extrusions` extrusions, and where its parts start. */
export function sectionParts(strips: number, extrusions: number): { markings: number; extrusions: number; size: number } {
  const markings = 1 + strips * SECTION.strip;
  const extrusionsAt = markings + Math.ceil((strips + 1) / 4);
  return { markings, extrusions: extrusionsAt, size: extrusionsAt + extrusions * SECTION.extrusion };
}

/** The most strips a section has: the presence mask is 16 bits of an f32. */
export const MAX_STRIPS = 16;
/** The most faces an extrusion's outline has. */
export const MAX_FACES = 6;

/** A marking style on the GPU: up to two lines of offset width painted gap. */
export const STYLE = { lines: 2, size: 2 } as const;
