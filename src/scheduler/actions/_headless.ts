// 액션 공용 헬퍼(R16) — 세션 주입(tmux)·헤드리스 위탁 접수. 세션판(*_inject)·헤드리스판(*_headless) 액션들이 공유한다.
//  scheduler/index.ts(구 827줄)에서 원문 이동 — 엔진(engine.ts) 소속이 아니라 액션 구현의 공용부다.
import { itemsPool, q } from "../../db/client.js";
import { isHeadlessLoginHarness } from "../../terminal/headless-login-flow.js";
import type { TaskRules } from "../../node/task-rules.js";
import type { DutyFrom, DutyTurn } from "../../ai-accounts/duty.js";
import type { NewTask } from "../../node/task-store.js";

// 관리세션 id → 현재 살아있는 tmux 세션 id 로 해소(keep-alive 보장 — 죽었으면 재생성). 세션 주입 잡 공용.
//  managed 조회 성공이면 ensure 로 tmux 보장, 실패(=관리세션 아님)면 raw tmux session id 로 폴백(후방호환).
export async function resolveSessionTmux(sessionRef: string): Promise<string> {
  const { getManagedSession, ensureManagedSession } = await import("../../sessions/managed-sessions.js");
  const ms = await getManagedSession(sessionRef).catch(() => null);
  if (!ms) return sessionRef; // 관리세션 아님 → raw tmux id 로 시도(후방호환).
  const ens = await ensureManagedSession(ms);
  if (!ens.session_id) throw new Error("관리세션 '" + sessionRef + "' 의 tmux 세션을 띄우지 못함(enabled 확인)");
  return ens.session_id;
}

// 세션 PTY 에 텍스트 주입(+Enter). **로컬 세션이든 노드 세션이든 같은 함수로 부른다**(#1664).
//  규약(단일라인 평탄화·flush 지연·psmux 표면 분기)은 terminal/send-keys 가, 로컬/원격 라우팅은
//  node/session-inject 가 진다 — 웹 REST(세션 프롬프트 보내기)와 **같은 경로**를 타게 하려는 것이다.
//  종전엔 이 함수가 tmux 를 직접 execFile 해서 게이트웨이 로컬 세션에만 닿았다.
export async function injectToSession(sessionId:string,text:string) {
  const { injectPrompt }=await import("../../node/session-inject.js");
  const { deliverScheduled, scheduledSeat }=await import("../../agent-runtime/dispatched-turn.js");
  const seat=await scheduledSeat(sessionId);
  // 확인한 위치를 고정한다. 빈 문자열은 중앙으로 보내라는 뜻이고 미지정하면 같은 번호를 다시 검색한다.
  return deliverScheduled(seat,text,message=>injectPrompt(sessionId,message,{nodeId:seat.node ?? "",harness:seat.harness}));
}

// 헤드리스 실행 신원(의뢰자) 해소 — params.requester 우선, 없으면 잡 created_by 폴백. D1(의뢰자 시트) — 그 멤버의 클로드 로그인/프로필로 과금·귀속.
//  ⚠ **워크스페이스 설정을 못 본다.** 새 코드는 `resolveJobRunner` 를 써라 — 이 함수는 순수 판정이 필요한
//   자리(시험·순수 해소)만 남긴다. 둘의 차이는 가운데 칸(워크스페이스 실행 멤버) 하나다.
export function headlessRequester(params: Record<string, unknown>, createdBy: string | null): string {
  return (typeof params.requester === "string" && params.requester.trim()) ? params.requester.trim() : (createdBy || "");
}

