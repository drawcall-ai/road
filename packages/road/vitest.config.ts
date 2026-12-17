import { defineConfig } from "vitest/config";

// Every test runs in Node: the CPU specification as plain code, and the GPU on a WebGPU device of @drawcall/webgpu,
// which falls back to its CPU renderer where Vulkan finds no GPU.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], environment: "node", testTimeout: 120_000 },
});
