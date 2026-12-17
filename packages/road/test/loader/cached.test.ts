import { globSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
// The Node entry, as the cache plugin loads it.
import { CachedRoadLoader } from "../../src/node.js";
import { bake } from "../../src/bake/index.js";
import { TILE_ENTRY } from "../../src/format.js";
import { town } from "../fixtures/town.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const directory = join(root, "public/_cache");
// @drawcall/cache's project without its plugin: the working directory, its public directory and cache.
beforeAll(() => void vi.spyOn(process, "cwd").mockReturnValue(root));
afterAll(() => rm(join(root, "public"), { recursive: true, force: true }));

it("bakes once in Node, saving the index and every tile, and loads tiles from the cache after", async () => {
  let runs = 0;
  // Marked as the cache plugin marks a function a load passes inline.
  const source = Object.assign(
    async () => {
      runs++;
      return town();
    },
    { [Symbol.for("@drawcall/cache.function")]: "town" },
  );
  const index = await new CachedRoadLoader().loadAsync({ source });
  const stored = index.file.tiles.filter((tile) => tile[TILE_ENTRY.bytes] > 0);
  expect(globSync("entries/*/*", { cwd: directory })).toHaveLength(stored.length + 1);
  expect(runs).toBe(1);

  const again = await new CachedRoadLoader().loadAsync({ source });
  expect(runs).toBe(1);
  const name = "tile-0-0-0.bin";
  expect(await again.load(name)).toEqual(bake(town())[name]);
});
