import { expect, it } from "vitest";
import { planCurve } from "../../src/alignment/curve.js";
import { fitBezier, fitError } from "../../src/alignment/bezier.js";

it("turns through an arc between clothoids and lands on the outgoing tangent", () => {
  const curve = planCurve([0, 0], [{ at: [500, 0], radius: 300, spiral: 80 }], [500, 500]);
  const [x, z] = curve.point(curve.length);
  expect(x).toBeCloseTo(500, 6);
  expect(z).toBeCloseTo(500, 6);
  expect(curve.heading(curve.length)).toBeCloseTo(Math.PI / 2, 9);
  // A symmetric turn's middle lies on the corner's bisector, inside the corner.
  const [mx, mz] = curve.point(curve.turns[0] ?? 0);
  expect(mx).toBeLessThan(500);
  expect(500 - mx).toBeCloseTo(mz, 6);
});

it("keeps headings unwrapped through turns past ±π", () => {
  const curve = planCurve(
    [0, 0],
    [
      { at: [-100, 0], radius: 20 },
      { at: [-100, -100], radius: 20 },
    ],
    [-200, -100],
  );
  const headings = [0, 0.25, 0.5, 0.75, 1].map((f) => curve.heading(curve.length * f));
  for (let i = 1; i < headings.length; i++) expect(Math.abs((headings[i] ?? 0) - (headings[i - 1] ?? 0))).toBeLessThan(Math.PI);
});

it("leaves its first point on a given heading", () => {
  const curve = planCurve([0, 0], [], [200, 60], { heading: 0, radius: 250 });
  expect(curve.heading(0)).toBeCloseTo(0, 9);
  const [x, z] = curve.point(curve.length);
  expect(x).toBeCloseTo(200, 6);
  expect(z).toBeCloseTo(60, 6);
});

it("fits Béziers to arcs and clothoids within the finest tolerance over 20 m", () => {
  const curve = planCurve([0, 0], [{ at: [300, 0], radius: 120, spiral: 60 }], [300, 300]);
  for (let s = 0; s + 20 <= curve.length; s += 20) expect(fitError(curve, fitBezier(curve, s, s + 20), s, s + 20)).toBeLessThan(0.01);
});

it("leaves and reaches its ends on given headings when both turn onto each other", () => {
  const curve = planCurve([600, 1300], [], [-600, 1300], { heading: Math.PI - 0.037, radius: 2000 }, { heading: Math.PI + 0.029, radius: 2000 });
  expect(curve.heading(0)).toBeCloseTo(Math.PI - 0.037, 6);
  expect(curve.heading(curve.length)).toBeCloseTo(Math.PI + 0.029, 6);
  const [x, z] = curve.point(curve.length);
  expect(x).toBeCloseTo(-600, 4);
  expect(z).toBeCloseTo(1300, 4);
});

it("throws for a turn that reaches past the point after it", () => {
  expect(() => planCurve([0, 0], [{ at: [1000, 0], radius: 500 }], [1000, 100])).toThrow(/reaches past/);
  expect(() =>
    planCurve(
      [0, 0],
      [
        { at: [1000, 0], radius: 500 },
        { at: [1000, 100], radius: 10 },
      ],
      [0, 100],
    ),
  ).toThrow(/overlaps/);
});
