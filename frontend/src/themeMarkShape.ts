// The mark in the top-left corner as numbers (ThemeMark.tsx draws them): the
// moon of 暗, the sun of 明 and every shape between the two, in a 28 x 28 box.
// Nothing here knows about the page or the clock.
import type { Mode } from "./tokens";

export type MarkState = {
  /** The terminator's half-width as a share of the disc's radius: positive
      when it bulges right (a crescent lit on the right), negative left. */
  phase: number;
  /** The disc's radius. */
  radius: number;
  /** How far each of the eight rays is out, 0 to 1, clockwise from the top. */
  rays: number[];
  /** Degrees the ring of rays is turned, clockwise. */
  turn: number;
};

const centre = 14;
export const moonRadius = 12.5;
export const sunRadius = 6.5;
/** Where a ray that is all the way out starts and ends, from the centre. */
const rayInner = 9.25;
const rayOuter = moonRadius;
/** A ray keeps this far outside a disc that is still large. */
const rayGap = rayInner - sunRadius;
const rayCount = 8;

/** The mark at rest. */
export function restState(mode: Mode): MarkState {
  const sun = mode === "light";
  return {
    phase: sun ? -1 : 0.36,
    radius: sun ? sunRadius : moonRadius,
    rays: Array<number>(rayCount).fill(sun ? 1 : 0),
    turn: sun ? 0 : -45,
  };
}

/** Under the pointer: the mark leans towards where a click would take it. */
export function leanState(mode: Mode): MarkState {
  const s = restState(mode);
  return mode === "dark"
    ? { ...s, phase: s.phase - 0.14 }
    : {
        ...s,
        phase: s.phase + 0.14,
        rays: s.rays.map(() => 0.8),
        turn: -22.5,
      };
}

/** The app's one curve, cubic-bezier(0.16, 1, 0.3, 1). */
export function ease(x: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bx = (t: number) =>
    3 * (1 - t) ** 2 * t * 0.16 + 3 * (1 - t) * t * t * 0.3 + t ** 3;
  const by = (t: number) => 3 * (1 - t) ** 2 * t + 3 * (1 - t) * t * t + t ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const m = (lo + hi) / 2;
    if (bx(m) < x) lo = m;
    else hi = m;
  }
  return by((lo + hi) / 2);
}

/** When a part moves, as shares of the whole movement. */
type Span = readonly [start: number, end: number];
export type Timing = { phase: Span; radius: Span; turn: Span; rays: Span[] };

// 暗 to 明: the terminator sweeps to full while the disc draws in, then the
// rays grow one after another while their ring turns into place; the last one
// ends with the movement. 明 to 暗 is the same seen backwards.
const firstRay = 0.24;
const nextRay = 0.065;
const rayGrows = 0.305;
const round = (x: number) => Math.round(x * 1000) / 1000;
const toSun: Timing = {
  phase: [0, 0.5],
  radius: [0.04, 0.46],
  turn: [firstRay, 1],
  rays: Array.from({ length: rayCount }, (_, k): Span => {
    const start = round(firstRay + k * nextRay);
    return [start, round(start + rayGrows)];
  }),
};
const mirror = ([a, b]: Span): Span => [round(1 - b), round(1 - a)];
const toMoon: Timing = {
  phase: mirror(toSun.phase),
  radius: mirror(toSun.radius),
  turn: mirror(toSun.turn),
  rays: toSun.rays.map(mirror),
};
export const timing = (to: Mode): Timing => (to === "light" ? toSun : toMoon);

const asState = (s: Mode | MarkState) =>
  typeof s === "string" ? restState(s) : s;

/**
 * The mark `progress` (0 to 1, a share of the movement's time) of the way from
 * one state to another. Each part moves on the app's curve within its own span.
 * `from` may be anywhere, so that a change which arrives in mid-movement starts
 * from where the mark is; the spans in which nothing would move are left out at
 * the front.
 */
export function transition(
  from: Mode | MarkState,
  to: Mode | MarkState,
  progress: number,
): MarkState {
  const a = asState(from);
  const b = asState(to);
  const spans = timing(
    b.radius < (moonRadius + sunRadius) / 2 ? "light" : "dark",
  );
  const moving: [boolean, Span][] = [
    [a.phase !== b.phase, spans.phase],
    [a.radius !== b.radius, spans.radius],
    [a.turn !== b.turn, spans.turn],
    ...spans.rays.map((span, k): [boolean, Span] => [
      a.rays[k] !== b.rays[k],
      span,
    ]),
  ];
  const lead = Math.min(1, ...moving.filter(([m]) => m).map(([, s]) => s[0]));
  const at = Math.min(1, lead + Math.max(0, progress));
  const along = (x: number, y: number, [start, end]: Span) => {
    if (at <= start) return x;
    if (at >= end) return y;
    return x + (y - x) * ease((at - start) / (end - start));
  };
  return {
    phase: along(a.phase, b.phase, spans.phase),
    radius: along(a.radius, b.radius, spans.radius),
    rays: a.rays.map((x, k) => along(x, b.rays[k], spans.rays[k])),
    turn: along(a.turn, b.turn, spans.turn),
  };
}

/** Every part together, `k` of the way: the small lean under the pointer. */
export function blend(from: MarkState, to: MarkState, k: number): MarkState {
  const mix = (x: number, y: number) => (k >= 1 ? y : x + (y - x) * k);
  return {
    phase: mix(from.phase, to.phase),
    radius: mix(from.radius, to.radius),
    rays: from.rays.map((x, i) => mix(x, to.rays[i])),
    turn: mix(from.turn, to.turn),
  };
}

const num = (x: number) => Number(x.toFixed(3));

/** The terminator: half an ellipse from the bottom of the disc to the top. */
export function terminator(phase: number, radius: number) {
  const rx = Math.max(Math.abs(phase) * radius, 0.01).toFixed(3);
  const top = num(centre - radius);
  return `A${rx} ${num(radius)} 0 0 ${phase > 0 ? 0 : 1} ${centre} ${top}Z`;
}

export type Ray = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  opacity: number;
};

/** What is drawn: the lit part, the shade, the ring and the rays (null for a
    ray that has no length, which would otherwise leave its round cap). A ray
    under one unit long fades: the curve lingers at its end, where the cap alone
    would stay behind as a speck. */
export function markShape(s: MarkState) {
  const r = num(s.radius);
  const half = (sweep: 0 | 1) =>
    `M${centre} ${num(centre - r)}A${r} ${r} 0 0 ${sweep} ${centre} ${num(centre + r)}${terminator(s.phase, r)}`;
  const inner = Math.max(rayInner, s.radius + rayGap);
  return {
    lit: half(1),
    shade: half(0),
    radius: r,
    rays: s.rays.map((out, k): Ray | null => {
      const outer = rayInner + (rayOuter - rayInner) * out;
      if (outer - inner < 0.05) return null;
      const angle = ((k * (360 / rayCount) + s.turn) * Math.PI) / 180;
      const x = (d: number) => num(centre + d * Math.sin(angle));
      const y = (d: number) => num(centre - d * Math.cos(angle));
      return {
        x1: x(inner),
        y1: y(inner),
        x2: x(outer),
        y2: y(outer),
        opacity: num(Math.min(1, outer - inner)),
      };
    }),
  };
}
