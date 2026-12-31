// 가져오기 연결 한 칸의 끝 · 턴 끝 판정(상민 2026-12-17 «PostgreSQL 에서 여기서 멈출게요 눌렀는데 도우미가 끝나 버림 · 뒤에 앱 많이 남았는데»
//  · «선택지는 항상 사람에게 표시») — sessions/connect-step.ts 의 순수 판정과 기억.
//  실행: npm run build && node dist/sessions/connect-step.test.js
//  red 입증(신규 판정이라 mutation — 고친 뒤 되돌렸다): ① 끝이 지금 칸보다 이른지 안 보면(앞 칸의 끝이 이 칸의 끝이 됨) T3 · M3 빨강
//   ② 열린 물음을 안 보면 T4 빨강 ③ 넘김 대기를 안 보면 T5 빨강 ④ 열쇠에 사람을 안 넣으면 M4 빨강.
//
//  엣지 표(행마다 단언)
//   T1  창이 맡긴 칸이 없다 → 둔다(no-step) — 가져오기가 아닌 세션 · 차례 없는 연결 · 기억을 잃은 게이트웨이
//   T2  ★ 이 칸의 끝을 알렸다 → 둔다(ended) — 같은 시각도 이 칸의 끝
//   T3  ★ 끝이 이 칸보다 이르다(앞 칸의 끝) → 이 칸의 끝이 아니다 → 붙든다
//   T4  ★ 요청 카드(열린 물음)가 있다 → 둔다(ask-open) — 사람이 창에서 답한다
//   T5  로그인 넘김을 기다린다 → 둔다(handoff)
//   T6  ★ 칸이 열려 있고 끝 · 물음 · 넘김이 없다 → 붙든다(open-step) — 말로만 묻고 끝낸 턴 · 말로만 «멈췄어요» 한 턴
//   M1  칸을 적으면 그 칸이 읽힌다(끝은 없다)
//   M2  끝을 적으면 그 칸의 끝으로 읽힌다(이름이 붙는다 · 까닭은 한 줄)
//   M3  ★ 끝 뒤에 새 칸을 맡기면 앞 칸의 끝은 새 칸의 끝이 아니다
//   M4  ★ 열쇠가 다르면(다른 사람 · 다른 세션 · 다른 워크스페이스) 칸이 없다
//   M5  6시간 지난 칸은 잊는다(경계 직전은 남는다)
//   M6  ★ 다음 지시(처음 설정의 정리 지시)가 들어가면 칸을 걷는다 — 창이 «연결됨» 으로 스스로 넘긴 마지막 칸이 정리 지시의 턴을 붙들지 않게
//   C1  화면이 보낸 칸 다듬기 — 이름이 없으면 칸이 아니다 · 공백 정리 · 남은 칸은 글자만 · 상한
//   S1  ★ 같은 앱인가 — 띄어쓰기 · 문장부호 · 대소문자만 걷고 똑같아야 같다. 품는 이름(PostgreSQL ⊂ Cloud SQL for PostgreSQL)은 다른 앱 · 빈 이름은 다르다(격리 리뷰)
//   R1  붙들 때의 말 — 칸 이름 · 남은 칸 · 세 갈래(요청 카드 · done · skipped)를 싣는다 / 남은 칸이 없을 때의 말
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cleanStep, connectHoldReason, connectTurnVerdict, dropStep, noteStepEnded, noteStepSent, resetConnectSteps, sameStepApp, stepKey, stepStateOf,
  STEP_LABEL_MAX, STEP_LEFT_MAX, STEP_MEMO_MS, type StepEnd, type StepNow,
} from "./connect-step.js";

let pass = 0, fail = 0;
const t = (name: string, fn: () => void) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n")[0]}`); }
};

const step = (at: number, label = "PostgreSQL", left: string[] = ["MySQL", "Google Cloud SQL"]): StepNow => ({ label, left, at });
const end = (at: number, outcome: StepEnd["outcome"] = "skipped"): StepEnd => ({ outcome, why: "", label: "PostgreSQL", at });

