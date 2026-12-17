import { float, mix, select, smoothstep, step, uint, vec3 } from "three/tsl";
import type { Node, StorageBufferNode, UniformNode } from "three/webgpu";
import type { Terrain } from "../terrain.js";
import { JUNCTION, SECTION, SEGMENT, WAY } from "../format.js";

// The records of format.ts as the shaders read them from the pools: a segment, its tile, way and section, a junction.
// Positions come out relative to the camera, through each tile's origin as the tile table holds it for this frame.

type F = Node<"float">;
type V2 = Node<"vec2">;
type U = Node<"uint">;

/** What every road shader reads. */
export interface Bindings {
  segments: StorageBufferNode<"vec4">;
  ways: StorageBufferNode<"vec4">;
  sections: StorageBufferNode<"vec4">;
  junctions: StorageBufferNode<"vec4">;
  gores: StorageBufferNode<"vec4">;
  /** Per tile slot: origin relative to the camera, shown; then bases of segments, ways, sections and junctions. */
  tiles: StorageBufferNode<"vec4">;
  styles: StorageBufferNode<"vec4">;
  outlines: StorageBufferNode<"vec4">;
  /** The camera's position in the Roads' space. */
  camera: UniformNode<"vec3">;
  terrain: Terrain;
}

export const TILE_STRIDE = 2;

/** Terrain height under `point`, a position relative to the camera. */
export const ground = (bindings: Bindings, point: V2): F => bindings.terrain.heightNode(bindings.camera.x.add(point.x), bindings.camera.z.add(point.y));

/** A tile's origin relative to the camera, whether it is shown this frame, and its bases in the pools (records; sections in vec4s). */
export function tileOf(bindings: Bindings, slot: U) {
  const head = bindings.tiles.element(slot.mul(TILE_STRIDE)).toVar();
  const bases = bindings.tiles.element(slot.mul(TILE_STRIDE).add(1)).toVar();
  return { origin: head.xy, shown: head.z, segments: uint(bases.x), ways: uint(bases.y), sections: uint(bases.z), junctions: uint(bases.w) };
}

type TileRecord = ReturnType<typeof tileOf>;

/** Segment `slot` of the segment pool, with its tile, and the way and section it belongs to. */
export function segmentOf(bindings: Bindings, slot: U) {
  const at = (k: number) => bindings.segments.element(slot.mul(SEGMENT.size).add(k)).toVar();
  const p01 = at(SEGMENT.p01);
  const p23 = at(SEGMENT.p23);
  const stations = at(SEGMENT.stations);
  const height = at(SEGMENT.height);
  const weight = at(SEGMENT.weight);
  const cant = at(SEGMENT.cant);
  const tile = tileOf(bindings, uint(weight.w));
  const o = tile.origin;
  return {
    tile,
    points: [p01.xy.add(o), p01.zw.add(o), p23.xy.add(o), p23.zw.add(o)] as const,
    s0: stations.x,
    length: stations.y,
    way: tile.ways.add(uint(stations.z)),
    mask: uint(stations.w),
    height: height.xyz,
    taper: height.w,
    weight: weight.xyz,
    cant: cant.xyz,
    left: cant.w,
  };
}

export type SegmentRecord = ReturnType<typeof segmentOf>;

/** Way `index` of the way pool, its ends relative to the camera through its tile's origin. */
export function wayOf(bindings: Bindings, index: U, tile: TileRecord) {
  const at = (k: number) => bindings.ways.element(index.mul(WAY.size).add(k)).toVar();
  const head = at(WAY.head);
  const drawn = at(WAY.drawn);
  const end = (place: number, blend: number, plane: number) => {
    const p = at(place);
    const b = at(blend);
    const solved = at(plane);
    return { centre: p.xy.add(tile.origin), reach: p.z, bed: p.w, y: b.x, planar: b.y, blend: b.z, flags: uint(b.w), plane: solved.xyz };
  };
  return {
    length: head.x,
    section: tile.sections.add(uint(head.y)),
    width: head.z,
    minPixels: head.w,
    drawStart: drawn.x,
    drawEnd: drawn.y,
    mergedKind: drawn.z,
    ring: drawn.w,
    start: end(WAY.start, WAY.startBlend, WAY.startPlane),
    end: end(WAY.end, WAY.endBlend, WAY.endPlane),
  };
}

