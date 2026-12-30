// 앱 AI 실행 — 살아 있는 의존(DB · 자격 금고 · 작업 컨테이너 · LLM · 정책)을 service.ts 에 잇는다 (#4488 앱 v2-9).
import crypto from "node:crypto";
import { grantsField, effectiveScopes } from "../auth/permissions.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { LivelyUser } from "../context.js";
import { RateWindow } from "../apps/app-chat-send.js";
import { PROXY_TOKEN_PREFIX, callerUnattended, type AiRunDeps, type ResumeTarget, type SubmitJobInput } from "./service.js";
import { overDailyBudget, parseAccountSettings } from "./plan.js";
import { livePicker } from "../ai-accounts/live.js";
import { blockFrom } from "../agent-runtime/account-plan.js";
import { STEPS_MAX } from "../agent-jobs/plan.js";
import { perTenantState } from "../org/tenant-context.js";

/** 워크스페이스 Anthropic API 키의 자격 금고 kind(org_credential_set kind=anthropic_api_key · owner=gateway). */
export const ANTHROPIC_KEY_KIND = "anthropic_api_key";

/** 워크스페이스 동시 프록시 호출 셈 — 프로세스 메모리(청/녹 두 슬롯이면 각자 센다 · 상한이 느슨해질 뿐 막히지 않는다). */
class Inflight {
  private n = new Map<string, number>();
  count(key: string): number { return this.n.get(key) ?? 0; }
  take(key: string, max: number): boolean { const c = this.count(key); if (c >= max) return false; this.n.set(key, c + 1); return true; }
  release(key: string): void { const c = this.count(key); if (c <= 1) this.n.delete(key); else this.n.set(key, c - 1); }
}
export const inflight = new Inflight();
const rate = new RateWindow(30);

export function hashProxyToken(token: string): string { return crypto.createHash("sha256").update(token).digest("hex"); }
export function newProxyToken(): { token: string; hash: string } {
  const token = PROXY_TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
  return { token, hash: hashProxyToken(token) };
}

/** 워크스페이스 API 키 — 자격 금고(gateway 소유). 없으면 null. 값은 호출 헤더에만 쓰고 로그 · 응답에 싣지 않는다. */
export async function workspaceApiKey(): Promise<string | null> {
  const { getMemberSecret, GATEWAY_OWNER } = await import("../org/credentials/member-secret-store.js");
  const s = await getMemberSecret(GATEWAY_OWNER, ANTHROPIC_KEY_KIND, "").catch(() => null);
  const v = s?.secret?.trim();
  return v ? v : null;
}

/** 워크스페이스 키의 Anthropic 워크스페이스 id(자격 meta.workspace_id) — 워크스페이스에 묶이지 않은 키일 때 헤더로 싣는다. 없거나 모양이 틀리면 null. */
export async function workspaceAnthropicWorkspaceId(): Promise<string | null> {
  const { getMemberSecret, GATEWAY_OWNER } = await import("../org/credentials/member-secret-store.js");
  const { ANTHROPIC_WORKSPACE_ID_RE } = await import("./anthropic.js");
  const s = await getMemberSecret(GATEWAY_OWNER, ANTHROPIC_KEY_KIND, "").catch(() => null);
  const v = typeof s?.meta?.workspace_id === "string" ? s.meta.workspace_id.trim() : "";
  return v && ANTHROPIC_WORKSPACE_ID_RE.test(v) ? v : null;
}

/** 이 사람이 이 앱을 지금 쓸 수 있나(보임 · 켜짐 · 동의) — 작업 컨테이너와 같은 판정. */
async function assertAppUsableFor(user: LivelyUser, appId: string): Promise<void> {
  const { getApp, getActiveGrant } = await import("../org/store/apps.js");
  const { canSeeApp } = await import("../apps/visibility.js");
  const app = await getApp(appId);
  if (!app || !canSeeApp(app, { userId: user.userId, scopes: user.scopes ?? [] })) throw new HttpError(404, `앱 없음: ${appId}`);
  if (app.status !== "active" || !app.enabled) throw new HttpError(409, `앱 '${appId}' 이 활성 상태가 아닙니다`);
  if (!user.userId || !(await getActiveGrant(appId, user.userId))) throw new HttpError(403, `앱 '${appId}' 사용 동의(grant)가 없습니다`);
}

