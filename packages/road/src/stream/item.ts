import { DefaultLoadingManager, type LoadingManager } from "three/webgpu";

/** What the item reads of the renderer drawing the Roads: how many renders it ran. */
interface Renders {
  readonly info: { readonly render: { readonly calls: number } };
}

/** How long a held item waits between looks at its renderer's renders: a frame's time. */
const LOOK_MS = 16;

/**
 * A Roads' item on a LoadingManager, held while a view misses tiles, so that an app can wait for a complete frame as
 * it waits for its loads. The manager hears of it in a microtask, outside three's render. A Roads its renderer rendered
 * around for a frame without updating it (hidden, on a layer no camera tests, out of the scene) ends its item; its next
 * update starts it again.
 */
export class LoadingItem {
  private holding: LoadingManager | undefined;
  private updated = false;
  private renders = 0;
  private looking = false;

  constructor(
    private readonly name: string,
    readonly manager: LoadingManager = DefaultLoadingManager,
  ) {}

  /** An update by `renderer`'s camera: hold the item if `held`, and while it is held, watch for renders without one. */
  sync(renderer: Renders, held: boolean): void {
    this.updated = true;
    this.hold(held);
    if (this.holding && !this.looking) {
      this.renders = renderer.info.render.calls;
      this.look(renderer);
    }
  }

  hold(held: boolean): void {
    if (held === (this.holding !== undefined)) return;
    const { name } = this;
    if (held) {
      const manager = (this.holding = this.manager);
      queueMicrotask(() => manager.itemStart(name));
      return;
    }
    const manager = this.holding;
    this.holding = undefined;
    if (manager) queueMicrotask(() => manager.itemEnd(name));
  }

  /** Report a failure on the manager and end the item. */
  fail(): void {
    const { manager, name } = this;
    queueMicrotask(() => manager.itemError(name));
    this.hold(false);
  }

  private look(renderer: Renders): void {
    this.looking = true;
    this.updated = false;
    const timer: unknown = setTimeout(() => {
      this.looking = false;
      if (!this.holding) return;
      const renders = renderer.info.render.calls;
      if (renders !== this.renders && !this.updated) return this.hold(false);
      this.renders = renders;
      this.look(renderer);
    }, LOOK_MS);
    // A held item must not hold Node.js open.
    if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") timer.unref();
  }
}