export type WayRecord = ReturnType<typeof wayOf>;

/** Junction `index` of the junction pool, relative to the camera. */
export function junctionOf(bindings: Bindings, index: U) {
  const head = bindings.junctions.element(index.mul(JUNCTION.size).add(JUNCTION.head)).toVar();
  const shape = bindings.junctions.element(index.mul(JUNCTION.size).add(JUNCTION.shape)).toVar();
  const solved = bindings.junctions.element(index.mul(JUNCTION.size).add(JUNCTION.solved)).toVar();
  const tile = tileOf(bindings, uint(head.w));
  return {
    tile,
    centre: head.xy.add(tile.origin),
    arms: uint(head.z),
    reach: shape.x,
    y: shape.y,
    bed: shape.z,
    width: shape.w,
    plane: solved.xyz,
    minPixels: solved.w,
  };
}

export type JunctionRecord = ReturnType<typeof junctionOf>;

/** Where the parts of the section at `section` of `strips` strips start, as `sectionParts` lays them out. */
const partsOf = (section: U, strips: U) => {
  const markings = section.add(SECTION.strips).add(strips.mul(SECTION.stripSize));
  // ceil((strips + 1) / 4) vec4s of marking styles.
  return { markings, extrusions: markings.add(strips.add(4).div(4)) };
};

/** Strip `i` of the section at `section`, at station `s`: its width there, kind and travel direction. */
export function stripOf(bindings: Bindings, section: U, i: U, s: F) {
  const first = section.add(SECTION.strips).add(i.mul(SECTION.stripSize));
  const a = bindings.sections.element(first).toVar();
  const b = bindings.sections.element(first.add(1)).toVar();
  const width = a.x.mul(smoothstep(a.y, a.z, s)).mul(float(1).sub(smoothstep(a.w, b.x, s)));
  return { width: width.toVar(), kind: b.y, direction: b.z };
}

/** The marking style of boundary `j` of a section of `strips` strips. */
export function styleOf(bindings: Bindings, section: U, strips: U, j: U): U {
  const four = bindings.sections.element(partsOf(section, strips).markings.add(j.div(4))).toVar();
  const k = j.mod(4);
  return uint(select(k.equal(0), four.x, select(k.equal(1), four.y, select(k.equal(2), four.z, four.w))));
}

/** Extrusion `e` of a section of `strips` strips: where it sits, its outline, its colour, roughness, metalness and size, and its stations. */
export function extrusionOf(bindings: Bindings, section: U, strips: U, e: U) {
  const record = partsOf(section, strips).extrusions.add(e.mul(SECTION.extrusionSize)).toVar();
  const place = bindings.sections.element(record).toVar();
  const look = bindings.sections.element(record.add(1)).toVar();
  const range = bindings.sections.element(record.add(2)).toVar();
  return {
    boundary: place.x,
    offset: place.y,
    outline: uint(place.z),
    points: uint(place.w),
    color: look.x,
    roughness: look.y,
    metalness: look.z,
    size: look.w,
    from: range.x,
    to: range.y,
  };
}

/** Unpacks a 24-bit sRGB hex into linear RGB, as three's Color does. */
export function linearColor(hex: Node<"float">): Node<"vec3"> {
  const value = uint(hex);
  const srgb = vec3(float(value.shiftRight(16).bitAnd(255)), float(value.shiftRight(8).bitAnd(255)), float(value.bitAnd(255)))
    .div(255)
    .toVar();
  return mix(srgb.div(12.92), srgb.add(0.055).div(1.055).pow(vec3(2.4)), step(vec3(0.04045), srgb));
}
