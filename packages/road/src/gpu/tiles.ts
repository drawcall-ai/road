import { byRegion, GORE, HEADER, headerSize, JUNCTION, REGIONS, NO_TILE, SEGMENT, SPAN, type Region } from "../format.js";
import { Vector3, type Box3 } from "three/webgpu";
import type { RoadRepeat } from "../repeats.js";
import { MAX_TILES, type Buffers } from "./buffers.js";
import type { Pool } from "./pool.js";
import { WORK_KIND } from "./prepare.js";
import { TILE_STRIDE } from "./records.js";

// Tiles on the GPU: each holds a slot of the tile table and a range of every pool, copied from its file region by
// region, and in a leaf a block of each repeat's instances. What arrives queues the work its passes do once.

/** A tile on the GPU. */
export interface Resident {
  slot: number;
  /** Its origin in the Roads' space. */
  origin: readonly [number, number];
  ranges: Record<Region, readonly [start: number, records: number]>;
  /** The block of each repeat it placed instances in, by repeat. */
  blocks: (number | null)[];
  /** Instances per repeat, by repeat. */
  instances: number[];
  /** Its bounds in the Roads' space, which bound its repeats' clusters. */
  box: Box3;
}

/** Work items one pass runs, as uvec4s. */
type Items = number[];

/** What a tile could not get: a slot of the tile table, records of some regions, or a block of some repeats, by index. */
export interface Shortage {
  slot: boolean;
  regions: Region[];
  repeats: number[];
}

/** Whether `added` made it onto the GPU. */
export const isResident = (added: Resident | Shortage): added is Resident => "ranges" in added;

export class TileStore {
  private readonly freeSlots = Array.from({ length: MAX_TILES }, (_, i) => MAX_TILES - 1 - i);
  private readonly freeBlocks: number[][];
  private readonly planes: Items[] = [];
  /** Per repeat, what removed tiles leave to clear: run before any placement, so that a freed block takes new instances at once. */
  private readonly clears: Items[];
  /** Per resident placing instances, its placements still to run, per repeat. */
  private readonly placements = new Map<Resident, Items[]>();
  private readonly placing = new Set<Resident>();
  /** Where the repeats' instances are placed from: near the camera, so that f32 matrices stay precise. */
  readonly origin = new Vector3();

  constructor(
    private readonly buffers: Buffers,
    private readonly repeats: readonly RoadRepeat[],
  ) {
    this.freeBlocks = repeats.map((repeat) => Array.from({ length: repeat.clusters.length }, (_, i) => repeat.clusters.length - 1 - i));
    this.clears = repeats.map(() => []);
    this.buffers.tiles.array.fill(0);
    // No tile owns a record yet: the cull pass skips them all.
    for (const region of ["segments", "junctions", "gores"] as const) this.stampRange(region, 0, this.buffers[region].capacity, NO_TILE);
  }

  /** Copy `file`, a tile's bytes, into the pools; what it lacks if the table, a pool or a repeat's blocks lack room, taking nothing then. */
  add(file: Uint8Array, origin: readonly [number, number], box: Box3): Resident | Shortage {
    // Regions are read as f32 in place, which needs 4-byte alignment.
    const bytes = file.byteOffset % 4 === 0 ? file : file.slice();
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, HEADER.words);
    const repeats = words[HEADER.repeats] ?? 0;
    if (repeats !== this.repeats.length) throw new Error("Roads: a tile names other repeats than its index");
    const totals = Array.from(new Uint32Array(bytes.buffer, bytes.byteOffset + HEADER.words * 4, repeats));
    totals.forEach((total, r) => {
      const repeat = this.repeats[r];
      if (repeat && total > repeat.blockSize) throw new Error(`Roads: a tile places ${total} ${repeat.name} instances, more than its index allows`);
    });
    const counts = byRegion((region) => words[HEADER[region]] ?? 0);
    const slot = this.freeSlots.pop();
    const starts = byRegion((region) => this.pool(region).take(counts[region]));
    const blocks = totals.map((total, r) => (total > 0 ? (this.freeBlocks[r]?.pop() ?? null) : null));
    const shortage: Shortage = {
      slot: slot === undefined,
      regions: REGIONS.filter((region) => starts[region] === null),
      repeats: totals.flatMap((total, r) => (total > 0 && blocks[r] === null ? [r] : [])),
    };
    if (slot === undefined || shortage.regions.length > 0 || shortage.repeats.length > 0) {
      for (const region of REGIONS) {
        const start = starts[region];
        if (start !== null) this.pool(region).give(start, counts[region]);
      }
      blocks.forEach((block, r) => block !== null && this.freeBlocks[r]?.push(block));
      if (slot !== undefined) this.freeSlots.push(slot);
      return shortage;
    }
    const ranges = byRegion((region): readonly [number, number] => [starts[region] ?? 0, counts[region]]);
    const resident: Resident = { slot, origin, ranges, blocks, instances: totals, box };
    let offset = bytes.byteOffset + headerSize(repeats) * 16;
    for (const region of REGIONS) {
      const [start, records] = resident.ranges[region];
      const pool = this.pool(region);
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
    // Their matrices too: three updated the scene's before this render's update, and draws with them.
    for (const repeat of this.repeats) {
      repeat.position.copy(origin);
      repeat.updateMatrixWorld(true);
    }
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
    this.placements.set(resident, work);
  }

