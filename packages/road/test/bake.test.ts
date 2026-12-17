import { expect, it } from "vitest";
import { bake } from "../src/bake/index.js";
import { TILE_ROW, tileName, type IndexFile } from "../src/format.js";
import { tileTree } from "../src/stream/tree.js";
import { street } from "../src/index.js";
import { town } from "./fixtures/town.js";

const indexOf = (outputs: Record<string, Uint8Array>): IndexFile => JSON.parse(new TextDecoder().decode(outputs["index.json"]));

it("writes an index and one file per tile with content, every tile reachable from the root", () => {
  const outputs = bake(town());
  const index = indexOf(outputs);
  const names = new Set(index.tiles.map(([level, x, z]) => tileName(level, x, z)));
  expect(names.has(tileName(0, 0, 0))).toBe(true);
  for (const [level, x, z, , , , , , , , , bytes] of index.tiles) {
    if (level > 0) expect(names.has(tileName(level - 1, x >> 1, z >> 1))).toBe(true);
    const file = outputs[tileName(level, x, z)];
    expect(file?.byteLength ?? 0).toBe(bytes);
  }
  expect(Object.keys(outputs)).toHaveLength(index.tiles.filter((tile) => tile[TILE_ROW.bytes] > 0).length + 1);
  expect(index.repeats.map(({ name }) => name).sort()).toEqual(["guard post", "lamp", "mast", "post", "sleeper", "tree"]);
});

it("bakes the same bytes from the same network", () => {
  const [a, b] = [bake(town()), bake(town())];
  expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
  for (const name of Object.keys(a)) expect(a[name]).toEqual(b[name]);
});

it("bakes an empty network into a root that draws nothing", () => {
  const index = indexOf(bake({ junctions: [], ways: [] }));
  expect(tileTree(index).name).toBe(tileName(0, 0, 0));
  expect(index.largest).toEqual({ strips: 0, extrusions: 0 });
});

it("refuses to bake a way longer than the GPU's stations keep precise", () => {
  const network = {
    junctions: [
      { id: "a", at: [0, 0] as const },
      { id: "b", at: [31000, 0] as const },
    ],
    ways: [{ from: "a", to: "b", section: street() }],
  };
  expect(() => bake(network)).toThrow(/split it at a junction/);
});

it("refuses a repeat without a positive spacing", () => {
  const section = street();
  const network = {
    junctions: [
      { id: "a", at: [0, 0] as const },
      { id: "b", at: [200, 0] as const },
    ],
    ways: [{ from: "a", to: "b", section: { ...section, repeats: [{ name: "lamp", spacing: 0, boundary: 1, extent: 6 }] } }],
  };
  expect(() => bake(network)).toThrow(/repeat lamp: spacing is a positive number/);
});
