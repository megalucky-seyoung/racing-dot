import { FINISH_S, LANE, START_S, posAt, zoneAt } from "./course";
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

const VEHICLE_SHARE = 0.6;

export interface Gantry {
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
    const lanes = pool.sort(() => rnd() - 0.5).slice(0, z ? 2 : rnd() < 0.7 ? 1 : 2);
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
      gantries.push({ x: p.x, y: p.y, a: p.a, mask });
    }
    rows.push({ s: s0, type, lanes });
    s0 += (type !== last && last ? 34 : 24) + rnd() * 16;
    last = type;
  }
  // a separate stream picks which barricades become parked vehicles, so positions stay as they were
  const pick = makeRng(seed ^ 0x5bd1e995);
  const order = obstacles.map((_, i) => i).sort(() => pick() - 0.5);
  const kinds: ObstacleKind[] = ["car", "moto", "bike"];
  order.slice(0, Math.round(obstacles.length * VEHICLE_SHARE)).forEach((i, n) => {
    obstacles[i].kind = n < kinds.length ? kinds[n] : pick() < 0.5 ? "car" : pick() < 0.5 ? "moto" : "bike";
  });
  return { obstacles, overheads, gantries, rows };
}
