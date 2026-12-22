// 에이전트의 실행 계정 — 순수 판정 시험(#6667). 엣지 표의 행마다 하나: 계정 종류 × 허락 × 요청자 × 로그인 · 한도.
import assert from "node:assert/strict";
import type { AccountRef, AccountUse, ExecutionAvailability, Requester, RunAccountRef } from "./contract.js";
import { U1, U1_MATCHED, U2, U3_COLLEAGUE, U4_EXTERNAL } from "./examples.js";
import { accountKey, accountRefError, DEFAULT_ACCOUNT, judgeAccount, LOGIN_RETRY_MS, sameAccount, SHARED_ACCOUNT, sharedRefusal, stopReason, troubleOf, useOf, type AccountFacts } from "./account-plan.js";

let n = 0;
const t = (name: string, fn: () => void): void => { try { fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).message}`); process.exitCode = 1; } };

const NOW = Date.UTC(2026, 11, 21, 9);
const MINE: RunAccountRef = { kind: "member", provider: "anthropic", memberId: "u1" };
const SEAT: RunAccountRef = { kind: "service_seat", provider: "anthropic", memberId: "u9" };
const said = (actor = U1): Requester => ({ actor, trigger: "message", createdBy: null, appId: null });
const timer = (createdBy: string | null): Requester => ({ actor: { system: "lively", externalId: "cron", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy, appId: null });
const ALL: AccountUse[] = ["own_requests", "own_schedules"];
const facts = (o: Partial<AccountFacts> = {}): AccountFacts => ({ account: MINE, uses: ALL, requester: said(), surface: true, key: true, ownerActive: true, seatOn: true, login: true, limitedUntil: null, loginFailedAt: null, now: NOW, ...o });
const code = (o: Partial<AccountFacts>): string => judgeAccount(facts(o)).code;

t("공용 키 — 있으면 누구의 요청이든 · 없으면 no_account · 못 읽었으면 unknown", () => {
  for (const r of [said(), said(U2), said(U3_COLLEAGUE), said(U4_EXTERNAL), timer("u2"), null]) assert.equal(code({ account: DEFAULT_ACCOUNT, requester: r, uses: [], login: null, ownerActive: null, seatOn: null }), "ready");
  assert.equal(code({ account: DEFAULT_ACCOUNT, key: false }), "no_account"); assert.equal(code({ account: DEFAULT_ACCOUNT, key: null }), "unknown");
});
t("공용 키 — 방금 틀렸으면 관리자에게 다시 등록하라고 하고, 정확히 정한 때부터 다시 해 본다", () => {
  const v = judgeAccount(facts({ account: DEFAULT_ACCOUNT, loginFailedAt: NOW - LOGIN_RETRY_MS + 1 }));
  assert.equal(v.code, "login_required"); assert.equal(v.fix?.who, "admin"); assert.match(v.message, /API 키/);
  assert.equal(code({ account: DEFAULT_ACCOUNT, loginFailedAt: NOW - LOGIN_RETRY_MS }), "ready"); assert.equal(code({ account: DEFAULT_ACCOUNT, key: false, loginFailedAt: NOW }), "no_account");
});
t("한도 — 풀릴 때 전에는 막고 정확히 그때부터 된다 · 그때를 알려 준다", () => {
  for (const account of [DEFAULT_ACCOUNT, MINE, SEAT]) {
    assert.equal(code({ account, limitedUntil: NOW + 1 }), "limit_reached"); assert.equal(code({ account, limitedUntil: NOW }), "ready"); assert.equal(code({ account, limitedUntil: NOW - 1 }), "ready");
  }
  assert.equal(judgeAccount(facts({ limitedUntil: NOW + 60_000 })).until, new Date(NOW + 60_000).toISOString());
});
t("개인 계정 — 증명된 주인이 직접 시킨 일만. 허락이 있어도 남의 요청에는 쓰지 않는다", () => {
  assert.equal(code({}), "ready");
  assert.equal(code({ uses: [] }), "consent_required");
  for (const actor of [U1_MATCHED, U2, U3_COLLEAGUE, U4_EXTERNAL, { ...U1, kind: "bot" as const }, { ...U1, kind: "agent" as const }]) assert.equal(code({ requester: said(actor) }), "use_not_allowed", JSON.stringify(actor));
  assert.equal(code({ requester: { ...said(), trigger: "app_call", appId: "x" } }), "use_not_allowed");
  assert.equal(code({ requester: { ...said(), trigger: "manual" } }), "ready");
  assert.equal(code({ uses: ["own_schedules"] }), "use_not_allowed");
});
t("개인 계정의 정기 업무 — 주인이 만든 것이고 그 쓰임을 허락했을 때만", () => {
  assert.equal(code({ requester: timer("u1") }), "ready");
  assert.equal(code({ requester: timer("u1"), uses: ["own_requests"] }), "use_not_allowed");
  assert.equal(code({ requester: timer("u2") }), "use_not_allowed"); assert.equal(code({ requester: timer(null) }), "use_not_allowed");
  assert.equal(useOf("u1", { ...timer("u1"), trigger: "event" }), null, "★ 바깥 봇의 글이 경로를 만든 사람의 개인 계정으로 돌았다"); assert.equal(code({ requester: { ...timer("u1"), trigger: "event" } }), "use_not_allowed");
});
t("개인 계정 — 주인이 나갔으면 no_account · 로그인 없음 · 방금 만료 · 확인 못 함을 가른다", () => {
  assert.equal(code({ ownerActive: false }), "no_account"); assert.equal(code({ ownerActive: null }), "unknown");
  assert.equal(code({ login: false }), "login_required"); assert.equal(code({ login: null }), "unknown");
  assert.equal(code({ loginFailedAt: NOW - LOGIN_RETRY_MS + 1 }), "login_required"); assert.equal(code({ loginFailedAt: NOW - LOGIN_RETRY_MS }), "ready");
});
t("요청자를 안 주면 준비 여부만 — 허락 · 로그인 · 한도까지 본다", () => {
  assert.equal(code({ requester: null }), "ready"); assert.equal(code({ requester: null, uses: [] }), "consent_required");
  assert.equal(code({ requester: null, login: false }), "login_required"); assert.equal(code({ requester: null, limitedUntil: NOW + 1 }), "limit_reached");
});
t("공용 구독 — 두 동의가 있어야 하고, 구성원의 요청과 자동화에만 쓴다", () => {
  const seat = { account: SEAT, uses: [] as AccountUse[] };
  for (const r of [said(), said(U2), said(U1_MATCHED), timer("u2"), timer(null), null]) assert.equal(code({ ...seat, requester: r }), "ready");
  for (const a of [U3_COLLEAGUE, U4_EXTERNAL]) assert.equal(code({ ...seat, requester: said(a) }), "use_not_allowed");
  assert.equal(code({ ...seat, seatOn: false }), "consent_required"); assert.equal(code({ ...seat, seatOn: null }), "unknown"); assert.equal(code({ ...seat, login: false }), "login_required");
});
t("띄울 자리가 없는 배포와 지원하지 않는 공용 계정은 막는다", () => {
  for (const account of [DEFAULT_ACCOUNT, MINE, SEAT]) assert.equal(code({ account, surface: false }), "executor_off");
  for (const account of [{ ...DEFAULT_ACCOUNT, provider: "openai" }, { ...SEAT, provider: "openai" }] as RunAccountRef[]) assert.equal(code({ account }), "unsupported");
  assert.equal(code({ surface: null }), "unknown");
});
t("내 ChatGPT — 허락한 내 정기 업무만 실행한다", () => {
  const account = { ...MINE, provider: "openai" } as RunAccountRef;
  const mine = { account, requester: timer("u1") };
  assert.equal(code(mine), "ready");
  assert.equal(troubleOf("ChatGPT 사용 한도 초과", NOW)?.kind, "limit");
  assert.equal(troubleOf("AI 연결 필요 — ChatGPT", NOW)?.kind, "login");
  assert.equal(code({ ...mine, uses: [] }), "consent_required");
  assert.equal(code({ ...mine, uses: ["own_requests"] }), "use_not_allowed");
  assert.equal(code({ ...mine, login: false }), "login_required");
  assert.equal(code({ ...mine, limitedUntil: NOW + 1 }), "limit_reached");
  for (const requester of [said(), said(U2), timer("u2"), timer(null)]) assert.equal(code({ account, requester }), "use_not_allowed");
});
t("쓸 수 있다는 답은 ready 하나뿐이고, 어떤 문장에도 계정 주인의 id 가 없다", () => {
  const owner = "secret-owner-id";
  for (const kind of ["member", "service_seat"] as const) for (const requester of [null, said(), said(U2), said(U4_EXTERNAL), timer(owner), timer("x")]) for (const uses of [[], ALL, ["own_requests"] as AccountUse[]]) {
    for (const o of [{}, { surface: false }, { surface: null }, { ownerActive: false, seatOn: false }, { ownerActive: null, seatOn: null }, { login: false }, { login: null }, { limitedUntil: NOW + 1 }]) {
      const v = judgeAccount(facts({ account: { kind, provider: "anthropic", memberId: owner }, requester, uses, ...o }));
      assert.equal(v.available, v.code === "ready"); assert.ok(!JSON.stringify(v).includes(owner), JSON.stringify(v)); assert.ok(v.message.length > 0);
    }
  }
});
t("도는 실행 — 지정이 바뀌거나 허락이 사라지면 멈춘다 · 공용 키로 도는 것은 두고 본다", () => {
  const ok = { account: MINE as AccountRef, uses: ALL, ownerActive: true, seatOn: true, inShared: false };
  assert.equal(stopReason(MINE, ok), null);
  assert.ok(stopReason(MINE, { ...ok, uses: [] })); assert.ok(stopReason(MINE, { ...ok, ownerActive: false })); assert.ok(stopReason(MINE, { ...ok, account: DEFAULT_ACCOUNT })); assert.ok(stopReason(MINE, { ...ok, account: { ...MINE, memberId: "u2" } }));
  assert.equal(stopReason(SEAT, { ...ok, account: SEAT, uses: [] }), null); assert.ok(stopReason(SEAT, { ...ok, account: SEAT, seatOn: false }));
  assert.equal(stopReason(DEFAULT_ACCOUNT, { ...ok, uses: [], ownerActive: false, seatOn: false }), null);
});
t("공용 구독 — 목록에 있는 동안만 돈다 · 지정이 공용 구독이 아니게 되면 멈춘다", () => {
  const now = { account: SHARED_ACCOUNT, uses: [] as AccountUse[], ownerActive: true, seatOn: true, inShared: true };
  assert.equal(stopReason(SEAT, now), null); assert.match(stopReason(SEAT, { ...now, inShared: false })!, /공용 구독이 빠져/); assert.ok(stopReason(SEAT, { ...now, account: DEFAULT_ACCOUNT })); assert.ok(stopReason(MINE, now));
  assert.equal(accountRefError(SHARED_ACCOUNT), null); assert.ok(accountRefError({ ...SHARED_ACCOUNT, memberId: "u1" })); assert.ok(sameAccount(SHARED_ACCOUNT, { kind: "shared", provider: "anthropic" })); assert.ok(!sameAccount(SHARED_ACCOUNT, SEAT));
});
t("공용 구독이 하나도 안 될 때의 까닭 — 목록이 빔 · 모두 한도(가장 이른 때) · 모두 로그인 · 섞임 · 확인 못 함 · 구독마다 다르지 않은 까닭", () => {
  const v = (o: Partial<AccountFacts>): ExecutionAvailability => judgeAccount(facts({ account: SEAT, uses: [], ...o }));
  const lim = (ms: number) => v({ limitedUntil: NOW + ms }), out = v({ login: false }), unk = v({ login: null }), got = (...xs: ExecutionAvailability[]) => { const r = sharedRefusal(xs); assert.equal(r.available, false); return [r.code, r.until]; };
  assert.deepEqual(got(), ["no_account", null]); assert.equal(sharedRefusal([]).fix?.who, "admin");
  assert.deepEqual(got(lim(9000), lim(5000)), ["limit_reached", new Date(NOW + 5000).toISOString()]); assert.deepEqual(got(out, out), ["login_required", null]);
  assert.deepEqual(got(out, lim(5000)), ["limit_reached", new Date(NOW + 5000).toISOString()]); assert.equal(sharedRefusal([out, lim(5000)]).fix?.who, "admin"); assert.equal(sharedRefusal([lim(1), lim(2)]).fix, null);
  for (const xs of [[lim(5000), unk], [v({})], [lim(5000), v({})]]) assert.equal(got(...xs)[0], "unknown");
  assert.equal(got(lim(5000), v({ requester: said(U4_EXTERNAL) }))[0], "use_not_allowed"); assert.equal(got(v({ surface: false }), v({ surface: false }))[0], "executor_off");
});
t("실패 글 — 한도 · 크레딧 · 로그인을 읽고, 그 밖의 실패는 계정 탓으로 돌리지 않는다", () => {
  assert.deepEqual(troubleOf("하네스가 오류로 끝났습니다(error): You've hit your weekly limit · resets 9pm (UTC)", NOW), { kind: "limit", until: Date.UTC(2026, 11, 21, 21) });
  assert.equal(troubleOf("Credit balance is too low", NOW)?.kind, "limit"); assert.ok((troubleOf("Credit balance is too low", NOW) as { until: number }).until > NOW);
  //  Claude Code 2.1.353 과 제공사가 실제로 주는 글(2026-12-21).
  for (const x of ["AI 연결 필요 — 실행 계정의 Claude 로그인이 없거나 만료됐습니다", "Not logged in · Please run /login", "OAuth token has expired", "하네스가 오류로 끝났습니다(success): Failed to authenticate. API Error: 401 OAuth access token is invalid.",
    "Failed to authenticate: OAuth token revoked. Log in again.", "Login expired · Run /login to sign in again", "Login reached its time limit · Please run /login", "This organization has been disabled. If you think this is a mistake, contact your admin or Claude support."]) assert.equal(troubleOf(x, NOW)?.kind, "login", x);
  for (const [x, at] of [["You've hit your 5-hour limit · resets 11pm (UTC)", Date.UTC(2026, 11, 21, 23)], ["You've hit your org's monthly usage limit", NOW + 3600_000], ["You're out of extra usage · resets 11pm (UTC)", Date.UTC(2026, 11, 21, 23)], ["Your org is out of usage · contact your admin", NOW + 3600_000], ["You're out of usage credits. Run /usage-credits to keep using Opus", NOW + 3600_000]] as const) assert.deepEqual(troubleOf(x, NOW), { kind: "limit", until: at }, x);
  for (const x of [null, "", "실행 시간 상한을 넘겨 멈췄습니다", "src/pages/login.tsx 를 읽지 못했다", "run /login.tsx 가 없다", "rate limit 문서를 정리했다", "API Error: 529 Overloaded"]) assert.equal(troubleOf(x, NOW), null, String(x));
});
t("계정 적기 — 꼴이 틀리면 까닭 · 종류와 제공사까지 다르면 다른 계정", () => {
  assert.equal(accountRefError(DEFAULT_ACCOUNT), null); assert.equal(accountRefError(MINE), null);
  for (const bad of [null, [], {}, { kind: "member", provider: "anthropic" }, { kind: "member", provider: "anthropic", memberId: " " }, { kind: "x", provider: "anthropic", memberId: "u1" }, { kind: "member", provider: "gemini", memberId: "u1" }, { kind: "workspace_key", provider: "anthropic", memberId: "u1" }]) assert.ok(accountRefError(bad), JSON.stringify(bad));
  assert.equal(new Set([MINE, { ...MINE, provider: "openai" }, { ...MINE, kind: "service_seat" }, { ...MINE, memberId: "u2" }, DEFAULT_ACCOUNT].map((a) => accountKey(a as AccountRef))).size, 5);
});
console.log(`\n${n} 통과`);