t("T1 창이 맡긴 칸이 없다 → 둔다(no-step)", () => {
  assert.deepEqual(connectTurnVerdict({ step: null, ended: null, openAsks: 0, handoffWait: false }), { hold: false, why: "no-step" });
  assert.deepEqual(connectTurnVerdict({ step: null, ended: end(5), openAsks: 0, handoffWait: false }), { hold: false, why: "no-step" });
});
t("T2 ★ 이 칸의 끝을 알렸다 → 둔다(ended) — 같은 시각도 이 칸의 끝이다", () => {
  assert.deepEqual(connectTurnVerdict({ step: step(100), ended: end(150), openAsks: 0, handoffWait: false }), { hold: false, why: "ended" });
  assert.deepEqual(connectTurnVerdict({ step: step(100), ended: end(100, "done"), openAsks: 0, handoffWait: false }), { hold: false, why: "ended" });
});
t("T3 ★ 끝이 이 칸보다 이르다(앞 칸의 끝) → 붙든다", () => {
  assert.deepEqual(connectTurnVerdict({ step: step(100), ended: end(99), openAsks: 0, handoffWait: false }), { hold: true, why: "open-step" });
});
t("T4 ★ 요청 카드가 열려 있다 → 둔다(ask-open)", () => {
  assert.deepEqual(connectTurnVerdict({ step: step(100), ended: null, openAsks: 1, handoffWait: false }), { hold: false, why: "ask-open" });
});
t("T5 로그인 넘김을 기다린다 → 둔다(handoff)", () => {
  assert.deepEqual(connectTurnVerdict({ step: step(100), ended: null, openAsks: 0, handoffWait: true }), { hold: false, why: "handoff" });
});
t("T6 ★ 칸이 열려 있고 끝 · 물음 · 넘김이 없다 → 붙든다(open-step)", () => {
  assert.deepEqual(connectTurnVerdict({ step: step(100), ended: null, openAsks: 0, handoffWait: false }), { hold: true, why: "open-step" });
});

