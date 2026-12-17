import { expect, it } from "vitest";
import { align, motorway, ramp, street, type Alignment, type RoadNetwork } from "../src/index.js";
import { layNetwork } from "../src/layout/network.js";
import { ground, terrain, town } from "./fixtures/town.js";

/** Way `id` of the town as laid out, to check samples against. */
const laid = (id: string) => {
  const way = layNetwork(town()).ways.find((candidate) => candidate.id === id);
  if (!way) throw new Error(`no way ${id}`);
  return way;
};

it("lays ramp branches beside the lane they continue and turnout branches on the track they leave", () => {
  const ways = align(town());
  const into = ways.get("in");
  const branch = ways.get("ramp");
  const out = ways.get("out");
  if (!into || !branch || !out) throw new Error("missing ways");
  // The ramp starts at the inner edge of the extra lane, which is the right edge of the through lanes past the junction.
  const start = branch.sample(branch.drawn[0], 0, terrain).position;
  const edge = out.sample(out.drawn[0], Math.max(...out.boundaries(0)), terrain).position;
  expect(start.distanceTo(edge)).toBeLessThan(0.05);
  const siding = ways.get("branch");
  const main = ways.get("main");
  if (!siding || !main) throw new Error("missing tracks");
  const tracks = main.boundaries(main.drawn[1]);
  const centre = ((tracks[2] ?? 0) + (tracks[3] ?? 0)) / 2;
  const leaves = siding.sample(0, 0, terrain).position;
  expect(leaves.distanceTo(main.sample(main.drawn[1], centre, terrain).position)).toBeLessThan(0.05);
});

it("cuts ways back at intersections and roundabouts, and joins through ways at ramps without a cut", () => {
  const ways = align(town());
  const high = ways.get("high");
  if (!high) throw new Error("missing way");
  expect(high.drawn[1]).toBeLessThan(300 - 8);
  expect(ways.get("in")?.drawn[1]).toBeCloseTo(laid("in").curve.length, 6);
  expect(ways.has("roundabout-south")).toBe(true);
});

it("meets the junction's plane at its trim, cross slope included", () => {
  const ways = align(town());
  const high = ways.get("high");
  if (!high) throw new Error("missing way");
  const end = high.drawn[1];
  const left = high.sample(end, -6, terrain).position;
  const right = high.sample(end, 6, terrain).position;
  const junction = laid("high").end.junction;
  if (!junction) throw new Error("no junction");
  const plane = (x: number, z: number) => {
    const h = (dx: number, dz: number) => ground(junction.at[0] + dx, junction.at[1] + dz);
    const r = junction.reach;
    return h(0, 0) + 0.15 + ((h(r, 0) - h(-r, 0)) / (2 * r)) * (x - junction.at[0]) + ((h(0, r) - h(0, -r)) / (2 * r)) * (z - junction.at[1]);
  };
  // Sidewalks drop to the road at the plate, so both edges lie on the plane.
  expect(left.y).toBeCloseTo(plane(left.x, left.z), 6);
  expect(right.y).toBeCloseTo(plane(right.x, right.z), 6);
});

it("holds a given height at a via point, and follows the terrain between points without one", () => {
  const ways = align(town());
  const main = ways.get("main");
  const high = ways.get("high");
  if (!main || !high) throw new Error("missing ways");
  const turn = laid("main").curve.turns[0] ?? 0;
  expect(main.sample(turn, 0, terrain).position.y).toBeCloseTo(12, 3);
  const [x, z] = laid("high").curve.point(100);
  expect(high.sample(100, 0, terrain).position.y).toBeCloseTo(ground(x, z) + 0.15, 2);
});

it("turns a single way around a roundabout at its end, as a turning circle", () => {
  const ways = align({
    junctions: [
      { id: "a", at: [0, 0] },
      { id: "b", at: [200, 0], kind: "roundabout", radius: 16 },
    ],
    ways: [{ id: "street", from: "a", to: "b", section: street() }],
  });
  expect(ways.has("roundabout-b")).toBe(true);
  expect(ways.get("street")?.drawn[1]).toBeLessThan(190);
});

