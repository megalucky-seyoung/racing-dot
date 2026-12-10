import { HALF, LANE, S, idxAt, latOf, posAt, pts, zoneAt } from "./course";
import { angDiff, clamp } from "./math";
import { OBSTACLE_SIZE, vehiclesAt } from "./obstacles";
import { MAX_SPEED, type Car, type Input, type World } from "./physics";

export interface BotBrain {
  lane: number;
  laneCd: number;
  skill: number;
  wob: number;
  phase: number;
  slowT: number;
  botHover: number;
  /** furthest distance reached and how long since it last grew */
  bestS: number;
  noProg: number;
  /** backing off after getting stuck, then hovering over what blocked us */
  backT: number;
  escapeT: number;
}

export const makeBrain = (rand: () => number, phase: number): BotBrain => ({
  lane: [-LANE, 0, LANE][(rand() * 3) | 0],
  laneCd: 0,
  skill: 0.86 + rand() * 0.12,
  wob: 0,
  phase,
  slowT: 0,
  botHover: 0,
  bestS: 0,
  noProg: 0,
  backT: 0,
  escapeT: 0,
});

export interface Other {
  x: number;
  y: number;
  idx: number;
  v: number;
  flip: number;
}

/** Bot driving from the prototype: pick the cheapest lane ahead, hop hazards, stay low under lights, unstick. */
export function botInput(c: Car, b: BotBrain, dt: number, world: World, others: Other[], rand: () => number): Input {
  if (c.fall > 0) {
    // restart beside the hole instead of driving straight back into it
    if (c.fallHole) {
      const away = [-LANE, 0, LANE].filter((l) => l !== c.fallHole!.lane);
      b.lane = away[(rand() * away.length) | 0];
      b.laneCd = 0.6;
    }
    return { thr: 0, steer: 0, boost: false, jump: false };
  }
  if (c.finished) return { thr: -0.5 * Math.sign(c.v) * (Math.abs(c.v) > 5 ? 1 : 0), steer: 0, boost: false, jump: false };
  const { obstacles, overheads } = world.layout;
  const here = S[c.idx];
  const hazards: { s: number; lane: number; back: number }[] = [
    ...obstacles.map((o) => ({ s: o.s, lane: o.lane, back: 4 })),
    // a vehicle ahead counts where it will be once the bot gets there; one alongside counts its full length
    ...vehiclesAt(world.layout, world.raceT).map((v) => ({ s: v.s, lane: v.lane, back: OBSTACLE_SIZE[v.kind].along + 4 })),
    ...world.holes.map((h) => ({ s: h.s, lane: h.lane, back: 4 })),
  ];
  const Wd = 120 + c.v * 0.45, latNow = latOf(c.x, c.y, c.idx);
  const lanes = [-LANE, 0, LANE].concat(zoneAt(here + 50) ? [-(HALF + 6), HALF + 6] : []);
  const cost = (L: number) => {
    let k = (Math.abs(L - b.lane) / LANE) * 0.12 + (Math.abs(L) > LANE ? 0.25 : 0);
    for (const o of hazards) {
      const ds = o.s - here;
      if (ds > -o.back && ds < Wd && Math.abs(o.lane - L) < (Math.abs(L) > LANE ? 18 : 12)) k += 1 / (1 + ds / 35);
    }
    for (const o of others) {
      if (o.flip > 0) continue;
      const ds = S[o.idx] - here;
      if (ds > 4 && ds < 70 && o.v < c.v + 10 && Math.abs(latOf(o.x, o.y, o.idx) - L) < 12) k += 0.6 / (1 + ds / 30);
    }
    for (const o of overheads) {
      const ds = o.s - here;
      if (ds > -4 && ds < Wd * 0.6 && Math.abs(o.lane - L) < 12) k += 0.15 / (1 + ds / 35);
    }
    return k;
  };
  if ((b.laneCd -= dt) <= 0) {
    const best = lanes.reduce((m, L) => (cost(L) < cost(m) ? L : m), b.lane);
    if (cost(b.lane) - cost(best) > 0.05) {
      b.lane = best;
      b.laneCd = 0.12;
    }
  }
  // a hazard right in front of where the car actually is → hop, unless traffic lights hang there
  const lightsNear = overheads.some((o) => o.s - here > -10 && o.s - here < 80 + c.v * 0.4 && Math.abs(o.lane - latNow) < 13);
  if (!lightsNear && hazards.some((o) => o.s - here > -8 && o.s - here < 30 && Math.abs(o.lane - latNow) < 13)) b.botHover = Math.max(b.botHover, 0.45);
  if (Math.abs(b.lane) > LANE && !zoneAt(here + 40)) b.lane = Math.sign(b.lane) * LANE;
  const look = posAt(here + 34 + c.v * 0.12, b.lane), d = angDiff(c.a, Math.atan2(look.y - c.y, look.x - c.x));
  const steer = clamp(d * 3, -1, 1);
  let thr = Math.abs(d) > 0.7 ? 0.4 : 1;
  const bend = Math.abs(angDiff(pts[c.idx].a, pts[idxAt(here + 90)].a));
  if (c.v > MAX_SPEED * (1.05 - bend * 0.55)) thr = -0.3;
  b.wob += dt;
  thr *= b.skill + Math.sin(b.wob * 1.7 + b.phase) * 0.04;
  const boost = c.boost >= 1 && Math.abs(d) < 0.12 && rand() < 0.03;
  if (rand() < 0.0015) b.botHover = 1 + rand() * 2;
  b.botHover -= dt;
  // unstick: slow, or pressing into something without getting further, for 0.7 s → another lane, back up, hover over
  if (here > b.bestS + 1) {
    b.bestS = here;
    b.noProg = 0;
  } else if (world.racing && world.raceT > 1.5 && b.backT <= 0) b.noProg += dt;
  b.slowT = Math.abs(c.v) < 35 && world.racing && world.raceT > 1.5 ? b.slowT + dt : 0;
  if (b.slowT > 0.7 || b.noProg > 0.7) {
    b.lane = [-LANE, 0, LANE].filter((l) => l !== b.lane)[(rand() * 2) | 0];
    b.laneCd = 0.8;
    b.slowT = 0;
    b.noProg = 0;
    b.backT = 0.25;
    b.escapeT = 1.0;
  }
  if (lightsNear || overheads.some((o) => o.s - here > -8 && o.s - here < 80 + c.v * 0.4 && Math.abs(o.lane - b.lane) < 12)) b.botHover = 0; // stay low under traffic lights
  if (b.backT > 0) {
    // reverse a little to get a run-up, then hover over what blocked us
    b.backT -= dt;
    return { thr: -1, steer: 0, boost: false, jump: false };
  }
  if (b.escapeT > 0) {
    b.escapeT -= dt;
    return { thr: 1, steer, boost: false, jump: !c.spaceLock };
  }
  return { thr, steer, boost, jump: b.botHover > 0 && !c.spaceLock };
}
