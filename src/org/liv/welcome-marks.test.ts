// 처음 설정 완료 표식의 진행 표식(org/liv/welcome-marks.ts) — 값으로 잠근다(#4213 T13 · 격리 리뷰 2026-10-17).
//
//  사양 — 엣지 표:
//   K1 앞선 welcome 없음 · 세션 없음          → 옮길 것 없음(새 갈래·빈 표식으로 시작)
//   K2 같은 세션을 다시 쓴다                   → 진행 표식 다섯과 갈래를 옮긴다
//   K3 T13 전에 끝낸 사람(갈래 없음)이 다시 반영 → 갈래를 «처음 연결» 로 바꾸지 않는다(2턴이 90분 늦지 않게)
//   D1 처음 수집 끝 — 처음 설정을 끝낸 칸 없음  → 찍을 자리가 없다
//   D2 처음 수집 끝 — 처음 찍음                → 그 시각
//   D3 처음 수집 끝 — 이미 찍힘                → 처음 시각을 지킨다(밀리지 않는다)
import test from "node:test";
import assert from "node:assert/strict";
import { carryWelcomeProgress, composeWelcomeMarks } from "./welcome-marks.js";
import { withCollectDone, withUploadDone } from "../store/members.js";

const W = (o: Record<string, unknown> = {}) => ({ done_at: "2026-10-17T00:00:00.000Z", ...o }) as never;

test("K1 앞선 welcome 없음 · 세션 없음 — 옮길 것 없음", () => {
  assert.deepEqual(carryWelcomeProgress(null), {});
  assert.deepEqual(carryWelcomeProgress(undefined), {});
  assert.deepEqual(carryWelcomeProgress(W({ session_id: null, collect_done_at: "x", flow: "connect" })), {}, "세션이 없으면 새로 연다 — 옛 표식을 끌고 가지 않는다");
});

test("K2 같은 세션을 다시 쓴다 — 진행 표식 다섯과 갈래를 옮긴다", () => {
  const prior = W({ session_id: "s1", flow: "connect", collect_done_at: "c", distill_at: "d", distill_gave_up_at: null, distill_note: "n", distill_reopened_at: "r", stage: "company" });
  assert.deepEqual(carryWelcomeProgress(prior),
    { flow: "connect", collect_done_at: "c", upload_started_at: null, upload_done_at: null, distill_at: "d", distill_gave_up_at: null, distill_note: "n", distill_reopened_at: "r" });
});

test("K4 (#5060) 같은 세션을 다시 쓰면 올리기 표식도 옮긴다 — 안 옮기면 2턴이 끝난 올리기를 다시 기다린다", () => {
  const c = carryWelcomeProgress(W({ session_id: "s1", upload_started_at: "a", upload_done_at: "b" }));
  assert.equal(c.upload_started_at, "a"); assert.equal(c.upload_done_at, "b");
});

test("K5 (#5060) 합성 — 갈래·2턴 표식은 옮겨 실은 것이, 이번에 새로 올린 파일의 표식은 새 값이 이긴다", () => {
  const keep = carryWelcomeProgress(W({ session_id: "s1", flow: "connect", distill_at: "d" }));
  const withNew = composeWelcomeMarks({ flow: "files" as const, upload_started_at: "n1", upload_done_at: null }, keep);
  assert.equal(withNew.flow, "connect", "같은 세션을 다시 쓰면 그 세션의 갈래");
  assert.equal(withNew.distill_at, "d");
  assert.equal(withNew.upload_started_at, "n1", "★ 새로 올린 파일의 표식이 옛 빈 값에 덮인다 — 2턴이 그 올리기를 모른다");
  const noNew = composeWelcomeMarks({ flow: null, upload_started_at: null, upload_done_at: null },
    carryWelcomeProgress(W({ session_id: "s1", upload_started_at: "o1", upload_done_at: "o2" })));
  assert.equal(noNew.upload_started_at, "o1", "이번에 안 올렸으면 옛 표식을 지킨다");
  assert.deepEqual(composeWelcomeMarks({ flow: "files" as const, upload_started_at: "n", upload_done_at: "m" }, {}),
    { flow: "files", upload_started_at: "n", upload_done_at: "m" }, "옮길 것이 없으면 새 값 그대로");
});

test("E1~E3 (#5060) 올리기 끝 — 시작한 적 없으면 안 찍고 · 처음 시각만", () => {
  const at = new Date("2026-10-27T03:00:00.000Z");
  assert.equal(withUploadDone(null, at), null, "E1 칸 없음");
  const never = W();
  assert.equal(withUploadDone(never, at), never, "E2 시작한 적 없는 올리기는 끝낼 것도 없다");
  assert.equal(withUploadDone(W({ upload_started_at: "s" }), at)?.upload_done_at, "2026-10-27T03:00:00.000Z", "E3 처음 찍음");
  const first = W({ upload_started_at: "s", upload_done_at: "2026-10-27T01:00:00.000Z" });
  assert.equal(withUploadDone(first, at), first, "E3′ 이미 찍힌 표식은 그대로");
});

test("K3 갈래가 없던 사람이 다시 반영해도 «처음 연결» 로 바뀌지 않는다", () => {
  const merged = { flow: "connect", ...carryWelcomeProgress(W({ session_id: "s-old" })) };
  assert.equal(merged.flow, undefined, "옛 세션에 «처음 연결» 갈래가 새로 찍힌다 — 아무도 처음 수집 끝을 안 찍어 2턴이 90분 늦는다");
  assert.equal(JSON.parse(JSON.stringify(merged)).flow, undefined, "저장된 값에도 갈래가 없다");
});

test("D1~D3 처음 수집 끝 — 칸이 없으면 그대로 · 처음 시각만", () => {
  const at = new Date("2026-10-17T03:00:00.000Z");
  assert.equal(withCollectDone(null, at), null, "D1");
  assert.equal(withCollectDone(W(), at)?.collect_done_at, "2026-10-17T03:00:00.000Z", "D2");
  const first = W({ collect_done_at: "2026-10-17T01:00:00.000Z" });
  assert.equal(withCollectDone(first, at), first, "D3 이미 찍힌 표식은 그대로(같은 값)");
});

test("K5 (#6933) 받았는지 확인하는 중인 지시도 옮긴다 — 안 옮기면 리브가 받기 전에 시작했다고 말한다", () => {
  const distill_sent = { run: "s1", outbox: 2 };
  assert.deepEqual(carryWelcomeProgress(W({ session_id: "s1", distill_at: "d", distill_sent })).distill_sent, distill_sent);
  assert.equal("distill_sent" in carryWelcomeProgress(W({ session_id: "s1", distill_at: "d", distill_sent: null })), false);
});
