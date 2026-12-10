import { RACE } from "./course";
import { clamp } from "./math";
import { progressOf } from "./physics";
import type { ResultRow } from "./protocol";

/** countdown between rounds (s) */
export const INTER = 7;
/** the race ends this long after the first car finishes (s) */
export const GRACE = 7;
/** the race ends here when nobody finishes (s) */
export const CAP = 45;
export const MAX_RACERS = 20;
/** bots fill the field until it has this many cars */
export const SOLO_FIELD = MAX_RACERS;

export const COLORS = [
  "#e53935", "#1e88e5", "#fdd835", "#43a047", "#8e24aa", "#fb8c00", "#00acc1", "#ec407a", "#f5f5f5", "#6d4c41",
  "#3949ab", "#c0ca33", "#26a69a", "#ff7043", "#90a4ae", "#ab47bc", "#7cb342", "#ffa726", "#5c6bc0", "#d4e157",
];
export const BOT_NAMES = ["스타맨", "팰컨헤비", "화성직행", "궤도이탈", "부스터재활용", "제로백", "하이퍼루프", "트윗폭주", "도지코인", "스타십", "랩터엔진", "올림푸스", "붉은먼지", "데이모스", "포보스", "크레이터", "역추진", "젓가락캐치", "화성기지"];
export const NAME_STEMS = ["스타맨", "화성가는길", "로드스터", "팰컨", "도지", "제로백", "궤도이탈", "분노의질주", "일론아미안해", "로켓발사", "우주에서만나", "트윗폭주"];

export const pctOf = (idx: number) => clamp(progressOf(idx) / RACE, 0, 1);

/** 도착 순위: finish order first, then the cars that did not finish by distance covered. */
export const byArrival = (rows: ResultRow[]) =>
  rows.slice().sort((a, b) => {
    if (a.ft != null && b.ft != null) return a.ft - b.ft;
    if (a.ft != null) return -1;
    if (b.ft != null) return 1;
    return b.pct - a.pct;
  });

/** 견적서 순위: the car with the biggest accumulated estimate is first. */
export const byCost = (rows: ResultRow[]) => rows.slice().sort((a, b) => b.dmg - a.dmg);

/** 견적 amount in 원 → "120만원" / "1억 2,300만원" */
export const won = (n: number) => {
  const m = Math.round(n / 10000);
  return m >= 10000 ? `${Math.floor(m / 10000)}억${m % 10000 ? " " + (m % 10000).toLocaleString("ko-KR") + "만" : ""}원` : `${m.toLocaleString("ko-KR")}만원`;
};
