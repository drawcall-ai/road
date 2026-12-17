import { createCanvas } from "@drawcall/webgpu";
import { WebGPURenderer } from "three/webgpu";

/** A WebGPURenderer on a 1 × 1 canvas of @drawcall/webgpu, initialised, and how to free it. */
export async function headless(): Promise<{ renderer: WebGPURenderer; dispose: () => Promise<void> }> {
  const canvas = await createCanvas(1, 1);
  // three types its canvas as a DOM canvas; @drawcall/webgpu's implements what the renderer uses.
  const renderer: unknown = Reflect.construct(WebGPURenderer, [{ canvas }]);
  if (!(renderer instanceof WebGPURenderer)) throw new Error("three did not make a WebGPURenderer");
  await renderer.init();
  return {
    renderer,
    dispose: async () => {
      renderer.dispose();
      await canvas.dispose();
    },
  };
}
