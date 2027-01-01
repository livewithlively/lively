// 작업 컨테이너 — 살아 있는 의존(DB · 브로커 · 토큰 · 판정)을 service.ts 에 잇는다 (#4490 앱 v2-11).
//  service.ts 는 이 묶음을 받아서만 움직인다 — 시험은 가짜 묶음으로 같은 흐름을 잰다.
//
//  ⚠ 앱 작업의 «앱 토큰으로만» 은 작업 AI 의 라이블리 **도구 배선**을 그 앱 동의로 좁히는 것이지 운영체제 경계가 아니다. 작업은 실행 계정
//   멤버의 uid·홈으로 돈다(구독 로그인이 거기 있다) — 같은 uid 라 홈의 키트 토큰·git 자격을 읽을 수 있고, 판이 물려준 env 도 같다.
//   그래서 앱 동의의 뜻은 «그 앱 화면에서 내가 보낸 지시를 나로서 실행» 이다(상민 2026-10-16 결정 ③ «본인 세션과 같은 신뢰» · 동의 창의
//   «에이전트 작업» 줄). 받는 길은 service.assertMaySubmit 이 좁힌다(앱 서버 · 앱 토큰 직접 · 작업 AI 자신은 거절).
//  #5082 박스 위 실행면(셀프호스트)도 같은 한계 위에 하나가 더 있다 — 판이 그 구성원 OS 계정으로 박스 위에서 돌아, 그 계정이 읽을 수 있는
//   공유 자리(다른 프로젝트 · 다른 앱 폴더 — lively-shared 그룹)가 다 보인다. 앱 폴더만 보이게 하는 것은 도커 실행면(2단계)의 몫이다.
//  #4891 홈 없는 작업(앱 서버가 보낸 API 키 에이전트 작업)은 다르다: 그 사람의 홈 · OS 계정을 붙이지 않고(launch.ts — 전용 계정 · 빈 홈),
//   작업 AI 의 토큰도 앱 서버 급 주체다(plan.jobAppTokenOpts — 능력 API · /mcp 에서만 · 무조건 통과 도구 없음). 그 AI 를 부린 것은 앱 서버
//   코드라, 사람 이름으로 세션을 열거나(홈이 붙는다) 파일 · 계정 길을 쓰는 것을 토큰 층에서도 막는다(격리 리뷰 — 마운트 층만으로는 모자랐다).
//  #5081 공용 시트 작업은 또 다르다: 자리는 시트 계정의 홈(Claude 로그인이 거기 있다 — 상민 2026-10-28), 작업 AI 의 토큰은 **보낸 사람** ∩ 앱 동의
//   (앱 서버 급 — plan.jobIdentityMember · jobAppTokenOpts). 시트 홈에 키트(라이블리 토큰 · 훅)와 git 자격을 새로 심지 않는다(launch.ts) — 그 홈은
//   구성원 누구의 지시든 닿는 자리다. 시트 계정이 사람 세션을 열어 둔 적이 있으면 그 홈엔 이미 시트의 토큰이 있다 — 그래서 시트는 기본 권한
//   (items · context · memory)만 가진 전용 계정이어야 한다(ai-runs/plan.seatShared).
//  #1639 앱 서버가 보낸 본인 구독 작업: 자리는 물은 사람 본인의 홈(로그인이 거기 있다), 작업 AI 의 토큰은 그 사람 ∩ 앱 동의 · 앱 서버 급이다 — 그 AI 를 부린 것은 앱
//   서버 코드다. 키트 · git 자격을 새로 심지 않는다(launch.ts · launch-host.ts). 첫 줄의 한계는 여기도 같다 — 내장 도구가 열린 작업의 AI 는 그 사람의 Claude 로그인 ·
//   (도커 실행면이 아니면) 홈에 닿는다. 공용 시트의 «기본 권한뿐» 조건도 없다. 앱 화면에서 보낸 구독 실행과 같은 신뢰이고, 근거는 실행 계정에 구독을 거는 것이 그 사람
//   본인이라는 것이다(ai-runs/plan.accountSetRefusal). 내장 도구를 끄는 ai.mcp_only 는 앱이 고르는 칸이라 사람 쪽 보호가 아니다.
import crypto from "node:crypto";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { LivelyUser } from "../context.js";
import { MCP_TOKEN_SLACK_SEC, assertSharedSeatJob, type AgentJobDeps } from "./service.js";
import { LOGIN_UNAVAILABLE, appServerOwnJobRefusal, isWorkSession, jobAppTokenOpts, jobIdentityMember, jobSeatMember } from "./plan.js";
import type { AgentJobRow } from "./store.js";

/** 이 작업이 공용 시트로 도는 작업인가(#5081) — 구독 작업만 표시를 읽는다(API 키 작업은 그 표시가 생기지 않는다). */
async function sharedSeatJob(job: Pick<AgentJobRow, "id" | "account_kind">): Promise<boolean> {
  if (job.account_kind !== "subscription") return false;
  return (await import("./store.js")).agentJobSharedSeat(job.id);
}

