// 넘김 대기 표시(#5999 · 2026-12-14 격리 리뷰) — 서버의 browser_handoff 가 적고 연결 도우미 닫기 판정이 읽는다.
//  실행: npm run build && node dist/sessions/handoff-wait.test.js
//  red 입증(mutation — dist 를 잠깐 바꿔 돌리고 되돌렸다): waiting 결과를 안 적음 → L2 · 끝난 결과에서 안 지움 → L3 · 상한 비교 제거 → L4 ·
//   세션을 열쇠에서 뺌 → L5 · 호출 중 표시 제거 → L1
//
//  엣지 표(행마다 단언)
//   L1 호출이 도는 동안은 대기 중 · 끝나면(done) 아니다
//   L2 ★ «아직 하는 중»(waiting:true)으로 돌아오면 그 세션은 대기 중으로 남는다 — AI 가 다시 부르지 않아도
//   L3 ★ done · declined · 시간 초과(단추를 거둠)로 끝나면 표시가 지워진다 · 다시 waiting 이면 다시 선다
//   L4 ★ 상한(10분 — 2026-12-15 윤상민 «3번은 10분으로» · 종전 60분) — 마지막 «아직 하는 중» 에서 상한 1ms 전까지 대기 · 상한이면 아니다 ·
//        다시 waiting 이면 시각이 새로 선다
//   L5 다른 세션 · 다른 워크스페이스에는 서지 않는다 · 세션 밖 호출(빈 세션)은 아무것도 안 적는다
//   L6 호출이 실패하면(끝 함수를 결과 없이 부름) 앞서 선 표시는 그대로다 · 끝 함수를 두 번 불러도 한 번만 센다
//   L7 탭이 둘 — 하나가 끝나도 다른 탭이 기다리면 대기 중 · 답에 탭이 없으면 AI 가 준 탭으로 적는다
import assert from "node:assert/strict";
import { HANDOFF_WAIT_MAX_MS, beginHandoffCall, handoffStillWaiting, handoffWaiting, resetHandoffWait } from "./handoff-wait.js";

let pass = 0, fail = 0;
const t = (name: string, fn: () => void) => {
  resetHandoffWait();
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n")[0]}`); }
};
const T = 1_800_000_000_000;
const WAIT = { tab: "1", done: false, waiting: true };

t("L1 호출이 도는 동안은 대기 중 · 끝나면(done) 아니다", () => {
  assert.equal(handoffWaiting("ws", "box-a", T), false);
  const end = beginHandoffCall("ws", "box-a", "", T);
  assert.equal(handoffWaiting("ws", "box-a", T + 30_000), true, "사람이 지금 하고 있는데 대기 중이 아니다");
  end({ tab: "1", done: true }, T + 40_000);
  assert.equal(handoffWaiting("ws", "box-a", T + 40_000), false);
});

t("L2 ★ «아직 하는 중» 으로 돌아오면 그 세션은 대기 중으로 남는다", () => {
  beginHandoffCall("ws", "box-a", "", T)(WAIT, T + 50_000);
  assert.equal(handoffWaiting("ws", "box-a", T + 50_000), true, "★ 단추가 떠 있는데 대기 중이 아니다");
  assert.equal(handoffWaiting("ws", "box-a", T + 50_000 + 9 * 60_000), true, "AI 가 다시 부르지 않은 채 9분 — 사람은 아직 로그인 중일 수 있다");
  assert.deepEqual([handoffStillWaiting(WAIT), handoffStillWaiting({ done: true }), handoffStillWaiting({ waiting: "true" }), handoffStillWaiting(null)], [true, false, false, false]);
});

t("L3 ★ done · declined · 시간 초과로 끝나면 표시가 지워진다 · 다시 waiting 이면 다시 선다", () => {
  for (const fin of [{ tab: "1", done: true }, { tab: "1", done: false, declined: true }, { tab: "1", done: false, timeout: true }]) {
    resetHandoffWait();
    beginHandoffCall("ws", "box-a", "", T)(WAIT, T + 50_000);
    beginHandoffCall("ws", "box-a", "", T + 51_000)(fin, T + 60_000);
    assert.equal(handoffWaiting("ws", "box-a", T + 60_000), false, `★ 넘김이 끝났는데(${JSON.stringify(fin)}) 표시가 남았다`);
  }
  beginHandoffCall("ws", "box-a", "", T + 70_000)(WAIT, T + 120_000);
  assert.equal(handoffWaiting("ws", "box-a", T + 120_000), true);
});

