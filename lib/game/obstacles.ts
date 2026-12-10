import { FINISH_S, LANE, N, S, START_S, posAt, zoneAt } from "./course";
import { clamp, makeRng } from "./math";

export type ObstacleKind = "barricade" | "car" | "moto" | "bike";

export interface Obstacle {
  x: number;
  y: number;
  a: number;
  s: number;
  lane: number;
  /** ground obstacles only; traffic lights leave it unset */
  kind?: ObstacleKind;
}

/** half extents of the hit box: along the course and across it */
export const OBSTACLE_SIZE: Record<ObstacleKind, { along: number; across: number }> = {
  barricade: { along: 8.5, across: 12 },
  car: { along: 12, across: 8 },
  moto: { along: 9.5, across: 5.5 },
  bike: { along: 9, across: 5 },
};

/** share of ground obstacles that become vehicles, and of vehicles that are cars */
export const VEHICLE_SHARE = 0.75;
const CAR_SHARE = 0.85;
/** share of traffic-light rows kept */
const LIGHTS_KEPT = 0.5;
/** every vehicle in a lane drives at that lane's speed, so they never run into each other */
const LANE_SPEED: Record<number, number> = { [-LANE]: 40, 0: 60, [LANE]: 80 };
const SPAWN_S = 14;
const DESPAWN_S = Math.min(FINISH_S + 60, S[N - 1] - 12);
const HOP = 14;
const STREAM_END = 45;

export type VehicleKind = Exclude<ObstacleKind, "barricade">;

/** an ordinary vehicle driving forward in its lane: at course distance s0 when the race clock reads t0 */
export interface Traffic {
  id: number;
  kind: VehicleKind;
  lane: number;
  s0: number;
  t0: number;
  v: number;
}

export interface Vehicle extends Obstacle {
  id: number;
  kind: VehicleKind;
  /** height while hopping over a barricade in its lane */
  z: number;
}

export interface Gantry {
  s: number;
  x: number;
  y: number;
  a: number;
  /** bit j set → lights hang over lane (j - 1) */
  mask: number;
}

export interface Layout {
  /** 땅 바리케이드 — hit on the ground, passed over while hovering */
  obstacles: Obstacle[];
  /** 공중 신호등 — hit only while airborne */
  overheads: Obstacle[];
  gantries: Gantry[];
  /** s of every row, for tests and bots */
  rows: { s: number; type: "g" | "o"; lanes: number[] }[];
  /** 일반 자동차·오토바이·자전거 — they drive forward and keep coming from the back of the course */
  traffic: Traffic[];
}

/** Lays out barricade rows and traffic-light gantries for one round from the server's seed. */
export function buildLayout(seed: number): Layout {
  const rnd = makeRng(seed);
  const obstacles: Obstacle[] = [], overheads: Obstacle[] = [], gantries: Gantry[] = [], rows: Layout["rows"] = [];
  let s0 = START_S + 80, last = "", safe = 0; // safe: a ground lane kept open, shifting one lane at a time
  while (s0 < FINISH_S - 50) {
    const z = zoneAt(s0);
    const type: "g" | "o" = z ? (rnd() < 0.8 ? "g" : "o") : last === "g" ? (rnd() < 0.55 ? "o" : "g") : rnd() < 0.7 ? "g" : "o";
    if (type === "g" && rnd() < 0.3) safe = clamp(safe + (rnd() < 0.5 ? -1 : 1), -1, 1);
    const pool = type === "g" ? [-1, 0, 1].filter((l) => l !== safe) : [-1, 0, 1];
    const lanes = pool.sort(() => rnd() - 0.5).slice(0, z ? (rnd() < 0.5 ? 1 : 2) : rnd() < 0.85 ? 1 : 2);
    if (type === "g") {
      for (const ln of lanes) {
        const p = posAt(s0, ln * LANE);
        obstacles.push({ x: p.x, y: p.y, a: p.a, s: s0, lane: ln * LANE, kind: "barricade" });
      }
    } else {
      let mask = 0;
      for (const ln of lanes) {
        mask |= 1 << (ln + 1);
        const p = posAt(s0, ln * LANE);
        overheads.push({ x: p.x, y: p.y, a: p.a, s: s0, lane: ln * LANE });
      }
      const p = posAt(s0, 0);
      gantries.push({ s: s0, x: p.x, y: p.y, a: p.a, mask });
    }
    rows.push({ s: s0, type, lanes });
    s0 += (type !== last && last ? 60 : 50) + rnd() * 30;
    last = type;
  }
  // a separate stream picks which barricades become vehicles, so the layout itself stays as it was
  const pick = makeRng(seed ^ 0x5bd1e995);
  const kindOf = (n: number): VehicleKind => (n < 3 ? (["car", "moto", "bike"] as const)[n] : pick() < CAR_SHARE ? "car" : pick() < 0.5 ? "moto" : "bike");
  const order = obstacles.map((_, i) => i).sort(() => pick() - 0.5);
  const chosen = new Set(order.slice(0, Math.round(obstacles.length * VEHICLE_SHARE)));
  const traffic: Traffic[] = [];
  [...chosen].sort((a, b) => a - b).forEach((i, n) => {
    const o = obstacles[i];
    traffic.push({ id: traffic.length + 1, kind: kindOf(n), lane: o.lane, s0: o.s, t0: 0, v: LANE_SPEED[o.lane] });
  });
  // more keep arriving from behind the grid for the whole race
  const lastIn: Record<number, number> = {};
  for (let t = 1.5; t < STREAM_END; t += 2.2 + pick() * 1.8) {
    const lane = [-LANE, 0, LANE][(pick() * 3) | 0], v = LANE_SPEED[lane];
    if (lastIn[lane] != null && (t - lastIn[lane]) * v < 70) continue;
    lastIn[lane] = t;
    traffic.push({ id: traffic.length + 1, kind: kindOf(3), lane, s0: SPAWN_S, t0: t, v });
  }
  // only half of the traffic-light rows stay
  const lightRows = rows.filter((r) => r.type === "o").sort(() => pick() - 0.5);
  const gone = new Set(lightRows.slice(0, lightRows.length - Math.round(lightRows.length * LIGHTS_KEPT)).map((r) => r.s));
  return {
    obstacles: obstacles.filter((_, i) => !chosen.has(i)),
    overheads: overheads.filter((o) => !gone.has(o.s)),
    gantries: gantries.filter((g) => !gone.has(g.s)),
    rows: rows.filter((r) => !gone.has(r.s)),
    traffic,
  };
}

/** where every vehicle is at race time t; identical on every screen and on the server */
export function vehiclesAt(layout: Layout, t: number): Vehicle[] {
  const out: Vehicle[] = [], now = Math.max(0, t);
  for (const v of layout.traffic) {
    if (now < v.t0) continue;
    const s = v.s0 + v.v * (now - v.t0);
    if (s > DESPAWN_S) continue;
    let z = 0;
    for (const b of layout.obstacles) {
      const d = Math.abs(b.s - s);
      if (b.lane === v.lane && d < HOP) z = Math.max(z, 11 * (1 - (d / HOP) ** 2));
    }
    const p = posAt(s, v.lane);
    out.push({ x: p.x, y: p.y, a: p.a, s, lane: v.lane, kind: v.kind, id: v.id, z });
  }
  return out;
}
