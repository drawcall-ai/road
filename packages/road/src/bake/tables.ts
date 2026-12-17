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

  repeat({ name, extent, spacing, from = 0, to = 0, jitter = {}, chance = 1 }: Repeat): number {
    const { along = 0, across = 0, turn = 0, scale: [low, high] = [1, 1] } = jitter;
    const check = (valid: boolean, what: string) => {
      if (!valid) throw new Error(`repeat ${name}: ${what}`);
    };
    check(spacing > 0 && Number.isFinite(spacing), `spacing is a positive number of metres, not ${spacing}`);
    check(extent >= 0 && Number.isFinite(extent), `extent is a number of metres, not ${extent}`);
    check(Number.isFinite(from) && Number.isFinite(to), `from and to are stations, not ${from} and ${to}`);
    check(along >= 0 && along < spacing / 2, `jitter.along is under half the spacing, ${spacing / 2} m, not ${along}`);
    check(across >= 0 && Number.isFinite(across) && turn >= 0 && Number.isFinite(turn), "jitter.across and jitter.turn are finite and not negative");
    check(low > 0 && high >= low && Number.isFinite(high), `jitter.scale is [low, high] with 0 < low <= high, not [${low}, ${high}]`);
    check(chance >= 0 && chance <= 1, `chance is 0 to 1, not ${chance}`);
    let id = this.repeatIds.get(name);
    if (id === undefined) {
      id = this.tables.repeats.length;
      this.tables.repeats.push({ name, extent: 0, scale: [low, high], most: 0 });
      this.repeatIds.set(name, id);
    }
    const entry = this.tables.repeats[id];
    if (entry) {
      entry.extent = Math.max(entry.extent, extent * high);
      entry.scale = [Math.min(entry.scale[0], low), Math.max(entry.scale[1], high)];
    }
    return id;
  }
}
