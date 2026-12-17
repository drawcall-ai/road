import { expect, it } from "vitest";
import { Pool } from "../../src/gpu/pool.js";

it("ends at its last range taken, past the gaps freed below it", () => {
  const pool = new Pool(100, 1);
  expect(pool.end).toBe(0);
  const first = pool.take(10);
  const second = pool.take(20);
  if (first === null || second === null) throw new Error("the pool is full");
  expect(pool.end).toBe(30);
  pool.give(first, 10);
  expect(pool.end).toBe(30);
  pool.give(second, 20);
  expect(pool.end).toBe(0);
  pool.take(100);
  expect(pool.end).toBe(100);
});
