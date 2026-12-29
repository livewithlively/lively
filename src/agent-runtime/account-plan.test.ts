// 에이전트의 실행 계정 — 순수 판정 시험(#6667 · #6745). 누가 시킨 일로 보나 · 고른 계정을 실행기의 꼴로 옮기기 · 실패 글 읽기. 고르는 차례는 ai-accounts/choose.test 가 본다.
import assert from "node:assert/strict";
import type { RunAccountRef, Requester } from "./contract.js";
import { U1, U1_MATCHED, U3_COLLEAGUE, U4_EXTERNAL } from "./examples.js";
import { LATE_LOGIN } from "../ai-accounts/logins.js";
import { PLAN_STOPPED } from "../agent-jobs/plan.js";
import { accountKey, aiAccountOf, askerOf, blockFrom, NO_SURFACE, READY, refused, runRefOf, sameAccount, seatKey, troubleOf, UNSURE } from "./account-plan.js";

let n = 0;
const t = (name: string, fn: () => void): void => { try { fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).message}`); process.exitCode = 1; } };

const NOW = Date.UTC(2026, 11, 21, 9);
const said = (actor: Requester["actor"] = U1, o: Partial<Requester> = {}): Requester => ({ actor, trigger: "message", createdBy: null, appId: null, ...o });
const SELF: Requester["actor"] = { system: "lively", externalId: "agent:liv", kind: "automation", memberId: null, standing: "unknown", assurance: "none" };
const PERSON = { kind: "person", memberId: U1.memberId }, NONE = { kind: "none" }, OUT = { kind: "outsider" };

t("대화 · 깨우기 — 이번에 말한 · 누른 구성원의 일이다. 본인으로 증명되지 않았으면 그 사람의 계정은 쓰지 않는다", () => {
  assert.deepEqual(askerOf(said()), PERSON); assert.deepEqual(askerOf(said(U1, { trigger: "manual" })), PERSON);
  assert.deepEqual(askerOf(said(U1_MATCHED)), { kind: "person", memberId: null });
});
t("★ 구성원이 아닌 사람 · 대화에 글을 쓴 봇과 앱 — 외부인의 요청이다(구독을 쓰지 않는다)", () => {
  for (const a of [U3_COLLEAGUE, U4_EXTERNAL, { ...U1, kind: "bot" as const }, { ...U1, kind: "app" as const }, { ...U1, kind: "agent" as const }, { ...U1, standing: "unknown" as const }]) assert.deepEqual(askerOf(said(a)), OUT, JSON.stringify(a));
});
t("정기 업무 · 신호 — 자율형. 예약을 부탁한 사람이 적혀 있으면 그 사람의 일이다. 신호에는 적혀 있어도 보지 않는다", () => {
  assert.deepEqual(askerOf(said(SELF, { trigger: "schedule", createdBy: "u1" })), NONE); assert.deepEqual(askerOf(said(SELF, { trigger: "schedule", asker: "u1" })), PERSON);
  assert.deepEqual(askerOf(said(SELF, { trigger: "schedule", asker: null })), NONE);
  assert.deepEqual(askerOf(said(SELF, { trigger: "event" })), NONE); assert.deepEqual(askerOf(said(SELF, { trigger: "event", asker: "u1" })), NONE);
});
t("앱의 부탁 — 앱을 쓴 사람의 일 · 사람이 시키지 않았으면 자율형 · 누군지 모르거나 구성원이 아니면 외부인. actor 만 보고 본인으로 치지 않는다", () => {
  const app = (o: Partial<Requester>): Requester => said(U1, { trigger: "app_call", appId: "x", ...o });
  assert.deepEqual(askerOf(app({ asker: "u1" })), PERSON); assert.deepEqual(askerOf(app({})), NONE); assert.deepEqual(askerOf(app({ outside: true })), OUT); assert.deepEqual(askerOf(app({ asker: "u1", outside: true })), OUT);
});
t("요청자를 안 주면(준비돼 있나만 본다) 자율형으로 본다", () => assert.deepEqual(askerOf(null), NONE));

t("고른 계정 → 실행기의 꼴. 요청자 자신의 계정만 member 다 — 남의 계정으로 도는 일은 계정 주인에게 보이지 않는다", () => {
  const a = { kind: "login", provider: "openai", id: "u1" } as const;
  assert.deepEqual(runRefOf({ account: a, why: "requester" }), { kind: "member", provider: "openai", memberId: "u1" });
  for (const why of ["assigned", "workspace"] as const) assert.deepEqual(runRefOf({ account: a, why }), { kind: "service_seat", provider: "openai", memberId: "u1" });
  assert.deepEqual(runRefOf({ account: { kind: "key", provider: "anthropic", id: "workspace" }, why: "workspace" }), { kind: "workspace_key", provider: "anthropic" });
});
t("실패한 계정의 이름 — 어떤 까닭으로 썼든 같은 로그인은 하나다 · 회사가 다르면 다르다", () => {
  const m = (kind: "member" | "service_seat", provider: "anthropic" | "openai" = "anthropic"): RunAccountRef => ({ kind, provider, memberId: "u1" });
  assert.equal(seatKey(m("member")), seatKey(m("service_seat"))); assert.notEqual(seatKey(m("member")), seatKey(m("member", "openai"))); assert.equal(seatKey({ kind: "workspace_key", provider: "anthropic" }), "key:anthropic:workspace");
  assert.deepEqual(aiAccountOf(runRefOf({ account: { kind: "login", provider: "anthropic", id: "own-claude-1" }, why: "assigned" })), { kind: "login", provider: "anthropic", id: "own-claude-1" });
});
t("굳힌 계정 견주기 — auto 는 회사가 같으면 같다 · 예전 값과는 다르다", () => {
  const auto = (provider: "anthropic" | "openai") => ({ kind: "auto", provider }) as const;
  assert.ok(sameAccount(auto("anthropic"), auto("anthropic"))); assert.ok(!sameAccount(auto("anthropic"), auto("openai"))); assert.ok(!sameAccount(auto("anthropic"), { kind: "shared", provider: "anthropic" })); assert.ok(!sameAccount(null, auto("anthropic")));
  assert.equal(new Set([auto("anthropic"), auto("openai"), { kind: "workspace_key", provider: "anthropic" }, { kind: "member", provider: "anthropic", memberId: "a" }, { kind: "member", provider: "anthropic", memberId: "b" }].map((x) => accountKey(x as RunAccountRef))).size, 5);
});
t("쓸 수 있다는 답은 ready 하나뿐이다 · 풀리는 때는 시각으로 말한다", () => {
  assert.equal(READY.available, true); for (const x of [UNSURE, NO_SURFACE]) assert.equal(x.available, false);
  assert.deepEqual(refused({ code: "limit_reached", message: "m", fix: null, until: NOW }), { available: false, code: "limit_reached", message: "m", fix: null, until: new Date(NOW).toISOString() });
});
t("실패 글 — 한도 · 크레딧 · 로그인을 읽고, 그 밖의 실패는 계정 탓으로 돌리지 않는다", () => {
  assert.deepEqual(troubleOf("하네스가 오류로 끝났습니다(error): You've hit your weekly limit · resets 9pm (UTC)", NOW), { kind: "limit", until: Date.UTC(2026, 11, 21, 21) });
  for (const x of ["Credit balance is too low", "ChatGPT 사용 한도 초과"]) { const v = troubleOf(x, NOW); assert.equal(v?.kind, "limit"); assert.ok((v as { until: number }).until > NOW); }
  //  Claude Code 2.1.353 과 제공사가 실제로 주는 글(2026-12-21).
  for (const x of ["AI 연결 필요 — 이 일에 쓸 계정의 로그인을 빌리지 못했습니다", "Not logged in · Please run /login", "OAuth token has expired", "하네스가 오류로 끝났습니다(success): Failed to authenticate. API Error: 401 OAuth access token is invalid.",
    "Failed to authenticate: OAuth token revoked. Log in again.", "Login expired · Run /login to sign in again"]) assert.equal(troubleOf(x, NOW)?.kind, "login", x);
  for (const [x, at] of [["You've hit your 5-hour limit · resets 11pm (UTC)", Date.UTC(2026, 11, 21, 23)], ["You've hit your org's monthly usage limit", NOW + 3600_000]] as const) assert.deepEqual(troubleOf(x, NOW), { kind: "limit", until: at });
  for (const x of [null, "", "실행 시간 상한을 넘겨 멈췄습니다", "src/pages/login.tsx 를 읽지 못했다", "rate limit 문서를 정리했다", "API Error: 529 Overloaded", `실행 환경을 만들지 못했습니다: ${LATE_LOGIN}`]) assert.equal(troubleOf(x, NOW), null, String(x));
});
t("★ 구독을 쓸 수 없는 것도 계정 탓이다 — 그 계정을 쉬게 하되 까닭을 함께 적는다. 앞뒤의 로그인 · 한도 판정은 그대로다(#6830)", () => {
  const OFF = "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access", CODEX = "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.";
  for (const x of [OFF, "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due", CODEX, PLAN_STOPPED, `하네스가 오류로 끝났습니다(success): ${OFF}`]) assert.deepEqual(troubleOf(x, NOW), { kind: "plan" }, x);
  assert.equal(troubleOf("Your organization has disabled API key authentication", NOW)?.kind, "login");
  for (const x of ["You're out of extra usage · resets 9pm (UTC)", "Your org is out of usage"]) assert.equal(troubleOf(x, NOW)?.kind, "limit", x);
  assert.deepEqual(blockFrom({ ok: false, text: OFF }, NOW), { limitedUntil: null, refusedAt: NOW, plan: true });
  assert.deepEqual(blockFrom({ ok: false, text: "Not logged in · Please run /login" }, NOW), { limitedUntil: null, refusedAt: NOW });
  assert.deepEqual([blockFrom({ ok: true, text: OFF }, NOW), blockFrom({ ok: false, text: "빌드 실패" }, NOW)], [null, undefined]);
});
console.log(`\n${n} 통과`);
