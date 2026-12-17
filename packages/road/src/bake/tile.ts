import { bezierPoint } from "../alignment/bezier.js";
import { runOf, thresholdOf } from "../alignment/places.js";
import { rangeOf, STRIP_KINDS } from "../alignment/section.js";
import type { Segment } from "../alignment/segments.js";
import { bedOf, leftOf, widthOf, type End, type LaidJunction, type LaidWay } from "../layout/laid.js";
import {
  GORE,
  HEADER,
  headerSize,
  JUNCTION,
  MAX_ARMS,
  MAX_EXTRUSIONS,
  MAX_FACES,
  MAX_STRIPS,
  BED,
  sectionParts,
  SPAN,
  type Counts,
  SECTION,
  SEGMENT,
  WAY,
} from "../format.js";
import { minPixels, pixelsFor } from "./pyramid.js";
import { FLANK_REACH } from "../terrain.js";
import type { TableBuilder } from "./tables.js";

// One tile's bytes, in the GPU layout of format.ts, and what the index says of it.

export interface TileContent {
  /** The tile's centre, which its records are relative to. */
  origin: [number, number];
  segments: { way: LaidWay; segment: Segment }[];
  junctions: LaidJunction[];
  /** Whether the tile is a leaf, which alone carries gores, extrusions and repeats. */
  leaf: boolean;
}

/** What the index records of a tile besides its address. */
interface TileSummary {
  bytes: Uint8Array;
  /** Its geometry's extent in x and z. */
  box: [number, number, number, number];
  /** The range of absolute heights in it, null where none; and whether anything in it follows the terrain. */
  heights: [number, number] | null;
  follows: boolean;
  counts: Counts;
}

