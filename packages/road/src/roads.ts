import {
  Float32BufferAttribute,
  Frustum,
  Group,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  Object3D,
  Renderer,
  Vector2,
  Vector3,
  Vector4,
  type Camera,
  type ComputeNode,
  type LoadingManager,
  type MeshStandardNodeMaterial,
} from "three/webgpu";
import type { RoadIndex } from "./loader/road-index.js";
import { flatTerrain, type Terrain } from "./terrain.js";
import { RoadRepeat } from "./repeats.js";
import { Buffers, REPEAT_BLOCKS } from "./gpu/buffers.js";
import { TileStore } from "./gpu/tiles.js";
import { livePass, placePass, planesPass } from "./gpu/prepare.js";
import { cullPass, cullRegions, drawsPass } from "./gpu/cull.js";
import { drawMeshes } from "./gpu/draws.js";
import { surfaceMaterial, type SurfaceNodes } from "./gpu/surface.js";
import { flankMaterial } from "./gpu/flank.js";
import { extrusionMaterial } from "./gpu/extrusion.js";
import { tileTree, type TileNode } from "./stream/tree.js";
import { refine } from "./stream/refine.js";
import { Loads } from "./stream/loads.js";
import { LoadingItem } from "./stream/item.js";

export interface RoadsOptions {
  /** The ground the ways follow and their flanks reach down to; level at 0 by default. */
  terrain?: Terrain;
  /**
   * Gets an item while a camera's view lacks tiles it needs, ended once they draw; three's DefaultLoadingManager
   * without one. Render the scene a frame apart until it is quiet to capture a complete frame.
   */
  manager?: LoadingManager;
}

/** How far ahead, in seconds of the camera's motion, tiles are wanted. */
const LOOKAHEAD = 0.8;
/** How far the camera may move from the repeats' origin before it moves along. */
const REBASE = 1000;

/**
 * A baked road and rail network, streamed and drawn by the GPU: like three's LOD, the renderer updates it with each
 * camera that draws it, and it loads the tiles the camera needs, finer where their geometric error would show, while
 * coarser ones draw. Every way, junction, flank and extrusion draws from the tiles' records with indirect draws; their
 * materials are compiled once and never change as tiles stream.
 *
 * It draws with WebGPU only, on a device with full WebGPU rather than its compatibility mode, with the first renderer
 * that renders it; it learns of that renderer in its first frame, which draws nothing of it. Shadow maps draw what the
 * camera's view drew: surfaces receive shadows, extrusions cast them. Any other render nested in one that draws it, as
 * a reflector's, culls it for its own camera, which the outer render then draws: take the Roads itself off the nested
 * camera's layers, and its meshes draw what the outer view culled. It is drawn relative to the camera, so its positions
 * stay precise far from the origin.
 */
export class Roads extends Object3D {
  /** Multiplies every on-screen size it measures: below 1, coarser tiles and fewer details draw. Lower it as frame times grow. */
  static quality = 1;

  readonly isLOD = true;
  /** Let the renderer call `update` with its camera every frame. */
  autoUpdate = true;
  /** The materials of the surfaces, flanks and extrusions: add to their nodes before the first render. */
  readonly materials: { surface: MeshStandardNodeMaterial; flank: MeshStandardNodeMaterial; extrusion: MeshStandardNodeMaterial };
  /** The surface's nodes, for the app's own additions to `materials.surface`, such as wear or wetness. */
  readonly surfaceNodes: SurfaceNodes;
  /** The instances of each repeat name: add what draws them, an InstancedMesh or @drawcall/lod's Lod, as their child. */
  readonly repeats: ReadonlyMap<string, RoadRepeat>;

  private readonly terrain: Terrain;
  private readonly buffers: Buffers;
  private readonly store: TileStore;
  private readonly loads: Loads;
  private readonly item: LoadingItem;
  private readonly root: TileNode;
  private readonly passes;
  /** Holds the meshes at the camera's position, which they draw relative to; hidden until a renderer is accepted. */
  private readonly anchor = new Group();
  private readonly meshes: Mesh[];
  private readonly sentinel = sentinel((renderer) => this.see(renderer));
  private renderer: Renderer | null = null;
  private failure: Error | undefined;
  /** Counts rounds in which each camera drawing the Roads updates it once: what a view used stays through the next. */
  private round = 0;
  private readonly updated = new Set<Camera>();
  private disposed = false;
  private readonly eye = new Vector3();
  /** Where each camera was at its last update, and how fast it moves. */
  private readonly motions = new WeakMap<Camera, { at: Vector3; time: number; velocity: Vector3 }>();