/**
 * 명시한 실행 계정 — **레인(증류기·분류기·관리기)이 잡보다 앞선다**(#4052). 둘 다 비었으면 undefined.
 *
 *  D1 ① 「레인·잡이 명시한 requester — 더 구체적이므로 이긴다」 에서 더 구체적인 쪽은 레인이다: 잡 하나가 레인 여럿을 돌린다.
 *  분류·관리는 이미 레인 우선이었는데 **증류만 거꾸로**(잡 > 레인)였다 — 잡에 계정을 한 번 박으면 모든 증류기의
 *  «실행 계정» 칸이 통째로 무시됐다(모델·추론강도가 #4008 에서 같은 이유로 먼저 뒤집혔다).
 *  빈 문자열·공백·문자열이 아닌 값은 «정하지 않음» 이다(`||` 로 고르면 공백 한 칸이 신원 자리에 앉는다).
 */
export function explicitRunner(lane: unknown, job?: unknown): string | undefined {
  for (const v of [lane, job]) if (typeof v === "string" && v.trim()) return v.trim();
  return undefined;
}

/**
 * 맥락관리 잡(증류·분류·관리)을 **누구 자격으로 돌릴지** 정한다 (#4012 T1 · #3994 D1 확정).
 *
 * 우선순위:
 *   ① `explicit` — 레인·잡이 **명시한** requester. 더 구체적인 지정이므로 이긴다.
 *   ② 워크스페이스 설정 `context_job_policy.runner_member` — 2026-09-16 상민님 결정의 자리.
 *   ③ 잡 `created_by` — 호환 폴백. ②가 서기 전의 동작을 깨지 않으려고 남긴다.
 *      ⚠ «누가 마지막으로 그 잡을 저장했나» 는 자격 주체의 근거가 못 된다 — ②가 보급되면 걷는 것이 목표다.
 *
 * ⚠ 설정 조회가 실패해도 **던지지 않는다**. 이 함수가 막히면 잡이 통째로 안 도는데, 그건 설정 하나 못 읽은
 *  대가로는 너무 크다 — 종전 폴백(③)으로 내려가 적어도 돌던 것은 계속 돈다.
 */
export async function resolveJobRunner(
  explicit: unknown,
  createdBy: string | null,
  //  주입 seam — 시험이 DB 없이 우선순위를 잰다(`node/task-scheduler.leaseEnvFor` 와 같은 관례).
  workspaceRunner: () => Promise<string | null> = defaultWorkspaceRunner,
): Promise<string> {
  const e = typeof explicit === "string" ? explicit.trim() : "";
  if (e) return e;
  try {
    const m = await workspaceRunner();
    if (typeof m === "string" && m.trim()) return m.trim();
  } catch { /* 설정을 못 읽음 — 종전 폴백으로 내려간다(잡을 세우지 않는다) */ }
  return createdBy || "";
}

/** 기본 출처 — 워크스페이스 런타임 설정의 실행 멤버. */
async function defaultWorkspaceRunner(): Promise<string | null> {
  const { getRuntimeConfig } = await import("../../org/store.js");
  return (await getRuntimeConfig()).context_job_policy?.runner_member ?? null;
}
export const HEADLESS_REQUESTER_MISSING = { status: "error" as const, summary: { error: "실행 멤버 미설정 — 워크스페이스 실행 멤버(context_job_policy.runner_member)를 정하거나, params.requester(멤버 id)를 지정하거나, 로그인 상태로 잡을 다시 저장해 created_by 를 남기세요." } };

// #1101/#4008 헤드리스 실행 모델·추론강도 — 설정(증류기·분류기·관리기 행) 우선, 없으면 잡 params.
//  ⚠ **여기서 플래그로 굳히지 않는다.** 하네스마다 모델 이름이 완전히 다르므로(opus ↔ gpt-sol ↔
//   gemini-hydrogen-high), 어느 CLI 로 돌지 정해지기 전에 값을 확정하면 그 값이 맞는지 판단할 수가 없다.
//   종전엔 여기서 `{"--model": v}` 를 만들어 넘겼고, 하네스가 그 모델을 모르면 harnessFlagArgs 가 **조용히
//   버려** `--model` 없이 실행됐다 — 그게 곧 «CLI 계정 기본 모델»(claude 는 fable)이고, 무인 배치가 가장
//   비싼 모델로 도는 결말이었다(원준님 2026-09-16: 증류가 페이블로 돌아 토큰이 다 빨렸다).
//   그래서 이 함수는 **희망값만** 실어 보내고, 확정은 하네스 해소 직후 enqueueHeadlessTask 가 한다.
export function headlessRun(
  cfg: { model?: string | null; effort?: string | null },
  params: Record<string, unknown>,
): { model: string | null; effort: string | null } {
  const from = (a: unknown, b: unknown): string | null => {
    for (const v of [a, b]) if (typeof v === "string" && v.trim()) return v.trim();
    return null;
  };
  return { model: from(cfg.model, params.model), effort: from(cfg.effort, params.effort) };
}

