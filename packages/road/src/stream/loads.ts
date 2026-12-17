import type { RoadIndex } from "../loader/road-index.js";
import type { Shortage, TileStore } from "../gpu/tiles.js";
import type { TileNode } from "./tree.js";

// Fetching and uploading tiles within a phone's budgets: a few fetches at a time, most wanted first, and about half a
// megabyte copied to the GPU per frame. A tile that does not fit takes the room of those no view used for longest; one
// that does not fit beside what the view uses waits, crowded out, while coarser tiles draw.

const FETCHES = 4;
const UPLOAD_BYTES = 512 * 1024;

export class Loads {
  private fetching = 0;
  private warned = false;
  private readonly arrived = new Set<TileNode>();
  private readonly resident = new Set<TileNode>();
  /** The first failure, which `Roads.error` reports. */
  error: Error | undefined;

  constructor(
    private readonly index: RoadIndex,
    private readonly store: Pick<TileStore, "add" | "remove">,
    private readonly onFail: (error: Error) => void,
  ) {}

  /** Whether a tile is on its way: fetching, or arrived and not yet tried. */
  get busy(): boolean {
    return this.fetching > 0 || [...this.arrived].some((node) => node.state === "arrived");
  }

  /** Start fetching the most wanted of `want` that are not yet on their way, within the budget. */
  fetch(want: readonly TileNode[]): void {
    for (const node of want) {
      if (this.fetching >= FETCHES) return;
      if (node.state !== "absent") continue;
      node.state = "loading";
      this.fetching++;
      this.index.load(node.name).then(
        (data) => {
          this.fetching--;
          node.data = data;
          node.state = "arrived";
          this.arrived.add(node);
        },
        (reason: unknown) => {
          this.fetching--;
          this.fail(node, reason instanceof Error ? reason : new Error(String(reason)));
        },
      );
    }
  }

  /**
   * Copy arrived tiles to the GPU, those of `want` first, within the frame's budget, making room from tiles that no
   * view used since before `frame`.
   */
  upload(want: readonly TileNode[], frame: number): void {
    // A crowded tile no view used this round lets go of its bytes; it is fetched again if one needs it.
    for (const node of this.arrived)
      if (node.state === "crowded" && node.used < frame) {
        this.arrived.delete(node);
        node.data = null;
        node.state = "absent";
      }
    const order = [...want.filter((node) => this.arrived.has(node)), ...[...this.arrived].filter((node) => !want.includes(node))];
    let budget = UPLOAD_BYTES;
    for (const node of order) {
      if (budget <= 0) return;
      const data = node.data;
      if (!data) continue;
      let resident = this.store.add(data, node.origin, node.box);
      while (typeof resident === "string" && this.evict(frame, resident)) resident = this.store.add(data, node.origin, node.box);
      if (typeof resident === "string") {
        // It tries again each frame, as the view moves on and frees room.
        node.state = "crowded";
        if (!this.warned) console.warn("Roads: the view needs more tiles than a Roads holds; coarser tiles draw in their place");
        this.warned = true;
        continue;
      }
      this.arrived.delete(node);
      node.data = null;
      budget -= data.byteLength;
      node.resident = resident;
      node.state = "resident";
      node.used = frame;
      this.resident.add(node);
    }
  }

  private fail(node: TileNode, error: Error): void {
    node.state = "failed";
    this.error ??= error;
    this.onFail(error);
  }

  /** Every resident tile. */
  get residents(): ReadonlySet<TileNode> {
    return this.resident;
  }

  /** Free the tile used longest ago, before `frame`, that frees what is short; false if there is none. */
  private evict(frame: number, short: Shortage): boolean {
    const frees = (node: TileNode) => short === "room" || (node.resident?.blocks.some((block) => block !== null) ?? false);
    let oldest: TileNode | null = null;
    for (const node of this.resident) if (node.level > 0 && node.used < frame && frees(node) && (!oldest || node.used < oldest.used)) oldest = node;
    if (!oldest?.resident) return false;
    this.store.remove(oldest.resident);
    oldest.resident = null;
    oldest.state = "absent";
    this.resident.delete(oldest);
    return true;
  }

  dispose(): void {
    for (const node of this.resident) if (node.resident) this.store.remove(node.resident);
    this.resident.clear();
    this.arrived.clear();
  }
}
