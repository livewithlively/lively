// 작업 컨테이너 판정(순수) — 자리 주기 · 감시 · 시간 상한 · 판 보고 → 상태 · 보고 거르기 · 이름 (#4490)
//  행 번호(C·S·T·F·P·ID)는 지식 agent-job-container-research-4490 의 엣지 표다. 표의 행마다 시나리오가 최소 하나다.
import assert from "node:assert/strict";
import {
  planClaims, sweepDecision, timeoutSecOf, finalOutcome, parseRunnerReport, jobSessionId, appFolderCwd, projectFolderCwd,
  convIdOf, parseBootFailure, bootFailureError, appServerOwnJobRefusal, homelessJobRefusal, jobAppTokenOpts, jobIdentityMember, sharedSeatJobRefusal, HOMELESS_OS_USER, JOB_SESSION_ID_RE,
  bootMark, isWatched, isWorkSession, parseWorkReport,
  TIMEOUT_GRACE_SEC, RESULT_TEXT_MAX, TAIL_MAX, type RunnerReport, type SharedSeatJobFacts, type SweepFacts, TRANSCRIPT_NOTE_MAX, parseSteps, STEP_INPUT_MAX, STEPS_MAX,
} from "./plan.js";
import { memberSlug, osUsername } from "../terminal/terminal-isolation.js";
import { seatShared } from "../ai-runs/plan.js";
import { DEFAULT_AGENT_JOB_POLICY as P } from "../org/policies/agent-job-policy.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};

//  자리의 구성원(who)으로 세는 보통 작업 — 구독이고 보낸 사람 = 구독 주인(#5081 전과 같은 셈).
const q = (id: number, who: string | null) => ({ id, requester: who ?? "r", account_kind: "subscription", account_member: who });

// ── 자리 주기 ────────────────────────────────────────────────────────────────
t("C1 상한 2 · 도는 것 0 · 대기 A·A·B → 먼저 온 둘(A, A)", () => {
  assert.deepEqual(planClaims([], [q(1, "a"), q(2, "a"), q(3, "b")], { max_running: 2, max_running_per_member: 2, max_running_per_service_seat: 20 }), [1, 2]);
});
t("C2 사람당 1 · 대기 A·A·B → A 하나 건너뛰고 B", () => {
  assert.deepEqual(planClaims([], [q(1, "a"), q(2, "a"), q(3, "b")], { max_running: 2, max_running_per_member: 1, max_running_per_service_seat: 20 }), [1, 3]);
});
t("C3 도는 것 = 상한 → 0건 · 넘은 경우도 0건", () => {
  assert.deepEqual(planClaims([q(9, "x"), q(8, "y")], [q(1, "a")], { max_running: 2, max_running_per_member: 2, max_running_per_service_seat: 20 }), []);
  assert.deepEqual(planClaims([q(9, "x"), q(8, "y"), q(7, "z")], [q(1, "a")], { max_running: 2, max_running_per_member: 2, max_running_per_service_seat: 20 }), []);
});
t("C4 도는 것 1(A) · 사람당 1 · 대기 A·B → B", () => {
  assert.deepEqual(planClaims([q(9, "a")], [q(1, "a"), q(2, "b")], { max_running: 3, max_running_per_member: 1, max_running_per_service_seat: 20 }), [2]);
});
t("C5 대기 0 → 0건", () => {
  assert.deepEqual(planClaims([], [], { max_running: 2, max_running_per_member: 2, max_running_per_service_seat: 20 }), []);
});
t("C6 실행 계정 없음(null) 은 사람당 상한과 무관 — 워크스페이스 상한만", () => {
  assert.deepEqual(planClaims([q(9, null)], [q(1, null), q(2, null), q(3, null)], { max_running: 3, max_running_per_member: 1, max_running_per_service_seat: 20 }), [1, 2]);
});

// ── #5081 공용 시트 — 보낸 사람당 + 시트 전체(엣지 표 D1~D7 · E · G — 지식 app-service-seat-asbuilt-5081 §9) ──
//  sub(id, 보낸 사람, 구독 주인) · key(id, 보낸 사람) — 시트 묶음(SEAT)에 든 주인의 구독 작업이 공용 시트 작업이다.
const sub = (id: number, requester: string, owner: string) => ({ id, requester, account_kind: "subscription", account_member: owner });
const key = (id: number, requester: string) => ({ id, requester, account_kind: "api_key", account_member: null });
const SEAT = new Set(["seat"]);
const pol = (o: Partial<{ max_running: number; max_running_per_member: number; max_running_per_service_seat: number }>) =>
  ({ max_running: 10, max_running_per_member: 1, max_running_per_service_seat: 2, ...o });
