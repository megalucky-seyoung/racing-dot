import { describe, expect, test } from "vitest";

import { FINISH_S, LANE, START_S, idxAt, latOf, posAt } from "./course";
import { makeRng } from "./math";
import type { ServerMsg } from "./protocol";
import { Room } from "./room";

type Msg<T extends ServerMsg["t"]> = Extract<ServerMsg, { t: T }>;

function harness(seed = 42) {
  let now = 1_000_000;
  const log: { to: string; msg: ServerMsg }[] = [];
  const room = new Room(
    { send: (to, msg) => log.push({ to, msg }), broadcast: (msg) => log.push({ to: "*", msg }) },
    { now: () => now, rand: makeRng(seed) },
  );
  const last = <T extends ServerMsg["t"]>(t: T, id?: string): Msg<T> | undefined => {
    for (let i = log.length - 1; i >= 0; i--) {
      const e = log[i];
      if (e.msg.t === t && (e.to === "*" || id === undefined || e.to === id)) return e.msg as Msg<T>;
    }
    return undefined;
  };
  /** advance the server clock, ticking at ~30 Hz */
  const advance = (seconds: number, each?: () => void) => {
    const end = now + seconds * 1000;
    while (now < end) {
      now = Math.min(end, now + 33);
      each?.();
      room.tick();
    }
  };
  /** report a human car standing at course distance s */
  const report = (id: string, s: number, ft?: number) => {
    const p = posAt(s, 0);
    const round = last("round")!.round;
    room.message(id, {
      t: "state",
      round,
      c: { x: p.x, y: p.y, a: p.a, v: 0, z: 0, hz: 0, r: 0, f: 0, i: idxAt(s), d: 0, kx: 0, ky: 0, ft: ft ?? null },
      h: [],
    });
  };
  /** run until the current race ends and the next countdown starts with results */
  const untilResults = () => {
    const start = last("round")!.round;
    for (let i = 0; i < 2000; i++) {
      advance(0.033);
      const r = last("round")!;
      if (r.round > start && r.phase === "countdown") return r;
    }
    throw new Error("race never ended");
  };
  return { room, log, last, advance, report, untilResults, raceT: () => {
    const r = last("round")!;
    return (now - r.phaseStart) / 1000;
  } };
}

const humans = (r: Msg<"round">) => r.roster.filter((e) => !e.bot);
const bots = (r: Msg<"round">) => r.roster.filter((e) => e.bot);
/** seat idle humans in the empty places so no bot joins the race */
const fillSeats = (h: ReturnType<typeof harness>, taken: number) => {
  for (let i = taken; i < 20; i++) h.room.join(`idle${i}`);
};