export function encodeTile(content: TileContent, tables: TableBuilder): TileSummary {
  const { origin, leaf } = content;
  const [ox, oz] = origin;
  const ways = new Map<LaidWay, number>();
  const sections = new Map<string, number>();
  const sectionData: number[] = [];
  const wayData: number[] = [];
  const segmentData: number[] = [];
  const spanData: number[] = [];
  const repeatTotals = new Array<number>(tables.tables.repeats.length).fill(0);
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  let heights: [number, number] | null = null;
  let follows = false;
  const grow = (x: number, z: number, pad: number) => {
    box[0] = Math.min(box[0], x - pad);
    box[1] = Math.min(box[1], z - pad);
    box[2] = Math.max(box[2], x + pad);
    box[3] = Math.max(box[3], z + pad);
  };
  const height = (y: number) => {
    heights = heights ? [Math.min(heights[0], y), Math.max(heights[1], y)] : [y, y];
  };

  const wayIndex = (way: LaidWay): number => {
    const known = ways.get(way);
    if (known !== undefined) return known;
    const index = ways.size;
    ways.set(way, index);
    const section = encodeSection(way, leaf, tables);
    const key = section.join();
    let offset = sections.get(key);
    if (offset === undefined) {
      offset = sectionData.length / 4;
      sections.set(key, offset);
      sectionData.push(...section);
    }
    // Seen from afar, the section draws as one ribbon of its widest paved strip's kind, as a ring draws asphalt.
    const paved = way.strips.filter(({ kind }) => kind !== "island" && kind !== "verge" && kind !== "median");
    const widest = (paved.length > 0 ? paved : way.strips).reduce((best, strip) => (strip.width > best.width ? strip : best));
    wayData.push(way.curve.length, offset, widthOf(way), minPixels(way));
    wayData.push(way.start.trim, way.curve.length - way.end.trim, STRIP_KINDS[widest.kind], way.ring ? 1 : 0);
    for (const end of [way.start, way.end]) {
      wayData.push(...endRecord(end, origin));
      if (end.junction?.y !== undefined) height(end.junction.y);
      else if (end.junction) follows = true;
    }
    wayData.push(0, 0, 0, 0, 0, 0, 0, 0);
    return index;
  };

  content.segments.forEach(({ way, segment }, local) => {
    const index = wayIndex(way);
    const b = segment.bezier;
    segmentData.push(b[0] - ox, b[1] - oz, b[2] - ox, b[3] - oz, b[4] - ox, b[5] - oz, b[6] - ox, b[7] - oz);
    segmentData.push(segment.s0, segment.length, index, segment.mask);
    segmentData.push(...segment.height, segment.taper ? 1 : 0);
    segmentData.push(...segment.weight, 0);
    segmentData.push(...segment.cant, leftOf(way));
    const pad = widthOf(way) / 2 + FLANK_REACH;
    for (let i = 0; i < 8; i += 2) grow(b[i] ?? 0, b[i + 1] ?? 0, pad);
    segment.weight.forEach((w, i) => {
      if (w > 0) height(segment.height[i] ?? 0);
      if (w < 1) follows = true;
    });
    if (leaf) spans(way, segment, local, tables, repeatTotals, spanData);
  });

  const junctionData: number[] = [];
  const goreData: number[] = [];
  content.junctions.forEach((junction, local) => {
    junctionData.push(...junctionRecord(junction, origin));
    grow(junction.at[0], junction.at[1], junction.reach + FLANK_REACH);
    if (junction.y !== undefined) height(junction.y);
    else follows = true;
    if (!leaf || !junction.gore) return;
    if (junction.gore.pairs.length !== GORE.points) throw new Error(`junction ${junction.id}: a gore has ${GORE.points} pairs of points`);
    goreData.push(local, 0, 0, 0);
    for (const [[ax, az], [bx, bz]] of junction.gore.pairs) {
      goreData.push(ax - ox, az - oz, bx - ox, bz - oz);
      // A long gore reaches past its junction's reach.
      grow(ax, az, 0);
      grow(bx, bz, 0);
    }
  });

  // Each region whole records of its layout, so that the shaders read what was written.
  for (const [data, size, what] of [
    [segmentData, SEGMENT.size, "segment"],
    [wayData, WAY.size, "way"],
    [junctionData, JUNCTION.size, "junction"],
    [goreData, GORE.size, "gore"],
    [spanData, SPAN.size, "span"],
  ] as const)
    if (data.length % (size * 4) !== 0) throw new Error(`tile: a ${what} record has the wrong size`);
  const repeats = repeatTotals.length;
  const header = new Uint32Array(headerSize(repeats) * 4);
  header[HEADER.segments] = content.segments.length;
  header[HEADER.ways] = ways.size;
  header[HEADER.sections] = sectionData.length / 4;
  header[HEADER.junctions] = content.junctions.length;
  header[HEADER.gores] = goreData.length / 4 / GORE.size;
  header[HEADER.spans] = spanData.length / 4 / SPAN.size;
  header[HEADER.repeats] = repeats;
  repeatTotals.forEach((total, i) => {
    header[HEADER.words + i] = total;
    const entry = tables.tables.repeats[i];
    if (entry) entry.most = Math.max(entry.most, total);
  });
  const body = new Float32Array([...segmentData, ...wayData, ...sectionData, ...junctionData, ...goreData, ...spanData]);
  const bytes = new Uint8Array(header.byteLength + body.byteLength);
  bytes.set(new Uint8Array(header.buffer), 0);
  bytes.set(new Uint8Array(body.buffer), header.byteLength);
  return {
    bytes,
    box,
    heights,
    follows,
    counts: {
      segments: content.segments.length,
      ways: ways.size,
      sections: sectionData.length / 4,
      junctions: content.junctions.length,
      gores: header[HEADER.gores] ?? 0,
      spans: header[HEADER.spans] ?? 0,
    },
  };
}

function endRecord(end: End, [ox, oz]: [number, number]): number[] {
  const { junction } = end;
  if (!junction) return [0, 0, 0, BED.none, 0, end.planar, end.blend, end.flags];
  const bed = BED[bedOf(junction)];
  return [junction.at[0] - ox, junction.at[1] - oz, junction.reach, bed, junction.y ?? 0, end.planar, end.blend, end.flags];
}

