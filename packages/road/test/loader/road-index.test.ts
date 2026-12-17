import { expect, it } from "vitest";
import { bake } from "../../src/bake/index.js";
import type { IndexFile } from "../../src/format.js";
import { RoadIndex } from "../../src/loader/road-index.js";
import { town } from "../fixtures/town.js";

it("hands a load the fetch its prefetch started, once, and fetches anew after", async () => {
  const outputs = bake(town());
  const file: IndexFile = JSON.parse(new TextDecoder().decode(outputs["index.json"]));
  const fetched: string[] = [];
  const name = "tile-0-0-0.bin";
  const index = new RoadIndex(
    file,
    async (tile) => {
      fetched.push(tile);
      return outputs[tile] ?? new Uint8Array();
    },
    [name],
  );
  expect(fetched).toEqual([name]);
  expect(await index.load(name)).toBe(outputs[name]);
  expect(fetched).toEqual([name]);
  await index.load(name);
  expect(fetched).toEqual([name, name]);
});

it("fails the load that takes a failed prefetch", async () => {
  const file: IndexFile = JSON.parse(new TextDecoder().decode(bake(town())["index.json"]));
  const index = new RoadIndex(file, () => Promise.reject(new Error("offline")), ["tile-0-0-0.bin"]);
  await expect(index.load("tile-0-0-0.bin")).rejects.toThrow("offline");
});
