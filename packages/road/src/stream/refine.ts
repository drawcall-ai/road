import type { Frustum, Vector3 } from "three/webgpu";
import type { Terrain } from "../terrain.js";
import { measure, type TileNode } from "./tree.js";

// Which tiles a view draws and which it wants, by replacement refinement: a tile gives way to its children once every
// one of them the view sees is resident, and draws meanwhile. A tile is refined while its geometric error spans more
// than a pixel on screen; one the camera is heading for is wanted ahead of time. A tile that failed to load, or found no
// room, is settled: its parent draws in its place. A tile with nothing of its own draws nothing in its children's place,
// so those of them that are ready draw meanwhile.

/** Screen-space error, in pixels, above which a tile gives way to its children. */
const MAX_ERROR = 1;

interface View {
  eye: Vector3;
  /** Where the camera will be shortly, at its current velocity. */
  ahead: Vector3;
  frustum: Frustum;
  /** Pixels a metre covers one metre away, times Roads.quality; the same at any distance for an orthographic view. */
  pixels: number;
  ortho: boolean;
}

interface Refinement {
  draw: TileNode[];
  /** Tiles to load, most needed first. */
  want: TileNode[];
  /** Whether everything the view needs draws, failed, or waits for room. */
  complete: boolean;
}

/** Whether `node` draws all it has. */
const ready = (node: TileNode): boolean => node.state === "resident" || node.state === "empty";
/** Whether `node` is as loaded as it will be for now: resident, failed until it is fetched again, or crowded out until room frees up. */
const settled = (node: TileNode): boolean => ready(node) || node.state === "failed" || node.state === "crowded";

export function refine(root: TileNode, view: View, terrain: Terrain, round: number): Refinement {
  const draw: TileNode[] = [];
  const wanted: [TileNode, number][] = [];
  let complete = true;
  const errorFrom = (node: TileNode, at: Vector3) => {
    const distance = Math.max(node.box.distanceToPoint(at), 1);
    return (node.error * view.pixels) / (view.ortho ? 1 : distance);
  };
  const want = (node: TileNode, priority: number) => {
    node.wanted = round;
    wanted.push([node, priority]);
  };
  const visit = (node: TileNode) => {
    measure(node, terrain);
    if (!view.frustum.intersectsBox(node.box)) return;
    node.used = round;
    // A failed or crowded tile is wanted too, so that it is fetched again or uploaded once it can be.
    if (!ready(node)) {
      want(node, Infinity);
      if (!settled(node)) complete = false;
      return;
    }
    const error = errorFrom(node, view.eye);
    const ahead = errorFrom(node, view.ahead);
    const deeper = node.children.length > 0 && error > MAX_ERROR;
    const seen = node.children.filter((child) => {
      measure(child, terrain);
      return view.frustum.intersectsBox(child.box);
    });
    // The view uses its children too, those still to draw included: no sibling's arrival evicts them.
    for (const child of seen) child.used = round;
    if (deeper || ahead > MAX_ERROR) for (const child of seen) if (!ready(child)) want(child, Math.max(error, ahead));
    if (deeper && !seen.every(settled)) complete = false;
    if (deeper && seen.every(ready)) {
      for (const child of seen) visit(child);
    } else if (deeper && node.state === "empty") {
      // A tile with nothing of its own has nothing to draw in its children's place: those ready draw meanwhile.
      for (const child of seen) if (ready(child)) visit(child);
    } else draw.push(node);
  };
  visit(root);
  return { draw, want: wanted.sort((a, b) => b[1] - a[1]).map(([node]) => node), complete };
}
