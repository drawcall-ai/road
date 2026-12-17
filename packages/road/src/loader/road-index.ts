import type { IndexFile } from "../bake/index.js";

/**
 * A baked network: its index, which lists the tiles, and how to fetch a tile's bytes. `Roads` streams from it.
 * `CachedRoadLoader` makes one; so can an app with the outputs of a bake of its own.
 */
export class RoadIndex {
  private readonly started = new Map<string, Promise<Uint8Array>>();

  constructor(
    readonly file: IndexFile,
    private readonly fetchTile: (name: string) => Promise<Uint8Array>,
  ) {}

  /** The bytes of tile `name`, from a fetch already under way if there is one. */
  load(name: string): Promise<Uint8Array> {
    const started = this.started.get(name);
    if (started) {
      this.started.delete(name);
      return started;
    }
    return this.fetchTile(name);
  }

  /** Start fetching tile `name` for a later `load`. */
  prefetch(name: string): void {
    if (this.started.has(name)) return;
    const fetching = this.fetchTile(name);
    // A failed prefetch fails the load that takes it.
    fetching.catch(() => undefined);
    this.started.set(name, fetching);
  }
}
