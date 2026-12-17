import { FETCHES, type RoadIndex } from "../loader/road-index.js";
import { isResident, type Resident, type Shortage, type TileStore } from "../gpu/tiles.js";
import type { TileNode } from "./tree.js";

// Fetching and uploading tiles within a phone's budgets: a few fetches at a time, most wanted first, and about half a
// megabyte copied to the GPU per update. A round is the updates of each camera drawing the Roads, once; what a view used
// in this round or the last stays. A tile that does not fit takes the room of those no view used for longest; one that
// does not fit beside what the views use waits, crowded out, while coarser tiles draw. A tile that fails to load is
// fetched again after a while, twice as long each time, as a phone's connection may only have dropped for a moment;
// one no view wants when its wait ends is forgotten, to fail anew if a view wants it later.

const UPLOAD_BYTES = 512 * 1024;
/** Rounds before a failed tile is fetched again, the first time: about a second at 60 frames a second. */
const RETRY_ROUNDS = 60;
/** The longest wait between fetches of a failed tile, in rounds: about a minute. */
const RETRY_MOST = 3600;

export class Loads {
  private fetching = 0;
  private warned = false;
  /** Tiles holding their bytes, not yet on the GPU: arrived, or crowded out. */
  private readonly fetched = new Set<TileNode>();
  /** Each tile failing to load: its first error, its failures, and the round from which it is fetched again. */
  private readonly retries = new Map<TileNode, { error: Error; failures: number; from: number }>();
  private round = 0;
  private disposed = false;
  /** Every tile on the GPU, and what it holds there. */
  readonly residents = new Map<TileNode, Resident>();

  constructor(
    private readonly index: RoadIndex,
    private readonly store: Pick<TileStore, "add" | "remove">,
    private readonly onFail: (error: Error) => void,
  ) {}

  /** The error of the first tile still failing to load and not yet forgotten, which `Roads.error` reports. */
  get error(): Error | undefined {
    return this.retries.values().next().value?.error;
  }

  /** Whether a tile is on its way: fetching, or arrived and not yet tried. */
  get busy(): boolean {
    return this.fetching > 0 || [...this.fetched].some((node) => node.state === "arrived");
  }

  /** Start fetching the most wanted of `want` that are not yet on their way, within the budget, in `round`. */
  fetch(want: readonly TileNode[], round: number): void {
    this.round = round;
    // A failed tile is fetched again once its wait is over; one no view wants any more is forgotten, to fail anew.
    for (const [node, { from }] of this.retries) {
      if (round < from) continue;
      if (node.state === "failed") node.state = "absent";
      if (node.state === "absent" && node.wanted < round - 1) this.retries.delete(node);
    }
    for (const node of want) {
      if (this.fetching >= FETCHES) return;
      if (node.state !== "absent") continue;
      node.state = "loading";
      this.fetching++;
      this.index.load(node.name).then(
        (bytes) => {
          this.fetching--;
          // A fetch landing after the Roads is gone keeps nothing and reports nothing.
          if (this.disposed) return;
          this.retries.delete(node);
          node.bytes = bytes;
          node.state = "arrived";
          this.fetched.add(node);
        },
        (reason: unknown) => {
          this.fetching--;
          if (this.disposed) return;
          this.fail(node, reason instanceof Error ? reason : new Error(String(reason)));
        },
      );
    }
  }

  /**
   * Copy arrived tiles to the GPU, those of `want` first, within the update's budget, making room from tiles that no
   * view used in `round` or the one before.
   */
  upload(want: readonly TileNode[], round: number): void {
    // A crowded tile no view uses any more lets go of its bytes; it is fetched again if one needs it.
    for (const node of this.fetched)
      if (node.state === "crowded" && !inUse(node, round)) {
        this.fetched.delete(node);
        node.bytes = null;
        node.state = "absent";
      }
    const order = [...want.filter((node) => this.fetched.has(node)), ...[...this.fetched].filter((node) => !want.includes(node))];
    let budget = UPLOAD_BYTES;
    for (const node of order) {
      if (budget <= 0) return;
      const { bytes } = node;
      if (!bytes) continue;
      // Only a tile a view wanted this round or the last makes room; one that arrived after the views moved on takes
      // free room or none.
      const wanted = node.wanted >= round - 1;
      let resident = this.store.add(bytes, node.origin, node.box);
      while (wanted && !isResident(resident) && this.evict(round, resident)) resident = this.store.add(bytes, node.origin, node.box);
      if (!isResident(resident) && !wanted) {
        this.fetched.delete(node);
        node.bytes = null;
        node.state = "absent";
        continue;
      }
      if (!isResident(resident)) {
        // It tries again each round, as the views move on and free room.
        node.state = "crowded";
        if (!this.warned) console.warn("Roads: the view needs more tiles than a Roads holds; coarser tiles draw in their place");
        this.warned = true;
        continue;
      }
      this.fetched.delete(node);
      node.bytes = null;
      budget -= bytes.byteLength;
      node.state = "resident";
      node.used = round;
      this.residents.set(node, resident);
    }
  }

  private fail(node: TileNode, error: Error): void {
    node.state = "failed";
    const earlier = this.retries.get(node);
    const failures = (earlier?.failures ?? 0) + 1;
    this.retries.set(node, { error: earlier?.error ?? error, failures, from: this.round + Math.min(RETRY_ROUNDS * 2 ** (failures - 1), RETRY_MOST) });
    // A tile reports its first failure only.
    if (!earlier) this.onFail(error);
  }

  /** Free the tile no view uses that was used longest ago and frees some of what is short; false if there is none. */
  private evict(round: number, short: Shortage): boolean {
    const frees = ({ ranges, blocks }: Resident) =>
      short.slot || short.regions.some((region) => ranges[region][1] > 0) || short.repeats.some((r) => (blocks[r] ?? null) !== null);
    let oldest: [TileNode, Resident] | null = null;
    for (const [node, resident] of this.residents)
      if (node.level > 0 && !inUse(node, round) && frees(resident) && (!oldest || node.used < oldest[0].used)) oldest = [node, resident];
    if (!oldest) return false;
    const [node, resident] = oldest;
    this.store.remove(resident);
    node.state = "absent";
    this.residents.delete(node);
    return true;
  }

  dispose(): void {
    this.disposed = true;
    for (const resident of this.residents.values()) this.store.remove(resident);
    this.residents.clear();
    this.fetched.clear();
  }
}

/** Whether a view used `node` in `round` or the one before: a camera later in the round may not have updated yet. */
const inUse = (node: TileNode, round: number): boolean => node.used >= round - 1;
