// 대화 · 실행의 살아 있는 의존(#6667) — DB · 작업 컨테이너 · 계정 자격 · 구성원 표를 코어에 잇는다. 코어(runtime.ts · account.ts)는 이 묶음을 모른다.
import { itemsPool, one, type Db } from "../db/client.js";
import { logger } from "../log.js";
import { effectiveScopes } from "../auth/permissions.js";
import { createAccounts, type AgentAccounts } from "./account.js";
import { jobExecutor } from "./job-executor.js";
import { currentWorkspaceId, messengerFor, policyPort } from "./ports.js";
import { leaving, nextPlace } from "./run-place.js";
import { createRuntime, type Runtime } from "./runtime.js";

/** 지금 워크스페이스 문맥을 이어 뒤에서 돈다. 던지면 적어 두고, 정비가 다시 본다. */
export async function later(fn: () => Promise<unknown>, ms: number): Promise<void> {
  const { currentTenant, withTenant } = await import("../org/tenant-context.js");
  const t = currentTenant();
  const run = (): void => { void Promise.resolve().then(() => (t ? withTenant(t, fn) : fn())).catch((e) => logger.warn({ err: (e as Error)?.message ?? String(e) }, "[agent-runtime] 뒤로 미룬 일 실패 — 정비가 다시 본다")); };
  if (ms <= 0) setImmediate(run); else setTimeout(run, ms).unref?.();
}

/** 그 에이전트의 책임자이거나 관리자인가. 에이전트가 없으면 null. */
async function manages(db: Db, memberId: string, agentKey: string | null): Promise<boolean | null> {
  const { getMember } = await import("../org/store/members.js");
  const a = agentKey ? await one(db, `SELECT sponsor_member FROM agent WHERE key=$1`, [agentKey]) : null;
  if (agentKey && !a) return null;
  if (a?.sponsor_member === memberId) return true;
  const m = await getMember(memberId);
  return !!m && m.state === "active" && m.kind === "human" && effectiveScopes(m).includes("admin");
}

/** 로그인 확인은 비싸다(그 사람의 세션 자리에서 파일을 읽는다) — 60초 기억한다. 못 읽은 것은 기억하지 않는다. */
const LOGIN_TTL_MS = 60_000;
const logins = new Map<string, { at: number; v: boolean }>();
async function loggedIn(memberId: string, provider: "anthropic" | "openai"): Promise<boolean> {
  const harness = provider === "openai" ? "codex" : "claude";
  if ((await import("../ai-runs/plan.js")).linkedSource(memberId)) {
    return !!await (await import("./shared-subscriptions.js")).linkedLease(memberId, harness);
  }
  const k = `${currentWorkspaceId()}|${provider}|${memberId}`, hit = logins.get(k);
  if (hit && Date.now() - hit.at < LOGIN_TTL_MS) return hit.v;
  const v = await (await import("../node/sandbox-credentials.js")).sandboxCredPresent({ requester: memberId, harness: provider === "openai" ? "codex" : "claude" });
  logins.set(k, { at: Date.now(), v });
  return v;
}

let accountsOnce: Promise<AgentAccounts> | null = null;
export function agentAccounts(): Promise<AgentAccounts> {
  return (accountsOnce ??= (async () => {
    const [ai, plan, aiStore, jobsLive, members] = await Promise.all([
      import("../ai-runs/live.js"), import("../ai-runs/plan.js"), import("../ai-runs/store.js"), import("../agent-jobs/live.js"), import("../org/store/members.js")]);
    const { AGENT_RECORD_APP_ID } = await import("../v6/record/enabled.js");
    const settings = async (): Promise<ReturnType<typeof plan.parseAccountSettings>> => plan.parseAccountSettings(await aiStore.aiAccountRow());
    const shared = async (): Promise<string[]> => ((await settings()).shared_subscriptions ?? []).map((x) => x.id);
    //  공용 구독은 관리자가 화면에서 등록한 것이 곧 승인이다 — 목록에 있으면 켜진 것이다. 구성원의 구독은 관리자 승인 · 본인 동의 · 기본 권한을 본다.
    const seatOn = async (m: string): Promise<boolean> => plan.linkedSource(m)
      ? !!await (await import("./shared-subscriptions.js")).linkedOwner(m, plan.linkedSource(m)!)
      : plan.isSharedSubscriptionId(m) ? (await shared()).includes(m)
      : plan.seatShared({ consented: plan.serviceSeatConsented(await settings(), m), ...(await ai.memberFactsOf(m)) });
    return createAccounts({
      surface: async () => { const j = await jobsLive.liveAgentJobDeps(); return j.homeless !== false && (await j.available()); },
      workspaceKey: async () => {
        if (!(await ai.workspaceApiKey())) return { has: false, since: null };
        const { getMemberSecretPublic, GATEWAY_OWNER } = await import("../org/credentials/member-secret-store.js");
        const s = await getMemberSecretPublic(GATEWAY_OWNER, ai.ANTHROPIC_KEY_KIND, "");
        return { has: true, since: s?.updated_at ? +new Date(s.updated_at) : null };
      },
      dailyLimitUntil: async () => {
        const p = await (await ai.liveAiRunDeps()).policy();
        if (!plan.overDailyBudget(await aiStore.tokensUsedTodayByApp(AGENT_RECORD_APP_ID), p.daily_tokens_per_app)) return null;
        const d = new Date();
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      },
      activeHuman: async (m) => (await ai.memberFactsOf(m)).active,
      seatOn,
      seats: async () => { const out: string[] = []; for (const m of Object.keys((await settings()).service_seats ?? {})) if (await seatOn(m)) out.push(m); return out; },
      shared, loggedIn,
      dropLinks: async (m, actor) => (await import("./shared-subscriptions.js")).dropLinkedOwner(m, actor),
      sharedEligible: async (key, id) => {
        const a = await one(itemsPool, `SELECT run_setup FROM agent WHERE key=$1`, [key]);
        const { node, model } = (await import("../v6/record/run-setup.js")).runChoiceOf(a?.run_setup);
        const source = plan.linkedSource(id);
        if (model && model.startsWith("gpt-") !== (source === "codex")) return false;
        if (!node || !source) return true;
        const owner = await (await import("./shared-subscriptions.js")).linkedOwner(id, source);
        return !!owner && owner === (await (await import("../node/store.js")).getNode(node))?.owner_member;
      },
      manages: (m, k) => manages(itemsPool, m, k),
      defaultAgent: async () => (await defaultAgentKey()),
      nameOf: async (id) => { const m = await members.getMember(id); return m ? String((m.use_nickname && m.nickname) || m.display_name || m.id) : id; },
      audit: async (c, key, op, before, after, actor) => {
        const { audit } = await import("../org/store/audit.js");
        await audit("agent_account", key, op, before, after, actor, "agent-runtime", c as never);
      },
      //  허락이 거둬졌다 — 감시(30초)를 기다리지 않고 도는 작업을 곧바로 다시 본다.
      recheck: () => { void later(async () => { const [{ sweepAgentJobs }, { liveAgentJobDeps }] = await Promise.all([import("../agent-jobs/service.js"), import("../agent-jobs/live.js")]); await sweepAgentJobs(await liveAgentJobDeps()); }, 0); },
      now: () => Date.now(),
    });
  })().catch((e) => { accountsOnce = null; throw e; }));
}

