import { afterAll, expect, it } from "vitest";
import { float, Fn, storage, uint, uv, vec4 } from "three/tsl";
import { FloatType, Mesh, MeshBasicNodeMaterial, OrthographicCamera, PlaneGeometry, RenderTarget, Scene, StorageBufferAttribute } from "three/webgpu";
import { TableBuilder } from "../../src/bake/tables.js";
import { STRIP_KINDS } from "../../src/alignment/section.js";
import { stripCover } from "../../src/gpu/paint.js";
import { END_FLAGS } from "../../src/layout/laid.js";
import { markings } from "../../src/index.js";
import { headless } from "./renderer.js";

const gpu = await headless();
afterAll(() => gpu.dispose());

/** A lane 3.5 m wide and 40 m long up to its way's end, as pixels of 10 cm along and 5 cm across. */
const [LENGTH, WIDTH, PIXELS_ALONG, PIXELS_ACROSS] = [40, 3.5, 400, 70];

/**
 * Paint `stripCover` puts on the lane, driving towards the end when `direction` is 1, its stations shifted by `start`,
 * read back pixel by pixel.
 */
async function paint(direction: 1 | -1, start = 0) {
  const tables = new TableBuilder();
  // A solid edge line on its left, a dashed lane line on its right; a stop line behind a zebra crossing at its end.
  const [edge, lane] = [tables.style(markings.edge), tables.style(markings.lane)];
  const styles = storage(new StorageBufferAttribute(new Float32Array(tables.tables.styles.flat()), 4), "vec4", tables.tables.styles.length).toReadOnly();
  const s = uv().x.mul(LENGTH).add(start);
  const x = uv().y.mul(WIDTH);
  // Inside a function, as the surface shader paints.
  const cover = Fn(() =>
    stripCover({
      styles,
      kind: uint(STRIP_KINDS.lane),
      direction: float(direction),
      s,
      x,
      width: float(WIDTH),
      t: x,
      previous: float(WIDTH),
      next: float(WIDTH),
      fromStart: s,
      toEnd: float(LENGTH).sub(s),
      packedStyles: uint((edge << 8) | (lane << 16)),
      startFlags: uint(0),
      endFlags: uint(END_FLAGS.stop | END_FLAGS.zebra),
    }),
  )();
  const material = new MeshBasicNodeMaterial();
  material.fragmentNode = vec4(cover, 0, 0, 1);
  const scene = new Scene().add(new Mesh(new PlaneGeometry(2, 2), material));
  const target = new RenderTarget(PIXELS_ALONG, PIXELS_ACROSS, { type: FloatType });
  gpu.renderer.setRenderTarget(target);
  gpu.renderer.render(scene, new OrthographicCamera(-1, 1, 1, -1, 0, 1));
  gpu.renderer.setRenderTarget(null);
  const pixels = new Float32Array(await gpu.renderer.readRenderTargetPixelsAsync(target, 0, 0, PIXELS_ALONG, PIXELS_ACROSS));
  target.dispose();
  /** Cover at the pixel holding station `at` and `across` from the lane's left edge. */
  return (at: number, across: number) => {
    const column = Math.floor(((at - start) / LENGTH) * PIXELS_ALONG);
    // Rows run from the top, where the lane's right edge lies.
    const row = Math.floor((1 - across / WIDTH) * PIXELS_ACROSS);
    return pixels[(row * PIXELS_ALONG + column) * 4] ?? NaN;
  };
}

it("paints a lane's boundary lines, and its end markings only towards the end it drives to", async () => {
  const towards = await paint(1);
  // The solid edge line all along, the lane line in dashes of 3 m every 9 m.
  expect(towards(10, 0.025)).toBeCloseTo(1, 2);
  expect(towards(1.55, 3.475)).toBeCloseTo(1, 2);
  expect(towards(6.05, 3.475)).toBeCloseTo(0, 2);
  // Zebra stripes 1 to 5 m from the end, half a metre wide every metre, and the stop line 6 m from it.
  expect(towards(LENGTH - 3, 1.475)).toBeCloseTo(1, 2);
  expect(towards(LENGTH - 3, 1.025)).toBeCloseTo(0, 2);
  expect(towards(LENGTH - 5.95, 1.775)).toBeCloseTo(1, 2);
  expect(towards(LENGTH - 8, 1.775)).toBeCloseTo(0, 2);
  // Driving away from the end, the zebra stays and the stop line goes.
  const away = await paint(-1);
  expect(away(LENGTH - 3, 1.475)).toBeCloseTo(1, 2);
  expect(away(LENGTH - 5.95, 1.775)).toBeCloseTo(0, 2);
});

it("covers a pixel across a dash's start by the share of it the dash takes", async () => {
  // Pixels 10 cm along, one of them from 8.93 to 9.03 m, across the start of the second dash at 9 m.
  const shifted = await paint(1, 0.03);
  expect(shifted(8.98, 3.475)).toBeCloseTo(0.3, 1);
});
