// 지표 계산법 실행기(#5827 3단계)의 순수 규칙 — 앞 기간 · 조회문의 기간 자리 · 결과 → 지표값.
//  실행(데이터소스 조회 · 값 남기기)은 scheduler/actions/metric-measure.ts 가 한다. 여기는 DB 없이 시험한다.

export type Grain = "day" | "week" | "month" | "quarter";
export const SCHEDULED_GRAINS: ReadonlySet<string> = new Set<Grain>(["day", "week", "month", "quarter"]);

/** 그 시간대의 벽시계 날짜(연 · 월(1~12) · 일 · 요일(월=1 … 일=7)). */
function localDate(at: Date, tz: string): { y: number; m: number; d: number; dow: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(at);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
  const dow = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")), dow };
}

/** 그 시간대에서 그 날짜의 0시가 가리키는 순간. 날짜가 넘치면(13월 · 0일) 달력대로 넘긴다. */
export function localMidnight(y: number, m: number, d: number, tz: string): Date {
  const n = new Date(Date.UTC(y, m - 1, d));                 // 넘친 날짜를 달력대로 바로잡는다
  const Y = n.getUTCFullYear(), M = n.getUTCMonth(), D = n.getUTCDate();
  //  그 시각의 그 시간대 오프셋을 두 번 맞춘다(일광 절약 경계에서도 0시가 되게).
  let guess = Date.UTC(Y, M, D);
  for (let i = 0; i < 2; i++) {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(guess));
    const g = (t: string): number => Number(p.find((x) => x.type === t)?.value ?? 0);
    const asLocal = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
    guess += Date.UTC(Y, M, D) - asLocal;
  }
  return new Date(guess);
}

/**
 * 바로 앞의 끝난 기간 — 그 시간대의 벽시계 기준. day = 어제 0시 ~ 오늘 0시 · week = 지난주 월요일 ~ 이번 주 월요일 ·
 *  month = 지난달 1일 ~ 이번 달 1일 · quarter = 지난 분기 첫날 ~ 이번 분기 첫날. 정해진 때가 없는 빈도(event 등)는 null.
 */
export function previousPeriod(grain: string, now: Date, tz: string): { from: Date; to: Date } | null {
  const t = localDate(now, tz);
  switch (grain) {
    case "day": return { from: localMidnight(t.y, t.m, t.d - 1, tz), to: localMidnight(t.y, t.m, t.d, tz) };
    case "week": {
      const monday = t.d - (t.dow - 1);
      return { from: localMidnight(t.y, t.m, monday - 7, tz), to: localMidnight(t.y, t.m, monday, tz) };
    }
    case "month": return { from: localMidnight(t.y, t.m - 1, 1, tz), to: localMidnight(t.y, t.m, 1, tz) };
    case "quarter": {
      const q0 = Math.floor((t.m - 1) / 3) * 3 + 1;          // 이번 분기 첫 달
      return { from: localMidnight(t.y, q0 - 3, 1, tz), to: localMidnight(t.y, q0, 1, tz) };
    }
    default: return null;
  }
}

/** 조회문의 {{from}} · {{to}} 자리에 그 기간의 시작 · 끝을 넣는다 — 서버가 만든 ISO 시각만 넣는다(사람의 글을 넣지 않는다). */
export function fillPeriod(sql: string, from: Date, to: Date): string {
  const lit = (d: Date): string => `'${d.toISOString()}'::timestamptz`;
  return sql.replace(/\{\{\s*from\s*\}\}/g, lit(from)).replace(/\{\{\s*to\s*\}\}/g, lit(to));
}

export interface MeasuredPoint { segment: string; value?: number; done?: boolean; evidence_ref?: string }

const MAX_SEGMENTS = 200;

/**
 * 조회 결과 → 지표값. 칸에 segment 가 있으면 줄마다 하나(나눈 축), 없으면 첫 줄 하나.
 *  값 칸은 value(없으면 segment 가 아닌 첫 칸). 지표 종류: numeric → 수 · completion → 참 · 거짓 · evidence → 글.
 */
export function pointsOf(kind: string, columns: string[], rows: unknown[][]): { points: MeasuredPoint[] } | { error: string } {
  if (!rows.length) return { error: "결과 없음 — 조회문이 줄을 돌려주지 않았습니다" };
  const lower = columns.map((c) => String(c).toLowerCase());
  const segIdx = lower.indexOf("segment");
  let valIdx = lower.indexOf("value");
  if (valIdx < 0) valIdx = lower.findIndex((_, i) => i !== segIdx);
  if (valIdx < 0) return { error: "값 칸이 없습니다 — value 칸(또는 segment 가 아닌 칸)을 돌려줘야 합니다" };
  const take = segIdx >= 0 ? rows.slice(0, MAX_SEGMENTS) : rows.slice(0, 1);
  const seen = new Set<string>();
  const points: MeasuredPoint[] = [];
  for (const row of take) {
    const segment = segIdx >= 0 && row[segIdx] != null ? String(row[segIdx]).slice(0, 200) : "";
    if (seen.has(segment)) return { error: `나눈 축 '${segment}' 이(가) 두 번 나왔습니다` };
    seen.add(segment);
    const raw = row[valIdx];
    if (kind === "numeric") {
      const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : typeof raw === "bigint" ? Number(raw) : NaN;
      if (!Number.isFinite(n)) return { error: `수가 아닌 값입니다(${segment || "값"}: ${String(raw).slice(0, 40)})` };
      points.push({ segment, value: n });
    } else if (kind === "completion") {
      const s = String(raw).trim().toLowerCase();
      const b = raw === true || s === "t" || s === "true" || s === "1" ? true : raw === false || s === "f" || s === "false" || s === "0" ? false : null;
      if (b === null) return { error: `참 · 거짓이 아닌 값입니다(${segment || "값"}: ${String(raw).slice(0, 40)})` };
      points.push({ segment, done: b });
    } else if (kind === "evidence") {
      const s = raw == null ? "" : String(raw).trim();
      if (!s) return { error: "증거 값이 비었습니다" };
      points.push({ segment, evidence_ref: s.slice(0, 500) });
    } else {
      return { error: `알 수 없는 지표 종류(${kind})` };
    }
  }
  return { points };
}
