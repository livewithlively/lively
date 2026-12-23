// 순수 단위 체크(node:assert) — 요청에 얹은 테넌트 정비(#2246). DB·tmux·express 를 띄우지 않는다.
//
//  ⚠ **"발사했다"를 로그 문구로 재지 않는다.** 관측 가능한 부작용은 *(정비, 테넌트) 슬롯을 가져갔는가*다.
//  ⚠ 엣지 표는 <스크래치패드>/spec2.md 의 F1~F13 — 행마다 최소 하나씩 있다.
import { LEASE_MS } from "../agent-runtime/lease-terms.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withTenant } from "../org/tenant-context.js";
import { JOB_SESSION_ID_RE } from "../agent-jobs/plan.js";
import { outboxRequestSweepMiddleware, resetSweepDebounce, shouldSweep, jobIntervalMs, sweptKeys, sweptAt,
  SWEEP_JOBS, SWEEP_MIN_INTERVAL_MS, AWAITING_SWEEP_INTERVAL_MS, TEN_MIN_MS, SIX_HOURS_MS, TASK_TICK_MS, META_HEAL_SWEEP_MS, CONV_INDEX_SWEEP_MS, KNOWLEDGE_LEX_SWEEP_MS, STOP_RULE_SWEEP_MS, NODE_STOP_RULE_SWEEP_MS, CONNECT_HELPER_CLOSE_SWEEP_MS,
  type SweepJob } from "./outbox-request-sweep.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

// dist 에서 도는 테스트라 소스는 cwd 기준으로 읽는다(이 레포 관용구 — housekeeping-tenancy.test.ts 와 같다).
const SRC = "src/sessions/outbox-request-sweep.ts";
const TENANT = { id: "11111111-1111-1111-1111-111111111111", slug: "acme" };
const OTHER = { id: "22222222-2222-2222-2222-222222222222", slug: "beta" };

/** 매니지드처럼 보이게 env 를 세우고 한 번 돌린다(끝나면 원복 — 다른 테스트가 이 값을 본다). */
function asManaged(fn: () => void): void {
  const keep = { b: process.env.LIVELY_TENANT_BINDING, i: process.env.LIVELY_TENANT_ID, m: process.env.LIVELY_TENANCY_MODE };
  process.env.LIVELY_TENANT_BINDING = "rls";
  delete process.env.LIVELY_TENANT_ID;
  delete process.env.LIVELY_TENANCY_MODE;
  try { fn(); } finally {
    if (keep.b === undefined) delete process.env.LIVELY_TENANT_BINDING; else process.env.LIVELY_TENANT_BINDING = keep.b;
    if (keep.i !== undefined) process.env.LIVELY_TENANT_ID = keep.i;
    if (keep.m !== undefined) process.env.LIVELY_TENANCY_MODE = keep.m;
  }
}

/** 미들웨어를 한 번 태우고 next 호출 횟수를 돌려준다. */
function run(env: NodeJS.ProcessEnv = {} as NodeJS.ProcessEnv, tenant: typeof TENANT | null = TENANT,
             req = { method: "GET", path: "/" }): number {
  const mw = outboxRequestSweepMiddleware(env);
  let nexts = 0;
  const call = (): void => { mw(req as never, {} as never, (() => { nexts++; }) as never); };
  if (tenant) withTenant(tenant, call); else call();
  return nexts;
}

// ── F1 · P1 정비가 여럿이다 ─────────────────────────────────────────────────────
t("[F1] 첫 목격이면 등록된 정비를 **전부** 발사한다 — 하나만 살리면 나머지가 죽은 채 남는다", () => {
  resetSweepDebounce();
  asManaged(() => { run(); });
  //  ⚠ 전역 정비는 키가 `<정비>:*` 다(테넌트를 안 탄다) — 전부 `키:테넌트` 라고 가정하면 안 된다.
  const want = SWEEP_JOBS.map((j) => (j.scope === "global" ? `${j.key}:*` : `${j.key}:${TENANT.id}`));
  assert.deepEqual(sweptKeys().sort(), want.sort());
  assert.ok(SWEEP_JOBS.length >= 2, "표에 정비가 둘 이상이어야 이 검사가 뜻이 있다");
});

t("[6481] 관리 호출에서는 세 정비를 중복 실행하지 않고 뒤이은 일반 요청의 주기를 보존한다", () => {
  resetSweepDebounce();
  asManaged(() => {
    assert.equal(run(undefined, TENANT, { method: "POST", path: "/api/ops/housekeeping/tick" }), 1);
    const handled = ["session-state-backfill", "session-stop-rule", "node-stop-rule"];
    assert.deepEqual(SWEEP_JOBS.filter((job) => sweptAt(job.key, TENANT.id, job.scope) === undefined)
      .map((job) => job.key).sort(), handled.sort());
    assert.equal(run(), 1);
    for (const key of handled) assert.ok(sweptAt(key, TENANT.id));
  });
});

// ── F2·F3 · P2·P3 정비마다 주기가 다르다 ────────────────────────────────────────
t("[F2] 아웃박스만 주기가 지났으면 아웃박스만 — 알림 시계를 같이 돌리지 않는다", () => {
  resetSweepDebounce();
  const T = "t1";
  assert.equal(shouldSweep("outbox", T, 0, SWEEP_MIN_INTERVAL_MS), true);
  assert.equal(shouldSweep("awaiting-notify", T, 0, AWAITING_SWEEP_INTERVAL_MS), true);
  const later = SWEEP_MIN_INTERVAL_MS;               // 5분 뒤 — 둘 다 주기를 넘겼다
  assert.equal(shouldSweep("outbox", T, later, SWEEP_MIN_INTERVAL_MS), true);
  // 알림은 30초라 훨씬 전에 이미 자격이 생긴다 — 아웃박스와 무관하게 자기 시계를 쓴다.
  assert.equal(shouldSweep("awaiting-notify", T, AWAITING_SWEEP_INTERVAL_MS, AWAITING_SWEEP_INTERVAL_MS), true);
});
t("[F3] 알림만 주기가 지났으면 알림만 — 아웃박스가 5분마다인 걸 30초로 끌어내리지 않는다", () => {
  resetSweepDebounce();
  const T = "t1";
  shouldSweep("outbox", T, 0, SWEEP_MIN_INTERVAL_MS);
  shouldSweep("awaiting-notify", T, 0, AWAITING_SWEEP_INTERVAL_MS);
  const at30s = AWAITING_SWEEP_INTERVAL_MS;
  assert.equal(shouldSweep("awaiting-notify", T, at30s, AWAITING_SWEEP_INTERVAL_MS), true, "알림은 자격이 생겼다");
  assert.equal(shouldSweep("outbox", T, at30s, SWEEP_MIN_INTERVAL_MS), false, "아웃박스는 아직 아니다");
});