it("throws for a roundabout no way joins", () => {
  const network = { junctions: [{ id: "lonely", at: [0, 0] as const, kind: "roundabout" as const }], ways: [] };
  expect(() => align(network)).toThrow(/lonely: a roundabout joins at least one way/);
});

it("cuts ways meeting nearly head on, with different widths, back no further than a straight crossing", () => {
  const kinked = (z: number) =>
    align({
      junctions: [
        { id: "t", at: [0, 0] },
        { id: "east", at: [300, 0] },
        { id: "west", at: [-300, z] },
        { id: "north", at: [0, -300] },
      ],
      ways: [
        { id: "wide", from: "t", to: "east", section: street({ lanes: 2, cycle: 1.6 }) },
        { id: "narrow", from: "t", to: "west", section: street() },
        { from: "t", to: "north", section: street() },
      ],
    });
  const straight = kinked(0).get("narrow")?.drawn[0] ?? NaN;
  expect(kinked(3).get("narrow")?.drawn[0]).toBeCloseTo(straight, 0);
  expect(kinked(-3).get("narrow")?.drawn[0]).toBeCloseTo(straight, 0);
});

it("lays a turnout's branch just under the track it shares at first, and level with the ground past it", () => {
  const ways = align(town());
  const branch = ways.get("branch");
  const onward = ways.get("onward");
  if (!branch || !onward) throw new Error("missing tracks");
  // Where the branch starts, on the middle of the onward track it leaves.
  const shared = branch.sample(0, 0, terrain).position;
  const tracks = onward.boundaries(0);
  const centre = ((tracks[2] ?? 0) + (tracks[3] ?? 0)) / 2;
  const through = onward.sample(0, centre, terrain).position;
  expect(Math.hypot(through.x - shared.x, through.z - shared.z)).toBeLessThan(0.05);
  expect(through.y - shared.y).toBeCloseTo(0.02, 3);
  expect(clearance(branch, 150)).toBeCloseTo(0.15, 3);
});

it("joins an entry ramp and a left exit to the lane edge they continue, with a gore opening behind them", () => {
  const gapOf = (network: RoadNetwork, junction: string) => {
    const gore = layNetwork(network).junctions.find(({ id }) => id === junction)?.gore;
    if (!gore) throw new Error(`junction ${junction} has no gore`);
    const width = ([[ax, az], [bx, bz]]: readonly [readonly [number, number], readonly [number, number]]) => Math.hypot(ax - bx, az - bz);
    return [
      width(
        gore.pairs[0] ?? [
          [0, 0],
          [0, 0],
        ],
      ),
      width(
        gore.pairs.at(-1) ?? [
          [0, 0],
          [0, 0],
        ],
      ),
    ];
  };
  // An entry from the right: the ramp ends where the extra lane of the way on starts.
  const entry: RoadNetwork = {
    junctions: [
      { id: "w", at: [-1500, 0] },
      { id: "entry", at: [0, 0], kind: "ramp" },
      { id: "e", at: [1500, 0] },
      { id: "town", at: [-400, 200] },
    ],
    ways: [
      { from: "w", to: "entry", section: motorway({ shoulder: { to: [-220, -160] } }) },
      { id: "after", from: "entry", to: "e", section: motorway({ extra: { to: [260, 320] } }) },
      { id: "ramp", from: "town", to: "entry", via: [{ at: [-150, 40], radius: 260 }], section: ramp() },
    ],
  };
  const entered = align(entry);
  const [joining, after] = [entered.get("ramp"), entered.get("after")];
  if (!joining || !after) throw new Error("missing ways");
  const end = joining.sample(joining.drawn[1], 0, terrain).position;
  const edge = after.sample(0, after.boundaries(0).at(-3) ?? 0, terrain).position;
  expect(end.distanceTo(edge)).toBeLessThan(0.05);
  const [entryTip, entryMouth] = gapOf(entry, "entry");
  expect(entryTip).toBeLessThan(0.01);
  expect(entryMouth).toBeGreaterThan(2);
  // An exit to the left of a one-way road, from its leftmost lane.
  const left: RoadNetwork = {
    junctions: [
      { id: "w", at: [-1500, 0] },
      { id: "x", at: [0, 0], kind: "ramp" },
      { id: "e", at: [1500, 0] },
      { id: "far", at: [400, -200] },
    ],
    ways: [
      {
        id: "in",
        from: "w",
        to: "x",
        section: {
          strips: [
            { kind: "lane", width: 3.5, from: [-300, -240] },
            { kind: "lane", width: 3.5 },
            { kind: "lane", width: 3.5 },
          ],
        },
      },
      {
        from: "x",
        to: "e",
        section: {
          strips: [
            { kind: "shoulder", width: 2, from: [150, 210] },
            { kind: "lane", width: 3.5 },
            { kind: "lane", width: 3.5 },
          ],
        },
      },
      { id: "ramp", from: "x", to: "far", via: [{ at: [300, -40], radius: 200 }], section: ramp({ side: "left" }) },
    ],
  };
  const exited = align(left);
  const [leaving, into] = [exited.get("ramp"), exited.get("in")];
  if (!leaving || !into) throw new Error("missing ways");
  const start = leaving.sample(0, 0, terrain).position;
  const inner = into.sample(into.drawn[1], into.boundaries(into.drawn[1])[1] ?? 0, terrain).position;
  expect(start.distanceTo(inner)).toBeLessThan(0.05);
  const [leftTip, leftMouth] = gapOf(left, "x");
  expect(leftTip).toBeLessThan(0.01);
  expect(leftMouth).toBeGreaterThan(2);
});