  /** Free what `resident` took; its repeats' blocks are cleared before anything is placed in them again. */
  remove(resident: Resident): void {
    this.stamp(resident, NO_TILE);
    for (const region of REGIONS) this.pool(region).give(...resident.ranges[region]);
    this.buffers.tiles.array.fill(0, resident.slot * TILE_STRIDE * 4, (resident.slot + 1) * TILE_STRIDE * 4);
    this.freeSlots.push(resident.slot);
    resident.blocks.forEach((block, r) => {
      const repeat = this.repeats[r];
      if (block === null || !repeat) return;
      this.clears[r]?.push(WORK_KIND.live, block, 0, 0, WORK_KIND.clear, block * repeat.blockSize, repeat.blockSize, 0);
      this.freeBlocks[r]?.push(block);
      repeat.clusters[block]?.boundingBox.makeEmpty();
      repeat.dispatchEvent({ type: "clusterschange" });
    });
    this.placing.delete(resident);
    this.placements.delete(resident);
  }

  /** Mark whether `resident` is shown this frame, and where its origin lies from the camera at `camera` (x, z). */
  show(resident: Resident, shown: boolean, camera: readonly [number, number]): void {
    const at = resident.slot * TILE_STRIDE * 4;
    const tile = this.buffers.tiles.array;
    tile[at] = resident.origin[0] - camera[0];
    tile[at + 1] = resident.origin[1] - camera[1];
    tile[at + 2] = shown ? 1 : 0;
  }

  /** Upload the tile table as it now is. */
  commit(): void {
    this.buffers.tiles.needsUpdate = true;
  }

  /**
   * This frame's work, written to the work list: the range of the planes pass, and per repeat the range clearing what
   * left and then the range placing what arrived, each run by the repeat's passes in that order.
   */
  takeWork(): { planes: [number, number]; repeats: { clears: [number, number]; placements: [number, number] }[] } {
    const list = this.buffers.work.array;
    const capacity = list.length / 4;
    let at = 0;
    const append = (items: Items): [number, number] => {
      const first = at;
      if (at + items.length / 4 > capacity) throw new Error("Roads: more arrived in a frame than its work list holds");
      list.set(items, at * 4);
      at += items.length / 4;
      return [first, at - first];
    };
    const planes = append(this.planes.splice(0).flat());
    const placements = [...this.placements.values()];
    this.placements.clear();
    const repeats = this.repeats.map((_, r) => ({
      clears: append(this.clears[r]?.splice(0) ?? []),
      placements: append(placements.flatMap((work) => work[r] ?? [])),
    }));
    if (at > 0) {
      this.buffers.work.clearUpdateRanges();
      this.buffers.work.addUpdateRange(0, at * 4);
      this.buffers.work.needsUpdate = true;
    }
    return { planes, repeats };
  }

  private stamp(resident: Resident, value: number): void {
    for (const region of ["segments", "junctions", "gores"] as const) this.stampRange(region, ...resident.ranges[region], value);
  }

  /** Stamp `value` as the owning tile slot of `region`'s records [start, start + records). */
  private stampRange(region: "segments" | "junctions" | "gores", start: number, records: number, value: number): void {
    const at = { segments: SEGMENT.weight * 4 + 3, junctions: JUNCTION.head * 4 + 3, gores: GORE.head * 4 + 2 }[region];
    this.buffers[region].stamp(start, records, at, value);
  }

  private pool(region: Region): Pool {
    return this.buffers[region];
  }
}

const shift = new Vector3();
