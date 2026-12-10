import { FACE, FINISH_S, HALF, LANE, N, S, START_S, idxAt, nearest, posAt, pts, tailAt, zoneAt } from "./course";
import { clamp, lerp, angDiff, type Rng } from "./math";
import { OBSTACLE_SIZE, vehiclesAt, type Layout } from "./obstacles";

// Tuning values from the approved prototype.
export const MAX_SPEED = 147;
export const BOOST_SPEED = MAX_SPEED * 1.42;
export const HOP_ROLL_T = 0.6;
export const FLIP_T = 0.75;
export const HOVER_Z = 13;
export const HOVER_MAX = 5;
export const CAR_R = 7;
export const BOOST_DUR = 1.2;
export const BOOST_CD = 3;
export const OBS_H = 7;
export const OH_LOW = 6;
export const HOLE_WARN = 0.8;
export const FALL_T = 1.1;
/** impact below this is a graze and costs nothing */
export const DAMAGE_MIN_IMPACT = 30;

export interface Hole {
  id: number;
  x: number;
  y: number;
  a: number;
  s: number;
  lane: number;
  /** race time the crack appeared */
  t0: number;
  seed: number;
}

export interface Input {
  thr: number;
  steer: number;
  boost: boolean;
  jump: boolean;
}

export const NO_INPUT: Input = { thr: 0, steer: 0, boost: false, jump: false };

export interface Car {
  x: number;
  y: number;
  a: number;
  v: number;
  z: number;
  vz: number;
  kx: number;
  ky: number;
  idx: number;
  /** effective height used for collisions (hover or wall climb) */
  hz: number;
  boost: number;
  boostT: number;
  boostHeld: boolean;
  boosting: boolean;
  air: number;
  airT: number;
  hovering: boolean;
  spaceLock: boolean;
  bump: number;
  riding: number;
  wallLat: number;
  wallZ: number;
  onWall: boolean;
  flip: number;
  flipFrom: number;
  flipSide: number;
  roll: number;
  hopRoll: number;
  hopDir: number;
  hitCd: number;
  fall: number;
  fallHole: Hole | null;
  dmg: number;
  finished: boolean;
  ft: number;
}

export function makeCar(x: number, y: number, a: number, idx: number): Car {
  return {
    x, y, a, v: 0, z: 0, vz: 0, kx: 0, ky: 0, idx, hz: 0,
    boost: 1, boostT: 0, boostHeld: false, boosting: false,
    air: 1, airT: 0, hovering: false, spaceLock: false,
    bump: 0, riding: 0, wallLat: 0, wallZ: 0, onWall: false,
    flip: 0, flipFrom: 0, flipSide: 1, roll: 0, hopRoll: 0, hopDir: 1,
    hitCd: 0, fall: 0, fallHole: null, dmg: 0, finished: false, ft: 0,
  };
}

/** A dent the owner computed: local sprite coords of the struck point, severity 0..1, and the 견적 amount. */
export interface Hit {
  lx: number;
  ly: number;
  t: number;
  amt: number;
}

export interface World {
  layout: Layout;
  holes: Hole[];
  racing: boolean;
  raceT: number;
}

export interface Hooks {
  rand: Rng;
  onHit?(c: Car, hit: Hit, wx: number, wy: number): void;
  onSpark?(x: number, y: number, z: number): void;
  onLand?(c: Car): void;
  onZone?(c: Car): void;
  onFinish?(c: Car): void;
}

export const repairCost = (impact: number) => {
  const t = clamp((impact - DAMAGE_MIN_IMPACT) / 230, 0, 1);
  return { t, amount: Math.round(lerp(1000000, 7000000, t) / 100000) * 100000 };
};

export function damage(c: Car, wx: number, wy: number, impact: number, world: World, hooks: Hooks) {
  if (c.hitCd > 0 || impact < DAMAGE_MIN_IMPACT || !world.racing) return;
  c.hitCd = 0.35;
  const { t, amount } = repairCost(impact);
  const dx = wx - c.x, dy = wy - c.y;
  const lx = dx * Math.cos(c.a) + dy * Math.sin(c.a), ly = -dx * Math.sin(c.a) + dy * Math.cos(c.a);
  c.dmg += amount;
  hooks.onHit?.(c, { lx, ly, t, amt: amount }, wx, wy);
}

