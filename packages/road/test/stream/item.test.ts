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
  const camera = {};
  // Each render updates it while it is drawn.
  for (let i = 0; i < 8; i++) {
    renderer.info.render.calls++;
    item.sync(renderer, camera, 0, true);
    await new Promise((resolve) => setTimeout(resolve, 8));
  }
  expect(events).toEqual(["start"]);
  // Rendered without updating it, as when hidden: the item ends.
  renderer.info.render.calls += 2;
  await frame();
  await frame();
  expect(events).toEqual(["start", "end"]);
  item.sync(renderer, camera, 0, true);
  await Promise.resolve();
  expect(events).toEqual(["start", "end", "start"]);
});

it("stays held while any camera's view misses tiles, and ends once every view of the round has them", async () => {
  const events: string[] = [];
  const manager = new LoadingManager();
  manager.itemStart = () => void events.push("start");
  manager.itemEnd = () => void events.push("end");
  const renderer = { info: { render: { calls: 0 } } };
  const item = new LoadingItem("Roads", manager);
  const [main, minimap] = [{}, {}];
  // The main view misses tiles for three rounds, the minimap has all it needs.
  for (let round = 0; round < 3; round++) {
    item.sync(renderer, main, round, true);
    item.sync(renderer, minimap, round, false);
  }
  await Promise.resolve();
  expect(events).toEqual(["start"]);
  item.sync(renderer, main, 3, false);
  item.sync(renderer, minimap, 3, false);
  await Promise.resolve();
  expect(events).toEqual(["start", "end"]);
});

it("reports a tile's failure without ending the item", async () => {
  const events: string[] = [];
  const manager = new LoadingManager();
  manager.itemStart = () => void events.push("start");
  manager.itemEnd = () => void events.push("end");
  manager.itemError = () => void events.push("error");
  const item = new LoadingItem("Roads", manager);
  item.sync({ info: { render: { calls: 0 } } }, {}, 0, true);
  item.report();
  await Promise.resolve();
  expect(events).toEqual(["start", "error"]);
});

it("stays held through renders nested after its update, such as a shadow map's, at 30 frames a second", async () => {
  const events: string[] = [];
  const manager = new LoadingManager();
  manager.itemStart = () => void events.push("start");
  manager.itemEnd = () => void events.push("end");
  const renderer = { info: { render: { calls: 0 } } };
  const item = new LoadingItem("Roads", manager);
  const camera = {};
  for (let frame = 0; frame < 6; frame++) {
    renderer.info.render.calls++;
    item.sync(renderer, camera, frame, true);
    // The shadow map renders after the scene's update, within the same frame.
    renderer.info.render.calls++;
    await new Promise((resolve) => setTimeout(resolve, 33));
  }
  expect(events).toEqual(["start"]);
});