let cached: AiRunDeps | null = null;
export async function liveAiRunDeps(): Promise<AiRunDeps> {
  if (cached) return cached;
  const store = await import("./store.js");
  const pol = await import("../org/policies/ai-run-policy.js");
  const { currentTenant, withTenant } = await import("../org/tenant-context.js");
  const { appSqlTenantId } = await import("../apps/app-sql-exec.js");
  const { isAdmin } = await import("../capabilities/principal.js");
  cached = {
    store,
    policy: () => pol.effectiveAiRunPolicy(async () => pol.resolveAiRunPolicy(await store.aiRunPolicyRow())),
    accountSettings: async () => parseAccountSettings(await store.aiAccountRow()),
    apiKey: workspaceApiKey,
    accounts: (appId) => livePicker({
      dailyLimitUntil: async () => {
        const p = await pol.effectiveAiRunPolicy(async () => pol.resolveAiRunPolicy(await store.aiRunPolicyRow()));
        if (!overDailyBudget(await store.tokensUsedTodayByApp(appId), p.daily_tokens_per_app)) return null;
        const d = new Date();
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      },
    }),
    runSurface: async () => { const j = await (await import("../agent-jobs/live.js")).liveAgentJobDeps(); return { jobs: !j.autoDocker && await j.available(), homeless: j.homeless !== false }; },
    loginAtHome: async (m) => (await import("../ai-accounts/logins.js")).logins.atHome({ kind: "login", provider: "anthropic", id: m }),
    noteAccount: async (a, o) => { const b = blockFrom(o, Date.now()); if (b !== undefined) await (await import("../ai-accounts/store.js")).setBlock(a, b); },
    stopped: (x) => {
      const t = currentTenant(), run = async (): Promise<void> => {
        const a = await (await import("../org/store/apps.js")).getApp(x.appId);
        if (a) await (await import("../ai-accounts/stopped.js")).tellStopped({ ...x, of: { kind: "app", key: x.appId, name: a.title || x.appId }, title: null, fix: "관리자가 워크스페이스 계정을 등록하면 돌 수 있어요.", asker: null, sponsor: a.owner_member });
      };
      void Promise.resolve().then(() => (t ? withTenant(t, run) : run())).catch((e) => logger.warn({ app: x.appId, err: (e as Error)?.message }, "[ai-run] 멈춘 실행을 알리지 못했다"));
    },
    apiWorkspaceId: workspaceAnthropicWorkspaceId,
    getApp: async (id) => (await import("../org/store/apps.js")).getApp(id),
    assertAppUsable: assertAppUsableFor,
    submitJob: async (j: SubmitJobInput, user: LivelyUser) => {
      //  작업 컨테이너 접수 — 입력 검증(앱 폴더 · 프로젝트 폴더)은 agent-jobs/service.submitAgentJob 과 같은 자.
      const svc = await import("../agent-jobs/service.js");
      const jobs = await (await import("../agent-jobs/live.js")).liveAgentJobDeps();
      if (jobs.autoDocker) throw new HttpError(501, "앱에서 직접 보내는 작업을 받으려면 관리자가 LIVELY_AGENT_JOBS=docker로 설정해야 합니다.");
      if (!(await jobs.available())) throw new HttpError(501, `${jobs.unavailableMessage?.() ?? "이 배포에서는 에이전트 작업을 띄울 수 없습니다"} — 이 실행은 단발(프록시)로만 됩니다`);
      const plan = await import("../agent-jobs/plan.js");
      const p = await jobs.policy();
      //  #4891 — 홈 없는 작업은 앱 폴더에서만 돈다(부르는 쪽이 이미 걸렀다 — 여기서도 프로젝트 폴더를 받지 않는다). #5081 공용 시트도 같다(시트 홈은 함께 쓴다).
      if (j.homeless && j.projectId != null) throw new HttpError(400, "홈 없는 작업은 앱 폴더에서만 돕니다");
      if (j.sharedSeat && j.projectId != null) throw new HttpError(400, "공용 시트로 도는 작업은 앱 폴더에서만 돕니다");
      if (j.projectId != null) await jobs.assertProjectCwd(user, j.projectId);
      const cwd = j.projectId != null ? plan.projectFolderCwd(j.projectId) : plan.appFolderCwd(j.appId);
      let resumeConv: string | null = null;
      if (j.resumeJobId != null) {
        //  #5101 이을 대화가 남았나 — 접수 전 판정(resumeTarget)과 같은 함수로 한 번 더 본다. API 키 작업의 대화는 게이트웨이가 보관한 기록뿐이다
        //   (빈 설정 폴더는 끝나면 지워진다) — 없으면 띄워 봐야 «대화 없음» 으로 끝난다. 형식 재시도는 이 409 를 받아 «원문 붙여 실패» 로 끝낸다(syncRun).
        const t = await resumeTargetOf(j.resumeJobId);
        if (!t?.resumable || !t.conversation) throw new HttpError(409, `이어받을 작업의 대화가 없습니다${t?.why ? ` — ${t.why}` : ""}`);
        resumeConv = t.conversation;
      }
      const ai = await import("./service.js");
      const row = await svc.enqueueAgentJob(ai.agentJobOfRun(j, { cwd, resumeConversation: resumeConv, timeoutSec: plan.timeoutSecOf(j.timeoutMin ?? undefined, p) }), p, jobs);
      //  빌린 계정이면 컨테이너가 뜨는 동안 토큰을 미리 받아 둔다 — 갱신할 때가 됐으면 20초쯤 걸린다. 못 받아도 여기서는 말하지 않는다(판이 뜰 때 다시 청한다).
      if (j.homeless && j.accountKind === "subscription" && j.accountMember) {
        const { logins, CLAUDE_NEED_MS } = await import("../ai-accounts/logins.js"); void logins.lease({ kind: "login", provider: "anthropic", id: j.accountMember }, CLAUDE_NEED_MS).catch(() => undefined);
      }
      return { id: row.id };
    },
    getJob: async (id) => (await import("../agent-jobs/store.js")).getAgentJob(id),
    resumeTarget: (id) => resumeTargetOf(id),
    cancelJob: async (id, user) => {
      const svc = await import("../agent-jobs/service.js");
      const jobs = await (await import("../agent-jobs/live.js")).liveAgentJobDeps();
      await svc.cancelAgentJobFor(id, user, jobs).catch((e) => { if (!(e instanceof HttpError && e.status === 404)) throw e; });
    },
    singleShot: async (key, i, signal) => (await import("./anthropic.js")).singleShot(key, i, signal),
    newProxyToken,
    //  #5082 앱 판 지시 — 부른 사람(주소)의 판에서 그 작업 이름의 지시 파일(apps/app-job-instructions) · 형식 재시도는 원래 작업 행에 실린 글.
    instructions: async (app, who, job) => (await import("../apps/app-job-instructions.js")).resolveJobInstructions(app, who, job),
    jobInstructions: async (jobId) => (await import("../agent-jobs/store.js")).agentJobAppInstructions(jobId),
    //  «라이블리 MCP 만»(ai.mcp_only) — 앱 판 지시와 같은 판에서 읽고 · 이어받기 · 형식 재시도는 원래 작업 행의 값.
    mcpOnly: async (app, who, job) => (await import("../apps/app-job-mcp-only.js")).resolveJobMcpOnly(app, who, job),
    jobMcpOnly: async (jobId) => (await import("../agent-jobs/store.js")).agentJobMcpOnly(jobId),
    //  작업별 라이블리 도구 허용 목록(ai.tools) — 같은 판에서 읽고 · 이어받기는 겹치는 것만 · 형식 재시도는 원래 작업 행의 목록.
    toolAllowlist: async (app, who, job) => (await import("../apps/app-job-tools.js")).resolveJobTools(app, who, job),
    jobToolAllowlist: async (jobId) => (await import("../agent-jobs/store.js")).agentJobToolAllowlist(jobId),
    //  생각 깊이(effort) — 이어받기(안 주면) · 형식 재시도는 원래 작업 행의 값(판이 하네스에 실은 그 값).
    jobEffort: async (jobId) => (await import("../agent-jobs/store.js")).agentJobEffort(jobId),
    //  #6667 등록 에이전트에게 맡기는 일 — 대화 실행 코어가 돈다(agent-handle).
    agentWork: {
      start: async (w) => {
        const [{ agentRuntime }, { CONTRACT_VERSION }, { currentWorkspaceId }] = await Promise.all([import("../agent-runtime/live.js"), import("../agent-runtime/contract.js"), import("../agent-runtime/ports.js")]);
        return (await agentRuntime()).startWork({ v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), ...w });
      },
      look: async (runId) => (await import("../agent-runtime/work.js")).lookAtWork(runId),
      again: async (runId, o) => (await import("../agent-runtime/work.js")).askAgain(runId, o),
      stop: async (runId) => { await (await (await import("../agent-runtime/live.js")).agentRuntime()).stopWork(`r${runId}`); },
      steps: async (runId) => (await import("../agent-runtime/work.js")).stepsOfWork(runId, STEPS_MAX),
    },
    //  #5827 1단계 — 실행에 박힌 에이전트 · 그 책임자(칸이 아직 없으면 null — 롤 창).
    //   박힌 에이전트 읽기는 실패하면 던진다(이어받기를 막는 판정이라 못 읽은 채 열지 않는다) — 칸이 없는 롤 창은 to_jsonb 가 null 을 준다.
    runRecordAgent: async (runId) => {
      const { itemsPool } = await import("../db/client.js");
      const r = (await itemsPool.query(`SELECT to_jsonb(r)->>'record_agent' AS a FROM org_app_ai_run r WHERE r.id = $1`, [runId])).rows[0] as { a?: string | null } | undefined;
      return r?.a || null;
    },
    runAgentSponsor: async (runId) => {
      try {
        const { itemsPool } = await import("../db/client.js");
        const r = (await itemsPool.query(
          `SELECT a.sponsor_member AS s FROM org_app_ai_run r JOIN agent a ON a.key = to_jsonb(r)->>'record_agent' WHERE r.id = $1`, [runId])).rows[0] as { s?: string | null } | undefined;
        //  #5827 2단계 — 비공개 채널 · DM 에서 다리가 넘긴 실행은 그 자리의 대화(스레드 앞 글)가 지시에 실린다. 책임자가 그 자리에 없을 수 있어
        //   원문은 요청자 · 관리자만 본다(격리 리뷰 2단계 R1 F15). 표가 아직 없으면(롤 창) 비공개 실행도 없다.
        const priv = (await itemsPool.query(`SELECT 1 FROM org_bridge_agent_run WHERE run_id = $1 AND private`, [runId]).catch(() => ({ rows: [] }))).rows[0];
        return priv ? null : (r?.s || null);
      } catch { return null; }
    },
    //  작업 행의 도구 호출 단계 — 작업 실행 하나 보기가 싣는다.
    jobSteps: async (jobId) => (await import("../agent-jobs/store.js")).agentJobSteps(jobId),
    inflight,
    rate,
    tenant: appSqlTenantId,
    later: (fn, ms) => {
      const t = currentTenant();
      const run = (): void => {
        //  동기로 던져도 uncaught 가 되지 않게 then 안에서 부른다(격리 리뷰 nit).
        void Promise.resolve().then(() => (t ? withTenant(t, fn) : fn()))
          .catch((e) => logger.warn({ err: (e as Error)?.message ?? String(e) }, "[ai-run] 뒤로 미룬 일 실패(정비가 다시 본다)"));
      };
      if (ms <= 0) setImmediate(run); else setTimeout(run, ms).unref?.();
    },
    now: () => Date.now(),
    sessionTie: async (sid, member) => {
      const { sessionCanEnter, sessionOwnerOf } = await import("../apps/session-apps.js");
      const { getSessionState } = await import("../sessions/session-state.js");
      const { normalizeSessionKind } = await import("../sessions/session-kind.js");
      const st = await getSessionState(sid).catch(() => undefined);
      //  주인은 다리(requireSessionParticipant → sessionOwnerOf)와 같은 근거로 — 상태 행이 없고 tmux 에만 주인이 있는 세션에서 둘이 어긋나지 않게(재검토 nit).
      const owner = String(st?.owner ?? "").trim() || (await sessionOwnerOf(sid).catch(() => null));
      if (!owner) return { owner: null, participant: false, human: false };
      return { owner, participant: owner === member || (await sessionCanEnter(sid, member).catch(() => false)), human: normalizeSessionKind(st?.kind) === "human" };
    },
    attachedSessions: async (appId, member) => {
      const { sessionsWithApp, sessionCanEnter, sessionOwnerOf } = await import("../apps/session-apps.js");
      const { getSessionLabel } = await import("../terminal/tmux-exec.js");
      const out: Array<{ session_id: string; title: string; owner_is_you: boolean }> = [];
      for (const sid of (await sessionsWithApp(appId)).slice(0, 50)) {
        const owner = await sessionOwnerOf(sid).catch(() => null);
        if (owner !== member && !(await sessionCanEnter(sid, member).catch(() => false))) continue;
        out.push({ session_id: sid, title: await getSessionLabel(sid).catch(() => ""), owner_is_you: owner === member });
      }
      return out;
    },
    subscriptionLoggedIn: async (member) => loginCache().get(member, async () => {
      const { aiLoginCheck } = await import("../terminal/profiles.js");
      const { getMember } = await import("../org/store/members.js");
      const m = await getMember(member);
      if (!m || m.state !== "active") return false;
      const r = await aiLoginCheck({ userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] } as LivelyUser, "claude");
      return r.loggedIn;
    }),
    isAdmin,
    isJobToken: async (prefix) => (await import("../agent-jobs/store.js")).isAgentJobToken(prefix),
    memberFacts: memberFactsOf,
    //  #1639 — 앞단 서명 신원(사람의 브라우저 요청)에는 행이 없다. 도구 부르기 · 백그라운드 작업의 돌기 신원은 시작할 때 잰 표시를 읽는다.
    appServerUnattended: async (user) => {
      if (user.appCallId != null) return (await import("../apps/app-server-call-store.js")).appCallUnattended(user.appCallId);
      if (user.appJobId != null) return (await import("../apps/app-jobs-store.js")).appJobUnattended(user.appJobId);
      return false;
    },
    //  #1782 — 사람이 시키지 않은 작업(슬랙 다리의 run_as)은 백그라운드 작업 행에만 표시가 있다(도구 부르기 신원은 사람이 부른 것이다).
    appServerAutomation: async (user) => {
      if (user.appJobId != null) return (await import("../apps/app-jobs-store.js")).appJobAutomation(user.appJobId);
      return false;
    },
    //  #1644 — 작업 컨테이너 실행을 띄우기 전, 그 사람의 동의가 앱의 지금 선언 전체를 덮나(판은 부른 주소의 판 · 아니면 그 사람이 보는 판).
    //   판정을 읽지 못하면 종전대로 접수한다(null) — 안내를 위한 판정이고, 권한의 경계는 작업 토큰(그 사람 ∩ 동의)이 그대로 지킨다.
    consentGap: async (user, appId, member) => (await import("../apps/app-consent-gap.js")).launchConsentGap(user, appId, member).catch((e: unknown) => {
      logger.warn({ app: appId, member, err: (e as Error)?.message ?? String(e) }, "[ai-run] 동의 덮음 판정을 읽지 못했다 — 종전대로 접수한다(#1644)");
      return null;
    }),
  };
  return cached;
}

