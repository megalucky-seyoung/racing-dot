import { botInput, makeBrain, type BotBrain } from "./bot";
import { FINISH_S, LANE, N, S, START_S, gridPos, posAt } from "./course";
import { buildLayout, type Layout } from "./obstacles";
import { collidePair, makeCar, stepCar, type Car, type Hit, type Hole, type World } from "./physics";
import type { CarWire, ClientMsg, Phase, ResultRow, RosterEntry, ServerMsg } from "./protocol";
import { BOT_NAMES, CAP, GRACE, INTER, MAX_RACERS, NAME_STEMS, SOLO_FIELD, byArrival, pctOf } from "./rules";

export interface RoomIO {
  send(id: string, msg: ServerMsg): void;
  broadcast(msg: ServerMsg): void;
}

export interface RoomOptions {
  now(): number;
  rand(): number;
}

interface Member {
  id: string;
  name: string;
  ci: number;
  /** waited in the queue during the previous race */
  wasQueued: boolean;
}

interface Racer extends RosterEntry {
  /** latest pose: reported by the owner for humans, simulated here for bots */
  car: Car;
  brain?: BotBrain;
  hits: Hit[];
}

const BOT_DT = 1 / 30;
const SNAP_MS = 66;
const IDLE_SNAP_MS = 500;
const MAX_HOLES = 14;

/** 공용 방: decides the round flow, the queue, bots, finishes and both rankings. */
export class Room {
  /** everyone connected, in arrival order — the order is the queue order */
  private members: Member[] = [];
  private racers = new Map<string, Racer>();
  private phase: Phase = "countdown";
  private phaseStart = 0;
  private round = 0;
  private seed = 1;
  private layout: Layout = buildLayout(1);
  private holes: Hole[] = [];
  private holeId = 0;
  private holeT = 1.5;
  private firstAt: number | null = null;
  private results: ResultRow[] | null = null;
  private colorSeq = 0;
  private botAcc = 0;
  private lastBot = 0;
  private lastSnap = 0;
  private youSent = new Map<string, string>();

  constructor(private io: RoomIO, private opts: RoomOptions) {}

  get empty() {
    return this.members.length === 0;
  }

  join(id: string) {
    const r = this.opts.rand;
    const member: Member = { id, name: `${NAME_STEMS[(r() * NAME_STEMS.length) | 0]}${10 + ((r() * 90) | 0)}`, ci: this.colorSeq++ % 20, wasQueued: false };
    this.members.push(member);
    this.io.send(id, { t: "hello", id, name: member.name, ci: member.ci });
    if (this.members.length === 1) {
      this.results = null;
      this.startCountdown();
      return;
    }
    if (this.phase === "countdown") {
      this.seatHumans();
      this.fillBots();
      this.broadcastRound();
    } else {
      this.sendRound(id);
    }
    this.sendRoles();
  }

  leave(id: string) {
    this.members = this.members.filter((m) => m.id !== id);
    this.youSent.delete(id);
    if (this.empty) {
      this.racers.clear();
      return;
    }
    if (!this.racers.delete(id)) {
      this.sendRoles();
      return;
    }
    if (this.phase === "countdown") {
      this.seatHumans();
      this.fillBots();
    }
    this.broadcastRound();
    this.sendRoles();
    if (this.phase === "race" && this.racers.size === 0) this.endRace();
  }

  message(id: string, msg: ClientMsg) {
    if (msg.t === "ping") {
      this.io.send(id, { t: "pong", c: msg.c, s: this.opts.now() });
      return;
    }
    const racer = this.racers.get(id);
    if (!racer || racer.bot || msg.round !== this.round) return;
    const c = racer.car, w = msg.c;
    if (!validWire(w)) return;
    Object.assign(c, { x: w.x, y: w.y, a: w.a, v: w.v, z: w.z, hz: w.hz, roll: w.r, idx: w.i, dmg: w.d, kx: w.kx, ky: w.ky });
    c.flip = w.f & 8 ? 1 : 0;
    c.fall = w.f & 4 ? 1 : 0;
    c.hovering = !!(w.f & 1);
    c.boosting = !!(w.f & 2);
    const hits = msg.h.slice(0, 8).filter((h) => h && [h.lx, h.ly, h.t, h.amt].every(Number.isFinite));
    if (hits.length) racer.hits.push(...hits);
    if (this.phase === "race" && !c.finished && w.ft != null && S[w.i] >= FINISH_S) {
      this.finish(c, Math.min(Math.max(0, w.ft), this.raceT()));
    }
  }

