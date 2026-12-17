import { motorway, ramp, street, track, type Junction, type Repeat, type RoadNetwork, type Section, type Way } from "@drawcall/road";
import { terrain } from "./terrain.ts";

// A town on a grid of streets with a roundabout at its centre, a motorway passing south of it with an exit and an
// entry towards it, a double-track railway east of it that crosses over the motorway and under a road, and a spur
// leaving the railway at a turnout. Its arterials are avenues of trees, its side streets have cars parked along them
// and bollards where they begin. Plain data: baked once in Node by the cache plugin.

const BLOCK = 150;
/** Grid lines of the town from -SPAN to SPAN; the middle ones carry wider streets. */
const SPAN = 4;

export function valley(): RoadNetwork {
  const junctions: Junction[] = [];
  const ways: Way[] = [];
  town(junctions, ways);
  motorwayWithRamps(junctions, ways);
  railway(junctions, ways);
  return { junctions, ways };
}

function town(junctions: Junction[], ways: Way[]): void {
  const id = (i: number, j: number) => `town ${i} ${j}`;
  const random = seeded(7);
  for (let i = -SPAN; i <= SPAN; i++)
    for (let j = -SPAN; j <= SPAN; j++) {
      const centre = i === 0 && j === 0;
      const arterial = i === 0 || j === 0;
      const near = Math.abs(i) + Math.abs(j) <= 2;
      junctions.push({
        id: id(i, j),
        at: [i * BLOCK, j * BLOCK],
        kind: centre ? "roundabout" : "intersection",
        radius: centre ? 20 : undefined,
        control: !centre && arterial && (i === 0 ? Math.abs(j) : Math.abs(i)) % 2 === 0 ? "signals" : undefined,
        crossings: near,
      });
    }
  for (let i = -SPAN; i <= SPAN; i++)
    for (let j = -SPAN; j <= SPAN; j++) {
      // Streets east and south of each crossing; a few side streets left out, a few bent.
      for (const [di, dj] of [
        [1, 0],
        [0, 1],
      ] as const) {
        const [ni, nj] = [i + di, j + dj];
        if (ni > SPAN || nj > SPAN) continue;
        const arterial = (dj === 0 && j === 0) || (di === 0 && i === 0);
        if (!arterial && random() < 0.12) continue;
        const bend = !arterial && random() < 0.3 ? (random() - 0.5) * 24 : 0;
        const middle: [number, number] = [((i + ni) / 2) * BLOCK + dj * bend, ((j + nj) / 2) * BLOCK + di * bend];
        ways.push({
          from: id(i, j),
          to: id(ni, nj),
          via: bend === 0 ? [] : [{ at: middle, radius: 120 }],
          section: arterial ? avenue() : sideStreet(),
        });
      }
    }
  // The south arterial runs on to the motorway's ramps, the east one over the railway to a farm.
  junctions.push({ id: "ramps", at: [0, 900], control: "signals" });
  ways.push({ from: id(0, SPAN), to: "ramps", section: street({ lanes: 2 }) });
  junctions.push({ id: "farm", at: [2300, 160] });
  ways.push({
    id: "bridge road",
    from: id(SPAN, 0),
    to: "farm",
    // Up onto a bridge over the railway and back down: the road follows the ground at via points without a height and
    // rises to the bridge between them.
    via: [
      { at: [850, 4], radius: 400 },
      { at: [1100, 10], y: terrain.height(1100, 10) + 8.5 },
      { at: [1350, 18], radius: 400 },
      { at: [1750, 40], radius: 500 },
    ],
    section: street({ lamps: 0 }),
  });
}

/**
 * A street with two lanes each way and cycle lanes, lined with trees on both sidewalks, clear of the crossings at its
 * ends: each a little off its place, turned and sized at random, with a gap where about one in five would stand.
 */
function avenue(): Section {
  const section = street({ lanes: 2, cycle: 1.6 });
  const strips = section.strips.length;
  const tree = (boundary: number, phase: number): Repeat => ({
    name: "tree",
    spacing: 14,
    phase,
    boundary,
    extent: 7,
    from: 35,
    to: -35,
    jitter: { along: 2, across: 0.3, turn: Math.PI, scale: [0.75, 1.25] },
    chance: 0.8,
  });
  // Halfway across each sidewalk, between the lamps.
  return { ...section, repeats: [...(section.repeats ?? []), tree(0.5, 7), tree(strips - 0.5, 0)] };
}