/** 이 작업이 앱 서버가 보낸 본인 구독 작업인가(#1639) — 구독 작업만 표시를 읽는다. */
async function appServerOwnJob(job: Pick<AgentJobRow, "id" | "account_kind">): Promise<boolean> {
  if (job.account_kind !== "subscription") return false;
  return (await import("./store.js")).agentJobAppServerOwn(job.id);
}

/**
 * #5081 공용 시트 작업을 아직 돌려도 되나 — 판정은 service.assertSharedSeatJob(시트 계정 · 보낸 사람의 사실 → plan.sharedSeatJobRefusal → 보낸 사람의
 *  앱 동의). 여기서는 그 사실의 출처(설정 칸 · 구성원 표 · 앱 판정)만 잇는다.
 */
async function assertSharedSeatJobAllowed(job: Pick<AgentJobRow, "app_id" | "account_member" | "account_kind" | "requester" | "project_id" | "cwd">): Promise<void> {
  const { memberFactsOf } = await import("../ai-runs/live.js");
  const { parseAccountSettings, serviceSeatConsented } = await import("../ai-runs/plan.js");
  const { aiAccountRow } = await import("../ai-runs/store.js");
  const { getMember } = await import("../org/store/members.js");
  return assertSharedSeatJob(job, {
    seatConsented: async (member) => serviceSeatConsented(parseAccountSettings(await aiAccountRow()), member),
    memberFacts: memberFactsOf,
    assertAppUsable: async (member, appId) => {
      const r = await getMember(member);
      await assertAppUsableFor({ userId: member, scopes: Array.isArray(r?.scopes) ? r!.scopes : [] } as LivelyUser, appId);
    },
  });
}

let cached: AgentJobDeps | null = null;
/**
 * 빌린 계정으로 도는 앱 작업을 아직 돌려도 되나(#6745) — 앱 폴더에서 도는 앱 작업이고, 보낸 사람이 활성 구성원으로 그 앱을 쓸 수 있고, 그 계정이 보낸 사람의 것이거나 아직 워크스페이스 계정인가.
 *  «안 된다» 는 HttpError 로 던진다 — 배차 직전이면 그 작업의 끝, 도는 중이면 감시가 멈춘다.
 */
async function assertLentJobAllowed(job: Pick<AgentJobRow, "app_id" | "account_member" | "requester" | "project_id" | "cwd">, lending = false): Promise<void> {
  const [{ memberFactsOf }, { livePicker }, { getMember }, { appFolderCwd }] = await Promise.all([import("../ai-runs/live.js"), import("../ai-accounts/live.js"), import("../org/store/members.js"), import("./plan.js")]);
  if (!job.app_id || !job.account_member || job.project_id != null || job.cwd !== appFolderCwd(job.app_id)) throw new HttpError(409, "빌린 AI 계정으로는 앱 폴더에서 도는 앱의 작업만 돕니다");
  if (!(await memberFactsOf(job.requester)).active) throw new HttpError(409, `보낸 사람(${job.requester})이 이 워크스페이스의 활성 구성원이 아닙니다`);
  const picker = livePicker({ dailyLimitUntil: async () => null }), a = { kind: "login", provider: "anthropic", id: job.account_member } as const, q = { asker: { kind: "person", memberId: job.requester }, agentKey: null, provider: "anthropic" } as const;
  if (!(await picker.entitled(a, q))) throw new HttpError(409, "이 작업에 쓰던 AI 계정이 워크스페이스 계정에서 빠져 작업을 멈췄습니다. 다시 실행해 주세요.");
  if (lending && !(await picker.lendable(a, q))) throw new HttpError(409, "이 작업에 쓰던 AI 계정이 다른 계정으로 바뀌어 작업을 멈췄습니다. 다시 실행해 주세요.");
  const r = await getMember(job.requester);
  await assertAppUsableFor({ userId: job.requester, scopes: Array.isArray(r?.scopes) ? r!.scopes : [] } as LivelyUser, job.app_id);
}

/**
 * 에이전트의 일과 앱의 AI 실행이 빌린 계정의 접근 토큰(#6745) — 띄울 때와 도는 중에 새 토큰을 줄 때 같은 판정을 지난다: 그 계정을 아직 써도 되나 · 그 컴퓨터로 보내도 되나.
 *  «안 된다»(써도 되는 계정이 아니다 · 로그인이 없다)는 HttpError 로 던진다. waitMs 안에 갱신이 끝나지 않았거나 잠깐 확인하지 못했으면 null — 갱신은 뒤에서 이어진다.
 */