/** #1639 이 호출이 사람이 보지 않는 자리에서 왔나(service.callerUnattended) — 앱 도구 · 백그라운드 작업의 시작이 재서 그 행에 남긴다. */
export async function appCallerUnattended(c: { member: string; tokenHashPrefix?: string | undefined; session?: string | undefined }): Promise<boolean> {
  return callerUnattended(c, await liveAiRunDeps());
}

/**
 * #5101 이어받을 작업(앞 실행의 작업 행)의 사실 — 작업 폴더 · 모델 · 이을 대화가 남았나. 작업 행이 없으면(보존 정리로 지워짐) null.
 *  API 키 작업은 게이트웨이가 보관한 대화 기록이 그 작업의 대화 id 와 맞아야 잇는다(빈 설정 폴더는 끝나면 지워진다 — agent-jobs/plan.TRANSCRIPT_GZ_MAX).
 *  구독 작업은 대화 파일이 그 사람(시트)의 홈에 남는다 — 대화 id 만 본다. 단 #5082 도커 실행면은 그 계정의 projects/ 를 작업마다 덮어 대화가 홈에
 *  남지 않으니 API 키 작업과 같이 본다(agent-jobs/service.bundledTranscript · surface.subscriptionTranscripts).
 *  o.subscriptionTranscripts — 시험이 실행면 대신 준다(없으면 이 배포의 실행면).
 */