t("D1 공용 시트 · 보낸 사람 둘 · 사람당 1 · 시트 2 → 둘 다(시트 주인 하나로 세지 않는다)", () => {
  assert.deepEqual(planClaims([], [sub(1, "alice", "seat"), sub(2, "bob", "seat")], pol({}), SEAT), [1, 2]);
  //  같은 대기열을 시트 묶음 없이(공용 시트가 아니면) — 주인 하나로 세어 하나만.
  assert.deepEqual(planClaims([], [sub(1, "alice", "seat"), sub(2, "bob", "seat")], pol({}), new Set()), [1]);
});
t("D2 공용 시트 · 사람 셋 · 시트 2 → 둘만 · 뒤의 다른 계정 작업은 선다", () => {
  assert.deepEqual(planClaims([], [sub(1, "alice", "seat"), sub(2, "bob", "seat"), sub(3, "carol", "seat"), key(4, "dave")], pol({}), SEAT), [1, 2, 4]);
});
t("D3 공용 시트 · 같은 사람 둘 · 사람당 1 → 하나", () => {
  assert.deepEqual(planClaims([], [sub(1, "alice", "seat"), sub(2, "alice", "seat"), sub(3, "bob", "seat")], pol({}), SEAT), [1, 3]);
});
t("D3b 공용 시트 작업과 같은 사람의 API 키 작업은 한 사람으로 센다(사람당 상한은 사람마다 하나)", () => {
  assert.deepEqual(planClaims([], [sub(1, "alice", "seat"), key(2, "alice"), key(3, "bob")], pol({}), SEAT), [1, 3]);
});
t("D4 안 켜진 구독 — 초대받은 사람의 작업도 구독 주인으로 센다(종전)", () => {
  assert.deepEqual(planClaims([], [sub(1, "bob", "alice"), sub(2, "carol", "alice")], pol({}), SEAT), [1]);
});
t("D5 API 키 작업 — 보낸 사람으로 센다(종전)", () => {
  assert.deepEqual(planClaims([], [key(1, "alice"), key(2, "alice"), key(3, "bob")], pol({}), SEAT), [1, 3]);
});
t("D6 경계 — 시트에 이미 상한(2)만큼 돌면 그 시트 작업은 0 · 상한보다 하나 적으면 하나", () => {
  assert.deepEqual(planClaims([sub(8, "x", "seat"), sub(9, "y", "seat")], [sub(1, "alice", "seat"), key(2, "bob")], pol({}), SEAT), [2]);
  assert.deepEqual(planClaims([sub(9, "y", "seat")], [sub(1, "alice", "seat"), sub(2, "bob", "seat")], pol({}), SEAT), [1]);
  //  도는 쪽의 사람당 셈도 보낸 사람이다 — y 가 이미 돌고 있으면 y 의 다음 시트 작업은 사람당 상한에 걸린다.
  assert.deepEqual(planClaims([sub(9, "y", "seat")], [sub(1, "y", "seat"), sub(2, "z", "seat")], pol({}), SEAT), [2]);
});
t("D7 시트 묶음을 안 주면(기본) 종전 셈 — 구독 주인으로", () => {
  assert.deepEqual(planClaims([], [sub(1, "alice", "seat"), sub(2, "bob", "seat")], pol({})), [1]);
});
t("E1 작업 AI 신원 — 공용 시트는 보낸 사람 · 구독은 주인 · API 키는 보낸 사람", () => {
  assert.equal(jobIdentityMember({ account_kind: "subscription", account_member: "seat", requester: "alice" }, true), "alice");
  assert.equal(jobIdentityMember({ account_kind: "subscription", account_member: "seat", requester: "alice" }, false), "seat");
  assert.equal(jobIdentityMember({ account_kind: "api_key", account_member: null, requester: "alice" }, false), "alice");
});
t("E2 토큰 옵션 — 공용 시트 · 홈 없음은 앱 서버 급 · 둘 다 아니면 없음", () => {
  assert.deepEqual(jobAppTokenOpts({ homeless: false }, 900, true), { ttlSec: 900, appServerPrincipal: true });
  assert.deepEqual(jobAppTokenOpts({ homeless: true }, 900, false), { ttlSec: 900, appServerPrincipal: true });
  assert.deepEqual(jobAppTokenOpts({ homeless: false }, 900, false), { ttlSec: 900 });
});
t("O1 앱 서버의 본인 구독 작업이 될 수 있나(#1639) — 구독 · 본인 · 앱 작업 · 프로젝트 없음 · 그 앱 폴더", () => {
  type J = Parameters<typeof appServerOwnJobRefusal>[0];
  const job: J = { account_kind: "subscription", account_member: "alice", requester: "alice", app_id: "crm", project_id: null, cwd: "/work/apps/crm" };
  assert.equal(appServerOwnJobRefusal(job), null);
  const rows: Array<[Partial<J>, RegExp]> = [
    [{ account_kind: "api_key", account_member: null }, /구독 실행만/],
    [{ account_member: null }, /구독 실행만/],
    [{ requester: "bob" }, /구독 주인 본인이 물은 것/],
    [{ app_id: null }, /앱 작업이어야/],
    [{ app_id: "Bad_Id" }, /앱 작업이어야/],
    [{ project_id: 3, cwd: "/work/shared/project/3" }, /프로젝트 폴더/],
    [{ cwd: "/work/apps/other" }, /그 앱 폴더/],
    [{ cwd: "/work/apps/crm/sub" }, /그 앱 폴더/],
  ];
  for (const [o, re] of rows) assert.match(appServerOwnJobRefusal({ ...job, ...o }) ?? "", re, JSON.stringify(o));
});
t("G1 공용 시트 작업을 아직 돌려도 되나 — 모양(구독 · 앱 · 프로젝트 없음 · 그 앱 폴더) · 지정 · 시트(활성 · 기본 권한뿐) · 보낸 사람(활성)", () => {
  type J = Parameters<typeof sharedSeatJobRefusal>[0];
  const job: J = { account_kind: "subscription", account_member: "seat", requester: "alice", app_id: "crm", project_id: null, cwd: "/work/apps/crm" };
  const f: SharedSeatJobFacts = { consented: true, seat: { active: true, elevated: false }, requesterActive: true };
  assert.equal(sharedSeatJobRefusal(job, f), null);
  const rows: Array<[Partial<J>, Partial<SharedSeatJobFacts>, RegExp]> = [
    [{ account_kind: "api_key", account_member: null }, {}, /구독 실행만/],
    [{ account_member: null }, {}, /구독 실행만/],
    [{ app_id: null }, {}, /앱 작업이어야/],
    [{ app_id: "Bad_Id" }, {}, /앱 작업이어야/],
    [{ project_id: 3, cwd: "/work/shared/project/3" }, {}, /프로젝트 폴더/],
    [{ cwd: "/work/apps/other" }, {}, /그 앱 폴더/],
    [{ cwd: "/work/apps/crm/sub" }, {}, /그 앱 폴더/],
    [{}, { consented: false }, /지정이 풀렸습니다/],
    [{}, { seat: { active: false, elevated: false } }, /활성 사람 구성원이 아닙니다/],
    [{}, { seat: { active: true, elevated: true } }, /높은 권한/],
    [{}, { requesterActive: false }, /보낸 사람\(alice\)/],
  ];
  for (const [o, fo, re] of rows) assert.match(sharedSeatJobRefusal({ ...job, ...o }, { ...f, ...fo }) ?? "", re, JSON.stringify([o, fo]));
  //  모양이 먼저다 — 사실을 몰라도(다 «아님») 모양 거절 문장이 나온다(사실 조회가 실패해도 모양이 틀린 작업은 같은 까닭으로 끝난다).
  assert.match(sharedSeatJobRefusal({ ...job, project_id: 3 }, { consented: false, seat: { active: false, elevated: true }, requesterActive: false }) ?? "", /프로젝트 폴더/);
});
t("G2 두 판정은 한 뜻 — 모양이 맞는 작업에서 «재판정 통과» ⇔ «접수 때 공용 시트(ai-runs/plan.seatShared)» 이고 보낸 사람이 활성", () => {
  const job = { account_kind: "subscription", account_member: "seat", requester: "alice", app_id: "crm", project_id: null, cwd: "/work/apps/crm" };
  for (const consented of [true, false]) for (const active of [true, false]) for (const elevated of [true, false]) for (const requesterActive of [true, false]) {
    const passed = sharedSeatJobRefusal(job, { consented, seat: { active, elevated }, requesterActive }) === null;
    assert.equal(passed, seatShared({ consented, active, elevated }) && requesterActive, JSON.stringify({ consented, active, elevated, requesterActive }));
  }
});