it("starts and ends a connector that branches at ramps on both its ends on the lane edges it continues", () => {
  // Off motorway A (eastbound) to its right, onto motorway B (westbound) from its right.
  const network: RoadNetwork = {
    junctions: [
      { id: "a0", at: [-2000, 0] },
      { id: "exit", at: [0, 0], kind: "ramp" },
      { id: "a1", at: [3000, 0] },
      { id: "b0", at: [4000, 1200] },
      { id: "entry", at: [1000, 1200], kind: "ramp" },
      { id: "b1", at: [-1000, 1200] },
    ],
    ways: [
      { id: "a-in", from: "a0", to: "exit", section: motorway({ extra: { from: [-300, -240] } }) },
      { from: "exit", to: "a1", section: motorway({ shoulder: { from: [160, 220] } }) },
      { from: "b0", to: "entry", section: motorway({ shoulder: { to: [-220, -160] } }) },
      { id: "b-out", from: "entry", to: "b1", section: motorway({ extra: { to: [260, 320] } }) },
      {
        id: "connector",
        from: "exit",
        to: "entry",
        via: [
          { at: [700, 200], radius: 300 },
          { at: [1300, 500], radius: 150 },
          { at: [2200, 1150], radius: 150 },
        ],
        section: ramp(),
      },
    ],
  };
  const ways = align(network);
  const [connector, from, to] = [ways.get("connector"), ways.get("a-in"), ways.get("b-out")];
  if (!connector || !from || !to) throw new Error("missing ways");
  const outer = (way: typeof from, s: number) => way.boundaries(s).at(-3) ?? 0;
  expect(connector.sample(0, 0, terrain).position.distanceTo(from.sample(from.drawn[1], outer(from, from.drawn[1]), terrain).position)).toBeLessThan(0.05);
  expect(connector.sample(connector.drawn[1], 0, terrain).position.distanceTo(to.sample(0, outer(to, 0), terrain).position)).toBeLessThan(0.05);
  const gore = layNetwork(network).junctions.find(({ id }) => id === "exit")?.gore;
  const [first] = gore?.pairs ?? [];
  expect(first ? Math.hypot(first[0][0] - first[1][0], first[0][1] - first[1][1]) : NaN).toBeLessThan(0.01);
});