export async function resumeTargetOf(jobId: number, o: { subscriptionTranscripts?: boolean } = {}): Promise<ResumeTarget | null> {
  const store = await import("../agent-jobs/store.js");
  const j = await store.getAgentJob(jobId);
  if (!j) return null;
  const { bundledTranscript } = await import("../agent-jobs/service.js");
  const subscriptionTranscripts = o.subscriptionTranscripts ?? (j.account_kind === "subscription" && (await (await import("../agent-jobs/surface.js")).jobSurface()).subscriptionTranscripts);
  const bundled = bundledTranscript(j.account_kind, { subscriptionTranscripts }, j.homeless === true);
  const base = { projectId: j.project_id, model: j.model, conversation: j.conversation_id, bundled, lent: j.homeless === true && j.account_kind === "subscription" };
  if (!j.conversation_id) return { ...base, resumable: false, why: "그 작업에 대화가 남지 않았습니다 — 하네스가 대화를 시작하기 전에 끝났습니다" };
  if (bundled && (await store.agentJobTranscriptConv(j.id)) !== j.conversation_id) {
    return { ...base, resumable: false, why: "작업의 대화 기록이 없습니다 — 게이트웨이는 끝난 뒤 transcript_keep_days 동안만 두고, 이 기능 전에 끝난 작업 · 기록이 상한을 넘은 작업은 남지 않습니다" };
  }
  return { ...base, resumable: true, why: null };
}