// ── 감시 ─────────────────────────────────────────────────────────────────────
const NOW = 10_000_000_000;
const base = (o: Partial<SweepFacts>): SweepFacts => ({
  status: "queued", createdAt: NOW, claimedAt: null, startedAt: null, lastTickAt: null, timeoutSec: 900, cancelRequested: false, ...o,
});
const MIN = 60_000;
t("S1 대기 중 취소 요청 → canceled · 걷기 없음", () => {
  assert.deepEqual(sweepDecision(base({ cancelRequested: true }), NOW, P), { act: "end", status: "canceled", error: "대기 중에 취소했습니다", kill: false });
});
t("S2·S3 대기 시간 — 상한 정확히는 그대로, 넘으면 failed(걷기 없음)", () => {
  assert.deepEqual(sweepDecision(base({ createdAt: NOW - P.queue_wait_min * MIN }), NOW, P), { act: "none" });
  const a = sweepDecision(base({ createdAt: NOW - P.queue_wait_min * MIN - 1 }), NOW, P);
  assert.equal(a.act, "end");
  assert.ok(a.act === "end" && a.status === "failed" && a.kill === false && /30분/.test(a.error));
});
t("S4 띄우는 중 — 시작 상한 정확히는 그대로, 넘으면 failed + 걷기", () => {
  assert.deepEqual(sweepDecision(base({ status: "starting", claimedAt: NOW - P.start_timeout_sec * 1000 }), NOW, P), { act: "none" });
  const a = sweepDecision(base({ status: "starting", claimedAt: NOW - P.start_timeout_sec * 1000 - 1 }), NOW, P);
  assert.ok(a.act === "end" && a.status === "failed" && a.kill === true, JSON.stringify(a));
  //  판이 실패를 알렸다면 그 사유로 이미 끝났다(#4829) — 여기 오는 것은 판이 게이트웨이에 한 번도 못 닿은 경우다.
  assert.ok(a.act === "end" && /180초 안에 시작하지 못했습니다 — 컨테이너가 뜨지 않았거나 게이트웨이에 닿지 못했습니다/.test(a.error), a.act === "end" ? a.error : "");
});
t("S5 띄우는 중인데 자리 받은 시각이 없으면 접수 시각으로 잰다", () => {
  assert.equal(sweepDecision(base({ status: "starting", claimedAt: null, createdAt: NOW - P.start_timeout_sec * 1000 - 1 }), NOW, P).act, "end");
  assert.equal(sweepDecision(base({ status: "starting", claimedAt: null, createdAt: NOW - 1000 }), NOW, P).act, "none");
});
t("S6 도는 중 — 마지막 박동이 silent 정확히는 그대로, 넘으면 failed + 걷기", () => {
  const run = { status: "running" as const, startedAt: NOW - 5 * MIN, claimedAt: NOW - 6 * MIN };
  assert.deepEqual(sweepDecision(base({ ...run, lastTickAt: NOW - P.silent_sec * 1000 }), NOW, P), { act: "none" });
  const a = sweepDecision(base({ ...run, lastTickAt: NOW - P.silent_sec * 1000 - 1 }), NOW, P);
  assert.ok(a.act === "end" && a.status === "failed" && a.kill === true && /응답하지 않/.test(a.error), JSON.stringify(a));
});
t("S7 도는 중인데 박동이 한 번도 없으면 시작 시각으로 잰다", () => {
  assert.equal(sweepDecision(base({ status: "running", startedAt: NOW - P.silent_sec * 1000 - 1, lastTickAt: null }), NOW, P).act, "end");
  assert.equal(sweepDecision(base({ status: "running", startedAt: NOW - 1000, lastTickAt: null }), NOW, P).act, "none");
});
t("S8 시작 + 상한 + 여유를 넘으면 timeout + 걷기 — 박동이 최근이어도", () => {
  const startedAt = NOW - (900 + TIMEOUT_GRACE_SEC) * 1000 - 1;
  const a = sweepDecision(base({ status: "running", startedAt, lastTickAt: NOW - 1000, timeoutSec: 900 }), NOW, P);
  assert.ok(a.act === "end" && a.status === "timeout" && a.kill === true, JSON.stringify(a));
  assert.equal(sweepDecision(base({ status: "running", startedAt: startedAt + 2, lastTickAt: NOW - 1000, timeoutSec: 900 }), NOW, P).act, "none");
});
t("S10 재기동 직후 — 듣기 시작한 지 silent 정확히는 그대로, 넘으면 끊김(그 전의 침묵은 세지 않는다)", () => {
  //  실행 상한은 넉넉히(4시간) — 여기선 무응답 판정만 본다.
  const run = { status: "running" as const, startedAt: NOW - 3_600_000, lastTickAt: NOW - 600_000, timeoutSec: 4 * 3600 };
  assert.deepEqual(sweepDecision(base({ ...run, listeningSince: NOW - P.silent_sec * 1000 }), NOW, P), { act: "none" });
  assert.equal(sweepDecision(base({ ...run, listeningSince: NOW - P.silent_sec * 1000 - 1 }), NOW, P).act, "end");
  //  모르면(null) 접지 않는다 — 종전대로 마지막 박동으로 잰다.
  assert.equal(sweepDecision(base({ ...run, listeningSince: null }), NOW, P).act, "end");
  //  듣기 시작이 마지막 박동보다 앞이면 박동이 기준이다.
  assert.deepEqual(sweepDecision(base({ ...run, lastTickAt: NOW - 1000, listeningSince: NOW - 3_000_000 }), NOW, P), { act: "none" });
});
t("S11 대기 상한 — 마지막 띄우기 실패 사유가 있으면 문장에 붙인다(없으면 그대로)", () => {
  const a = sweepDecision(base({ createdAt: NOW - P.queue_wait_min * MIN - 1, lastError: "띄우기 실패 — 노드 자리 없음" }), NOW, P);
  assert.equal(a.act, "end");
  assert.match((a as { error: string }).error, /마지막 띄우기 실패: 띄우기 실패 — 노드 자리 없음$/);
  const b = sweepDecision(base({ createdAt: NOW - P.queue_wait_min * MIN - 1 }), NOW, P);
  assert.doesNotMatch((b as { error: string }).error, /마지막 띄우기 실패/);
});
t("S9 끝난 작업은 아무것도 안 한다", () => {
  for (const status of ["done", "failed", "timeout", "canceled"] as const) {
    assert.deepEqual(sweepDecision(base({ status, createdAt: 0, cancelRequested: true }), NOW, P), { act: "none" });
  }
});

