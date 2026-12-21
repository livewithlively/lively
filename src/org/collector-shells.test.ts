// 쓰지 않는 수집기 빈 칸 정리 — 순수부(org/collector-shells.ts) 사양 (#6533 · 윤상민 2026-12-17
//  «슬랙 보면 가져오기에는 수집 꺼짐 같은 내용 없는데 수집기엔 토큰 넣어야 된다 해 ; 이거 싱크 맞게 고쳐줘»).
//  실행: npm run build && node dist/org/collector-shells.test.js
//
//  엣지 표(입력 → 기대)
//   S1  프로비저너 빈 칸(slack · '_' · 꺼짐 · 설정/토큰 {} · 돈 적 없음) + 그 뒤에 생긴 리브 칸(token_source) → 지운다
//   S2  리브 칸이 빈 칸보다 먼저 생겼다(가져오기 연결 뒤에 사람이 새로 만든 빈 칸) → 둔다
//   S3  생긴 때가 같다 → 둔다(«나중» 이 아니다 — 경계)
//   S4  리브 칸이 다른 프리셋에만 있다 → 둔다
//   S5  리브 칸이 없다(가져오기로 연결하지 않았다) → 둔다
//   S6  켜져 있다 → 둔다
//   S7  토큰이 하나라도 있다 → 둔다 · 토큰 칸 값이 빈 글자 · 공백 · null 뿐이면 빈 것으로 본다(지운다)
//   S8  자기에게 토큰 출처가 있다(그 자신이 리브 칸) → 둔다 · 공백뿐인 출처는 없는 것
//   S9  설정 칸에 값이 있다(사람이 범위를 적었다) → 둔다 · 빈 글자 값만 있으면 지운다
//   S10 한 번이라도 돌았다 → 둔다
//   S11 첫 인스턴스 자리('_')가 아니다 → 둔다
//   S12 생긴 때를 모른다(읽을 수 없는 값 — 빈 칸 쪽 · 리브 칸 쪽) → 둔다
//   S13 설정·토큰이 객체가 아니다(배열 · 글자 — 깨진 행) → 둔다 · null 은 빈 것
//   S14 리브 칸이 꺼져 있어도 넘겨받은 것으로 본다 → 지운다
//   S15 여러 프리셋이 섞여도 해당하는 것만 · 받은 순서대로
//   S16 생긴 때의 꼴 — Date · ISO 글자 · 밀리초 숫자 모두 읽는다
//   S17 빈 목록 → 빈 결과
import assert from "node:assert/strict";
import { isUntouchedShell, shellsToPrune, type ShellCandidate } from "./collector-shells.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

const T0 = "2026-12-01T00:00:00.000Z";   // 프로비저닝 때
const T1 = "2026-12-05T00:00:00.000Z";   // 가져오기 연결 때
const T2 = "2026-12-09T00:00:00.000Z";   // 그 뒤

/** 프로비저너가 심은 빈 칸 그대로. */
const shell = (o: Partial<ShellCandidate> = {}): ShellCandidate => ({
  id: 1, preset_key: "slack", instance_key: "_", enabled: false, config: {}, secrets: {}, created_at: T0, ran: false, ...o,
});
/** 가져오기 연결로 리브가 만든 칸. */
const liv = (o: Partial<ShellCandidate> = {}): ShellCandidate => ({
  id: 2, preset_key: "slack", instance_key: "lively-search:ysm3432", enabled: true,
  config: { token_source: "member:ysm3432" }, secrets: {}, created_at: T1, ran: true, ...o,
});

t("S1 프로비저너 빈 칸 + 그 뒤에 생긴 리브 칸 → 지운다", () => {
  assert.equal(isUntouchedShell(shell()), true);
  assert.deepEqual(shellsToPrune([shell(), liv()]), [1]);
  //  봇 칸(token_source=bot)도 리브 칸이다.
  assert.deepEqual(shellsToPrune([shell(), liv({ id: 3, instance_key: "lively-bot", config: { token_source: "bot" } })]), [1]);
});

t("S2 리브 칸이 먼저 생겼다(연결 뒤에 사람이 만든 빈 칸) → 둔다", () => {
  assert.deepEqual(shellsToPrune([shell({ created_at: T2 }), liv()]), []);
});

t("S3 생긴 때가 같다 → 둔다(경계)", () => {
  assert.deepEqual(shellsToPrune([shell({ created_at: T1 }), liv({ created_at: T1 })]), []);
});

t("S4 리브 칸이 다른 프리셋에만 있다 → 둔다", () => {
  assert.deepEqual(shellsToPrune([shell(), liv({ preset_key: "notion", config: { token_source: "org:abc" } })]), []);
});

