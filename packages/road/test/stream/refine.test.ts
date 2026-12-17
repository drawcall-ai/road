import { expect, it } from "vitest";
import { Box3, Frustum, Matrix4, Vector3 } from "three/webgpu";
import { bake } from "../../src/bake/index.js";
import type { IndexFile } from "../../src/format.js";
import { flatTerrain } from "../../src/terrain.js";
import { refine } from "../../src/stream/refine.js";
import { tileTree } from "../../src/stream/tree.js";
import { town } from "../fixtures/town.js";

const file: IndexFile = JSON.parse(new TextDecoder().decode(bake(town())["index.json"]));

it("wants the tiles a moving camera heads for before it gets there", () => {
  const root = tileTree(file);
  root.state = "resident";
  const { grid } = file;
  const centre = new Vector3(grid.x + grid.size / 2, 0, grid.z + grid.size / 2);
  // Far enough that the root's error spans half a pixel from the eye; heading into the network, it spans thousands.
  const eye = new Vector3(grid.x - 10000, 0, centre.z);
  const distance = new Box3().setFromCenterAndSize(centre, new Vector3(grid.size, 1e4, grid.size)).distanceToPoint(eye);
  const everything = new Frustum().setFromProjectionMatrix(new Matrix4().makeOrthographic(-1e6, 1e6, 1e6, -1e6, -1e6, 1e6));
  const view = (ahead: Vector3) => ({ eye, ahead, frustum: everything, pixels: (0.5 * distance) / root.geometricError, ortho: false });
  expect(refine(root, view(eye), flatTerrain, 0).want).toEqual([]);
  const wanted = refine(root, view(centre), flatTerrain, 1).want;
  expect(wanted.length).toBeGreaterThan(0);
  expect(wanted.every((node) => root.children.includes(node))).toBe(true);
});