// ── 실행 시간 ────────────────────────────────────────────────────────────────
t("T1·T2·T3 실행 시간 — 없으면 기본 · 최대보다 크면 최대 · 0·음수·문자는 기본", () => {
  assert.equal(timeoutSecOf(undefined, P), P.default_timeout_min * 60);
  assert.equal(timeoutSecOf(P.max_timeout_min + 1, P), P.max_timeout_min * 60);
  assert.equal(timeoutSecOf(P.max_timeout_min, P), P.max_timeout_min * 60);
  assert.equal(timeoutSecOf(1, P), 60);
  for (const bad of [0, -5, "30", NaN, null]) assert.equal(timeoutSecOf(bad, P), P.default_timeout_min * 60, String(bad));
});

// ── 판 보고 → 상태 ──────────────────────────────────────────────────────────
const rep = (o: Partial<RunnerReport>): RunnerReport => ({
  exit_code: 0, signal: null, stopped: null, conversation_id: null, model: null, result: null, stderr_tail: "", tail: "", ...o,
});
const res = (o: Partial<NonNullable<RunnerReport["result"]>>) => ({ text: "답", is_error: false, subtype: "success", num_turns: 1, duration_ms: 1, cost_usd: 0, usage: null, ...o });
const outcome = (r: RunnerReport, account: "subscription" | "api_key" = "subscription") => finalOutcome(r, account);
t("F1·F2 판이 끊었으면 그 사유가 이긴다(답이 있어도)", () => {
  assert.equal(outcome(rep({ stopped: "canceled", result: res({}) })).status, "canceled");
  assert.equal(outcome(rep({ stopped: "timeout", result: res({}) })).status, "timeout");
});
t("F3 result 가 오류 아니면 done — 종료코드가 1 이어도", () => {
  assert.deepEqual(outcome(rep({ exit_code: 1, result: res({}) })), { status: "done", error: null });
});
t("F4 result 없음 + stderr «Not logged in» → AI 연결 필요", () => {
  const o = outcome(rep({ exit_code: 1, stderr_tail: "Invalid API key · Please run /login" }));
  assert.equal(o.status, "failed");
  assert.match(o.error ?? "", /AI 연결 필요/);
});
t("F5 result 가 오류면 failed(subtype 과 문장)", () => {
  const o = outcome(rep({ result: res({ is_error: true, subtype: "error_max_turns", text: "max turns" }) }));
  assert.equal(o.status, "failed");
  assert.match(o.error ?? "", /error_max_turns/);
});
t("F4b 고치던 파일 경로에 login 이 있어도 «AI 연결 필요» 로 읽지 않는다(맨 /login 은 자격 신호가 아니다)", () => {
  const o = outcome(rep({ exit_code: 1, stderr_tail: "Error: cannot edit src/pages/login.tsx — permission denied" }));
  assert.equal(o.status, "failed");
  assert.doesNotMatch(o.error ?? "", /AI 연결 필요/);
  assert.match(o.error ?? "", /login\.tsx/);
  assert.match(outcome(rep({ exit_code: 1, stderr_tail: "Please run /login" })).error ?? "", /AI 연결 필요/);
  assert.match(outcome(rep({ exit_code: 1, stderr_tail: "Failed to authenticate. API Error: 401 OAuth access token is invalid." })).error ?? "", /AI 연결 필요/);
});
t("F4c 자격 실패는 고칠 것을 말한다 — 구독이면 로그인, API 키면 키, 크레딧이 떨어졌으면 크레딧(#6667)", () => {
  const bad = rep({ exit_code: 1, stderr_tail: "Invalid API key · Please run /login" }), poor = rep({ result: res({ is_error: true, text: "Credit balance is too low" }) });
  assert.match(outcome(bad).error!, /^AI 연결 필요 — .*Claude 로그인/);
  assert.match(outcome(bad, "api_key").error!, /^AI 연결 필요 — 워크스페이스 API 키가 맞지 않/); assert.doesNotMatch(outcome(bad, "api_key").error!, /로그인/);
  assert.match(outcome(poor, "api_key").error!, /^AI 연결 필요 — 워크스페이스 API 키의 크레딧/);
  assert.equal(outcome(rep({ result: res({}) }), "api_key").status, "done");
});
t("★ F4d 구독을 쓸 수 없는 것은 로그인과 다르게 말한다 — 다시 로그인해도 풀리지 않는다(#6830)", () => {
  //  2.1.273(운영의 샌드박스) · 2.1.358(개인 · 팀 · 계정 제한) · codex 0.180.0 이 실제로 쓰는 말.
  const plan = [
    "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access",
    "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)",
    "Claude Code can\u2019t use your Claude subscription, usually because your organization's payment is past due, its plan has ended, or you don't have a seat that includes Claude Code",
    "Your organization doesn't allow Claude Code for this account. Ask an admin of your organization, or sign in with a different account (claude auth login).",
    "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.",
  ];
  for (const text of plan) for (const r of [rep({ result: res({ is_error: true, text }) }), rep({ exit_code: 1, stderr_tail: text })]) {
    const o = outcome(r); assert.equal(o.status, "failed"); assert.match(o.error!, /^AI 연결 필요 — .*구독을 쓸 수 없습니다/, text); assert.doesNotMatch(o.error!, /로그인|Claude/);
  }
  assert.equal(outcome(rep({ result: res({ text: plan[0]! }) })).status, "done", "답을 낸 실행은 그 말을 옮겨 적었을 뿐이다");
  //  키가 막힌 것은 구독이 아니다 — 새 키를 등록해야 한다.
  for (const text of ["Your organization has disabled API key authentication · Use a Claude subscription", "Your ANTHROPIC_API_KEY belongs to a disabled organization · Update or unset the environment variable", "This organization has been disabled."])
    assert.match(outcome(rep({ result: res({ is_error: true, text }) }), "api_key").error!, /^AI 연결 필요 — 워크스페이스 API 키가 맞지 않/, text);
});
t("F6 result 없음 · 자격과 무관한 stderr → failed(종료코드 · stderr 꼬리)", () => {
  const o = outcome(rep({ exit_code: 137, signal: "SIGKILL", stderr_tail: "a\nb\nsegfault" }));
  assert.equal(o.status, "failed");
  assert.match(o.error ?? "", /137/);
  assert.match(o.error ?? "", /segfault/);
});

