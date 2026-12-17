import { IndirectStorageBufferAttribute, StorageBufferAttribute, Vector3, Vector4 } from "three/webgpu";
import { storage, uniform } from "three/tsl";
import type { IndexFile } from "../format.js";
import { GORE, JUNCTION, MAX_ARMS, MAX_EXTRUSIONS, MAX_FACES, MAX_STRIPS, SEGMENT, SPAN, WAY, type Region } from "../format.js";
import type { Terrain } from "../terrain.js";
import { Pool } from "./pool.js";
import { TILE_STRIDE, type Bindings } from "./records.js";

// Everything a Roads keeps on the GPU, allocated once at its creation and sized from its index for a mid-range phone:
// pools that tiles take ranges of, the tile table, the shared tables, the lists the cull pass fills, the indirect
// draws, and the work list of what arriving tiles need computed.

/** Tiles resident at once: what the tile table holds. */
export const MAX_TILES = 192;
/** Tile-sized shares of each pool: how many of the largest tiles fit at once, unless all tiles together take less. */
const SHARES = 48;
/** Leaf tiles whose repeats are placed at once. */
export const REPEAT_BLOCKS = 48;
/** Quads along a segment, per tessellation bucket. */
const QUADS = [2, 8, 32] as const;
/** Quads along each fillet of a plate. */
export const FILLET = 8;

/**
 * What an entry of each kind of list names: a record times this, plus the strip (or MAX_STRIPS for the merged ribbon),
 * the flank's side (0 left, 1 right) or the extrusion.
 */
export const ENTRY = { strips: MAX_STRIPS + 1, flanks: 2, extrusions: MAX_EXTRUSIONS } as const;
/** A strips entry's index for the whole section as one ribbon. */
export const MERGED = MAX_STRIPS;

/**
 * The indirect draws, in the order of their arguments and list ranges: the family of what each draws, and for those
 * along segments, the quads along a segment of its tessellation bucket.
 */
export const DRAWS = [
  { name: "strips0", family: "strips", quads: QUADS[0] },
  { name: "strips1", family: "strips", quads: QUADS[1] },
  { name: "strips2", family: "strips", quads: QUADS[2] },
  { name: "flanks0", family: "flanks", quads: QUADS[0] },
  { name: "flanks1", family: "flanks", quads: QUADS[1] },
  { name: "flanks2", family: "flanks", quads: QUADS[2] },
  { name: "extrusions0", family: "extrusions", quads: QUADS[0] },
  { name: "extrusions1", family: "extrusions", quads: QUADS[1] },
  { name: "extrusions2", family: "extrusions", quads: QUADS[2] },
  { name: "plates", family: "plates", quads: 1 },
  { name: "skirts", family: "skirts", quads: 1 },
  { name: "gores", family: "gores", quads: 1 },
] as const;
type DrawEntry = (typeof DRAWS)[number];
export type Draw = DrawEntry["name"];
export const drawIndex = (draw: Draw): number => DRAWS.findIndex(({ name }) => name === draw);

/** Vertices each instance of a draw has. */
export function verticesOf({ family, quads }: DrawEntry): number {
  switch (family) {
    case "strips":
      return quads * 6;
    case "flanks":
      return quads * 2 * 6;
    case "extrusions":
      return quads * MAX_FACES * 6;
    case "plates":
      return MAX_ARMS * 3 * (1 + FILLET);
    case "skirts":
      return MAX_ARMS * FILLET * 6;
    case "gores":
      return (GORE.points - 1) * 6;
  }
}

export class Buffers {
  readonly segments: Pool;
  readonly ways: Pool;
  readonly sections: Pool;
  readonly junctions: Pool;
  readonly gores: Pool;
  readonly spans: Pool;
  readonly tiles = new StorageBufferAttribute(new Float32Array(MAX_TILES * TILE_STRIDE * 4), 4);
  readonly styles: StorageBufferAttribute;
  readonly outlines: StorageBufferAttribute;
  /** Each draw's list starts here, and holds at most this many instances. */
  readonly starts: number[] = [];
  readonly capacities: number[] = [];
  readonly lists: StorageBufferAttribute;
  /** What the cull pass counts per draw, atomically. */
  readonly counts = new StorageBufferAttribute(new Uint32Array(DRAWS.length), 1);
  /** vertexCount instanceCount firstVertex firstInstance, per draw. */
  readonly args: IndirectStorageBufferAttribute;
  /** Work items for the passes of a frame: room for every resident way, junction and span at once, as moving the repeats' origin places them all again. */
  readonly work: StorageBufferAttribute;
  readonly uniforms = {
    camera: uniform(new Vector3()),
    /** Pixels a metre covers one metre from the camera, times Roads.quality. */
    pixels: uniform(1),
    /** Roads.quality, which `pixels` includes: what turns its pixels back into the screen's. */
    quality: uniform(1),
    ortho: uniform(0),
    /** The camera's frustum planes, relative to the camera's position. */
    frustum: Array.from({ length: 6 }, () => uniform(new Vector4())),
    /** The camera's position less the repeats' origin, which instances are placed relative to. */
    shift: uniform(new Vector3()),
    /** The first work item of a pass, and how many it runs. */
    work: uniform(new Vector4()),
    /** Where the cull pass's segments, junctions and gores end: at each pool's last record taken. */
    ends: uniform(new Vector3()),
  };
  /** The pools as render pipelines read them. */
  readonly render: Bindings;
  /** The same as compute pipelines read and write them: one binding per buffer, writable. */
  readonly compute: Bindings;

