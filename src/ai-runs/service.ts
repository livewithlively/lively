// 앱 AI 실행 — 흐름 (#4488 앱 v2-9). 입구 하나 `/_lively/ai/runs`(= 능력 app_ai_run).
//
//  접수(submitRun) → 실행 계정(지정해 둔 것 · 없으면 요청한 사람부터 차례대로 · accountFor) → 실행 자리(단발+API 키 = 프록시 · 그 밖 = 작업 컨테이너)
//   → 상한(앱당 빈도 · 사람당 동시 · 워크스페이스 동시 · 앱당 하루 토큰) → 앱 판 지시(#5082 — 그 사람 · 주소의 판에서 한 번)
//   → 실행 행 → 프록시면 뒤에서 LLM 한 번(runProxy) · 작업이면 작업 컨테이너 접수(지시는 작업 행에 함께)
//   → 결과 형식 판정(스키마 — 어긋나면 «형식에 맞게 다시» 1회) → 끝.
//  작업 컨테이너에 붙은 실행은 그 작업 행의 상태를 따라간다(syncRun — 작업이 끝나면 걷기(agent-jobs reapJob)가 알리고, 정비(sweepAiRuns)와 읽기(getRun)도 맞춘다).
//  이어받기(#5101 · 상민 2026-10-28 «A»): 앱이 끝난 답을 검사하고 어긋나면 resume_run_id + 사유(prompt)로 다시 보낸다 — 그 대화를 잇는 **새 실행**이다.
//   같은 앱 · 같은 요청자만 · 실행 계정 · 자리 · 작업 폴더는 앞 실행 것 · 한 질문당 상한(max_resumes). 단발은 앞 대화를 엮어 보내고(resumeHistory),
//   작업은 앞 작업의 대화를 갈라 잇는다(API 키 작업은 게이트웨이가 보관한 대화 기록을 판이 되돌려 놓는다 — agent-jobs/plan.TRANSCRIPT_GZ_MAX).
//
//  누가 보내나: 앱 화면(app-ui · app-front — runAppTool 의 같은 판정) · 앱 서버(앱 서버 토큰 + 사람 신원 — 능력 REST) · 사람(도구 호출 · app_id 지정).
//   구독 실행은 그 구성원 본인이 보낸 것 · 그 사람 세션에 초대받은 사람이 그 세션에서 보낸 것만(plan.subscriptionRefusal). API 키 에이전트 작업은 사람이
//   보내면 그 사람의 자리(홈)에서, 앱 서버가 보내면 «홈 없는 작업 컨테이너»(#4891 — 전용 계정 · 빈 홈 · 앱 폴더만)에서 돈다 — 앱 서버 코드가 사람의
//   홈(자격 · 토큰)을 쓰는 작업을 띄우지 못하게(agent-jobs/launch.ts 머리말).
//  공용 시트(#5081 · 상민 2026-10-28): 관리자가 지정하고 그 계정 본인이 동의한 구독은 워크스페이스 구성원 누구의 요청이든 받는다 — 앱 서버가 사람
//   신원을 실어 보낸 요청도. 그 실행은 시트 계정의 홈(Claude 로그인)에서 돌고(홈 없는 자리가 아니다), 작업 AI 의 라이블리 신원은 **물은 사람**이다
//   (제안자 = 물은 사람 · 그 사람이 못 보는 것은 작업도 못 본다 — agent-jobs/live.mintMcpToken). 시트 홈은 구성원 모두가 함께 쓰므로 앱 폴더에서만 돈다.
//  앱 서버가 보낸 본인 요청(#1639 · 상민 2026-11-02): 앱 서버가 실은 사람 신원이 구독 주인 본인이면 그 구독으로 돈다 — 자리는 그 사람의 홈(Claude 로그인이
//   거기 있다 · 홈 없는 자리엔 구독 로그인이 없다). 공용 시트와 같은 울타리다: 앱 폴더에서만 · 작업 AI 토큰은 앱 서버 급(그 사람 ∩ 앱 동의) · 홈에 키트를 새로 심지
//   않는다. 다른 것 둘 — 시트의 «기본 권한뿐» 조건은 없다(제 계정에 제 질문이다 · 높은 권한 구성원도 된다) · 앱당 하루 토큰 상한을 탄다(공용 시트는 안 탄다).
//   그 신원이 사람이 보지 않는 자리(세션을 밝힌 위탁 · 상시 세션 · 작업 AI)에서 왔으면 거절한다(callerUnattended).
//   ★ 백그라운드 작업(돌기 신원)당 실행 수 상한은 두지 않는다 — 사람당 동시(기본 2) · 앱당 분당(30) · 앱당 하루 토큰이 이미 묶는다. 작업 한 번은 15분이고 작업이 다음
//    작업을 시작하면 깊이 3까지 이어진다. 앞단 서명 신원도 수명(최대 15분) 동안 같은 꼴이라 작업에만 건 상한은 그쪽을 못 막는다.
//  생각 깊이(effort — 하네스 `claude -p --effort`): 작업 컨테이너 실행만 받는다(프록시는 하네스가 없어 400). 작업 행에 적어 판이 하네스 인자로 싣고
//   실행 행에도 기록한다(보기 · 목록). 이어받기 · 형식 재시도는 앞 작업 행의 값을 잇는다(model 과 같다 — 이어받기는 주면 바꾼다).
//  관리자는 남의 실행의 상태·오류만 본다(지시·답은 보낸 사람 것 — 작업 컨테이너와 같은 규칙).
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { LivelyUser } from "../context.js";
import type { OrgApp } from "../org/store/apps.js";
import type { Viewer } from "../apps/visibility.js";
import { narrowAllowlist } from "../apps/app-job-tools.js";
import type { AiRunPolicy } from "../org/policies/ai-run-policy.js";
import type { AgentJobRow, NewAgentJob } from "../agent-jobs/store.js";
import { CARRY_ON, EFFORT_LEVELS, RUNNER_GATEWAY_URL, isEffort, type Effort } from "../agent-jobs/runner.js";
import { STEPS_MAX, usedTools } from "../agent-jobs/plan.js";
import { askAgent, cancelAgentRun, syncAgentRun, type AgentHandleDeps } from "./agent-handle.js";
import { RateWindow } from "../apps/app-chat-send.js";
import { CONSENT_REQUIRED } from "../apps/app-consent.js";
import { describeGrantGap, type GrantGap } from "../apps/grant.js";
import { isExternalExecutionSessionId } from "../org/auth/agent-identity.js";
import {
  DEFAULT_MODEL, JOB_NAME_RE, LABEL_MAX, MODEL_RE, PROMPT_MAX, RESUME_REASON_MAX, SYSTEM_MAX, executorFor, isAppServerOwn, isEndedRun, isSharedSubscriptionId, judgeOutput, overDailyBudget,
  resolveAccount, resumeHistory, resumeInputError, resumeLabel, resumeLimitRefusal, resumeRefusal, retryInstruction, runKindOf, runStatusOfJob, schemaInputError, schemaInstruction,
  seatShared, serviceSeatConsented, subscriptionRefusal, waitSecOf,
  type AiAccount, type AiAccountSettings, type ChatTurn, type ResumeLink, type RunKind, type SeatTerms, type SessionTie,
} from "./plan.js";
import type { SingleShotInput, SingleShotOutput, Usage } from "./anthropic.js";
import type { AiRunRow, AiRunSummaryRow, NewAiRun } from "./store.js";
import { askerOfRun, chooseRunAccount, refusalText, triedIn, type ChooseInput, type RunAccountNote, type RunSurface } from "./account.js";
import type { AccountPicker } from "../ai-accounts/pick.js";
import { accountId, WORKSPACE_KEY, type Account, type Asker, type StuckOwner } from "../ai-accounts/choose.js";
import { LATE_LOGIN } from "../ai-accounts/logins.js";
import { troubleOf } from "../agent-runtime/account-plan.js";

type Store = typeof import("./store.js");

export interface SubmitJobInput {
  requester: string; accountKind: "api_key" | "subscription"; accountMember: string | null; appId: string; projectId: number | null;
  model: string | null; label: string | null; prompt: string; timeoutMin: number | null; bare: boolean; resumeJobId: number | null;
  /**
   * #4891 사람 홈 없는 작업 컨테이너에서 돌린다(앱 서버가 보낸 에이전트 작업) — 앱 폴더에서만(projectId 는 null).
   *  필수다 — 접수하는 자리(첫 접수 · 형식 재시도)가 하나라도 빠뜨리면 앱 서버의 에이전트 작업이 사람 홈에서 돈다(격리 리뷰).
   */
  homeless: boolean;
  /**
   * #5081 공용 시트로 도는 실행 — 시트 계정의 홈(로그인)에서 돌되 작업 AI 의 라이블리 신원은 보낸 사람(requester)이다. 앱 폴더에서만(projectId 는 null).
   *  필수다 — 접수하는 자리(첫 접수 · 형식 재시도)가 하나라도 빠뜨리면 물은 사람의 작업이 시트 계정의 이름 · 권한으로 돈다.
   */
  sharedSeat: boolean;
  /**
   * #1639 앱 서버가 보낸, 물은 사람 본인의 구독 실행 — 그 사람의 홈(로그인)에서 돌되 공용 시트와 같은 울타리다(앱 폴더만 · 작업 AI 토큰은 앱 서버 급 · 키트를 심지 않는다).
   *  필수다 — 접수하는 자리(첫 접수 · 이어받기 · 형식 재시도)가 하나라도 빠뜨리면 앱 서버가 부린 AI 가 그 사람 이름의 세션 · 파일 · 계정 길을 연다.
   */
  appServerOwn: boolean;
  /**
   * #5082 앱 판 지시(ai.instructions)의 글 — 작업 행에 함께 적어 판이 하네스 시스템 지시로 싣는다(작업 폴더 지시는 읽지 않는다). 없으면 null.
   *  필수다 — 형식 재시도가 빠뜨리면 그 턴은 지시 · 잠금 없이 작업 폴더의 CLAUDE.md 를 읽는다.
   */
  appInstructions: string | null;
  /**
   * 앱이 «라이블리 MCP 만» 으로 선언한 작업(ai.mcp_only) — 작업 행에 적어 판이 내장 도구를 끄고 앱 토큰의 MCP 만 싣는다(runner.claudeJobArgv).
   *  필수다 — 접수하는 자리(첫 접수 · 이어받기 · 형식 재시도)가 하나라도 빠뜨리면 그 턴은 내장 도구를 연 채 박스의 폴더에 닿는다.
   */
  mcpOnly: boolean;
  /**
   * 작업별 라이블리 도구 허용 목록(ai.tools) — 작업 행에 적어 판이 뜰 때 작업 토큰의 도구 상한으로 싣는다(agent-jobs/service.onBoot). null = 좁히지 않음.
   *  필수다(mcpOnly 와 같은 까닭) — 접수하는 자리가 하나라도 빠뜨리면 그 턴의 에이전트가 앱 동의 전체(앱 서버용 SQL 등)를 쓴다.
   */
  toolAllowlist: string[] | null;
  /**
   * 하네스 생각 깊이(`--effort`) — 작업 행에 적어 판이 하네스 인자로 싣는다(runner.claudeJobArgv). null = 하네스 기본.
   *  필수다 — 접수하는 자리(첫 접수 · 이어받기 · 형식 재시도)가 하나라도 빠뜨리면 그 턴은 말없이 기본 깊이로 돈다(깊이를 견주는 앱의 비교가 거짓이 된다).
   */
  effort: Effort | null;
}

/**
 * (순수) AI 실행의 작업 접수 → 작업 컨테이너 행(#4891) — 홈 없는 표시 · 공용 시트 표시(#5081)를 그대로 옮긴다(빠지면 앱 서버의 에이전트 작업이
 *  사람 홈에서 돌거나, 물은 사람의 작업이 시트 계정의 이름으로 돈다). 작업 폴더 · 이어받을 대화 · 시간 상한은 부르는 쪽(live.submitJob)이 정한다.
 */
export function agentJobOfRun(j: SubmitJobInput, o: { cwd: string; resumeConversation: string | null; timeoutSec: number }): NewAgentJob {
  return {
    requester: j.requester, accountKind: j.accountKind, accountMember: j.accountMember, appId: j.appId, projectId: j.projectId, cwd: o.cwd,
    harness: "claude", model: j.model, label: j.label, prompt: j.prompt, resumeConversation: o.resumeConversation, resumeJobId: j.resumeJobId,
    timeoutSec: o.timeoutSec, bare: j.bare, homeless: j.homeless, sharedSeat: j.sharedSeat, appServerOwn: j.appServerOwn, appInstructions: j.appInstructions, mcpOnly: j.mcpOnly,
    toolAllowlist: j.toolAllowlist, effort: j.effort,
  };
}

/** 이어받을 작업의 사실(#5101) — 작업 폴더 · 모델 · 그 대화 id · 이을 대화가 남았나(대화 id 와, API 키 작업이면 게이트웨이가 보관한 기록) · 없으면 그 까닭. */
export interface ResumeTarget {
  projectId: number | null; model: string | null; conversation: string | null; resumable: boolean; why: string | null;
  /** 그 대화를 게이트웨이가 보관하나 — 그러면 어느 자리에서든 잇는다. 아니면 그 사람의 홈에만 있다. */
  bundled: boolean;
  /** 홈 없는 자리에서 토큰만 빌려 돈 작업인가(#6745). */
  lent: boolean;
}