// ── 보고 거르기 ──────────────────────────────────────────────────────────────
t("P2 DB 칸이 받지 않는 값 — 글의 NUL 은 빼고 · 종료코드는 INT 범위 정수만", () => {
  const r = parseRunnerReport({ model: "m\u0000x", tail: "a\u0000b", stderr_tail: "\u0000e", result: { text: "답\u0000", is_error: false } });
  assert.equal(r.model, "mx");
  assert.equal(r.tail, "ab");
  assert.equal(r.stderr_tail, "e");
  assert.equal(r.result?.text, "답");
  //  짝 없는 서로게이트(답이 상한에서 잘리며 이모지 한 쌍이 갈라진 것) — jsonb 가 거절하므로 U+FFFD 로. 온전한 쌍은 그대로.
  const cut = parseRunnerReport({ result: { text: "가".repeat(RESULT_TEXT_MAX - 1) + "😀", is_error: false } }).result?.text ?? "";
  assert.equal(cut.length, RESULT_TEXT_MAX);
  assert.equal(cut.at(-1), "\uFFFD", "잘려 남은 반쪽은 U+FFFD");
  assert.equal(parseRunnerReport({ model: "a\uDC00b\uD83D" }).model, "a\uFFFDb\uFFFD");
  assert.equal(parseRunnerReport({ model: "웃음😀" }).model, "웃음😀", "온전한 쌍은 그대로");
  for (const bad of [1.5, 1e12, -2147483649, 2147483648, Number.NaN]) assert.equal(parseRunnerReport({ exit_code: bad }).exit_code, null, String(bad));
  for (const ok of [0, 1, 137, -2, 2147483647, -2147483648]) assert.equal(parseRunnerReport({ exit_code: ok }).exit_code, ok, String(ok));
});

t("P3(#5101) 대화 기록 까닭(transcript_note) — 글이면 NUL 빼고 상한까지 · 빈 글 · 글 아님 · 없음은 null", () => {
  assert.equal(parseRunnerReport({ transcript_note: "transcript skipped: 압축 9 > 8\u0000" }).transcript_note, "transcript skipped: 압축 9 > 8");
  assert.equal(parseRunnerReport({ transcript_note: "가".repeat(TRANSCRIPT_NOTE_MAX + 50) }).transcript_note?.length, TRANSCRIPT_NOTE_MAX);
  for (const bad of ["", 7, { a: 1 }, null, undefined]) assert.equal(parseRunnerReport({ transcript_note: bad }).transcript_note, null, JSON.stringify(bad));
});
t("P1 판 보고는 칸마다 거르고 자른다 — 대화 id 모양 · 긴 글 · usage 의 문자열·중첩 · 모르는 stopped", () => {
  const r = parseRunnerReport({
    exit_code: "0", signal: 9, stopped: "exploded", conversation_id: "../../etc/passwd", model: "m".repeat(500),
    result: { text: "x".repeat(RESULT_TEXT_MAX + 50), is_error: "yes", subtype: 1, num_turns: "3", usage: { input_tokens: 5, note: "hi", nested: { a: 1 }, ["bad key!"]: 2 } },
    stderr_tail: 7, tail: "t".repeat(TAIL_MAX + 10),
  });
  assert.equal(r.exit_code, null);
  assert.equal(r.signal, null);
  assert.equal(r.stopped, null);
  assert.equal(r.conversation_id, null);
  assert.equal(r.model?.length, 120);
  assert.equal(r.result?.text?.length, RESULT_TEXT_MAX);
  assert.equal(r.result?.is_error, false);
  assert.equal(r.result?.subtype, null);
  assert.equal(r.result?.num_turns, null);
  assert.deepEqual(r.result?.usage, { input_tokens: 5 });
  assert.equal(r.stderr_tail, "");
  assert.equal(r.tail.length, TAIL_MAX);
  assert.deepEqual(parseRunnerReport(null), { exit_code: null, signal: null, stopped: null, conversation_id: null, model: null, result: null, stderr_tail: "", tail: "", transcript_note: null, steps: null });
  const uuid = "0A1B2C3D-0000-4000-8000-000000000000";
  assert.equal(convIdOf(uuid), uuid.toLowerCase());
});

