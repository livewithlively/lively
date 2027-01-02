// 대화 · 실행의 살아 있는 의존(#6667) — DB · 작업 컨테이너 · 계정 자격 · 구성원 표를 코어에 잇는다. 코어(runtime.ts · account.ts)는 이 묶음을 모른다.
import { itemsPool, one, type Db } from "../db/client.js";
import { logger } from "../log.js";
import { effectiveScopes } from "../auth/permissions.js";
import { providerOf } from "../ai-accounts/choose.js";
import { createAccounts, type AccountDeps, type AgentAccounts } from "./account.js";
import { jobExecutor } from "./job-executor.js";
import { messengerFor, policyPort } from "./ports.js";
import { leaving, nextPlace } from "./run-place.js";
import { createRuntime, type Runtime } from "./runtime.js";

/** 지금 워크스페이스 문맥을 이어 뒤에서 돈다. 던지면 적어 두고, 정비가 다시 본다. */
export async function later(fn: () => Promise<unknown>, ms: number, signal?: AbortSignal): Promise<void> {
  const { currentTenant, withTenant } = await import("../org/tenant-context.js");
  if (signal?.aborted) return;
  const t = currentTenant();
  const run = (): void => { void Promise.resolve().then(() => (t ? withTenant(t, fn) : fn())).catch((e) => logger.warn({ err: (e as Error)?.message ?? String(e) }, "[agent-runtime] 뒤로 미룬 일 실패 — 정비가 다시 본다")); };
  if (ms <= 0) setImmediate(run);
  else {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    signal?.addEventListener("abort", () => clearTimeout(timer), { once:true });
  }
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

/** 적용한 모델로 제공사를 정한다. 명시적으로 웍스에서 돌리는 업무(node=null)에 기본 컴퓨터의 주인을 적용하지 않는다. */
export const accountLocation: AccountDeps["runsOn"] = async (key, target) => {
  const a = key && !target ? await one(itemsPool, `SELECT run_setup FROM agent WHERE key=$1`, [key]) : null;
  const { node, model } = target ?? (await import("../v6/record/run-setup.js")).runChoiceOf(a?.run_setup);
  const provider = providerOf(model);
  if (!node || target?.builtin === false) return { provider, modelUnset: model === null, place: null };
  const owner = (await (await import("../node/store.js")).getNode(node))?.owner_member ?? null;
  const ownerIsAdmin = !!owner && await (await import("../ai-accounts/live.js")).isAdmin(owner);
  return { provider, modelUnset: model === null, place: { owner, ownerIsAdmin } };
};

let accountsOnce: Promise<AgentAccounts> | null = null;
export function agentAccounts(): Promise<AgentAccounts> {
  return (accountsOnce ??= (async () => {
    const [ai, plan, aiStore, jobsLive, acc, { logins }] = await Promise.all([
      import("../ai-runs/live.js"), import("../ai-runs/plan.js"), import("../ai-runs/store.js"), import("../agent-jobs/live.js"), import("../ai-accounts/live.js"), import("../ai-accounts/logins.js")]);
    const { AGENT_RECORD_APP_ID } = await import("../v6/record/enabled.js");
    return createAccounts({
      picker: acc.livePicker({
        dailyLimitUntil: async () => {
          const p = await (await ai.liveAiRunDeps()).policy();
          if (!plan.overDailyBudget(await aiStore.tokensUsedTodayByApp(AGENT_RECORD_APP_ID), p.daily_tokens_per_app)) return null;
          const d = new Date();
          return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
        },
      }),
      surface: async (remote) => {
        const j = await jobsLive.liveAgentJobDeps();
        return j.homeless !== false && ((remote && j.autoDocker === true) || await j.available());
      },
      runsOn: accountLocation,
      activeHuman: acc.activeHuman, isAdmin: acc.isAdmin, ownerOf: acc.ownerOf, loggedIn: (a) => logins.loggedIn(a), refOf: (a) => logins.refOf(a),
      manages: (m, k) => manages(itemsPool, m, k),
      defaultAgent: async () => (await defaultAgentKey()),
      audit: async (c, key, op, before, after, actor) => {
        const { audit } = await import("../org/store/audit.js");
        await audit("agent_account", key, op, before, after, actor, "agent-runtime", c as never);
      },
      recheck: recheckJobs,
      now: () => Date.now(),
    });
  })().catch((e) => { accountsOnce = null; throw e; }));
}
/** 할당 · 승격이 풀렸다 — 감시(30초)를 기다리지 않고 도는 작업을 곧바로 다시 본다. */
export function recheckJobs(): void {
  void later(async () => { const [{ sweepAgentJobs }, { liveAgentJobDeps }] = await Promise.all([import("../agent-jobs/service.js"), import("../agent-jobs/live.js")]); await sweepAgentJobs(await liveAgentJobDeps()); }, 0);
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
    const [accounts, jobsLive, jobStore, { logins, CLAUDE_NEED_MS }, { AGENT_RECORD_APP_ID }] = await Promise.all([
      agentAccounts(), import("../agent-jobs/live.js"), import("../agent-jobs/store.js"), import("../ai-accounts/logins.js"), import("../v6/record/enabled.js")]);
    return createRuntime({
      policy: policyPort, messenger: messengerFor,
      executor: jobExecutor({
        jobs: () => jobsLive.liveAgentJobDeps(), jobOfSegment: jobStore.agentJobOfSegment, appId: AGENT_RECORD_APP_ID,
        nodeSeat: async (id, sponsor) => (await import("../node/guest.js")).jobSeatOf(await (await import("../node/store.js")).listNodes(), id, sponsor),
        nodeCheck: async (id, o) => {
          const why = await jobsLive.nodeRefusalNow(id, { sponsor: o.sponsor, account: await (await import("../ai-accounts/live.js")).placedAccount(o.account) });
          if (why) return { why, transient: false };
          const [{ getNode }, { nodeOnline }, { guestOf, guestStarting, guestWakeable }] = await Promise.all([import("../node/store.js"), import("../node/registry.js"), import("../node/guest.js")]);
          if (nodeOnline(id)) return null;
          //  #6707 — 쉬는 격리 실행은 띄울 때 켠다. 앱이 꺼져 있으면 켤 수 없다.
          const n = await getNode(id), g = guestOf(n?.guest);
          if (guestWakeable(g) || guestStarting(g)) return null;
          //  마지막으로 본 때는 1분 간격으로 적는다. 방금 다시 뜬 게이트웨이는 노드가 다시 붙을 틈을 준다.
          const long = process.uptime() > 90 && !!n?.last_seen && Date.now() - new Date(n.last_seen).getTime() > 150_000;
          return { why: g ? `이 에이전트가 도는 컴퓨터(${n?.name || id})의 라이블리 앱이 꺼져 있어요. 앱을 켠 뒤 다시 맡겨 주세요.` : `이 에이전트가 도는 컴퓨터(${n?.name || id})가 꺼져 있거나 연결이 끊겼어요. 켜진 뒤 다시 맡겨 주세요.`, transient: true, ...(long ? { long } : {}) };
        },
        leaseState: async (id, provider) => (await logins.lease({ kind: "login", provider, id }, CLAUDE_NEED_MS)).state,
      }),
      account: (q) => accounts.judge(q),
      isManager: async (db, m, k) => (await manages(db, m, k)) === true,
      stopped: (x) => void later(async () => {
        const a = await one(itemsPool, `SELECT name, sponsor_member FROM agent WHERE key=$1`, [x.agentKey]);
        if (a) await (await import("../ai-accounts/stopped.js")).tellStopped({ ...x, of: { kind: "agent", key: x.agentKey, name: String(a.name) }, sponsor: String(a.sponsor_member) });
      }, 0),
      later, now: () => Date.now(),
      places: { next: nextPlace, leaving, strand: async (x) => (await import("./execution-watch.js")).runs.strand(x) },
    });
  })().catch((e) => { runtimeOnce = null; throw e; }));
}
