import { FINISH_S, HALF, RACE, START_S, WH, WW, gridPos, idxAt, pts } from "../course";
import { angDiff, clamp, lerp } from "../math";
import { buildLayout, vehiclesAt, type Layout } from "../obstacles";
import {
  BOOST_CD, BOOST_DUR, FALL_T, HOLE_WARN, NO_INPUT, collidePair, makeCar, progressOf, stepCar,
  type Body, type Car, type Hit, type Hole, type Hooks, type Input, type World,
} from "../physics";
import { FLAG, type CarWire, type Phase, type ResultRow, type RosterEntry, type ServerMsg } from "../protocol";
import { COLORS, GRACE, INTER, won } from "../rules";
import { bikeStack, buildScenery, carStack, cloneStack, dent, gantryStack, makeObstacleStack, motoStack, sedanStack, shade, type Scenery, type Stack } from "./sprites";

export interface TowerRow {
  id: string;
  pos: number;
  name: string;
  color: string;
  bot: boolean;
  me: boolean;
  follow: boolean;
  gap: string;
  /** a gap in positions precedes this row */
  sep: boolean;
}

export interface HudModel {
  status: "connecting" | "open" | "lost";
  mode: "racer" | "spectator";
  phase: Phase;
  countdown: number;
  raceT: number;
  closingLeft: number | null;
  total: number;
  tower: TowerRow[] | null;
  me: {
    place: number;
    finished: boolean;
    costPlace: number;
    dmg: number;
    boosting: boolean;
    boostFill: number;
    boostLeft: number;
    hovering: boolean;
    air: number;
  } | null;
  follow: { name: string; costPlace: number; dmg: number } | null;
  queuePos: number;
  results: ResultRow[] | null;
  myId: string | null;
  wasQueued: boolean;
  toast: string | null;
  go: boolean;
  finishFx: { time: number; place: number } | null;
}

interface View {
  entry: RosterEntry;
  snaps: { t: number; w: CarWire }[];
  set: Stack | null;
  x: number;
  y: number;
  a: number;
  v: number;
  z: number;
  hz: number;
  roll: number;
  f: number;
  idx: number;
  dmg: number;
  ft: number | null;
  kx: number;
  ky: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  z: number;
  vz: number;
  life: number;
  max: number;
  delay?: number;
  fw?: string;
  deb?: boolean;
  col?: string;
  spark?: boolean;
}

const INTERP_MS = 150;
const SEND_MS = 100;
const VW = 320;
const GAME_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Control", "Space"];

export interface EngineOptions {
  canvas: HTMLCanvasElement;
  mini: HTMLCanvasElement;
  tags: HTMLDivElement;
  url: string;
  onHud(model: HudModel): void;
}

/** One screen of the 공용 방: talks to the room server, drives my car, draws everyone with the chase camera. */
export class GameEngine {
  private ctx: CanvasRenderingContext2D;
  private mctx: CanvasRenderingContext2D;
  private scenery: Scenery = buildScenery();
  private carSets = COLORS.map(carStack);
  private obsSet = makeObstacleStack();
  private sedanSets = ["#eceff1", "#37474f", "#1565c0", "#9e9e9e"].map(sedanStack);
  private motoSet = motoStack("#d32f2f");
  private bikeSet = bikeStack("#2e7d32");
  private gantrySets = new Map<number, Stack>();
  private layout: Layout = buildLayout(1);
  private seed = -1;
  private holes: Hole[] = [];

  private ws: WebSocket | null = null;
  private status: HudModel["status"] = "connecting";
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private offset = 0;
  private bestRtt = Infinity;
  private pongs: { rtt: number; off: number }[] = [];

  private myId: string | null = null;
  private queuePos = 0;
  private wasQueued = false;
  private round = 0;
  private phase: Phase = "countdown";
  private phaseStart = 0;
  private roster: RosterEntry[] = [];
  private results: ResultRow[] | null = null;
  private firstAt: number | null = null;
  private views = new Map<string, View>();
  private me: Car | null = null;
  private mySet: Stack | null = null;
  private myHits: Hit[] = [];
  private lastSend = 0;
  private followId: string | null = null;

  private parts: Particle[] = [];
  private pops: { id: string; text: string; t: number; big: boolean }[] = [];
  private toast: string | null = null;
  private toastT = 0;
  private wallHint = false;
  private finishFx: { t: number; time: number; place: number } | null = null;
  private keys: Record<string, boolean> = {};
  private cam = { x: 0, y: 0, a: 0 };
  private VH = 180;
  private R = 0;
  private cR = 1;
  private sR = 0;
  private AX = 160;
  private AY = 120;
  private raf = 0;
  private last = 0;
  private hudTick = 0;
  private destroyed = false;
  private miniBase: HTMLCanvasElement | null = null;
  private resizeObs: ResizeObserver;