t("P2 도구 호출 단계 — 모양이 맞는 것만(이름 · 시작 시각) · 칸마다 자르고 거른다 · 최근 STEPS_MAX 개 · 배열이 아니면 null(저장된 단계를 덮지 않게)", () => {
  assert.equal(parseSteps(undefined), null);
  assert.equal(parseSteps("x"), null);
  assert.equal(parseSteps({ name: "x" }), null);
  assert.deepEqual(parseSteps([]), []);
  const ok = { id: "toolu_1", name: "mcp__lively__knowledge_search", input: "{\"q\":\"검색어\"}", started_at: "2026-11-02T08:00:00.000Z", ended_at: "2026-11-02T08:00:01.250Z", is_error: false };
  const odd = { id: 7, name: "z\u0000", input: "i".repeat(500), started_at: "2026-11-02T17:00:02+09:00", ended_at: "모름", is_error: "yes" };
  const out = parseSteps([ok, { name: "", started_at: ok.started_at }, { name: "x" }, { name: "y", started_at: "어제" }, null, [1], { name: 3, started_at: ok.started_at }, odd]);
  assert.deepEqual(out, [ok, { id: null, name: "z", input: "i".repeat(STEP_INPUT_MAX), started_at: "2026-11-02T08:00:02.000Z", ended_at: null, is_error: false }]);
  const many = Array.from({ length: STEPS_MAX + 5 }, (_, i) => ({ name: `t${i}`, started_at: ok.started_at }));
  const m = parseSteps(many)!;
  assert.equal(m.length, STEPS_MAX);
  assert.equal(m[0].name, "t5", "넘치면 최근 것만 남긴다");
  assert.equal(parseRunnerReport({ steps: [ok] }).steps?.length, 1);
  assert.equal(parseRunnerReport({}).steps, null);
});

// ── 이름 · 자리 ──────────────────────────────────────────────────────────────
t("ID1 작업 세션 id 는 job-<id>-<8hex> — box- 로 시작하지 않는다(사람 목록·MCP 세션 신원 밖)", () => {
  const sid = jobSessionId(17, "0a1b2c3d");
  assert.equal(sid, "job-17-0a1b2c3d");
  assert.ok(JOB_SESSION_ID_RE.test(sid));
  assert.ok(!sid.startsWith("box-"));
  assert.ok(/^[a-z0-9][a-z0-9_-]{0,62}$/.test(sid), "브로커 세션 id 규칙 안");
  for (const [id, hex] of [[0, "0a1b2c3d"], [1.5, "0a1b2c3d"], [17, "0A1B2C3D"], [17, "0a1b2c3"], [17, "../x"]] as const) {
    assert.throws(() => jobSessionId(id as number, hex as string), `${id} ${hex}`);
  }
});
t("ID2 앱 폴더·프로젝트 폴더 경로 — 규칙 밖 id 면 경로를 만들지 않는다", () => {
  assert.equal(appFolderCwd("memo"), "/work/apps/memo");
  assert.equal(projectFolderCwd(4478), "/work/shared/project/4478");
  for (const bad of ["", "a", "Memo", "../x", "a/b", "-x", "x".repeat(33)]) assert.throws(() => appFolderCwd(bad), bad);
  for (const bad of [0, -1, 1.5, NaN]) assert.throws(() => projectFolderCwd(bad), String(bad));
});

t("BF1 시작 실패 보고 거르기(#4829) — 판은 작업 AI 와 같은 uid 라 칸마다 거른다: 단계 둘 · 상태 0..999 정수 · 한 줄 300자", () => {
  assert.deepEqual(parseBootFailure({ stage: "runner", status: 0, message: "본체 깨짐" }), { stage: "runner", status: 0, message: "본체 깨짐" });
  assert.deepEqual(parseBootFailure({ stage: "boot", status: 503, message: "  바쁨\n\t둘째 줄\r\n" }), { stage: "boot", status: 503, message: "바쁨 둘째 줄" });
  assert.deepEqual(parseBootFailure({ stage: "rm -rf", status: 999, message: "a\u0000b" }), { stage: "boot", status: 999, message: "ab" }, "모르는 단계는 boot · NUL 은 뺀다");
  for (const bad of [1000, -1, 1.5, "503", NaN, null]) assert.equal(parseBootFailure({ status: bad }).status, null, String(bad));
  assert.deepEqual(parseBootFailure(null), { stage: "boot", status: null, message: "" });
  assert.deepEqual(parseBootFailure("x"), { stage: "boot", status: null, message: "" });
  assert.equal(parseBootFailure({ message: { x: 1 } }).message, "", "글이 아니면 버린다");
  assert.equal(parseBootFailure({ message: "가".repeat(500) }).message.length, 300);
  assert.equal(parseBootFailure({ message: "a".repeat(299) + "\ud83d\ude00" }).message, "a".repeat(299) + "\ufffd", "자르다 남은 외톨이 서로게이트는 고친다(jsonb)");
});

t("BF2 시작 실패 문장 — 본체 · 응답이 닿지 않은 부트(도는 중 401) · 읽지 못한 응답(200) · 게이트웨이에 못 닿음 · 그 밖의 상태", () => {
  const f = (o: Partial<ReturnType<typeof parseBootFailure>>) => ({ stage: "boot" as const, status: null, message: "", ...o });
  assert.equal(bootFailureError(f({ stage: "runner", status: 0, message: "본체 깨짐" }), "running"), "작업 컨테이너의 실행기가 시작하자마자 멈췄습니다: 본체 깨짐");
  assert.equal(bootFailureError(f({ stage: "runner" }), "running"), "작업 컨테이너의 실행기가 시작하자마자 멈췄습니다");
  //  도는 중인데 부트가 401 — 게이트웨이는 시작을 받았고(부트 비밀을 지웠다) 응답만 판에 못 닿았다. «비밀이 틀렸다» 가 아니다.
  assert.equal(bootFailureError(f({ status: 401, message: '{"error":"작업 비밀이 맞지 않습니다"}' }), "running"),
    "작업 컨테이너가 시작 응답을 받지 못했습니다(게이트웨이는 시작을 받았지만 응답이 컨테이너에 닿지 않았습니다)");
  assert.equal(bootFailureError(f({ status: 401, message: "no" }), "starting"), "작업 컨테이너가 게이트웨이에서 시작 응답을 받지 못했습니다(401): no");
  //  200 인데 JSON 이 아니다 — 응답은 받았으니 «받지 못했다» 가 아니라 «읽지 못했다».
  assert.equal(bootFailureError(f({ status: 200, message: "응답이 JSON 이 아닙니다" }), "starting"), "작업 컨테이너가 게이트웨이의 시작 응답을 읽지 못했습니다: 응답이 JSON 이 아닙니다");
  assert.equal(bootFailureError(f({ status: 0, message: "connect ECONNREFUSED" }), "starting"), "작업 컨테이너가 게이트웨이에 닿지 못했습니다: connect ECONNREFUSED");
  assert.equal(bootFailureError(f({ status: null }), "starting"), "작업 컨테이너가 게이트웨이에 닿지 못했습니다");
  assert.equal(bootFailureError(f({ status: 503, message: "busy" }), "starting"), "작업 컨테이너가 게이트웨이에서 시작 응답을 받지 못했습니다(503): busy");
  assert.ok(bootFailureError(f({ status: 502, message: "x".repeat(300) }), "starting").length <= 600);
});

