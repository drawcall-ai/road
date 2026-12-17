import { createCanvas } from "@drawcall/webgpu";
import { WebGPURenderer, type Camera, type Scene } from "three/webgpu";

/** A WebGPURenderer on a canvas of @drawcall/webgpu, initialised, its canvas, and how to free both. */
export async function headless(width = 1, height = 1) {
  const canvas = await createCanvas(width, height);
  // three types its canvas as a DOM canvas; @drawcall/webgpu's implements what the renderer uses.
  const renderer: unknown = Reflect.construct(WebGPURenderer, [{ canvas, antialias: true }]);
  if (!(renderer instanceof WebGPURenderer)) throw new Error("three did not make a WebGPURenderer");
  await renderer.init();
  return {
    renderer,
    canvas,
    dispose: async () => {
      renderer.dispose();
      await canvas.dispose();
    },
  };
}

/**
 * Render `scene` with `camera` a frame apart until `loading()` stays false, as a complete-frame capture does, and count
 * the pixels drawn on a canvas cleared transparent.
 */
export async function drawnPixels(gpu: Awaited<ReturnType<typeof headless>>, scene: Scene, camera: Camera, loading: () => boolean): Promise<number> {
  const frame = async () => {
    gpu.renderer.render(scene, camera);
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  // The first frame learns the renderer, the next ones load.
  await frame();
  await frame();
  while (loading()) await frame();
  await frame();
  const pixels = await gpu.canvas.readPixels();
  let drawn = 0;
  for (let i = 0; i < pixels.length; i += 4) if ((pixels[i + 3] ?? 0) > 0) drawn++;
  return drawn;
}