export interface AiRunDeps extends Omit<AgentHandleDeps, "store" | "agentWork"> {
  /** #6667 등록 에이전트에게 맡기는 일 — 대화 실행 코어(agent-runtime)의 접수 · 보기 · 멈춤 · 단계. */
  agentWork: AgentHandleDeps["agentWork"] & { steps(runId: number): Promise<unknown[]> };
  store: Pick<Store, "insertAiRun" | "getAiRun" | "getAiRunByToken" | "getAiRunByJob" | "setAiRunJob" | "setAiRunProxyToken" | "markAiRunRunning" | "retryAiRun"
    | "finishAiRun" | "openJobRuns" | "staleProxyRuns" | "openRunCountOf" | "listAiRuns" | "appConversations" | "insertLlmCall" | "tokensUsedTodayByApp" | "appServerOwnTokensToday" | "agentTokensToday" | "aiRunSharedSeat"
    | "aiRunResumeLink" | "resumeCountOfRoot" | "insertResumedAiRun" | "aiRunEffort" | "aiRunAgentRun" | "aiRunOfAgentRun" | "setAiRunAgentRun"
    | "aiRunAccountNote" | "setAiRunAccountNote" | "moveAiRunAccount" | "lentTokensToday">;
  /** #5101 이어받을 작업(앞 실행의 작업 행)의 사실 — 작업 행이 없으면(보존 정리로 지워짐) null. */
  resumeTarget(jobId: number): Promise<ResumeTarget | null>;
  policy(): Promise<AiRunPolicy>;
  accountSettings(): Promise<AiAccountSettings>;
  /** 워크스페이스 Anthropic API 키(org_credential anthropic_api_key) — 없으면 null. 값은 LLM 호출 헤더에만 쓴다. */
  apiKey(): Promise<string | null>;
  /** 그 키의 Anthropic 워크스페이스 id(자격 meta.workspace_id) — 워크스페이스에 묶이지 않은 키는 이게 있어야 돈다. 없으면 null. */
  apiWorkspaceId?(): Promise<string | null>;
  /** #6745 계정을 고르는 규칙(대화 · 정기 업무와 같은 것) — 워크스페이스 API 키에는 이 앱의 하루 한도를 건다. */
  accounts(appId: string): AccountPicker;
  runSurface(): Promise<RunSurface>;
  /** 이 사람의 중앙 홈에 Claude 로그인이 있나(ai-runs/account atHome). 읽지 못하면 던진다. */
  loginAtHome(memberId: string): Promise<boolean>;
  /** 실행이 끝났다 — 계정 탓에 실패했으면 그 계정에 막힘을 적고, 잘 돌았으면 지운다. 계정 탓이 아닌 실패는 적지 않는다. */
  noteAccount(a: Account, o: { ok: boolean; text: string | null }): Promise<void>;
  /** 사람이 시키지 않은 앱의 실행이 AI 계정 때문에 멈췄다 — 앱의 책임자와 로그인이 풀린 계정의 주인에게 알린다(ai-accounts/stopped). 기다리지 않는다. */
  stopped?(x: { appId: string; code: string; message: string; expired: readonly StuckOwner[] }): void;
  getApp(appId: string): Promise<OrgApp | null>;
  /** 이 사람이 이 앱을 지금 쓸 수 있나(보임 · 켜짐 · 동의) — 안 되면 던진다. */
  assertAppUsable(user: LivelyUser, appId: string): Promise<void>;
  /** 작업 컨테이너 접수(agent-jobs/service.enqueueAgentJob) — 대기열이 차면 429 를 던진다. */
  submitJob(j: SubmitJobInput, user: LivelyUser): Promise<{ id: number }>;
  getJob(id: number): Promise<AgentJobRow | null>;
  cancelJob(id: number, user: LivelyUser): Promise<void>;
  /** 단발 한 번(anthropic.singleShot) — 시험이 바꿔 끼운다. */
  singleShot(apiKey: string, i: SingleShotInput, signal: AbortSignal): Promise<SingleShotOutput>;
  /** 프록시 토큰 — 값은 돌려주고 해시만 적는다. */
  newProxyToken(): { token: string; hash: string };
  /** #5082 앱 판 지시 — 그 작업 이름이 ai.instructions 를 선언했으면 «부른 사람(주소)의 판» 파일의 글(apps/app-job-instructions.resolveJobInstructions).
   *  선언이 없으면 null · 선언했는데 못 읽으면 던진다(지시 없이 돌리지 않는다). 없으면(시험) 앱 판 지시를 쓰지 않는다. */
  instructions?(app: OrgApp, who: Viewer, job: string): Promise<string | null>;
  /** #5082 그 작업 행에 실린 앱 판 지시(agent-jobs/store.agentJobAppInstructions) — 형식 재시도가 같은 글을 싣는다. 없으면 null. */
  jobInstructions?(jobId: number): Promise<string | null>;
  /** 그 작업 이름이 «부른 사람(주소)의 판» 의 ai.mcp_only 에 있나(apps/app-job-mcp-only.resolveJobMcpOnly). 앱을 볼 수 없으면 던진다.
   *  필수다 — 배선이 빠지면 «MCP 만» 으로 선언한 작업이 내장 도구를 연 채 돈다(빠진 배선을 컴파일이 잡게 · 앱 판 지시의 선택 배선과 다르다). */
  mcpOnly(app: OrgApp, who: Viewer, job: string): Promise<boolean>;
  /** 그 작업 행의 «라이블리 MCP 만» 표시(agent-jobs/store.agentJobMcpOnly) — 이어받기 · 형식 재시도가 싣는다. 필수다(위와 같은 까닭). */
  jobMcpOnly(jobId: number): Promise<boolean>;
  /** 그 작업 이름의 라이블리 도구 허용 목록(«부른 사람(주소)의 판» 의 ai.tools — apps/app-job-tools.resolveJobTools). 없으면 null. 앱을 볼 수 없으면 던진다.
   *  필수다(위와 같은 까닭) — 배선이 빠지면 목록을 선언한 작업이 앱 동의 전체로 돈다. */
  toolAllowlist(app: OrgApp, who: Viewer, job: string): Promise<string[] | null>;
  /** 그 작업 행의 허용 목록(agent-jobs/store.agentJobToolAllowlist) — 이어받기 · 형식 재시도가 싣는다. 필수다(위와 같은 까닭). */
  jobToolAllowlist(jobId: number): Promise<string[] | null>;
  /** 그 작업 행의 생각 깊이(agent-jobs/store.agentJobEffort) — 이어받기(안 주면) · 형식 재시도가 싣는다. 못 읽으면 던진다.
   *  필수다 — 배선이 빠지면 이어받은 턴 · 재시도 턴이 말없이 기본 깊이로 돈다. */
  jobEffort(jobId: number): Promise<Effort | null>;
  /** #5827 1단계 — 실행에 박힌 에이전트(org_app_ai_run.record_agent · 없으면 null). 에이전트의 실행은 이어받지 않는다. 생략 = 박힌 에이전트 없음. */
  runRecordAgent?(runId: number): Promise<string | null>;
  /** #5827 1단계 — 옛 갈래(작업에 바로 붙은 실행)로 돈 에이전트 실행의 책임자(없으면 null). 책임자도 그 실행을 본다. 지금의 에이전트 실행은 코어의 «최근 실행» 이 누가 볼지 정한다. */
  runAgentSponsor?(runId: number): Promise<string | null>;
  /** 그 작업 행의 도구 호출 단계(agent-jobs/store.agentJobSteps) — 작업 실행 하나 보기가 싣는다. 없으면 null. */
  jobSteps(jobId: number): Promise<unknown[] | null>;
  /** 지금 열린 프록시 호출 수를 세는 자리(워크스페이스 동시 상한). */
  inflight: { take(key: string, max: number): boolean; release(key: string): void; count(key: string): number };
  rate: RateWindow;
  tenant(): string;
  later(fn: () => Promise<unknown>, ms: number): void;
  now(): number;
  /** 이 앱이 붙은 세션 중 이 사람이 들어갈 수 있는 것(targets 의 attached). */
  attachedSessions(appId: string, member: string): Promise<Array<{ session_id: string; title: string; owner_is_you: boolean }>>;
  /** 구독 실행 계정의 로그인 판정(aiLoginCheck · 짧게 기억) — 모르면 null. */
  subscriptionLoggedIn(member: string): Promise<boolean | null>;
  /** 요청이 매인 세션(ctx.session — MCP 헤더 · 앱 화면 다리가 서버 쪽에서 붙임)의 주인과, 이 사람이 그 세션에 들어갈 수 있나(apps/session-apps). 세션이 없으면 owner null. */
  sessionTie(sessionId: string, member: string): Promise<SessionTie>;
  isAdmin(user: LivelyUser): boolean;
  /** 이 토큰이 작업 컨테이너의 작업 토큰인가(agent-jobs store.isAgentJobToken) — 작업이 작업을 낳지 않게(#4490 규칙과 같다). */
  isJobToken(tokenHashPrefix: string): Promise<boolean>;
  /**
   * #5081 구성원의 사실 — 이 워크스페이스의 활성 사람 구성원인가(구성원 표 state · kind + 워크스페이스 소속) · 기본 권한 밖의 권한이 있나(plan.seatElevated).
   *  없는 사람(앱 서버 id 포함)은 { active: false, elevated: false }. 공용 시트 판정(시트 계정 · 보낸 사람)이 쓴다.
   */
  memberFacts(member: string): Promise<{ active: boolean; elevated: boolean }>;
  /**
   * #1639 이 앱 서버 호출의 사람 신원이 사람이 보지 않는 자리에서 왔나 — 돌기 신원(도구 부르기 · 백그라운드 작업)이면 그 행의 표시(callerUnattended 가 잰 값),
   *  앞단 서명 신원이면 아니다. 앱 서버의 본인 구독 판정에만 묻는다.
   */
  appServerUnattended(user: Pick<LivelyUser, "appCallId" | "appJobId">): Promise<boolean>;
  /**
   * #1782 이 앱 서버 호출이 사람이 시키지 않은 작업(슬랙 다리의 run_as · 앱 v2 #121 앱 정기 작업)에서 왔나 — 백그라운드 작업의 돌기 신원이면 그 행의 표시(apps/app-jobs-store.appJobAutomation).
   *  참이면 개인 구독을 거절한다(plan.AUTOMATION_REFUSAL — 공용 시트는 받는다 · 상민 2026-11-22). 없는 자리(시험의 옛 가짜)는 아니다로 본다.
   */
  appServerAutomation?(user: Pick<LivelyUser, "appCallId" | "appJobId">): Promise<boolean>;
  /**
   * #1644 그 사람(작업 토큰의 주인)의 이 앱 동의가 그 판의 지금 선언 전체를 덮나 — 덮지 못하면 덮지 못한 것과 동의할 곳, 덮으면(또는 판정할 수 없으면) null
   *  (apps/app-consent-gap.launchConsentGap). 작업 컨테이너 실행만 묻는다 — 작업 AI 의 토큰은 그 사람 ∩ 그 사람의 동의라, 덮지 못하면 앱이 새로 얻은
   *  권한 · 도구만 조용히 빠진 채 돈다(그 까닭은 작업 AI 에게만 보인다). 필수다 — 배선이 빠지면 예전 범위 동의로 작업이 돈다(빠진 배선을 컴파일이 잡게).
   */
  consentGap(user: LivelyUser, appId: string, member: string): Promise<{ missing: GrantGap; consent_url: string | null } | null>;
}

/** #1782 앱 서버 호출이 자동화 작업에서 왔나 — 앱 서버 요청만 본다. 읽지 못하면 자동화로 본다(구독을 열지 않는 쪽 · 닫힘). */
async function requesterAutomation(user: LivelyUser, who: { kind: "member" | "app_server" }, d: Pick<AiRunDeps, "appServerAutomation">): Promise<boolean> {
  if (who.kind !== "app_server" || !d.appServerAutomation) return false;
  return d.appServerAutomation(user).catch(() => true);
}

export const ACCOUNT_UNAVAILABLE = "account_unavailable";
export const PROXY_TOKEN_PREFIX = "lvai_";
/** 판이 보는 게이트웨이 아래 우리 프록시 주소 — Claude Code 의 ANTHROPIC_BASE_URL(routes.LLM_PROXY_PREFIX 와 같은 자리). */
export const proxyBaseAt = (gateway: string): string => `${gateway}/api/llm/anthropic`;
/** 작업 컨테이너 안에서 우리 프록시로 가는 주소(세션 루프백 → 게이트웨이 · runner.RUNNER_GATEWAY 와 한 자리). */
export const PROXY_BASE_IN_CONTAINER = proxyBaseAt(RUNNER_GATEWAY_URL);
/** 판이 빈 설정 폴더를 만들어 바꿔 넣는 자리표(agent-jobs/runner.ts) — 멤버 홈의 Claude 로그인을 읽지 않게. */
export const CONFIG_DIR_PLACEHOLDER = "{{LVLY_CONFIG_DIR}}";
const memberOf = (u: LivelyUser | undefined): string => String(u?.userId || "");

export interface SubmitInput {
  app_id?: unknown; prompt?: unknown; system?: unknown; schema?: unknown; job?: unknown; model?: unknown; effort?: unknown; label?: unknown;
  files?: unknown; project_id?: unknown; cwd?: unknown; agent?: unknown; timeout_min?: unknown; max_tokens?: unknown; wait?: unknown;
  /**
   * #5827 등록 에이전트(에이전트 기록의 agent.key)에게 맡긴다 — 지시 · 도구 · 모델 · 계정 · 폴더는 그 에이전트의 설정이 정한다. 앱의 토큰으로만 보낸다(submitAgentRun).
   *  routine 을 주면 그 리듬의 할 일로(agent 와 다르다 — agent:true 는 이 앱의 에이전트 작업이라는 표시).
   */
  agent_key?: unknown; routine?: unknown;
  /** #5101 이 끝난 실행의 대화를 이어받는다(prompt = 고칠 점 · 사유) · reason = 실행 기록에 남길 까닭 이름표(선택). */
  resume_run_id?: unknown; reason?: unknown;
}

// ── 공개 모양 ──
/** effort — 그 실행에 요청한 생각 깊이(실행 행의 기록 · store.RUN_EFFORT_COL — 행 모양 밖이라 부르는 쪽이 따로 읽어 준다 · 없으면 null). model 옆에 싣는다.
 *  하네스가 실제로 쓴 깊이가 아니다 — 모델이 받지 않는 깊이는 하네스가 낮추거나 빼고, 하네스 기록(stream-json)에는 쓴 깊이 칸이 없어 게이트웨이가 확인할 수 없다. */
function head(r: AiRunRow | AiRunSummaryRow, effort: string | null, picked: boolean, why: string | null): Record<string, unknown> {
  //  #6745 정한 차례로 고른 남의 계정 — 누구의 계정인지는 싣지 않는다(비용을 내는 사람일 뿐이고, 이 실행을 볼 수도 없다).
  const lent = (picked && r.account_member !== r.requester) || isSharedSubscriptionId(r.account_member);
  return {
    id: r.id, status: r.status, app_id: r.app_id, requester: r.requester, requester_kind: r.requester_kind, job: r.job_name, kind: r.kind,
    //  등록 에이전트에게 맡긴 실행의 계정은 그 에이전트의 설정이 정한다 — 앱에게는 그렇다는 것만 말한다.
    account: r.executor === "agent" ? { kind: "agent" } : r.account_kind !== "subscription" ? { kind: "api_key" } : lent ? { kind: "subscription", shared: true } : { kind: "subscription", member: r.account_member },
    //  왜 그 계정인가 — requester 요청한 사람의 것 · workspace 워크스페이스의 것. 앱에 지정해 둔 계정이면 칸이 없다.
    ...(why ? { account_why: why } : {}),
    executor: r.executor, job_id: r.job_id, model: r.model, effort, label: r.label, error: r.error, retries: r.retries,
    //  #1639 앱 서버 경유 · 본인 구독 — 구독 주인이 앱이 뒤에서 쓴 제 구독을 목록에서 가려 본다(그 밖의 실행엔 칸이 없다).
    ...(isAppServerOwn(r) ? { app_server_own: true } : {}),
    usage: r.input_tokens != null || r.output_tokens != null ? { input_tokens: r.input_tokens, output_tokens: r.output_tokens } : null,
    created_at: r.created_at, started_at: r.started_at, ended_at: r.ended_at,
  };
}
/**
 * 앱이 보는 실행 — 답·지시는 보낸 사람(own)에게만.
 *  resume(#5101) — 이 실행이 이어받은 줄(어느 실행 · 처음 실행 · 몇 번째 · 까닭). 준 자리(접수 · 하나 보기)에만 싣는다 — 까닭은 지시처럼 보낸 사람에게만.
 *  effort — 실행 행의 기록(store.aiRunEffort). 필수다 — 실행을 돌려주는 자리(접수 · 보기 · 취소)가 빠뜨리면 준 깊이가 없는 것처럼 보인다.
 *  note — 정한 차례로 고른 계정의 기록(store.aiRunAccountNote · 없으면 null). 필수다 — 빠뜨리면 남의 계정으로 돈 실행에 그 사람의 id 가 실린다.
 */