t("HL1b 에이전트의 작업(#6667)만 구독으로도 홈 없이 돈다 — 계정 주인이 있어야 하고, 앱 폴더 · 프로젝트 조건은 그대로다", () => {
  const sub = { homeless: true, account_kind: "subscription", account_member: "alice", app_id: "agent-record", project_id: null, cwd: "/work/apps/agent-record" };
  assert.equal(homelessJobRefusal(sub, "liv"), null);
  assert.match(homelessJobRefusal(sub) ?? "", /API 키 실행만/); assert.match(homelessJobRefusal(sub, null) ?? "", /API 키 실행만/);
  assert.match(homelessJobRefusal({ ...sub, account_member: null }, "liv") ?? "", /API 키 실행만/);
  assert.match(homelessJobRefusal({ ...sub, project_id: 3 }, "liv") ?? "", /프로젝트 폴더/); assert.match(homelessJobRefusal({ ...sub, cwd: "/work/apps/other" }, "liv") ?? "", /그 앱 폴더/);
});

t("HL1c ★ 빌린 계정으로 도는 앱 작업(#6745)도 구독으로 홈 없이 돈다 — 앱 폴더 · 프로젝트 조건은 그대로고, 에이전트의 폴더는 열리지 않는다", () => {
  const sub = { homeless: true, account_kind: "subscription", account_member: "boss", app_id: "crm", project_id: null, cwd: "/work/apps/crm" };
  assert.equal(homelessJobRefusal(sub, null, true), null); assert.match(homelessJobRefusal(sub, null, false) ?? "", /API 키 실행만/);
  for (const [o, re] of [[{ account_member: null }, /API 키 실행만/], [{ project_id: 3 }, /프로젝트 폴더/], [{ cwd: "/work/apps/other" }, /그 앱 폴더/], [{ cwd: "/work/agents/liv" }, /그 에이전트의 것이 아닙니다/], [{ app_id: null }, /앱 작업만/]] as const) {
    assert.match(homelessJobRefusal({ ...sub, ...o }, null, true) ?? "", re, JSON.stringify(o));
  }
});

t("HL1 홈 없는 작업의 조건(#4891) — API 키 · 앱 작업 · 프로젝트 없음 · 작업 폴더가 그 앱 폴더 / 홈 없는 작업이 아니면 판정에 안 걸린다", () => {
  type J = { homeless?: boolean; account_kind: string; app_id: string | null; project_id: number | null; cwd: string };
  const ok: J = { homeless: true, account_kind: "api_key", app_id: "crm", project_id: null, cwd: "/work/apps/crm" };
  assert.equal(homelessJobRefusal(ok), null);
  const rows: Array<[Partial<J>, RegExp]> = [
    [{ account_kind: "subscription" }, /API 키 실행만/],
    [{ app_id: null }, /앱 작업만/],
    [{ app_id: "Bad_Id" }, /앱 작업만/],
    [{ project_id: 3, cwd: "/work/shared/project/3" }, /프로젝트 폴더/],
    [{ cwd: "/work/apps/other" }, /그 앱 폴더/],
    [{ cwd: "/work/apps/crm/sub" }, /그 앱 폴더/],
    [{ cwd: "/work/apps" }, /그 앱 폴더/],
  ];
  for (const [o, re] of rows) assert.match(homelessJobRefusal({ ...ok, ...o }) ?? "", re, JSON.stringify(o));
  //  홈 없는 작업이 아니면(사람 자리) 무엇이든 null — 종전 작업은 이 판정을 안 탄다.
  assert.equal(homelessJobRefusal({ ...ok, homeless: false, account_kind: "subscription", project_id: 3, cwd: "/work/shared/project/3" }), null);
  assert.equal(homelessJobRefusal({ ...ok, homeless: undefined, app_id: null }), null);
});

t("HL2 전용 계정 이름은 어떤 구성원 계정과도 겹치지 않는다 — 구성원 slug 엔 `_` 가 없다(memberSlug) · 브로커 이름 규칙(box_ + SAFE)은 지킨다", () => {
  assert.equal(HOMELESS_OS_USER, "box_lvly_job");
  for (const id of ["lvly_job", "LVLY_JOB", "lvly job", "lvly-job", "_lvly_job_", "box_lvly_job", "job"]) {
    assert.notEqual(osUsername(memberSlug(id)), HOMELESS_OS_USER, id);
  }
  assert.ok(/^box_/.test(HOMELESS_OS_USER) && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(HOMELESS_OS_USER.replace(/^box_/, "")));
});

t("HL3 작업 AI 의 앱 토큰 — 홈 없는 작업이면 앱 서버 급 주체(능력 API · /mcp 만 · EXEMPT 없음) · 사람 자리는 종전 꼴(그 칸 없음)", () => {
  assert.deepEqual(jobAppTokenOpts({ homeless: true }, 900), { ttlSec: 900, appServerPrincipal: true });
  assert.deepEqual(jobAppTokenOpts({ homeless: false }, 900), { ttlSec: 900 });
});