  constructor(private opts: EngineOptions) {
    this.ctx = opts.canvas.getContext("2d")!;
    this.mctx = opts.mini.getContext("2d")!;
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(opts.canvas);
    this.resize();
    addEventListener("keydown", this.onKeyDown, true);
    addEventListener("keyup", this.onKeyUp, true);
    addEventListener("blur", this.onBlur);
    this.connect();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    removeEventListener("keydown", this.onKeyDown, true);
    removeEventListener("keyup", this.onKeyUp, true);
    removeEventListener("blur", this.onBlur);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close();
  }

  /** snapshot of what this screen believes, for runtime verification in development */
  debugState() {
    const lp = this.localPhase();
    return {
      round: this.round, phase: lp.phase, t: lp.t, wall: Date.now(), myId: this.myId, follow: this.followId,
      me: this.me ? { x: this.me.x, y: this.me.y, idx: this.me.idx, dmg: this.me.dmg, ft: this.me.finished ? this.me.ft : null } : null,
      cars: [...this.views.values()].map((v) => ({ id: v.entry.id, bot: v.entry.bot, x: v.x, y: v.y, idx: v.idx, dmg: v.dmg, ft: v.ft })),
      standings: this.standings().map((r) => r.id),
    };
  }

  /** spectators pick the car to follow */
  follow(id: string) {
    if (!this.me) this.followId = id;
  }

  // ── network ──