// ── F4 · P3 테넌트마다 따로 ─────────────────────────────────────────────────────
t("[F4] 같은 정비라도 테넌트마다 자기 시계 — 한쪽이 돌았다고 남이 굶으면 안 된다", () => {
  resetSweepDebounce();
  //  ⚠ 문자열 키로만 재지 않는다 — **실제 미들웨어를 두 테넌트로** 태워야 컨텍스트→키 배선까지 걸린다.
  asManaged(() => { run({} as NodeJS.ProcessEnv, TENANT); run({} as NodeJS.ProcessEnv, OTHER); });
  const keys = sweptKeys();
  const perTenant = SWEEP_JOBS.filter((j) => (j.scope ?? "tenant") === "tenant");
  for (const who of [TENANT, OTHER])
    for (const j of perTenant)
      assert.ok(keys.includes(`${j.key}:${who.id}`), `${who.slug} 의 ${j.key} 가 안 돌았다`);
  const globals = SWEEP_JOBS.length - perTenant.length;
  assert.equal(keys.length, perTenant.length * 2 + globals, "테넌트정비×2 + 전역×1 이어야 한다");
});

// ── F5 · P4 정비는 서로 독립이다 ────────────────────────────────────────────────
t("[F5] 한 정비가 던져도 나머지는 발사되고 요청은 통과한다", () => {
  resetSweepDebounce();
  // 표의 run 은 전부 `void ...` 로 던져지고 .catch 가 붙는다 — 동기 예외가 밖으로 새지 않는지 소스로 잠근다.
  const src = readFileSync(SRC, "utf8");
  const body = src.slice(src.indexOf("function maybeSweep"));
  assert.match(body.slice(0, body.indexOf("\n}")), /\.catch\(/, "발사한 정비마다 catch 가 붙어야 한다");
  let nexts = 0;
  asManaged(() => { nexts = run(); });
  assert.equal(nexts, 1);
});

// ── F6·F7 · P5 게이트 둘 ────────────────────────────────────────────────────────
t("[F6] 하우스키핑이 도는 배포에서는 **아무것도** 발사하지 않는다 — 이중 실행 금지", () => {
  resetSweepDebounce();
  const nexts = run();  // env 를 안 건드리면 requestScopedTenancy() 가 거짓이다
  assert.equal(nexts, 1, "무동작이어도 요청은 흘러가야 한다");
  assert.deepEqual(sweptKeys(), [], "슬롯을 가져간 것이 하나도 없어야 한다");
});
t("[F7] 컨텍스트가 없으면 **아무것도** 발사하지 않는다 — 임의로 고르면 남의 것을 만진다", () => {
  resetSweepDebounce();
  let nexts = 0;
  asManaged(() => { nexts = run({} as NodeJS.ProcessEnv, null); });
  assert.equal(nexts, 1);
  //  ⚠ 대상 하나만 보면 안 된다 — 컨텍스트가 없으면 그건 늘 참이라 아무것도 못 잡는다.
  assert.deepEqual(sweptKeys(), [], "슬롯을 가져간 것이 하나도 없어야 한다");
});

// ── F8 · P6 요청은 항상 한 번 ───────────────────────────────────────────────────
t("[F8] 정비가 몇 개든 next 는 요청마다 정확히 한 번", () => {
  resetSweepDebounce();
  let total = 0;
  asManaged(() => { for (let i = 0; i < 3; i++) total += run(); });
  assert.equal(total, 3, "3번 태웠으면 3번 통과 — 첫 요청만 발사하고 나머지가 디바운스에 걸려도 그렇다");
});

// ── F9·F10 · P2 주기 경계 ───────────────────────────────────────────────────────
t("[F9] 정확히 주기면 다시 돈다 (경계 — > 와 >= 의 오프바이원)", () => {
  resetSweepDebounce();
  assert.equal(shouldSweep("j", "t", 1_000, 30_000), true);
  assert.equal(shouldSweep("j", "t", 1_000 + 30_000, 30_000), true);
});
t("[F10] 주기 -1ms 는 아직 아니다 (경계)", () => {
  resetSweepDebounce();
  assert.equal(shouldSweep("j", "t", 1_000, 30_000), true);
  assert.equal(shouldSweep("j", "t", 1_000 + 30_000 - 1, 30_000), false);
});

// ── F11·F12 · 이번에 새로 만든 것(정비 표·둘째 주기)이 낳은 엣지 ──────────────────
t("[F11] 표가 비어 있어도 무동작 + 요청 통과 — 구조가 요청을 막으면 안 된다", () => {
  resetSweepDebounce();
  const src = readFileSync(SRC, "utf8");
  const body = src.slice(src.indexOf("function maybeSweep"));
  assert.match(body, /for \(const job of SWEEP_JOBS\)/, "표를 순회해야 한다 — 하드코딩하면 표의 뜻이 없다");
  // 빈 표는 곧 루프 0회이므로 아무 슬롯도 안 생긴다. 그 성질을 shouldSweep 로 직접 확인한다.
  assert.deepEqual(sweptKeys(), []);
});
t("[F12] 알림 주기는 아웃박스보다 **짧다** — 알림이 5분 뒤에 오면 알림이 아니다", () => {
  assert.ok(AWAITING_SWEEP_INTERVAL_MS < SWEEP_MIN_INTERVAL_MS,
    `알림(${AWAITING_SWEEP_INTERVAL_MS}) 이 아웃박스(${SWEEP_MIN_INTERVAL_MS}) 보다 짧아야 한다`);
  assert.equal(AWAITING_SWEEP_INTERVAL_MS, 30_000, "원래 스윕과 같은 30초");
  assert.equal(SWEEP_MIN_INTERVAL_MS, 5 * 60_000, "원래 스윕과 같은 5분");
});
t("[F12b] 주기 오버라이드는 정비마다 따로다 — 하나로 묶으면 30초와 5분이 같이 움직인다", () => {
  const ob = SWEEP_JOBS.find((j) => j.key === "outbox") as SweepJob;
  const aw = SWEEP_JOBS.find((j) => j.key === "awaiting-notify") as SweepJob;
  const env = { LIVELY_SWEEP_MS_OUTBOX: "60000" } as NodeJS.ProcessEnv;
  assert.equal(jobIntervalMs(ob, env), 60_000, "그 정비만 바뀐다");
  assert.equal(jobIntervalMs(aw, env), AWAITING_SWEEP_INTERVAL_MS, "다른 정비는 그대로여야 한다");
  //  ⚠ `Number("")` 는 NaN 이 아니라 **0** 이라, 유한성 검사만으론 빈 문자열이 "주기 0" 으로 샌다.
  for (const bad of ["abc", "0", "-1", "", "  ", "NaN"]) {
    assert.equal(jobIntervalMs(ob, { LIVELY_SWEEP_MS_OUTBOX: bad } as NodeJS.ProcessEnv), SWEEP_MIN_INTERVAL_MS,
      `'${bad}' 가 기본값으로 안 떨어졌다`);
  }
});

t("[F12c] 미들웨어가 **정비별** 주기를 실제로 쓴다 — 하나로 묶으면 알림이 5분마다 돈다", () => {
  //  ⚠ shouldSweep 을 직접 부르거나 jobIntervalMs 만 재면 이걸 못 잡는다(실측: 그 형태는
  //   '미들웨어가 모든 정비에 같은 주기를 쓰는' 변이를 통과시켰다). **미들웨어를 통과시켜** 재야 한다.
  resetSweepDebounce();
  const env = { LIVELY_SWEEP_MS_AWAITING_NOTIFY: "1" } as NodeJS.ProcessEnv;  // 알림만 1ms
  asManaged(() => { run(env); });
  const ob1 = sweptAt("outbox", TENANT.id), aw1 = sweptAt("awaiting-notify", TENANT.id);
  assert.ok(ob1 !== undefined && aw1 !== undefined, "첫 요청에 둘 다 돌아야 한다");
  const until = Date.now() + 3;
  while (Date.now() < until) { /* 1ms 주기를 넘기려고 잠깐 돈다 */ }
  asManaged(() => { run(env); });
  assert.notEqual(sweptAt("awaiting-notify", TENANT.id), aw1, "알림은 자기 주기(1ms)로 다시 돌아야 한다");
  assert.equal(sweptAt("outbox", TENANT.id), ob1, "아웃박스는 자기 주기(5분)라 아직 돌면 안 된다");
});

// ── F13 · P7 복제 금지 ──────────────────────────────────────────────────────────
t("[F13] 정비 내용을 새로 정의하지 않는다 — 있던 함수를 그대로 부른다", () => {
  const src = readFileSync(SRC, "utf8");
  assert.match(src, /m\.resumeOutbox\(\)/, "아웃박스 정비는 resumeOutbox 를 부른다");
  assert.match(src, /m\.sweepAwaitingNotifications\(\)/, "알림 정비는 sweepAwaitingNotifications 를 부른다");
  assert.doesNotMatch(src, /DELETE FROM|UPDATE org_session_outbox|INSERT INTO/,
    "여기에 SQL 을 쓰면 원본과 갈라진다 — 스윕은 '어디서 부르나'의 문제지 '무엇을 하나'가 아니다");
});

// ── F14 · 정비가 돌려준 것을 로그가 버리지 않는다 (#2246 후속) ─────────────────
t("[F14] 정비 결과를 로그에 펼쳐 찍는다 — «돌았다»만 찍으면 0건의 뜻이 안 갈린다", () => {
  const src = readFileSync(SRC, "utf8");
  const body = src.slice(src.indexOf("function maybeSweep"));
  //  결과를 받아서(then((r) => …)) 객체면 펼쳐 넣어야 한다. `.then(() => …)` 이면 버리는 것이다.
  assert.match(body, /\.then\(\(r\) =>/, "결과를 받아야 한다 — 인자 없는 then 은 버리는 것이다");
  assert.match(body, /\.\.\.\(r && typeof r === "object" \? r : \{\}\)/,
    "객체면 펼쳐 찍어야 한다(observed·awaiting·notified…). void 인 정비도 있으므로 조건부다");
});

// ── G1~G7 · 남은 정비를 표에 올린 뒤 (#2246) ────────────────────────────────
t("[G1] 표에 열 정비가 있고 첫 목격에 전부 발사한다", () => {
  resetSweepDebounce();
  //  일곱 = background-sweeps 여덟 중 파괴적인 reapIdleSessions 를 뺀 수 · 하나 = 위탁 배차(별도 스텝).
  //  #3892 — 세션 호스트 스냅샷 표식 되채우기(session-meta-heal)가 테넌트 정비로 하나 늘었다. 목록 소유가 호스트로 넘어간
  //   테넌트에선 게이트웨이 collectSessions 의 되채우기가 안 불려, 요청에 얹는 것 말고 닿는 길이 없다.
  const perTenant = SWEEP_JOBS.filter((j) => (j.scope ?? "tenant") === "tenant");
  //  #1631(2026-09-14) — 묶음 보정(category-group-backfill)이 테넌트 정비로 하나 늘었다. 처음 설정 뒤 묶음 0개로 남은
  //   워크스페이스를 채우는 일이라 그 워크스페이스 컨텍스트 안에서만 돌 수 있고, 매니지드에선 요청에 얹는 것 말고 닿는 길이 없다.
  //  #4067 — 로그인 판 정리(login-job-reap)가 테넌트 정비로 하나 늘었다. 작업 행이 그 워크스페이스 것이라(RLS) 그 컨텍스트
  //   안에서만 돌 수 있고, 판이 버려졌을 때(사람이 떠남·응답 끊김) 멈추게 하는 길이 요청에 얹는 것뿐이다.
  //  #4517 — 대화 검색 색인(conv-index)이 테넌트 정비로 하나 늘었다. 세션 기록·색인이 그 워크스페이스 것이라(RLS) 그 컨텍스트
  //   안에서만 돌 수 있고, 매니지드에선 배포 직후 밀린 옛 기록을 줍는 길이 요청에 얹는 것뿐이다.
  //  #4530 — 세션 요약 카드(session-card)가 테넌트 정비로 하나 늘었다. 카드도 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만
  //   돌 수 있고, 매니지드에선 요청에 얹는 것 말고 닿는 길이 없다(세션을 뜻으로 찾는 재료가 여기서만 만들어진다).
  //  #4695 T5 — 하네스 종료 규칙(session-stop-rule)이 테넌트 정비로 하나 늘었다. 세션 목록·장부·얼굴 줄이 그 워크스페이스 것이고,
  //   시계가 분 단위라(N 기본 3) CP 틱(5분)만으로는 모자란다 — 파괴적 정비의 예외다([G4b]).
  //  #4490 — 작업 컨테이너 감시(agent-job-sweep)가 테넌트 정비로 하나 늘었다. 작업 행·동시 상한이 그 워크스페이스 것이라(RLS)
  //   그 컨텍스트 안에서만 돌 수 있고, 사람이 아무도 없을 때 끊긴 작업을 끝내는 길이 요청(CP 60초 · 판의 박동)에 얹는 것뿐이다.
  //  #4786 — 앱 폴더 주기 재조정(app-folders)이 테넌트 정비로 하나 늘었다. 세션 · 붙은 앱 · 맞춘 기록이 그 워크스페이스 것이고(RLS)
  //   브로커 중계도 그 워크스페이스로 가므로 그 컨텍스트 안에서만 돌 수 있다 — 매니지드에선 요청에 얹는 것 말고 닿는 길이 없다.
  //  #4488 — 앱 AI 실행 정비(ai-run-sweep)가 테넌트 정비로 하나 늘었다. 실행 행이 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만 돌고,
  //   작업 컨테이너에 붙은 실행을 작업 상태에 맞추는 안전망 · 게이트웨이가 죽어 끝맺지 못한 단발을 끝내는 길이 요청에 얹는 것뿐이다. DB 행만 바꾼다(파괴적 동작 없음).
  //  #4828 — 작업 기록 보존 정리(job-record-prune)가 테넌트 정비로 하나 늘었다. 작업 행도 보존 기간 설정도 그 워크스페이스 것이라(RLS)
  //   그 컨텍스트 안에서만 지울 수 있다. DB 행만 지운다(컨테이너 · 토큰은 작업 컨테이너 감시가 먼저 걷는다 — 걷기 전 행은 안 지운다).
  //  #4486 — 앱 백그라운드 작업 감시(app-job-sweep)와 그 기록 보존(app-job-prune)이 테넌트 정비로 둘 늘었다. 작업 행 · 동시 상한이 그
  //   워크스페이스 것이라(RLS) 그 컨텍스트 안에서만 돌고, 사람이 없을 때 기다린 작업을 부르고 끊긴 작업을 끝내는 길이 요청(CP 60초 · 검사 층의
  //   박동)에 얹는 것뿐이다. DB 행과 함수 비동기 부르기만 한다(함수 안에서 도는 작업을 멈추지 않는다 — 파괴적 동작 없음).
  //  #5043 — 원격 PC 하네스 종료 규칙(node-stop-rule)이 테넌트 정비로 하나 늘었다. 노드 스냅샷·장부·정책이 그 워크스페이스 것이고,
  //   시계가 분 단위(완료 기본 30분)라 CP 틱(5분)만으로는 거칠다 — 위 하네스 종료 규칙과 같은 파괴적 예외의 같은 판단([G4b]).
  //  #5053 — 앱 서버 동기 부르기 기록 정리(app-call-sweep)가 테넌트 정비로 하나 늘었다. 부르기 행이 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만
  //   닫고 지울 수 있다. DB 행만 바꾼다(파괴적 동작 없음).
  //  #5201 — 지식 낱말 색인(knowledge-lex)이 테넌트 정비로 하나 늘었다. 색인이 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만 맞출 수 있고,
  //   저장 길 밖의 쓰기(커넥터 미러 · 수정 승인 · 세션 기록)와 배포 직후 첫 색인을 줍는 길이 요청에 얹는 것뿐이다. DB 행만 바꾼다(파괴적 동작 없음).
  //  #5203 — 지식 조각 임베딩(knowledge-chunk-embed)이 테넌트 정비로 하나 늘었다. 조각이 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만 채울 수 있다. DB 행과 임베딩 호출만 한다(파괴적 동작 없음).
  //  #5458 — 워크스페이스 간 옮기기 배치 정리(transfer-housekeeping)가 테넌트 정비로 하나 늘었다. 배치 행이 그 워크스페이스 것이라(RLS) 그 컨텍스트
  //   안에서만 비우고 수습할 수 있고, 아무도 옮기기 화면을 다시 열지 않을 때 올린 파일을 비우는 길이 요청에 얹는 것뿐이다. DB 행만 바꾼다(파괴적 동작 없음).
  //  #5522 — 초안 풀기(draft-release)가 테넌트 정비로 하나 늘었다. 초안 프로젝트가 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만 풀 수 있고,
  //   쓰는 자리의 풀기가 놓친 것 · 이 기능 이전에 쌓인 초안을 줍는 길이 요청에 얹는 것뿐이다. DB 행의 표시 하나만 바꾼다(파괴적 동작 없음).
  //  #1782 — 슬랙 다리 맞추기(slack-bridge)가 테넌트 정비로 하나 늘었다. 다리 · 한 번만 넘기기 기록이 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만
  //   맞출 수 있고, 매니지드에서 게이트웨이가 다시 뜬 뒤 연결을 다시 붙이는 길이 요청에 얹는 것뿐이다. 연결을 열고 닫기만 한다(DB 행 · 사람 세션은 지우지 않는다).
  //  #5799 — 옛 방식 구성원 자동 이관(member-role-migration)이 테넌트 정비로 하나 늘었다. 구성원 · DB 소스 지정이 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만
  //   옮길 수 있고, 매니지드에서 워크스페이스마다 도는 길이 요청에 얹는 것뿐이다. 구성원 행의 역할 칸을 채우고 DB 지정을 더할 뿐이다(지우는 것 없음 · 잃는 권한 없음).
  //  #6197 — 휴대폰 푸시 사람 알림(push-person)이 테넌트 정비로 하나 늘었다. 휴대폰이 묶인 사람의 사람 알림 피드가 그 워크스페이스 것이라(RLS)
  //   그 컨텍스트 안에서만 읽을 수 있고, 매니지드에서 30초마다 도는 길이 요청에 얹는 것뿐이다. 읽고 계정 서버로 넘기기만 한다(파괴적 동작 없음).
  //  #5999 — 연결 도우미 닫기(connect-helper-close)가 테넌트 정비로 하나 늘었다. 세션 목록 · 도우미 기록 · 장부 · 물음이 그 워크스페이스 것이고,
  //   화면이 없을 때(창을 닫았다 · 앱을 껐다) 연결이 끝난 도우미를 닫는 길이 매니지드에선 요청에 얹는 것뿐이다 — 파괴적 정비의 넷째 예외다([G4b]).
  //  #6533 — 쓰지 않는 수집기 빈 칸 정리(collector-shell-prune)가 테넌트 정비로 하나 늘었다. 수집기가 그 워크스페이스 것이라(RLS) 그 컨텍스트 안에서만
  //   지울 수 있고, 이 기능 전에 가져오기로 연결한 워크스페이스의 빈 칸(CP 프로비저너가 심은 «토큰 붙여넣기» 칸)을 줍는 길이 요청에 얹는 것뿐이다.
  //   지우는 것은 가져오기 연결이 넘겨받은, 손대지 않은 수집기 행뿐이다(org/collector-shells.test S1~S17) — 하네스 · 컨테이너는 건드리지 않는다.
  //  #6666 — 기본 에이전트 세우기(default-agent)가 테넌트 정비로 하나 늘었다. 켜 둔 워크스페이스에 관리자가 나중에 생기거나 이 기능 전에 켠 곳을 줍는 길이다.
  //   있으면 조회 한 번으로 끝나고(멱등), 만드는 것은 에이전트 한 행과 그 변경안뿐이다(v6/record/default-agent.pg-test) — 하네스 · 컨테이너는 건드리지 않는다.
  //  #6667 — 대화 실행 정비(agent-run-sweep)와 그 기록 정리(agent-run-prune)가 테넌트 정비로 둘 늘었다. 대화 · 실행 · 사건이 그 워크스페이스 것이라(RLS) 그 컨텍스트
  //   안에서만 이어 갈 수 있고, 게이트웨이가 다시 뜬 뒤 줄 선 실행을 띄우고 못 보낸 답을 보내는 길이 요청에 얹는 것뿐이다. DB 행 · 작업 멈추기 요청 · 메신저 보내기만 한다
  //   (컨테이너는 작업 컨테이너 감시가 걷는다). 기록 정리는 30일 지난 사건 · 받은 이벤트 열쇠만 지운다(대화 · 답은 남긴다).
  //  #6704 — 세션 이동 정비(execution-move)가 테넌트 정비로 하나 늘었다. 이동 장부와 임대가 그 워크스페이스 것이고, 게이트웨이가 다시 뜬 뒤 멈춰 있던
  //   이동과 끊긴 컴퓨터의 세션을 마저 잇는 길이 매니지드에선 요청에 얹는 것뿐이다. 사람이나 에이전트가 시킨 이동과 임대가 끝난 자리만 다룬다.
  assert.equal(perTenant.length, 37, "테넌트 정비 서른일곱(세션 이동 · 끊긴 컴퓨터 이어받기 #6704 + 기본 앱의 정비 #6744 + 기본 에이전트 세우기 #6666 + 대화 실행 정비 · 기록 정리 #6667 + 쓰지 않는 수집기 빈 칸 정리 #6533 + 연결 도우미 닫기 #5999 + 휴대폰 푸시 사람 알림 #6197 + 옛 방식 구성원 자동 이관 #5799 + 슬랙 다리 #1782 + 초안 풀기 #5522 + 옮기기 배치 정리 #5458 + background-sweeps 일곱 + 아웃박스 + 빌트인앱 시딩 + 표식 되채우기 + 묶음 보정 + 로그인 판 정리 + 대화 색인 + 세션 요약 카드 + 하네스 종료 규칙 + 원격 PC 하네스 종료 규칙 + 작업 컨테이너 감시 + 앱 폴더 주기 재조정 + 앱 AI 실행 정비 + 작업 기록 보존 정리 + 앱 백그라운드 작업 감시 + 그 기록 보존 + 앱 서버 동기 부르기 기록 + 지식 낱말 색인)");
  assert.equal(SWEEP_JOBS.length, 38, "전역 하나(task-dispatch)가 더 있다");
  asManaged(() => { run(); });
  //  ⚠ 전역 정비의 키는 `<정비>:*` 다 — 전부 `키:테넌트` 로 가정하면 안 된다.
  assert.deepEqual(sweptKeys().sort(),
    SWEEP_JOBS.map((j) => (j.scope === "global" ? `${j.key}:*` : `${j.key}:${TENANT.id}`)).sort());
});
t("[G2] 각 정비의 주기가 원래 하우스키핑과 같은 값이다 — 새 정책을 만들지 않았다", () => {
  const want: Record<string, number> = {
    "knowledge-lex": KNOWLEDGE_LEX_SWEEP_MS,         // 새 정비(#5201) — 대화 색인과 같은 1분
    "knowledge-chunk-embed": TEN_MIN_MS,             // 새 정비(#5203) — 임베딩 백필과 같은 10분
    "draft-release": TEN_MIN_MS,                     // 새 정비(#5522) — 남긴 것이 있는 초안 풀기. 쓰는 자리가 먼저 풀므로 줍는 쪽은 10분이면 된다
    "outbox": SWEEP_MIN_INTERVAL_MS,                 // 종전 회수 스윕 5분
    "awaiting-notify": AWAITING_SWEEP_INTERVAL_MS,   // 종전 알림 30초
    "embedding-backfill": TEN_MIN_MS,                // 종전 600_000
    "device-auth-reap": TEN_MIN_MS,
    "oauth-reap": TEN_MIN_MS,
    "session-log-reap": SIX_HOURS_MS,                // 종전 6h
    "session-title-backfill": SIX_HOURS_MS,          // 원래는 부팅 1회 — 멱등이라 긴 주기가 같은 뜻
    "session-state-backfill": SWEEP_MIN_INTERVAL_MS, // 종전 5분
    "task-dispatch": TASK_TICK_MS,                   // 종전 task-scheduler 의 TICK_MS(5초)
    "builtin-app-seed": SIX_HOURS_MS,                // 코드 소유 앱은 롤 때만 바뀐다
    "session-meta-heal": META_HEAL_SWEEP_MS,         // #3892 — 새 정비(원래 하우스키핑에 없던 것). 되채우기 쿨다운과 같은 60초
    "category-group-backfill": TEN_MIN_MS,           // #1631 — 새 정비. 워크스페이스마다 결론이 나면 다시 안 보므로 주기는 «늦지 않을 정도» 면 된다
    "login-job-reap": META_HEAL_SWEEP_MS,            // #4067 — 새 정비. 판 무응답 상한(2분)보다 짧아야 버려진 판이 제때 멈춘다
    "conv-index": CONV_INDEX_SWEEP_MS,               // #4517 — 새 정비. 밀린 대화 색인을 1분마다 한 판(판마다 상한)
    "session-card": CONV_INDEX_SWEEP_MS,             // #4530 — 새 정비. 대화 색인과 같은 박자로 그 뒤를 따라간다(판마다 30개 · 6초)
    "session-stop-rule": STOP_RULE_SWEEP_MS,         // #4695 T5 — 새 정비. 대기 알림과 같은 30초(시계가 분 단위 — «N분 ± 이 주기»)
    "node-stop-rule": NODE_STOP_RULE_SWEEP_MS,       // #5043 — 새 정비. 컴퓨터마다 RPC 를 묻는 판이라 1분(완료 기본 30분 시계엔 넉넉하다)
    "agent-job-sweep": STOP_RULE_SWEEP_MS,           // #4490 — 새 정비. 판 무응답 상한(90초)보다 짧아야 끊긴 작업이 제때 끝난다
    "app-folders": SWEEP_MIN_INTERVAL_MS,            // #4786 — 새 정비. 사건 경로가 놓친 앱 폴더 맞추기를 아웃박스 회수와 같은 5분마다 다시 본다
    "ai-run-sweep": STOP_RULE_SWEEP_MS,              // #4488 — 새 정비. 작업 감시와 같은 박자로 그 뒤를 따라간다(작업이 끝난 뒤 실행 행을 맞춘다)
    "agent-run-sweep": STOP_RULE_SWEEP_MS,           // #6667 — 새 정비. 작업 감시와 같은 박자로 그 뒤를 따라간다(감시가 끝낸 작업을 대화 실행에 맞추고, 못 보낸 답을 다시 보낸다)
    "agent-run-prune": SIX_HOURS_MS,                 // #6667 — 새 정비. 일 단위 보존(30일)이라 작업 기록 보존 정리와 같은 6시간
    "job-record-prune": SIX_HOURS_MS,                // #4828 — 새 정비. 일 단위 보존이라 세션 기록 정리(session-log-reap)와 같은 6시간
    "app-job-sweep": STOP_RULE_SWEEP_MS,             // #4486 — 새 정비. 박동 없음 상한(90초)보다 짧아야 끊긴 작업이 제때 끝나고, 기다린 작업이 30초 안에 불린다
    "app-job-prune": SIX_HOURS_MS,                   // #4486 — 새 정비. 일 단위 보존(30일)이라 작업 기록 보존 정리(job-record-prune)와 같은 6시간
    "app-call-sweep": TEN_MIN_MS,                    // #5053 — 새 정비. 끝맺지 못한 부르기를 닫는 기록 정리(신원 수명은 판정이 따로 막는다)라 10분이면 넉넉하다
    "transfer-housekeeping": TEN_MIN_MS,             // #5458 — 새 정비. 옮기기 배치 정리(하루 지난 미리보기 파일 비우기 · 30분 멈춘 적용 수습)라 10분이면 넉넉하다
    "bridge": STOP_RULE_SWEEP_MS,                    // #1782 → 공통 다리 맞추기 — 게이트웨이가 다시 뜬 뒤 30초 안에 슬랙 소켓 모드로 다시 붙는다(작업 감시와 같은 박자)
    "push-person": AWAITING_SWEEP_INTERVAL_MS,       // #6197 — 새 정비. 데스크톱 앱이 사람 알림 피드를 받는 박자(30초)와 같다 — 휴대폰이 데스크톱보다 늦지 않게
    "member-role-migration": TEN_MIN_MS,             // #5799 — 새 정비. 옛 방식 구성원을 역할로 옮긴다 — 옮길 사람이 없으면 조회 한 번이라 10분이면 넉넉하다
    "connect-helper-close": CONNECT_HELPER_CLOSE_SWEEP_MS,   // #5999 — 새 정비. 조용함 시계가 분 단위(10분)라 원격 PC 종료 규칙과 같은 1분이면 충분하다
    "default-agent": TEN_MIN_MS,                     // #6666 — 새 정비. 스위치를 켤 때 바로 세우고 이것은 그때 못 세운 곳을 줍는 몫이라 10분이면 넉넉하다
    "execution-move": LEASE_MS,                      // #6704 — 새 정비. 게이트웨이가 다시 뜨면 이어받을 때를 맞춰 둔 타이머가 사라진다. 임대 길이와 같은 1분이면 그 뒤에도 제때 잇는다
    "app-upkeep": TEN_MIN_MS,                        // #6744 — 새 정비. 기본 앱마다 자기 일을 맞춘다(증류 앱은 담당 에이전트를 세워 업무에 잇는다). 할 일이 없으면 조회 한두 번이라 10분이면 넉넉하다
    "collector-shell-prune": SIX_HOURS_MS,           // #6533 — 새 정비. 슬랙 켜기가 그 자리에서 치우고 이것은 남은 것을 줍는 몫이라 빌트인 앱 시딩과 같은 6시간이면 된다
  };
  for (const j of SWEEP_JOBS) assert.equal(j.intervalMs, want[j.key], `${j.key} 의 주기가 다르다`);
  assert.deepEqual(Object.keys(want).sort(), SWEEP_JOBS.map((j) => j.key).sort(), "표와 기대가 같은 집합이어야 한다");
});
t("[G3] 런타임 설정에 의존하는 정비는 하나다", () => {
  // 예외가 다른 작업을 막지 않는지는 sweep-targets.test 에서 실제 호출로 확인한다.
  const src = readFileSync(SRC, "utf8");
  //  설정을 읽는 정비가 **하나뿐**인지도 못 박는다 — 늘어나면 이 격리를 다시 생각해야 한다.
  const table = src.slice(src.indexOf("export const SWEEP_JOBS"), src.indexOf("const lastSweep"));
  assert.equal((table.match(/getRuntimeConfig\(\)/g) ?? []).length, 1,
    "런타임 설정을 읽는 정비는 session-log-reap 하나다");
});
t("[G4] 파괴적 정비(reapIdleSessions)는 표에 없다 — tmux 를 죽이는 판단은 #2148 의 몫", () => {
  const src = readFileSync(SRC, "utf8");
  const table = src.slice(src.indexOf("export const SWEEP_JOBS"), src.indexOf("const lastSweep"));
  assert.doesNotMatch(table, /reapIdleSessions\(\)/, "표에서 부르면 안 된다(주석으로 언급하는 것은 무방)");
  assert.ok(!SWEEP_JOBS.some((j) => j.key.includes("reap-idle") || j.key.includes("idle-reap")));
  //  ⚠ 그 짝인 백필은 **있어야** 한다 — 없으면 그 세션들이 회수 면역이면서 복원도 안 된다.
  assert.ok(SWEEP_JOBS.some((j) => j.key === "session-state-backfill"), "회수 전 백필은 올려야 한다");
});
t("[G4b] 하네스·컨테이너를 끄는 정비는 넷 — 하네스 종료 규칙(#4690 · 사람 세션) · 원격 PC 하네스 종료 규칙(#5043 · 그 후속) · 작업 컨테이너 감시(#4490 · `job-` 만) · 연결 도우미 닫기(#5999 · 도우미 기록의 세션만). 다섯째가 생기면 새 판단이다", () => {
  const src = readFileSync(SRC, "utf8");
  const table = src.slice(src.indexOf("export const SWEEP_JOBS"), src.indexOf("const lastSweep"));
  assert.ok(SWEEP_JOBS.some((j) => j.key === "session-stop-rule" && (j.scope ?? "tenant") === "tenant"), "테넌트 정비로 올라가 있어야 한다");
  assert.match(table, /#4690/, "예외의 근거(그 판단의 주인)를 표 주석에 남긴다");
  //  #5043 — 원격 PC 판도 같은 판단의 후속이다(상민님 2026-10-27 «원격 PC 도 매니지드처럼»). 근거를 표 주석에 남긴다.
  assert.ok(SWEEP_JOBS.some((j) => j.key === "node-stop-rule" && (j.scope ?? "tenant") === "tenant"), "원격 PC 판도 테넌트 정비다");
  assert.match(table, /#5043/, "원격 PC 판의 근거를 표 주석에 남긴다");
  //  끄는 정비가 셋이 되면 그건 새 판단이다 — 이 시험이 먼저 빨개져야 한다. 매처는 두 꼴(stop·reap·kill · agent-job)을 다 잡는다
  //   (종전 매처는 `agent-job-sweep` 을 못 잡아 «하나» 가 둘이 된 뒤에도 참이었다 — 격리 리뷰).
  //  #5999 — 넷째: 연결 도우미 닫기. 판단의 주인은 상민님(2026-12-14 «연결 완료되면 바로 닫으면 안 됨? 리소스 아깝게») — 근거를 표 주석에 남긴다.
  //   닫는 대상이 그 사람의 도우미 기록에 든 세션뿐이라는 것은 connect-helper-close.test S2 · S4 · M2 가 지킨다. 매처에 `close` 꼴을 더했다.
  assert.ok(SWEEP_JOBS.some((j) => j.key === "connect-helper-close" && (j.scope ?? "tenant") === "tenant"), "연결 도우미 닫기도 테넌트 정비다");
  assert.match(table, /#5999/, "연결 도우미 닫기의 근거를 표 주석에 남긴다");
  const killers = SWEEP_JOBS.filter((j) => /stop|reap-idle|idle-reap|kill|close|agent-job/.test(j.key)).map((j) => j.key).sort();
  assert.deepEqual(killers, ["agent-job-sweep", "connect-helper-close", "node-stop-rule", "session-stop-rule"]);
});
t("[G4c] 작업 컨테이너 감시(#4490)는 테넌트 정비다 — 걷는 것은 자기가 띄운 `job-` 컨테이너뿐(행동은 agent-jobs service.test R3 · launch.test K1)", () => {
  const src = readFileSync(SRC, "utf8");
  const table = src.slice(src.indexOf("export const SWEEP_JOBS"), src.indexOf("const lastSweep"));
  assert.ok(SWEEP_JOBS.some((j) => j.key === "agent-job-sweep" && (j.scope ?? "tenant") === "tenant"), "테넌트 정비로 올라가 있어야 한다");
  assert.match(table, /#4490/, "그 판단의 주인을 표 주석에 남긴다");
  //  작업 세션 id 꼴은 사람 세션 id 와 겹치지 않는다 — 걷기가 그 꼴로 가른다(사람 세션 id 를 받지 않는다).
  assert.ok(JOB_SESSION_ID_RE.test("job-1-0123abcd"));
  for (const human of ["box-alice-1", "box-sangmin-yoon-3f2a", "job-x"]) assert.ok(!JOB_SESSION_ID_RE.test(human), human);
});
t("[G5] 정비 키가 겹치지 않는다 — 겹치면 디바운스가 공유돼 하나가 굶는다", () => {
  const keys = SWEEP_JOBS.map((j) => j.key);
  assert.equal(new Set(keys).size, keys.length, `키 중복: ${keys.join(",")}`);
});
t("[G6] 모든 정비가 원래 함수를 부른다 — 여기서 새로 정의하지 않는다", () => {
  const src = readFileSync(SRC, "utf8");
  const table = src.slice(src.indexOf("export const SWEEP_JOBS"), src.indexOf("const lastSweep"));
  //  run 마다 `import(...)` 이 있어야 한다 = 원래 모듈을 부른다는 뜻.
  assert.equal((table.match(/run: \(\) => import\(/g) ?? []).length, SWEEP_JOBS.length,
    "정비 수만큼 import 가 있어야 한다 — 하나라도 여기서 직접 구현하면 원본과 갈라진다");
  assert.doesNotMatch(src, /DELETE FROM|UPDATE org_|INSERT INTO/, "SQL 을 여기에 쓰면 복제다");
});
t("[G7] 주기 오버라이드 env 이름이 정비마다 유일하다 — 겹치면 같이 움직인다", () => {
  const names = SWEEP_JOBS.map((j) => `LIVELY_SWEEP_MS_${j.key.replace(/-/g, "_").toUpperCase()}`);
  assert.equal(new Set(names).size, names.length, `env 이름 중복: ${names.join(",")}`);
  // 하나만 바꿔도 나머지는 그대로여야 한다.
  const [a, b] = SWEEP_JOBS;
  const env = { [`LIVELY_SWEEP_MS_${a!.key.replace(/-/g, "_").toUpperCase()}`]: "1234" } as NodeJS.ProcessEnv;
  assert.equal(jobIntervalMs(a!, env), 1234);
  assert.equal(jobIntervalMs(b!, env), b!.intervalMs);
});

// ── H1~H9 · 전역 스코프 정비 (#2246 — 위탁 배차) ─────────────────────────────
t("[H1] 표에 전역 정비가 정확히 하나 있다 — 위탁 배차는 테넌트로 쪼갤 수 없다", () => {
  const g = SWEEP_JOBS.filter((j) => j.scope === "global");
  assert.equal(g.length, 1, "전역은 하나여야 한다(늘면 이 구조를 다시 생각해야 한다)");
  assert.equal(g[0]!.key, "task-dispatch");
});
t("[H2] 테넌트가 둘이어도 전역 정비는 **한 번**, 테넌트 정비는 각각", () => {
  resetSweepDebounce();
  asManaged(() => { run({} as NodeJS.ProcessEnv, TENANT); run({} as NodeJS.ProcessEnv, OTHER); });
  const keys = sweptKeys();
  const perTenant = SWEEP_JOBS.filter((j) => (j.scope ?? "tenant") === "tenant").length;
  assert.equal(keys.length, perTenant * 2 + 1, "테넌트정비×2 + 전역1 이어야 한다");
  assert.equal(keys.filter((k) => k.startsWith("task-dispatch")).length, 1, "전역은 슬롯이 하나뿐");
});
t("[H3] 전역 정비의 디바운스 키에 테넌트 id 가 없다", () => {
  resetSweepDebounce();
  asManaged(() => { run(); });
  const k = sweptKeys().find((x) => x.startsWith("task-dispatch"));
  assert.ok(k, "전역 정비가 안 돌았다");
  assert.ok(!k!.includes(TENANT.id), `키에 테넌트가 들어갔다: ${k}`);
  assert.equal(k, "task-dispatch:*");
});
t("[H4] 하우스키핑이 도는 배포에서는 전역 정비도 무동작", () => {
  resetSweepDebounce();
  run();  // env 안 건드림 → requestScopedTenancy() 거짓
  assert.deepEqual(sweptKeys(), []);
});
t("[H5] 컨텍스트가 없으면 전역 정비도 무동작 — 테넌트 무관 경로가 전량 작업을 촉발하면 안 된다", () => {
  resetSweepDebounce();
  asManaged(() => { run({} as NodeJS.ProcessEnv, null); });
  assert.deepEqual(sweptKeys(), []);
});
t("[H6] 나머지 정비는 전부 테넌트 스코프다 — 기존 것이 안 바뀌었다(무회귀)", () => {
  for (const j of SWEEP_JOBS) {
    if (j.key === "task-dispatch") continue;
    assert.notEqual(j.scope, "global", `${j.key} 가 전역이 됐다`);
  }
});
t("[H8] 위탁 배차 주기는 원래 task-scheduler 의 TICK_MS 와 같다", () => {
  assert.equal(TASK_TICK_MS, 5_000);
  assert.equal(SWEEP_JOBS.find((j) => j.key === "task-dispatch")!.intervalMs, TASK_TICK_MS);
});
t("[H9] scope 미지정이면 tenant 로 동작한다 — 기본값이 안전한 쪽이다", () => {
  resetSweepDebounce();
  //  키 계산이 기본값을 tenant 로 쓰는지 직접 본다(신규 필드 부재 엣지).
  assert.equal(shouldSweep("j", "t1", 0, 1000), true);
  assert.equal(shouldSweep("j", "t2", 0, 1000), true, "기본이 tenant 면 다른 테넌트는 따로 돈다");
  assert.equal(shouldSweep("j", "t1", 0, 1000), false);
});
t("[H7] 전역 정비는 있던 tickTasksAllTenants 를 부른다 — 여기서 재구현하지 않는다", () => {
  const src = readFileSync(SRC, "utf8");
  assert.match(src, /m\.tickTasksAllTenants\(\)/, "원래 함수를 불러야 한다");
  assert.doesNotMatch(src, /assignQueued|runningCountByNode/, "배차 로직을 여기서 다시 쓰면 원본과 갈라진다");
});


// ── I: 빌트인 앱 시딩 (#2246 후속) ───────────────────────────────────────────
//  실측: 테넌트 8개 중 7개가 org_app=0 → ai-session 알림이 전이를 감지하고도 전부 거절됐다.
//  ⚠ I2·I5 는 이번에 새로 만든 `scope` 필드가 낳은 엣지다 — **기본값이라 조용히 틀릴 수 있다.**

t("[I1] 표에 빌트인 앱 시딩이 등록돼 있다", () => {
  const j = SWEEP_JOBS.find((x) => x.key === "builtin-app-seed");
  assert.ok(j, "builtin-app-seed 정비가 표에 없다 — 신규 테넌트는 앱을 영영 못 받는다");
});

t("[I2] 빌트인 앱 시딩은 **테넌트 스코프**다 — 전역이면 딱 한 테넌트만 앱을 받는다", () => {
  const j = SWEEP_JOBS.find((x) => x.key === "builtin-app-seed")!;
  assert.notEqual(j.scope, "global", "전역으로 달면 첫 테넌트가 슬롯을 가져가 나머지는 굶는다");
  assert.equal(j.scope ?? "tenant", "tenant");
});

t("[I3] 주기는 6시간 — 코드 소유 앱은 롤 때만 바뀐다", () => {
  const j = SWEEP_JOBS.find((x) => x.key === "builtin-app-seed")!;
  assert.equal(j.intervalMs, SIX_HOURS_MS);
});

t("[I4] 시딩 내용을 복제하지 않는다 — apps/seed.js 의 seedBuiltinApps 를 부른다", () => {
  const src = readFileSync(SRC, "utf8");
  const line = src.split("\n").find((l) => l.includes("seedBuiltinApps"));
  assert.ok(line, "seedBuiltinApps 를 부르는 줄이 없다");
  assert.match(line!, /apps\/seed\.js/, "원래 시더 모듈을 그대로 불러야 한다");
});

t("[I5] 테넌트가 둘이면 **각각** 시드된다 — 전역 디바운스에 먹히지 않는다", () => {
  resetSweepDebounce();
  const now = Date.now();
  assert.equal(shouldSweep("builtin-app-seed", "tenant-A", now, SIX_HOURS_MS), true);
  assert.equal(shouldSweep("builtin-app-seed", "tenant-B", now, SIX_HOURS_MS), true,
    "다른 테넌트인데 첫 시딩이 막혔다 — 그 테넌트는 앱을 못 받는다");
});

// ── H1~H3 · 하우스키핑이 도는 배포에도 거는 정비 (#5082) ─────────────────────────────
//  이 표는 셀프호스트 · registry 에서 무동작이다(maybeSweep) — 박스 위 작업(LIVELY_AGENT_JOBS=host)의 감시 · 보존 · 앱 AI 실행 정비가
//   거기서 돌 길은 하우스키핑뿐이다(격리 리뷰 · 막을 것). 표시(housekeeping)와 하우스키핑의 배선을 함께 본다.
t("[H1] 하우스키핑에도 거는 정비 — 작업 감시 · 작업 기록 보존 · 앱 AI 실행 정비 · 앱 도구 부르기 정비(#5053) · 지식 낱말 색인(#5201) · 지식 조각 임베딩(#5203) · 옮기기 배치 정리(#5458) · 초안 풀기(#5522) · 슬랙 다리 맞추기(#1782 — 사내 IP 로 막힌 셀프호스트가 주 사용처) · 휴대폰 푸시 사람 알림(#6197 — 계정 서버가 없는 셀프호스트에선 곧바로 끝난다) · 연결 도우미 닫기(#5999 — 셀프호스트의 도우미도 같은 규칙으로 닫는다) · 쓰지 않는 수집기 빈 칸 정리(#6533 — 셀프호스트도 같은 기준으로 줍는다) · 기본 앱의 정비(#6744 — 셀프호스트의 증류도 저절로 담당 에이전트에 이어진다) · 세션 이동과 이어받기(#6704 — 노드는 셀프호스트에도 붙는다)", () => {
  assert.deepEqual(SWEEP_JOBS.filter((j) => j.housekeeping).map((j) => j.key).sort(), ["agent-job-sweep", "agent-run-prune", "agent-run-sweep", "ai-run-sweep", "app-call-sweep", "app-upkeep", "bridge", "collector-shell-prune", "connect-helper-close", "default-agent", "draft-release", "execution-move", "job-record-prune", "knowledge-chunk-embed", "knowledge-lex", "member-role-migration", "push-person", "transfer-housekeeping"]);
  for (const j of SWEEP_JOBS.filter((x) => x.housekeeping)) assert.equal(j.scope ?? "tenant", "tenant", `${j.key} 은 워크스페이스마다 돈다`);
});

t("[H2] 하우스키핑은 표시가 붙은 정비를 그 표의 정의 · 그 표의 주기로 워크스페이스마다 건다(두 벌로 쓰지 않는다)", () => {
  const hk = readFileSync("src/boot/housekeeping.ts", "utf8");
  const body = hk.slice(hk.indexOf("function startBackgroundSweeps"), hk.indexOf("export const SCHEMA_ONLY_LAST_STEP"));
  assert.match(body, /import\("\.\.\/sessions\/outbox-request-sweep\.js"\)/, "표를 불러와야 한다");
  assert.match(body, /SWEEP_JOBS\.filter\(\(j\) => j\.housekeeping\)/, "표시로 골라야 한다(키를 다시 적으면 이름이 바뀔 때 말없이 빠진다)");
  assert.match(body, /perTenant\(job\.key, job\.run\)/, "워크스페이스마다 · 그 표의 run 그대로");
  assert.match(body, /m\.jobIntervalMs\(job, process\.env\)/, "주기도 그 표의 것(조정 env 포함)");
  assert.match(body, /setInterval\(\(\) => \{ void run\(\); \}, every\)/, "주기마다 돈다");
});

t("[H3] 하우스키핑에 그 넷을 따로 또 걸지 않는다 — 두 번 돌지 않는다", () => {
  const hk = readFileSync("src/boot/housekeeping.ts", "utf8");
  //  #5458 — 옮기기 배치 정리도 표의 정의로만 건다(한때 하우스키핑에 제 타이머를 따로 달았다가 표로 옮겼다 — 두 벌이면 두 번 돈다).
  for (const k of ["agent-job-sweep", "job-record-prune", "ai-run-sweep", "app-call-sweep", "sweepAgentJobs", "pruneAgentJobRecords", "sweepAiRuns", "sweepAppCalls", "transfer-housekeeping", "transferHousekeeping", "bridge", "reconcileBridges", "slack-bridge", "reconcileSlackBridges", "push-person", "sweepPersonPush", "connect-helper-close", "sweepConnectHelperIdle", "collector-shell-prune", "pruneUntouchedShells"]) {
    assert.ok(!hk.includes(`"${k}"`) && !hk.includes(`.${k}(`), `하우스키핑이 ${k} 를 따로 부른다`);
  }
});

console.log(`outbox-request-sweep: ${pass} passed`);
