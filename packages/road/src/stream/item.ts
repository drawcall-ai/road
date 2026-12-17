import { DefaultLoadingManager, type LoadingManager } from "three/webgpu";

/**
 * A Roads' item on a LoadingManager, held while a view misses tiles, so that an app can wait for a complete frame as
 * it waits for its loads. The manager hears of it in a microtask, outside three's render.
 */
export class LoadingItem {
  private holding: LoadingManager | undefined;

  constructor(
    private readonly name: string,
    readonly manager: LoadingManager = DefaultLoadingManager,
  ) {}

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
}