export function publicRun(r: AiRunRow, o: { own: boolean; withPrompt?: boolean; resume?: ResumeLink | null; effort: string | null; note: RunAccountNote | null; steps?: unknown[] | null }): Record<string, unknown> {
  return {
    ...head(r, o.effort, o.note !== null, o.note?.why ?? null),
    ...(o.own ? { result: r.result, session_note: r.session_note } : { has_result: r.result !== null }),
    //  작업 컨테이너 실행의 도구 호출 단계(작업 행 steps — 이름 · 입력 앞머리 · 시작 · 끝 · 오류). 본인에게만, 하나 보기(getRunFor)가 줄 때만.
    ...(o.own && Array.isArray(o.steps) ? { steps: o.steps } : {}),
    ...(o.own && o.withPrompt ? { prompt: r.prompt, system: r.system_prompt, schema: r.schema } : {}),
    ...(o.resume !== undefined ? { resume: o.resume ? { of: o.resume.of, root: o.resume.root, depth: o.resume.depth, ...(o.own ? { reason: o.resume.reason } : {}) } : null } : {}),
  };
}
export function publicRunSummary(r: AiRunSummaryRow, o: { own: boolean }): Record<string, unknown> {
  return { ...head(r, r.effort, r.picked, null), prompt_preview: o.own ? r.prompt_preview : null, has_result: r.has_result };
}

// ── 접수 ──
function requesterOf(user: LivelyUser): { member: string; kind: "member" | "app_server" } {
  const member = memberOf(user);
  if (!member) throw new HttpError(401, "인증이 필요합니다");
  return { member, kind: user.appServer ? "app_server" : "member" };
}

/** 판을 고르는 사람 — 앱 주소 · 앱 서버로 들어온 호출은 그 주소의 판(capabilities/app-store 의 viewerOf 와 같은 자 · #5082 앱 판 지시). */
function viewerOf(user: LivelyUser, who: { member: string }): Viewer {
  return { userId: who.member, scopes: user.scopes ?? [], ...(user.appAddress ? { address: user.appAddress } : {}) };
}

/** 매니페스트 ai.jobs — 선언 목록(없으면 빈 배열). 저장된 매니페스트를 읽는 자리라 던지지 않는다. */
export function declaredAiJobs(app: OrgApp | null): Array<{ name: string; title: string | null; description: string | null }> {
  const raw = (app?.manifest as { ai?: { jobs?: unknown } } | null)?.ai?.jobs;
  if (!Array.isArray(raw)) return [];
  const out: Array<{ name: string; title: string | null; description: string | null }> = [];
  for (const j of raw) {
    const o = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
    if (typeof o.name === "string" && JOB_NAME_RE.test(o.name)) out.push({ name: o.name, title: typeof o.title === "string" ? o.title : null, description: typeof o.description === "string" ? o.description : null });
  }
  return out;
}

/** 앱이 AI 실행을 선언했나(permissions.ai_runs → app_ai_run 도구). */
export function appDeclaresAiRuns(app: OrgApp | null): boolean {
  const p = (app?.manifest as { permissions?: { ai_runs?: unknown; tools?: unknown } } | null)?.permissions;
  return p?.ai_runs === true || (Array.isArray(p?.tools) && p.tools.map(String).includes("app_ai_run"));
}

/**
 * 요청이 매인 세션의 tie(plan.SessionTie) — 사람이 보낸 요청에만 묻는다(앱 서버의 호출은 unattended · automation 표시로 본다).
 *  세션이 없으면 null(본인은 통과 · 남은 거절). 조회 실패는 «모르는 세션» 으로 — 막는 쪽.
 */
async function sessionTieOf(ctx: { session?: string }, who: { member: string; kind: string }, d: AiRunDeps): Promise<SessionTie | null> {
  if (who.kind !== "member") return null;
  const sid = typeof ctx.session === "string" ? ctx.session.trim() : "";
  if (!sid) return null;
  return d.sessionTie(sid, who.member).catch(() => ({ owner: null, participant: false, human: false }));
}

/**
 * 이 호출이 사람이 보지 않는 자리에서 왔나(#1639) — 앱 서버의 사람 신원이 정말 «그 사람이 물은 것» 인지 가르는 사실이다. 앱 도구 부르기 · 백그라운드 작업을 시작할 때 재서
 *  그 행에 남기고, 앱 서버가 그 신원으로 본인 구독 실행을 보낼 때 읽는다(AiRunDeps.appServerUnattended · plan.subscriptionRefusal).
 *  · 작업 AI 의 토큰 — 작업이 앱 도구를 거쳐 작업을 낳으면 사람 없이 구독이 끝없이 돈다(submitRun 머리의 거절이 못 보는 길이다 · 그 호출은 앱 서버 토큰으로 온다).
 *  · 사람 세션이 아닌 세션(위탁 · 크론 · 상시 · 앱 · 로그인) · 모르는 세션(조회 실패 포함) — sessionTieOf · subscriptionRefusal 의 tie 와 같은 자.
 *  · 세션을 안 실은 연결(claude.ai)은 가릴 길이 없어 사람으로 본다(subscriptionRefusal 머리말 한계 ③과 같다). 세션은 그 연결이 밝힌 값이라 밝히지 않으면 걸러지지 않는다.
 *  · 외부 실행 id(`claude-…`)도 사람으로 본다. 라이블리가 띄우지 않은 Claude Code 의 MCP 프록시가 자기 세션 id 로 싣는 값이라(kit/cli/lively-mcp-gateway.mjs sessionHeaderValue)
 *    개인 PC 에서 사람이 쓰는 가장 흔한 모양이다. 게이트웨이에 상태 행이 없어 사람과 자동화를 가릴 길이 없고, 막으면 그 사람이 자기 구독으로 자기 앱을 못 쓴다.
 *    게이트웨이가 띄운 세션은 늘 `box-…` 를 실어 위탁 · 상시 세션은 여기 들지 않는다. ⚠ 사람의 앱 화면 경로(sessionTieOf)는 같은 id 를 «모르는 세션» 으로 거절한다 — 이 판정이 그보다 넓다.
 */
export async function callerUnattended(c: { member: string; fromAgent?: boolean; tokenHashPrefix?: string | undefined; session?: string | undefined }, d: Pick<AiRunDeps, "isJobToken" | "sessionTie">): Promise<boolean> {
  if (c.fromAgent) return true;
  if (c.tokenHashPrefix && (await d.isJobToken(c.tokenHashPrefix))) return true;
  const sid = typeof c.session === "string" ? c.session.trim() : "";
  if (!sid || isExternalExecutionSessionId(sid)) return false;
  const tie = await d.sessionTie(sid, c.member).catch((): SessionTie => ({ owner: null, participant: false, human: false }));
  return tie.owner === null || !tie.human || !tie.participant;
}

/**
 * 공용 시트 판정의 입력(plan.SeatTerms) — 구독 실행일 때만, 그 계정이 두 동의를 다 받았을 때만 구성원 표를 읽는다(지정이 없으면 null → 종전 판정).
 *  보낸 사람의 사실은 보낸 사람이 시트 계정 자신이면 다시 읽지 않는다. 구성원 표를 못 읽으면 던진다(공용으로 열지 않는다 — 부르는 쪽이 500).
 */
export async function seatTermsOf(settings: AiAccountSettings, account: AiAccount | null, who: { member: string }, d: Pick<AiRunDeps, "memberFacts">): Promise<SeatTerms | null> {
  if (!account || account.kind !== "subscription" || !serviceSeatConsented(settings, account.member)) return null;
  const seat = await d.memberFacts(account.member);
  const requester = who.member === account.member ? seat : await d.memberFacts(who.member);
  return { facts: { consented: true, active: seat.active, elevated: seat.elevated }, requesterActive: requester.active };
}

/** #5101 이어받기 접수의 재료 — 앞 실행 · 그 작업 행의 사실(작업 실행일 때) · 새 실행에 남길 줄. */
interface ResumeCtx { parent: AiRunRow; target: ResumeTarget | null; link: ResumeLink }

/**
 * #5101 resume_run_id 를 읽고 판정한다(plan.resumeRefusal · resumeInputError) — 없으면 null(새 질문). 안 되면 던진다(400 · 404 · 409 + body.code).
 *  남이 보낸 실행 · 다른 앱의 실행이면 대화 · 작업 행을 읽지 않고 404 다(있는지도 드러내지 않는다).
 */
async function resumeOf(input: SubmitInput, who: { member: string; kind: string }, appId: string, maxResumes: number, d: AiRunDeps): Promise<ResumeCtx | null> {
  if (input.resume_run_id === undefined || input.resume_run_id === null || input.resume_run_id === "") return null;
  const id = Number(input.resume_run_id);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "resume_run_id 형식이 아닙니다");
  const parent = await d.store.getAiRun(id);
  const mine = !!parent && parent.requester === who.member && parent.app_id === appId;
  //  #5827 1단계 — 에이전트의 실행은 이어받지 않는다. agent_key 없이 resume_run_id 만 보내면 에이전트의 대화가 요청자의 앱 토큰으로 이어진다(격리 리뷰 R1 F2).
  if (mine && d.runRecordAgent && (await d.runRecordAgent(parent.id))) {
    throw new HttpError(409, "에이전트의 실행은 이어받지 않습니다 — 그 에이전트에게 새로 맡기세요(앞 실행의 결과는 에이전트 기록에 남아 다음 실행이 읽는다)", { body: { code: "resume_not_resumable" } });
  }
  const parentLink = mine ? await d.store.aiRunResumeLink(parent.id) : null;
  const root = parentLink?.root ?? id;
  //  이을 대화 — 단발(프록시)은 앞 답 글이 대화다(처음 실행부터 다시 엮는다 · resumeHistory) · 작업은 작업 행의 대화(API 키면 게이트웨이가 보관한 기록까지).
  let conversation = false, why: string | null = null, target: ResumeTarget | null = null;
  if (mine && isEndedRun(parent.status) && parent.status !== "canceled") {
    if (parent.executor === "proxy") conversation = typeof parent.result?.text === "string" && parent.result.text.trim() !== "";
    else if (parent.job_id != null) {
      target = await d.resumeTarget(parent.job_id);
      conversation = !!target?.resumable;
      why = target ? target.why : "그 실행의 작업 기록이 보존 기간(agent_job_limits 의 keep_days)이 지나 지워졌습니다";
    }
  }
  //  한 질문당 상한 — 여기서는 미리 보기다(행을 넣기 전에 까닭을 알린다). 끝을 막는 것은 넣는 순간의 잠금 안 셈이다(store.insertResumedAiRun).
  const refusal = resumeRefusal(parent, {
    requester: who.member, requesterKind: who.kind, appId, conversation, noConversationWhy: why, maxResumes,
    resumesOfRoot: mine && conversation && maxResumes > 0 ? await d.store.resumeCountOfRoot(root) : 0,
  });
  if (refusal) throw new HttpError(refusal.status, refusal.message, { body: { code: refusal.code } });
  const bad = resumeInputError(input, parent!, target?.projectId ?? null);
  if (bad) throw new HttpError(400, bad);
  const reason = typeof input.reason === "string" ? input.reason.replace(/\u0000/g, "").trim().slice(0, RESUME_REASON_MAX) : "";
  return { parent: parent!, target, link: { of: id, root, depth: (parentLink?.depth ?? 0) + 1, reason: reason || null } };
}

/** 이어받기 줄을 거슬러 오르는 상한 — 정책 max_resumes 의 범위 끝(20)을 넉넉히 넘는다(고리가 있을 수 없지만 끝을 둔다). */
const RESUME_CHAIN_MAX = 32;
/**
 * #5101 단발 실행의 대화 — 처음 실행부터 이 실행까지(이어받기 줄을 거슬러 오른다). 줄이 끊겼으면(앞 실행이 없다) 빈 배열 — 부르는 쪽이 «대화 없음» 이다.
 */
async function resumeChainOf(parent: AiRunRow, d: Pick<AiRunDeps, "store">): Promise<AiRunRow[]> {
  const chain = [parent];
  let cur = parent;
  for (let i = 0; i < RESUME_CHAIN_MAX; i++) {
    const l = await d.store.aiRunResumeLink(cur.id);
    if (!l) return chain;
    const prev = l.of < cur.id ? await d.store.getAiRun(l.of) : null;   // 앞 실행은 늘 더 이르다
    if (!prev) return [];
    chain.unshift(prev);
    cur = prev;
  }
  return [];
}

/**
 * 실행을 받는다 — 순서: 신원 → 앱(동의) → 입력(400) → 이어받기(#5101 — 404 · 409 resume_* · 400 어긋난 입력) → 작업 이름(400)
 *  → 실행 계정(409 account_unavailable · 403 구독 거절) → 자리(앱 서버 에이전트 작업 + project_id 400 · 프록시 + effort 400 — 작업 컨테이너가 없는 배포면 띄울 때 501)
 *  → 상한(429) → (이어받는 단발) 앞 대화(409) → 앱 판 지시(404 · 409 — #5082) → 행(이어받기 상한 409 · 롤 창 503) → 띄움(대기열 429 · 501 · 롤 창 503).
 *  `wait` 초를 주면 끝날 때까지(상한 WAIT_MAX_SEC) 기다렸다 답한다 — 단발은 보통 몇 초라 앱이 한 번에 받는다.
 */
