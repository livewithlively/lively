// 지표 계산법 실행기(#5827 3단계)의 순수 규칙 — 앞 기간 · 조회문의 기간 자리 · 결과 → 지표값 · 정한 신원. DB 쪽은 metric-measure.pg-test.mjs.
//  이게 틀리면: 값이 엉뚱한 날짜에 남거나(시간대 · 주 · 분기 경계), 조회문에 사람의 글이 섞이거나, 수가 아닌 값 · 빈 결과가 0 으로 남거나,
//   남의 권한으로 조회가 돈다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   P1 day — 조직 시간대 벽시계의 어제 0시 ~ 오늘 0시(서울 0시 = 전날 15시 UTC) · 서울 자정 직전 · 직후
//   P2 week — 지난주 월요일 ~ 이번 주 월요일 · 월요일 · 일요일에 돌 때 · 달 · 해 경계
//   P3 month · quarter — 1월에 돌면 지난 분기는 작년 10월 ~ 올해 1월 · 3월 31일 · 4월 1일 경계
//   P4 일광 절약 시간대 — 바뀌는 날의 하루는 23시간 · 경계는 그 시간대의 0시
//   P5 정해진 때가 없는 빈도(event · 모르는 값) → null
//   F1 {{from}} · {{to}} — 기간 시작 · 끝의 ISO 시각이 timestamptz 로 들어간다 · 빈칸 섞인 자리 · 여러 번 · 자리 없음은 그대로
//   V1 값 — value 칸 · value 가 없으면 segment 가 아닌 첫 칸 · 글로 온 수(numeric) · bigint
//   V2 나눈 축 — segment 칸이 있으면 줄마다 · null 은 '' · 같은 축이 두 번이면 고장
//   V3 고장 — 줄 없음 · 수가 아님 · 참 · 거짓이 아님 · 빈 증거 · 모르는 종류 · 값 칸 없음(segment 하나뿐)
//   V4 경계 — 나눈 축 200개까지 · segment 가 없으면 첫 줄 하나만
//   D1 정한 신원 — defined_by 가 먼저 · 없으면 변경안이면 낸 쪽 · 첫 판이면 지표를 만든 쪽
import assert from "node:assert/strict";
import { previousPeriod, fillPeriod, pointsOf, localMidnight } from "./measure-plan.js";
import { definerOf } from "../../scheduler/actions/metric-measure.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const SEOUL = "Asia/Seoul";
const iso = (d: Date | undefined | null): string | null => (d ? d.toISOString() : null);
const per = (grain: string, at: string, tz = SEOUL) => { const p = previousPeriod(grain, new Date(at), tz); return p ? [iso(p.from), iso(p.to)] : null; };

