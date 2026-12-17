import { Loader, type LoadingManager } from "three/webgpu";
import { CacheEntry } from "@drawcall/cache";
import type { RoadNetwork } from "../network/types.js";
import { INDEX_FORMAT, tileName, type IndexFile } from "../bake/index.js";
import { RoadIndex } from "./road-index.js";

/** Makes the network to bake: plain data, made anew each time it is called. */
export type RoadSource = () => RoadNetwork | Promise<RoadNetwork>;

/** What to bake: an inline `source` the cache plugin finds in the app's modules. */
export interface RoadRequest {
  source: RoadSource;
}

/** Whether this runs in Node, as the cache plugin warms loads: there, every output is requested so none is pruned. */
const warming = import.meta.env?.SSR !== false && typeof Reflect.get(Reflect.get(globalThis, "process") ?? {}, "getBuiltinModule") === "function";

/**
 * Bakes a network once, in Node through @drawcall/cache, into an index and one file per tile, and loads them in
 * browsers: the index at once and the coarsest tile with it, the other tiles as a `Roads` streams them. A tile the
 * cache lacks fails its load.
 */
export class CachedRoadLoader extends Loader<RoadIndex, RoadRequest> {
  constructor(manager?: LoadingManager) {
    super(manager);
  }

  override load(
    request: RoadRequest,
    onLoad: (index: RoadIndex) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (error: unknown) => void,
  ): void {
    this.loadAsync(request).then(onLoad, onError ?? ((error: unknown) => console.error(error)));
  }

  override async loadAsync(request: RoadRequest): Promise<RoadIndex> {
    const entry = new CacheEntry({
      version: "@drawcall/road@1",
      inputs: { source: request.source },
      // Cheap, as it runs again on every hit: the source runs in compute.
      resolve: ({ source }) => source,
      compute: async (_, source) => {
        const { bake } = await import("../bake/index.js");
        return bake(await source());
      },
    });
    const key = "@drawcall/road index";
    this.manager.itemStart(key);
    try {
      const file: IndexFile = JSON.parse(new TextDecoder().decode(await entry.load("index.json")));
      if (file.format !== INDEX_FORMAT) throw new Error(`CachedRoadLoader: the index has format ${file.format}, not ${INDEX_FORMAT}: bake it again`);
      const index = new RoadIndex(file, (name) => entry.load(name));
      const stored = file.tiles.filter((tile) => tile[11] > 0);
      if (warming) await Promise.all(stored.map(([level, x, z]) => entry.load(tileName(level, x, z))));
      else {
        // The coarsest tiles with something of their own: the first that draw anything.
        const coarsest = Math.min(...stored.map(([level]) => level));
        for (const [level, x, z] of stored) if (level === coarsest) index.prefetch(tileName(level, x, z));
      }
      return index;
    } catch (error) {
      this.manager.itemError(key);
      throw error;
    } finally {
      this.manager.itemEnd(key);
    }
  }
}
