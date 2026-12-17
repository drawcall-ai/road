import { abs, clamp, float, fract, If, Loop, max, min, mix, select, smoothstep, step, uint, vec3 } from "three/tsl";
import type { Node, StorageBufferNode } from "three/webgpu";
import { STYLE } from "../format.js";
import { END_FLAGS } from "../layout/laid.js";
import { STRIP_KINDS } from "../alignment/section.js";
import { TRACK } from "../network/presets.js";

// Painting in the fragment shader, from station and offset: markings as data-driven line styles, the markings at way
// ends, a track's rails and sleepers, and a gore's hatching. Every line is box-filtered over the pixel's footprint, and
// dashes fade to their mean cover where the footprint nears their period, so nothing shimmers or moirés far away.

type F = Node<"float">;
type U = Node<"uint">;

const node = (value: F | number): F => (typeof value === "number" ? float(value) : value);

/** The share of a pixel `aa` wide around `d` that the band of `width` centred on 0 covers. */
const band = (d: F, width: F | number, aa: F): F => {
  const half = node(width).mul(0.5);
  return clamp(
    min(d.add(aa.mul(0.5)), half)
      .sub(max(d.sub(aa.mul(0.5)), half.negate()))
      .div(aa),
    0,
    1,
  );
};

/** Cover of dashes `painted` long every `painted + gap` along `s`, starting at 0, for a footprint `aa` along. */
const dash = (s: F, painted: F | number, gap: F | number, aa: F): F => {
  const period = node(painted).add(gap);
  // From the nearest dash's middle, so that the period wraps in the middle of a gap, never at a dash's edge.
  const fromMiddle = fract(s.sub(node(painted).mul(0.5)).div(period).add(0.5))
    .sub(0.5)
    .mul(period);
  const sharp = band(fromMiddle, painted, aa);
  return mix(sharp, node(painted).div(period), smoothstep(period.mul(0.25), period.mul(0.75), aa));
};

/** Cover of marking style `style` (see Tables.styles) at `d` across its boundary and station `s`. */
function styleCover(styles: StorageBufferNode<"vec4">, style: U, d: F, s: F, aaAcross: F, aaAlong: F): F {
  const cover = float(0).toVar();
  If(style.greaterThan(0), () => {
    Loop({ start: uint(0), end: uint(STYLE.lines), type: "uint", condition: "<" }, ({ i }) => {
      const line = styles.element(style.mul(STYLE.size).add(i)).toVar();
      If(line.y.greaterThan(0), () => {
        const dashes = select(line.w.greaterThan(0), dash(s, line.z, line.w, aaAlong), float(1));
        cover.assign(max(cover, band(d.sub(line.x), line.y, aaAcross).mul(dashes)));
      });
    });
  });
  return cover;
}

/** The painted layer of a strip, as `x` across it from its left edge: inputs from the strip's varyings. */
interface StripPaint {
  styles: StorageBufferNode<"vec4">;
  kind: U;
  /** 1 along the way, -1 against. */
  direction: F;
  s: F;
  x: F;
  width: F;
  /** Offset from the way's curve. */
  t: F;
  previous: F;
  next: F;
  fromStart: F;
  toEnd: F;
  packedStyles: U;
  startFlags: U;
  endFlags: U;
}

