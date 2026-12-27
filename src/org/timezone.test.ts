// 글에 적는 시각(#5244 · #6777) — 순수. 틀리면 증류하는 AI 가 UTC 를 현지 시각으로 읽어 문서의 날짜가 밀린다.
import test from "node:test";
import assert from "node:assert/strict";
import { zonedStamp } from "./timezone.js";

const SEOUL = "Asia/Seoul";

test("시각은 분까지, 시간대와 함께 적는다. DB 가 준 Date 도 글로 온 시각도 같다", () => {
  for (const at of [new Date("2026-12-23T05:18:44.123Z"), "2026-12-23T05:18:44.123Z", "2026-12-23T14:18:44+09:00"]) {
    assert.equal(zonedStamp(at, SEOUL), "2026-12-23 14:18 (Asia/Seoul)");
  }
});

test("화요일과 목요일도 온전하다 — 요일 이름의 T 가 지워지던 자리", () => {
  assert.equal(zonedStamp(new Date("2026-12-22T10:25:59Z"), SEOUL), "2026-12-22 19:25 (Asia/Seoul)");
  assert.equal(zonedStamp(new Date("2026-12-24T10:25:59Z"), SEOUL), "2026-12-24 19:25 (Asia/Seoul)");
});

test("날짜는 그 시간대의 날짜다 — 한국의 0~9시는 UTC 로 전날이고, 자정은 24시가 아니라 0시다", () => {
  assert.equal(zonedStamp("2026-11-01T14:59:59Z", SEOUL), "2026-11-01 23:59 (Asia/Seoul)");
  assert.equal(zonedStamp("2026-11-01T15:00:00Z", SEOUL), "2026-11-02 00:00 (Asia/Seoul)");
  assert.equal(zonedStamp("2026-11-01T23:59:00Z", SEOUL), "2026-11-02 08:59 (Asia/Seoul)");
  assert.equal(zonedStamp("2026-11-02T00:00:00Z", SEOUL), "2026-11-02 09:00 (Asia/Seoul)");
  assert.equal(zonedStamp("2026-11-02T03:30:00Z", "America/New_York"), "2026-11-01 22:30 (America/New_York)");
});

test("서버의 시간대를 타지 않는다", () => {
  const before = process.env.TZ;
  try {
    for (const tz of ["UTC", "Asia/Seoul", "America/New_York"]) {
      process.env.TZ = tz;
      assert.equal(zonedStamp(new Date("2026-12-23T05:18:00Z"), SEOUL), "2026-12-23 14:18 (Asia/Seoul)", `서버 ${tz}`);
    }
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
});

test("시각이 없거나 읽을 수 없으면 빈 글이다", () => {
  for (const at of [null, undefined, "", "시각 아님", new Date(NaN)]) assert.equal(zonedStamp(at, SEOUL), "", String(at));
});