// #1884/#4008 헤드리스 실행 하네스 — 설정(행) 우선, 없으면 잡 params, 그래도 없으면 자동(의뢰자가 로그인한
//  하네스 기준, claude 우선). 값 검증은 접수 시 resolveHeadlessHarness 가 한다(헤드리스 불가 하네스면
//  error 로 보고 — 조용히 claude 로 바꾸지 않는다).
//  cfg 를 앞에 둔 이유: 증류기·분류기·관리기는 **자기 제공자를 스스로 정할 수 있어야 한다**(#4008). 종전엔
//   이 축이 잡 params 에만 있어서, 한 잡이 여러 레인을 돌리는데 제공자는 잡 하나로 묶여 있었다.
export function headlessHarness(params: Record<string, unknown>, cfg?: { harness?: string | null }): string | null {
  for (const v of [cfg?.harness, params.harness]) if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}

/** #6830 — 그 컴퓨터에서 이어서 쓸 AI 계정이 있나. 컴퓨터를 정하지 않았거나 고르지 못하면 없는 것으로 본다. 첫 판이 쓸 토큰을 든 계정은 세지 않는다 — 지금 막혀 있는 것이 그 토큰이다. */
async function canContinue(t: { requester: string; requester_session: string; harness: string; agent_key: string | null; timeout_sec: number }, node: string | null): Promise<boolean> {
  if (!node) return false;
  const [{ nextAccount }, { CENTRAL_NODE_ID, leaseEnvFor }] = await Promise.all([import("../../ai-accounts/delegate-live.js"), import("../../node/task-scheduler.js")]);
  return (await nextAccount(t, node === CENTRAL_NODE_ID ? null : node, { first: await leaseEnvFor(t) }).catch(() => null))?.state === "ready";
}