t("S5 리브 칸이 없다 → 둔다", () => {
  assert.deepEqual(shellsToPrune([shell()]), []);
  //  토큰을 직접 넣은 칸(토큰 출처 없음)은 넘겨받은 것이 아니다.
  assert.deepEqual(shellsToPrune([shell(), liv({ config: {}, secrets: { user_token: "enc:xxx" } })]), []);
});

t("S6 켜져 있다 → 둔다", () => {
  assert.equal(isUntouchedShell(shell({ enabled: true })), false);
  assert.deepEqual(shellsToPrune([shell({ enabled: true }), liv()]), []);
});

t("S7 토큰이 있으면 둔다 · 빈 글자 · 공백 · null 뿐이면 빈 것", () => {
  assert.deepEqual(shellsToPrune([shell({ secrets: { user_token: "enc:abc" } }), liv()]), []);
  assert.deepEqual(shellsToPrune([shell({ secrets: { user_token: "", bot_token: "  " } }), liv()]), [1]);
  assert.deepEqual(shellsToPrune([shell({ secrets: { user_token: null } }), liv()]), [1]);
});

t("S8 자기에게 토큰 출처가 있다 → 둔다 · 공백뿐인 출처는 없는 것", () => {
  assert.equal(isUntouchedShell(shell({ config: { token_source: "member:a" } })), false);
  assert.equal(isUntouchedShell(shell({ config: { token_source: "  " } })), true);
});

t("S9 설정 칸에 값이 있으면 둔다 · 빈 글자 값만 있으면 지운다", () => {
  assert.deepEqual(shellsToPrune([shell({ config: { channels: "general" } }), liv()]), []);
  assert.deepEqual(shellsToPrune([shell({ config: { channels: "", noise_exclude: "" } }), liv()]), [1]);
});

t("S10 한 번이라도 돌았다 → 둔다", () => {
  assert.equal(isUntouchedShell(shell({ ran: true })), false);
  assert.deepEqual(shellsToPrune([shell({ ran: true }), liv()]), []);
});

t("S11 첫 인스턴스 자리가 아니다 → 둔다", () => {
  assert.deepEqual(shellsToPrune([shell({ instance_key: "slack-2" }), liv()]), []);
});

t("S12 생긴 때를 모른다 → 둔다", () => {
  assert.deepEqual(shellsToPrune([shell({ created_at: "언제인지 모름" }), liv()]), []);
  //  리브 칸의 생긴 때를 모르면 «나중» 이라고 할 수 없다.
  assert.deepEqual(shellsToPrune([shell(), liv({ created_at: "모름" })]), []);
});

t("S13 설정·토큰이 객체가 아니면 둔다 · null 은 빈 것", () => {
  assert.deepEqual(shellsToPrune([shell({ config: ["x"] }), liv()]), []);
  assert.deepEqual(shellsToPrune([shell({ secrets: "enc:abc" }), liv()]), []);
  assert.deepEqual(shellsToPrune([shell({ config: null, secrets: null }), liv()]), [1]);
});

t("S14 리브 칸이 꺼져 있어도 넘겨받은 것으로 본다 → 지운다", () => {
  assert.deepEqual(shellsToPrune([shell(), liv({ enabled: false })]), [1]);
});

t("S15 여러 프리셋이 섞여도 해당하는 것만 · 받은 순서대로", () => {
  const rows: ShellCandidate[] = [
    liv({ id: 10 }),                                                                                       // 슬랙 리브 칸(T1)
    shell({ id: 11, preset_key: "notion", created_at: T0 }),                                                // 노션 빈 칸 — 노션 리브 칸이 뒤에 있다
    shell({ id: 12 }),                                                                                      // 슬랙 빈 칸 — 지운다
    liv({ id: 13, preset_key: "notion", instance_key: "_x", config: { token_source: "org:ws" }, created_at: T2 }),
    shell({ id: 14, preset_key: "figma" }),                                                                 // 피그마 리브 칸 없음 — 둔다
  ];
  assert.deepEqual(shellsToPrune(rows), [11, 12]);
});

t("S16 생긴 때의 꼴 — Date · ISO 글자 · 밀리초 숫자", () => {
  assert.deepEqual(shellsToPrune([shell({ created_at: new Date(T0) }), liv({ created_at: Date.parse(T1) })]), [1]);
  assert.deepEqual(shellsToPrune([shell({ created_at: Date.parse(T2) }), liv({ created_at: new Date(T1) })]), []);
});

t("S17 빈 목록 → 빈 결과", () => {
  assert.deepEqual(shellsToPrune([]), []);
});

console.log(`collector-shells: ${pass} passed`);