/** Cover of white paint on a strip: its boundary markings and, on lanes, the markings at the way's ends. */
export function stripCover(p: StripPaint): F {
  const aaX = max(p.x.fwidth(), 1e-4);
  const aaS = max(p.s.fwidth(), 1e-4);
  const cover = float(0).toVar();
  const boundaries = [p.previous.negate(), float(0), p.width, p.width.add(p.next)];
  boundaries.forEach((offset, j) => {
    const style = p.packedStyles.shiftRight(8 * j).bitAnd(255);
    cover.assign(max(cover, styleCover(p.styles, style, p.x.sub(offset), p.s, aaX, aaS)));
  });
  If(p.kind.equal(STRIP_KINDS.lane), () => {
    const has = (flags: U, bit: number) => select(flags.bitAnd(bit).notEqual(0), float(1), float(0));
    // Zebra crossings span every lane, at either end.
    const stripes = band(fract(p.t).sub(0.5), 0.5, max(p.t.fwidth(), 1e-4));
    const zebra = max(
      band(p.fromStart.sub(3), 4, aaS).mul(has(p.startFlags, END_FLAGS.zebra)),
      band(p.toEnd.sub(3), 4, aaS).mul(has(p.endFlags, END_FLAGS.zebra)),
    );
    cover.assign(max(cover, zebra.mul(stripes)));
    // The rest only on lanes driving towards that end.
    const forward = p.direction.greaterThan(0);
    const d = select(forward, p.toEnd, p.fromStart);
    const flags = select(forward, p.endFlags, p.startFlags);
    const stopAt = select(flags.bitAnd(END_FLAGS.zebra).notEqual(0), float(6), float(1.25));
    cover.assign(max(cover, band(d.sub(stopAt), 0.5, aaS).mul(has(flags, END_FLAGS.stop))));
    const tooth = abs(fract(p.x.div(0.75)).sub(0.5)).mul(0.75);
    const toothHalf = clamp(float(1.6).sub(d).div(0.6), 0, 1).mul(0.25);
    const teeth = smoothstep(0, aaX, toothHalf.sub(tooth))
      .mul(band(d.sub(1.3), 0.6, aaS))
      .mul(has(flags, END_FLAGS.yield));
    cover.assign(max(cover, teeth));
    const across = p.x.sub(p.width.mul(0.5));
    const head = smoothstep(0, aaX, clamp(d.sub(10).div(2), 0, 1).mul(0.6).sub(abs(across))).mul(band(d.sub(11), 2, aaS));
    const shaft = band(across, 0.24, aaX).mul(band(d.sub(13.5), 3, aaS));
    const arrow = max(head, shaft).mul(has(flags, END_FLAGS.arrows)).mul(step(2.5, p.width));
    cover.assign(max(cover, arrow));
  });
  return cover;
}

/** A track's rails and sleepers as paint seen from afar: the sleeper share and the rail share of the pixel. */
export function trackCover(s: F, x: F, width: F): { sleepers: F; rails: F } {
  const aaX = max(x.fwidth(), 1e-4);
  const aaS = max(s.fwidth(), 1e-4);
  const centred = x.sub(width.mul(0.5));
  // Sleepers are centred on the stations `track`'s sleeper repeats stand at.
  const { length, width: along, spacing } = TRACK.sleepers;
  const sleepers = band(centred, length, aaX).mul(dash(s.add(along / 2), along, spacing - along, aaS));
  const rails = band(abs(centred).sub(TRACK.rail), TRACK.railWidth, aaX);
  return { sleepers, rails };
}

/** A gore's paint: hatching at 45° every 3 m and the outer halves of the edge lines along both sides. */
export function goreCover(along: F, across: F, width: F): F {
  const diagonal = along.add(across).mul(Math.SQRT1_2);
  const aaD = max(diagonal.fwidth(), 1e-4);
  const aaX = max(across.fwidth(), 1e-4);
  const hatch = dash(diagonal, 0.6, 2.4, aaD);
  const edges = max(band(across.sub(0.075), 0.15, aaX), band(width.sub(across).sub(0.075), 0.15, aaX));
  return max(hatch, edges);
}

/** Colours of the surfaces and paint, linear. */
export const COLORS = {
  asphalt: vec3(0.032, 0.033, 0.036),
  cycle: vec3(0.16, 0.03, 0.022),
  paving: vec3(0.24, 0.23, 0.21),
  grass: vec3(0.06, 0.1, 0.03),
  ballast: vec3(0.15, 0.135, 0.115),
  sleeper: vec3(0.07, 0.055, 0.045),
  steel: vec3(0.3, 0.29, 0.28),
  paint: vec3(0.8, 0.8, 0.76),
} as const;

/** The finish of a strip of `kind`: its base colour and roughness. */
export function finishOf(kind: U): { color: Node<"vec3">; roughness: F } {
  const is = (...kinds: number[]) => kinds.map((k) => kind.equal(k)).reduce((a, b) => a.or(b));
  const color = select(
    is(STRIP_KINDS.cycle),
    COLORS.cycle,
    select(
      is(STRIP_KINDS.sidewalk),
      COLORS.paving,
      select(is(STRIP_KINDS.median, STRIP_KINDS.verge, STRIP_KINDS.island), COLORS.grass, select(is(STRIP_KINDS.track), COLORS.ballast, COLORS.asphalt)),
    ),
  );
  const roughness = select(is(STRIP_KINDS.sidewalk), float(0.8), select(is(STRIP_KINDS.median, STRIP_KINDS.verge, STRIP_KINDS.island), float(1), float(0.93)));
  return { color, roughness };
}
