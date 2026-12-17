import type { Frustum, Vector3 } from "three/webgpu";
import type { Terrain } from "../terrain.js";
import { measure, type TileNode } from "./tree.js";

// Which tiles a view draws and which it wants, by replacement refinement: a tile gives way to its children once every
// one of them the view sees is resident, and draws meanwhile. A tile is refined while its geometric error spans more
// than a pixel on screen; one the camera is heading for is wanted ahead of time.

/** Screen-space error, in pixels, above which a tile gives way to its children. */
const MAX_ERROR = 1;

export interface View {
  eye: Vector3;
  /** Where the camera will be shortly, at its current velocity. */
  ahead: Vector3;
  frustum: Frustum;
  /** Pixels a metre covers one metre away, times Roads.quality; the same at any distance for an orthographic view. */
  pixels: number;
  ortho: boolean;
}

export interface Selection {
  draw: TileNode[];
  /** Tiles to load, most needed first. */
  want: TileNode[];
  /** Whether everything the view needs draws. */
  complete: boolean;
}

export const ready = (node: TileNode): boolean => node.state === "resident";

export function select(root: TileNode, view: View, terrain: Terrain, frame: number): Selection {
  const draw: TileNode[] = [];
  const wanted: [TileNode, number][] = [];
  let complete = true;
  const errorFrom = (node: TileNode, at: Vector3) => {
    const distance = Math.max(node.box.distanceToPoint(at), 1);
    return (node.error * view.pixels) / (view.ortho ? 1 : distance);
  };
  const visit = (node: TileNode) => {
    measure(node, terrain);
    if (!view.frustum.intersectsBox(node.box)) return;
    node.used = frame;
    if (!ready(node)) {
      wanted.push([node, Infinity]);
      complete = false;
      return;
    }
    const error = errorFrom(node, view.eye);
    const refine = node.children.length > 0 && error > MAX_ERROR;
    const prepare = node.children.length > 0 && errorFrom(node, view.ahead) > MAX_ERROR;
    const seen = node.children.filter((child) => {
      measure(child, terrain);
      return view.frustum.intersectsBox(child.box);
    });
    if (refine || prepare) for (const child of seen) if (!ready(child)) wanted.push([child, Math.max(error, errorFrom(node, view.ahead))]);
    if (refine && seen.every(ready)) for (const child of seen) visit(child);
    else {
      draw.push(node);
      if (refine) complete = false;
    }
  };
  visit(root);
  const want = wanted.sort((a, b) => b[1] - a[1]).map(([node]) => node);
  return { draw, want, complete };
}