t("L4 ★ 상한 — 1ms 전까지 대기 · 상한이면 아니다 · 다시 waiting 이면 시각이 새로 선다", () => {
  //  상한은 10분이다(2026-12-15 결정 — 종전 60분). 사람을 기다리다 떠난 도우미를 한 시간 붙잡지 않는다.
  assert.equal(HANDOFF_WAIT_MAX_MS, 10 * 60_000);
  beginHandoffCall("ws", "box-a", "", T)(WAIT, T + 50_000);
  assert.equal(handoffWaiting("ws", "box-a", T + 50_000 + HANDOFF_WAIT_MAX_MS - 1), true);
  assert.equal(handoffWaiting("ws", "box-a", T + 50_000 + HANDOFF_WAIT_MAX_MS), false, "★ 상한이 지났는데 표시가 세션을 붙든다");
  //  상한 안에(8분쯤) 다시 «아직 하는 중» 을 봤다 — 처음 표시의 상한 시각에도 아직 대기 중이다(시각이 새로 섰다).
  beginHandoffCall("ws", "box-a", "", T + 450_000)(WAIT, T + 500_000);
  assert.equal(handoffWaiting("ws", "box-a", T + 50_000 + HANDOFF_WAIT_MAX_MS), true, "다시 «아직 하는 중» 을 봤는데 시각이 안 새로 섰다");
  assert.equal(handoffWaiting("ws", "box-a", T + 500_000 + HANDOFF_WAIT_MAX_MS), false, "새로 선 시각에서도 상한이 지나면 힘을 잃는다");
  //  호출 중 표시도 같은 상한을 넘기면 힘을 잃는다(끝 함수가 영영 안 불린 호출)
  resetHandoffWait();
  beginHandoffCall("ws", "box-b", "", T);
  assert.equal(handoffWaiting("ws", "box-b", T + HANDOFF_WAIT_MAX_MS), false);
});

t("L5 다른 세션 · 다른 워크스페이스에는 서지 않는다 · 세션 밖 호출은 아무것도 안 적는다", () => {
  beginHandoffCall("ws", "box-a", "", T)(WAIT, T + 50_000);
  assert.equal(handoffWaiting("ws", "box-b", T + 50_000), false, "★ 다른 세션에 표시가 섰다");
  assert.equal(handoffWaiting("ws2", "box-a", T + 50_000), false, "다른 워크스페이스에 표시가 섰다");
  beginHandoffCall("ws", "", "", T)(WAIT, T + 50_000);
  assert.equal(handoffWaiting("ws", "", T + 50_000), false);
});

t("L6 호출이 실패하면 앞서 선 표시는 그대로다 · 끝 함수를 두 번 불러도 한 번만 센다", () => {
  beginHandoffCall("ws", "box-a", "", T)(WAIT, T + 50_000);
  const end = beginHandoffCall("ws", "box-a", "", T + 51_000);
  end(undefined, T + 52_000);   // 화면이 없다 · 탭이 닫혔다 — 모른다
  assert.equal(handoffWaiting("ws", "box-a", T + 52_000), true, "실패한 호출이 앞서 선 대기 표시를 지웠다");
  //  겹친 호출 둘 — 하나의 끝을 두 번 불러도 다른 하나는 아직 도는 중이다
  resetHandoffWait();
  const e1 = beginHandoffCall("ws", "box-c", "", T), e2 = beginHandoffCall("ws", "box-c", "", T);
  e1({ tab: "1", done: true }, T + 1); e1({ tab: "1", done: true }, T + 2);
  assert.equal(handoffWaiting("ws", "box-c", T + 3), true, "끝 함수를 두 번 불러 도는 호출까지 지웠다");
  e2({ tab: "1", done: true }, T + 4);
  assert.equal(handoffWaiting("ws", "box-c", T + 5), false);
});

t("L7 탭이 둘 — 하나가 끝나도 다른 탭이 기다리면 대기 중 · 답에 탭이 없으면 AI 가 준 탭으로 적는다", () => {
  beginHandoffCall("ws", "box-a", "1", T)({ tab: "1", done: false, waiting: true }, T + 50_000);
  beginHandoffCall("ws", "box-a", "2", T)({ tab: 2, done: false, waiting: true }, T + 50_000);
  beginHandoffCall("ws", "box-a", "1", T + 51_000)({ tab: "1", done: true }, T + 60_000);
  assert.equal(handoffWaiting("ws", "box-a", T + 60_000), true, "다른 탭이 아직 기다리는데 표시가 지워졌다");
  beginHandoffCall("ws", "box-a", "2", T + 61_000)({ done: true }, T + 70_000);   // 답에 탭이 없다 — 준 탭(2)으로
  assert.equal(handoffWaiting("ws", "box-a", T + 70_000), false);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