/** 워크스페이스의 기본 에이전트 — 신원 모듈이 정한다(connect.ts 가 꽂는다). 꽂기 전에는 없다. */
let defaultAgent: (() => Promise<string | null>) | null = null;
export function connectDefaultAgent(fn: (() => Promise<string | null>) | null): void { defaultAgent = fn; }
export const defaultAgentKey = async (): Promise<string | null> => (defaultAgent ? defaultAgent() : null);

let runtimeOnce: Promise<Runtime> | null = null;
/** 게이트웨이가 꺼질 때(index.ts 의 SIGTERM) — 하던 띄우기 · 보내기를 마치고 차지를 놓는다. 그쪽이 1.5초 뒤에 무조건 끝내므로 그 안에 돌아온다. 쓴 적이 없으면 곧바로 끝난다. */
export async function stopAgentRuntime(ms = 1_200): Promise<void> {
  await (await runtimeOnce?.catch(() => null))?.close(ms);
}
export function agentRuntime(): Promise<Runtime> {
  return (runtimeOnce ??= (async () => {
    const [accounts, jobsLive, jobStore, cred, { AGENT_RECORD_APP_ID }] = await Promise.all([
      agentAccounts(), import("../agent-jobs/live.js"), import("../agent-jobs/store.js"), import("../node/sandbox-credentials.js"), import("../v6/record/enabled.js")]);
    return createRuntime({
      policy: policyPort, messenger: messengerFor,
      executor: jobExecutor({
        jobs: () => jobsLive.liveAgentJobDeps(), jobOfSegment: jobStore.agentJobOfSegment, appId: AGENT_RECORD_APP_ID,
        nodeCheck: async (id, o) => {
          const why = await jobsLive.nodeRefusalNow(id, o);
          if (why) return { why, transient: false };
          const [{ getNode }, { nodeOnline }] = await Promise.all([import("../node/store.js"), import("../node/registry.js")]);
          if (nodeOnline(id)) return null;
          //  마지막으로 본 때는 1분 간격으로 적는다. 방금 다시 뜬 게이트웨이는 노드가 다시 붙을 틈을 준다.
          //  쓰지 않아 꺼 둔 게스트면 켠다(#6707 — 몇 초에서 1분).
          const n = await getNode(id);
          if (n && await (await import("../node/guest.js")).wakeGuest(n)) return null;
          const long = process.uptime() > 90 && !!n?.last_seen && Date.now() - new Date(n.last_seen).getTime() > 150_000;
          return { why: `이 에이전트가 도는 컴퓨터(${n?.name || id})가 꺼져 있거나 연결이 끊겼어요. 켜진 뒤 다시 맡겨 주세요.`, transient: true, ...(long ? { long } : {}) };
        },
        leaseState: async (m, harness) => {
          if ((await import("../ai-runs/plan.js")).linkedSource(m)) {
            return await (await import("./shared-subscriptions.js")).linkedLease(m, harness) ? "ready" : "none";
          }
          return (await cred.sandboxLeaseFor({ requester: m, harness })) ? "ready" : harness === "claude" && (await cred.sessionLeasePending(m)) ? "pending" : "none";
        },
      }),
      account: (q) => accounts.judge(q),
      isManager: async (db, m, k) => (await manages(db, m, k)) === true,
      later: (fn, ms) => { void later(fn, ms); }, now: () => Date.now(),
      places: { next: nextPlace, leaving, strand: async (x) => (await import("./execution-watch.js")).runs.strand(x) },
    });
  })().catch((e) => { runtimeOnce = null; throw e; }));
}