  tick() {
    if (this.empty) return;
    const now = this.opts.now();
    const elapsed = (now - this.phaseStart) / 1000;
    if (this.phase === "countdown") {
      if (elapsed >= INTER) this.startRace();
    } else {
      this.stepRace(now);
      const t = this.raceT();
      if ((this.firstAt != null && t >= this.firstAt + GRACE) || t >= CAP) {
        this.endRace();
        return;
      }
    }
    if (now - this.lastSnap >= (this.phase === "race" ? SNAP_MS : IDLE_SNAP_MS)) {
      this.lastSnap = now;
      this.broadcastSnap(now);
    }
  }

  // ── round flow ──

  private raceT() {
    return (this.opts.now() - this.phaseStart) / 1000;
  }

  private startCountdown() {
    this.phase = "countdown";
    this.phaseStart = this.opts.now();
    this.round += 1;
    this.seed = 1 + ((this.opts.rand() * 2147483000) | 0);
    this.layout = buildLayout(this.seed);
    this.holes = [];
    this.firstAt = null;
    // humans who raced keep their seat; the queue fills the free seats from the front
    const keep = new Set([...this.racers.values()].filter((r) => !r.bot).map((r) => r.id));
    this.racers.clear();
    const seated = this.members.filter((m) => keep.has(m.id)).concat(this.members.filter((m) => !keep.has(m.id)));
    for (const m of this.members) m.wasQueued = !keep.has(m.id) && this.round > 1;
    for (const m of seated.slice(0, MAX_RACERS)) this.addRacer(m.id, m.name, m.ci, false);
    this.fillBots();
    this.shuffleGrid();
    this.broadcastRound();
    this.sendRoles();
  }

  private startRace() {
    this.phase = "race";
    this.phaseStart = this.opts.now();
    this.holeT = 1.5;
    this.botAcc = 0;
    this.lastBot = this.phaseStart;
    for (const m of this.members) m.wasQueued = false;
    this.broadcastRound();
  }

  private endRace() {
    this.results = byArrival(
      [...this.racers.values()].map((r) => ({
        id: r.id, name: r.name, ci: r.ci, bot: r.bot,
        ft: r.car.finished ? r.car.ft : null,
        pct: pctOf(r.car.idx),
        dmg: r.car.dmg,
      })),
    );
    this.startCountdown();
  }

  private finish(c: Car, ft: number) {
    c.finished = true;
    c.ft = ft;
    if (this.firstAt == null) this.firstAt = ft;
  }

  // ── seats ──

  private humanCount() {
    let n = 0;
    for (const r of this.racers.values()) if (!r.bot) n++;
    return n;
  }

  private addRacer(id: string, name: string, ci: number, bot: boolean) {
    const used = new Set([...this.racers.values()].map((r) => r.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const g = gridPos(slot);
    const racer: Racer = { id, name, ci, bot, slot, car: makeCar(g.x, g.y, g.a, g.idx), hits: [] };
    if (bot) racer.brain = makeBrain(this.opts.rand, ci);
    this.racers.set(id, racer);
  }

  private seatHumans() {
    for (const m of this.members) {
      if (this.humanCount() >= MAX_RACERS) break;
      if (!this.racers.has(m.id)) this.addRacer(m.id, m.name, m.ci, false);
    }
  }

  /** bots fill every empty seat so each round starts with SOLO_FIELD cars */
  private fillBots() {
    const humans = [...this.racers.values()].filter((r) => !r.bot);
    for (const r of [...this.racers.values()]) if (r.bot) this.racers.delete(r.id);
    if (humans.length === 0) return;
    const used = new Set(humans.map((h) => h.ci));
    let ci = 0;
    for (let k = 0; k < SOLO_FIELD - humans.length; k++) {
      while (used.has(ci % 20)) ci++;
      used.add(ci % 20);
      this.addRacer(`bot-${k}`, BOT_NAMES[k], ci % 20, true);
    }
  }

  private shuffleGrid() {
    const list = [...this.racers.values()];
    const slots = list.map((_, i) => i).sort(() => this.opts.rand() - 0.5);
    list.forEach((r, i) => {
      r.slot = slots[i];
      const g = gridPos(r.slot);
      r.car = makeCar(g.x, g.y, g.a, g.idx);
    });
  }

  // ── race simulation: bots and sinkholes ──

  private world(t: number): World {
    return { layout: this.layout, holes: this.holes, racing: true, raceT: t };
  }

  private stepRace(now: number) {
    this.botAcc += (now - this.lastBot) / 1000;
    this.lastBot = now;
    const bots = [...this.racers.values()].filter((r) => r.bot);
    const all = [...this.racers.values()];
    let t = this.raceT() - this.botAcc;
    while (this.botAcc >= BOT_DT) {
      this.botAcc -= BOT_DT;
      t += BOT_DT;
      const world = this.world(t);
      this.stepHoles(BOT_DT, t);
      for (const b of bots) {
        const others = all.filter((o) => o !== b).map((o) => o.car);
        const hooks = { rand: this.opts.rand, onHit: (_c: Car, hit: Hit) => b.hits.push(hit), onFinish: (c: Car) => this.finish(c, c.ft) };
        stepCar(b.car, BOT_DT, botInput(b.car, b.brain!, BOT_DT, world, others, this.opts.rand), world, hooks);
      }
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          const a = all[i], b = all[j];
          if (!a.bot && !b.bot) continue;
          const hooks = { rand: this.opts.rand, onHit: (c: Car, hit: Hit) => (c === a.car ? a : b).hits.push(hit) };
          collidePair(a.car, b.car, a.bot, b.bot, world, hooks);
        }
      }
    }
  }