// #1058/#1061 헤드리스 위탁 접수 — 세션 주입 대신 위탁(delegate) 파이프라인에 태스크를 넣어 **매 실행 새 헤드리스 one-shot**
//  (`claude -p` · `codex exec` … — 빈 컨텍스트)으로 수행한다. agent_headless·map_unmapped_headless·classify_knowledge_headless 공용.
//  실행 하네스(#1884): 명시(o.harness) > 의뢰자가 로그인한 하네스(그 사람이 고른 기본 AI → claude) > claude. 종전엔 org_task.harness 를 안 써
//   DB 기본 'claude' 고정이었고, codex 로만 로그인한 의뢰자의 잡이 전부 자격 없는 claude -p 로 떠서 무출력 stall 로 죽었다.
//  띄우기·결과수집·노드분산(중앙 내장 노드 포함)은 위탁 시스템을 그대로 재사용.
//  왜 헤드리스: 상시세션은 컨텍스트 관성(옛 should 로 판단 — classify-knowledge-stale-session-inertia)이 있어 should 갱신
//   직후 재분류 같은 작업에서 갱신을 통째로 무시한다. 헤드리스는 매번 fresh 라 매 배치 최신 SoT 대비 판단이 정합적.
//  과금: 구독 크레딧(F5 실측 2026-07-15 — claude -p 가 공유 ~/.claude OAuth 로 실행, ANTHROPIC_API_KEY 부재 → 별도 API 과금 아님).
//   실행 신원 = 의뢰자(headlessRequester)의 클로드 로그인/프로필. 중앙 단일프로필 박스는 공유 로그인 폴백.
//  중첩 가드: 같은 잡의 이전 태스크가 아직 queued/running 이면 이번 주기는 건너뛴다(requester_session='cron:<id>' 마커) → pileup 방지.
//  fire-and-forget: 접수·배치까지가 잡 책임(실행·결과수집은 위탁 스케줄러가 5s tick 으로). 결과 요약은 org_task.result / delegate_status.
//  모델·추론강도(#4008): `model`/`effort` 는 **희망값**이다 — 하네스를 정한 **뒤에** automationFlags 가 확정한다.
//   비었거나 그 하네스가 모르는 값이면 그 하네스의 자동화 기본값으로 간다(catalog.AUTOMATION_DEFAULTS).
//   종전(flags 를 통째로 받던 시절)엔 여기에 이미 굳은 `--model` 이 들어와, 하네스가 모르면 조용히 버려지고
//   CLI 계정 기본(=가장 비싼 모델)으로 돌았다. 그 자리를 닫는 것이 이 함수의 새 책임이다.
/** 헤드리스로 맡길 일 하나. */
export interface HeadlessWork {
  prompt: string; requester: string; jobId: string; repo?: string | null; harness?: string | null; model?: string | null; effort?: string | null; extra?: Record<string, unknown>; marker?: string; nodePref?: string | null;
  // #5235 — 같은 일을 다른 잡도 낼 수 있을 때 그 잡들의 표식. 이 중 하나라도 대기·실행 중이면 건너뛴다(marker 는 늘 본다).
  guardMarkers?: string[];
  // #4012 T3 — 실행 프로필. 'context' = 기본 제공 맥락 잡(증류·분류·관리) — 샌드박스 op 가 있는 박스에서는 중앙 샌드박스로만 간다.
  execProfile?: "context" | null;
  // #6744 — 이 위탁의 판에 거는 규칙(도구 목록 · 실행 인자 · 저장 규약). 작업 행에 그대로 적힌다(node/task-rules.ts).
  runRules?: TaskRules | null;
  // #6830 — 이 업무를 맡은 에이전트. 이 에이전트에 할당된 계정 → 워크스페이스 계정 → 의뢰자의 로그인 차례로 돈다(ai-accounts/duty.ts).
  //  정리 업무가 아닌 정기 작업은 비워 두면 기본 에이전트가 맡는다. null 은 «적지 않는다» 다.
  agentKey?: string | null;
  agentBinding?: "schedule" | "collect";
  // #6830 — 이 위탁의 시간 상한(초). 비우면 위탁의 기본값(60분)이다.
  timeoutSec?: number;
}
type Stopped = { status: string; summary: unknown };

/**
 * 이 위탁을 지금 맡길 수 있는지와 무엇으로 돌지를 정한다. 접수하지 않는다 — 접수(enqueueHeadlessTask)와 모의 실행(agent-runtime/delegate-preview)이 같은 답을 쓴다.
 *  dry = 모의 실행이다. 로그인을 확인하려고 세션을 열거나, 이어서 쓸 계정의 토큰을 빌리거나, 멈췄다고 알리지 않는다. 그래서 모르게 된 것은 unknown 에 적는다.
 */
