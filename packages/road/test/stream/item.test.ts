import { expect, it } from "vitest";
import { LoadingManager } from "three/webgpu";
import { LoadingItem } from "../../src/stream/item.js";

const frame = () => new Promise((resolve) => setTimeout(resolve, 40));

it("ends its item once renders pass without an update, and holds it again on the next", async () => {
  const events: string[] = [];
  const manager = new LoadingManager();
  manager.itemStart = () => void events.push("start");
  manager.itemEnd = () => void events.push("end");
  const renderer = { info: { render: { calls: 0 } } };
  const item = new LoadingItem("Roads", manager);
  // Each render updates it while it is drawn.
  for (let i = 0; i < 8; i++) {
    renderer.info.render.calls++;
    item.sync(renderer, true);
    await new Promise((resolve) => setTimeout(resolve, 8));
  }
  expect(events).toEqual(["start"]);
  // Rendered without updating it, as when hidden: the item ends.
  renderer.info.render.calls += 2;
  await frame();
  await frame();
  expect(events).toEqual(["start", "end"]);
  item.sync(renderer, true);
  await Promise.resolve();
  expect(events).toEqual(["start", "end", "start"]);
});
