import { describe, expect, test } from "vitest";

import { FINISH_S, HALF, LANE, S, START_S, ZONES, idxAt, posAt } from "./course";
import { makeRng } from "./math";
import { VEHICLE_SHARE, buildLayout, vehiclesAt, type Layout } from "./obstacles";
import { BOOST_DUR, HOVER_MAX, NO_INPUT, collidePair, makeCar, stepCar, type Car, type Hooks, type Input, type World } from "./physics";

const DT = 1 / 60;
const emptyLayout = (): Layout => ({ obstacles: [], overheads: [], gantries: [], rows: [], traffic: [] });
const world = (layout = emptyLayout()): World => ({ layout, holes: [], racing: true, raceT: 5 });
const hooks = (): Hooks => ({ rand: makeRng(3) });
const carAt = (s: number, lat = 0) => {
  const p = posAt(s, lat);
  return makeCar(p.x, p.y, p.a, idxAt(s));
};
const run = (c: Car, seconds: number, input: Input | ((t: number) => Input), w = world(), h = hooks()) => {
  for (let t = 0; t < seconds; t += DT) stepCar(c, DT, typeof input === "function" ? input(t) : input, w, h);
};
const go = (extra: Partial<Input> = {}): Input => ({ ...NO_INPUT, thr: 1, ...extra });
/** a straight stretch without wall-ride zones */
const PLAIN_S = START_S + 40;

describe("부스터", () => {
  test("Ctrl을 누르면 1.2초 동안 부스터가 나가고, 끝난 뒤 3초 안에 다시 눌러도 나가지 않는다", () => {
    const c = carAt(PLAIN_S);
    run(c, DT, go({ boost: true }));
    expect(c.boosting).toBe(true);
    run(c, BOOST_DUR - 0.1, go({ boost: true }));
    expect(c.boosting).toBe(true);
    run(c, 0.2, go());
    expect(c.boosting).toBe(false);
    run(c, 2.5, go());
    run(c, DT, go({ boost: true }));
    expect(c.boosting).toBe(false);
    run(c, 0.6, go());
    run(c, DT, go({ boost: true }));
    expect(c.boosting).toBe(true);
  });
});

describe("공중 부양", () => {
  test("Space를 계속 누르면 5초 뒤 내려온다", () => {
    const c = carAt(PLAIN_S);
    run(c, 1, { ...NO_INPUT, jump: true });
    expect(c.hovering).toBe(true);
    expect(c.z).toBeGreaterThan(8);
    run(c, HOVER_MAX - 1 + 0.1, { ...NO_INPUT, jump: true });
    expect(c.hovering).toBe(false);
    run(c, 1, { ...NO_INPUT, jump: true });
    expect(c.z).toBe(0);
  });

  const barricadeAhead = (s: number): Layout => {
    const p = posAt(s, 0);
    return { ...emptyLayout(), obstacles: [{ x: p.x, y: p.y, a: p.a, s, lane: 0 }] };
  };
  const lightsAhead = (s: number): Layout => {
    const p = posAt(s, 0);
    return { ...emptyLayout(), overheads: [{ x: p.x, y: p.y, a: p.a, s, lane: 0 }] };
  };

  test("땅에서는 바리케이드에 부딪혀 견적이 생기고, 공중 부양 중에는 위로 지나간다", () => {
    const ground = carAt(PLAIN_S), w1 = world(barricadeAhead(PLAIN_S + 60));
    ground.v = 120;
    run(ground, 1, go(), w1);
    expect(ground.dmg).toBeGreaterThan(0);

    const air = carAt(PLAIN_S), w2 = world(barricadeAhead(PLAIN_S + 60));
    air.v = 120;
    run(air, 1, go({ jump: true }), w2);
    expect(air.dmg).toBe(0);
    expect(S[air.idx]).toBeGreaterThan(PLAIN_S + 70);
  });

  test("공중 부양 중에는 신호등에 부딪히고, 땅에서는 아래로 지나간다", () => {
    const air = carAt(PLAIN_S), w1 = world(lightsAhead(PLAIN_S + 60));
    air.v = 120;
    run(air, 1, go({ jump: true }), w1);
    expect(air.dmg).toBeGreaterThan(0);

    const ground = carAt(PLAIN_S), w2 = world(lightsAhead(PLAIN_S + 60));
    ground.v = 120;
    run(ground, 1, go(), w2);
    expect(ground.dmg).toBe(0);
    expect(S[ground.idx]).toBeGreaterThan(PLAIN_S + 70);
  });

  test("공중 부양 중에는 열린 싱크홀을 지나가고, 땅에서는 빠졌다가 뒤에서 다시 출발한다", () => {
    const hs = PLAIN_S + 60, hp = posAt(hs, 0);
    const holeWorld = () => ({ ...world(), holes: [{ id: 1, x: hp.x, y: hp.y, a: hp.a, s: hs, lane: 0, t0: 0, seed: 1 }] });
    const air = carAt(PLAIN_S);
    air.v = 120;
    run(air, 1, go({ jump: true }), holeWorld());
    expect(air.dmg).toBe(0);

    const ground = carAt(PLAIN_S);
    ground.v = 120;
    let fell = false;
    run(ground, 2.5, () => { if (ground.fall > 0) fell = true; return go(); }, holeWorld());
    expect(fell).toBe(true);
    expect(ground.dmg).toBeGreaterThan(0);
  });
});

