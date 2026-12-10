import { FACE, FINISH_S, HALF, LANE, N, S, START_S, WH, WW, idxAt, nearest, posAt, pts, tailAt, zoneAt } from "../course";
import { clamp, makeRng, type Rng } from "../math";
import { OBS_H } from "../physics";

// Sprite stacking: 2D pixel slices drawn 1px apart. Ported from the approved prototype.

export type Stack = HTMLCanvasElement[];

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

export const stack = (w: number, h: number, layers: number, paint: (g: CanvasRenderingContext2D, k: number) => void): Stack =>
  Array.from({ length: layers }, (_, k) => {
    const c = canvas(w, h);
    paint(c.getContext("2d")!, k);
    return c;
  });

const px = (g: CanvasRenderingContext2D, x: number, y: number, c: string, w = 1, h = 1) => {
  g.fillStyle = c;
  g.fillRect(x, y, w, h);
};

export const shade = (hex: string, f: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${clamp(((n >> 16) & 255) * f, 0, 255) | 0},${clamp(((n >> 8) & 255) * f, 0, 255) | 0},${clamp((n & 255) * f, 0, 255) | 0})`;
};

/** roadster facing +x, 20×11, 7 layers */
export function carStack(col: string): Stack {
  const dark = shade(col, 0.55), lite = shade(col, 1.25);
  return stack(20, 11, 7, (g, k) => {
    const wheels = (c: string) => [[3, 0], [14, 0], [3, 9], [14, 9]].forEach(([x, y]) => px(g, x, y, c, 4, 2));
    if (k === 0) { px(g, 2, 1, "#141414", 16, 9); wheels("#1c1c1c"); }
    if (k === 1) { px(g, 1, 1, dark, 18, 9); wheels("#2a2a2a"); px(g, 18, 2, "#ffe9a6", 1, 2); px(g, 18, 7, "#ffe9a6", 1, 2); px(g, 1, 2, "#c62828", 1, 2); px(g, 1, 7, "#c62828", 1, 2); }
    if (k === 2) { px(g, 1, 1, col, 18, 9); px(g, 1, 1, dark, 18, 1); px(g, 1, 9, dark, 18, 1); }
    if (k === 3) { px(g, 2, 1, col, 16, 9); px(g, 14, 2, lite, 4, 7); }
    if (k === 4) { px(g, 3, 2, col, 14, 7); px(g, 13, 2, "#9fd8ff", 2, 7); px(g, 7, 3, "#262626", 5, 5); px(g, 8, 4, "#3d3d3d", 2, 3); }
    if (k === 5) { px(g, 13, 2, "#bfe6ff", 1, 7); px(g, 4, 2, lite, 2, 7); px(g, 3, 3, dark, 1, 5); }
    if (k === 6) px(g, 13, 3, "#e6f6ff", 1, 5);
  });
}

export const cloneStack = (set: Stack): Stack =>
  set.map((cv) => {
    const n = canvas(cv.width, cv.height);
    n.getContext("2d")!.drawImage(cv, 0, 0);
    return n;
  });

/** carve a dent into a car's own sprite copy at the struck edge, deeper for harder hits */
export function dent(set: Stack, lx: number, ly: number, t: number) {
  let X = clamp(lx + 10, 1, 19), Y = clamp(ly + 5.5, 1, 10);
  const e = [X - 1, 19 - X, Y - 1, 10 - Y], m = e.indexOf(Math.min(...e));
  if (m === 0) X = 1; else if (m === 1) X = 19; else if (m === 2) Y = 1; else Y = 10;
  const depth = 1 + Math.round(t * 3), R = depth + 1.6;
  set.forEach((cv, k) => {
    if (k === 0) return;
    const g = cv.getContext("2d")!;
    for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
      const d = Math.hypot(x + 0.5 - X, y + 0.5 - Y);
      if (d < depth) g.clearRect(x, y, 1, 1);
      else if (d < R) { g.fillStyle = "rgba(0,0,0,.38)"; g.fillRect(x, y, 1, 1); }
    }
  });
}

/** Mars habitat: a white dome with a window ring and a colored hatch */
function domeStack(accent: string): Stack {
  const R = 13, L = 8;
  return stack(R * 2 + 2, R * 2 + 2, L, (g, k) => {
    const r = R * Math.sqrt(Math.max(0, 1 - (k / L) ** 2));
    for (let y = 0; y < R * 2 + 2; y++) for (let x = 0; x < R * 2 + 2; x++) {
      const d = Math.hypot(x + 0.5 - R - 1, y + 0.5 - R - 1);
      if (d >= r) continue;
      let c = d > r - 1.2 ? "#b9bec6" : k % 3 === 0 ? "#dfe3e8" : "#f2f4f7";
      if (k >= 2 && k <= 3 && d > r - 1.5 && Math.floor(Math.atan2(y - R, x - R) * 3) % 2 === 0) c = "#5aa8d8";
      if (k < 3 && x > R + 6 && Math.abs(y - R - 1) < 3) c = accent;
      px(g, x, y, c);
    }
  });
}

/** Mars boulder: a lumpy red rock that narrows toward the top */
function rockStack(rnd: Rng): Stack {
  const lean = [rnd() * 2 - 1, rnd() * 2 - 1], h = 7 + ((rnd() * 6) | 0), wide = 0.7 + rnd() * 0.3;
  return stack(22, 22, h, (g, k) => {
    const t = k / h, r = 10 * wide * Math.sqrt(Math.max(0, 1 - t * t * 0.85)), cx = 11 + lean[0] * t * 2, cy = 11 + lean[1] * t * 2;
    for (let y = 0; y < 22; y++) for (let x = 0; x < 22; x++) {
      const d = Math.hypot((x + 0.5 - cx) * 1.15, y + 0.5 - cy);
      if (d < r - rnd() * 1.6) px(g, x, y, d > r - 1.6 ? "#6e2a14" : rnd() < 0.15 ? "#c76a43" : t > 0.6 ? "#a8492a" : "#8c3b20");
    }
  });
}

/** gantry across the course: posts + banner on top (cars pass beneath) */
function archStack(colA: string, colB: string): Stack {
  const W = 6, H = HALF * 2 + 12;
  return stack(W, H, 24, (g, k) => {
    px(g, 1, 0, "#555", 4, 4); px(g, 1, H - 4, "#555", 4, 4);
    if (k >= 18) for (let y = 0; y < H; y++) px(g, 0, y, Math.floor(y / 4 + k) % 2 ? colA : colB, W, 1);
  });
}

export const makeObstacleStack = () =>
  stack(7, 18, OBS_H, (g, k) => {
    for (let y = 0; y < 18; y++) px(g, 0, y, Math.floor((y + k) / 3) % 2 ? "#fafafa" : "#ff7a1a", 7, 1);
    if (k === 0) px(g, 0, 0, "#3a3a3a", 7, 18);
    if (k === OBS_H - 1) { px(g, 1, 1, "#ffd54a", 5, 1); px(g, 1, 16, "#ffd54a", 5, 1); }
  });

/** parked sedan facing +x, 22×12, 7 layers */
export function sedanStack(col: string): Stack {
  const dark = shade(col, 0.6), lite = shade(col, 1.2);
  return stack(22, 12, 7, (g, k) => {
    if (k === 0) { px(g, 2, 1, "#151515", 18, 10); [3, 16].forEach((x) => { px(g, x, 0, "#1c1c1c", 4, 1); px(g, x, 11, "#1c1c1c", 4, 1); }); }
    if (k === 1 || k === 2) { px(g, 1, 1, dark, 20, 10); px(g, 21, 2, "#ffe9a6", 1, 2); px(g, 21, 8, "#ffe9a6", 1, 2); px(g, 0, 2, "#c62828", 1, 2); px(g, 0, 8, "#c62828", 1, 2); }
    if (k === 3) { px(g, 1, 1, col, 20, 10); px(g, 2, 1, lite, 18, 1); }
    if (k === 4 || k === 5) { px(g, 5, 2, "#2b3440", 12, 8); px(g, 7, 2, col, 8, 8); px(g, 15, 2, "#9fd8ff", 2, 8); px(g, 5, 2, "#7fb0d0", 2, 8); }
    if (k === 6) px(g, 7, 2, lite, 8, 8);
  });
}

/** parked motorcycle facing +x, 14×5, 6 layers */
export function motoStack(col: string): Stack {
  return stack(14, 5, 6, (g, k) => {
    if (k <= 2) { px(g, 0, 1, "#111", 4, 3); px(g, 10, 1, "#111", 4, 3); if (k === 1) { px(g, 1, 2, "#888", 2, 1); px(g, 11, 2, "#888", 2, 1); } }
    if (k === 2) px(g, 4, 1, "#555", 6, 3);
    if (k === 3) { px(g, 3, 1, col, 8, 3); px(g, 12, 2, "#ffe9a6", 1, 1); }
    if (k === 4) { px(g, 3, 1, "#1b1b1b", 4, 3); px(g, 7, 1, shade(col, 1.2), 3, 3); px(g, 10, 0, "#777", 1, 5); }
    if (k === 5) px(g, 10, 0, "#333", 1, 5);
  });
}

/** parked bicycle facing +x, 13×4, 5 layers */
export function bikeStack(col: string): Stack {
  return stack(13, 4, 5, (g, k) => {
    if (k <= 2) { const ring = k === 1 ? 0 : 1; px(g, ring, 1, "#222", 4 - ring * 2, 2); px(g, 9 + ring, 1, "#222", 4 - ring * 2, 2); }
    if (k === 2) px(g, 3, 1, col, 7, 2);
    if (k === 3) { px(g, 4, 1, col, 6, 2); px(g, 3, 1, "#1b1b1b", 2, 2); }
    if (k === 4) { px(g, 3, 1, "#1b1b1b", 2, 2); px(g, 10, 0, "#666", 1, 4); }
  });
}

/** traffic-light gantry; lights hang over the lanes set in mask */
export function gantryStack(mask: number): Stack {
  const W = 8, H = HALF * 2 + 8, mid = H / 2;
  return stack(W, H, 19, (g, k) => {
    px(g, 2, 0, "#4a4a4a", 4, 3); px(g, 2, H - 3, "#4a4a4a", 4, 3);
    if (k >= 17) px(g, 3, 0, k === 18 ? "#8a8a8a" : "#5a5a5a", 2, H);
    [-1, 0, 1].forEach((ln, j) => {
      if (!((mask >> j) & 1)) return;
      const c0 = mid + ln * LANE;
      if (k >= 9 && k <= 16) {
        px(g, 1, c0 - 7, "#1b1b1b", 6, 14);
        if (k >= 15) { px(g, 2, c0 - 6, "#ff3b30", 4, 3); px(g, 2, c0 - 1, "#ffcc00", 4, 3); px(g, 2, c0 + 4, "#34c759", 4, 3); }
      }
    });
  });
}

export interface Prop {
  x: number;
  y: number;
  a: number;
  set: Stack;
}

export interface Wall {
  x: number;
  y: number;
  red: boolean;
  tall: boolean;
}

export interface Scenery {
  world: HTMLCanvasElement;
  props: Prop[];
  walls: Wall[];
}

/** ground bake, houses, trees, arches and the side walls; identical on every screen (fixed seed) */
export function buildScenery(): Scenery {
  const rnd = makeRng(7);
  const world = canvas(WW, WH);
  const g = world.getContext("2d")!;
  // Mars ground: rust dust with darker patches and craters
  for (let y = 0; y < WH; y += 16) for (let x = 0; x < WW; x += 16) { g.fillStyle = ((x + y) / 16) % 2 ? "#c2552c" : "#b94d26"; g.fillRect(x, y, 16, 16); }
  for (let k = 0; k < 60; k++) {
    const x = rnd() * WW, y = rnd() * WH, r = 6 + rnd() * 22;
    g.fillStyle = "rgba(90,30,10,.28)"; g.beginPath(); g.ellipse(x, y, r, r * 0.85, 0, 0, 7); g.fill();
    g.fillStyle = "rgba(240,150,100,.22)"; g.beginPath(); g.ellipse(x + r * 0.15, y + r * 0.2, r * 0.8, r * 0.65, 0, 0, 7); g.fill();
  }
  for (let k = 0; k < 14000; k++) { g.fillStyle = rnd() < 0.5 ? "#9e3f1d" : "#d9703f"; g.fillRect((rnd() * WW) | 0, (rnd() * WH) | 0, 1, 1 + (rnd() < 0.4 ? 1 : 0)); }
  g.fillStyle = "#4a4247";
  pts.forEach((p) => { g.beginPath(); g.arc(p.x, p.y, HALF, 0, Math.PI * 2); g.fill(); });
  for (let k = 0; k < 9000; k++) { const p = pts[(rnd() * N) | 0], l = (rnd() * 2 - 1) * (HALF - 2); g.fillStyle = rnd() < 0.5 ? "#564c51" : "#3f383c"; g.fillRect((p.x + p.nx * l) | 0, (p.y + p.ny * l) | 0, 1, 1); }
  pts.forEach((p, i) => {
    if (!zoneAt(S[i])) return;
    for (const side of [-1, 1]) for (let l = HALF - 2; l <= HALF + FACE; l += 1) {
      const band = Math.floor((S[i] + l * 0.6) / 8) % 2;
      g.fillStyle = l > HALF + FACE - 2 ? "#0d3c78" : band ? "#5d7fa6" : "#7b9cc4";
      g.fillRect((p.x + p.nx * l * side - 1) | 0, (p.y + p.ny * l * side - 1) | 0, 2, 2);
    }
  });
  pts.forEach((p, i) => {
    if (zoneAt(S[i])) return;
    for (const side of [-1, 1]) { g.fillStyle = "rgba(0,0,0,.25)"; g.fillRect((p.x + p.nx * (HALF + 1) * side - 2) | 0, (p.y + p.ny * (HALF + 1) * side - 1) | 0, 4, 4); }
    if (S[i] > START_S && S[i] < FINISH_S && Math.floor(S[i] / 9) % 2 === 0) { g.fillStyle = "#e8e2c8"; for (const o of [-LANE / 2, LANE / 2]) g.fillRect((p.x + p.nx * o - 0.5) | 0, (p.y + p.ny * o - 0.5) | 0, 2, 2); }
  });
  const band = (s: number, colA: string, colB: string, rows: number) => {
    const p = pts[idxAt(s)];
    for (let r = 0; r < rows; r++) for (let l = -HALF + 1; l < HALF; l += 3) {
      g.fillStyle = (Math.floor((l + HALF) / 3) + r) % 2 ? colA : colB;
      const ox = p.x + p.nx * l + Math.cos(p.a) * (r * 3 - rows * 1.5), oy = p.y + p.ny * l + Math.sin(p.a) * (r * 3 - rows * 1.5);
      g.fillRect(ox | 0, oy | 0, 3, 3);
    }
  };
  band(START_S, "#2e7d32", "#fafafa", 2);
  band(FINISH_S, "#111", "#fafafa", 3);
  // grid boxes behind the start line
  for (let k = 0; k < 21; k++) { const p = posAt(START_S - 14 - Math.floor(k / 3) * 20, ((k % 3) - 1) * LANE); g.fillStyle = "rgba(255,255,255,.55)"; g.fillRect((p.x - 6) | 0, p.y | 0, 12, 1); }

  const props: Prop[] = [];
  const houseSets = ["#e53935", "#ff8f00", "#1e88e5", "#43a047", "#8e24aa"].map(domeStack);
  const treeSets = Array.from({ length: 6 }, () => rockStack(rnd));
  const isHouseOf = new Set<Prop>();
  for (let tries = 0; props.length < 110 && tries < 6000; tries++) {
    const isHouse = rnd() < 0.3, x = 30 + rnd() * (WW - 60), y = 30 + rnd() * (WH - 60);
    if (nearest(x, y).d < HALF + (isHouse ? 32 : 20)) continue;
    if (props.some((p) => Math.hypot(p.x - x, p.y - y) < (isHouse || isHouseOf.has(p) ? 40 : 18))) continue;
    const prop = { x, y, a: isHouse ? (rnd() < 0.5 ? 0 : Math.PI / 2) + (rnd() - 0.5) * 0.3 : rnd() * 6.28, set: isHouse ? houseSets[(rnd() * houseSets.length) | 0] : treeSets[(rnd() * treeSets.length) | 0] };
    if (isHouse) isHouseOf.add(prop);
    props.push(prop);
  }
  const sp = pts[idxAt(START_S)], fp = pts[idxAt(FINISH_S)];
  props.push({ x: sp.x, y: sp.y, a: sp.a, set: archStack("#2e7d32", "#fafafa") }, { x: fp.x, y: fp.y, a: fp.a, set: archStack("#111111", "#fafafa") });

  // 가벽 along both sides + end caps
  const walls: Wall[] = [];
  for (let i = 0; i < N; i += 2) for (const side of [-1, 1]) {
    const p = pts[i], z = zoneAt(S[i]) || tailAt(S[i]), off = z ? HALF + FACE + 2 : HALF + 1;
    walls.push({ x: p.x + p.nx * off * side, y: p.y + p.ny * off * side, red: Math.floor(S[i] / 9) % 2 === 0, tall: !!z });
  }
  for (const i of [0, N - 1]) {
    const p = pts[i];
    for (let l = -HALF; l <= HALF; l += 3) walls.push({ x: p.x + p.nx * l, y: p.y + p.ny * l, red: Math.floor((l + HALF) / 6) % 2 === 0, tall: false });
  }
  return { world, props, walls };
}