async function leaseForJob(job: AgentJobRow, conversation: boolean, waitMs: number): Promise<{ provider: "anthropic" | "openai"; env: Record<string, string>; until: number | null } | null> {
  const [store, bridge, { logins, needMsOf }, { providerOfHarness }] = await Promise.all([import("./store.js"), import("../agent-runtime/job-bridge.js"), import("../ai-accounts/logins.js"), import("../ai-accounts/choose.js")]);
  const agent = await store.agentJobRecordAgent(job.id), node = await store.agentJobNode(job.id);
  if (conversation && (!agent || !job.homeless)) throw new HttpError(403, "이 계정은 에이전트의 작업에만 쓸 수 있습니다");
  try {
    if (agent) await bridge.assertAccountStillAllowed(job, agent, await (await import("../agent-runtime/live.js")).agentAccounts(), true);
    else await assertLentJobAllowed(job, true);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    logger.warn({ job: job.id, err: (e as Error)?.message }, "[agent-job] 빌린 계정을 아직 써도 되는지 확인하지 못했다 — 토큰을 주지 않고 조금 뒤 다시 본다");
    return null;
  }
  const why = node ? await (await nodeLaunchDeps()).refusal(job, node, agent ?? "") : null;
  if (why) throw new HttpError(403, why);
  const provider = providerOfHarness(job.harness), lease = await logins.lease({ kind: "login", provider, id: job.account_member! }, needMsOf(provider, job.timeout_sec), waitMs);
  if (lease.state === "pending") return null;
  if (lease.state !== "ready") throw new HttpError(409, LOGIN_UNAVAILABLE);
  return { provider, env: lease.env, until: lease.until };
}

/** 이 프로세스가 판의 말을 듣기 시작한 시각 — 재기동 직후의 무응답 판정 보류 기준(plan.sweepDecision listeningSince). */
/** #5827 1단계 — 그 작업에 박힌 에이전트의 구성원(없거나 · 에이전트 작업이 아니거나 · 칸이 아직 없으면 null). */
async function agentJobMember(job: { id: number }): Promise<string | null> {
  const [{ agentJobRecordAgent }, { memberOfAgentKey }] = await Promise.all([import("./store.js"), import("../v6/record/agent-member.js")]);
  return memberOfAgentKey(await agentJobRecordAgent(job.id));
}

/** 노드에 판을 띄우고 걷는 길 — 노드와의 연결은 이 게이트웨이 프로세스가 쥐고 있다(node/registry). */
async function nodeLaunchDeps(): Promise<import("./launch-node.js").NodeLaunchDeps> {
  const [{ nodeRpc, nodeOnline }, { gatewayUrl }, { tenantSlug }, { getNode }, guests] = await Promise.all([import("../node/registry.js"), import("../gateway-url.js"), import("../terminal/catalog.js"), import("../node/store.js"), import("../node/guest.js")]);
  return {
    rpc: async (id, op, args) => {
      const n = await getNode(id), g = guests.guestOf(n?.guest);
      if (!g) return nodeRpc(id, op, args);
      //  #6707 — 격리 실행은 쉬면 꺼져 있다. 띄울 때는 켜고, 걷을 때 꺼져 있으면 그 안의 작업도 이미 끝난 것이다. 컨테이너를 만드는 시간이 있어 더 기다린다.
      if (op === "runJob") await guests.ensureGuestAwake(n);
      else if (!nodeOnline(id) && guests.guestStopped(g)) return { ok: true };
      return nodeRpc(id, op, args, 60_000);
    }, gatewayUrl, workspace: () => tenantSlug(),
    refusal: async (job, nodeId, agentKey) => {
      const [{ itemsPool }, { accountOfJob }] = await Promise.all([import("../db/client.js"), import("../agent-runtime/job-executor.js")]);
      const a = (await itemsPool.query(`SELECT sponsor_member FROM agent WHERE key=$1`, [agentKey])).rows[0] as { sponsor_member?: string } | undefined;
      return nodeRefusalNow(nodeId, { sponsor: a?.sponsor_member ?? null, account: await (await import("../ai-accounts/live.js")).placedAccount(accountOfJob(job, await sharedSeatJob(job))) });
    },
  };
}
/** 그 노드가 격리 실행이면 거기서 쓰는 에이전트의 폴더(node/guest-job 이 붙이는 자리와 같은 자로 구한다). 보통 노드면 null. */
async function insideFolder(nodeId: string, job: { cwd: string }, agentKey: string): Promise<string | null> {
  const [{ getNode }, { guestOf }, { agentFolder, agentOfFolder }] = await Promise.all([import("../node/store.js"), import("../node/guest.js"), import("./plan.js")]);
  return guestOf((await getNode(nodeId))?.guest) ? agentFolder(agentKey, agentOfFolder(job.cwd)?.conversation ?? null) : null;
}
/** 이 에이전트의 일을 그 컴퓨터에서 돌려도 되나(launch-node.nodeRunRefusal 에 지금의 사실을 잇는다) — 접수할 때(agent-runtime)와 띄우기 직전이 같은 판정을 쓴다. */
export async function nodeRefusalNow(nodeId: string, o: { sponsor: string | null; account: { kind: string; memberId?: string | null } }): Promise<string | null> {
  const [{ getNode }, { nodeRunRefusal }, { getMember }, { effectiveScopes }] = await Promise.all([import("../node/store.js"), import("./launch-node.js"), import("../org/store/members.js"), import("../auth/permissions.js")]);
  const n = (await getNode(nodeId)) ?? null, owner = n?.owner_member ? await getMember(n.owner_member) : null;
  return nodeRunRefusal(n, { ...o, ownerIsAdmin: !!owner && owner.state === "active" && effectiveScopes(owner).includes("admin") });
}

