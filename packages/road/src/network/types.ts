// What an app authors or generates: junctions with positions, and ways between them that follow via points and carry a
// section. Plain objects, so that a network can be written by hand, generated, or stored as JSON. Coordinates are local
// metres: x east, z south, y up, as in three.js.

/** A point in plan: `[x, z]` in metres. */
export type Point = readonly [x: number, z: number];

/** A point of an extrusion's outline: across to the right of where it sits, and up, in metres. */
export type OutlinePoint = readonly [across: number, up: number];

/** A road and rail network: what `CachedRoadLoader` bakes. */
export interface RoadNetwork {
  junctions: readonly Junction[];
  ways: readonly Way[];
}

/**
 * Where ways meet. Every way starts and ends at one. A junction with one way is a dead end; with two meeting head on, a
 * joint where they continue into each other; otherwise an intersection.
 *
 * - `intersection`: the ways are cut back and a plate of asphalt with rounded corners joins them, six at most.
 * - `roundabout`: a ring of `radius` joins the ways, which are cut back to it; with one way, a turning circle.
 * - `ramp`: exactly three ways: two through ways and a branch that leaves or joins one of them tangentially, continuing
 *   the outermost strip of the through way it continues, with a hatched gore between it and the other through way.
 * - `turnout`: like `ramp` for tracks: the branch starts at the centre of the outermost strip, with no gore.
 *
 * Ways meet on the junction's surface near it, and blend onto it from their own elevation: a plane tilted through the
 * terrain around an intersection or roundabout, the terrain itself along a ramp or turnout, or level at `y`.
 */
export interface Junction {
  id: string;
  at: Point;
  /** Height of a level surface for its ways to meet on, as at a bridge's end; the terrain's without. */
  y?: number;
  /** `intersection` by default. */
  kind?: "intersection" | "roundabout" | "ramp" | "turnout";
  /** A roundabout's outer radius, 14 m by default. */
  radius?: number;
  /** The curve radius a ramp's or turnout's branch leaves or joins with, 250 m or 190 m by default. */
  branchRadius?: number;
  /**
   * Markings where the ways enter an intersection: `signals` gives every lane a stop line and an arrow, `priority`
   * gives yield teeth to every way narrower than the widest, `none` gives nothing. By default `priority` where three or
   * more ways meet and differ in width, else `none`. A roundabout's entries always yield; other kinds take none.
   */
  control?: "signals" | "priority" | "none";
  /** Zebra crossings across every way entering an intersection or roundabout. */
  crossings?: boolean;
}

/**
 * A road or track between two junctions: from `from` through the via points to `to`. Its station runs along the curve
 * from 0 where the way starts: at `from`'s position, or for a ramp's or turnout's branch leaving there, at the point of
 * the through way's lane or track it continues.
 */
export interface Way {
  /** Names the way for `align`. */
  id?: string;
  from: string;
  to: string;
  via?: readonly Via[];
  section: Section;
}

/**
 * A point the way's tangents run through. With a `radius`, the way turns there on an arc, entered and left through
 * clothoids of length `spiral`; without one, it bends sharply.
 */
export interface Via {
  at: Point;
  /** Absolute height of the way at the middle of its turn here; the way follows the terrain where neither it nor its neighbours have one. */
  y?: number;
  radius?: number;
  spiral?: number;
}

/**
 * What lies across a way: strips side by side from left to right (looking along the way), the markings on their
 * boundaries, and what is swept along or repeated along it.
 */
export interface Section {
  strips: readonly Strip[];
  /**
   * Where the way's curve runs across the strips, as a boundary index: 0 is the left edge of the first strip, a
   * fraction lies within a strip (0.5 is the middle of the first). The middle of the section by default: a boundary
   * for an even number of strips, the middle strip's centre for an odd one.
   */
  reference?: number;
  /** The marking on each boundary, `strips.length + 1` of them, left to right; null for none. */
  markings?: readonly (Marking | null)[];
  extrusions?: readonly Extrusion[];
  repeats?: readonly Repeat[];
  /** Design speed in km/h, which cants curves; 50 by default. */
  speed?: number;
  /** The steepest cant, as a cross slope (m per m); 0 by default, which keeps the way level across. */
  maxCant?: number;
}

