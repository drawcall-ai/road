import { DefaultLoadingManager, type LoadingManager } from "three/webgpu";

/** What the item reads of the renderer drawing the Roads: how many renders it ran. */
interface Renders {
  readonly info: { readonly render: { readonly calls: number } };
}

/** How long a held item waits between looks at its renderer's renders: a frame's time. */
const LOOK_MS = 16;

/**
 * A Roads' item on a LoadingManager, held while the view of any camera drawing it, in this round or the last, misses
 * tiles, so that an app can wait for a complete frame as it waits for its loads. The manager hears of it in a
 * microtask, outside three's render. A Roads its renderer rendered around for a frame without updating it (hidden, on a
 * layer no camera tests, out of the scene) ends its item; its next update starts it again.
 */
export class LoadingItem {
  private held = false;
  /** The round in which each camera's view last missed tiles. */
  private readonly lacking = new Map<object, number>();
  private updated = false;
  private renders = 0;
  private looking = false;

  constructor(
    private readonly name: string,
    private readonly manager: LoadingManager = DefaultLoadingManager,
  ) {}

  /** An update by `renderer` with `camera` in `round`, whose view `lacks` tiles or not; while held, watch for renders without one. */
  sync(renderer: Renders, camera: object, round: number, lacks: boolean): void {
    this.updated = true;
    if (lacks) this.lacking.set(camera, round);
    else this.lacking.delete(camera);
    for (const [view, last] of this.lacking) if (last < round - 1) this.lacking.delete(view);
    this.hold(this.lacking.size > 0);
    if (this.held && !this.looking) this.look(renderer);
  }

  /** End the item, until an update finds a view missing tiles again. */
  end(): void {
    this.lacking.clear();
    this.hold(false);
  }

  /** Report a failure on the manager and end the item. */
  fail(): void {
    this.report();
    this.end();
  }

  /** Report a failure on the manager, such as a tile's that its parent draws in place of, keeping the item as it is. */
  report(): void {
    const { manager, name } = this;
    queueMicrotask(() => manager.itemError(name));
  }

  private hold(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    const { manager, name } = this;
    queueMicrotask(() => (held ? manager.itemStart(name) : manager.itemEnd(name)));
  }

  /**
   * Look a frame's time apart at the renderer's renders: renders since the last look without an update in between end
   * the item. The first look only counts them, as renders nested in the one that updated it, such as a shadow map's,
   * come after its update.
   */
  private look(renderer: Renders): void {
    this.looking = true;
    const timer: unknown = setTimeout(() => {
      this.looking = false;
      if (!this.held) return;
      const renders = renderer.info.render.calls;
      if (renders !== this.renders && !this.updated) return this.end();
      this.renders = renders;
      this.updated = false;
      this.look(renderer);
    }, LOOK_MS);
    // A held item must not hold Node.js open.
    if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") timer.unref();
  }
}
