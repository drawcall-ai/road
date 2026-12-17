import { PerspectiveCamera, Vector3, WebGPURenderer } from "three/webgpu";
import { MapControls } from "three/addons/controls/MapControls.js";
import { Lod } from "@drawcall/lod";
import { CachedRoadLoader, Roads } from "@drawcall/road";
import { placeOf, valleyScene, views, type ViewName } from "./scene.ts";
import { terrain } from "./terrain.ts";

const stats = element("stats");
if (!navigator.gpu) {
  stats.textContent = "This example needs a browser with WebGPU.";
  throw new Error("no WebGPU");
}
const renderer = new WebGPURenderer({ antialias: true, reversedDepthBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);
await renderer.init();

const index = await new CachedRoadLoader().loadAsync({
  source: async () => (await import("./network.ts")).valley(),
});
const valley = valleyScene(index);
const camera = new PerspectiveCamera(55, innerWidth / innerHeight, 0.5, 40000);
const controls = new MapControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.48;
controls.minDistance = 3;
controls.maxDistance = 20000;
controls.zoomToCursor = true;

/** A flight from where the camera is to a view, over `seconds`. */
let flight: { from: Vector3; to: Vector3; aimFrom: Vector3; aimTo: Vector3; start: number; seconds: number } | null = null;
function fly(name: ViewName, seconds: number) {
  const { from, to } = placeOf(name);
  flight = {
    from: camera.position.clone(),
    to: new Vector3(...from),
    aimFrom: controls.target.clone(),
    aimTo: new Vector3(...to),
    start: performance.now(),
    seconds,
  };
}
const views_ = element("views");
for (const name of Object.keys(views) as ViewName[]) {
  const button = document.createElement("button");
  button.textContent = name === "valley" ? "fly out" : name;
  button.onclick = () => fly(name, name === "valley" ? 8 : 2.5);
  views_.append(button);
}
const { from, to } = placeOf("street");
camera.position.set(...from);
controls.target.set(...to);

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// Frame time steers quality: below 1, coarser tiles and fewer details draw, until frames are quick again.
let frameMs = 16;
let last = performance.now();
let quality = 1;
renderer.setAnimationLoop(() => {
  const now = performance.now();
  frameMs += (Math.min(now - last, 100) - frameMs) * 0.05;
  last = now;
  if (frameMs > 22) quality = Math.max(0.35, quality * 0.99);
  else if (frameMs < 15) quality = Math.min(1, quality * 1.005);
  Roads.quality = Lod.quality = quality;
  if (flight) {
    const t = Math.min((now - flight.start) / 1000 / flight.seconds, 1);
    const ease = t * t * (3 - 2 * t);
    camera.position.lerpVectors(flight.from, flight.to, ease);
    controls.target.lerpVectors(flight.aimFrom, flight.aimTo, ease);
    if (t === 1) flight = null;
  }
  controls.update();
  // Keep above the ground.
  camera.position.y = Math.max(camera.position.y, terrain.height(camera.position.x, camera.position.z) + 1.5);
  valley.follow(camera);
  renderer.render(valley.scene, camera);
  const error = valley.roads.error;
  stats.textContent = error ? `A tile failed to load: ${error.message}` : `${(1000 / frameMs).toFixed(0)} fps · quality ${quality.toFixed(2)}`;
});

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`no #${id}`);
  return found;
}