function junctionRecord(junction: LaidJunction, [ox, oz]: [number, number]): number[] {
  const { plate } = junction;
  if (plate.length > MAX_ARMS) throw new Error(`junction ${junction.id}: a plate joins at most ${MAX_ARMS} ways, not ${plate.length}`);
  const record = [junction.at[0] - ox, junction.at[1] - oz, plate.length, 0];
  const bed = BED[bedOf(junction)];
  record.push(junction.reach, junction.y ?? 0, bed, junction.width);
  // Only an intersection's plate draws by this size, and a plate joins roads.
  record.push(0, 0, 0, pixelsFor(junction.width, false));
  for (let i = 0; i < MAX_ARMS; i++) {
    const arm = plate[i];
    if (!arm) record.push(0, 0, 0, 0, 0, 0, 0, 0);
    else record.push(arm.at[0] - ox, arm.at[1] - oz, arm.away[0], arm.away[1], arm.right, arm.left, 0, 0);
  }
  if (record.length !== JUNCTION.size * 4) throw new Error("tile: a junction record has the wrong size");
  return record;
}

function encodeSection(way: LaidWay, leaf: boolean, tables: TableBuilder): number[] {
  const { strips, section } = way;
  if (strips.length === 0 || strips.length > MAX_STRIPS) throw new Error(`way ${way.id}: a section has 1 to ${MAX_STRIPS} strips, not ${strips.length}`);
  const extrusions = leaf ? (section.extrusions ?? []) : [];
  if (extrusions.length > MAX_EXTRUSIONS) throw new Error(`way ${way.id}: a section has at most ${MAX_EXTRUSIONS} extrusions, not ${extrusions.length}`);
  const parts = sectionParts(strips.length, extrusions.length);
  const data = new Array<number>(parts.size * 4).fill(0);
  data.splice(SECTION.head * 4, 4, strips.length, way.reference, extrusions.length, 0);
  strips.forEach((strip, i) => {
    data.splice(
      (SECTION.strips + i * SECTION.stripSize) * 4,
      8,
      strip.width,
      strip.a0,
      strip.a1,
      strip.b0,
      strip.b1,
      STRIP_KINDS[strip.kind],
      strip.direction,
      0,
    );
  });
  const marks = section.markings ?? [];
  if (marks.length > 0 && marks.length !== strips.length + 1)
    throw new Error(`way ${way.id}: a section of ${strips.length} strips has ${strips.length + 1} markings, not ${marks.length}`);
  for (let i = 0; i <= strips.length; i++) data[parts.markings * 4 + i] = tables.style(marks[i]);
  extrusions.forEach((extrusion, i) => {
    if (extrusion.outline.length < 2 || extrusion.outline.length > MAX_FACES + 1) throw new Error(`way ${way.id}: an extrusion has 1 to ${MAX_FACES} faces`);
    const size = Math.max(...extrusion.outline.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y))));
    data.splice(
      (parts.extrusions + i * SECTION.extrusionSize) * 4,
      12,
      extrusion.boundary,
      extrusion.offset ?? 0,
      tables.outline(extrusion),
      extrusion.outline.length,
      extrusion.color,
      extrusion.roughness ?? 0.6,
      extrusion.metalness ?? 0,
      size,
      ...rangeOf(extrusion, way.curve.length, `way ${way.id}: an extrusion`),
      0,
      0,
    );
  });
  return data;
}

/** The places of `way`'s section's repeats along `segment` whose stations, jittered, lie on it, and their kept instances. */
function spans(way: LaidWay, segment: Segment, local: number, tables: TableBuilder, totals: number[], into: number[]): void {
  (way.section.repeats ?? []).forEach((repeat, index) => {
    const id = tables.repeat(repeat);
    const run = runOf(way, index, repeat, segment.s0, segment.s0 + segment.length);
    if (!run || run.kept === 0) return;
    const slot = totals[id] ?? 0;
    totals[id] = slot + run.kept;
    const { along = 0, across = 0, turn = 0, scale: [low, high] = [1, 1] } = repeat.jitter ?? {};
    into.push(local, id, run.k0, run.places);
    into.push(repeat.spacing, run.first, repeat.boundary, repeat.offset ?? 0);
    into.push(repeat.turn ?? 0, repeat.upright === false ? 0 : 1, repeat.color ?? 0xffffff, slot);
    into.push(along, across, turn, thresholdOf(repeat));
    into.push(low, high, run.seed, 0);
  });
}

/** A segment's middle, which places it in the tile it lies in. */
export const midpoint = (segment: Segment): [number, number] => bezierPoint(segment.bezier, 0.5);