describe("충돌과 견적서", () => {
  test("약하게 스치면 견적이 생기지 않고, 세게 부딪히면 견적이 생긴다", () => {
    const bump = (v: number) => {
      const s = PLAIN_S + 10, p = posAt(s, 0), c = carAt(PLAIN_S);
      c.v = v;
      run(c, 0.5, NO_INPUT, world({ ...emptyLayout(), obstacles: [{ x: p.x, y: p.y, a: p.a, s, lane: 0 }] }));
      return c.dmg;
    };
    expect(bump(25)).toBe(0);
    expect(bump(120)).toBeGreaterThan(0);
  });

  test("차끼리 세게 부딪히면 내 차에만 견적이 생기고 금액은 100만–700만원 사이다", () => {
    const me = carAt(PLAIN_S), other = carAt(PLAIN_S + 10);
    me.v = 200;
    const hits: number[] = [];
    collidePair(me, other, true, false, world(), { ...hooks(), onHit: (_c, h) => hits.push(h.amt) });
    expect(me.dmg).toBeGreaterThan(0);
    expect(other.dmg).toBe(0);
    expect(hits[0]).toBeGreaterThanOrEqual(1_000_000);
    expect(hits[0]).toBeLessThanOrEqual(7_000_000);
  });
});

describe("벽타기", () => {
  test("벽 쪽으로 핸들을 계속 꺾으면 꼭대기에서 공중제비를 돌며 바깥 차선에 착지한다", () => {
    const [za] = ZONES[0];
    const c = carAt(za + 5, HALF - 3);
    c.v = 120;
    let flipped = false, landed = false;
    const h = { ...hooks(), onLand: () => { landed = true; } };
    run(c, 3, () => { if (c.flip > 0) flipped = true; return go({ steer: flipped ? 0 : 1 }); }, world(), h);
    expect(flipped).toBe(true);
    expect(landed).toBe(true);
    expect(c.z).toBe(0);
  });
});

describe("방해물 배치", () => {
  test("땅 방해물의 대부분은 일반 자동차가 되고, 탈것은 레이스가 시작되면 앞으로 달린다", () => {
    for (const seed of [1, 42, 1234, 98765]) {
      const layout = buildLayout(seed);
      const first = layout.traffic.filter((v) => v.t0 === 0);
      expect(first.length).toBe(Math.round((first.length + layout.obstacles.length) * VEHICLE_SHARE));
      expect(new Set(first.map((v) => v.kind))).toEqual(new Set(["car", "moto", "bike"]));
      const cars = layout.traffic.filter((v) => v.kind === "car").length;
      expect(cars).toBeGreaterThan(layout.traffic.length * 0.6);
      expect(cars).toBeGreaterThan(layout.obstacles.length);
      const at0 = vehiclesAt(layout, 0), at1 = vehiclesAt(layout, 1);
      for (const v of first.filter((v) => v.s0 < FINISH_S - 100)) {
        expect(at0.find((o) => o.id === v.id)!.s).toBeCloseTo(v.s0);
        expect(at1.find((o) => o.id === v.id)!.s).toBeGreaterThanOrEqual(v.s0 + 40);
      }
    }
  });

  test("레이스 내내 코스 뒤쪽에서 새 탈것이 계속 들어온다", () => {
    const layout = buildLayout(42);
    const late = new Set(layout.traffic.filter((v) => v.t0 > 0).map((v) => v.id));
    for (const t of [5, 15, 25, 35, 44]) expect(vehiclesAt(layout, t).some((v) => late.has(v.id) && v.s < START_S + 250)).toBe(true);
  });

  test("달려오는 일반 자동차에 땅에서는 부딪히고, 공중 부양 중에는 위로 지나간다", () => {
    const layout = { ...emptyLayout(), traffic: [{ id: 1, kind: "car" as const, lane: 0, s0: PLAIN_S + 70, t0: 5, v: 40 }] };
    const ground = carAt(PLAIN_S);
    ground.v = 140;
    run(ground, 1, go(), world(layout));
    expect(ground.dmg).toBeGreaterThan(0);
    const air = carAt(PLAIN_S);
    air.v = 140;
    run(air, 1, go({ jump: true }), world(layout));
    expect(air.dmg).toBe(0);
  });

  test("신호등 줄은 절반만 남고, 방해물 줄은 몰리지 않게 50–90 간격으로 퍼진다", () => {
    for (const seed of [1, 42, 1234]) {
      const a = buildLayout(seed);
      expect(a.gantries.length).toBe(a.rows.filter((r) => r.type === "o").length);
      const gaps = a.rows.slice(1).map((r, i) => r.s - a.rows[i].s);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(50);
    }
  });

  test("시드가 같으면 모든 화면에서 같은 배치가 나오고, 바리케이드 줄마다 한 차선은 비어 있다", () => {
    const a = buildLayout(1234), b = buildLayout(1234), c = buildLayout(999);
    expect(a.obstacles).toEqual(b.obstacles);
    expect(a.traffic).toEqual(b.traffic);
    expect(a.traffic).not.toEqual(c.traffic);
    for (const row of a.rows.filter((r) => r.type === "g")) expect(row.lanes.length).toBeLessThan(3);
    const gaps = a.rows.slice(1).map((r, i) => r.s - a.rows[i].s);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(50);
    expect(a.rows.at(-1)!.s).toBeLessThan(FINISH_S);
    expect(LANE).toBe(20);
  });
});
