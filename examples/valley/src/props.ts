import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshStandardNodeMaterial,
  type LoadingManager,
  type Object3D,
} from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Lod } from "@drawcall/lod";
import type { Roads } from "@drawcall/road";

// The objects the network repeats, drawn by @drawcall/lod straight from the instances Roads places on the GPU. Each
// stands with its foot at the origin, its front along -z, its arm, if any, reaching along -x over the way. Their
// colours multiply the instance's colour, which tints the cars.

const box = (x: number, y: number, z: number, at: [number, number, number]) => new BoxGeometry(x, y, z).translate(...at);
const pole = (radius: number, height: number) => new CylinderGeometry(radius * 0.8, radius, height, 8).translate(0, height / 2, 0);

/** One mesh of `parts`, each `[geometry, colour]`, or geometries of one `color`. */
function prop(parts: BufferGeometry[] | [BufferGeometry, number][], color: number, metalness: number): Mesh {
  const coloured = parts.map((part) => (Array.isArray(part) ? part : ([part, color] as [BufferGeometry, number])));
  for (const [geometry, hex] of coloured) {
    const { r, g, b } = new Color(hex);
    const count = geometry.getAttribute("position").count;
    geometry.setAttribute("color", new Float32BufferAttribute(Array.from({ length: count }, () => [r, g, b]).flat(), 3));
  }
  const geometry = mergeGeometries(coloured.map(([part]) => (part.index ? part.toNonIndexed() : part)));
  if (!geometry) throw new Error("props: the parts did not merge");
  const mesh = new Mesh(geometry, new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.5, metalness }));
  mesh.castShadow = true;
  return mesh;
}

/** Each repeat's object, and the size on screen below which it no longer draws. */
const props: Record<string, () => { object: Object3D; minPixels: number }> = {
  lamp: () => ({ object: prop([pole(0.08, 8), box(1.8, 0.1, 0.1, [-0.9, 7.9, 0]), box(0.6, 0.12, 0.3, [-1.8, 7.82, 0])], 0x5b6168, 0.6), minPixels: 3 }),
  post: () => ({ object: prop([box(0.12, 1, 0.1, [0, 0.5, 0])], 0xe8e6df, 0), minPixels: 2 }),
  mast: () => ({
    object: prop([box(0.3, 7.2, 0.3, [0, 3.6, 0]), box(3.2, 0.12, 0.12, [-1.5, 6.8, 0]), box(0.08, 0.9, 0.08, [-2.6, 6.35, 0])], 0x7c8288, 0.7),
    minPixels: 3,
  }),
  sleeper: () => ({ object: prop([box(2.6, 0.16, 0.26, [0, 0, 0])], 0x6b645c, 0), minPixels: 2 }),
  tree: () => ({
    object: prop(
      [
        [pole(0.18, 3.2), 0x5a4632],
        [new IcosahedronGeometry(2.4, 1).scale(1, 1.25, 1).translate(0, 5.2, 0), 0x4d7a3a],
      ],
      0,
      0,
    ),
    minPixels: 3,
  }),
  car: () => ({
    object: prop(
      [
        [box(1.8, 0.75, 4.3, [0, 0.55, 0]), 0xffffff],
        [box(1.6, 0.55, 2.2, [0, 1.2, 0.2]), 0x2a3036],
      ],
      0,
      0.4,
    ),
    minPixels: 2,
  }),
  "guard post": () => ({ object: prop([box(0.1, 0.72, 0.05, [0, 0.36, 0])], 0x9a9ea2, 0.25), minPixels: 2 }),
  bollard: () => ({ object: prop([pole(0.07, 0.9)], 0x3d4247, 0.3), minPixels: 2 }),
};

/** A Lod drawing each of `roads`' repeats, as a child of the repeat, kept up to date with its clusters. */
export function drawRepeats(roads: Roads, manager: LoadingManager): void {
  for (const repeat of roads.repeats.values()) {
    const make = props[repeat.name];
    if (!make) throw new Error(`props: no object for the repeat ${repeat.name}`);
    const { object, minPixels } = make();
    const lod = new Lod([{ object }, { object: new Group(), maxPixels: minPixels }], repeat.count, { manager });
    lod.instanceMatrix = repeat.instanceMatrix;
    lod.instanceColor = repeat.instanceColor;
    lod.clusters = repeat.clusters;
    repeat.addEventListener("clusterschange", () => (lod.clustersNeedUpdate = true));
    repeat.add(lod);
  }
}
