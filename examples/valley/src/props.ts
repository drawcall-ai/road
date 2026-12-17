import { BoxGeometry, BufferGeometry, CylinderGeometry, Group, Mesh, MeshStandardNodeMaterial, type LoadingManager, type Object3D } from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Lod } from "@drawcall/lod";
import type { Roads } from "@drawcall/road";

// The objects the network repeats, drawn by @drawcall/lod straight from the instances Roads places on the GPU. Each
// stands with its foot at the origin, its arm, if any, reaching along -x over the way.

const box = (x: number, y: number, z: number, at: [number, number, number]) => new BoxGeometry(x, y, z).translate(...at);
const pole = (radius: number, height: number) => new CylinderGeometry(radius * 0.8, radius, height, 8).translate(0, height / 2, 0);

function prop(parts: BufferGeometry[], color: number, metalness: number): Mesh {
  const geometry = mergeGeometries(parts);
  if (!geometry) throw new Error("props: the parts did not merge");
  const mesh = new Mesh(geometry, new MeshStandardNodeMaterial({ color, roughness: 0.5, metalness }));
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
};

/** A Lod drawing each of `roads`' repeats, as a child of the repeat, kept up to date with its clusters. */
export function drawRepeats(roads: Roads, manager: LoadingManager): Lod[] {
  return [...roads.repeats.values()].map((repeat) => {
    const make = props[repeat.name];
    if (!make) throw new Error(`props: no object for the repeat ${repeat.name}`);
    const { object, minPixels } = make();
    const lod = new Lod([{ object }, { object: new Group(), maxPixels: minPixels }], repeat.count, { manager });
    lod.instanceMatrix = repeat.instanceMatrix;
    lod.instanceColor = repeat.instanceColor;
    lod.clusters = repeat.clusters;
    repeat.addEventListener("clusterschange", () => (lod.clustersNeedUpdate = true));
    repeat.add(lod);
    return lod;
  });
}