/**
 * #5081 구성원의 사실 — 이 워크스페이스의 활성 사람 구성원인가 · 기본 권한 밖의 권한이 있나(plan.seatElevated). 앱 서버 id(`app-server:…`)처럼
 *  구성원 표에 없는 이름은 «아님». 공용 시트의 시트 계정과 보낸 사람(앱 서버가 실은 사람 신원이면 그 사람)을 같은 자로 본다 — agent-jobs/live 의
 *  배차 직전 · 감시 재판정도 이것을 쓴다.
 */
export async function memberFactsOf(member: string): Promise<{ active: boolean; elevated: boolean }> {
  const { getMember } = await import("../org/store/members.js");
  const { workspaceAccessAllowed } = await import("../org/tenancy/gate.js");
  const { seatElevated } = await import("./plan.js");
  const m = member ? await getMember(member) : null;
  if (!m || m.state !== "active" || m.kind !== "human" || !(await workspaceAccessAllowed(m.id))) return { active: false, elevated: false };
  return { active: true, elevated: seatElevated(Array.isArray(m.scopes) ? m.scopes : []) };
}

/**
 * #5081 구성원이 비활성 · 삭제되면 그 계정의 공용 시트 지정(관리자 승인 · 본인 동의)을 지운다 — 앱 동의(org_app_grant)를 거두는 것과 같은 까닭
 *  (apps/member-deactivation 머리말): 남겨 두면 다시 활성화되거나 같은 id 로 다시 만들어질 때 두 동의가 되살아난다(동의한 적 없는 사람에게도).
 *  지운 줄이 있으면 감사(op app_ai_service_seat · 쓰기와 같은 트랜잭션)에 남기고 true, 없으면 쓰지 않고 false.
 */