  /** 싱크홀: opens suddenly ahead of a random racer that has not finished */
  private stepHoles(dt: number, t: number) {
    if ((this.holeT -= dt) > 0) return;
    const r = this.opts.rand;
    this.holeT = 1.0 + r() * 1.4;
    if (this.holes.length >= MAX_HOLES) return;
    const live = [...this.racers.values()].filter((x) => !x.car.finished);
    if (!live.length) return;
    const c = live[(r() * live.length) | 0].car;
    const s0 = S[c.idx] + 100 + r() * 80;
    if (s0 < START_S + 60 || s0 > FINISH_S - 40) return;
    const lane = [-LANE, 0, LANE][(r() * 3) | 0];
    // never next to a barricade row: the hole could seal the row's only open lane
    if (this.layout.obstacles.some((o) => Math.abs(o.s - s0) < 30) || this.holes.some((h) => Math.abs(h.s - s0) < 30)) return;
    const p = posAt(s0, lane);
    const hole: Hole = { id: ++this.holeId, x: p.x, y: p.y, a: p.a, s: s0, lane, t0: t, seed: (r() * 1000) | 0 };
    this.holes.push(hole);
    this.io.broadcast({ t: "hole", hole });
  }

  // ── messages ──

  private roster(): RosterEntry[] {
    return [...this.racers.values()].map(({ id, name, ci, bot, slot }) => ({ id, name, ci, bot, slot }));
  }

  private roundMsg(): ServerMsg {
    return {
      t: "round", round: this.round, seed: this.seed, phase: this.phase, phaseStart: this.phaseStart,
      roster: this.roster(), results: this.results, holes: this.holes, firstAt: this.firstAt,
    };
  }

  private broadcastRound() {
    this.io.broadcast(this.roundMsg());
  }

  private sendRound(id: string) {
    this.io.send(id, this.roundMsg());
  }

  private sendRoles() {
    let pos = 0;
    for (const m of this.members) {
      const racing = this.racers.has(m.id);
      if (!racing) pos++;
      const msg: ServerMsg = { t: "you", role: racing ? "racer" : "queue", queuePos: racing ? 0 : pos, wasQueued: m.wasQueued };
      const key = JSON.stringify(msg);
      if (this.youSent.get(m.id) === key) continue;
      this.youSent.set(m.id, key);
      this.io.send(m.id, msg);
    }
  }

  private broadcastSnap(now: number) {
    const cars: CarWire[] = [];
    const hits: { id: string; h: Hit[] }[] = [];
    for (const r of this.racers.values()) {
      const c = r.car;
      const f = (c.hovering ? 1 : 0) | (c.boosting ? 2 : 0) | (c.fall > 0 ? 4 : 0) | (c.flip > 0 ? 8 : 0) | (c.onWall ? 16 : 0);
      cars.push({
        id: r.id, x: round1(c.x), y: round1(c.y), a: round3(c.a), v: round1(c.v), z: round1(c.z), hz: round1(c.hz), r: round3(c.roll),
        f, i: c.idx, d: c.dmg, kx: round1(c.kx), ky: round1(c.ky), ft: c.finished ? c.ft : null,
      });
      if (r.hits.length) {
        hits.push({ id: r.id, h: r.hits });
        r.hits = [];
      }
    }
    this.io.broadcast({ t: "snap", now, firstAt: this.firstAt, cars, hits });
  }
}

const NUM_FIELDS = ["x", "y", "a", "v", "z", "hz", "r", "f", "d", "kx", "ky"] as const;

/** a pose from a browser is trusted only when every number is finite and its index lies on the course */
function validWire(w: Omit<CarWire, "id">) {
  return NUM_FIELDS.every((k) => Number.isFinite(w[k])) && Number.isInteger(w.i) && w.i >= 0 && w.i < N && (w.ft == null || Number.isFinite(w.ft));
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