/** 앱이 보낸 글 — 부탁 · 앞에 붙일 지시 · 결과 형식 · 이름표. 꼴이 틀리면 400. */
function askedText(input: SubmitInput): { prompt: string; system: string | null; schema: Record<string, unknown> | null; label: string | null } {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw new HttpError(400, "prompt 가 비었습니다");
  if (prompt.length > PROMPT_MAX) throw new HttpError(400, `prompt 가 너무 깁니다(${PROMPT_MAX.toLocaleString()}자 이하)`);
  if (prompt.includes("\u0000")) throw new HttpError(400, "prompt 에 쓸 수 없는 문자(NUL)가 있습니다");
  const system = typeof input.system === "string" && input.system.trim() ? input.system.trim() : null;
  if (system && system.length > SYSTEM_MAX) throw new HttpError(400, `system 이 너무 깁니다(${SYSTEM_MAX.toLocaleString()}자 이하)`);
  const se = schemaInputError(input.schema);
  if (se) throw new HttpError(400, se);
  const schema = (input.schema ?? null) as Record<string, unknown> | null;
  const rawLabel = typeof input.label === "string" ? input.label.replace(/\u0000/g, "").trim() : "";
  return { prompt, system, schema, label: rawLabel ? rawLabel.slice(0, LABEL_MAX) : null };
}

const dailyFull = (p: AiRunPolicy): HttpError => new HttpError(429, `이 앱의 오늘 토큰 상한(${p.daily_tokens_per_app.toLocaleString()})을 다 썼습니다 — 내일 다시, 또는 관리자가 상한을 올립니다(app_ai_limits_set)`);

/**
 * 앱이 이름으로 부른 등록 에이전트(agent_key) — 번호 · 보기 · 취소만 여기의 것이고 일은 대화 실행 코어에 맡긴다(agent-handle). 그 에이전트의 다른 일과 같은 지시 · 도구 · 계정 · 폴더로 돈다.
 *  앱의 토큰으로 온 것만 받는다 — 사람은 「에이전트」 화면이나 메신저에서 맡긴다. 이 앱이 그 에이전트를 부를 수 있는지 · 이 사람이 맡길 수 있는지는 코어의 정책이 본다.
 *  그 에이전트의 설정이 정하는 것(모델 · 깊이 · 시간 · 폴더)을 앱이 함께 보내면 말없이 버리지 않고 거절한다.
 */
async function submitAgentRun(input: SubmitInput, agentKey: string, user: LivelyUser, who: { member: string; kind: "member" | "app_server" }, ctx: { source?: string; session?: string }, d: AiRunDeps): Promise<Record<string, unknown>> {
  const appId = user.appId;
  if (!appId) throw new HttpError(403, "에이전트 실행(agent_key)은 앱에서만 보냅니다 — 사람은 「에이전트」 화면이나 메신저에서 맡깁니다", { body: { code: "agent_run_not_here" } });
  const app = await d.getApp(appId);
  if (!app) throw new HttpError(404, `앱 없음: ${appId}`);
  const given = (ks: ReadonlyArray<keyof SubmitInput>): string => ks.filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== "" && !(Array.isArray(input[k]) && !(input[k] as unknown[]).length)).join(" · ");
  if (given(["resume_run_id"])) throw new HttpError(400, "에이전트 실행은 이어받지 않습니다 — 새 실행으로 보내세요(앞 실행의 결과는 에이전트 기록에 남아 다음 실행이 읽는다)");
  const set = given(["job", "model", "effort", "timeout_min"]), placed = given(["project_id", "cwd", "files"]);
  if (set) throw new HttpError(400, `${set} 은(는) 그 에이전트의 설정(「에이전트」 화면)이 정합니다 — 빼고 보내세요`);
  if (placed) throw new HttpError(400, `에이전트는 제 작업 폴더에서 돕니다 — ${placed} 을(를) 빼고, 볼 내용은 prompt 에 싣거나 지식 · 자료의 이름을 적으세요`);
  const { prompt, system, schema, label } = askedText(input), routine = typeof input.routine === "string" && input.routine.trim() ? input.routine.trim() : null, p = await d.policy();
  if (!d.rate.take(`${d.tenant()}\0${appId}`, d.now())) throw new HttpError(429, `이 앱이 AI 실행을 너무 자주 보내고 있습니다(분당 ${p.app_per_minute}회) — 요청을 모아 한 번에 보내세요`);
  if ((await d.store.openRunCountOf(who.member)) >= p.max_running_per_member) throw new HttpError(429, `${who.member}님의 AI 실행이 이미 ${p.max_running_per_member}개 돌고 있습니다 — 끝난 뒤 다시 보내세요`);
  if (overDailyBudget(await d.store.tokensUsedTodayByApp(appId) + await d.store.agentTokensToday(appId), p.daily_tokens_per_app)) throw dailyFull(p);
  const title = String(app.title || appId).slice(0, 60);
  //  누구의 일인가(AI 계정을 고를 때만 쓴다) — 앱을 쓴 사람이다. 사람이 시키지 않은 부탁이면 비우고, 누가 시켰는지 모르면 밝혀 둔다.
  const asker = await askerFor({ user, who }, await sessionTieOf(ctx, who, d), d);
  const row = await askAgent({
    appId, requester: who.member, requesterKind: who.kind, source: ctx.source ?? null, label, agentKey, routine, text: prompt, system, schema,
    //  앱이 실어 보낸 사람이다 — 그 사람이 라이블리에 직접 누른 것이 아니므로 «본인으로 증명됨» 으로 적지 않는다(개인 권한 · 본인 확인은 열리지 않는다).
    who: { actor: { system: "lively", externalId: who.member, kind: "person", memberId: who.member, standing: "member", assurance: "matched" }, trigger: "app_call", createdBy: null, appId, asker: asker.kind === "person" ? asker.memberId : null, ...(asker.kind === "outsider" ? { outside: true } : {}) },
    //  앱 화면은 이 워크스페이스의 구성원이 본다. 앱 서버는 답을 누구에게 보여 줄지 여기서 알 수 없다 — 바깥 사람이 볼 수 있는 자리로 본다.
    handed: { audience: { scope: "group", placeKey: `lively:app:${appId}`, memberId: null, hasExternal: who.kind !== "member" }, how: `네 답은 이 부탁을 한 앱 «${title}» 이 받아 쓴다.` },
  }, d);
  const waitSec = waitSecOf(input.wait), latest = waitSec > 0 ? await waitForRun(row.id, waitSec, d) : await d.store.getAiRun(row.id);
  return publicRun(latest ?? row, { own: true, resume: null, effort: null, note: null });
}