export async function headlessTask(o: HeadlessWork, dry = false): Promise<
  { stop: Stopped; busy?: true } | { input: NewTask; harness: string; run: ReturnType<typeof import("../../terminal/catalog.js").automationFlags>; from?: DutyFrom; unknown: string[] }> {
  // 중첩 방지 마커 — 기본은 잡 단위(cron:<job>). #1289 증류기처럼 한 잡이 여러 배치를 병렬 접수하면 배치별로 갈라
  //  넘긴다(cron:<job>#<key>) — 안 그러면 첫 배치가 나머지를 전부 '진행 중'으로 막는다.
  const marker = o.marker || "cron:" + o.jobId;
  const extra = o.extra ?? {};
  // 중첩 방지 — 이전 실행분이 아직 대기/실행 중이면 이번 주기는 건너뛴다(분류의 '인박스 비면 skip' 과 같은 결의 idempotency).
  try {
    const inflight = await q(itemsPool,
      `SELECT id, status FROM org_task WHERE requester_session = ANY($1::text[]) AND status IN ('queued','running') ORDER BY id DESC LIMIT 1`,
      [[marker, ...(o.guardMarkers ?? [])]]);
    if (inflight.length) return { busy: true, stop: { status: "ok", summary: { skipped: "이전 실행 아직 진행 중", task_id: inflight[0].id, task_status: inflight[0].status, ...extra } } };
  } catch { /* org_task 부재 등 — 계속 진행(생성 시점에 다시 실패하면 그때 보고) */ }

  const unknown: string[] = [];
  const { resolveHeadlessHarness, resolveSandboxHarness, savedLogins } = await import("../../node/headless-harness.js");
  const { isContextJob, sandboxAvailable } = await import("../../node/sandbox-task.js");

  // 실행 하네스(#1884) — 명시가 무효(헤드리스 불가)면 접수하지 않고 잡 결과로 말한다. 로그인 프로브 실패는 안에서 claude 로 접는다.
  //  #4052 후속 — 샌드박스 판으로 갈 맥락 잡(매니지드)은 **로그인 프로브를 부르지 않는다**. 그 판은 저장된 헤드리스 자격으로 돌고,
  //   프로브는 사람 없는 새 워크스페이스에도 로그인 세션을 띄워 테넌트를 못 재우게 했다(resolveSandboxHarness 머리말).
  //   판정은 배정(task-scheduler)과 같은 두 술어다 — 여기서 갈리면 프로브 없이 고른 하네스가 tmux 판으로 가거나 그 반대가 된다.
  const context = isContextJob({ exec_profile: o.execProfile ?? null });
  const sandboxed = context && sandboxAvailable();
  //  #6830 — 중앙 샌드박스로 가는 정리 업무는 AI 계정 목록에서 고른다. 의뢰자는 그대로다 — 누구의 권한으로 읽고 쓰는지는 계정과 따로다.
  //   로그인한 계정이 하나도 없으면(connect) 아래 종전 길이 의뢰자에게 연결을 부탁한다. 고르다 실패해도 종전 길로 간다.
  const wants = isHeadlessLoginHarness(o.harness?.trim() ?? "") ? o.harness!.trim() as "claude" | "codex" : null;
  let turn: DutyTurn | null = null;
  if (!dry && sandboxed && (wants || !o.harness?.trim())) {
    try { turn = await (await import("../../ai-accounts/duty-live.js")).takeDutyTurn({ runner: o.requester, agentKey: o.agentKey ?? null, harness: wants }); }
    catch (e) { (await import("../../log.js")).logger.warn({ e: (e as Error)?.message, requester: o.requester }, "정리 업무의 AI 계정을 고르지 못했다 — 의뢰자의 자격으로 접수한다"); }
  }
  if (turn?.do === "wait") {
    const { stop } = turn, skipped = stop.code === "limit_reached" ? "실행 계정 사용 한도 소진 — 풀릴 때까지 대기" : stop.plan ? "쓸 수 있는 AI 계정이 없습니다. 구독이 끝났거나, 결제가 밀렸거나, 조직에서 사용을 끈 계정이 있습니다" : stop.code === "login_required" ? "쓸 수 있는 AI 계정의 로그인이 모두 풀렸습니다 — 다시 로그인하면 이어서 돕니다" : "AI 계정의 토큰을 새로 받는 중 — 다음 차례에 이어서 돕니다";
    return { stop: { status: "ok", summary: { skipped, ...(stop.until ? { hold_until: new Date(stop.until).toISOString() } : {}), requester: o.requester, ...extra } } };
  }
  const account = turn?.do === "run" ? turn : null;
  // 수집 담당은 격리 실행의 계정 선택과 독립적이다. 담당 연결이 없는 기존 개인 정리는 그대로 유지한다.
  const agentKey = context ? (o.agentBinding === "collect" || account || !sandboxed ? o.agentKey ?? null : null) : o.agentKey !== undefined ? o.agentKey : await (await import("../../v6/record/task-agent.js")).agentOfTask({ requester: o.requester, session: null });
  let harness: string;
  const seen = dry ? savedLogins(() => unknown.push("AI 로그인을 확인하지 못해 Claude Code로 가정했습니다. 실행할 때 다시 확인합니다.")) : undefined;
  try {
    harness = account ? account.harness : sandboxed
      ? await resolveSandboxHarness(o.requester, o.harness ?? null)
      : await resolveHeadlessHarness(o.requester, o.harness ?? null, context, seen);
  } catch (e) { return { stop: { status: "error", summary: { error: (e as Error)?.message ?? String(e), requester: o.requester, ...extra } } }; }

  // 한도 소진 쉬기(#5160) — 이 계정(의뢰자×하네스)의 마지막 배치가 사용 한도로 죽었으면 풀릴 때까지 내지 않는다.
  //  종전엔 2~3초 만에 죽을 배치를 매 주기 다시 내서 하루 413건이 실패로 쌓였다(왜 다른 장치가 못 잡는지는 quota-hold.ts 머리말).
  //  skip 은 ok 로 돌려준다 — error 면 크론 브레이커가 잡을 꺼 버려 풀린 뒤에도 사람이 다시 켜야 한다. task_id 를 싣지 않는다
  //   (acceptedTaskId 가 skipped 를 접수로 보지 않으니 «봤음» 표식도 안 남고, 자료는 인박스에 그대로 남아 풀린 뒤 처리된다).
  //  연결된 다른 AI 로 넘어갈 수 있으면 위에서 이미 넘어갔다(#6657) — 여기 걸리는 것은 넘어갈 곳이 없거나 AI 를 명시한 일이다.
  //  #6830 — 샌드박스 밖에서 도는 위탁은 한도에 걸리면 같은 컴퓨터에서 다음 AI 계정으로 이어진다(node/task-scheduler). 이을 계정이 있으면 쉬지 않는다.
  //   컴퓨터를 정하지 않은 정리 업무는 중앙에서 본다. 거기에 이을 계정이 있으면 거기서 돌게 정한다 — 다른 컴퓨터에서는 그 계정을 쓰지 못할 수 있다.
  const { CENTRAL_NODE_ID, capCentral } = await import("../../node/task-scheduler.js");
  let node = o.nodePref ?? null;
  try {
    if (!account && isHeadlessLoginHarness(harness)) {
      const { readLimits } = await import("../../org/credentials/headless-choice.js");
      const { limit, hold } = (await readLimits(o.requester, context))[harness];
      if (hold && limit && dry) unknown.push("이 AI 계정은 사용 한도에 도달했습니다. 이어서 쓸 계정이 있는지는 실행할 때 확인합니다. 없으면 한도가 풀릴 때까지 실행하지 않습니다.");
      else if (hold && limit) {
        const at = sandboxed ? null : node ?? (context && capCentral() > 0 ? CENTRAL_NODE_ID : null);
        if (!(await canContinue({ requester: o.requester, requester_session: marker, harness, agent_key: agentKey, timeout_sec: o.timeoutSec ?? 3600 }, at))) {
          return { stop: { status: "ok", summary: { skipped: "실행 계정 사용 한도 소진 — 풀릴 때까지 대기", hold_until: limit.until, requester: o.requester, harness, ...extra } } };
        }
        node = at;
      }
    }
  } catch (e) {
    //  조회 실패 — 종전처럼 낸다(쉬기는 비용 절감일 뿐, 막히면 안 된다). 단 조용히 꺼지면 하루 수백 건 실패가 말없이 돌아오므로 남긴다.
    const { logger } = await import("../../log.js");
    logger.warn({ e: (e as Error)?.message, requester: o.requester, harness }, "한도 쉬기 조회 실패 — 쉬지 않고 접수");
  }

  // 모델·추론강도 확정(#4008) — **하네스가 정해진 지금** 대입한다(왜 여기인지는 headlessRun 주석).
  //  dropped 는 «설정값이 이 하네스 것이 아니어서 기본으로 갈아탔다» 는 관측 — 잡 요약에 실어 조용히 넘어가지 않게 한다.
  const { automationFlags } = await import("../../terminal/catalog.js");
  const run = automationFlags(harness, { model: o.model, effort: o.effort });

  // nodePref(#1881) — 잡이 실행 위치를 고정할 수 있다(예: node="central" = 게이트웨이 박스에서).
  //  기본은 미지정(스케줄러 자유 배정 — 오프로드 취지). matchNode 가 node_pref 있으면 그 노드만 후보로 삼는다.
  return { input: { requester: o.requester, requesterSession: marker, prompt: o.prompt, harness, repo: o.repo ?? null, flags: run.flags, nodePref: node, execProfile: o.execProfile ?? null, runRules: o.runRules ?? null, aiAccount: account?.account ?? null, agentKey, agentBinding: o.agentBinding, timeoutSec: o.timeoutSec },
    harness, run, ...(account ? { from: account.from } : {}), unknown };
}

