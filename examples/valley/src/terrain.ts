import { cos, sin } from "three/tsl";
import type { Node } from "three/webgpu";
import type { Terrain } from "@drawcall/road";

// Rolling hills, written once for the CPU and once for the GPU.

export const terrain: Terrain = {
  height: (x, z) =>
    22 * Math.sin(x * 0.0011 + 0.3) * Math.cos(z * 0.0013 - 0.5) + 5 * Math.sin(x * 0.0041 - z * 0.0031 + 1.1) + 1.5 * Math.cos(x * 0.009 + z * 0.007),
  heightNode: (x: Node<"float">, z: Node<"float">) =>
    sin(x.mul(0.0011).add(0.3))
      .mul(cos(z.mul(0.0013).sub(0.5)))
      .mul(22)
      .add(sin(x.mul(0.0041).sub(z.mul(0.0031)).add(1.1)).mul(5))
      .add(cos(x.mul(0.009).add(z.mul(0.007))).mul(1.5)),
};