export async function submitRun(input: SubmitInput, user: LivelyUser, ctx: { source?: string; session?: string }, d: AiRunDeps): Promise<Record<string, unknown>> {
  const who = requesterOf(user);
  //  작업 AI 자신의 토큰은 거절 — 작업이 작업을 낳으면 사람 없이 끝없이 돈다(agent-jobs/service.assertMaySubmit 과 같은 규칙 · 격리 리뷰).
  if (user.tokenHashPrefix && (await d.isJobToken(user.tokenHashPrefix))) throw new HttpError(403, "작업 안에서는 새 AI 실행을 보낼 수 없습니다");
  const appId = typeof user.appId === "string" && user.appId ? user.appId : (typeof input.app_id === "string" ? input.app_id.trim() : "");
  if (!appId) throw new HttpError(400, "app_id 가 필요합니다 — 앱 화면 · 앱 서버에서 부르면 생략합니다");
  if (typeof input.agent_key === "string" && input.agent_key.trim() !== "") return submitAgentRun(input, input.agent_key.trim(), user, who, ctx, d);
  if (!user.appId) await d.assertAppUsable(user, appId);
  const app = await d.getApp(appId);
  if (!app) throw new HttpError(404, `앱 없음: ${appId}`);

  const { prompt, system, schema, label } = askedText(input);
  const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : null;
  if (model && !MODEL_RE.test(model)) throw new HttpError(400, "model 이름 형식이 아닙니다");
  //  생각 깊이 — 생략 · null · ""(REST 의 생략 관례)는 안 준 것. 다섯 값 밖이면 400. MCP · 앱 주소는 입력 스키마가 먼저 거르지만, REST 어댑터의 enum 가드는
  //   쉼표 글(«high,max»)과 배열을 낱낱이 보고 원래 값을 넘긴다 — 그 꼴은 여기가 실제로 막는 자리다(service.test effort E1).
  let effort: Effort | null = null;
  if (input.effort !== undefined && input.effort !== null && input.effort !== "") {
    if (!isEffort(input.effort)) throw new HttpError(400, `effort 는 ${EFFORT_LEVELS.join(" · ")} 중 하나입니다`);
    effort = input.effort;
  }
  //  #5101 이어받기 — 앞 실행이 대화 자리를 정한다(작업 이름 · 작업 종류 · 작업 폴더 · 실행 계정 · system · 안 주면 schema). 한 질문당 상한(정책)이 필요해 정책을 먼저 읽는다.
  const p = await d.policy();
  const resume = await resumeOf(input, who, appId, p.max_resumes, d);
  let jobName: string | null = resume ? resume.parent.job_name : null;
  if (!resume && input.job !== undefined && input.job !== null && input.job !== "") {
    jobName = String(input.job).trim();
    if (!JOB_NAME_RE.test(jobName)) throw new HttpError(400, "job(작업 이름) 형식이 아닙니다 — 소문자·숫자·_·- 1~64자");
    const declared = declaredAiJobs(app);
    if (declared.length && !declared.some((j) => j.name === jobName)) {
      throw new HttpError(400, `작업 '${jobName}' 은 이 앱 매니페스트(ai.jobs)에 없습니다 — 선언한 것: ${declared.map((j) => j.name).join(", ")}`);
    }
  }
  const kind: RunKind = resume ? resume.parent.kind : runKindOf(input);
  let projectId: number | null = resume ? resume.target?.projectId ?? null : null;
  if (!resume && input.project_id !== undefined && input.project_id !== null && input.project_id !== "") {
    const n = Number(input.project_id);
    if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, "project_id 형식이 아닙니다");
    projectId = n;
  }
  if (typeof input.cwd === "string" && input.cwd.trim()) throw new HttpError(400, "cwd 는 아직 받지 않습니다 — 앱 폴더(기본) 또는 project_id 를 쓰세요");

  const settings = await d.accountSettings();
  const { account, sharedSeat, appServerOwn, lent, note } = await accountFor({ user, who, ctx, appId, jobName, kind, projectId, resume, policy: p, settings }, d);
  const executor = executorFor(kind, account);
  if (resume && executor !== resume.parent.executor) {
    throw new HttpError(409, "이어받을 실행의 자리가 맞지 않습니다 — 새 실행으로 보내세요", { body: { code: "resume_not_resumable" } });
  }
  //  effort 는 하네스(`claude -p --effort`)의 인자라 작업 컨테이너 실행만 받는다. 프록시(단발 + API 키)는 Messages API 를 한 번 부르고 끝나 받을 자리가 없다 —
  //   말없이 버리면 앱은 먹은 줄 알고 깊이를 견준다(같은 깊이의 답을 서로 다른 깊이로 잰 줄 안다). 그래서 거절한다(Messages API 의 다른 손잡이로 옮기지 않는다).
  if (effort && executor === "proxy") {
    throw new HttpError(400, "effort 는 작업 컨테이너에서 도는 실행(에이전트 작업 · 구독으로 도는 단발)에만 먹습니다 — 단발 + 워크스페이스 API 키 실행은 LLM 프록시로 한 번 묻고 끝나 하네스(claude -p --effort)가 없습니다. effort 를 빼거나 에이전트 작업(agent:true)으로 보내세요");
  }
  //  #1644 작업 컨테이너 실행 — 작업 AI 의 토큰은 그 사람 ∩ 그 사람의 동의다. 동의가 앱의 지금 선언을 덮지 못하면(앱이 동의한 뒤 권한을 넓혔다)
  //   새로 얻은 권한 · 도구만 조용히 빠진 채 돌고 그 까닭은 작업 AI 에게만 보인다. 띄우기 전에 «다시 동의» 로 거절한다(앱 선언 MCP 도구와 같은 판정 — 선언 전체).
  //   앱 화면은 이 표지로 동의 창을 띄우고(호스트 · 앱 주소 SDK), 앱 서버는 consent_url 을 사람에게 전한다. 단발 + API 키(프록시)는 라이블리 도구를 안 써 묻지 않는다.
  if (executor === "job") {
    const gap = await d.consentGap(user, appId, who.member);
    if (gap) {
      throw new HttpError(403,
        `앱 '${appId}' 의 사용 동의가 예전 범위라(동의에 없는 것: ${describeGrantGap(gap.missing)}) AI 실행을 띄우지 않았습니다 — 다시 동의(grant)한 뒤 다시 보내세요`
          + (gap.consent_url ? `. 동의할 곳: ${gap.consent_url}` : ""),
        { body: { code: CONSENT_REQUIRED, missing: gap.missing, ...(gap.consent_url ? { consent_url: gap.consent_url } : {}) } });
    }
  }
  //  #4891 — 앱 서버가 보낸 에이전트 작업(파일 · 도구)은 사람 홈 없는 작업 컨테이너에서 돈다(사람의 자격 · 토큰이 든 홈을 앱 서버 코드에 주지 않는다).
  //   작업 폴더는 그 앱 폴더뿐 — 프로젝트 폴더는 사람 경계(공개범위)다. 구독은 아래 두 예외 말고는 위에서 이미 거절됐다 — 한 겹 더 본다.
  //   #5081 예외 — 공용 시트는 앱 서버의 사람 대리 요청도 시트 계정의 홈(Claude 로그인)에서 돈다(홈 없는 자리엔 구독 로그인이 없다 · 상민 2026-10-28).
  //   #1639 예외 — 앱 서버가 보낸 본인 요청도 그 사람의 홈(Claude 로그인)에서 돈다. 실행 계정에 구독을 거는 것은 그 사람 본인이다(plan.accountSetRefusal).
  //   #6745 — 정한 차례로 고른 로그인 가운데 그 사람의 홈에 있지 않은 것은 누가 보냈든 홈 없는 자리에서 토큰만 빌린다(lent).
  const homeless = lent || (executor === "job" && who.kind === "app_server" && !sharedSeat && !appServerOwn);
  if (homeless && !lent && account.kind !== "api_key") throw new HttpError(403, "앱 서버가 보낸 에이전트 작업은 워크스페이스 API 키로만 돕니다", { body: { code: ACCOUNT_UNAVAILABLE } });
  //  이어받기는 앞 실행의 작업 폴더를 그대로 쓴다 — 사람이 프로젝트 폴더에서 돌린 대화를 앱 서버가 · 공용 시트로 잇지 못한다(그 자리는 앱 폴더뿐이다).
  const projectGap = resume ? "이 실행은 프로젝트 폴더에서 돌았습니다 — 이 자리(앱 서버 · 공용 시트)에서는 그 대화를 이어받을 수 없습니다(앱 폴더 실행만)" : null;
  if (homeless && projectId != null) throw new HttpError(400, projectGap ?? "앱 서버가 보낸 에이전트 작업은 앱 폴더에서만 돕니다 — project_id 를 빼세요");
  //  #5081 — 공용 시트의 홈은 구성원 모두가 함께 쓴다(대화 기록 · 홈의 파일이 다음 작업에 남는다). 프로젝트 폴더(사람 경계)를 그 자리에 붙이지 않는다.
  if (sharedSeat && projectId != null) throw new HttpError(400, projectGap ?? "공용 시트로 도는 실행은 앱 폴더에서만 돕니다 — project_id 를 빼세요(시트 계정의 홈은 구성원 모두가 함께 씁니다)");
  //  #1639 — 앱 서버 코드가 시킨 일이다. 그 사람의 프로젝트 폴더(사람 경계)를 붙이지 않는다.
  if (appServerOwn && projectId != null) throw new HttpError(400, projectGap ?? "앱 서버가 보낸 실행은 앱 폴더에서만 돕니다 — project_id 를 빼세요");

  // 상한 — 앱당 빈도 · 사람당 동시 · (프록시) 워크스페이스 동시 · (API 키 · 앱 서버의 본인 구독 #1639) 앱당 하루 토큰.
  const tenant = d.tenant();
  if (!d.rate.take(`${tenant}\0${appId}`, d.now())) throw new HttpError(429, `이 앱이 AI 실행을 너무 자주 보내고 있습니다(분당 ${p.app_per_minute}회) — 요청을 모아 한 번에 보내세요`);
  //  세고 → 넣는 두 단계라 같은 사람이 동시에 여럿 보내면 상한을 조금 넘길 수 있다 — 소프트 상한이다(앱당 분당 상한이 먼저 걸려 폭이 작다 · 격리 리뷰 note).
  if ((await d.store.openRunCountOf(who.member)) >= p.max_running_per_member) {
    throw new HttpError(429, `${who.member}님의 AI 실행이 이미 ${p.max_running_per_member}개 돌고 있습니다 — 끝난 뒤 다시 보내세요`);
  }
  //  구독 작업은 프록시를 지나지 않아 tokensUsedTodayByApp 이 못 센다 — 앱 서버의 본인 구독 실행은 실행 행에 남은 토큰을 더한다(앱이 뒤에서 쓰는 구독의 끝).
  //   #6745 빌린 계정으로 도는 실행도 같은 상한을 탄다 — 앱 하나가 워크스페이스 계정의 한도를 다 쓰지 않게.
  const dailyLimited = account.kind === "api_key" || appServerOwn || lent;
  if (dailyLimited && overDailyBudget(await d.store.tokensUsedTodayByApp(appId) + (appServerOwn ? await d.store.appServerOwnTokensToday(appId) : lent ? await d.store.lentTokensToday(appId) : 0), p.daily_tokens_per_app)) {
    throw dailyFull(p);
  }
  if (executor === "proxy" && d.inflight.count(tenant) >= p.max_inflight) {
    throw new HttpError(429, `이 워크스페이스의 AI 호출이 동시에 ${p.max_inflight}개 돌고 있습니다 — 잠시 뒤 다시 보내세요`);
  }

  //  #5101 단발 이어받기 — 앞 대화(처음 실행부터)를 엮는다. 줄이 끊겼으면 이을 대화가 없다(행을 넣기 전에 거절).
  let history: ChatTurn[] | null = null;
  if (resume && executor === "proxy") {
    history = resumeHistory(await resumeChainOf(resume.parent, d));
    if (!history) throw new HttpError(409, "이어받을 대화가 남아 있지 않습니다(앞 실행의 답이 없습니다) — 새 실행으로 보내세요", { body: { code: "resume_not_resumable" } });
  }

  //  이어받기 — schema 는 안 주면 앞 실행 것(같은 모양의 답을 다시 받는다) · model 은 주면 바꾼다(더 센 모델로 다시 시키기) · 안 주면 앞 실행 것.
  const runSchema = resume && (input.schema === undefined || input.schema === null) ? resume.parent.schema : schema;
  const runModel = model ?? (resume ? (executor === "proxy" ? resume.parent.model : resume.target?.model ?? null) : null);
  //  effort 도 model 과 같은 규칙 — 주면 그 값(같은 대화를 다른 깊이로 다시 시키기) · 안 주면 이어받기는 앞 작업 행의 값(같은 대화는 같은 깊이로 잇는다).
  //   새 질문이면 null(하네스 기본). 앞 작업 행의 값을 못 읽으면 던진다 — 깊이를 모른 채 기본 깊이로 잇지 않는다(프록시는 위에서 거절해 늘 null 이다).
  const runEffort: Effort | null = effort ?? (resume && executor === "job" && resume.parent.job_id != null ? await d.jobEffort(resume.parent.job_id) : null);

  //  #5082 — 작업 이름이 앱 판 지시를 선언했으면 지금 그 사람(앱 주소 · 앱 서버면 그 주소)의 판에서 한 번 읽는다(표 · 도구와 같은 판 — viewerOf).
  //   실행은 이 글로 돈다 — 단발은 곧바로 쓰고, 작업은 작업 행에 함께 적어 판이 받는다(접수 뒤 판이 바뀌어도 · 형식 재시도도 같은 글 · 격리 리뷰 B1 · N2).
  //   한도(429)를 다 본 뒤에 읽는다 — 돌려보낼 요청이 판 행을 읽지 않게(격리 리뷰 N5). 선언했는데 못 읽으면 409 · 앱을 볼 수 없으면 404.
  //   #5101 이어받는 작업은 앞 작업에 실린 글 그대로다(형식 재시도와 같다 — 같은 대화는 같은 지시로 잇는다). 이어받는 단발은 앞 실행에 지시를 남기지 않으니
  //   지금 판에서 다시 읽는다(작업 이름은 앞 실행 것).
  const instructions = resume && executor === "job" && resume.parent.job_id != null
    ? (d.jobInstructions ? await d.jobInstructions(resume.parent.job_id) : null)
    : jobName && d.instructions ? await d.instructions(app, viewerOf(user, who), jobName) : null;
  //  «라이블리 MCP 만»(ai.mcp_only) — 앱 판 지시와 같은 판 · 같은 때 읽는다. 에이전트 작업만 뜻이 있다(단발은 원래 도구가 없다).
  //   이어받기는 조이는 쪽만 따른다 — 앞 작업이 MCP 만이었으면 그대로(같은 대화를 그 사이 연 도구로 잇지 않는다), 앞 작업이 열려 있었어도
  //   지금 판이 MCP 만이면 MCP 만(앱이 나중에 선언해도 열린 대화가 열린 채 이어지지 않는다).
  const mcpOnly = executor === "job" && kind !== "single"
    && ((resume != null && resume.parent.job_id != null && await d.jobMcpOnly(resume.parent.job_id))
      || (!!jobName && await d.mcpOnly(app, viewerOf(user, who), jobName)));
  //  작업별 라이블리 도구 허용 목록(ai.tools) — 같은 판 · 같은 때 읽는다. 에이전트 작업만 뜻이 있다(단발은 라이블리 MCP 가 없다).
  //   이어받기는 조이는 쪽만 — 앞 작업 행과 지금 판의 목록이 둘 다 있으면 겹치는 것만, 하나만 있으면 그것(앱이 나중에 선언해도 열린 채 잇지 않는다).
  const toolAllowlist = executor === "job" && kind !== "single"
    ? narrowAllowlist(
      resume != null && resume.parent.job_id != null ? await d.jobToolAllowlist(resume.parent.job_id) : null,
      jobName ? await d.toolAllowlist(app, viewerOf(user, who), jobName) : null)
    : null;

  const n: NewAiRun = {
    appId, requester: who.member, requesterKind: who.kind, source: ctx.source ?? null, jobName, kind,
    accountKind: account.kind, accountMember: account.kind === "subscription" ? account.member : null, executor,
    model: runModel ?? (executor === "proxy" ? settings.default_model ?? DEFAULT_MODEL : null),
    label: label ?? (resume ? resumeLabel(resume.parent.label, resume.link.root, resume.link.depth) : null),
    prompt, systemPrompt: resume ? resume.parent.system_prompt : system, schema: runSchema,
    //  빌린 계정(lent)도 공용 시트와 같이 적는다 — 계정 주인의 «내 실행» 이 아니고, 작업 AI 의 신원은 보낸 사람이다.
    status: executor === "proxy" ? "running" : "queued", sharedSeat: sharedSeat || lent, resume: resume?.link ?? null, effort: runEffort,
  };
  //  #5101 이어받은 실행은 그 질문의 잠금 안에서 세고 넣는다(store.insertResumedAiRun — 동시에 여럿 이어도 한 질문당 상한을 넘지 않는다).
  const put = await (resume ? d.store.insertResumedAiRun({ ...n, resume: resume.link }, p.max_resumes) : d.store.insertAiRun(n).then((row) => ({ row }))).catch((e) => {
    //  #5081 롤 창 — 새 게이트웨이가 공용 DB 마이그레이션보다 먼저 받는 몇 분 동안 공용 시트 실행은 «없는 칸»(42703)으로 실패한다
    //   (store.RUN_SHARED_SEAT_COL 머리말). 막힌 게 아니라 아직 준비 중이니 다시 보내라고 말한다. #5101 이어받기(store.RUN_RESUME_COLS)도 같다.
    //   effort(store.RUN_EFFORT_COL)도 같다 — 칸이 없다고 effort 를 빼고 넣으면 기록도 실행도 말없이 기본 깊이가 된다.
    if ((sharedSeat || resume || runEffort) && (e as { code?: string })?.code === "42703") {
      throw new HttpError(503, `${resume ? "이어받기를" : sharedSeat ? "공용 시트 실행을" : "effort 를 실은 실행을"} 받을 준비가 아직 안 됐습니다(배포 중) — 잠시 뒤 다시 보내세요`);
    }
    throw e;
  });
  if ("limit" in put) {
    const r = resumeLimitRefusal(put.limit, p.max_resumes);
    throw new HttpError(r.status, r.message, { body: { code: r.code } });
  }
  const row = put.row;
  if (note) await d.store.setAiRunAccountNote(row.id, note).catch((e) => logger.warn({ run: row.id, err: (e as Error)?.message }, "[ai-run] 고른 계정을 기록하지 못했다"));
  logger.info({ run: row.id, app: appId, requester: who.member, kind, account: account.kind, executor, ...(appServerOwn ? { appServerOwn } : {}), ...(resume ? { resumeOf: resume.link.of, depth: resume.link.depth } : {}) }, "[ai-run] 접수");

  if (executor === "proxy") {
    d.later(() => runProxy(row, p, d, instructions, history), 0);
  } else {
    try {
      const job = await d.submitJob({
        requester: who.member, accountKind: account.kind, accountMember: n.accountMember, appId, projectId, model: n.model, label: n.label ?? `AI 실행 #${row.id}`,
        prompt: jobPrompt(row, input.files, { resumed: !!resume }), timeoutMin: typeof input.timeout_min === "number" ? input.timeout_min : null, bare: kind === "single",
        //  #5101 — 앞 실행의 마지막 작업(형식 재시도가 있었으면 그 작업)의 대화를 갈라 잇는다(runner.claudeJobArgv --fork-session).
        resumeJobId: resume ? resume.parent.job_id : null,
        homeless, sharedSeat: sharedSeat || lent, appServerOwn, appInstructions: instructions, mcpOnly, toolAllowlist, effort: runEffort,
      }, user);
      await d.store.setAiRunJob(row.id, job.id);
    } catch (e) {
      //  #5082 롤 창 — 공용 DB 마이그레이션 전이면 작업 행에 지시 칸이 없다(agent-jobs/store APP_INSTRUCTIONS_COL). 막힌 게 아니라 준비 중이다 —
      //   실행 행에도 DB 원문(«column … does not exist») 대신 그 까닭을 적는다. «라이블리 MCP 만» 칸(MCP_ONLY_COL)도 같다.
      //   도구 허용 목록 칸(TOOL_ALLOWLIST_COL)도 같다 — «도구 제한» 으로 묶어 말한다(내장 도구 끄기와 라이블리 도구 좁히기는 사람에게 같은 뜻이다).
      //   #1639 앱 서버의 본인 구독 표시 칸(APP_SERVER_OWN_COL)도 같다. effort 칸(EFFORT_COL)도 같다(받은 깊이를 버리고 기본 깊이로 돌리지 않는다).
      const toolsLimited = mcpOnly || toolAllowlist != null;
      const rollGap = (!!instructions || toolsLimited || appServerOwn || runEffort != null) && (e as { code?: string })?.code === "42703";
      //  effort 를 함께 실었으면 그것도 적는다(앞선 것 하나만 적으면 effort 를 함께 실은 실행이 «앱 지시를…»으로만 보였다).
      const base = appServerOwn ? "앱 서버의 본인 구독 표시를" : instructions && toolsLimited ? "앱 지시 · 도구 제한을" : instructions ? "앱 지시를" : toolsLimited ? "앱 도구 제한을" : null;
      const carried = base && runEffort ? `${base.replace(/[을를]$/, "")} · effort 를` : base ?? "effort 를";
      const notReady = `${carried} 실은 실행을 받을 준비가 아직 안 됐습니다(배포 중) — 잠시 뒤 다시 보내세요`;
      const why = e instanceof Error ? e.message : String(e);
      await d.store.finishAiRun(row.id, { status: "failed", result: null, error: rollGap ? notReady : `작업 컨테이너에 보내지 못했습니다: ${why}`.slice(0, 600) }).catch(() => null);
      if (rollGap) throw new HttpError(503, notReady);
      throw e;
    }
  }
  const waitSec = waitSecOf(input.wait);
  const latest = waitSec > 0 ? await waitForRun(row.id, waitSec, d) : await d.store.getAiRun(row.id);
  //  effort 는 방금 넣은 값이다(넣기가 됐으면 칸에 적혔다 — 다시 읽지 않는다). 계정은 기다리는 사이 다음 것으로 옮겼을 수 있어 다시 읽는다.
  return publicRun(latest ?? row, { own: true, resume: resume?.link ?? null, effort: runEffort, note: note && ((await d.store.aiRunAccountNote(row.id)) ?? note) });
}

interface RunAccount { account: AiAccount; sharedSeat: boolean; appServerOwn: boolean; /** 홈 없는 자리에서 토큰만 빌린다(#6745). */ lent: boolean; /** 정한 차례대로 골랐으면 그 기록. 지정해 둔 계정이면 null. */ note: RunAccountNote | null }
interface AccountAsk { user: LivelyUser; who: { member: string; kind: "member" | "app_server" }; ctx: { source?: string; session?: string }; appId: string; jobName: string | null; kind: RunKind; projectId: number | null }