// ── #6830 위탁의 판 ──
t("WK1 위탁의 판인가 — 세션 번호로 가른다. 모르는 것은 아니다", () => {
  assert.deepEqual(["box-alice-0a1b2c3d", "job-12-0a1b2c3d", "alice-main", "", null, undefined].map(isWorkSession), [true, false, false, false, false, false]);
  //  지켜보는 판 — 제 폴더를 적은 위탁의 판만이다. 작업 컨테이너의 폴더는 아무리 절대 경로여도 아니다.
  const at = "/var/lib/lvly/tasks/acme/5-a1/out";
  assert.deepEqual([["box-alice-0a1b2c3d", at], ["box-alice-0a1b2c3d", "."], ["box-alice-0a1b2c3d", ""], ["job-12-0a1b2c3d", at], [null, at]].map(([session_id, cwd]) => isWatched({ session_id: session_id!, cwd: cwd! })), [true, false, false, false, false]);
});
t("WK2 자리를 준비하지 못했다는 보고 — 판이 말한 까닭을 그대로 오류로 쓴다. 비었으면 채운다", () => {
  const f = parseBootFailure({ stage: "prepare", status: 401, message: "저장소\n인증 실패" });
  assert.deepEqual(f, { stage: "prepare", status: 401, message: "저장소 인증 실패" });
  assert.equal(bootFailureError(f, "starting"), "저장소 인증 실패");
  assert.ok(bootFailureError({ stage: "prepare", status: 0, message: "" }, "starting"));
  assert.equal(parseBootFailure({ stage: "prepare", message: "가".repeat(900) }).message.length, 500);
});
t("WK3 뜨지 못한 모양 — 4xx 로 막힌 준비만 다시 하지 않는다. 뜬 뒤라면 첫 답을 못 받은 것과 본체가 멈춘 것을 가른다", () => {
  const mark = (stage: "boot" | "runner" | "prepare", status: number | null, job: "starting" | "running" = "starting") => bootMark({ stage, status, message: "x" }, job), un = { unlaunched: { code: "spawn_error" } };
  assert.deepEqual([399, 400, 401, 499, 500, 502, 0, null].map((s) => JSON.stringify(mark("prepare", s)).includes("fatal")), [false, true, true, true, false, false, false, false]);
  assert.deepEqual([mark("boot", 401), mark("runner", 0)], [un, un], "뜨기 전이면 무엇이든 못 뜬 것이다");
  assert.deepEqual([mark("boot", 401, "running"), mark("runner", 0, "running")], [{ lost: true }, {}]);
});
t("WK4 위탁의 마지막 보고 — 모르는 것은 실패로 읽고, 길이를 자르고, 자격의 꼴을 가린다", () => {
  assert.deepEqual(parseWorkReport(null), { exit: 1, stop: null, summary: "", failure: "", said: "", conversation: null, error: "", metrics: null, tz: null });
  assert.deepEqual([{ exit: "0" }, { exit: 0.5 }, { exit: 0 }, { exit: 143 }, { exit: null }].map((work) => parseWorkReport({ work }).exit), [1, 1, 0, 143, null], "null 은 모른다는 뜻이다");
  assert.deepEqual(["timeout", "stall", "canceled", "closed", "done", 1].map((stop) => parseWorkReport({ work: { stop } }).stop), ["timeout", "stall", "canceled", "closed", null, null]);
  const token = `sk-ant-oat01-${"a".repeat(90)}`, r = parseWorkReport({ work: { summary: `${"가".repeat(9000)}`, error: `토큰 ${token}`, failure: `f ${token}`, said: `s ${token}`, tz: "Asia/Seoul" } });
  assert.equal(r.summary.length, 8192);
  assert.ok(![r.error, r.failure, r.said, parseWorkReport({ work: { summary: `요약 ${token}` } }).summary].some((x) => x.includes(token)));
  assert.deepEqual([r.tz, parseWorkReport({ work: { tz: "Nowhere/City" } }).tz], ["Asia/Seoul", null]);
});

console.log(`# ${pass} pass`);

// ── #6667 에이전트의 폴더 이름 ──
{
  const { agentFolder, agentOfFolder, homelessJobRefusal } = await import("./plan.js");
  const SAFE_AT_BROKER = /^\/work\/agents\/[a-z][a-z0-9-]{1,39}(@c[1-9][0-9]{0,14})?$/;   // lvly-cloud sessionbroker 의 AGENT_FOLDER_RE 와 같은 꼴
  assert.equal(agentFolder("liv"), "/work/agents/liv"); assert.equal(agentFolder("liv", "c12"), "/work/agents/liv@c12");
  const longest = agentFolder("a".repeat(40), "c999999999999999"); for (const f of [agentFolder("liv"), agentFolder("liv", "c12"), longest]) assert.ok(SAFE_AT_BROKER.test(f), f);
  assert.deepEqual([agentOfFolder("/work/agents/liv"), agentOfFolder("/work/agents/liv@c12"), agentOfFolder(longest)], [{ agentKey: "liv", conversation: null }, { agentKey: "liv", conversation: "c12" }, { agentKey: "a".repeat(40), conversation: "c999999999999999" }]);
  for (const [k, c] of [["", null], ["Liv", null], ["../x", null], ["a", null], ["liv@c12", null], ["liv", ""], ["liv", "12"], ["liv", "c0"], ["liv", "c1/../2"], ["liv\n", null]] as const) if (c !== "") assert.throws(() => agentFolder(k, c), `${k} ${c}`);
  for (const f of ["/work/agents", "/work/agents/", "/work/agents/liv/x", "/work/agents/liv/..", "/work/agents/../apps/x", "/work/apps/liv", "/home/box_liv/box", "/work/agents/liv@c12\n", "/work/agents/Liv", "/work/agents/liv@12"]) assert.equal(agentOfFolder(f), null, f);
  const job = (cwd: string, o: Record<string, unknown> = {}) => ({ homeless: true, account_kind: "subscription", account_member: "u1", app_id: "agent-record", project_id: null, cwd, ...o });
  assert.equal(homelessJobRefusal(job("/work/agents/liv"), "liv"), null); assert.equal(homelessJobRefusal(job("/work/agents/liv@c3"), "liv"), null); assert.equal(homelessJobRefusal(job("/work/apps/agent-record"), "liv"), null);
  assert.match(homelessJobRefusal(job("/work/agents/raon"), "liv")!, /그 에이전트의 것이 아닙니다/); assert.match(homelessJobRefusal(job("/work/agents/liv", { account_kind: "api_key" }), null)!, /그 에이전트의 것이 아닙니다/, "에이전트의 작업이 아니면 에이전트의 폴더를 받지 못한다");
  for (const cwd of ["/work/agents/liv/../raon", "/work/shared/project/1", "/home/box_u1/box"]) assert.ok(homelessJobRefusal(job(cwd), "liv"), cwd);
  console.log("ok  #6667 에이전트의 폴더 — 이름은 겹치지 않고, 제 것이 아니면 돌지 않는다");
}
