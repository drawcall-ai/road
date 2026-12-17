import { StorageBufferAttribute } from "three/webgpu";

/**
 * A fixed-size storage buffer of vec4 records that tiles take ranges of: what streaming writes into and frees, never
 * reallocated, so that the pipelines reading it stay as they were compiled. Writes go up as update ranges of the CPU
 * copy, which three uploads before the next pass that reads the buffer.
 */
export class Pool {
  readonly attribute: StorageBufferAttribute;
  /** Free ranges, in records, ordered by start. */
  private readonly free: [start: number, length: number][];

  constructor(
    readonly capacity: number,
    /** vec4s per record. */
    readonly stride: number,
  ) {
    this.attribute = new StorageBufferAttribute(new Float32Array(Math.max(capacity, 1) * stride * 4), 4);
    this.free = capacity > 0 ? [[0, capacity]] : [];
  }

  /** Where the last range taken ends: no record past it belongs to a tile. */
  get end(): number {
    const last = this.free.at(-1);
    return last && last[0] + last[1] === this.capacity ? last[0] : this.capacity;
  }

  /** The first record of a free range of `records`, taken; null if none is long enough. */
  take(records: number): number | null {
    if (records === 0) return 0;
    const i = this.free.findIndex(([, length]) => length >= records);
    const range = this.free[i];
    if (!range) return null;
    const start = range[0];
    if (range[1] === records) this.free.splice(i, 1);
    else range.splice(0, 2, start + records, range[1] - records);
    return start;
  }

  /** Give back the range [start, start + records). */
  give(start: number, records: number): void {
    if (records === 0) return;
    const i = this.free.findIndex(([at]) => at > start);
    const at = i < 0 ? this.free.length : i;
    this.free.splice(at, 0, [start, records]);
    // Merge with the neighbours it touches.
    const next = this.free[at + 1];
    const range = this.free[at];
    if (range && next && range[0] + range[1] === next[0]) {
      range[1] += next[1];
      this.free.splice(at + 1, 1);
    }
    const previous = this.free[at - 1];
    const merged = this.free[at];
    if (previous && merged && previous[0] + previous[1] === merged[0]) {
      previous[1] += merged[1];
      this.free.splice(at, 1);
    }
  }

  /** Copy `data`, whole records, to record `start`. */
  write(start: number, data: Float32Array): void {
    if (data.length === 0) return;
    const offset = start * this.stride * 4;
    this.attribute.array.set(data, offset);
    this.attribute.addUpdateRange(offset, data.length);
    this.attribute.needsUpdate = true;
  }

  /** Set float `at` of each record in [start, start + records) to `value`: how the runtime marks which tile owns them. */
  stamp(start: number, records: number, at: number, value: number): void {
    if (records === 0) return;
    const { array } = this.attribute;
    const offset = start * this.stride * 4;
    for (let i = 0; i < records; i++) array[offset + i * this.stride * 4 + at] = value;
    this.attribute.addUpdateRange(offset, records * this.stride * 4);
    this.attribute.needsUpdate = true;
  }
}