/** 지정해 둔(또는 앞 실행의) 계정을 이 요청에 쓸 수 있나 — 접수와 대상 보기가 같은 판정을 쓴다. 쓸 수 없으면 거절 문장과 상태. */
async function designated(account: AiAccount, q: AccountAsk, f: { settings: AiAccountSettings; key: string | null; tie: SessionTie | null; personal?: boolean }, d: AiRunDeps): Promise<(RunAccount & { refusal: null }) | { refusal: string; status: number; sharedSeat: boolean }> {
  //  #5081 공용 시트 — 지정(두 동의)이 있으면 시트 계정과 보낸 사람의 사실을 모은다. 켜져 있으면(plan.seatShared) 본인 · 초대 조건 대신 «활성 구성원» 을 본다.
  const seat = await seatTermsOf(f.settings, account, q.who, d);
  const sharedSeat = account.kind === "subscription" && !!seat && seatShared(seat.facts);
  //  #1639 앱 서버가 보낸 본인 요청 — 사람이 보지 않는 자리에서 온 신원이면 아래에서 거절된다. 공용 시트가 켜진 구독이면 이 갈래가 아니다(시트 홈 · 시트 상한 · #5081 그대로).
  const appServerOwn = !sharedSeat && isAppServerOwn({ requester: q.who.member, requester_kind: q.who.kind, account_kind: account.kind, account_member: account.kind === "subscription" ? account.member : null });
  // 직접 부탁한 도구 실행은 이 요청의 같은 앱 작업에서 이미 두 표시를 확인했다.
  const unattended = !f.personal && appServerOwn && (await d.appServerUnattended(q.user));
  const automation = !f.personal && account.kind === "subscription" && (await requesterAutomation(q.user, q.who, d));
  const refusal = subscriptionRefusal(account, { ...q.who, unattended, automation }, account.kind === "subscription" ? f.tie : null, seat);
  if (refusal) return { refusal, status: 403, sharedSeat };
  if (account.kind === "api_key" && !f.key) return { refusal: "이 앱의 실행 계정은 워크스페이스 API 키인데 등록된 키가 없습니다", status: 409, sharedSeat };
  return { account, sharedSeat, appServerOwn, lent: false, note: null, refusal: null };
}
/** 계정을 고를 때 보는 자리 — 이 배포가 띄울 수 있는 것과, 보낸 사람의 홈에 로그인이 있는지(차례가 와야 묻는다). */
async function placeOf(who: { member: string }, d: AiRunDeps): Promise<Pick<ChooseInput, "surface" | "atHome">> {
  return { surface: await d.runSurface(), atHome: () => d.loginAtHome(who.member) };
}
/** 이 요청을 시킨 쪽(ai-runs/account.askerOfRun) — 앱 서버의 호출이면 사람이 시키지 않았거나 보지 않는 자리에서 왔는지 함께 본다. 읽지 못하면 사람이 없는 것으로 본다(개인 계정을 열지 않는다). */
async function askerFor(q: Pick<AccountAsk, "user" | "who">, tie: SessionTie | null, d: AiRunDeps): Promise<Asker> {
  //  앱 화면 · 도구로 온 요청은 로그인한 그 사람이다. 앱 서버가 실은 이름은 앱 서버 자신일 수 있어 구성원인지 본다.
  const active = q.who.kind === "member" || (await d.memberFacts(q.who.member)).active;
  const alone = q.who.kind === "app_server" && active && ((await requesterAutomation(q.user, q.who, d)) || (await d.appServerUnattended(q.user).catch(() => true)));
  return askerOfRun(q.who, { active, alone, tie });
}
/**
 * 실행 계정 — 작업별 > 앱별 > 워크스페이스 기본값으로 지정해 둔 것이 있고 이 요청에 쓸 수 있으면 그것이다(지금까지와 같은 범위). 지정이 없거나 이 요청에는 쓸 수 없으면
 *  대화 · 정기 업무와 같은 차례로 고른다(#6745 · ai-runs/account). 구독을 지정해 둔 자리는 막혀도 API 키로 넘어가지 않는다.
 *  이어받기는 앞 실행의 계정 그대로다(대화가 그 자리에 있다). 토큰만 빌려 돈 실행은 대화를 게이트웨이가 보관하므로, 지금 쓸 수 있는 계정으로 다시 고른다.
 */
async function accountFor(q: AccountAsk & { resume: ResumeCtx | null; policy: AiRunPolicy; settings: AiAccountSettings }, d: AiRunDeps): Promise<RunAccount> {
  const { settings } = q, [key, tie] = await Promise.all([d.apiKey(), sessionTieOf(q.ctx, q.who, d)]);
  // 등록 담당 경로는 submitAgentRun에서 이미 갈라졌다. 파일·작업 폴더가 달린 요청이나
  // 그 대화를 이어받는 새 요청도 도구를 쓸 수 있으므로, 사람이 직접 부탁한 일만 남긴다.
  // 구독·키·공용 계정을 고르는 규칙보다 먼저 본다. 기존 실행의 조회·복구에는 적용하지 않는다.
  const direct = q.kind === "agent" ? await askerFor(q, tie, d) : null;
  if (direct && (direct.kind !== "person" || q.user.run || (tie && !tie.participant)
    || (q.who.kind === "member" && !(await d.memberFacts(q.who.member)).active))) {
    throw new HttpError(409, "도구를 쓰는 자동 업무에는 담당 에이전트가 필요합니다. 앱에서 agent_key와 요청 내용을 지정해 주세요.", { body: { code: "agent_required" } });
  }
  const parent = q.resume?.parent ?? null, carry = q.resume?.target?.lent === true;
  const set: AiAccount | null = carry ? null
    : parent ? (parent.account_kind === "subscription" ? { kind: "subscription", member: parent.account_member ?? "" } : { kind: "api_key" })
      : resolveAccount(settings, q.appId, q.jobName, false)?.account ?? null;
  const first = set ? await designated(set, q, { settings, key, tie, personal: direct?.kind === "person" }, d) : null;
  if (first && first.refusal === null) return first;
  if (first && parent) throw new HttpError(first.status, first.refusal, { body: { code: ACCOUNT_UNAVAILABLE } });
  const keys = carry ? (await d.store.aiRunAccountNote(parent!.id))?.keys === true : set?.kind !== "subscription";
  const asker = direct ?? await askerFor(q, tie, d), got = await chooseRunAccount(d.accounts(q.appId), { asker, who: q.who, kind: q.kind, projectId: q.projectId, ...(await placeOf(q.who, d)), keys, carry });
  if (!("refusal" in got)) return { account: got.account, sharedSeat: false, appServerOwn: false, lent: got.lent, note: got.note };
  if (asker.kind === "none") d.stopped?.({ appId: q.appId, code: got.refusal.code, message: got.refusal.message, expired: got.expired });
  if (first) throw new HttpError(first.status, first.refusal, { body: { code: ACCOUNT_UNAVAILABLE } });
  if (key && got.refusal.code === "limit_reached" && overDailyBudget(await d.store.tokensUsedTodayByApp(q.appId), q.policy.daily_tokens_per_app)) throw dailyFull(q.policy);
  throw new HttpError(409, refusalText(got.refusal), { body: { code: ACCOUNT_UNAVAILABLE } });
}

/** 끝날 때까지 기다린다(상한 안) — 끝나지 않으면 지금 상태 그대로. */
async function waitForRun(id: number, sec: number, d: AiRunDeps): Promise<AiRunRow | null> {
  const deadline = d.now() + sec * 1000;
  let row = await d.store.getAiRun(id);
  while (row && !isEndedRun(row.status) && d.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    row = await d.store.getAiRun(id);
    if (row && row.executor !== "proxy") row = (await syncRun(row, d)) ?? row;
  }
  return row;
}

/**
 * 작업 컨테이너에 보내는 프롬프트 — 시스템 지시 · 관련 파일 · 형식 지시를 한 글로(하네스는 stdin 프롬프트 하나).
 *  resumed(#5101 이어받기) — 시스템 지시는 다시 싣지 않는다(앞 대화의 첫 말에 이미 있다 · 실행 행에는 기록으로 남긴다).
 */
export function jobPrompt(row: Pick<AiRunRow, "prompt" | "system_prompt" | "schema">, files: unknown, o: { resumed?: boolean } = {}): string {
  const parts: string[] = [];
  if (row.system_prompt && !o.resumed) parts.push(`[시스템 지시]\n${row.system_prompt}\n`);
  parts.push(row.prompt);
  if (Array.isArray(files) && files.length) {
    const list = files.filter((f) => typeof f === "string" && f.trim()).slice(0, 50).map((f) => `- ${String(f).trim()}`);
    if (list.length) parts.push(`\n관련 파일(작업 폴더 기준):\n${list.join("\n")}`);
  }
  if (row.schema) parts.push(schemaInstruction(row.schema));
  return parts.join("\n");
}

// ── 프록시(단발 + API 키) ──
/** 단발 결과 모양 — 작업 결과(agent-jobs onResult)와 칸 이름을 맞춘다(text · model · usage · duration_ms). */
function proxyResult(o: { text: string; json: unknown; model: string | null; usage: Usage; durationMs: number; retries: number; stopReason: string | null; truncated: boolean }): Record<string, unknown> {
  return { text: o.text, ...(o.json !== undefined ? { json: o.json } : {}), model: o.model, usage: o.usage, duration_ms: o.durationMs, retries: o.retries, stop_reason: o.stopReason, truncated: o.truncated };
}

/**
 * (순수) 단발의 시스템 지시 — 부른 쪽 system(앞) + 앱 판 지시(뒤). 둘 다 없으면 null.
 *  앱 판 지시를 뒤에 둔다 — 에이전트 작업에선 앱 판 지시가 하네스 시스템 지시이고 부른 쪽 system 은 사용자 말(jobPrompt)이라 앱 판 지시가 앞선다.
 *  단발도 같은 쪽으로 기울게 나중 글로 둔다(부른 쪽이 끝에 붙인 글로 앱 지시를 뒤집기 어렵게 · 격리 리뷰 N6).
 */
export function composeSystem(system: string | null, instructions: string | null): string | null {
  const parts = [system, instructions].filter((x): x is string => typeof x === "string" && x.trim() !== "");
  return parts.length ? parts.join("\n\n") : null;
}

/**
 * 단발 한 번 — instructions 는 접수 때 읽은 앱 판 지시(submitRun · 없으면 null). history(#5101 이어받기)는 앞 대화(처음 실행부터 · plan.resumeHistory) —
 *  그 뒤에 이번 지시를 잇는다. 새 질문이면 null.
 */
export async function runProxy(row: AiRunRow, p: AiRunPolicy, d: AiRunDeps, instructions: string | null = null, history: ChatTurn[] | null = null): Promise<void> {
  const tenant = d.tenant();
  const key = await d.apiKey();
  if (!key) { await d.store.finishAiRun(row.id, { status: "failed", result: null, error: "워크스페이스 API 키가 없습니다" }); return; }
  const system = composeSystem(row.system_prompt, instructions);
  if (!d.inflight.take(tenant, p.max_inflight)) {
    await d.store.finishAiRun(row.id, { status: "failed", result: null, error: `이 워크스페이스의 AI 호출이 동시에 ${p.max_inflight}개 돌고 있습니다 — 잠시 뒤 다시 보내세요` });
    return;
  }
  const started = d.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), p.single_timeout_sec * 1000);
  timer.unref?.();   // 상한 시계가 프로세스를 붙잡지 않게(시험 · 종료)
  const total: Usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
  const add = (u: Usage): void => { total.input_tokens += u.input_tokens; total.output_tokens += u.output_tokens; total.cache_read_tokens += u.cache_read_tokens; total.cache_write_tokens += u.cache_write_tokens; };
  const model = row.model ?? DEFAULT_MODEL;
  const maxTokens = p.max_output_tokens;
  const prompt = row.prompt + (row.schema ? schemaInstruction(row.schema) : "");
  const first: ChatTurn[] | undefined = history ? [...history, { role: "user", content: prompt }] : undefined;
  const workspaceId = (await d.apiWorkspaceId?.()) ?? null;   // 워크스페이스에 묶이지 않은 키의 anthropic-workspace-id
  const call = async (i: SingleShotInput): Promise<SingleShotOutput> => {
    const t0 = d.now();
    let out: SingleShotOutput;
    try { out = await d.singleShot(key, { ...i, workspaceId: i.workspaceId ?? workspaceId }, ac.signal); }
    catch (e) {
      const why = ac.signal.aborted ? `시간 상한(${p.single_timeout_sec}초)을 넘었습니다` : `LLM 호출 실패: ${e instanceof Error ? e.message : String(e)}`;
      out = { ok: false, status: 0, text: "", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }, model: null, stopReason: null, error: why.slice(0, 400) };
    }
    add(out.usage);
    await d.store.insertLlmCall({
      appId: row.app_id, runId: row.id, caller: "run", member: row.requester, model: out.model ?? model, path: "/v1/messages", stream: false, status: out.status || null,
      inputTokens: out.usage.input_tokens, outputTokens: out.usage.output_tokens, cacheReadTokens: out.usage.cache_read_tokens, cacheWriteTokens: out.usage.cache_write_tokens,
      durationMs: d.now() - t0, error: out.error,
    }).catch((e) => logger.warn({ run: row.id, err: (e as Error)?.message }, "[ai-run] 프록시 계측 기록 실패"));
    return out;
  };
  try {
    let out = await call({ model, prompt, system, maxTokens, ...(first ? { messages: first } : {}) });
    //  키가 틀렸거나 크레딧이 떨어졌으면 적어 둔다 — 다음 부탁은 다른 계정부터 본다. 잘 답했으면 지운다.
    await d.noteAccount(accountOf(row), { ok: out.ok, text: out.error }).catch((e) => logger.warn({ run: row.id, err: (e as Error)?.message }, "[ai-run] API 키의 막힘을 적지 못했다"));
    if (!out.ok) {
      await d.store.finishAiRun(row.id, { status: "failed", result: null, error: out.error ?? "LLM 호출 실패", inputTokens: total.input_tokens, outputTokens: total.output_tokens });
      return;
    }
    let retries = 0;
    let judged = judgeOutput(out.text, row.schema);
    if (!judged.ok && row.schema) {
      retries = 1;
      const retry = await call({
        model, prompt, system, maxTokens,
        messages: [...(first ?? [{ role: "user" as const, content: prompt }]), { role: "assistant", content: out.text || "(빈 답)" }, { role: "user", content: retryInstruction(judged.errors, row.schema) }],
      });
      if (retry.ok) { out = retry; judged = judgeOutput(out.text, row.schema); }
    }
    const durationMs = d.now() - started;
    const truncated = out.stopReason === "max_tokens";
    if (!judged.ok) {
      await d.store.finishAiRun(row.id, {
        status: "failed", error: `답이 결과 형식에 맞지 않습니다(${judged.errors.slice(0, 3).join(" · ")}) — 원문은 result.text 에`,
        result: proxyResult({ text: out.text, json: undefined, model: out.model, usage: total, durationMs, retries, stopReason: out.stopReason, truncated }),
        inputTokens: total.input_tokens, outputTokens: total.output_tokens, retries,
      });
      return;
    }
    await d.store.finishAiRun(row.id, {
      status: "done", error: null,
      result: proxyResult({ text: out.text, json: judged.json, model: out.model, usage: total, durationMs, retries, stopReason: out.stopReason, truncated }),
      inputTokens: total.input_tokens, outputTokens: total.output_tokens, retries,
    });
  } catch (e) {
    logger.warn({ run: row.id, err: (e as Error)?.message }, "[ai-run] 프록시 실행 실패");
    await d.store.finishAiRun(row.id, { status: "failed", result: null, error: `실행 실패: ${(e as Error)?.message ?? e}`.slice(0, 600) }).catch(() => null);
  } finally {
    clearTimeout(timer);
    d.inflight.release(tenant);
  }
}

