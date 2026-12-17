import { createCanvas } from "@drawcall/webgpu";
import { WebGPURenderer } from "three/webgpu";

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
