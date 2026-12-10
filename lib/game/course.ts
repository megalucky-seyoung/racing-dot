import { clamp } from "./math";

// One-way course (start ≠ finish), ported from docs/specs/one-round/prototype.html.
export const WW = 1500;
export const WH = 1120;
export const HALF = 30;
export const LANE = 20;
export const STEP = 2.5;
export const FACE = 14;
export const RACE_LEN = 2600;

const CTRL: [number, number][] = [
  [90, 980], [300, 1010], [560, 960], [700, 800], [620, 610], [430, 520], [330, 340], [470, 160],
  [760, 120], [960, 250], [940, 470], [1080, 650], [1300, 700], [1410, 520], [1380, 300],
];

export interface CoursePoint {
  x: number;
  y: number;
  a: number;
  nx: number;
  ny: number;
}

function buildPoints(): CoursePoint[] {
  const dense: { x: number; y: number }[] = [];
  for (let i = 0; i < CTRL.length - 1; i++) {
    const p0 = CTRL[Math.max(0, i - 1)], p1 = CTRL[i], p2 = CTRL[i + 1], p3 = CTRL[Math.min(CTRL.length - 1, i + 2)];
    for (let t = 0; t < 1; t += 0.01) {
      const t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      dense.push({ x: f(p0[0], p1[0], p2[0], p3[0]), y: f(p0[1], p1[1], p2[1], p3[1]) });
    }
  }
  dense.push({ x: CTRL[CTRL.length - 1][0], y: CTRL[CTRL.length - 1][1] });
  const out: { x: number; y: number }[] = [dense[0]];
  let acc = 0;
  for (let i = 1; i < dense.length; i++) {
    acc += Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y);
    if (acc >= STEP) {
      out.push(dense[i]);
      acc = 0;
    }
  }
  out.length = Math.min(out.length, Math.round((150 + RACE_LEN + 150) / STEP) + 1);
  const n = out.length;
  return out.map((p, i) => {
    const nx = out[Math.min(n - 1, i + 1)], q = out[Math.max(0, i - 1)];
    const a = Math.atan2(nx.y - q.y, nx.x - q.x);
    return { x: p.x, y: p.y, a, nx: -Math.sin(a), ny: Math.cos(a) };
  });
}

export const pts = buildPoints();
export const N = pts.length;
export const S = pts.map((_, i) => i * STEP);
export const TOTAL = S[N - 1];
export const START_S = 150;
export const FINISH_S = TOTAL - 150;
export const RACE = FINISH_S - START_S;

// 벽타기 구간: tall walls on both sides; the wall face (HALF..HALF+FACE) is drivable.
export const ZONES: [number, number][] = [[150, 290], [400, 540], [640, 780], [880, 1010], [1100, 1220]]
  .flatMap(([a, b]) => [[a, b], [a + 1300, b + 1300]] as [number, number][])
  .filter(([, b]) => b < 2560)
  .map(([a, b]) => [START_S + a, START_S + b]);

export const zoneAt = (s: number) => ZONES.find(([a, b]) => s >= a && s <= b);
export const tailAt = (s: number) => ZONES.some(([, b]) => s > b && s < b + 45);

export function nearest(x: number, y: number, guess?: number | null) {
  let best = 0, bd = Infinity;
  const a = guess == null ? 0 : Math.max(0, guess - 40), b = guess == null ? N - 1 : Math.min(N - 1, guess + 40);
  for (let i = a; i <= b; i++) {
    const p = pts[i], d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return { i: best, d: Math.sqrt(bd) };
}

export const idxAt = (s: number) => clamp(Math.round(s / STEP), 0, N - 1);
export const posAt = (s: number, lat: number) => {
  const p = pts[idxAt(s)];
  return { x: p.x + p.nx * lat, y: p.y + p.ny * lat, a: p.a };
};
export const latOf = (x: number, y: number, idx: number) => (x - pts[idx].x) * pts[idx].nx + (y - pts[idx].y) * pts[idx].ny;

/** Grid box for the k-th car behind the start line (3 per row). */
export const gridPos = (k: number) => {
  const s = START_S - 14 - Math.floor(k / 3) * 20;
  return { ...posAt(s, ((k % 3) - 1) * LANE), idx: idxAt(s) };
};