export async function enqueueHeadlessTask(o: HeadlessWork): Promise<Stopped> {
  const next = await headlessTask(o);
  if ("stop" in next) return next.stop;
  const { input, harness, run, from } = next, extra = o.extra ?? {};
  const [{ createTask }, { tryAssignNow }] = await Promise.all([import("../../node/task-store.js"), import("../../node/task-scheduler.js")]);
  let task: Awaited<ReturnType<typeof createTask>>;
  try { task = await createTask(input); }
  catch (e) { return { status: "error", summary: { error: "위탁 태스크 생성 실패: " + ((e as Error)?.message ?? String(e)), requester: o.requester, harness } }; }

  // 요청→즉답: 지금 배치 가능한지 그 자리에서 판정(위탁 스케줄러 tick 을 안 기다림). 안 되면 큐에 남겨 상한 내 재시도(중첩가드가 pileup 차단).
  let assign: Awaited<ReturnType<typeof tryAssignNow>>;
  try { assign = await tryAssignNow(task); }
  catch (e) { return { status: "error", summary: { error: "배치 오류: " + ((e as Error)?.message ?? String(e)), task_id: task.id } }; }

  //  model·effort 를 요약에 싣는다(#4008) — 종전엔 **무엇으로 돌았는지 어디에도 안 남아서**, 증류가 몇 주째
  //   가장 비싼 모델로 돌고 있는 것을 청구서를 보고서야 알았다. 관측이 없으면 같은 사고가 또 조용히 난다.
  const ran = { harness, model: run.flags["--model"] ?? null, effort: run.flags["--effort"] ?? null, ...(from ? { account_from: from } : {}),
    ...(run.dropped.length ? { ignored_settings: run.dropped } : {}) };
  // 미배정을 무엇으로 적을까(#3994 T5 · #968) — **자리 부족만 정상**이고 나머지는 실패다.
  //  종전엔 전부 ok 였다: 후보가 하나도 없어 10분 뒤 죽을 배치도 «정상 접수» 로 기록돼, 크론 화면도
  //  서킷 브레이커도 10시간 동안 아무 말을 하지 않았다(실측 199/200 실패). 판정은 assign-outcome(순수).
  const { headlessEnqueueStatus } = await import("../../node/assign-outcome.js");
  if (!assign.assigned) {
    const status = headlessEnqueueStatus({ assigned: false, code: assign.code });
    return { status, summary: { task_id: task.id, queued: status === "ok", assign_code: assign.code ?? null, reason: assign.reason, requester: o.requester, ...ran, ...extra } };
  }
  return { status: "ok", summary: { task_id: task.id, assigned_node: assign.nodeId, requester: o.requester, ...ran, ...extra } };
}