export async function dropServiceSeatOf(member: string): Promise<boolean> {
  const store = await import("./store.js");
  const { audit } = await import("../org/store/audit.js");
  return store.updateAiAccountRow(async (cur, c) => {
    const s = parseAccountSettings(cur);
    const before = s.service_seats?.[member];
    if (!before) return { next: null, out: false };
    const seats = { ...s.service_seats };
    delete seats[member];
    if (Object.keys(seats).length) s.service_seats = seats; else delete s.service_seats;
    await audit("org_runtime_config", "1", "app_ai_service_seat", { member, seat: before }, { member, seat: null }, undefined, "member-deactivation", c);
    return { next: s, out: true };
  });
}

/** 로그인 판정은 비싸다(원격 실행 2번) — 60초 기억(설계 §12 ④ «짧게 기억»). 모름(null)도 기억한다. */
class LoginCache {
  private m = new Map<string, { at: number; v: boolean | null }>();
  constructor(private ttlMs: number) {}
  async get(key: string, load: () => Promise<boolean | null>): Promise<boolean | null> {
    const hit = this.m.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.v;
    let v: boolean | null = null;
    try { v = await load(); } catch { v = null; }
    this.m.set(key, { at: Date.now(), v });
    return v;
  }
}
const loginCache = perTenantState(() => new LoginCache(60_000));   // 구성원 id 는 워크스페이스마다 겹친다