/** A station along a way, or `[start, end]` of a taper; negative stations count back from the way's end. */
export type Station = number | readonly [number, number];

/**
 * What a strip is: it sets its surface, how high it is raised, and which strips get end markings. Lanes and shoulders
 * are asphalt, cycle lanes red asphalt, sidewalks paving raised 12 cm, medians and verges grass, islands grass raised
 * 15 cm, tracks ballast; only lanes get end markings. A track's surface paints standard-gauge rails and sleepers every
 * 0.6 m as `track` lays them, which show from afar.
 */
export type StripKind = "lane" | "shoulder" | "cycle" | "sidewalk" | "median" | "verge" | "island" | "track";

/** A band of one kind along a way. */
export interface Strip {
  kind: StripKind;
  width: number;
  /** A lane's travel direction: 1 along the way's stations, -1 against them; 1 by default. */
  direction?: 1 | -1;
  /** Where the strip starts: a station for an abrupt start, `[start, full]` for a taper. From the way's start by default. */
  from?: Station;
  /** Where the strip ends: a station for an abrupt end, `[narrowing, end]` for a taper. At the way's end by default. */
  to?: Station;
}

/**
 * A marking along a strip boundary: one or two painted lines, each centred `offset` metres to the right of the
 * boundary, solid or dashed. Dashes are laid along the station, so they continue across segments and tiles.
 */
export interface Marking {
  lines: readonly MarkingLine[];
}

export interface MarkingLine {
  width: number;
  offset?: number;
  /** Painted and gap length in metres; solid without. */
  dash?: readonly [painted: number, gap: number];
}

/**
 * Where an extrusion or a repeat lies on a way: along `boundary`, numbered as `Section.reference`, `offset` metres to
 * the right of it, from `from` to `to`; along the whole way by default. A strip's taper or end leaves it in place:
 * give it the strip's `from` and `to` to follow the strip, and it lies where the strip is whole.
 */
interface Placement {
  boundary: number;
  offset?: number;
  from?: Station;
  to?: Station;
}

/**
 * A 2D outline swept along a way: a rail head, a barrier beam, a kerb. Points are `[across, up]` in metres from where
 * it sits on the way's surface, below any raise of sidewalks and islands, across to the right. Consecutive points form
 * the faces, at most six of them, each facing to the left of the direction it runs in; an outline need neither close
 * nor touch the surface, as a guard rail's beam does neither. It lowers into the road over
 * the last 2 m before each of its ends: at `from` and `to`, and where its way enters a plate or ring, as kerbs do.
 */
export interface Extrusion extends Placement {
  outline: readonly OutlinePoint[];
  /** sRGB hex. */
  color: number;
  /** 0.6 by default. */
  roughness?: number;
  /** 0 by default. */
  metalness?: number;
}

/**
 * Objects every `spacing` metres along a way, at stations `phase + k * spacing` counted from the way's start, so they
 * keep their places whatever draws the way. `Roads.repeats` carries their instances for the app to draw. `jitter` and
 * `chance` vary them at random, the same way each time their tiles load: rows of trees, parked cars, scattered bollards.
 */
export interface Repeat extends Placement {
  /** Names the instances in `Roads.repeats`; repeats of the same name share them. */
  name: string;
  spacing: number;
  phase?: number;
  /** Radius around an instance's origin that its object fits in at scale 1, which bounds the instance clusters. */
  extent: number;
  /** Turn about the up axis in radians: 0 faces the instance's -z along the way, its +x to the way's right. */
  turn?: number;
  /** Stand on world up (posts, masts) rather than follow the surface's grade and cant (sleepers). True by default. */
  upright?: boolean;
  /** sRGB hex for `instanceColor`; white by default. */
  color?: number;
  /**
   * Random variation of each instance: up to `along` metres along the way, less than half `spacing`, and `across`
   * metres across it either way, up to `turn` radians about the up axis either way, and a uniform scale between
   * `scale[0]` and `scale[1]`.
   */
  jitter?: { along?: number; across?: number; turn?: number; scale?: readonly [number, number] };
  /** The share of places that get an instance, at random, 0 to 1; 1 by default. */
  chance?: number;
}