/** One owner-side physics step, ported from the prototype's physics(). */
export function stepCar(c: Car, dt: number, input: Input, world: World, hooks: Hooks) {
  const rnd = hooks.rand;
  c.hitCd -= dt;
  if (c.fall > 0) {
    c.fall -= dt;
    if (c.fall <= 0 && c.fallHole) {
      const h = c.fallHole, p = posAt(h.s - 30, h.lane);
      c.x = p.x; c.y = p.y; c.a = p.a; c.idx = idxAt(h.s - 30); c.v = 0; c.hitCd = 0; c.fallHole = null;
      damage(c, c.x - Math.cos(c.a) * 12, c.y - Math.sin(c.a) * 12, 120, world, hooks);
    }
    return;
  }
  // hover: hold Space up to 5s; the gauge refills on the ground
  if (!input.jump) c.spaceLock = false;
  if (input.jump && !c.spaceLock && c.air > 0.02 && c.airT < HOVER_MAX) {
    if (!c.hovering) {
      c.hopRoll = rnd() < 0.5 ? HOP_ROLL_T : 0;
      c.hopDir = rnd() < 0.5 ? 1 : -1;
    }
    c.hovering = true;
  } else {
    if (c.hovering) c.spaceLock = true;
    c.hovering = false;
  }
  // 50%: the lift-off is a somersault (visual only)
  if (c.hopRoll > 0 && !(c.flip > 0)) {
    c.hopRoll -= dt;
    c.roll = c.hopRoll > 0 ? (1 - c.hopRoll / HOP_ROLL_T) * Math.PI * 2 * c.hopDir : 0;
  }
  if (c.hovering) {
    c.airT += dt;
    c.air = clamp(c.air - dt / HOVER_MAX, 0, 1);
    c.z = lerp(c.z, HOVER_Z, 1 - Math.exp(-7 * dt));
    c.vz = 0;
    if (c.airT >= HOVER_MAX || c.air <= 0) {
      c.hovering = false;
      c.spaceLock = true;
    }
  } else {
    if (c.z > 0) {
      c.vz -= 110 * dt;
      c.z += c.vz * dt;
      if (c.z <= 0) { c.z = 0; c.vz = 0; }
    }
    if (c.z === 0) {
      c.airT = 0;
      c.air = clamp(c.air + dt * 0.3, 0, 1);
    }
  }
  // booster: one shot of BOOST_DUR, usable again BOOST_CD seconds after it ends
  if (input.boost && !c.boostHeld && c.boost >= 1 && c.boostT <= 0) {
    c.boostT = BOOST_DUR;
    c.boost = 0;
  }
  c.boostHeld = input.boost;
  if (c.boostT > 0) {
    c.boostT -= dt;
    c.boosting = true;
  } else {
    c.boosting = false;
    c.boost = clamp(c.boost + dt / BOOST_CD, 0, 1);
  }
  const top = (c.boosting ? BOOST_SPEED : MAX_SPEED) * (c.bump > 0 ? 0.55 : 1) * (c.onWall ? 1.1 : 1);
  if (c.boosting) c.v += 420 * dt;
  else if (input.thr > 0) c.v += 210 * input.thr * dt;
  else if (input.thr < 0) c.v += 260 * input.thr * dt;
  else c.v -= 60 * dt * Math.sign(c.v);
  if (c.v > top) c.v = lerp(c.v, top, 1 - Math.exp(-4 * dt));
  c.v = clamp(c.v, -50, BOOST_SPEED + 10);
  c.bump -= dt;
  c.a += input.steer * 3.1 * clamp(Math.abs(c.v) / 90, 0, 1) * Math.sign(c.v || 1) * dt * (c.z > 0.5 ? 0.8 : 1);
  c.x += (Math.cos(c.a) * c.v + c.kx) * dt;
  c.y += (Math.sin(c.a) * c.v + c.ky) * dt;
  const kd = Math.exp(-5 * dt);
  c.kx *= kd;
  c.ky *= kd;
  // 가벽 (sides + end caps) — blocks on the ground and in the air
  const near = nearest(c.x, c.y, c.idx), p = pts[near.i];
  const lat = (c.x - p.x) * p.nx + (c.y - p.y) * p.ny, inZone = !!zoneAt(S[near.i]), inTail = tailAt(S[near.i]);
  const lim = inZone ? HALF + FACE - 1 : HALF - 4;
  if (inZone) hooks.onZone?.(c);
  if (c.flip > 0) {
    c.flip -= dt;
    const u = clamp(1 - c.flip / FLIP_T, 0, 1), lt = lerp(c.flipFrom, c.flipSide * LANE, u);
    c.x += p.nx * (lt - lat); c.y += p.ny * (lt - lat); c.a = p.a; c.wallZ = 0;
    c.z = Math.sin(Math.PI * u) * 24; c.vz = 0; c.roll = u * Math.PI * 2 * -c.flipSide;
    if (c.flip <= 0) {
      c.flip = 0; c.roll = 0; c.z = 0;
      hooks.onLand?.(c);
    }
    c.onWall = false;
    c.riding = 0;
  } else if (inZone && (c.riding || Math.abs(lat) > HALF - 4)) {
    // wall ride: touch the face to stick, steer into it to climb, reach the top → barrel-roll back onto the track
    if (!c.riding) {
      c.riding = Math.sign(lat) || 1;
      c.wallLat = Math.max(Math.abs(lat), HALF - 3);
    }
    c.wallLat = clamp(c.wallLat + input.steer * c.riding * 34 * dt, 0, HALF + FACE);
    if (c.wallLat < HALF - 6) c.riding = 0;
    else if (c.wallLat >= HALF + FACE - 3 && c.v > 50) {
      c.flip = FLIP_T; c.flipFrom = c.riding * c.wallLat; c.flipSide = c.riding; c.riding = 0; c.hovering = false;
    } else {
      const tgt = c.riding * clamp(c.wallLat, HALF - 4, HALF + FACE - 3);
      c.x += p.nx * (tgt - lat); c.y += p.ny * (tgt - lat);
      c.a += angDiff(c.a, p.a) * Math.min(1, 8 * dt);
    }
    c.onWall = !!c.riding;
    c.wallZ = c.onWall ? clamp((c.wallLat - (HALF - 4)) * 0.9, 0, 14) : 0;
  } else if (inTail && Math.abs(lat) > HALF - 4) {
    c.riding = 0; c.onWall = false;
    const sg = Math.sign(lat), over = Math.abs(lat) - (HALF - 4);
    c.x -= p.nx * sg * over * Math.min(1, 7 * dt);
    c.y -= p.ny * sg * over * Math.min(1, 7 * dt);
    c.wallZ = over * 0.9;
  } else {
    c.riding = 0; c.onWall = false;
    c.wallZ = Math.max(0, c.wallZ - 60 * dt);
  }
  if (Math.abs(lat) > lim && !(inTail && Math.abs(lat) < HALF + FACE)) {
    const sg = Math.sign(lat), over = Math.abs(lat) - lim;
    c.x -= p.nx * over * sg; c.y -= p.ny * over * sg;
    const vn = ((Math.cos(c.a) * c.v + c.kx) * p.nx + (Math.sin(c.a) * c.v + c.ky) * p.ny) * sg;
    if (vn > 0) {
      c.kx -= p.nx * sg * vn * 1.4; c.ky -= p.ny * sg * vn * 1.4; c.v *= 0.82;
      if (vn > 40) { c.bump = 0.25; hooks.onSpark?.(c.x + p.nx * sg * 5, c.y + p.ny * sg * 5, c.z); }
      if (vn > 70) damage(c, c.x + p.nx * sg * 6, c.y + p.ny * sg * 6, vn, world, hooks);
    }
    const da = angDiff(c.a, p.a);
    if (Math.abs(da) < Math.PI / 2) c.a += da * 0.15;
  }
  for (const end of [0, N - 1]) {
    if (Math.abs(near.i - end) > 30) continue;
    const q = pts[end], along = (c.x - q.x) * Math.cos(q.a) + (c.y - q.y) * Math.sin(q.a), lim2 = end ? -5 : 5;
    if (end ? along > lim2 : along < lim2) {
      c.x -= Math.cos(q.a) * (along - lim2); c.y -= Math.sin(q.a) * (along - lim2);
      c.v *= -0.2; c.kx = c.ky = 0;
    }
  }
  c.hz = Math.max(c.z, c.wallZ);
  // 방해물 — hit only when low enough
  if (c.hz < OBS_H + 1) for (const o of [...world.layout.obstacles, ...vehiclesAt(world.layout, world.raceT)]) {
    const dx = c.x - o.x, dy = c.y - o.y;
    if (dx * dx + dy * dy > 400) continue;
    const along = dx * Math.cos(o.a) + dy * Math.sin(o.a), across = -dx * Math.sin(o.a) + dy * Math.cos(o.a);
    const box = OBSTACLE_SIZE[o.kind ?? "barricade"];
    if (Math.abs(along) < box.along && Math.abs(across) < box.across) {
      // push out along whichever axis needs the shorter move
      const pa = box.along - Math.abs(along), pc = box.across - Math.abs(across), side = pc < pa;
      const sg = Math.sign(side ? across : along) || -1, ux = side ? -Math.sin(o.a) : Math.cos(o.a), uy = side ? Math.cos(o.a) : Math.sin(o.a);
      c.x += ux * sg * (side ? pc : pa); c.y += uy * sg * (side ? pc : pa);
      if (c.bump <= 0) {
        damage(c, o.x, o.y, Math.abs(c.v), world, hooks);
        c.v *= 0.3; c.kx += ux * sg * 60; c.ky += uy * sg * 60; c.bump = 0.6;
        hooks.onSpark?.(o.x, o.y, OBS_H);
      }
    }
  }
  if (c.hz > OH_LOW && !(c.flip > 0)) for (const o of world.layout.overheads) {
    const dx = c.x - o.x, dy = c.y - o.y;
    if (dx * dx + dy * dy > 400) continue;
    const along = dx * Math.cos(o.a) + dy * Math.sin(o.a), across = -dx * Math.sin(o.a) + dy * Math.cos(o.a);
    if (Math.abs(along) < 8 && Math.abs(across) < 11) {
      const sg = Math.sign(along) || -1;
      c.x += Math.cos(o.a) * sg * (8 - Math.abs(along)); c.y += Math.sin(o.a) * sg * (8 - Math.abs(along));
      if (c.bump <= 0) {
        damage(c, o.x, o.y, Math.abs(c.v), world, hooks);
        c.v *= 0.3; c.bump = 0.6;
        hooks.onSpark?.(o.x, o.y, 12);
      }
      c.hovering = false; c.spaceLock = true; c.vz = -30;
    }
  }
  if (c.hz < 2) for (const h of world.holes) {
    if (world.raceT - h.t0 > HOLE_WARN && (c.x - h.x) ** 2 + (c.y - h.y) ** 2 < 64) {
      c.fall = FALL_T; c.fallHole = h; c.v = 0; c.kx = c.ky = 0; c.x = h.x; c.y = h.y; c.boostT = 0;
      break;
    }
  }
  c.idx = nearest(c.x, c.y, c.idx).i;
  if (!c.finished && world.racing && S[c.idx] >= FINISH_S) {
    c.finished = true;
    c.ft = world.raceT;
    hooks.onFinish?.(c);
  }
}

