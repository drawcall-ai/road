import { Mesh, MeshStandardNodeMaterial, PlaneGeometry, type Camera, type Node } from "three/webgpu";
import { Fn, mix, modelWorldMatrix, normalize, positionGeometry, positionWorld, smoothstep, transformNormalToView, vec3, vec4 } from "three/tsl";
import { terrain } from "./terrain.ts";

// The ground: one grid around the camera whose cells grow from metres underfoot to hundreds of metres at the horizon,
// its heights from the terrain function. It follows the camera in steps of its finest cell, and sinks a little with
// distance, as far cells span hollows the roads follow.

const CELLS = 256;
const REACH = 30000;
const FINEST = 3;
/** Metres the ground sinks per metre from the camera. */
const SINK = 0.0004;

/** The growth k with cells FINEST wide in the middle: REACH sinh(k u) / sinh(k) has slope FINEST per cell at u = 0. */
const growth = (() => {
  const target = (REACH * 2) / (CELLS * FINEST);
  let [low, high] = [1e-3, 30];
  for (let i = 0; i < 60; i++) {
    const k = (low + high) / 2;
    if (Math.sinh(k) / k < target) low = k;
    else high = k;
  }
  return (low + high) / 2;
})();
const place = (u: number) => (REACH * Math.sinh(growth * u)) / Math.sinh(growth);

export function ground(): Mesh & { follow(camera: Camera): void } {
  const geometry = new PlaneGeometry(2, 2, CELLS, CELLS).rotateX(-Math.PI / 2);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) position.setXYZ(i, place(position.getX(i)), 0, place(position.getZ(i)));
  const material = new MeshStandardNodeMaterial({ roughness: 1 });
  const height = (x: Node<"float">, z: Node<"float">) => terrain.heightNode(x, z);
  material.positionNode = Fn(() => {
    const world = modelWorldMatrix.mul(vec4(positionGeometry, 1));
    const sink = positionGeometry.xz.length().mul(SINK);
    return vec3(positionGeometry.x, height(world.x, world.z).sub(sink), positionGeometry.z);
  })();
  material.normalNode = Fn(() => {
    const p = positionWorld;
    const dx = height(p.x.add(1), p.z).sub(height(p.x.sub(1), p.z));
    const dz = height(p.x, p.z.add(1)).sub(height(p.x, p.z.sub(1)));
    return normalize(transformNormalToView(normalize(vec3(dx.negate(), 2, dz.negate()))));
  })();
  material.colorNode = vec4(mix(vec3(0.075, 0.11, 0.04), vec3(0.11, 0.12, 0.06), smoothstep(-15, 25, positionWorld.y)), 1);
  const mesh = Object.assign(new Mesh(geometry, material), {
    follow(camera: Camera) {
      mesh.position.set(Math.round(camera.position.x / FINEST) * FINEST, 0, Math.round(camera.position.z / FINEST) * FINEST);
    },
  });
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}
