import { cos, sin } from "three/tsl";
import type { Node } from "three/webgpu";
import { motorway, ramp, street, track, type Repeat, type RoadNetwork, type Terrain } from "../../src/index.js";

/**
 * A small network with every junction kind: a crossroads, a roundabout, a motorway exit, a railway turnout and an
 * intersection on a level deck, on ground the tests give as a function.
 */
export function town(): RoadNetwork {
  return {
    junctions: [
      { id: "west", at: [-300, 0] },
      { id: "cross", at: [0, 0], control: "signals", crossings: true },
      { id: "east", at: [300, 0] },
      { id: "north", at: [0, -300] },
      { id: "south", at: [0, 300], kind: "roundabout", radius: 16 },
      { id: "southEast", at: [250, 400] },
      { id: "a", at: [-1200, 900] },
      { id: "exit", at: [0, 900], kind: "ramp" },
      { id: "b", at: [1200, 900] },
      { id: "rampEnd", at: [400, 1100] },
      { id: "r1", at: [-1200, -800] },
      { id: "switch", at: [0, -800], kind: "turnout" },
      { id: "r2", at: [1200, -800] },
      { id: "siding", at: [600, -650] },
      // An intersection on a level deck, some 15 m above the ground.
      { id: "deck", at: [-700, 300], y: 14 },
      { id: "deckWest", at: [-900, 300] },
      { id: "deckEast", at: [-500, 300] },
      { id: "deckSouth", at: [-700, 500] },
    ],
    ways: [
      { id: "high", from: "west", to: "cross", section: avenue() },
      { from: "cross", to: "east", via: [{ at: [150, 20], radius: 200 }], section: street() },
      { from: "north", to: "cross", section: street() },
      { from: "cross", to: "south", section: street() },
      { from: "south", to: "southEast", via: [{ at: [150, 320], radius: 60, spiral: 20 }], section: street() },
      { id: "in", from: "a", to: "exit", section: motorway({ extra: { from: [-300, -240] } }) },
      { id: "out", from: "exit", to: "b", section: motorway({ shoulder: { from: [150, 210] } }) },
      { id: "ramp", from: "exit", to: "rampEnd", via: [{ at: [300, 940], radius: 200 }], section: ramp() },
      { id: "main", from: "r1", to: "switch", via: [{ at: [-600, -820], y: 12 }], section: track({ tracks: 2 }) },
      { id: "onward", from: "switch", to: "r2", section: track({ tracks: 2 }) },
      { id: "branch", from: "switch", to: "siding", section: track() },
      { from: "deckWest", to: "deck", section: street() },
      { from: "deck", to: "deckEast", section: street() },
      { from: "deckSouth", to: "deck", section: street() },
    ],
  };
}

/** A street with a row of trees on its left sidewalk, which varies them every way a repeat can. */
function avenue() {
  const section = street({ lanes: 2 });
  const tree: Repeat = {
    name: "tree",
    spacing: 9,
    boundary: 0.5,
    extent: 3,
    from: 30,
    to: -40,
    jitter: { along: 3, across: 0.5, turn: Math.PI, scale: [0.6, 1.4] },
    chance: 0.6,
    upright: false,
    color: 0x88aa66,
  };
  return { ...section, repeats: [...(section.repeats ?? []), tree] };
}

/** Rolling ground. */
export const ground = (x: number, z: number): number => 6 * Math.sin(x * 0.004) * Math.cos(z * 0.003);

/** The same ground for the GPU. */
export const terrain: Terrain = {
  height: ground,
  heightNode: (x: Node<"float">, z: Node<"float">) =>
    sin(x.mul(0.004))
      .mul(cos(z.mul(0.003)))
      .mul(6),
};