t("M1 칸을 적으면 그 칸이 읽힌다(끝은 없다)", () => {
  resetConnectSteps();
  const k = stepKey("t1", "u1", "box-u1-a");
  noteStepSent(k, { label: "PostgreSQL", left: ["MySQL"] }, 1_000);
  assert.deepEqual(stepStateOf(k, 1_001), { step: { label: "PostgreSQL", left: ["MySQL"], at: 1_000 }, ended: null });
});
t("M2 끝을 적으면 그 칸의 끝으로 읽힌다(이름이 붙는다 · 까닭은 한 줄로)", () => {
  resetConnectSteps();
  const k = stepKey("t1", "u1", "box-u1-a");
  noteStepSent(k, { label: "PostgreSQL", left: ["MySQL"] }, 1_000);
  noteStepEnded(k, { outcome: "skipped", why: " 회사 안에서만\n접속 " }, 2_000);
  assert.deepEqual(stepStateOf(k, 2_001).ended, { outcome: "skipped", why: "회사 안에서만 접속", label: "PostgreSQL", at: 2_000 });
});
t("M3 ★ 끝 뒤에 새 칸을 맡기면 앞 칸의 끝은 새 칸의 끝이 아니다", () => {
  resetConnectSteps();
  const k = stepKey("t1", "u1", "box-u1-a");
  noteStepSent(k, { label: "PostgreSQL", left: ["MySQL"] }, 1_000);
  noteStepEnded(k, { outcome: "skipped" }, 2_000);
  noteStepSent(k, { label: "MySQL", left: [] }, 3_000);
  const s = stepStateOf(k, 3_001);
  assert.equal(s.step?.label, "MySQL");
  assert.equal(s.ended, null, "★ 앞 칸(PostgreSQL)의 건너뜀이 MySQL 의 끝으로 읽혔다 — 창이 MySQL 까지 건너뛴다");
});
t("M4 ★ 열쇠가 다르면 칸이 없다(다른 사람 · 세션 · 워크스페이스)", () => {
  resetConnectSteps();
  noteStepSent(stepKey("t1", "u1", "box-u1-a"), { label: "PostgreSQL", left: [] }, 1_000);
  for (const k of [stepKey("t1", "u2", "box-u1-a"), stepKey("t1", "u1", "box-u1-b"), stepKey("t2", "u1", "box-u1-a")]) {
    assert.deepEqual(stepStateOf(k, 1_001), { step: null, ended: null }, `열쇠 ${k} 가 남의 칸을 읽었다`);
  }
});
t("M5 6시간 지난 칸은 잊는다 — 경계 직전은 남고 경계에서 잊는다", () => {
  resetConnectSteps();
  const k = stepKey("t1", "u1", "box-u1-a");
  noteStepSent(k, { label: "PostgreSQL", left: [] }, 0);
  assert.ok(stepStateOf(k, STEP_MEMO_MS - 1).step, "경계 직전에 잊었다");
  assert.equal(stepStateOf(k, STEP_MEMO_MS).step, null, "6시간이 지났는데 남아 있다");
});
t("M6 ★ 다음 지시가 들어가면 칸을 걷는다(처음 설정의 정리 지시) — 그 뒤 턴은 붙들 칸이 없다 · 정리 지시를 넣은 뒤 걷는다(배선)", () => {
  resetConnectSteps();
  const k = stepKey("t1", "u1", "box-u1-a");
  noteStepSent(k, { label: "슬랙", left: [] }, 1_000);
  dropStep(k);
  assert.deepEqual(stepStateOf(k, 1_001), { step: null, ended: null });
  assert.deepEqual(connectTurnVerdict({ ...stepStateOf(k, 1_001), openAsks: 0, handoffWait: false }), { hold: false, why: "no-step" });
  const sweep = readFileSync(new URL("../../src/org/liv/second-turn-sweep.ts", import.meta.url), "utf8");
  assert.match(sweep, /deliverPrompt\(sid, prompt, \{ source: "collect" \}\)\);[\s\S]{0,400}?dropStep\(stepKey\(String\(currentTenant\(\)\?\.id \?\? ""\), c\.id, sid\)\)/,
    "★ 정리 지시(2턴)를 넣은 뒤 가져오기 칸을 걷지 않는다 — 그 턴의 끝을 지난 칸으로 붙든다");
});
t("C1 화면이 보낸 칸 다듬기", () => {
  assert.equal(cleanStep(null), null);
  assert.equal(cleanStep("PostgreSQL"), null, "글자 하나를 칸으로 쳤다");
  assert.equal(cleanStep({ left: ["MySQL"] }), null, "이름이 없는데 칸으로 쳤다");
  assert.equal(cleanStep({ label: "   " }), null);
  assert.deepEqual(cleanStep({ label: " Amazon RDS ·\n Aurora ", left: ["MySQL", "", 3, null, " 슬랙 "] }), { label: "Amazon RDS · Aurora", left: ["MySQL", "슬랙"] });
  const long = cleanStep({ label: "가".repeat(200), left: Array.from({ length: 50 }, (_, i) => `앱${i}`) })!;
  assert.equal(long.label.length, STEP_LABEL_MAX);
  assert.equal(long.left.length, STEP_LEFT_MAX);
  assert.deepEqual(cleanStep({ label: "MySQL", left: "PostgreSQL" }), { label: "MySQL", left: [] }, "남은 칸이 배열이 아닌데 받았다");
});
t("S1 ★ 같은 앱인가 — 띄어쓰기 · 문장부호 · 대소문자만 걷고 똑같아야 같다(품는 이름은 다른 앱)", () => {
  assert.equal(sameStepApp("postgresql", "PostgreSQL"), true);
  assert.equal(sameStepApp("amazon-rds·aurora", "Amazon RDS · Aurora"), true);
  assert.equal(sameStepApp(" 깃허브 ", "깃허브"), true);
  assert.equal(sameStepApp("PostgreSQL", "Cloud SQL for PostgreSQL"), false, "★ 앞 칸(PostgreSQL)의 늦은 끝이 이름을 품는 다음 칸에 붙는다 — 창이 그 칸까지 건너뛴다");
  assert.equal(sameStepApp("Claude 자료 정리 승인", "Claude"), false, "★ 품는 이름을 같은 앱으로 쳤다");
  assert.equal(sameStepApp("postgres", "PostgreSQL"), false, "줄인 이름은 409 로 정확한 이름을 받는다");
  assert.equal(sameStepApp("Amazon RDS", "Amazon RDS · Aurora"), false);
  assert.equal(sameStepApp("MySQL", "PostgreSQL"), false);
  assert.equal(sameStepApp("", "PostgreSQL"), false, "빈 이름을 같은 앱으로 쳤다");
  assert.equal(sameStepApp(" · ", "PostgreSQL"), false);
});
t("R1 붙들 때의 말 — 칸 이름 · 남은 칸 · 세 갈래", () => {
  const r = connectHoldReason({ label: "PostgreSQL", left: ["MySQL", "Google Cloud SQL"] });
  assert.match(r, /«PostgreSQL — 확인이 필요해요»/);
  assert.match(r, /남은 앱\(MySQL · Google Cloud SQL\)으로 넘어가지 못한 채 멈춥니다/);
  assert.match(r, /session_ask_choice/, "물음은 요청 카드로 — 이 길을 안 알린다");
  assert.match(r, /allow_other/, "짧은 글(접속 주소)도 카드로 받는 길을 안 알린다");
  assert.match(r, /session_connect_step \{ app:"PostgreSQL", outcome:"done" \}/);
  assert.match(r, /session_connect_step \{ app:"PostgreSQL", outcome:"skipped", why:/);
  assert.match(r, /사람은 이 대화를 보지 않고 가져오기 창만 봅니다/);
  assert.match(connectHoldReason({ label: "MySQL", left: [] }), /이 칸에서 멈춘 채 남습니다/);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