  constructor(index: RoadIndex, options: RoadsOptions = {}) {
    super();
    this.terrain = options.terrain ?? flatTerrain;
    this.item = new LoadingItem(`Roads ${this.uuid}`, options.manager);
    this.buffers = new Buffers(index.file, this.terrain);
    const repeats = index.file.repeats.map(({ name, most, extent }) => new RoadRepeat(name, Math.max(most, 1), REPEAT_BLOCKS, extent));
    this.repeats = new Map(repeats.map((repeat) => [repeat.name, repeat]));
    this.store = new TileStore(this.buffers, repeats);
    this.root = tileTree(index.file);
    this.loads = new Loads(index, this.store, () => this.item.report());
    this.passes = {
      planes: planesPass(this.buffers),
      place: repeats.map((repeat) => placePass(this.buffers, repeat)),
      live: repeats.map((repeat) => livePass(this.buffers, repeat)),
      cull: cullPass(this.buffers),
      draws: drawsPass(this.buffers),
    };
    const surface = surfaceMaterial(this.buffers);
    this.surfaceNodes = surface.nodes;
    this.materials = { surface: surface.material, flank: flankMaterial(this.buffers), extrusion: extrusionMaterial(this.buffers) };
    const surfaces = drawMeshes(this.buffers, ["strips0", "strips1", "strips2", "plates", "gores"], this.materials.surface);
    const flanks = drawMeshes(this.buffers, ["flanks0", "flanks1", "flanks2", "skirts"], this.materials.flank);
    const extrusions = drawMeshes(this.buffers, ["extrusions0", "extrusions1", "extrusions2"], this.materials.extrusion);
    for (const mesh of [...surfaces, ...flanks]) mesh.receiveShadow = true;
    for (const mesh of extrusions) mesh.castShadow = mesh.receiveShadow = true;
    this.meshes = [...surfaces, ...flanks, ...extrusions];
    // Their geometry only sizes their draws: nothing to hit.
    for (const mesh of this.meshes) mesh.raycast = () => undefined;
    this.anchor.add(...this.meshes);
    this.anchor.visible = false;
    this.add(this.anchor, this.sentinel, ...repeats);
  }

  /**
   * What went wrong. What stopped the Roads drawing, such as a renderer without full WebGPU, which it also throws
   * outside the render. Else why the first tile still failing to load failed: its coarser tiles draw in its place, and
   * it is reported until it loads, or until its wait to be fetched again ends while no view holds it.
   */
  get error(): Error | undefined {
    return this.failure ?? this.loads.error;
  }

  /** Stream and cull for `camera`, as the renderer does before drawing with it; shadow maps draw what the camera's view drew. */
  update(camera: Camera): void {
    const { renderer } = this;
    if (this.failure || this.disposed || !renderer || inShadowMap(this)) return;
    try {
      this.stream(camera, renderer);
    } catch (error) {
      this.fail(error);
    }
  }

  private stream(camera: Camera, renderer: Renderer): void {
    if (this.updated.has(camera)) {
      this.round++;
      this.updated.clear();
    }
    this.updated.add(camera);
    this.updateWorldMatrix(true, false);
    const toLocal = matrix.copy(this.matrixWorld).invert();
    const eye = this.eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(toLocal);
    const now = performance.now();
    let motion = this.motions.get(camera);
    if (!motion) this.motions.set(camera, (motion = { at: eye.clone(), time: now, velocity: new Vector3() }));
    const dt = Math.max((now - motion.time) / 1000, 1e-3);
    motion.velocity.lerp(step.subVectors(eye, motion.at).divideScalar(dt), 0.2);
    motion.at.copy(eye);
    motion.time = now;
    frustum.setFromProjectionMatrix(
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.matrixWorld),
      camera.coordinateSystem,
      camera.reversedDepth,
    );
    const pixels = ((camera.projectionMatrix.elements[5] ?? 1) * drawingHeight(renderer) * Roads.quality) / 2;
    const ortho = "isOrthographicCamera" in camera && camera.isOrthographicCamera === true;
    const view = { eye, ahead: ahead.copy(eye).addScaledVector(motion.velocity, LOOKAHEAD), frustum, pixels, ortho };
    const refinement = refine(this.root, view, this.terrain, this.round);
    this.loads.upload(refinement.want, this.round);
    this.loads.fetch(refinement.want, this.round);
    if (this.store.origin.distanceTo(flat.set(eye.x, 0, eye.z)) > REBASE)
      this.store.rebase(flat.set(Math.round(eye.x / 100) * 100, 0, Math.round(eye.z / 100) * 100));

