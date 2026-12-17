import { Frustum, Matrix4, Vector2, Vector3, Vector4, type Camera, type Renderer } from "three/webgpu";

// What a camera's view is to streaming: where it is in the Roads' space and where it is heading, what it sees, and
// how many pixels a metre covers; each camera's motion is tracked across its updates.

/** How far ahead, in seconds of the camera's motion, tiles are wanted. */
const LOOKAHEAD = 0.8;

export interface View {
  eye: Vector3;
  /** Where the camera will be shortly, at its current velocity. */
  ahead: Vector3;
  frustum: Frustum;
  /** Pixels a metre covers one metre away, times Roads.quality; the same at any distance for an orthographic view. */
  pixels: number;
  ortho: boolean;
}

/** The views of the cameras drawing one Roads, each with its own motion. */
export class Views {
  /** Where each camera was at its last update, and how fast it moves. */
  private readonly motions = new WeakMap<Camera, { at: Vector3; time: number; velocity: Vector3 }>();
  private readonly view: View = { eye: new Vector3(), ahead: new Vector3(), frustum: new Frustum(), pixels: 1, ortho: false };

  /** `camera`'s view of a Roads placed by `matrixWorld`, drawn by `renderer` at `quality`; valid until the next call. */
  of(camera: Camera, matrixWorld: Matrix4, renderer: Renderer, quality: number): View {
    const { view } = this;
    const eye = view.eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(toLocal.copy(matrixWorld).invert());
    const now = performance.now();
    let motion = this.motions.get(camera);
    if (!motion) this.motions.set(camera, (motion = { at: eye.clone(), time: now, velocity: new Vector3() }));
    const dt = Math.max((now - motion.time) / 1000, 1e-3);
    motion.velocity.lerp(step.subVectors(eye, motion.at).divideScalar(dt), 0.2);
    motion.at.copy(eye);
    motion.time = now;
    view.ahead.copy(eye).addScaledVector(motion.velocity, LOOKAHEAD);
    view.frustum.setFromProjectionMatrix(
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(matrixWorld),
      camera.coordinateSystem,
      camera.reversedDepth,
    );
    view.pixels = ((camera.projectionMatrix.elements[5] ?? 1) * drawingHeight(renderer) * quality) / 2;
    view.ortho = "isOrthographicCamera" in camera && camera.isOrthographicCamera === true;
    return view;
  }
}

/**
 * The height `renderer` draws at now, which sizes on screen are measured in, as @drawcall/lod measures it: CSS pixels
 * on the canvas, so that a high-density screen draws what a standard one does and pays for its extra pixels only in
 * fill; pixels in a render target, except one the canvas's size, which stands in for it (three's output pass).
 */
function drawingHeight(renderer: Renderer): number {
  const target = renderer.getRenderTarget() ?? renderer.getOutputRenderTarget();
  if (!target) return renderer.getViewport(viewport).w;
  const standsIn = target !== renderer.getOutputRenderTarget() && target.height === renderer.getDrawingBufferSize(size).y;
  return target.viewport.w / (standsIn ? renderer.getPixelRatio() : 1);
}

const toLocal = new Matrix4();
const projection = new Matrix4();
const step = new Vector3();
const size = new Vector2();
const viewport = new Vector4();