// ── 작업 컨테이너에 붙은 실행 ──
/**
 * 작업 행의 상태를 실행 행에 맞춘다. 끝난 작업이면 결과 형식을 판정하고 — 어긋나면(스키마 · 첫 번째) 그 대화를 이어받는 작업으로 «형식에 맞게 다시» 한 번 —
 *  실행을 끝낸다. 몇 번 불러도 같다(끝내기는 조건부 쓰기). 돌려주는 것 = 지금 행(없으면 null).
 */
export async function syncRun(run: AiRunRow, d: AiRunDeps): Promise<AiRunRow | null> {
  if (run.executor === "agent") return syncAgentRun(run, d);
  if (run.executor !== "job" || isEndedRun(run.status)) return run;
  if (run.job_id == null) {
    //  접수 뒤 작업 행을 못 달았다(submitJob 실패는 접수가 끝냈다) — 오래됐으면 끝낸다. 다음 계정으로 옮기는 중이면 잠깐 비어 있다(moveAccount — updated_at 이 방금이다).
    if (d.now() - Math.max(+new Date(run.created_at), +new Date(run.updated_at)) > 5 * 60_000) return d.store.finishAiRun(run.id, { status: "failed", result: null, error: "작업 컨테이너에 보내지 못했습니다" });
    return run;
  }
  const job = await d.getJob(run.job_id);
  if (!job) return d.store.finishAiRun(run.id, { status: "failed", result: null, error: "작업 행이 없습니다" });
  const st = runStatusOfJob(job.status);
  if (st === "queued") return run;
  if (st === "running") { if (run.status === "queued") await d.store.markAiRunRunning(run.id); return d.store.getAiRun(run.id); }
  const jr = (job.result ?? {}) as Record<string, unknown>;
  const text = typeof jr.text === "string" ? jr.text : "";
  const usage = (jr.usage && typeof jr.usage === "object" ? jr.usage : null) as Record<string, unknown> | null;
  const base = {
    text, model: (jr.model as string | null) ?? job.model, usage, cost_usd: (jr.cost_usd as number | null) ?? null, duration_ms: (jr.duration_ms as number | null) ?? null,
    num_turns: (jr.num_turns as number | null) ?? null, conversation_id: job.conversation_id, job_id: job.id, retries: run.retries, truncated: jr.truncated === true,
  };
  const toks = { inputTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : null, outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : null };
  const finish = (f: { status: "done" | "failed" | "canceled"; result: Record<string, unknown> | null; error: string | null }): Promise<AiRunRow | null> =>
    d.store.finishAiRun(run.id, { ...f, ...toks, job: job.id }).then(async (r) => { if (r?.proxy_token_hash) await d.store.setAiRunProxyToken(r.id, null).catch(() => undefined); return r; });
  const good = st === "done" && jr.is_error !== true, why = [jr.is_error === true ? text : "", job.error ?? ""].filter(Boolean).join("\n");
  if (st !== "canceled") await d.noteAccount(accountOf(run), { ok: good, text: why }).catch((e) => logger.warn({ run: run.id, err: (e as Error)?.message }, "[ai-run] 계정의 막힘을 적지 못했다"));
  if (!good) {
    const next = st === "canceled" ? null : await moveAccount(run, job, why, d).catch((e) => { logger.warn({ run: run.id, err: (e as Error)?.message }, "[ai-run] 다음 계정으로 옮기지 못했다 — 실패로 끝낸다"); return null; });
    if (next && "run" in next) return next.run;
    return finish({ status: st === "canceled" ? "canceled" : "failed", result: text ? { ...base } : null, error: next?.none ?? job.error ?? (jr.is_error ? "하네스가 오류로 끝났습니다" : "작업이 실패했습니다") });
  }
  const judged = judgeOutput(text, run.schema);
  if (judged.ok) return finish({ status: "done", result: { ...base, ...(judged.json !== undefined ? { json: judged.json } : {}) }, error: null });
  //  #5101 — API 키 작업의 대화는 게이트웨이가 보관한 기록뿐이다(빈 설정 폴더는 끝나면 지워진다). 기록이 없으면(올리지 못함 · 상한 초과) 다시 묻지 않고
  //   원문을 붙여 실패한다 — 띄워 봐야 하네스가 «대화 없음» 으로 끝나 원문 대신 그 오류가 남는다. 구독 작업도 이어받을 판정(resumeTarget)에 묻는다 —
  //   #5082 도커 실행면은 구독 작업의 대화도 보관한 기록뿐이다(그 밖의 실행면은 대화 id 만 보고 «된다» 고 답한다).
  const resumable = !!job.conversation_id && !!(await d.resumeTarget(job.id).catch(() => null))?.resumable;
  if (run.retries === 0 && run.schema && resumable) {
    try {
      const retry = await d.submitJob({ ...(await sameJob(run, job, d)), label: `${run.label ?? `AI 실행 #${run.id}`} (형식 다시)`, prompt: retryInstruction(judged.errors, run.schema), resumeJobId: job.id }, asRequester(run));
      if (await d.store.retryAiRun(run.id, retry.id)) { logger.info({ run: run.id, job: retry.id }, "[ai-run] 형식에 맞게 다시 — 재시도 작업"); return d.store.getAiRun(run.id); }
    } catch (e) {
      logger.warn({ run: run.id, err: (e as Error)?.message }, "[ai-run] 재시도 작업을 보내지 못했다 — 원문 붙여 실패");
    }
  }
  return finish({ status: "failed", result: { ...base }, error: `답이 결과 형식에 맞지 않습니다(${judged.errors.slice(0, 3).join(" · ")}) — 원문은 result.text 에` });
}

const accountOf = (run: Pick<AiRunRow, "account_kind" | "account_member">): Account => run.account_kind === "subscription" && run.account_member
  ? { kind: "login", provider: "anthropic", id: run.account_member } : { kind: "key", provider: "anthropic", id: WORKSPACE_KEY };
/**
 * 계정이 막혀 끝난 작업 — 정한 차례의 다음 계정으로 같은 실행을 잇는다(#6745). 차례대로 고른 실행만 옮긴다(앱에 지정해 둔 계정이면 그 계정 하나로 끝난다).
 *  도구를 하나도 쓰지 않았으면 처음부터 다시 하고, 썼으면 게이트웨이가 보관한 대화를 이을 수 있을 때만 잇는다 — 처음부터 다시 하면 보낸 글 · 고친 것을 되풀이한다.
 *  run = 옮겼다(지금 행) · none = 남은 계정이 없는 까닭 · null = 옮길 일이 아니다.
 */
async function moveAccount(run: AiRunRow, job: AgentJobRow, why: string, d: AiRunDeps): Promise<{ run: AiRunRow | null; none?: never } | { none: string } | null> {
  const note = await d.store.aiRunAccountNote(run.id);
  //  토큰을 새로 받는 것이 늦어 시작하지 못한 것도 다음 계정으로 잇는다 — 그 계정의 막힘으로 적지는 않는다(로그인이 풀린 것이 아니다).
  if (!note || !(troubleOf(why, d.now()) || why.includes(LATE_LOGIN))) return null;
  //  다른 쪽이 먼저 옮겼다 — 기록에는 이미 다음 계정이 적혀 있다. 그것까지 «써 봤다» 로 세면 남은 계정이 없다고 끝내 버린다.
  if (accountId(note.account) !== accountId(accountOf(run))) return { run: await d.store.getAiRun(run.id) };
  const touched = usedTools(job, await d.jobSteps(job.id)), from = touched ? job.id : job.resume_job_id ?? null;
  const target = from === null ? null : await d.resumeTarget(from);
  if (from !== null && !(target?.resumable && target.bundled)) return null;
  const got = await chooseRunAccount(d.accounts(run.app_id), {
    asker: note.asker, who: { member: run.requester, kind: run.requester_kind }, kind: run.kind, projectId: job.project_id, ...(await placeOf({ member: run.requester }, d)),
    //  단발은 이미 작업 컨테이너에서 돌고 있다 — 프록시로 바꾸지 않는다(키를 쓸 수 있었으면 처음부터 키로 돌았다).
    keys: note.keys && run.kind !== "single", carry: from !== null, tried: triedIn(note),
  });
  if ("refusal" in got && note.asker.kind === "none") d.stopped?.({ appId: run.app_id, code: got.refusal.code, message: got.refusal.message, expired: got.expired });
  if ("refusal" in got) return got.refusal.code === "unknown" ? null : { none: refusalText(got.refusal) };
  const same = await sameJob(run, job, d), accountKind = got.account.kind, accountMember = got.account.kind === "subscription" ? got.account.member : null;
  if (!(await d.store.moveAiRunAccount(run.id, job.id, { accountKind, accountMember, sharedSeat: got.lent, note: { ...got.note, jobs: [...(note.jobs ?? []), job.id] } }))) return { run: await d.store.getAiRun(run.id) };
  try {
    const next = await d.submitJob({ ...same, accountKind, accountMember, homeless: got.lent || run.requester_kind === "app_server", sharedSeat: got.lent, appServerOwn: false, prompt: touched ? CARRY_ON : job.prompt, resumeJobId: from }, asRequester(run));
    await d.store.setAiRunJob(run.id, next.id);
    logger.info({ run: run.id, from: job.id, job: next.id, account: accountKind, why: got.note.why, carried: from !== null }, "[ai-run] 계정이 막혀 다음 계정으로 잇는다");
    const now = await d.store.getAiRun(run.id);
    //  옮기는 사이 취소됐다 — 방금 보낸 작업을 거둔다.
    if (now && isEndedRun(now.status)) await d.cancelJob(next.id, asRequester(run)).catch((e) => logger.warn({ run: run.id, job: next.id, err: (e as Error)?.message }, "[ai-run] 취소된 실행의 작업을 멈추지 못했다"));
    return { run: now };
  } catch (e) {
    return { run: await d.store.finishAiRun(run.id, { status: "failed", result: null, error: `다음 계정으로 잇지 못했습니다: ${(e as Error)?.message ?? e}`.slice(0, 600) }) };
  }
}

const asRequester = (run: Pick<AiRunRow, "requester">): LivelyUser => ({ userId: run.requester, email: "", scopes: [], projects: ["*"] }) as LivelyUser;
/** 같은 실행의 새 작업(형식 재시도) — 지시 · 이을 대화 말고는 원래 작업의 것 그대로다. 못 읽으면 던진다(보내지 않는다). */
async function sameJob(run: AiRunRow, job: AgentJobRow, d: AiRunDeps): Promise<SubmitJobInput> {
  const sharedSeat = await d.store.aiRunSharedSeat(run.id);
  return {
    requester: run.requester, accountKind: run.account_kind, accountMember: run.account_member, appId: run.app_id, projectId: job.project_id,
    model: job.model, label: job.label, prompt: job.prompt, timeoutMin: Math.max(1, Math.round(job.timeout_sec / 60)), bare: run.kind === "single", resumeJobId: null,
    //  #4891 — 재시도는 원래 작업의 자리를 그대로 탄다(홈 없는 작업의 재시도가 사람 홈에서 돌지 않게 — 격리 리뷰).
    //  #5081 — 공용 시트 표시도 이 실행 것을 그대로(지금 설정으로 다시 고르지 않는다 — 그 사이 지정을 거뒀으면 재시도는 띄우기 직전에 멈춘다).
    //  #1639 — 앱 서버의 본인 구독 표시도 이 실행 것을 그대로(실행 행의 사실 · 공용 시트로 돈 실행은 공용 시트의 자리다).
    homeless: job.homeless === true, sharedSeat, appServerOwn: !sharedSeat && isAppServerOwn(run),
    //  #5082 — 앱 판 지시도 원래 작업의 것 그대로 싣는다(지금 판으로 다시 고르지 않는다 · 같은 글이라 잠금도 같이 걸린다).
    appInstructions: d.jobInstructions ? await d.jobInstructions(job.id) : null,
    //  «라이블리 MCP 만» 도 원래 작업 행의 값 그대로(빠뜨리면 재시도 턴이 내장 도구를 연 채 돈다 · 못 읽으면 재시도를 보내지 않는다).
    mcpOnly: await d.jobMcpOnly(job.id),
    //  도구 허용 목록도 원래 작업 행의 것 그대로(빠뜨리면 재시도 턴이 앱 동의 전체로 돈다 · 못 읽으면 재시도를 보내지 않는다).
    toolAllowlist: await d.jobToolAllowlist(job.id),
    //  생각 깊이도 원래 작업 행의 값 그대로(빠뜨리면 재시도 턴이 기본 깊이로 돈다 · 못 읽으면 재시도를 보내지 않는다).
    effort: await d.jobEffort(job.id),
  };
}

/** 작업이 끝났을 때(agent-jobs reapJob) — 그 작업에 붙은 실행을 곧바로 맞춘다. 던지지 않는다. */
export async function onJobEnded(job: Pick<AgentJobRow, "id">, d: AiRunDeps): Promise<void> {
  try {
    const run = await d.store.getAiRunByJob(job.id);
    if (run) await syncRun(run, d);
  } catch (e) {
    logger.warn({ job: job.id, err: (e as Error)?.message }, "[ai-run] 작업 끝 반영 실패(정비가 다시 본다)");
  }
}

/** 정비 — 작업에 붙은 열린 실행을 맞추고, 게이트웨이가 죽어 끝맺지 못한 프록시 실행을 끝낸다. */
export async function sweepAiRuns(d: AiRunDeps): Promise<{ synced: number; stale: number }> {
  let synced = 0, stale = 0;
  for (const r of await d.store.openJobRuns()) { await syncRun(r, d).catch((e) => logger.warn({ run: r.id, err: (e as Error)?.message }, "[ai-run] 정비 맞추기 실패")); synced++; }
  const p = await d.policy();
  for (const r of await d.store.staleProxyRuns(p.single_timeout_sec * 2 + 60)) {
    if (await d.store.finishAiRun(r.id, { status: "failed", result: null, error: "게이트웨이가 실행을 끝맺지 못했습니다(재기동) — 다시 보내세요" })) stale++;
  }
  return { synced, stale };
}

// ── API 키 에이전트 작업의 판 환경(agent-jobs onBoot 가 묻는다) ──
/**
 * 작업 컨테이너의 판이 하네스에 더 줄 env — API 키 실행이면 우리 프록시 주소 + 그 실행 한정 토큰 + 빈 설정 폴더(멤버 홈의 로그인을 읽지 않게).
 *  키는 컨테이너에 들어가지 않는다(설계 §12 ⑤-5). 구독 실행이면 빈 객체.
 *  at — 판이 보는 게이트웨이(#5082 — 박스 위 판은 그 박스의 루프백 포트)와 실을 워크스페이스(게이트웨이에 바로 닿는 판만 — 셀프호스트 다중
 *   워크스페이스는 머리로 고른다. Claude Code 가 모든 API 요청에 ANTHROPIC_CUSTOM_HEADERS 를 싣는다 · 프록시는 위로 넘기지 않는다).
 */
export async function bootEnvForJob(
  job: Pick<AgentJobRow, "id" | "account_kind">, d: AiRunDeps,
  at: { gateway: string; workspace: string | null } = { gateway: RUNNER_GATEWAY_URL, workspace: null },
): Promise<Record<string, string>> {
  if (job.account_kind !== "api_key") return {};
  const run = await d.store.getAiRunByJob(job.id);
  if (!run) throw new HttpError(409, "API 키 작업에 붙은 실행 행이 없습니다");
  const t = d.newProxyToken();
  await d.store.setAiRunProxyToken(run.id, t.hash);
  return proxyEnv(t.token, at);
}
/** (순수) 하네스가 워크스페이스 API 키 대신 우리 프록시를 보게 하는 env — 프록시 주소 · 그 실행 한정 토큰 · 빈 설정 폴더. */
export function proxyEnv(token: string, at: { gateway: string; workspace: string | null }): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: proxyBaseAt(at.gateway),
    ...(at.workspace ? { ANTHROPIC_CUSTOM_HEADERS: `x-lively-workspace: ${at.workspace}` } : {}),
    ANTHROPIC_AUTH_TOKEN: token,
    ANTHROPIC_API_KEY: "",
    CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER,
    DISABLE_TELEMETRY: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

// ── 조회 · 취소 · 대상 ──
/**
 * 내 실행인가 — 보낸 사람, 또는 (구독 실행이면) 그 구독의 주인(초대받은 사람이 내 세션에서 보내 내 구독·내 자리로 도는 실행 — 격리 리뷰 non-blocking 3).
 *  #5081 공용 시트로 돈 실행(sharedSeat — 실행 행의 shared_seat 표시)은 구독 주인의 것이 아니다 — 시트 계정은 구성원 누구의 지시든 받는 자리일 뿐이고
 *   지시 · 답은 물은 사람 것이다(시트 계정으로 로그인한 사람이 남의 질문 · 답을 읽거나 끊지 않게). 지정을 거둔 뒤에도 그 실행은 그대로 남의 것이다.
 *   sharedSeat 는 필수다 — 빠뜨린 자리가 기본값(«공용 시트 아님»)으로 남의 실행을 열지 않게.
 */
export function isOwnRun(r: Pick<AiRunRow, "requester" | "account_kind" | "account_member">, user: LivelyUser, sharedSeat: boolean): boolean {
  const me = memberOf(user);
  return r.requester === me || (!sharedSeat && r.account_kind === "subscription" && r.account_member === me);
}
export function canSeeRun(r: AiRunRow, user: LivelyUser, d: AiRunDeps, sharedSeat: boolean): boolean {
  if (d.isAdmin(user) && !user.appId) return true;
  if (!isOwnRun(r, user, sharedSeat)) return false;
  if (user.appId && r.app_id !== user.appId) return false;
  return true;
}
/**
 * 이 실행이 공용 시트로 돌았나(#5081 — 실행 행의 표시 · store.aiRunSharedSeat) — 구독 주인 가지만이 판정을 가를 때만 읽는다(그 밖엔 답이 같다).
 *  작업 행을 보지 않는다 — 작업 행이 없거나(접수 실패) 지워져도(보존 정리) 실행 행의 표시는 남는다.
 */
async function sharedSeatRunFor(r: Pick<AiRunRow, "id" | "requester" | "account_kind" | "account_member">, user: LivelyUser, d: Pick<AiRunDeps, "store">): Promise<boolean> {
  const me = memberOf(user);
  if (r.requester === me || r.account_kind !== "subscription" || r.account_member !== me) return false;
  return d.store.aiRunSharedSeat(r.id);
}

/**
 * 실행의 도구 호출 단계(작업 행 — 곁기록이라 못 읽은 쪽은 빼고 준다 · 실행 보기를 막지 않는다).
 *  형식 재시도(syncRun · 한 번)는 실행을 재시도 작업으로 갈아 끼운다(job_id) — 앞 작업의 단계를 앞에 잇는다. 도구를 쓴 턴은 대개 앞 작업이라, 안 이으면 재시도가 나가는 순간 목록이 빈다.
 *  이어받은 실행의 앞 작업(retries 0 의 resume_job_id)은 다른 실행의 것이라 잇지 않는다.
 */
async function runSteps(jobId: number, retries: number, d: AiRunDeps, before: readonly number[] = []): Promise<unknown[]> {
  const read = async (id: number): Promise<unknown[]> => (await d.jobSteps(id).catch(() => null)) ?? [];
  const last = await read(jobId), first = retries < 1 ? null : (await d.getJob(jobId).catch(() => null))?.resume_job_id;
  //  #6745 계정이 막혀 다음 계정으로 옮긴 실행이면 앞 작업들의 단계가 먼저다.
  const ids = [...new Set([...before, ...(first != null ? [first] : [])])].filter((id) => id !== jobId);
  return ids.length ? [...(await Promise.all(ids.map(read))).flat(), ...last].slice(-STEPS_MAX) : last;
}

/** #5827 1단계 — 에이전트 실행은 그 에이전트의 책임자도 본다(리듬 실행의 요청자는 에이전트 구성원이라 사람이 아무도 못 보게 되므로 · 격리 리뷰 R1 F3). 앱 토큰은 아니다. */
async function sponsorSeesRun(r: Pick<AiRunRow, "id">, user: LivelyUser, d: Pick<AiRunDeps, "runAgentSponsor">): Promise<boolean> {
  const me = memberOf(user);
  if (!me || user.appId || !d.runAgentSponsor) return false;
  return (await d.runAgentSponsor(r.id).catch(() => null)) === me;
}

export async function getRunFor(id: number, user: LivelyUser, d: AiRunDeps): Promise<Record<string, unknown>> {
  let row = Number.isSafeInteger(id) && id > 0 ? await d.store.getAiRun(id) : null;
  const shared = row ? await sharedSeatRunFor(row, user, d) : false;
  const bySponsor = !!row && row.executor !== "agent" && !canSeeRun(row, user, d, shared) && (await sponsorSeesRun(row, user, d));
  if (!row || !(canSeeRun(row, user, d, shared) || bySponsor)) throw new HttpError(404, "없는 실행입니다");
  if (row.executor !== "proxy" && !isEndedRun(row.status)) row = (await syncRun(row, d)) ?? row;
  const own = isOwnRun(row, user, shared) || bySponsor;
  //  작업 컨테이너 실행이면 도구 호출 단계를 함께 준다(본인만) — 도는 동안에도 판의 박동마다 늘어난다.
  const work = own && row.executor === "agent" ? await d.store.aiRunAgentRun(row.id) : null, note = await d.store.aiRunAccountNote(row.id);
  const steps = work !== null ? await d.agentWork.steps(work).catch(() => []) : own && row.executor === "job" && row.job_id != null ? await runSteps(row.job_id, row.retries, d, note?.jobs) : null;
  return publicRun(row, { own, withPrompt: true, resume: await d.store.aiRunResumeLink(row.id), effort: await d.store.aiRunEffort(row.id), note, steps });
}

export async function listRunsFor(f: { app_id?: unknown; status?: unknown; limit?: unknown }, user: LivelyUser, d: AiRunDeps): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(Number(f.limit) || 20, 1), 100);
  const status = typeof f.status === "string" && /^[a-z]{4,10}$/.test(f.status) ? f.status : null;
  const admin = d.isAdmin(user) && !user.appId;
  const appId = user.appId ? user.appId : (typeof f.app_id === "string" && f.app_id ? f.app_id : null);
  const me = memberOf(user);
  //  requester 필터는 «내 실행»(보낸 것 + 공용 시트가 아닌 내 구독으로 도는 것)이다 — store.listAiRuns 의 SQL 조건과 isOwnRun 이 한 뜻.
  const rows = await d.store.listAiRuns({ appId, requester: admin ? null : me, status, limit });
  return { runs: rows.map((r) => publicRunSummary(r, { own: isOwnRun(r, user, r.shared_seat === true) })), limit };
}

