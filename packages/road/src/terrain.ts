import { float } from "three/tsl";
import type { Node } from "three/webgpu";

/**
 * The ground the roads lie on, as one height function written twice: in JS for the CPU and as TSL for the GPU. Both
 * must agree, since the GPU draws ways and flanks with the TSL one and `Alignment.sample` answers with the JS one. Both
 * take positions in the space of the `Roads` that draws them. It stays as it is while a `Roads` draws it: junction
 * planes and repeats are placed once, as their tiles arrive.
 */
export interface Terrain {
  height(x: number, z: number): number;
  /**
   * The same in TSL, run by compute passes as well as vertex shaders: it may read uniforms and textures, with
   * `textureLoad` or at an explicit level, but no storage buffer, as the passes take all eight a stage has.
   */
  heightNode(x: Node<"float">, z: Node<"float">): Node<"float">;
}

/** Level ground at height 0. */
export const flatTerrain: Terrain = {
  height: () => 0,
  heightNode: () => float(0),
};

/**
 * How far a way that follows the terrain lies above it, and a terrain junction's plane above the terrain at its
 * centre: room for a terrain mesh that only approximates its height function.
 */
export const CLEARANCE = 0.15;

/** How far an embankment or cutting reaches out from a way's edge at most: what bounds and culling allow around a way. */
export const FLANK_REACH = 40;
