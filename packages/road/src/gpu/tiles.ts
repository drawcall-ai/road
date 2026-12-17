import { FORMAT, GORE, HEADER, headerSize, JUNCTION, MAGIC, NO_TILE, SEGMENT, SPAN } from "../layout.js";
import { Vector3, type Box3 } from "three/webgpu";
import type { RoadRepeat } from "../repeats.js";
import { MAX_TILES, type Buffers } from "./buffers.js";
import type { Pool } from "./pool.js";
import { WORK_KIND } from "./prepare.js";
import { TILE_STRIDE } from "./records.js";

// Tiles on the GPU: each holds a slot of the tile table and a range of every pool, copied from its file region by
// region, and in a leaf a block of each repeat's instances. What arrives queues the work its passes do once.

const KINDS = ["segments", "ways", "sections", "junctions", "gores", "spans"] as const;
type Kind = (typeof KINDS)[number];

/** A tile on the GPU. */
export interface Resident {
  slot: number;
  /** Its origin in the Roads' space. */
  origin: readonly [number, number];
  ranges: Record<Kind, readonly [start: number, records: number]>;
  /** The block of each repeat it placed instances in, by repeat. */
  blocks: (number | null)[];
  /** Instances per repeat, by repeat. */
  instances: number[];
  /** Its bounds in the Roads' space, which bound its repeats' clusters. */
  box: Box3;
}

/** Work items one pass runs, as uvec4s. */
type Items = number[];

export class TileStore {
  private readonly freeSlots = Array.from({ length: MAX_TILES }, (_, i) => MAX_TILES - 1 - i);
  private readonly freeBlocks: number[][];
  /** Blocks given back this frame, free from the next: their clear must run before anything is placed in them. */
  private readonly quarantined: number[][];
  private readonly planes: Items[] = [];
  private readonly placements: Items[][] = [];
  private readonly placing = new Set<Resident>();
  /** Where the repeats' instances are placed from: near the camera, so that f32 matrices stay precise. */
  readonly origin = new Vector3();

  constructor(
    private readonly buffers: Buffers,
    private readonly repeats: readonly RoadRepeat[],
  ) {
    this.freeBlocks = repeats.map((repeat) => Array.from({ length: repeat.clusters.length }, (_, i) => repeat.clusters.length - 1 - i));
    this.quarantined = repeats.map(() => []);
    this.buffers.tiles.array.fill(0);
  }