t("P1 day — 서울 벽시계의 어제 0시 ~ 오늘 0시", () => {
  //  서울 2026-12-02 10:00 = UTC 01:00 → 어제(12-01) 0시 = 11-30 15:00Z, 오늘 0시 = 12-01 15:00Z
  assert.deepEqual(per("day", "2026-12-02T01:00:00Z"), ["2026-11-30T15:00:00.000Z", "2026-12-01T15:00:00.000Z"]);
  //  서울 자정 직전(12-01 23:59) — 아직 12-01 이라 어제는 11-30
  assert.deepEqual(per("day", "2026-12-01T14:59:00Z"), ["2026-11-29T15:00:00.000Z", "2026-11-30T15:00:00.000Z"]);
  //  서울 자정 직후(12-02 00:01) — 어제는 12-01
  assert.deepEqual(per("day", "2026-12-01T15:01:00Z"), ["2026-11-30T15:00:00.000Z", "2026-12-01T15:00:00.000Z"]);
});
t("P2 week — 지난주 월요일 ~ 이번 주 월요일", () => {
  //  2026-12-02 은 수요일 → 이번 주 월요일 11-30, 지난주 월요일 11-23
  assert.deepEqual(per("week", "2026-12-02T01:00:00Z"), ["2026-11-22T15:00:00.000Z", "2026-11-29T15:00:00.000Z"]);
  //  월요일(11-30 서울 09:00)에 돌면 지난주는 11-23 ~ 11-30
  assert.deepEqual(per("week", "2026-11-30T00:00:00Z"), ["2026-11-22T15:00:00.000Z", "2026-11-29T15:00:00.000Z"]);
  //  일요일(12-06 서울 23:00)에 돌면 아직 이번 주 — 지난주는 11-23 ~ 11-30
  assert.deepEqual(per("week", "2026-12-06T14:00:00Z"), ["2026-11-22T15:00:00.000Z", "2026-11-29T15:00:00.000Z"]);
  //  해 경계 — 2027-01-01(금)에 돌면 이번 주 월요일 2026-12-28, 지난주 12-21
  assert.deepEqual(per("week", "2027-01-01T03:00:00Z"), ["2026-12-20T15:00:00.000Z", "2026-12-27T15:00:00.000Z"]);
});
t("P3 month · quarter — 달 · 분기 경계(1월이면 작년 4분기)", () => {
  assert.deepEqual(per("month", "2026-12-02T01:00:00Z"), ["2026-10-31T15:00:00.000Z", "2026-11-30T15:00:00.000Z"]);
  assert.deepEqual(per("month", "2027-01-15T01:00:00Z"), ["2026-11-30T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
  assert.deepEqual(per("quarter", "2027-01-15T01:00:00Z"), ["2026-09-30T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
  //  3월 31일(서울)은 아직 1분기 → 지난 분기 = 작년 4분기 · 4월 1일(서울)은 2분기 → 지난 분기 = 1분기
  assert.deepEqual(per("quarter", "2027-03-31T10:00:00Z"), ["2026-09-30T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
  assert.deepEqual(per("quarter", "2027-03-31T16:00:00Z"), ["2026-12-31T15:00:00.000Z", "2027-03-31T15:00:00.000Z"]);
});
t("P4 일광 절약 — 바뀌는 날의 하루는 23시간 · 경계는 그 시간대의 0시", () => {
  //  뉴욕 2026-03-08 에 여름 시간으로 바뀐다(02:00 → 03:00). 3-09 에 돌면 어제(3-08) = 3-08 05:00Z(EST 0시) ~ 3-09 04:00Z(EDT 0시)
  const p = previousPeriod("day", new Date("2026-03-09T15:00:00Z"), "America/New_York")!;
  assert.equal(iso(p.from), "2026-03-08T05:00:00.000Z");
  assert.equal(iso(p.to), "2026-03-09T04:00:00.000Z");
  assert.equal((p.to.getTime() - p.from.getTime()) / 3600_000, 23);
  assert.equal(iso(localMidnight(2026, 1, 1, SEOUL)), "2025-12-31T15:00:00.000Z");
});
t("P5 정해진 때가 없는 빈도 → null", () => {
  assert.equal(per("event", "2026-12-02T01:00:00Z"), null);
  assert.equal(per("hourly", "2026-12-02T01:00:00Z"), null);
});

t("F1 {{from}} · {{to}} — ISO 시각이 timestamptz 로 들어간다", () => {
  const from = new Date("2026-11-30T15:00:00Z"), to = new Date("2026-12-01T15:00:00Z");
  assert.equal(fillPeriod("SELECT count(*) AS value FROM t WHERE at >= {{from}} AND at < {{ to }} AND b < {{to}}", from, to),
    "SELECT count(*) AS value FROM t WHERE at >= '2026-11-30T15:00:00.000Z'::timestamptz AND at < '2026-12-01T15:00:00.000Z'::timestamptz AND b < '2026-12-01T15:00:00.000Z'::timestamptz");
  assert.equal(fillPeriod("SELECT 1 AS value", from, to), "SELECT 1 AS value");
});

t("V1 값 — value 칸 · 없으면 segment 가 아닌 첫 칸 · 글로 온 수 · bigint", () => {
  assert.deepEqual(pointsOf("numeric", ["n", "value"], [[1, "12.5"]]), { points: [{ segment: "", value: 12.5 }] });
  assert.deepEqual(pointsOf("numeric", ["count"], [["7"]]), { points: [{ segment: "", value: 7 }] });
  assert.deepEqual(pointsOf("numeric", ["count"], [[BigInt(9)]]), { points: [{ segment: "", value: 9 }] });
  assert.deepEqual(pointsOf("completion", ["value"], [["t"]]), { points: [{ segment: "", done: true }] });
  assert.deepEqual(pointsOf("completion", ["value"], [[false]]), { points: [{ segment: "", done: false }] });
  assert.deepEqual(pointsOf("evidence", ["value"], [["knowledge:abc"]]), { points: [{ segment: "", evidence_ref: "knowledge:abc" }] });
});
t("V2 나눈 축 — 줄마다 · null 은 '' · 같은 축 두 번은 고장", () => {
  assert.deepEqual(pointsOf("numeric", ["segment", "value"], [["a", 1], ["b", "2"], [null, 3]]),
    { points: [{ segment: "a", value: 1 }, { segment: "b", value: 2 }, { segment: "", value: 3 }] });
  assert.ok("error" in pointsOf("numeric", ["segment", "value"], [["a", 1], ["a", 2]]));
});
t("V3 고장 — 줄 없음 · 수가 아님 · 참거짓 아님 · 빈 증거 · 모르는 종류 · 값 칸 없음", () => {
  const err = (r: ReturnType<typeof pointsOf>): string => ("error" in r ? r.error : "");
  assert.match(err(pointsOf("numeric", ["value"], [])), /결과 없음/);
  assert.match(err(pointsOf("numeric", ["value"], [["abc"]])), /수가 아닌/);
  assert.match(err(pointsOf("numeric", ["value"], [[null]])), /수가 아닌/);
  assert.match(err(pointsOf("numeric", ["value"], [[""]])), /수가 아닌/);
  assert.match(err(pointsOf("completion", ["value"], [["maybe"]])), /참 · 거짓/);
  assert.match(err(pointsOf("evidence", ["value"], [["  "]])), /비었/);
  assert.match(err(pointsOf("ratio", ["value"], [[1]])), /알 수 없는/);
  assert.match(err(pointsOf("numeric", ["segment"], [["a"]])), /값 칸이 없/);
});
t("V4 경계 — 나눈 축 200개까지 · segment 가 없으면 첫 줄만", () => {
  const rows = Array.from({ length: 205 }, (_, i) => [`s${i}`, i]);
  const r = pointsOf("numeric", ["segment", "value"], rows);
  assert.ok("points" in r && r.points.length === 200);
  assert.deepEqual(pointsOf("numeric", ["value"], [[1], [2]]), { points: [{ segment: "", value: 1 }] });
});
t("D1 정한 신원 — defined_by · 변경안이면 낸 쪽 · 첫 판이면 지표를 만든 쪽", () => {
  assert.equal(definerOf({ defined_by: "m-a", change_request_id: 3, proposed_by: "m-b", created_by: "m-c" }), "m-a");
  assert.equal(definerOf({ defined_by: null, change_request_id: 3, proposed_by: "m-b", created_by: "m-c" }), "m-b");
  assert.equal(definerOf({ defined_by: null, change_request_id: null, proposed_by: null, created_by: "m-c" }), "m-c");
});
console.log(`\n${pass} passed`);