/** The colours of parked cars; each is a repeat of its own, all drawn as one `car`. */
const CARS = [0xb8bcc2, 0x2d3a5c, 0x8c1c1c, 0xf2f2ee, 0x20262b];

/**
 * A street with cars parked along both kerbs, about half the spaces taken, each a little askew, and bollards on the
 * right sidewalk over its first 30 m.
 */
function sideStreet(): Section {
  const section = street();
  const strips = section.strips.length;
  const space = 6 * CARS.length;
  const cars = CARS.flatMap((color, i): Repeat[] => [
    // Along the right kerb facing along the way, and along the left one facing back, 1.1 m off the kerb.
    { name: "car", spacing: space, phase: i * 6, boundary: strips - 1, offset: -1.1, extent: 2.5, color, jitter: { along: 0.8, across: 0.15, turn: 0.05 }, chance: 0.5 },
    { name: "car", spacing: space, phase: i * 6 + 3, boundary: 1, offset: 1.1, extent: 2.5, color, turn: Math.PI, jitter: { along: 0.8, across: 0.15, turn: 0.05 }, chance: 0.5 },
  ]);
  const bollards: Repeat = { name: "bollard", spacing: 2.5, boundary: strips - 1, offset: 0.4, extent: 1, from: 10, to: 30 };
  return { ...section, repeats: [...(section.repeats ?? []), ...cars, bollards] };
}

/**
 * The motorway runs from east to west, so that its own carriageway, on its right, is the northern one, which an exit
 * leaves towards the town and an entry joins from it.
 */
function motorwayWithRamps(junctions: Junction[], ways: Way[]): void {
  junctions.push(
    { id: "motorway east", at: [6500, 1350] },
    { id: "exit", at: [600, 1300], kind: "ramp" },
    { id: "entry", at: [-600, 1300], kind: "ramp" },
    { id: "motorway west", at: [-6500, 1250] },
  );
  ways.push(
    {
      id: "motorway east",
      from: "motorway east",
      to: "exit",
      via: [{ at: [3000, 1480], radius: 3000, spiral: 300 }],
      // The exit lane widens in over its last 320 m; the hard shoulder gives way to it.
      section: motorway({ extra: { from: [-320, -260] } }),
    },
    { id: "motorway middle", from: "exit", to: "entry", section: motorway({ shoulder: { from: [160, 220], to: [-220, -160] } }) },
    {
      id: "motorway west",
      from: "entry",
      to: "motorway west",
      via: [{ at: [-3200, 1150], radius: 3000, spiral: 300 }],
      section: motorway({ extra: { to: [260, 320] } }),
    },
    { id: "exit ramp", from: "exit", to: "ramps", via: [{ at: [150, 1230], radius: 260 }], section: ramp() },
    { id: "entry ramp", from: "ramps", to: "entry", via: [{ at: [-150, 1230], radius: 260 }], section: ramp() },
  );
}

function railway(junctions: Junction[], ways: Way[]): void {
  junctions.push(
    { id: "railway north", at: [1100, -6000] },
    { id: "switch", at: [1100, -700], kind: "turnout" },
    { id: "railway south", at: [1100, 6000] },
    { id: "yard", at: [1900, -250] },
  );
  ways.push(
    { id: "railway north", from: "railway north", to: "switch", section: track({ tracks: 2 }) },
    {
      id: "railway south",
      from: "switch",
      to: "railway south",
      // Over the motorway on a bridge, rising from the ground and falling back to it.
      via: [{ at: [1100, 900] }, { at: [1100, 1335], y: terrain.height(1100, 1335) + 9.5 }, { at: [1100, 1800] }],
      section: track({ tracks: 2 }),
    },
    { id: "spur", from: "switch", to: "yard", via: [{ at: [1300, -350], radius: 300 }], section: track({ electrified: false }) },
  );
}

/** A small seeded random generator, so that every bake lays out the same town. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
