export type {
  Extrusion,
  Junction,
  Marking,
  MarkingLine,
  OutlinePoint,
  Point,
  Repeat,
  RoadNetwork,
  Section,
  Station,
  Strip,
  StripKind,
  Via,
  Way,
} from "./network/types.js";
export { markings } from "./network/markings.js";
export { motorway, ramp, street, track, type MotorwayOptions, type RampOptions, type StreetOptions, type TrackOptions } from "./network/presets.js";
export { CachedRoadLoader, type RoadRequest, type RoadSource } from "./loader/index.js";
export type { RoadIndex } from "./loader/road-index.js";
export { bakeRoads } from "./bake/index.js";
export { Roads, type RoadsOptions } from "./roads.js";
export type { RoadRepeat, RepeatCluster, RoadRepeatEventMap } from "./repeats.js";
export type { SurfaceNodes } from "./gpu/surface.js";
export { STRIP_KINDS } from "./alignment/section.js";
export { align } from "./align.js";
export type { Alignment, RoadFrame } from "./alignment/alignment.js";
export { flatTerrain, type Terrain } from "./terrain.js";
