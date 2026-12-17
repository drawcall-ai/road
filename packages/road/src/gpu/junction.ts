import { float, normalize, select, vec2, vec3 } from "three/tsl";
import type { Node } from "three/webgpu";
import { CLEARANCE } from "../terrain.js";
import { JUNCTION, SURFACE } from "../format.js";
import { ground, type JunctionRecord, type Bindings } from "./records.js";

// A junction's surface in TSL, as alignment/alignment.ts specifies it: a level plane, a plane tilted through the
// terrain around it, or the ground itself; and the rim of an intersection's plate.

type F = Node<"float">;
type V2 = Node<"vec2">;
type V3 = Node<"vec3">;
type U = Node<"uint">;

/** The plane of a junction around `centre`: level at `y`, or through the terrain with its mean slope (y gx gz), as `planeOf` makes it. */
export function planeOf(bindings: Bindings, centre: V2, reach: F, mode: F, y: F): V3 {
  const at = (dx: F | number, dz: F | number) => ground(bindings, centre.add(vec2(dx, dz)));
  const tilted = vec3(
    at(0, 0).add(CLEARANCE),
    at(reach, 0).sub(at(reach.negate(), 0)).div(reach.mul(2)),
    at(0, reach).sub(at(0, reach.negate())).div(reach.mul(2)),
  );
  return select(mode.equal(SURFACE.level), vec3(y, 0, 0), tilted);
}

/** The height of a junction's surface at `point`, as `junctionHeight`: its plane (y gx gz around `centre`), or the ground. */
export const junctionHeight = (bindings: Bindings, mode: F, plane: V3, centre: V2, point: V2): F =>
  select(
    mode.equal(SURFACE.ground),
    ground(bindings, point).add(CLEARANCE),
    plane.x.add(plane.y.mul(point.x.sub(centre.x))).add(plane.z.mul(point.y.sub(centre.y))),
  );

/** The normal of a junction's surface at `point`, as `junctionNormal`. */
export function junctionNormal(bindings: Bindings, mode: F, plane: V3, point: V2): V3 {
  const at = (dx: number, dz: number) => ground(bindings, point.add(vec2(dx, dz)));
  const slope = select(mode.equal(SURFACE.ground), vec2(at(1, 0).sub(at(-1, 0)), at(0, 1).sub(at(0, -1))).mul(0.5), plane.yz);
  return normalize(vec3(slope.x.negate(), 1, slope.y.negate()));
}

export const rightOf = (tangent: V2): V2 => vec2(tangent.y.negate(), tangent.x);

/**
 * The rim of a junction's plate past arm `arm`: from its right corner round to the next arm's left corner, on a
 * quadratic through where their edges meet, and the arm's left corner, which closes its mouth.
 */
export function filletOf(bindings: Bindings, junction: JunctionRecord, index: U, arm: U) {
  const armOf = (i: U) => {
    const base = index.mul(JUNCTION.size).add(JUNCTION.arms).add(i.mul(2));
    const p = bindings.junctions.element(base).toVar();
    const q = bindings.junctions.element(base.add(1)).toVar();
    return { at: p.xy.add(junction.tile.origin), away: p.zw, right: q.x, left: q.y };
  };
  const here = armOf(arm);
  const next = armOf(arm.add(1).mod(junction.arms));
  const start = here.at.add(rightOf(here.away).mul(here.right)).toVar();
  const mouth = here.at.sub(rightOf(here.away).mul(here.left)).toVar();
  const end = next.at.sub(rightOf(next.away).mul(next.left)).toVar();
  const cross2 = (p: V2, q: V2) => p.x.mul(q.y).sub(p.y.mul(q.x));
  const turn = cross2(here.away, next.away);
  const gap = end.sub(start);
  const reachHere = cross2(gap, next.away).div(turn);
  const reachNext = cross2(gap, here.away).div(turn);
  const meets = turn.abs().greaterThan(0.15).and(reachHere.lessThanEqual(0)).and(reachNext.lessThanEqual(0));
  const control = select(meets, start.add(here.away.mul(reachHere)), start.add(end).mul(0.5)).toVar();
  return {
    start,
    mouth,
    at: (f: F): V2 => {
      const g = float(1).sub(f);
      return start
        .mul(g.mul(g))
        .add(control.mul(f.mul(g).mul(2)))
        .add(end.mul(f.mul(f)));
    },
  };
}