export async function cancelRunFor(id: number, user: LivelyUser, d: AiRunDeps): Promise<Record<string, unknown>> {
  const row = Number.isSafeInteger(id) && id > 0 ? await d.store.getAiRun(id) : null;
  const shared = row ? await sharedSeatRunFor(row, user, d) : false;
  //  책임자는 에이전트 실행을 보기만 한다(끊기는 요청자 · 관리자 — 도는 에이전트를 멈추려면 책임자는 에이전트를 «멈춤» 으로 둔다: 구성원이 꺼져 작업이 멈춘다).
  if (!row || !canSeeRun(row, user, d, shared)) throw new HttpError(404, "없는 실행입니다");
  const own = isOwnRun(row, user, shared);
  const effort = await d.store.aiRunEffort(row.id), note = await d.store.aiRunAccountNote(row.id);
  if (isEndedRun(row.status)) return publicRun(row, { own, effort, note });
  if (row.executor === "agent") return publicRun((await cancelAgentRun(row, d)) ?? row, { own, effort, note });
  if (row.executor === "job" && row.job_id != null) {
    await d.cancelJob(row.job_id, user);
    const synced = await syncRun((await d.store.getAiRun(row.id)) ?? row, d);
    if (synced && isEndedRun(synced.status)) return publicRun(synced, { own, effort, note });
    //  도는 중이면 판의 다음 박동이 받는다 — 실행 행은 작업이 끝날 때 따라 끝난다(reapJob → onJobEnded).
    return publicRun(synced ?? row, { own, effort, note });
  }
  //  프록시 실행은 몇 초짜리라 끊지 않는다 — 끝나는 대로 결과가 남고, 앱이 보지 않으면 그만이다.
  const ended = await d.store.finishAiRun(row.id, { status: "canceled", result: null, error: "취소했습니다" });
  return publicRun(ended ?? row, { own, effort, note });
}

/**
 * 고를 수 있는 대상(설계 §5) — 실행 계정(워크스페이스가 정한 것 · 쓸 수 있나) · 이 앱이 붙은 내 세션(본 대화에 보내기 — chat.send) ·
 *  이 앱이 만든 대화(이어받기) · 선언한 작업과 그 실행 계정. 분기(fork)는 v2-10 — 지금은 false.
 *  구독 로그인 판정은 여기서만 부르고 짧게 기억한다(설계 §12 ④).
 */
export async function targetsFor(user: LivelyUser, input: { app_id?: unknown }, d: AiRunDeps, ctx: { session?: string } = {}): Promise<Record<string, unknown>> {
  const who = requesterOf(user);
  const appId = typeof user.appId === "string" && user.appId ? user.appId : (typeof input.app_id === "string" ? input.app_id.trim() : "");
  if (!appId) throw new HttpError(400, "app_id 가 필요합니다");
  if (!user.appId) await d.assertAppUsable(user, appId);
  const app = await d.getApp(appId);
  const [settings, key] = await Promise.all([d.accountSettings(), d.apiKey()]);
  const tie = await sessionTieOf(ctx, who, d), ask = (jobName: string | null): AccountAsk => ({ user, who, ctx, appId, jobName, kind: "agent", projectId: null });
  /** 지정이 없거나 이 요청에 쓸 수 없을 때 — 접수와 같은 차례로 고른다. 남의 계정이면 누구 것인지 싣지 않는다. */
  const byOrder = async (jobName: string | null, keys: boolean): Promise<Record<string, unknown>> => {
    const got = await chooseRunAccount(d.accounts(appId), { asker: await askerFor(ask(jobName), tie, d), who, kind: "agent", projectId: null, ...(await placeOf(who, d)), keys });
    if ("refusal" in got) return { kind: null, available: false, reason: refusalText(got.refusal), from: "order" };
    if (got.account.kind === "api_key") return { kind: "api_key", available: true, reason: null, from: "api_key" };
    return { kind: "subscription", ...(got.note.why === "requester" ? { member: who.member } : { shared: true }), shared_seat: false, available: true, logged_in: true, reason: null, from: "order" };
  };
  const describe = async (jobName: string | null): Promise<Record<string, unknown>> => {
    const set = resolveAccount(settings, appId, jobName, false);
    if (!set) return byOrder(jobName, true);
    const a = set.account, from = set.from;
    //  구성원 표 · 앱 서버의 표시를 못 읽으면 «쓸 수 없음» 으로(대상 보기는 던지지 않는다).
    const got = await designated(a, ask(jobName), { settings, key, tie }, d).catch(() => undefined);
    if (got === undefined) return { kind: a.kind, ...(a.kind === "subscription" ? { member: a.member, shared_seat: false, logged_in: null } : {}), available: false, reason: "실행 계정을 확인하지 못했습니다 — 잠시 뒤 다시 보세요", from };
    if (got.refusal !== null) {
      const next = await byOrder(jobName, a.kind !== "subscription");
      if (next.available) return next;
    }
    if (a.kind === "api_key") return { kind: "api_key", available: got.refusal === null, reason: got.refusal, from };
    const loggedIn = got.refusal ? null : await d.subscriptionLoggedIn(a.member).catch(() => null);
    return { kind: "subscription", member: a.member, shared_seat: got.sharedSeat, available: !got.refusal && loggedIn !== false, logged_in: loggedIn, reason: got.refusal ?? (loggedIn === false ? (got.sharedSeat ? "AI 연결 필요 — 공용 시트 계정이 Claude 에 로그인해야 합니다" : "AI 연결 필요 — 그 구성원이 Claude 에 로그인해야 합니다") : null), from };
  };
  const jobs = await Promise.all(declaredAiJobs(app).map(async (j) => ({ ...j, account: await describe(j.name) })));
  const attached = who.kind === "member" ? await d.attachedSessions(appId, who.member).catch(() => []) : [];
  const conversations = await d.store.appConversations(appId, who.member).catch(() => []);
  return {
    invoker: { member: who.member, kind: who.kind },
    account: await describe(null),
    default_model: settings.default_model ?? DEFAULT_MODEL,
    llm_proxy: !!key,
    jobs,
    attached: attached.map((s) => ({ ...s, can_send: true, can_fork: false })),
    conversations: conversations.map((c) => ({ run_id: c.run_id, conversation_id: c.conversation_id, label: c.label, ended_at: c.ended_at })),
    fork: false,
  };
}