it("throws for intersections closer together than their plates reach", () => {
  const network: RoadNetwork = {
    junctions: [
      { id: "a", at: [0, 0] },
      { id: "b", at: [12, 0] },
      { id: "an", at: [0, -200] },
      { id: "as", at: [0, 200] },
      { id: "bn", at: [12, -200] },
      { id: "bs", at: [12, 200] },
    ],
    ways: [
      { id: "link", from: "a", to: "b", section: street({ lanes: 2 }) },
      { from: "an", to: "a", section: street({ lanes: 2 }) },
      { from: "a", to: "as", section: street({ lanes: 2 }) },
      { from: "bn", to: "b", section: street({ lanes: 2 }) },
      { from: "b", to: "bs", section: street({ lanes: 2 }) },
    ],
  };
  expect(() => align(network)).toThrow(/way link is too short .* move a and b apart/);
});

it("throws for roundabouts closer together than their rings reach", () => {
  const network: RoadNetwork = {
    junctions: [
      { id: "west", at: [0, 0], kind: "roundabout" },
      { id: "east", at: [25, 0], kind: "roundabout" },
      { id: "far", at: [300, 0] },
    ],
    ways: [
      { id: "link", from: "west", to: "east", section: street() },
      { from: "east", to: "far", section: street() },
    ],
  };
  expect(() => align(network)).toThrow(/way link is too short .* move west and east apart/);
});

it("throws for a control on a junction other than an intersection", () => {
  const network: RoadNetwork = {
    junctions: [
      { id: "ring", at: [0, 0], kind: "roundabout", control: "signals" },
      { id: "far", at: [300, 0] },
    ],
    ways: [{ from: "ring", to: "far", section: street() }],
  };
  expect(() => align(network)).toThrow(/ring: only an intersection takes a control/);
  // Nor does a dead end, two ways meeting head on, or a turnout take markings.
  const ends = (count: number, junction: Partial<RoadNetwork["junctions"][number]>): RoadNetwork => ({
    junctions: [{ id: "j", at: [0, 0], ...junction }, ...[-300, 300].slice(0, count).map((x, i) => ({ id: `far${i}`, at: [x, 0] as const }))],
    ways: [-300, 300].slice(0, count).map((_, i) => ({ from: "j", to: `far${i}`, section: street() })),
  });
  expect(() => align(ends(1, { crossings: true }))).toThrow(/j: a dead end takes no control or crossings/);
  expect(() => align(ends(2, { control: "signals" }))).toThrow(/j: two ways meeting head on continue/);
  const turnout = town();
  turnout.junctions = turnout.junctions.map((junction) => (junction.id === "switch" ? { ...junction, crossings: true } : junction));
  expect(() => align(turnout)).toThrow(/switch: only an intersection or roundabout takes crossings/);
});

it("keeps a way that follows the ground clear of it at its curve and both edges, canted or across a slope", () => {
  const ways = align(town());
  let canted = 0;
  for (const id of ["ramp", "in", "out"]) {
    const way = ways.get(id);
    if (!way) throw new Error(`no way ${id}`);
    const [first, last] = way.drawn;
    // Away from the junctions, whose planes the ends blend to.
    for (let s = first + 150; s < last - 150; s += 5) {
      expect(clearance(way, s)).toBeGreaterThan(0.15 - 1e-3);
      const edges = way.boundaries(s);
      canted += Number(Math.abs(way.sample(s, Math.min(...edges), terrain).position.y - way.sample(s, Math.max(...edges), terrain).position.y) > 0.1);
    }
  }
  expect(canted).toBeGreaterThan(10);
});

/** How far `way` lies above the ground at station `s` where it lies closest to it: at its curve or one of its edges. */
function clearance(way: Alignment, s: number): number {
  const edges = way.boundaries(s);
  return Math.min(
    ...[Math.min(...edges), 0, Math.max(...edges)].map((offset) => {
      const { position } = way.sample(s, offset, terrain);
      return position.y - ground(position.x, position.z);
    }),
  );
}