/** 도는 작업을 이 컴퓨터로 옮겨도 되나(#6704) — 띄우기 직전과 같은 판정이다. 안 되면 까닭. */
export async function jobNodeRefusal(jobId: number, nodeId: string, agentKey: string): Promise<string | null> {
  const job = await (await import("./store.js")).getAgentJob(jobId);
  return job ? (await nodeLaunchDeps()).refusal(job, nodeId, agentKey) : "없는 작업입니다";
}

const LISTENING_SINCE = Date.now() - Math.round(process.uptime() * 1000);

/** 이 사람이 이 앱을 지금 쓸 수 있나(보임 · 켜짐 · 동의) — 접수 때와 띄우기 직전이 같은 판정을 쓴다. 안 되면 던진다. */
async function assertAppUsableFor(user: LivelyUser, appId: string): Promise<void> {
  const { getApp, getActiveGrant } = await import("../org/store/apps.js");
  const { canSeeApp } = await import("../apps/visibility.js");
  const app = await getApp(appId);
  if (!app || !canSeeApp(app, { userId: user.userId, scopes: user.scopes ?? [] })) throw new HttpError(404, `앱 없음: ${appId}`);
  if (app.status !== "active" || !app.enabled) throw new HttpError(409, `앱 '${appId}' 이 활성 상태가 아닙니다`);
  if (!user.userId || !(await getActiveGrant(appId, user.userId))) throw new HttpError(403, `앱 '${appId}' 사용 동의(grant)가 없습니다`);
}