  private connect() {
    if (this.destroyed) return;
    this.status = "connecting";
    const ws = new WebSocket(this.opts.url);
    this.ws = ws;
    ws.onopen = () => {
      this.status = "open";
      this.pongs = [];
      this.bestRtt = Infinity;
      this.ping();
      this.pingTimer = setInterval(() => this.ping(), 2000);
    };
    ws.onmessage = (e) => this.onMessage(JSON.parse(e.data as string) as ServerMsg);
    ws.onclose = () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.destroyed) return;
      this.status = "lost";
      this.myId = null;
      this.me = null;
      this.reconnectTimer = setTimeout(() => this.connect(), 1500);
    };
  }

  private ping() {
    this.send({ t: "ping", c: performance.now() });
  }

  private send(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private serverNow() {
    return performance.now() + this.offset;
  }

  private onMessage(msg: ServerMsg) {
    switch (msg.t) {
      case "pong": {
        const now = performance.now(), rtt = now - msg.c;
        this.pongs.push({ rtt, off: msg.s + rtt / 2 - now });
        if (this.pongs.length > 8) this.pongs.shift();
        // the sample with the shortest round trip is the most trustworthy
        const best = this.pongs.reduce((a, b) => (b.rtt < a.rtt ? b : a));
        if (this.bestRtt === Infinity) this.offset = best.off;
        else this.offset = lerp(this.offset, best.off, 0.3);
        this.bestRtt = best.rtt;
        break;
      }
      case "hello":
        this.myId = msg.id;
        break;
      case "you":
        this.queuePos = msg.queuePos;
        this.wasQueued = msg.wasQueued;
        break;
      case "round":
        this.onRound(msg);
        break;
      case "hole":
        if (!this.holes.some((h) => h.id === msg.hole.id)) this.holes.push(msg.hole);
        break;
      case "snap":
        this.onSnap(msg);
        break;
    }
  }

  private onRound(msg: Extract<ServerMsg, { t: "round" }>) {
    const newRound = msg.round !== this.round;
    const wasRace = this.phase === "race";
    if (msg.seed !== this.seed) {
      this.seed = msg.seed;
      this.layout = buildLayout(msg.seed);
    }
    this.round = msg.round;
    this.phase = msg.phase;
    this.phaseStart = msg.phaseStart;
    this.results = msg.results;
    this.firstAt = msg.firstAt;
    this.roster = msg.roster;
    if (newRound) {
      this.holes = msg.holes.slice();
      this.views.clear();
      this.parts = [];
      this.pops = [];
      this.finishFx = null;
      this.wallHint = false;
      this.me = null;
    }
    const ids = new Set(msg.roster.map((e) => e.id));
    for (const id of [...this.views.keys()]) if (!ids.has(id)) this.views.delete(id);
    for (const e of msg.roster) {
      if (e.id === this.myId) continue;
      const v = this.views.get(e.id);
      if (v && v.entry.slot === e.slot) continue;
      const g = gridPos(e.slot);
      this.views.set(e.id, { entry: e, snaps: [], set: v?.set ?? null, x: g.x, y: g.y, a: g.a, v: 0, z: 0, hz: 0, roll: 0, f: 0, idx: g.idx, dmg: 0, ft: null, kx: 0, ky: 0 });
    }
    const mine = msg.roster.find((e) => e.id === this.myId);
    if (mine && (!this.me || (msg.phase === "countdown" && (this.me as Car & { slot?: number }).slot !== mine.slot))) {
      const g = gridPos(mine.slot);
      this.me = Object.assign(makeCar(g.x, g.y, g.a, g.idx), { slot: mine.slot });
      this.mySet = null;
      this.myHits = [];
      this.cam = { x: g.x, y: g.y, a: g.a };
    } else if (!mine) this.me = null;
    if (!this.me && (!this.followId || !ids.has(this.followId))) this.followId = msg.roster[0]?.id ?? null;
    if (msg.phase === "race" && !wasRace && this.me && this.wasQueued) this.say("대기 끝! 이번 판부터 달려요", 2.5);
  }

  private onSnap(msg: Extract<ServerMsg, { t: "snap" }>) {
    if (msg.firstAt != null && this.firstAt == null && this.phase === "race") {
      this.firstAt = msg.firstAt;
      if (!this.me?.finished) this.fireworks(5);
    }
    for (const w of msg.cars) {
      const v = this.views.get(w.id);
      if (!v) continue;
      v.snaps.push({ t: msg.now, w });
      if (v.snaps.length > 30) v.snaps.shift();
    }
    for (const { id, h } of msg.hits) {
      const v = this.views.get(id);
      if (!v) continue;
      for (const hit of h) {
        v.set ??= cloneStack(this.carSets[v.entry.ci % this.carSets.length]);
        dent(v.set, hit.lx, hit.ly, hit.t);
        const wx = v.x + hit.lx * Math.cos(v.a) - hit.ly * Math.sin(v.a), wy = v.y + hit.lx * Math.sin(v.a) + hit.ly * Math.cos(v.a);
        this.debris(v.entry.ci, wx, wy, hit.t, v.a, v.v);
        this.pops.push({ id, text: "견적서 -" + won(hit.amt), t: 1.6, big: false });
      }
    }
  }

  // ── clock ──

  private localPhase(): { phase: Phase; t: number } {
    const el = (this.serverNow() - this.phaseStart) / 1000;
    if (this.phase === "countdown" && el >= INTER) return { phase: "race", t: el - INTER };
    return { phase: this.phase, t: el };
  }

  // ── input ──

  private onKeyDown = (e: KeyboardEvent) => {
    if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName ?? "")) return;
    const k = e.key === " " ? "Space" : e.key;
    if (e.ctrlKey) this.keys.Control = true;
    if (!GAME_KEYS.includes(k)) return;
    e.preventDefault();
    if (!this.me && !this.keys[k] && (k === "ArrowLeft" || k === "ArrowRight")) this.cycleFollow(k === "ArrowRight" ? 1 : -1);
    this.keys[k] = true;
  };

  private onKeyUp = (e: KeyboardEvent) => {
    const k = e.key === " " ? "Space" : e.key;
    this.keys[k] = false;
    if (k === "Control" || !e.ctrlKey) this.keys.Control = false;
  };

  private onBlur = () => {
    for (const k in this.keys) this.keys[k] = false;
  };

  private cycleFollow(dir: number) {
    const ids = this.standings().map((s) => s.id);
    if (!ids.length) return;
    const i = Math.max(0, ids.indexOf(this.followId ?? ""));
    this.followId = ids[(i + dir + ids.length) % ids.length];
  }

  // ── simulation ──

  private say(text: string, t: number) {
    this.toast = text;
    this.toastT = t;
  }

  private world(): World {
    const lp = this.localPhase();
    // before the start the clock counts the countdown; traffic waits at its starting places until GO
    const racing = lp.phase === "race";
    return { layout: this.layout, holes: this.holes, racing, raceT: racing ? lp.t : 0 };
  }

  private hooks(): Hooks {
    return {
      rand: Math.random,
      onHit: (c, hit, wx, wy) => {
        this.mySet ??= cloneStack(this.carSets[this.myCi() % this.carSets.length]);
        dent(this.mySet, hit.lx, hit.ly, hit.t);
        this.debris(this.myCi(), wx, wy, hit.t, c.a, c.v);
        this.pops.push({ id: this.myId!, text: "견적서 -" + won(hit.amt), t: 1.6, big: true });
        this.myHits.push(hit);
      },
      onSpark: (x, y, z) => this.spark(x, y, z),
      onLand: (c) => {
        for (let k = 0; k < 8; k++) { const a = Math.random() * 6.28; this.parts.push({ x: c.x, y: c.y, vx: Math.cos(a) * 40, vy: Math.sin(a) * 40, z: 0, vz: 0, life: 0.4, max: 0.4 }); }
      },
      onZone: () => {
        if (this.wallHint) return;
        this.wallHint = true;
        this.say("벽에 닿으면 벽타기 · 벽 쪽 핸들로 위로 · 꼭대기에서 공중제비", 3);
      },
      onFinish: (c) => {
        const place = this.standings().filter((s) => s.ft != null).length;
        this.finishFx = { t: 3, time: c.ft, place };
        this.fireworks(14);
        this.sendState(true);
      },
    };
  }

  private myCi() {
    return this.roster.find((e) => e.id === this.myId)?.ci ?? 0;
  }

  private stepMe(dt: number) {
    const c = this.me;
    if (!c) return;
    const lp = this.localPhase();
    if (lp.phase !== "race") return;
    const world = this.world();
    let input: Input = NO_INPUT;
    if (c.finished) input = { ...NO_INPUT, thr: -0.5 * Math.sign(c.v) * (Math.abs(c.v) > 5 ? 1 : 0) };
    else if (c.fall <= 0) {
      const k = this.keys;
      input = { thr: k.ArrowUp ? 1 : k.ArrowDown ? -0.6 : 0, steer: (k.ArrowRight ? 1 : 0) - (k.ArrowLeft ? 1 : 0), boost: !!k.Control, jump: !!k.Space };
    }
    const hooks = this.hooks();
    stepCar(c, dt, input, world, hooks);
    if (c.hovering) this.wind(c.x, c.y);
    for (const v of this.views.values()) {
      const body: Body = { x: v.x, y: v.y, a: v.a, v: v.v, kx: v.kx, ky: v.ky, z: v.z, hz: v.hz, flip: v.f & FLAG.flip ? 1 : 0, fall: v.f & FLAG.fall ? 1 : 0 };
      collidePair(c, body, true, false, world, hooks);
    }
    this.sendState(false);
  }

  private sendState(force: boolean) {
    const c = this.me;
    if (!c) return;
    const now = performance.now();
    if (!force && now - this.lastSend < SEND_MS) return;
    this.lastSend = now;
    const f = (c.hovering ? FLAG.hover : 0) | (c.boosting ? FLAG.boost : 0) | (c.fall > 0 ? FLAG.fall : 0) | (c.flip > 0 ? FLAG.flip : 0) | (c.onWall ? FLAG.wall : 0);
    const r = (n: number, k = 10) => Math.round(n * k) / k;
    this.send({
      t: "state",
      round: this.round,
      c: { x: r(c.x), y: r(c.y), a: r(c.a, 1000), v: r(c.v), z: r(c.z), hz: r(c.hz), r: r(c.roll, 1000), f, i: c.idx, d: c.dmg, kx: r(c.kx), ky: r(c.ky), ft: c.finished ? c.ft : null },
      h: this.myHits.splice(0),
    });
  }

  /** place every other car at the server time INTERP_MS ago, between the two snapshots around it */
  private interpolate() {
    const t = this.serverNow() - INTERP_MS;
    for (const v of this.views.values()) {
      const s = v.snaps;
      if (!s.length) continue;
      while (s.length > 2 && s[1].t <= t) s.shift();
      const a = s[0], b = s[1] ?? s[0];
      const u = b.t === a.t ? 1 : clamp((t - a.t) / (b.t - a.t), 0, 1);
      const A = a.w, B = b.w;
      const jump = Math.hypot(B.x - A.x, B.y - A.y) > 60;
      const k = jump ? 1 : u;
      v.x = lerp(A.x, B.x, k);
      v.y = lerp(A.y, B.y, k);
      v.a = A.a + angDiff(A.a, B.a) * k;
      v.z = lerp(A.z, B.z, k);
      v.hz = lerp(A.hz, B.hz, k);
      v.roll = Math.abs(B.r - A.r) > 3 ? B.r : lerp(A.r, B.r, k);
      v.v = lerp(A.v, B.v, k);
      v.kx = B.kx;
      v.ky = B.ky;
      v.f = B.f;
      v.idx = u < 0.5 ? A.i : B.i;
      v.dmg = B.d;
      v.ft = B.ft ?? null;
      if (v.f & FLAG.hover) this.wind(v.x, v.y);
    }
  }

  private stepParticles(dt: number) {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const q = this.parts[i];
      q.life -= dt;
      if (q.delay && q.delay > 0) { q.delay -= dt; continue; }
      q.x += q.vx * dt; q.y += q.vy * dt;
      if (q.fw) { q.z += q.vz * dt; q.vz -= 25 * dt; }
      if (q.deb) {
        q.vz -= 120 * dt; q.z += q.vz * dt;
        if (q.z <= 0) { q.z = 0; q.vz = Math.abs(q.vz) > 8 ? -q.vz * 0.35 : 0; const f = Math.exp(-1.6 * dt); q.vx *= f; q.vy *= f; }
      }
      if (q.life <= 0) this.parts.splice(i, 1);
    }
    for (let i = this.pops.length - 1; i >= 0; i--) if ((this.pops[i].t -= dt) <= 0) this.pops.splice(i, 1);
    if (this.finishFx && (this.finishFx.t -= dt) <= 0) this.finishFx = null;
    if (this.toast && (this.toastT -= dt) <= 0) this.toast = null;
  }

  private wind(x: number, y: number) {
    for (let k = 0; k < 2; k++) { const a = Math.random() * 6.28, sp = 25 + Math.random() * 25; this.parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, z: 0, vz: 0, life: 0.45, max: 0.45 }); }
  }

  private spark(x: number, y: number, z: number) {
    for (let k = 0; k < 6; k++) { const a = Math.random() * 6.28; this.parts.push({ x, y, vx: Math.cos(a) * 50, vy: Math.sin(a) * 50, z: z + 2, vz: 0, life: 0.3, max: 0.3, spark: true }); }
  }

  private debris(ci: number, x: number, y: number, t: number, a: number, v: number) {
    const col = COLORS[ci % COLORS.length], cols = [col, shade(col, 0.55), "#9fd8ff", "#2a2a2a", "#bdbdbd"];
    for (let k = 0, n = 3 + Math.round(t * 10); k < n; k++) {
      const an = Math.random() * 6.28, sp = 30 + Math.random() * 60;
      this.parts.push({ deb: true, x, y, vx: Math.cos(an) * sp + Math.cos(a) * v * 0.3, vy: Math.sin(an) * sp + Math.sin(a) * v * 0.3, z: 4 + Math.random() * 4, vz: 20 + Math.random() * 35, life: 6, max: 6, col: cols[(Math.random() * cols.length) | 0] });
    }
  }

  private fireworks(n: number) {
    const f = pts[idxAt(FINISH_S)], cols = ["#ff5252", "#ffd54a", "#69f0ae", "#40c4ff", "#e040fb", "#ffffff"];
    for (let b = 0; b < n; b++) {
      const side = (Math.random() * 2 - 1) * (HALF + 30), fwd = (Math.random() * 2 - 1) * 60;
      const x = f.x + f.nx * side + Math.cos(f.a) * fwd, y = f.y + f.ny * side + Math.sin(f.a) * fwd, z = 30 + Math.random() * 40;
      const col = cols[(Math.random() * cols.length) | 0], delay = b * 0.12;
      for (let k = 0; k < 22; k++) {
        const a = (k / 22) * 6.28, sp = 30 + Math.random() * 25;
        this.parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6, z, vz: Math.sin(a) * sp * 0.5, life: 1.1 + delay, max: 1.1, delay, fw: col });
      }
    }
  }

  // ── standings ──

  private standings() {
    const rows = this.roster.map((e) => {
      const mine = e.id === this.myId && this.me;
      const v = this.views.get(e.id);
      const idx = mine ? this.me!.idx : v?.idx ?? gridPos(e.slot).idx;
      const ft = mine ? (this.me!.finished ? this.me!.ft : null) : v?.ft ?? null;
      const dmg = mine ? this.me!.dmg : v?.dmg ?? 0;
      return { id: e.id, entry: e, idx, ft, dmg, prog: progressOf(idx) };
    });
    return rows.sort((a, b) => {
      if (a.ft != null && b.ft != null) return a.ft - b.ft;
      if (a.ft != null) return -1;
      if (b.ft != null) return 1;
      return b.prog - a.prog;
    });
  }

  // ── rendering: chase camera that turns with the car ──

  private resize() {
    const r = this.opts.canvas.getBoundingClientRect();
    this.VH = Math.round(VW * (r.height / (r.width || 1))) || 180;
    this.opts.canvas.width = VW;
    this.opts.canvas.height = this.VH;
    this.ctx.imageSmoothingEnabled = false;
  }

  private toS(x: number, y: number): [number, number] {
    const dx = x - this.cam.x, dy = y - this.cam.y;
    return [this.AX + dx * this.cR - dy * this.sR, this.AY + dx * this.sR + dy * this.cR];
  }

  private drawStack(set: Stack, x: number, y: number, a: number, z: number, roll = 0) {
    const ctx = this.ctx, [sx, sy] = this.toS(x, y), w = set[0].width, h = set[0].height;
    if (roll) {
      // barrel roll: every slice rotates about the car's long axis, so the stack swings sideways and turns over
      const n = set.length, mid = (n - 1) / 2, cr = Math.cos(roll), sr = Math.sin(roll), A = a + this.R;
      const ax = -Math.sin(A), ay = Math.cos(A), sc = Math.max(0.22, Math.abs(cr)) * Math.sign(cr || 1);
      const order = [...Array(n).keys()].sort((p, q) => (p - mid) * cr - (q - mid) * cr);
      for (const i of order) {
        const hh = (i - mid) * cr, ll = (i - mid) * sr * 1.5;
        ctx.setTransform(1, 0, 0, 1, Math.round(sx + ax * ll), Math.round(sy - z - mid - hh + ay * ll));
        ctx.rotate(A);
        ctx.scale(1, sc);
        ctx.drawImage(set[i], -w / 2, -h / 2);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return;
    }
    for (let i = 0; i < set.length; i++) {
      ctx.setTransform(1, 0, 0, 1, Math.round(sx), Math.round(sy - i - z));
      ctx.rotate(a + this.R);
      ctx.drawImage(set[i], -w / 2, -h / 2);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  private target(): { id: string; x: number; y: number; a: number } | null {
    if (this.me && this.myId) return { id: this.myId, x: this.me.x, y: this.me.y, a: this.me.a };
    const v = this.followId ? this.views.get(this.followId) : null;
    return v ? { id: v.entry.id, x: v.x, y: v.y, a: v.a } : null;
  }

  private render() {
    const ctx = this.ctx, VH = this.VH, cam = this.cam;
    const tgt = this.target();
    if (tgt) { cam.x = lerp(cam.x, tgt.x, 0.2); cam.y = lerp(cam.y, tgt.y, 0.2); cam.a += angDiff(cam.a, tgt.a) * 0.12; }
    this.R = -cam.a - Math.PI / 2; this.cR = Math.cos(this.R); this.sR = Math.sin(this.R);
    this.AX = VW / 2; this.AY = Math.round(VH * 0.68);
    const { cR, sR, AX, AY } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = "#b94d26"; ctx.fillRect(0, 0, VW, VH);
    ctx.setTransform(cR, sR, -sR, cR, AX - cam.x * cR + cam.y * sR, AY - cam.x * sR - cam.y * cR); ctx.drawImage(this.scenery.world, 0, 0); ctx.setTransform(1, 0, 0, 1, 0, 0);
    const rad = Math.hypot(VW, VH) * 0.75, vis = (x: number, y: number) => Math.abs(x - cam.x) < rad && Math.abs(y - cam.y) < rad;
    const raceT = this.localPhase().phase === "race" ? this.localPhase().t : 0;
    for (const h of this.holes) if (vis(h.x, h.y)) {
      const [sx, sy] = this.toS(h.x, h.y), X = Math.round(sx), Y = Math.round(sy), ht = raceT - h.t0;
      if (ht < 0) continue;
      if (ht < HOLE_WARN) {
        if (((ht * 10) | 0) % 2 === 0) { ctx.fillStyle = "#1b1b1b"; for (let k = 0; k < 14; k++) { const a = (k / 14) * 6.28 + h.seed, r = 2 + ((k * 37) % 7); ctx.fillRect(X + Math.round(Math.cos(a) * r), Y + Math.round(Math.sin(a) * r * 0.8), 1, 1); } }
      } else {
        const r = Math.min(9, 4 + (ht - HOLE_WARN) * 30);
        ctx.fillStyle = "#6d4c41"; ctx.beginPath(); ctx.ellipse(X, Y, r + 1.5, (r + 1.5) * 0.85, 0, 0, 7); ctx.fill();
        ctx.fillStyle = "#120d0a"; ctx.beginPath(); ctx.ellipse(X, Y, r, r * 0.85, 0, 0, 7); ctx.fill();
        ctx.fillStyle = "#2b1d16"; ctx.fillRect(X - Math.round(r * 0.6), Y - Math.round(r * 0.5), Math.round(r * 1.2), 1);
      }
    }
    for (const q of this.parts) if (q.deb && vis(q.x, q.y)) {
      const [sx, sy] = this.toS(q.x, q.y);
      ctx.globalAlpha = Math.min(1, q.life);
      ctx.fillStyle = "rgba(0,0,0,.25)"; ctx.fillRect(Math.round(sx), Math.round(sy), 2, 1);
      ctx.fillStyle = q.col!; const roll = Math.floor((q.x + q.y) / 2) % 2; ctx.fillRect(Math.round(sx), Math.round(sy - q.z), roll ? 2 : 1, roll ? 1 : 2);
      ctx.globalAlpha = 1;
    }
    const objs: { sy: number; draw: () => void }[] = [];
    const push = (x: number, y: number, draw: () => void) => { const [, sy] = this.toS(x, y); if (sy > -40 && sy < VH + 40) objs.push({ sy, draw }); };
    for (const p of this.scenery.props) if (vis(p.x, p.y)) push(p.x, p.y, () => this.drawStack(p.set, p.x, p.y, p.a, 0));
    for (const w of this.scenery.walls) if (vis(w.x, w.y)) push(w.x, w.y, () => {
      const [sx, sy] = this.toS(w.x, w.y), H = w.tall ? 18 : 5;
      for (let k = 0; k < H; k++) {
        ctx.fillStyle = w.tall ? (k === H - 1 ? "#e3f2fd" : (Math.floor(k / 3) + (w.red ? 1 : 0)) % 2 ? "#1e63b8" : "#1a4f94") : k === H - 1 ? (w.red ? "#ff5a52" : "#fff") : w.red ? "#c62828" : "#d9d9d9";
        ctx.fillRect(Math.round(sx) - 2, Math.round(sy) - 2 - k, 4, 4);
      }
    });
    for (const o of this.layout.obstacles) if (vis(o.x, o.y)) push(o.x, o.y, () => this.drawStack(this.obsSet, o.x, o.y, o.a, 0));
    for (const v of vehiclesAt(this.layout, this.world().raceT)) {
      if (!vis(v.x, v.y)) continue;
      const set = v.kind === "car" ? this.sedanSets[v.id % this.sedanSets.length] : v.kind === "moto" ? this.motoSet : this.bikeSet;
      push(v.x, v.y, () => this.drawStack(set, v.x, v.y, v.a, v.z));
    }
    for (const o of this.layout.gantries) if (vis(o.x, o.y)) {
      let set = this.gantrySets.get(o.mask);
      if (!set) { set = gantryStack(o.mask); this.gantrySets.set(o.mask, set); }
      const s2 = set;
      push(o.x, o.y, () => this.drawStack(s2, o.x, o.y, o.a, 0));
    }
    for (const q of this.parts) if (!q.deb && vis(q.x, q.y) && !(q.delay && q.delay > 0)) {
      const [sx, sy] = this.toS(q.x, q.y), t = q.life / q.max;
      if (q.fw) { ctx.fillStyle = t > 0.35 ? q.fw : "rgba(255,255,255,.6)"; ctx.fillRect(Math.round(sx), Math.round(sy - q.z), 2, 2); continue; }
      ctx.fillStyle = q.spark ? (t > 0.5 ? "#fff59d" : "#ffb74d") : t > 0.5 ? "rgba(225,245,255,.9)" : "rgba(180,220,255,.6)";
      ctx.fillRect(Math.round(sx), Math.round(sy - q.z), q.spark ? 1 : 2, 1);
    }
    const labels: { id: string; me: boolean; name: string; x: number; y: number }[] = [];
    const drawCar = (id: string, ci: number, name: string, set: Stack | null, x: number, y: number, a: number, z: number, hz: number, roll: number, f: number, fall: number, isMe: boolean) => {
      if (!vis(x, y)) return;
      push(x, y, () => {
        const [bx, by] = this.toS(x, y), Z = hz || z;
        ctx.fillStyle = "rgba(0,0,0,.28)"; ctx.beginPath(); ctx.ellipse(Math.round(bx), Math.round(by + 1), 10 - Math.min(z, 12) * 0.25, 6 - Math.min(z, 12) * 0.15, 0, 0, Math.PI * 2); ctx.fill();
        if (z > 1) for (let h = 1; h < z; h += 2) {
          const jit = ((h * 7 + ((performance.now() / 40) | 0)) % 5) - 2;
          ctx.fillStyle = h % 4 ? "rgba(200,235,255,.75)" : "rgba(255,255,255,.9)";
          ctx.fillRect(Math.round(bx) + jit - 3, Math.round(by) - h, 1, 1); ctx.fillRect(Math.round(bx) - jit + 3, Math.round(by) - h, 1, 1); ctx.fillRect(Math.round(bx) + (jit >> 1), Math.round(by) - h - 1, 1, 1);
        }
        if (fall > 0) ctx.globalAlpha = fall / FALL_T;
        this.drawStack(set ?? this.carSets[ci % this.carSets.length], x, y, a, fall > 0 ? -(FALL_T - fall) * 10 : Z, roll);
        ctx.globalAlpha = 1;
        if (f & FLAG.boost && this.localPhase().phase === "race") for (let k = 0; k < 3; k++) {
          const [fx, fy] = this.toS(x - Math.cos(a) * (12 + k * 3 + Math.random() * 2), y - Math.sin(a) * (12 + k * 3));
          ctx.fillStyle = k % 2 ? "#ffd54a" : "#ff7043"; ctx.fillRect(Math.round(fx), Math.round(fy - 2 - Z), 2, 2);
        }
        if (isMe || id === tgt?.id) {
          const lx = Math.round(bx), ly = Math.round(by - 14 - Z);
          ctx.fillStyle = "#ffd54a"; ctx.fillRect(lx - 2, ly - 4, 5, 1); ctx.fillRect(lx - 1, ly - 3, 3, 1); ctx.fillRect(lx, ly - 2, 1, 1);
          labels.push({ id, me: isMe, name, x: lx, y: ly - 5 });
        }
      });
    };
    for (const v of this.views.values()) drawCar(v.entry.id, v.entry.ci, v.entry.name, v.set, v.x, v.y, v.a, v.z, v.hz, v.roll, v.f, v.f & FLAG.fall ? FALL_T / 2 : 0, false);
    if (this.me && this.myId) {
      const c = this.me, mine = this.roster.find((e) => e.id === this.myId);
      const f = (c.boosting ? FLAG.boost : 0) | (c.hovering ? FLAG.hover : 0);
      drawCar(this.myId, mine?.ci ?? 0, mine?.name ?? "", this.mySet, c.x, c.y, c.a, c.z, c.hz, c.roll, f, c.fall, true);
    }
    objs.sort((a, b) => a.sy - b.sy).forEach((o) => o.draw());
    this.drawTags(labels);
    this.drawMini(tgt?.id ?? null);
  }

  private posOf(id: string): [number, number] | null {
    if (id === this.myId && this.me) return [this.me.x, this.me.y];
    const v = this.views.get(id);
    return v ? [v.x, v.y] : null;
  }

  private drawTags(labels: { id: string; me: boolean; name: string; x: number; y: number }[]) {
    const VH = this.VH;
    let html = labels.map((l) => `<div class="tag ${l.me ? "me" : ""}" style="left:${(l.x / VW) * 100}%;top:${(l.y / VH) * 100}%">${l.me ? "나" : escapeHtml(l.name)}</div>`).join("");
    for (const p of this.pops) {
      const pos = this.posOf(p.id);
      if (!pos) continue;
      const [x, y] = this.toS(pos[0], pos[1]);
      html += `<div class="pop ${p.big ? "big" : ""}" style="left:${(x / VW) * 100}%;top:${((y - 22 - (1.6 - p.t) * 10) / VH) * 100}%;opacity:${Math.min(1, p.t * 2)}">${p.text}</div>`;
    }
    this.opts.tags.innerHTML = html;
  }

  private drawMini(tgtId: string | null) {
    const mini = this.opts.mini, mctx = this.mctx;
    const Wm = mini.width, Hm = mini.height, sc = Math.min(Wm / WW, Hm / WH) * 0.92, ox = (Wm - WW * sc) / 2, oy = (Hm - WH * sc) / 2;
    if (!this.miniBase) {
      const base = document.createElement("canvas");
      base.width = Wm; base.height = Hm;
      const g = base.getContext("2d")!;
      g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "rgba(255,255,255,.35)"; g.lineWidth = 4; g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(ox + p.x * sc, oy + p.y * sc) : g.moveTo(ox + p.x * sc, oy + p.y * sc)));
      g.stroke();
      const mark = (s: number, col: string) => { const p = pts[idxAt(s)]; g.fillStyle = col; g.fillRect(ox + p.x * sc - 3, oy + p.y * sc - 3, 6, 6); };
      mark(START_S, "#43a047"); mark(FINISH_S, "#fafafa");
      this.miniBase = base;
    }
    mctx.clearRect(0, 0, Wm, Hm);
    mctx.drawImage(this.miniBase, 0, 0);
    for (const e of this.roster) {
      const pos = this.posOf(e.id);
      if (!pos) continue;
      const focus = e.id === tgtId;
      mctx.fillStyle = COLORS[e.ci % COLORS.length];
      mctx.beginPath(); mctx.arc(ox + pos[0] * sc, oy + pos[1] * sc, focus ? 3.5 : 2, 0, 7); mctx.fill();
      if (focus) { mctx.strokeStyle = "#ffd54a"; mctx.lineWidth = 1.5; mctx.stroke(); }
    }
  }

  // ── HUD model ──

  private hud(): HudModel {
    const lp = this.localPhase();
    const st = this.standings();
    const total = this.roster.length;
    const meId = this.me ? this.myId : null;
    const tgt = this.target();
    const focusIdx = Math.max(0, st.findIndex((s) => s.id === (meId ?? tgt?.id)));
    const show = new Set([0, 1, 2, focusIdx - 1, focusIdx, focusIdx + 1].filter((i) => i >= 0 && i < st.length));
    const leader = st[0];
    let prev = -1;
    const tower: TowerRow[] = [];
    st.forEach((s, i) => {
      if (!show.has(i)) return;
      let gap = "";
      if (s.ft != null) gap = i === 0 ? s.ft.toFixed(1) + "s" : "+" + (s.ft - (leader.ft ?? s.ft)).toFixed(1);
      else if (lp.phase === "race") gap = i === 0 ? `${Math.round(clamp(s.prog / RACE, 0, 1) * 100)}%` : `-${Math.max(0, Math.round((leader.ft != null ? RACE : leader.prog) - s.prog))}m`;
      tower.push({ id: s.id, pos: i + 1, name: s.entry.name, color: COLORS[s.entry.ci % COLORS.length], bot: s.entry.bot, me: s.id === meId, follow: !meId && s.id === tgt?.id, gap, sep: prev >= 0 && i - prev > 1 });
      prev = i;
    });
    const costOrder = st.slice().sort((a, b) => b.dmg - a.dmg);
    const c = this.me;
    const firstAt = this.firstAt;
    const followRow = !meId && tgt ? st.find((s) => s.id === tgt.id) : null;
    return {
      status: this.status,
      mode: meId ? "racer" : "spectator",
      phase: lp.phase,
      countdown: Math.max(0, Math.ceil(INTER - (lp.phase === "countdown" ? lp.t : INTER))),
      raceT: lp.phase === "race" ? lp.t : 0,
      closingLeft: lp.phase === "race" && firstAt != null ? Math.max(0, Math.ceil(firstAt + GRACE - lp.t)) : null,
      total,
      tower: lp.phase === "countdown" && this.results ? null : tower,
      me: c && meId ? {
        place: st.findIndex((s) => s.id === meId) + 1,
        finished: c.finished,
        costPlace: costOrder.findIndex((s) => s.id === meId) + 1,
        dmg: c.dmg,
        boosting: c.boosting,
        boostFill: c.boosting ? c.boostT / BOOST_DUR : c.boost,
        boostLeft: Math.ceil((1 - c.boost) * BOOST_CD),
        hovering: c.hovering,
        air: c.air,
      } : null,
      follow: followRow ? { name: followRow.entry.name, costPlace: costOrder.indexOf(followRow) + 1, dmg: followRow.dmg } : null,
      queuePos: this.queuePos,
      results: lp.phase === "countdown" ? this.results : null,
      myId: this.myId,
      wasQueued: this.wasQueued,
      toast: this.toast,
      go: lp.phase === "race" && lp.t < 0.9,
      finishFx: this.finishFx && lp.phase === "race" ? { time: this.finishFx.time, place: this.finishFx.place } : null,
    };
  }

  private frame = (now: number) => {
    if (this.destroyed) return;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.stepParticles(dt);
    this.stepMe(dt);
    this.interpolate();
    this.render();
    if ((this.hudTick -= dt) <= 0) {
      this.hudTick = 0.08;
      this.opts.onHud(this.hud());
    }
    this.raf = requestAnimationFrame(this.frame);
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
