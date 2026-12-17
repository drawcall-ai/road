// What a bake writes: `index.json`, which lists the tiles, and a file per tile in the GPU layout the shaders read in
// place: records of vec4s of f32, laid out as the storage pools hold them, so that loading a tile copies its bytes and
// parses nothing but its header. Indices within a record are tile-local; the shaders add the bases the tile got in each
// pool, found through the tile slot that loading stamps into each segment, junction and gore. Integers are stored as
// exact f32 values, colours as their 24-bit sRGB hex.

/** The tile pyramid: a quadtree over the network's square, from its root at level 0 to its leaves. */
export interface Grid {
  /** The root tile's corner of smallest x and z, and its size. */
  x: number;
  z: number;
  size: number;
  /** The leaves' level. */
  leaves: number;
}

/** What every tile shares, numbered as tiles refer to it. */
export interface Tables {
  /** Per style, STYLE.lines lines of offset width painted gap; style 0 paints nothing. */
  styles: number[][];
  /** Outline points, x and y in turn. */
  outlines: number[];
  /**
   * Each repeat name, the radius its objects fit in at their largest, the range of their scales, and the most instances
   * of it a tile places.
   */
  repeats: { name: string; extent: number; scale: [number, number]; most: number }[];
}

/** The regions of a tile's file after its header, in order: one per kind of record, each copied to a pool of its own. */
export const REGIONS = ["segments", "ways", "sections", "junctions", "gores", "spans"] as const;
export type Region = (typeof REGIONS)[number];

/** A value for each region. */
export const byRegion = <T>(value: (kind: Region) => T): Record<Region, T> => ({
  segments: value("segments"),
  ways: value("ways"),
  sections: value("sections"),
  junctions: value("junctions"),
  gores: value("gores"),
  spans: value("spans"),
});

/** Records of each kind in a tile. */
export type Counts = Record<Region, number>;

/**
 * What `index.json` holds: the pyramid, its tiles, the tables every tile shares, and the most of each record any tile
 * holds and all tiles hold together.
 */
export interface IndexFile extends Tables {
  grid: Grid;
  tiles: TileRow[];
  most: Counts;
  total: Counts;
  /** The most strips and extrusions any section has, which bound what a segment draws. */
  largest: { strips: number; extrusions: number };
}

/**
 * A tile: its level and cell, its geometry's extent in x and z, the range of its absolute heights (null where none),
 * whether anything follows the terrain, its geometric error and its file's size, 0 for a tile with nothing of its own
 * above tiles that do.
 */
export type TileRow = [
  level: number,
  x: number,
  z: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  low: number | null,
  high: number | null,
  follows: 0 | 1,
  geometricError: number,
  bytes: number,
];

/** Where each field of a `TileRow` sits. */
export const TILE_ROW = { minX: 3, minZ: 4, maxX: 5, maxZ: 6, low: 7, high: 8, follows: 9, geometricError: 10, bytes: 11 } as const;

export const tileName = (level: number, x: number, z: number): string => `tile-${level}-${x}-${z}.bin`;

/** The tile slot stamped into records no loaded tile owns. */
export const NO_TILE = 65535;

/** The tile file's header: u32 counts of its records, then one u32 per repeat name, padded to whole vec4s. */
export const HEADER = {
  segments: 0,
  ways: 1,
  sections: 2,
  junctions: 3,
  gores: 4,
  spans: 5,
  repeats: 6,
  words: 8,
} as const;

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
  stations: 2,
  /** height at u = 0, 0.5, 1; taper (1 when a strip tapers within it) */
  height: 3,
  /** weight of the height against the terrain at u = 0, 0.5, 1; the tile slot that holds it, stamped on loading */
  weight: 4,
  /** cant at u = 0, 0.5, 1; how far the way's left edge lies from its curve, every strip at full width */
  cant: 5,
} as const;

/** A way: its length, section, size and ends; the plane of each end is written on the GPU once the tile arrives. */
export const WAY = {
  size: 8,
  /** length section width minPixels */
  head: 0,
  /** drawStart drawEnd mergedKind ring */
  drawn: 1,
  /** cx cz reach bed, of the start; then y planar blend flags */
  start: 2,
  startBlend: 3,
  end: 4,
  endBlend: 5,
  /** y gx gz, written on the GPU */
  startPlane: 6,
  endPlane: 7,
} as const;

/** What a way's end meets at its junction: nothing, a plane tilted through the terrain, a level plane, or the ground itself. */
export const BED = { none: 0, tilted: 1, level: 2, ground: 3 } as const;

/** The most ways a junction's plate joins. */
export const MAX_ARMS = 6;

/** A junction: centre and plane, and for a plate, its arms by angle. */
export const JUNCTION = {
  size: 3 + 2 * MAX_ARMS,
  /** cx cz arms (0 for no plate) tile (stamped on loading) */
  head: 0,
  /** reach y bed width */
  shape: 1,
  /** y gx gz, written on the GPU; minPixels */
  solved: 2,
  /** per arm: ax az dx dz, then right left */
  arms: 3,
} as const;

/** A gore: its junction and pairs of points across it. */
export const GORE = {
  points: 24,
  size: 25,
  /** junction - tile (stamped on loading) */
  head: 0,
  pairs: 1,
} as const;

/**
 * A run of a repeat's places along a segment, `k0` to `k0 + places`, each varied at random by its seed and `k`: where
 * they stand, how they vary, and where the instances of those kept go, one after another.
 */
export const SPAN = {
  size: 5,
  /** segment repeat k0 places */
  head: 0,
  /** spacing first boundary offset: place `k0 + i` stands at station `first + i spacing` */
  place: 1,
  /** turn upright color slot */
  look: 2,
  /** along across turn chance: jitter, and the kept places' share as a threshold of 24-bit hashes */
  jitter: 3,
  /** scaleMin scaleMax seed */
  vary: 4,
} as const;

/**
 * A section, variable in size: a header, the strips, the boundary marking styles four to a vec4, the extrusions. The
 * offsets of the parts after the strips follow from the count of strips (see `sectionParts`).
 */
export const SECTION = {
  /** strips reference extrusions */
  head: 0,
  /** The first strip: width a0 a1 b0, then b1 kind direction. */
  strips: 1,
  stripSize: 2,
  /** Each extrusion: boundary offset outlineStart outlineCount, then color roughness metalness size, then from to. */
  extrusionSize: 3,
} as const;

/** vec4s of a section of `strips` strips and `extrusions` extrusions, and where its parts start. */
export function sectionParts(strips: number, extrusions: number): { markings: number; extrusions: number; size: number } {
  const markings = SECTION.strips + strips * SECTION.stripSize;
  const extrusionsAt = markings + Math.ceil((strips + 1) / 4);
  return { markings, extrusions: extrusionsAt, size: extrusionsAt + extrusions * SECTION.extrusionSize };
}

/** The longest way: the GPU reads stations as f32, whose steps reach 2 mm at 32 km, against abrupt ramps of 5 mm. */
export const MAX_WAY_LENGTH = 30000;
/** The most strips a section has: the presence mask is 16 bits of an f32. */
export const MAX_STRIPS = 16;
/** The most extrusions a section has. */
export const MAX_EXTRUSIONS = 8;
/** The most faces an extrusion's outline has. */
export const MAX_FACES = 6;

/** A marking style on the GPU: up to two lines of offset width painted gap. */
export const STYLE = { lines: 2, size: 2 } as const;
