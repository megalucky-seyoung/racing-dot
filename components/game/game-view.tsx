"use client";

import { useEffect, useRef, useState } from "react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { GameEngine, type HudModel, type TowerRow } from "@/lib/game/client/engine";
import type { ResultRow } from "@/lib/game/protocol";
import { FINISH_S, idxAt, posAt } from "@/lib/game/course";
import { BOOST_CD } from "@/lib/game/physics";
import { byArrival, byCost, won } from "@/lib/game/rules";

import s from "./game.module.css";

const fmt = (t: number) => `${String(Math.floor(Math.max(0, t) / 60)).padStart(2, "0")}:${(Math.max(0, t) % 60).toFixed(1).padStart(4, "0")}`;
const cost = (dmg: number) => (dmg ? "-" + won(dmg) : "0원");

function Bot() {
  return <span className={s.bot}>봇</span>;
}

function Tower({ rows, total, onPick }: { rows: TowerRow[]; total: number; onPick?: (id: string) => void }) {
  return (
    <div className={`${s.panel} ${s.tower}`}>
      <h3>
        <span>순위</span>
        <span className={s.mono}>{total}대</span>
      </h3>
      <ol>
        {rows.map((r) => (
          <FragmentRow key={r.id} row={r} onPick={onPick} />
        ))}
      </ol>
    </div>
  );
}

function FragmentRow({ row: r, onPick }: { row: TowerRow; onPick?: (id: string) => void }) {
  return (
    <>
      {r.sep && (
        <li className={s.sep}>
          <span />
          <span />
          <span className="nm">⋯</span>
          <span />
        </li>
      )}
      <li data-car={r.id} className={`${r.me ? s.me : ""} ${r.follow ? s.follow : ""}`} onClick={() => onPick?.(r.id)}>
        <span className={`${s.mono} pos`}>{r.pos}</span>
        <span className="chip" style={{ background: r.color }} />
        <span className="nm">
          {r.me ? `${r.name} (나)` : r.name}
          {r.bot && <Bot />}
        </span>
        <span className={`${s.mono} gap`}>{r.gap}</span>
      </li>
    </>
  );
}