    const shown = new Set(refinement.draw);
    for (const node of this.loads.onGpu) if (node.resident) this.store.show(node.resident, shown.has(node), [eye.x, eye.z]);
    this.store.commit();
    const { uniforms } = this.buffers;
    uniforms.camera.value.copy(eye);
    uniforms.pixels.value = pixels;
    uniforms.ortho.value = ortho ? 1 : 0;
    uniforms.shift.value.subVectors(eye, this.store.origin);
    frustum.planes.forEach((plane, i) =>
      uniforms.frustum[i]?.value.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant + plane.normal.dot(eye)),
    );

    const work = this.store.takeWork();
    this.run(this.passes.planes, work.planes);
    work.repeats.forEach(({ clears, placements }, r) => {
      const place = this.passes.place[r];
      const live = this.passes.live[r];
      for (const range of [clears, placements]) {
        if (place) this.run(place, range);
        if (live) this.run(live, range);
      }
    });
    renderer.compute(this.passes.cull, cullRegions(this.buffers));
    renderer.compute(this.passes.draws, 1);

    this.anchor.position.copy(eye);
    this.anchor.updateMatrixWorld();
    this.item.sync(renderer, camera, this.round, !refinement.complete || this.loads.busy);
  }

  /** A Roads owns its GPU buffers and streams for one renderer: make another from the same RoadIndex instead. */
  override clone(): this {
    throw new Error("Roads: a Roads is not cloned; make another from the same RoadIndex");
  }

  override copy(): this {
    throw new Error("Roads: a Roads is not copied; make another from the same RoadIndex");
  }

  /** Free its GPU buffers, materials and meshes, its repeats' instances among them. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.item.end();
    this.loads.dispose();
    this.buffers.dispose();
    for (const mesh of [...this.meshes, this.sentinel]) mesh.geometry.dispose();
    for (const material of Object.values(this.materials)) material.dispose();
    for (const repeat of this.repeats.values()) repeat.dispose();
    this.passes.planes.dispose();
    this.passes.cull.dispose();
    this.passes.draws.dispose();
    for (const pass of [...this.passes.place, ...this.passes.live]) pass.dispose();
  }

  private run(pass: ComputeNode, [first, count]: readonly [number, number]): void {
    if (count === 0 || !this.renderer) return;
    this.buffers.uniforms.work.value.set(first, count, 0, 0);
    this.renderer.compute(pass, count);
  }

  /** `renderer`, which three hands a mesh's draw, draws the Roads: checked, the first time. */
  private see(renderer: unknown): void {
    if (this.renderer === renderer || this.failure) return;
    if (!(renderer instanceof Renderer)) return this.fail("Roads: three drew a mesh of it without a renderer of three/webgpu");
    if (this.renderer) return this.fail("Roads: draws with the first renderer that renders it, and another renders it now");
    if (Reflect.get(renderer.backend, "isWebGPUBackend") !== true)
      return this.fail("Roads: draws with WebGPU only, but its renderer runs another backend (WebGPURenderer falls back to WebGL2 where WebGPU is missing)");
    if (Reflect.get(renderer.backend, "compatibilityMode") === true)
      return this.fail(
        "Roads: needs full WebGPU, as its shaders read storage buffers while placing vertices, and this device offers only WebGPU's compatibility mode",
      );
    this.renderer = renderer;
    this.anchor.visible = true;
  }

  /**
   * Stop drawing for good, reporting why: as `error`, on the manager, and thrown in a microtask, outside three's render,
   * which a throw inside would leave unable to render again.
   */
  private fail(reason: unknown): void {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    this.failure = error;
    // Its meshes and what draws its repeats, which hold the instances last placed.
    this.anchor.visible = false;
    for (const repeat of this.repeats.values()) repeat.visible = false;
    this.item.fail();
    queueMicrotask(() => {
      throw error;
    });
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

/** Whether the scene `node` is in is being drawn into a shadow map, whose camera must not cull for the view. */
function inShadowMap(node: Object3D): boolean {
  for (let at: Object3D | null = node; at; at = at.parent) {
    const override: unknown = "isScene" in at ? Reflect.get(at, "overrideMaterial") : null;
    if (typeof override === "object" && override !== null && Reflect.get(override, "isShadowPassMaterial") === true) return true;
  }
  return false;
}

/**
 * A mesh that draws nothing, whose draw tells the Roads which renderer draws it, as @drawcall/lod's does: the road
 * meshes stay hidden until that renderer is accepted, so that no other backend builds or runs their pipelines. Shadow
 * passes draw it too.
 */
function sentinel(see: (renderer: unknown) => void): Mesh {
  const geometry = new InstancedBufferGeometry().setAttribute("position", new Float32BufferAttribute(new Float32Array(9), 3));
  geometry.instanceCount = 0;
  const mesh = new Mesh(geometry, SENTINEL_MATERIAL);
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.raycast = () => undefined;
  mesh.onBeforeRender = (renderer) => see(renderer);
  return mesh;
}

const SENTINEL_MATERIAL = new MeshBasicNodeMaterial();

const matrix = new Matrix4();
const projection = new Matrix4();
const frustum = new Frustum();
const size = new Vector2();
const viewport = new Vector4();
const step = new Vector3();
const ahead = new Vector3();
const flat = new Vector3();
