import { expect, it } from "vitest";
import { align, street } from "../src/index.js";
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
  const centre = ((tracks[1] ?? 0) + (tracks[2] ?? 0)) / 2;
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
  const centre = ((tracks[1] ?? 0) + (tracks[2] ?? 0)) / 2;
  const through = onward.sample(0, centre, terrain).position;
  expect(Math.hypot(through.x - shared.x, through.z - shared.z)).toBeLessThan(0.05);
  expect(through.y - shared.y).toBeCloseTo(0.02, 3);
  const away = branch.sample(150, 0, terrain).position;
  expect(away.y).toBeCloseTo(ground(away.x, away.z) + 0.15, 3);
});