describe("공용 방의 판 흐름", () => {
  test("혼자 들어오면 7초 카운트다운 뒤 봇 19대와 함께 총 20대가 출발한다", () => {
    const h = harness();
    h.room.join("a");
    const cd = h.last("round")!;
    expect(cd.phase).toBe("countdown");
    expect(h.last("you", "a")).toMatchObject({ role: "racer" });
    h.advance(6.9);
    expect(h.last("round")!.phase).toBe("countdown");
    h.advance(0.2);
    const race = h.last("round")!;
    expect(race.phase).toBe("race");
    expect(race.roster).toHaveLength(20);
    expect(humans(race)).toHaveLength(1);
    expect(bots(race)).toHaveLength(19);
    expect(new Set(race.roster.map((e) => e.name)).size).toBe(20);
  });

  test("두 번째 사람이 들어와도 봇 18대가 채워져 총 20대가 출발한다", () => {
    const h = harness();
    h.room.join("a");
    h.advance(2);
    h.room.join("b");
    h.advance(5.5);
    const race = h.last("round")!;
    expect(race.phase).toBe("race");
    expect(race.roster).toHaveLength(20);
    expect(humans(race).map((e) => e.id).sort()).toEqual(["a", "b"]);
    expect(bots(race)).toHaveLength(18);
    expect(new Set(race.roster.map((e) => e.ci)).size).toBe(20);
  });

  test("21번째 사람은 카운트다운 중에 들어와도 대기열에 선다", () => {
    const h = harness();
    for (let i = 1; i <= 21; i++) h.room.join(`p${i}`);
    expect(humans(h.last("round")!)).toHaveLength(20);
    expect(h.last("you", "p21")).toMatchObject({ role: "queue", queuePos: 1 });
    expect(h.last("you", "p20")).toMatchObject({ role: "racer" });
  });

  test("레이스 중에 들어온 사람은 대기열에서 기다리다 다음 판에 참가자가 된다", () => {
    const h = harness();
    h.room.join("a");
    h.advance(7.5);
    h.room.join("b");
    h.room.join("c");
    expect(h.last("you", "b")).toMatchObject({ role: "queue", queuePos: 1 });
    expect(h.last("you", "c")).toMatchObject({ role: "queue", queuePos: 2 });
    expect(h.last("round")!.roster.some((e) => e.id === "b")).toBe(false);
    const next = h.untilResults();
    expect(next.phase).toBe("countdown");
    expect(humans(next).map((e) => e.id).sort()).toEqual(["a", "b", "c"]);
    expect(h.last("you", "b")).toMatchObject({ role: "racer", wasQueued: true });
  });

  test("1등이 결승선을 통과하면 7초 뒤 레이스가 끝난다", () => {
    const h = harness();
    h.room.join("a");
    h.room.join("b");
    fillSeats(h, 2);
    h.advance(7.1);
    h.advance(20, () => h.report("b", START_S + 10));
    h.report("a", FINISH_S + 1, h.raceT());
    const firstAt = h.raceT();
    h.advance(6.8, () => h.report("b", START_S + 10));
    expect(h.last("round")!.phase).toBe("race");
    expect(h.last("snap")!.firstAt).toBeCloseTo(firstAt, 1);
    h.advance(0.4);
    const after = h.last("round")!;
    expect(after.phase).toBe("countdown");
    expect(after.results!.slice(0, 2).map((r) => r.id)).toEqual(["a", "b"]);
    expect(after.results![0].ft).toBeCloseTo(firstAt, 1);
    expect(after.results![1].ft).toBeNull();
  });

  test("아무도 통과하지 못하면 레이스 시작 45초에 끝난다", () => {
    const h = harness();
    h.room.join("a");
    h.room.join("b");
    fillSeats(h, 2);
    h.advance(7.1);
    h.advance(44.7, () => { h.report("a", START_S + 400); h.report("b", START_S + 900); });
    expect(h.last("round")!.phase).toBe("race");
    h.advance(0.4);
    const after = h.last("round")!;
    expect(after.phase).toBe("countdown");
    // not finished → ordered by distance covered
    expect(after.results!.slice(0, 2).map((r) => r.id)).toEqual(["b", "a"]);
  });

  test("레이스 중에 나간 참가자는 그 판과 순위에서 빠진다", () => {
    const h = harness();
    h.room.join("a");
    h.room.join("b");
    h.room.join("c");
    h.advance(7.1);
    h.room.leave("c");
    const round = h.last("round")!;
    expect(humans(round).map((e) => e.id).sort()).toEqual(["a", "b"]);
    expect(round.roster).toHaveLength(19);
    const ids = h.untilResults().results!.map((r) => r.id);
    expect(ids).not.toContain("c");
    expect(ids).toEqual(expect.arrayContaining(["a", "b"]));
  });

  test("숫자가 아니거나 코스를 벗어난 차 상태는 버리고 마지막 정상 위치를 유지한다", () => {
    const h = harness();
    h.room.join("a");
    h.room.join("b");
    h.advance(7.1);
    h.report("a", START_S + 50);
    const round = h.last("round")!.round;
    h.room.message("a", { t: "state", round, c: { x: "bad" as unknown as number, y: 0, a: 0, v: 0, z: 0, hz: 0, r: 0, f: 0, i: 99999, d: 0, kx: 0, ky: 0, ft: null }, h: [] });
    h.advance(0.1);
    const car = h.last("snap")!.cars.find((c) => c.id === "a")!;
    expect(Number.isFinite(car.x)).toBe(true);
    expect(car.i).toBe(idxAt(START_S + 50));
  });

  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])("혼자 봇과 달린 판에서 1등이 30초 안에 도착하고, 어떤 봇도 3초 넘게 멈춰 서지 않는다 (seed %i)", (seed) => {
    const h = harness(seed);
    h.room.join("a");
    h.advance(7.1);
    let firstAt: number | null = null;
    const stuck = new Map<string, number>();
    const best = new Map<string, number>();
    const lanes = new Set<number>();
    h.advance(30, () => {
      const snap = h.last("snap");
      if (!snap || h.last("round")!.phase !== "race") return;
      if (snap.firstAt != null && firstAt == null) firstAt = snap.firstAt;
      for (const c of snap.cars) {
        if (c.id === "a" || c.ft != null) continue;
        // standing still: not moving forward from one moment to the next; a sinkhole fall is the hole's penalty
        const prev = best.get(c.id) ?? -1, falling = (c.f & 4) !== 0;
        stuck.set(c.id, c.i > prev ? 0 : (stuck.get(c.id) ?? 0) + (falling ? 0 : 0.033));
        best.set(c.id, c.i);
        expect(stuck.get(c.id)!).toBeLessThan(3);
        lanes.add(Math.round(latOf(c.x, c.y, c.i) / LANE));
      }
    });
    expect(firstAt).not.toBeNull();
    expect(firstAt!).toBeLessThan(30);
    // bots use several lanes to get around obstacles
    expect(lanes.size).toBeGreaterThanOrEqual(3);
  });
});