function ResultsColumn({ title, rows, myId, value }: { title: string; rows: ResultRow[]; myId: string | null; value: (r: ResultRow) => React.ReactNode }) {
  return (
    <div>
      <h3 className="px-4 pt-2 text-xs font-semibold text-muted-foreground">{title}</h3>
      <div className={s.scroll}>
        <Table>
          <TableBody>
            {rows.map((r, i) => (
              <TableRow key={r.id} className={`border-0 ${r.id === myId ? s.meRow : ""}`}>
                <TableCell className={`w-10 py-0.5 pl-4 ${s.mono} ${i === 0 ? s.p1 : "text-muted-foreground"}`}>{i + 1}</TableCell>
                <TableCell className="py-0.5">
                  {r.id === myId ? `${r.name} (나)` : r.name}
                  {r.bot && <Bot />}
                </TableCell>
                <TableCell className={`py-0.5 pr-4 text-right text-muted-foreground ${s.mono} ${r.ft == null ? s.dnf : ""}`}>{value(r)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function Results({ hud }: { hud: HudModel }) {
  const rows = hud.results!;
  return (
    <Card size="sm" className={`${s.results} gap-0 bg-card/90 py-3`}>
      <CardHeader className="flex items-baseline justify-between border-b pb-2">
        <CardTitle className="text-lg font-bold">이번 판 순위</CardTitle>
        <span className="text-muted-foreground">
          {hud.wasQueued ? "다음 판 참가까지" : "다음 판까지"}
          <b className={`${s.mono} ml-1 text-[1.3em] text-[#ffd54a]`}>{hud.countdown}</b>
        </span>
      </CardHeader>
      <CardContent className={`${s.cols} px-0`}>
        <ResultsColumn title="🏁 도착 순위" rows={byArrival(rows)} myId={hud.myId} value={(r) => (r.ft != null ? r.ft.toFixed(2) + "초" : `미완주 · ${Math.round(r.pct * 100)}%`)} />
        <ResultsColumn title="💸 견적서 순위" rows={byCost(rows)} myId={hud.myId} value={(r) => (r.dmg ? <span className={s.cost}>-{won(r.dmg)}</span> : "0원")} />
      </CardContent>
    </Card>
  );
}

function KeyGuide() {
  return (
    <div className={`${s.panel} ${s.keys}`}>
      <div className="kt">조작법</div>
      <ul>
        <li><span className="kk"><kbd>↑</kbd><kbd>↓</kbd></span>가속 · 브레이크</li>
        <li><span className="kk"><kbd>←</kbd><kbd>→</kbd></span>핸들</li>
        <li><span className="kk"><kbd>Ctrl</kbd></span>부스터 (한 번 쓰면 3초 쉬기)</li>
        <li><span className="kk"><kbd>Space</kbd></span>꾹 눌러 공중 부양 (최대 5초)</li>
        <li><span className="kk"><kbd>←</kbd>/<kbd>→</kbd></span>파란 벽 쪽으로 · 벽타기</li>
      </ul>
    </div>
  );
}

function ControlBar({ me }: { me: NonNullable<HudModel["me"]> }) {
  return (
    <div className={`${s.panel} ${s.bottom}`}>
      <span className={s.hint}>
        <kbd className={s.k}>↑</kbd> 앞으로 <kbd className={s.k}>←</kbd><kbd className={s.k}>→</kbd> 핸들 <kbd className={s.k}>↓</kbd> 브레이크
      </span>
      <span className={s.hint}>
        <kbd className={s.k}>Ctrl</kbd> 부스터{" "}
        {me.boosting ? <b className={s.ready}>가속 중</b> : me.boostFill >= 1 ? <b className={s.ready}>준비</b> : <span className={s.mono}>{Math.min(BOOST_CD, me.boostLeft)}초</span>}
      </span>
      <div className={`${s.gauge} ${me.boosting ? s.on : ""}`} data-testid="boost-gauge">
        <i style={{ width: `${me.boostFill * 100}%` }} />
      </div>
      <span className={s.hint}>
        <kbd className={s.k}>Space</kbd> 꾹 공중 부양 (최대 5초)
      </span>
      <div className={`${s.gauge} ${s.air} ${me.hovering ? s.on : ""}`} data-testid="air-gauge">
        <i style={{ width: `${me.air * 100}%` }} />
      </div>
    </div>
  );
}

function Hud({ hud, onPick }: { hud: HudModel; onPick: (id: string) => void }) {
  const spect = hud.mode === "spectator";
  return (
    <div className={s.layer}>
      {hud.tower && <Tower rows={hud.tower} total={hud.total} onPick={spect ? onPick : undefined} />}
      {hud.phase === "race" && (
        <div className={`${s.panel} ${s.timer} ${hud.closingLeft != null ? s.closing : ""}`}>
          <div className={`t ${s.mono}`}>{fmt(hud.raceT)}</div>
          <div className="sub">{hud.closingLeft != null ? `1등 도착 · 종료까지 ${hud.closingLeft}초` : "출발선 → 결승선 · 싱크홀 · 신호등 주의"}</div>
        </div>
      )}
      {!spect && hud.me && hud.phase === "race" && (
        <>
          <div className={`${s.panel} ${s.place}`}>
            <div className="lbl">{hud.me.finished ? "도착!" : "도착 순위"}</div>
            <div className={`big ${s.mono}`}>
              {hud.me.place}
              <small>/{hud.total}</small>
            </div>
            <div className={`repair ${s.mono}`}>
              견적 <b>{hud.me.costPlace}위</b> · {cost(hud.me.dmg)}
            </div>
          </div>
          <ControlBar me={hud.me} />
        </>
      )}
      {spect && hud.follow && (
        <div className={`${s.panel} ${s.place}`}>
          <div className="lbl">관전 중</div>
          <div className="text-[1.15em] font-bold">{hud.follow.name}</div>
          <div className={`repair ${s.mono}`}>
            견적 {hud.follow.costPlace}위 · {cost(hud.follow.dmg)}
          </div>
        </div>
      )}
      {spect && !(hud.phase === "countdown" && hud.results) && (
        <div className={`${s.panel} ${s.queue}`}>
          <div>
            대기열 <strong>{hud.queuePos}번째</strong> · {hud.phase === "race" ? "이번 판이 끝나면 다음 판에 참가해요" : "다음 판에 참가해요"}
          </div>
          <div className={s.hint}>
            <kbd className={s.k}>←</kbd>
            <kbd className={s.k}>→</kbd> 또는 순위표를 눌러 다른 차 따라가기
          </div>
        </div>
      )}
      {hud.phase === "countdown" &&
        (hud.results ? (
          <Results hud={hud} />
        ) : (
          <>
            <div className={s.count}>
              <b className={s.mono}>{hud.countdown}</b>
              <div className="cap">{spect ? "다음 판 준비 중" : "곧 출발해요 · 출발선에 정렬 중"}</div>
            </div>
            {!spect && <KeyGuide />}
          </>
        ))}
      {hud.go && (
        <div className={s.count}>
          <b className={`${s.mono} ${s.go}`}>GO!</b>
        </div>
      )}
      {hud.toast && <div className={`${s.panel} ${s.toast}`}>{hud.toast}</div>}
      {hud.finishFx && (
        <div className={s.finish}>
          <b>FINISH!</b>
          <div className={`rec ${s.mono}`}>
            {hud.finishFx.time.toFixed(2)}초 · {hud.finishFx.place}위
          </div>
        </div>
      )}
      {hud.status !== "open" && <div className={s.status}>{hud.status === "connecting" ? "공용 방에 들어가는 중…" : "연결이 끊겼어요 · 다시 연결하는 중…"}</div>}
    </div>
  );
}

export function GameView({ serverUrl }: { serverUrl: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const mini = useRef<HTMLCanvasElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const engine = useRef<GameEngine | null>(null);
  const [hud, setHud] = useState<HudModel | null>(null);

  useEffect(() => {
    const e = new GameEngine({ canvas: canvas.current!, mini: mini.current!, tags: tags.current!, url: serverUrl, onHud: setHud });
    engine.current = e;
    if (process.env.NODE_ENV === "development") Object.assign(window, { __engine: e, __course: { posAt, idxAt, FINISH_S } });
    return () => e.destroy();
  }, [serverUrl]);

  return (
    <div className={`${s.game} ${hud?.mode === "spectator" ? s.spectating : ""}`} data-testid="game" data-mode={hud?.mode} data-phase={hud?.phase}>
      <canvas ref={canvas} className={s.view} />
      <div ref={tags} className={s.layer} />
      <canvas ref={mini} width={150} height={112} className={`${s.panel} ${s.minimap}`} />
      {hud ? <Hud hud={hud} onPick={(id) => engine.current?.follow(id)} /> : <div className={s.status}>공용 방에 들어가는 중…</div>}
    </div>
  );
}