/** Minimal pose another car exposes for collisions. */
export interface Body {
  x: number;
  y: number;
  a: number;
  v: number;
  kx: number;
  ky: number;
  z: number;
  hz: number;
  flip: number;
  fall: number;
}

/**
 * Car–car contact, on the ground and in the air when heights overlap.
 * Each side's response is applied only when that side is owned here (`ownA`/`ownB`):
 * the owner's browser computes its own car, the server computes its bots.
 */
export function collidePair(
  a: Body & Partial<Car>, b: Body & Partial<Car>, ownA: boolean, ownB: boolean, world: World, hooks: Hooks,
) {
  if (a.fall > 0 || b.fall > 0 || a.flip > 0 || b.flip > 0 || Math.abs(a.hz - b.hz) > 7) return;
  const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy, R = CAR_R * 2;
  if (d2 >= R * R || d2 === 0) return;
  const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, push = (R - d) / 2;
  if (ownA) { a.x -= nx * push; a.y -= ny * push; }
  if (ownB) { b.x += nx * push; b.y += ny * push; }
  const rel = ((Math.cos(a.a) * a.v + a.kx) - (Math.cos(b.a) * b.v + b.kx)) * nx + ((Math.sin(a.a) * a.v + a.ky) - (Math.sin(b.a) * b.v + b.ky)) * ny;
  if (rel <= 0) return;
  const j2 = rel * 0.9;
  if (ownA) { a.kx -= nx * j2; a.ky -= ny * j2; a.v *= 0.93; }
  if (ownB) { b.kx += nx * j2; b.ky += ny * j2; b.v *= 0.97; }
  if (rel > 35) hooks.onSpark?.((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  if (rel > 80) {
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (ownA) damage(a as Car, mx, my, rel, world, hooks);
    if (ownB) damage(b as Car, mx, my, rel, world, hooks);
  }
}

export const progressOf = (idx: number) => S[idx] - START_S;
