import type { Extrusion, Marking, Repeat } from "../network/types.js";
import { STYLE, type Tables } from "../format.js";

// What every tile shares, numbered as tiles refer to it: marking styles, extrusion outlines and repeat names. The index
// carries them; the GPU holds them for every tile.

export class TableBuilder {
  readonly tables: Tables = { styles: [new Array<number>(STYLE.lines * 4).fill(0)], outlines: [], repeats: [] };
  private readonly styleIds = new Map<string, number>();
  private readonly outlineStarts = new Map<string, number>();
  private readonly repeatIds = new Map<string, number>();

  style(marking: Marking | null | undefined): number {
    if (!marking) return 0;
    if (marking.lines.length > STYLE.lines) throw new Error(`section: a marking has at most ${STYLE.lines} lines`);
    const values = marking.lines.flatMap((line) => [line.offset ?? 0, line.width, line.dash?.[0] ?? 0, line.dash?.[1] ?? 0]);
    while (values.length < STYLE.lines * 4) values.push(0, 0, 0, 0);
    const key = values.join();
    let id = this.styleIds.get(key);
    if (id === undefined) {
      id = this.tables.styles.length;
      // Each strip packs four boundaries' styles a byte each.
      if (id > 255) throw new Error("bake: a network has at most 255 different markings");
      this.tables.styles.push(values);
      this.styleIds.set(key, id);
    }
    return id;
  }

  /** Where `extrusion`'s outline starts, in points. */
  outline({ outline }: Extrusion): number {
    const values = outline.flatMap(([x, y]) => [x, y]);
    const key = values.join();
    let start = this.outlineStarts.get(key);
    if (start === undefined) {
      start = this.tables.outlines.length / 2;
      this.tables.outlines.push(...values);
      this.outlineStarts.set(key, start);
    }
    return start;
  }

  repeat({ name, extent, spacing }: Repeat): number {
    if (!(spacing > 0) || !Number.isFinite(spacing)) throw new Error(`repeat ${name}: spacing is a positive number of metres, not ${spacing}`);
    if (!(extent >= 0) || !Number.isFinite(extent)) throw new Error(`repeat ${name}: extent is a number of metres, not ${extent}`);
    let id = this.repeatIds.get(name);
    if (id === undefined) {
      id = this.tables.repeats.length;
      this.tables.repeats.push({ name, extent, most: 0 });
      this.repeatIds.set(name, id);
    }
    const entry = this.tables.repeats[id];
    if (entry) entry.extent = Math.max(entry.extent, extent);
    return id;
  }
}