export async function liveAgentJobDeps(): Promise<AgentJobDeps> {
  if (cached) return cached;
  const store = await import("./store.js");
  //  #5082 — 판을 세우고 걷는 자리(실행면): 매니지드는 브로커(launch.ts), 브로커 없는 박스는 박스 위(launch-host.ts) — surface.ts 가 고른다.
  const { jobSurface } = await import("./surface.js");
  const surface = await jobSurface();
  const { runSaves } = await import("../agent-runtime/run-live.js");
  const pol = await import("../org/policies/agent-job-policy.js");
  const { currentTenant, withTenant } = await import("../org/tenant-context.js");
  const { tenantSlug } = await import("../terminal/catalog.js");
  cached = {
    store,
    policy: () => pol.effectiveAgentJobPolicy(async () => pol.resolveAgentJobPolicy(await store.agentJobPolicyRow())),
    available: () => surface.available(),
    autoDocker: surface.autoDocker,
    homeless: surface.kind !== "host",
    agentFolders: surface.kind === "broker",
    unavailableMessage: () => surface.unavailableMessage(),
    //  #5081 — 공용 시트 작업이면 실행면이 시트 홈에 키트 · git 자격을 심지 않는다(매니지드 launch.ts · 박스 위 launch-host.ts 둘 다). #1639 앱 서버의 본인 구독 작업도 같다.
    //  #6667 — 에이전트 설정이 «이 컴퓨터에서» 라고 정한 작업은 그 노드에 띄운다(launch-node). 그 밖은 이 배포의 실행면이다.
    launch: async (job, boot) => {
      const nodeId = await store.agentJobNode(job.id), agent = await store.agentJobRecordAgent(job.id);
      if (nodeId) return (await import("./launch-node.js")).launchNodeJob(job, boot, { nodeId, agentKey: agent ?? "" }, await nodeLaunchDeps());
      return surface.launch(job, boot, { sharedSeat: await sharedSeatJob(job), appServerOwn: await appServerOwnJob(job), agent });
    },
    kill: async (sid) => {
      if (isWorkSession(sid)) return (await import("../agent-runtime/delegated-live.js")).closePane(sid);
      const nodeId = await store.agentJobNode(Number(/^job-([0-9]+)-/.exec(sid)?.[1] ?? NaN));
      return nodeId ? (await import("./launch-node.js")).killNodeJob(sid, nodeId, await nodeLaunchDeps()) : surface.kill(sid);
    },
    paneView: async (job) => {
      const nodeId = await store.agentJobNode(job.id);
      if (!nodeId) return surface.paneView(job);
      return (await import("./launch-node.js")).nodePaneView(await nodeLaunchDeps(), await insideFolder(nodeId, job, (await store.agentJobRecordAgent(job.id)) ?? ""));
    },
    //  #5082 — 구독 작업의 기록 자리를 작업마다 덮는 실행면(도커)이면 그 대화를 묶음으로 잇는다(surface.subscriptionTranscripts).
    subscriptionTranscripts: surface.subscriptionTranscripts,
    assertJobAllowed: async (job) => {
      //  실행 계정 멤버가 아직 활성인가(모든 작업) · 앱 작업이면 그 사람의 지금 권한으로 그 앱을 쓸 수 있나(접수 때와 같은 판정).
      //   #5081 공용 시트 작업은 앱을 쓰는 사람이 보낸 사람이다 — 시트 계정의 동의 대신 보낸 사람의 동의를 본다(assertSharedSeatJobAllowed).
      const { getMember } = await import("../org/store/members.js");
      //  #5827 1단계 — 에이전트가 박힌 작업이고 그 에이전트에 구성원이 이어져 있으면 그 구성원으로 돈다(작업 토큰 — mintMcpToken). 앱 동의는 보지 않는다
      //   (에이전트는 요청자의 앱 동의가 아니라 자기 손발로 좁혀진다). 구성원이 활성인가만 본다 — 멈춤 · 물러남이면 구성원이 꺼져 있다(agent-member.stateOf).
      //  #6667 에이전트의 작업이면 실행 계정부터 본다 — 지정이 바뀌었거나 주인이 허락을 거뒀으면 멈춘다(구성원이 아직 이어지지 않은 에이전트도).
      const agentKey = await store.agentJobRecordAgent(job.id);
      if (agentKey) {
        const [{ assertAccountStillAllowed }, { agentAccounts }] = await Promise.all([import("../agent-runtime/job-bridge.js"), import("../agent-runtime/live.js")]);
        await assertAccountStillAllowed(job, agentKey, await agentAccounts());
      }
      const agentMember = await agentJobMember(job);
      if (agentMember) {
        const am = await getMember(agentMember);
        if (!am || am.state !== "active") throw new HttpError(409, `${am?.display_name || agentMember} 에이전트가 멈춤이나 물러남 상태라 실행할 수 없습니다. 에이전트의 상태를 확인해 주세요.`);
        return;
      }
      //  #6745 앱의 AI 실행이 빌린 계정 — 계정 주인이 아니라 보낸 사람의 일이다. 자리에 구성원의 홈이 없으므로 아래의 판정(실행 계정 = 자리의 구성원)을 타지 않는다.
      if (job.homeless && job.account_kind === "subscription") return assertLentJobAllowed(job);
      const seat = jobSeatMember(job);
      const m = seat ? await getMember(seat) : null;
      if (!m || m.state !== "active") throw new HttpError(409, `실행 계정(${seat ?? "?"})이 활성 구성원이 아닙니다`);
      if (await sharedSeatJob(job)) return assertSharedSeatJobAllowed(job);
      //  #1639 앱 서버의 본인 구독 작업 — 모양을 다시 본다(앱 작업 · 앱 폴더 · 본인). 앱 동의는 아래 같은 판정이다(자리의 구성원 = 물은 사람).
      if (await appServerOwnJob(job)) { const why = appServerOwnJobRefusal(job); if (why) throw new HttpError(409, why); }
      if (job.app_id) await assertAppUsableFor({ userId: m.id, scopes: Array.isArray(m.scopes) ? m.scopes : [] } as LivelyUser, job.app_id);
    },
    //  #5081 — 자리 주기가 공용 시트의 작업을 보낸 사람당 · 시트 전체로 센다. 지정(두 동의)만 본다 — 시트 계정이 높은 권한을 얻었으면 띄우기 직전에 멈춘다.
    sharedSeats: async () => {
      const { parseAccountSettings, serviceSeatConsented } = await import("../ai-runs/plan.js");
      const { aiAccountRow } = await import("../ai-runs/store.js");
      const s = parseAccountSettings(await aiAccountRow());
      //  #6745 할당 · 승격한 계정도 같은 자로 센다(맡긴 사람마다 + 계정 하나로 도는 전체).
      return new Set([...Object.keys(s.service_seats ?? {}).filter((m) => serviceSeatConsented(s, m)), ...(await (await import("../ai-accounts/store.js")).lentLoginIds())]);
    },
    //  #4488 — API 키 실행의 판 환경(프록시 주소 · 실행 토큰 · 빈 설정 폴더). 구독 실행은 빈 객체. #5082 — 프록시 주소는 판이 보는 게이트웨이 아래.
    //  #6667 · #6745 — 에이전트의 일과 남의 계정을 쓰는 앱 작업은 접근 토큰만 빌린다(홈 없는 작업). 대화 실행이 공용 키로 돌면 그 구간의 프록시 토큰을 단다.
    jobEnv: async (job, at) => {
      const bridge = await import("../agent-runtime/job-bridge.js");
      const seg = await bridge.segmentOfJob(job.id);
      //  #6745 — 에이전트의 일은 정한 차례로 고른 계정의 접근 토큰만 빌린다. 띄우기 직전에 그 계정을 아직 써도 되는지, 그 컴퓨터로 보내도 되는지 다시 본다.
      //   앱의 AI 실행이 빌린 계정도 같다(홈 없는 작업 — 보낸 사람의 홈에서 도는 구독 작업은 그 홈의 로그인을 쓴다).
      if ((seg || job.homeless) && job.account_kind === "subscription" && job.account_member) {
        const { BOOT_WAIT_MS, LATE_LOGIN } = await import("../ai-accounts/logins.js"), got = await leaseForJob(job, !!seg, BOOT_WAIT_MS);
        if (!got) throw new Error(LATE_LOGIN);
        const { provider, env, until } = got;
        return provider === "openai" ? bridge.codexScheduleEnv(env.CODEX_AUTH_JSON, job.timeout_sec) : bridge.leasedEnv(job.account_member, async () => env.CLAUDE_CODE_OAUTH_TOKEN ?? null, until);
      }
      if (job.harness === "codex") throw new HttpError(403, "ChatGPT 는 에이전트의 작업에만 쓸 수 있습니다");
      if (seg) return bridge.conversationProxyEnv(seg.segmentId, at);
      const ai = await import("../ai-runs/live.js"); return (await import("../ai-runs/service.js")).bootEnvForJob(job, await ai.liveAiRunDeps(), at);
    },
    //  #6745 도는 중에 토큰이 끝나 간다 — Claude 만이다(Codex 는 일이 끝날 때까지 버티는 토큰으로만 띄운다).
    renewToken: async (id) => {
      const job = await store.getAgentJob(id);
      if (isWorkSession(job?.session_id)) return (await import("../agent-runtime/delegated-live.js")).renewDelegated(id);
      if (!job?.homeless || job.account_kind !== "subscription" || !job.account_member || job.harness === "codex") return null;
      const got = await leaseForJob(job, (await store.agentJobRunSegment(job.id)) !== null, (await import("../ai-accounts/logins.js")).TICK_WAIT_MS);
      return got?.env.CLAUDE_CODE_OAUTH_TOKEN ? { token: got.env.CLAUDE_CODE_OAUTH_TOKEN, until: got.until } : null;
    },
    //  #5082 앱 판 지시 — 작업 행에 실려 있다(앱 AI 실행이 접수 때 부른 사람의 판에서 읽어 함께 적었다 · 판이 뜰 때 다시 고르지 않는다).
    jobSystem: async (job) => (await import("./store.js")).agentJobAppInstructions(job.id),
    standalone: {
      guide: async () => (await import("../agent-runtime/guide-store.js")).readGuide(),
      prepared: store.recordStandaloneJob,
      read: store.standaloneJobReport,
    },
    //  «라이블리 MCP 만» 표시 — 작업 행에 실려 있다(앱 AI 실행이 접수 때 부른 사람의 판에서 읽어 함께 적었다 · 판이 뜰 때 다시 고르지 않는다).
    jobMcpOnly: async (job) => (await import("./store.js")).agentJobMcpOnly(job.id),
    //  작업별 라이블리 도구 허용 목록 — 작업 행에 실려 있다(앱 AI 실행이 접수 때 부른 사람이 보는 앱 판의 ai.tools 로 적었다).
    //   작업 판(실행면)이 뜰 때 작업 토큰의 도구 상한이 된다.
    jobToolAllowlist: async (job) => (await import("./store.js")).agentJobToolAllowlist(job.id),
    //  #5827 — 그 앱에 묶인 에이전트에게 금지된 결정 유형의 도구. 앱 작업이 아니거나 에이전트 기록이 꺼진 워크스페이스(기본)면 없다(기록의 표를 읽지 않는다).
    //   #5827 실행에 에이전트가 박혀 있으면(record_agent) 그 에이전트의 금지 도구만 뺀다 — 한 앱이 에이전트 여럿을 돌리면 앱 기준으로는 남의 금지까지 빠진다.
    jobRecordAgent: async (job) => (await import("./store.js")).agentJobRecordAgent(job.id),
    jobDeniedTools: async (job) => {
      const [{ deniedToolsOfJob }, { agentJobRecordAgent }] = await Promise.all([import("../v6/record/denied-tools.js"), import("./store.js")]);
      return deniedToolsOfJob({ app_id: job.app_id, record_agent: await agentJobRecordAgent(job.id) });
    },
    //  하네스 생각 깊이 — 작업 행에 실려 있다(앱 AI 실행이 접수 때 받은 값 · 이어받기 · 형식 재시도는 앞 작업의 값). 판이 `--effort` 로 싣는다.
    jobEffort: async (job) => (await import("./store.js")).agentJobEffort(job.id),
    onJobEnded: async (job) => {
      const ai = await import("../ai-runs/live.js");
      await (await import("../ai-runs/service.js")).onJobEnded(job, await ai.liveAiRunDeps());
      await (await (await import("../agent-runtime/live.js")).agentRuntime()).segmentEnded(String(job.id));
    },
    //  #6667 — 판의 마지막 보고를 받자마자: 에이전트의 실행 계정에 난 막힘(한도 · 로그인)을 적고, 대화 실행이면 답을 곧바로 내보낸다.
    onJobResult: async (job) => {
      const [{ jobReported }, live] = await Promise.all([import("../agent-runtime/job-bridge.js"), import("../agent-runtime/live.js")]);
      await jobReported(job, await live.agentRuntime(), await live.agentAccounts());
    },
    conversation: {
      saves: runSaves,
      is: async (id) => (await store.agentJobRunSegment(id)) !== null,
      kit: async (id, can) => (await import("../agent-runtime/job-bridge.js")).conversationKit(id, can),
      prepared: async (id, report) => (await import("../agent-runtime/job-bridge.js")).recordPreparedJob(id, report),
      received: async id => (await import("../agent-runtime/job-bridge.js")).confirmPreparedJob(id),
      tick: async (id, t) => { const [{ tickConversation }, live] = await Promise.all([import("../agent-runtime/job-bridge.js"), import("../agent-runtime/live.js")]); return tickConversation(id, t, await live.agentRuntime()); },
    },
    //  #6830 위탁의 판 — 시킨 사람의 컴퓨터에서 돈다.
    seat: {
      boot: async (job, said) => (await import("../agent-runtime/delegated-live.js")).bootDelegated(job, said),
      ended: async (id) => (await import("../agent-runtime/delegated-live.js")).delegatedEnded(id),
      keeps: async (id) => (await import("../agent-runtime/delegated-live.js")).keepsPane(id),
      refusal: async (job) => (await import("../agent-runtime/delegated-live.js")).refusal(job),
    },
    listeningSince: () => LISTENING_SINCE,
    //  #5806 작업의 권한 상한 — 작업 행에 실려 있다(좁힌 주체가 보낸 작업만). 판이 뜰 때 작업 토큰을 이 범위로 굽는다.
    jobScopeCeiling: async (job) => (await import("./store.js")).agentJobScopeCeiling(job.id),
    //  #5806 보낸 주체의 상한 — 구성원의 지금 권한(팀이 준 것까지 비춘 값)보다 좁으면 그 범위.
    callerCeiling: async (user) => {
      const [{ getMember }, { jobCeilingOf }, { effectiveScopes }] = await Promise.all([
        import("../org/store/members.js"), import("../auth/job-ceiling.js"), import("../auth/permissions.js")]);
      const m = await getMember(user.userId);
      return m ? jobCeilingOf(user, effectiveScopes(m)) : null;
    },
    mintMcpToken: async (job, { toolCeiling, scopeCeiling }) => {
      const ttlSec = job.timeout_sec + MCP_TOKEN_SLACK_SEC;
      //  #6667 대화 실행의 작업 — 그 실행에 정한 신원과 지금의 도구 상한으로 신원 모듈이 굽는다(여기 실린 상한은 접수 때의 것이라 쓰지 않는다).
      const bridge = await import("../agent-runtime/job-bridge.js");
      const conv = await bridge.segmentOfJob(job.id);
      if (conv) return bridge.mintConversationToken(conv.runId, ttlSec, job.session_id);
      //  #5827 1단계 — 에이전트가 박힌 작업(record_agent)은 그 에이전트 구성원의 토큰으로 돈다(앱 토큰이 아니다 — 요청자의 신원 · 앱 동의를 빌리지 않는다).
      //   구성원의 지금 권한을 따르고(followMemberScopes) 도구 상한(기록 도구 ∪ 손발)을 싣는다. 위험 권한은 검증이 뺀다(tokens.verifyDbToken).
      //   이름표 agent-job:<작업> 으로 기록 신원이 그 작업을 찾는다(capabilities/record-identity). 구성원이 아직 없으면(롤 창) 아래 종전 길.
      const agentMember = await agentJobMember(job);
      if (agentMember) {
        if (toolCeiling == null) throw new Error("에이전트 작업에 도구 상한이 없습니다(에이전트 실행은 늘 상한을 싣는다)");
        const { getMember } = await import("../org/store/members.js");
        const am = await getMember(agentMember);
        if (!am || am.state !== "active") return null;
        const { mintToken } = await import("../org/store/tokens.js");
        const t = await mintToken({
          userId: am.id, memberId: am.id, scopes: Array.isArray(am.scopes) ? am.scopes : [], followMemberScopes: true, toolCeiling,
          label: `agent-job:${job.id}`, expiresInSec: ttlSec,
        }, "agent-job", "agent-job");
        return { token: t.token, tokenHash: t.tokenHash };
      }
      //  #5081 공용 시트 작업은 보낸 사람의 이름으로 굽는다(plan.jobIdentityMember) — 시트 계정 이름이면 물은 사람이 시트의 권한을 빌린다.
      const shared = await sharedSeatJob(job);
      const appServerOwn = await appServerOwnJob(job);
      if ((shared || appServerOwn) && !job.app_id) return null;   // 공용 시트 · 앱 서버의 본인 구독은 앱 작업만(접수가 이미 거른다 — 신원 없이 돌릴 작업은 없다)
      const who = jobIdentityMember(job, shared);
      if (job.app_id && who) {
        //  앱 작업 — 앱 토큰(구성원 권한 ∩ 앱 동의 · 도구도 그 앱 동의 목록으로 좁혀진다 — principal.requireAppTool). 배선이지 경계가 아니다(머리말).
        //   동의를 거뒀거나 앱이 꺼졌으면 던진다 → 그 작업은 돌지 않는다(service.onBoot).
        const { mintAppToken } = await import("../apps/principal.js");
        //   #4891 — 홈 없는 작업 · #5081 공용 시트 작업 · #1639 앱 서버의 본인 구독 작업은 앱 서버 급 주체(plan.jobAppTokenOpts) — 사람 이름의 세션 · 파일 · 계정 길을 열지 않는다.
        //   도구 상한(ai.tools)이 있으면 토큰에 싣는다 — 앱 동의와 둘 다 통과해야 부를 수 있다(principal.appToolAllowed).
        const t = await mintAppToken(who, job.app_id, "agent-job", { ...jobAppTokenOpts(job, ttlSec, shared || appServerOwn), toolCeiling, scopeCeiling });
        return { token: t.token, tokenHash: t.tokenHash };
      }
      //  도구 상한은 앱 작업에만 뜻이 있다(앱 동의 판정을 타는 토큰) — 앱 아닌 작업에 실려 있으면 굽지 않는다(상한 없이 띄우지 않게).
      if (toolCeiling != null) throw new Error("도구 상한이 실린 작업인데 앱 작업이 아닙니다");
      if (!who) return null;
      //  사람이 직접 시킨 작업 — 그 사람의 세션 토큰과 같은 급(멤버 권한을 따라간다 · 작업 상한만큼만 산다).
      const { getMember } = await import("../org/store/members.js");
      const m = await getMember(who);
      if (!m || m.state !== "active") return null;
      const { mintToken } = await import("../org/store/tokens.js");
      //  #5806 — 좁힌 주체가 보낸 작업이면 그 범위로 굽고 구성원을 따르지 않는다(유효 권한 = 그 범위 ∩ 구성원의 지금 권한).
      const t = await mintToken(scopeCeiling
        ? { userId: m.id, memberId: m.id, scopes: [...scopeCeiling], label: `agent-job:${job.id}`, expiresInSec: ttlSec }
        : { userId: m.id, memberId: m.id, scopes: Array.isArray(m.scopes) ? m.scopes : [], followMemberScopes: true, label: `agent-job:${job.id}`, expiresInSec: ttlSec },
      "agent-job", "agent-job");
      return { token: t.token, tokenHash: t.tokenHash };
    },
    revokeToken: async (hash) => {
      const { revokeToken } = await import("../org/store/tokens.js");
      await revokeToken(hash, "agent-job", "agent-job");
    },
    assertProjectCwd: async (user, projectId) => {
      //  사람 세션을 그 폴더에서 열 때와 같은 판정(공유 폴더 공개범위 · 관리자도 우회 안 함).
      const { assertSessionCwdVisibleTo } = await import("../v6/shared-folder-store.js");
      await assertSessionCwdVisibleTo(user.userId || null, "shared", `project/${projectId}`);
    },
    assertAppUsable: (user: LivelyUser, appId: string) => assertAppUsableFor(user, appId),
    later: (fn, ms) => {
      const t = currentTenant();
      const run = (): void => {
        void Promise.resolve(t ? withTenant(t, fn) : fn())
          .catch((e) => logger.warn({ err: (e as Error)?.message ?? String(e) }, "[agent-job] 뒤로 미룬 일 실패(감시가 다시 본다)"));
      };
      if (ms <= 0) setImmediate(run);
      else setTimeout(run, ms).unref?.();
    },
    workspaceSlug: () => tenantSlug(),
    hex8: () => crypto.randomBytes(4).toString("hex"),
    now: () => Date.now(),
  };
  return cached;
}
