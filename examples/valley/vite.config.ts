import { defineConfig } from "vite";
import { cache } from "@drawcall/cache/vite";

export default defineConfig({
  plugins: [cache()],
  resolve: { dedupe: ["three"] },
  // Both entry points up front: found one by one, Vite re-bundles mid-load and a page ends up with two copies of three.
  optimizeDeps: { include: ["three", "three/webgpu", "three/tsl"] },
  build: { target: "es2022" },
});