  constructor(index: IndexFile, terrain: Terrain) {
    // Every tile at once, with a largest tile's room to spare for gaps between ranges, if that takes less.
    const { most, total } = index;
    const room = (region: Region, shares: number) => Math.max(Math.min(most[region] * shares, total[region] + most[region]), 1);
    this.segments = new Pool(room("segments", SHARES), SEGMENT.size);
    this.ways = new Pool(room("ways", SHARES), WAY.size);
    this.sections = new Pool(room("sections", SHARES), 1);
    this.junctions = new Pool(room("junctions", SHARES), JUNCTION.size);
    this.gores = new Pool(room("gores", SHARES), GORE.size);
    this.spans = new Pool(room("spans", REPEAT_BLOCKS), SPAN.size);
    this.styles = new StorageBufferAttribute(new Float32Array(index.styles.flat()), 4);
    this.outlines = new StorageBufferAttribute(new Float32Array(padded(index.outlines)), 4);
    this.work = new StorageBufferAttribute(
      new Uint32Array((this.ways.capacity + this.junctions.capacity + this.spans.capacity + 4 * REPEAT_BLOCKS * index.repeats.length) * 4),
      4,
    );
    // Room for everything the resident records can draw, so that no list drops an entry: every segment's strips, its
    // flanks and its extrusions, each in one bucket.
    const segments = this.segments.capacity;
    const { strips, extrusions } = index.largest;
    const capacityOf = {
      strips: segments * strips,
      flanks: segments * ENTRY.flanks,
      extrusions: segments * extrusions,
      plates: this.junctions.capacity,
      skirts: this.junctions.capacity,
      gores: this.gores.capacity,
    };
    for (const { family } of DRAWS) {
      this.starts.push(this.capacities.reduce((sum, c) => sum + c, 0));
      this.capacities.push(capacityOf[family]);
    }
    this.lists = new StorageBufferAttribute(new Uint32Array(this.capacities.reduce((sum, c) => sum + c, 0)), 1);
    this.args = new IndirectStorageBufferAttribute(new Uint32Array(DRAWS.flatMap((draw) => [verticesOf(draw), 0, 0, 0])), 1);
    this.render = this.bindingsOf(terrain, true);
    this.compute = this.bindingsOf(terrain, false);
  }

  private bindingsOf(terrain: Terrain, readOnly: boolean): Bindings {
    const node = (attribute: StorageBufferAttribute, name: string) => {
      const storageNode = storage(attribute, "vec4", 0).setName(name);
      return readOnly ? storageNode.toReadOnly() : storageNode;
    };
    return {
      segments: node(this.segments.attribute, "roadSegments"),
      ways: node(this.ways.attribute, "roadWays"),
      sections: node(this.sections.attribute, "roadSections"),
      junctions: node(this.junctions.attribute, "roadJunctions"),
      gores: node(this.gores.attribute, "roadGores"),
      tiles: node(this.tiles, "roadTiles"),
      styles: node(this.styles, "roadStyles"),
      outlines: node(this.outlines, "roadOutlines"),
      camera: this.uniforms.camera,
      terrain,
    };
  }

  dispose(): void {
    const pools = [this.segments, this.ways, this.sections, this.junctions, this.gores, this.spans].map((pool) => pool.attribute);
    for (const attribute of [...pools, this.tiles, this.styles, this.outlines, this.lists, this.counts, this.args, this.work]) attribute.dispose();
  }
}

/** `values` as whole vec4s, at least one. */
function padded(values: readonly number[]): number[] {
  const out = [...values];
  while (out.length === 0 || out.length % 4 !== 0) out.push(0);
  return out;
}