  /** Copy `bytes`, a tile file, into the pools; null when the table or a pool lacks room, which leaves nothing taken. */
  add(file: Uint8Array, origin: readonly [number, number], box: Box3): Resident | null {
    // Regions are read as f32 in place, which needs 4-byte alignment.
    const bytes = file.byteOffset % 4 === 0 ? file : file.slice();
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, HEADER.words);
    if (words[HEADER.magic] !== MAGIC || words[HEADER.version] !== FORMAT) throw new Error("Roads: a tile is not in this version's format: bake it again");
    const repeats = words[HEADER.repeats] ?? 0;
    if (repeats !== this.repeats.length) throw new Error("Roads: a tile names other repeats than its index");
    const totals = Array.from(new Uint32Array(bytes.buffer, bytes.byteOffset + HEADER.words * 4, repeats));
    const counts: Record<Kind, number> = {
      segments: words[HEADER.segments] ?? 0,
      ways: words[HEADER.ways] ?? 0,
      sections: words[HEADER.sections] ?? 0,
      junctions: words[HEADER.junctions] ?? 0,
      gores: words[HEADER.gores] ?? 0,
      spans: words[HEADER.spans] ?? 0,
    };
    const slot = this.freeSlots.pop();
    if (slot === undefined) return null;
    const ranges: Partial<Record<Kind, readonly [number, number]>> = {};
    const blocks: (number | null)[] = [];
    const undo = () => {
      for (const kind of KINDS) {
        const range = ranges[kind];
        if (range) this.pool(kind).give(...range);
      }
      blocks.forEach((block, r) => block !== null && this.freeBlocks[r]?.push(block));
      this.freeSlots.push(slot);
      return null;
    };
    for (const kind of KINDS) {
      const start = this.pool(kind).take(counts[kind]);
      if (start === null) return undo();
      ranges[kind] = [start, counts[kind]];
    }
    for (const [r, total] of totals.entries()) {
      if (total === 0) {
        blocks.push(null);
        continue;
      }
      const repeat = this.repeats[r];
      if (repeat && total > repeat.blockSize) throw new Error(`Roads: a tile places ${total} ${repeat.name} instances, more than its index allows`);
      const block = this.freeBlocks[r]?.pop();
      if (block === undefined) return undo();
      blocks.push(block);
    }
    const resident: Resident = { slot, origin, ranges: ranges as Record<Kind, readonly [number, number]>, blocks, instances: totals, box };
    let offset = bytes.byteOffset + headerSize(repeats) * 16;
    for (const kind of KINDS) {
      const [start, records] = resident.ranges[kind];
      const pool = this.pool(kind);
      const floats = records * pool.stride * 4;
      pool.write(start, new Float32Array(bytes.buffer, offset, floats));
      offset += floats * 4;
    }
    this.stamp(resident, slot);
    const tile = this.buffers.tiles.array;
    const bases = [resident.ranges.segments[0], resident.ranges.ways[0], resident.ranges.sections[0], resident.ranges.junctions[0]];
    tile.set([0, 0, 0, 0, ...bases], slot * TILE_STRIDE * 4);
    const items: Items = [];
    const [ways, wayCount] = resident.ranges.ways;
    for (let i = 0; i < wayCount; i++) items.push(WORK_KIND.wayPlanes, ways + i, slot, 0);
    const [junctions, junctionCount] = resident.ranges.junctions;
    for (let i = 0; i < junctionCount; i++) items.push(WORK_KIND.junctionPlane, junctions + i, 0, 0);
    this.planes.push(items);
    this.place(resident);
    return resident;
  }

  /** Move the repeats' origin to `origin`, placing every instance again from it. */
  rebase(origin: Vector3): void {
    this.origin.copy(origin);
    for (const repeat of this.repeats) repeat.position.copy(origin);
    for (const resident of this.placing) this.place(resident);
  }

  /** Queue placing `resident`'s repeat instances relative to the repeats' origin, and bound their clusters. */
  private place(resident: Resident): void {
    const work = this.repeats.map((): Items => []);
    const [spans, spanCount] = resident.ranges.spans;
    const records = this.buffers.spans.attribute.array;
    resident.blocks.forEach((block, r) => {
      const repeat = this.repeats[r];
      const items = work[r];
      if (block === null || !repeat || !items) return;
      const first = block * repeat.blockSize;
      for (let i = 0; i < spanCount; i++) if (records[(spans + i) * SPAN.size * 4 + 1] === r) items.push(WORK_KIND.scatter, spans + i, resident.slot, first);
      items.push(WORK_KIND.live, block, resident.instances[r] ?? 0, 0);
      repeat.clusters[block]?.boundingBox.copy(resident.box).expandByScalar(repeat.extent).translate(shift.copy(this.origin).negate());
      repeat.dispatchEvent({ type: "clusterschange" });
      this.placing.add(resident);
    });
    this.placements.push(work);
  }

  /** Free what `resident` took; its repeats' blocks are cleared and free again from the next frame. */
  remove(resident: Resident): void {
    this.stamp(resident, NO_TILE);
    for (const kind of KINDS) this.pool(kind).give(...resident.ranges[kind]);
    this.buffers.tiles.array.fill(0, resident.slot * TILE_STRIDE * 4, (resident.slot + 1) * TILE_STRIDE * 4);
    this.freeSlots.push(resident.slot);
    const work = this.repeats.map((): Items => []);
    resident.blocks.forEach((block, r) => {
      const repeat = this.repeats[r];
      if (block === null || !repeat) return;
      work[r]?.push(WORK_KIND.live, block, 0, 0, WORK_KIND.clear, block * repeat.blockSize, repeat.blockSize, 0);
      this.quarantined[r]?.push(block);
      repeat.clusters[block]?.boundingBox.makeEmpty();
      repeat.dispatchEvent({ type: "clusterschange" });
    });
    this.placing.delete(resident);
    this.placements.push(work);
  }

  /** Mark whether `resident` draws, and where its origin lies from the camera at `camera` (x, z). */
  draw(resident: Resident, drawn: boolean, camera: readonly [number, number]): void {
    const at = resident.slot * TILE_STRIDE * 4;
    const tile = this.buffers.tiles.array;
    tile[at] = resident.origin[0] - camera[0];
    tile[at + 1] = resident.origin[1] - camera[1];
    tile[at + 2] = drawn ? 1 : 0;
  }

  /** Upload the tile table as it now is. */
  commit(): void {
    this.buffers.tiles.needsUpdate = true;
  }

  /**
   * This frame's work: the work list written, the range of the planes pass and of each repeat's pass. Quarantined
   * blocks become free.
   */
  takeWork(): { planes: [number, number]; repeats: [number, number][] } {
    const list = this.buffers.work.array;
    const capacity = list.length / 4;
    let at = 0;
    const append = (items: Items) => {
      list.set(items, at * 4);
      at += items.length / 4;
    };
    const planes = this.planes.splice(0).flat();
    if (planes.length / 4 > capacity) throw new Error("Roads: more junctions arrived in a frame than its work list holds");
    append(planes);
    const planeRange: [number, number] = [0, at];
    const perRepeat = this.repeats.map((_, r) => this.placements.flatMap((work) => work[r] ?? []));
    this.placements.length = 0;
    const repeats = perRepeat.map((items): [number, number] => {
      const first = at;
      if (at + items.length / 4 > capacity) throw new Error("Roads: more repeats arrived in a frame than its work list holds");
      append(items);
      return [first, at - first];
    });
    if (at > 0) {
      this.buffers.work.clearUpdateRanges();
      this.buffers.work.addUpdateRange(0, at * 4);
      this.buffers.work.needsUpdate = true;
    }
    this.quarantined.forEach((blocks, r) => this.freeBlocks[r]?.push(...blocks.splice(0)));
    return { planes: planeRange, repeats };
  }

  private stamp(resident: Resident, value: number): void {
    const { segments, junctions, gores } = resident.ranges;
    this.buffers.segments.stamp(...segments, SEGMENT.weight * 4 + 3, value);
    this.buffers.junctions.stamp(...junctions, JUNCTION.head * 4 + 3, value);
    this.buffers.gores.stamp(...gores, GORE.head * 4 + 2, value);
  }

  private pool(kind: Kind): Pool {
    return this.buffers[kind];
  }
}

const shift = new Vector3();
