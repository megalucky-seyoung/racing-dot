import type { Hit, Hole } from "./physics";

export type Phase = "countdown" | "race";
export type Role = "racer" | "queue";

export interface RosterEntry {
  id: string;
  name: string;
  /** color index */
  ci: number;
  bot: boolean;
  /** grid box behind the start line */
  slot: number;
}

export interface ResultRow {
  id: string;
  name: string;
  ci: number;
  bot: boolean;
  /** finish time in seconds, null when the car did not finish */
  ft: number | null;
  /** share of the course covered, 0..1 */
  pct: number;
  dmg: number;
}

/** Car pose on the wire. Flags: 1 hovering, 2 boosting, 4 falling into a sinkhole, 8 wall flip, 16 on the wall. */
export interface CarWire {
  id: string;
  x: number;
  y: number;
  a: number;
  v: number;
  z: number;
  hz: number;
  r: number;
  f: number;
  i: number;
  d: number;
  kx: number;
  ky: number;
  /** finish time once the car crossed the finish line */
  ft?: number | null;
}

export const FLAG = { hover: 1, boost: 2, fall: 4, flip: 8, wall: 16 } as const;

export type ServerMsg =
  | { t: "hello"; id: string; name: string; ci: number }
  | {
      t: "round";
      round: number;
      seed: number;
      phase: Phase;
      /** server clock (ms) when this phase started */
      phaseStart: number;
      roster: RosterEntry[];
      results: ResultRow[] | null;
      holes: Hole[];
      firstAt: number | null;
    }
  | { t: "you"; role: Role; queuePos: number; wasQueued: boolean }
  | { t: "snap"; now: number; firstAt: number | null; cars: CarWire[]; hits: { id: string; h: Hit[] }[] }
  | { t: "hole"; hole: Hole }
  | { t: "pong"; c: number; s: number };

export type ClientMsg =
  | { t: "state"; round: number; c: Omit<CarWire, "id">; h: Hit[] }
  | { t: "ping"; c: number };
