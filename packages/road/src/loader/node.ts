import { CachedRoadLoader as BrowserCachedRoadLoader } from "./index.js";

/** CachedRoadLoader in Node, as the cache plugin runs it: each load bakes or finds every tile, so that none is pruned. */
export class CachedRoadLoader extends BrowserCachedRoadLoader {
  protected override readonly buildsAll = true;
}
