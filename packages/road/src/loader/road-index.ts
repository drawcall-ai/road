import type { IndexFile } from "../format.js";

/** Tiles a Roads fetches at once. */
export const FETCHES = 4;

/** A baked network: its index, which lists the tiles, and how to fetch a tile's bytes. `Roads` streams from it. */
export class RoadIndex {
  private readonly started = new Map<string, Promise<Uint8Array>>();

  /** @internal `prefetch` names tiles to start fetching now, for the loads that will take them. */
  constructor(
    /** @internal */
    readonly file: IndexFile,
    private readonly fetchTile: (name: string) => Promise<Uint8Array>,
    prefetch: readonly string[] = [],
  ) {
    for (const name of prefetch) {
      const fetching = fetchTile(name);
      // A failed prefetch fails the load that takes it.
      fetching.catch(() => undefined);
      this.started.set(name, fetching);
    }
  }

  /** @internal The bytes of tile `name`, from a fetch already under way if there is one. */
  load(name: string): Promise<Uint8Array> {
    const started = this.started.get(name);
    if (started) {
      this.started.delete(name);
      return started;
    }
    return this.fetchTile(name);
  }
}
