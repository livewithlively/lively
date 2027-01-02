// org_cron 관리 capability — 서버사이드 스케줄 잡 CRUD + 즉시실행. admin scope(게이트웨이 운영 — 멤버머신 runtime 아님).
//  웹 관리탭(REST /api/ui/cron)·MCP 양쪽 노출. 보안: action 은 allowlist(스키마 CHECK + 여기 zod enum) — 임의 셸 금지.
//  실행 엔진은 scheduler/index.ts(인프로세스). 여기는 정의(org_cron 행)만 관리 + run_now 위임.
import { z } from "zod";
import { HttpError } from "./rest-util.js";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { withLastExecution } from "./cron-execution.js";
import { listCronJobs, getCronJobState, insertCronJob, updateCronJob, deleteCronJob, type CronJobState } from "../org/cron-store.js";
import { runCronById, CRON_ACTIONS, CRON_ACTION_KEYS } from "../scheduler/index.js";
import { DISTILL_ACTIONS, jobDefinition, unavailableApp } from "../scheduler/registry.js";
import { canAdd } from "../apps/providers/jobs.js";
import { appIsOn, askApp, jobServerId } from "../apps/builtin-servers.js";
import { moduleTitle } from "../apps/product-modules.js";
import { packageOf } from "../apps/product-packages.js";
import { isValidCron, nextCronTime, parseCron } from "../scheduler/cron-expr.js";
import { orgTimezone } from "../org/timezone.js"; // #778 cron_expr 해석 기준 시간대(폼 힌트용)
import { isAdmin } from "./principal.js";
import { requireScheduleOwner } from "../auth/member-operation.js";
import { getNode } from "../node/store.js";
import { nodeHarnesses } from "../node/protocol.js";
import { nodePinTarget, pinSaveVerdict, pinSaveRequester, pinHandleAllowed } from "../scheduler/node-pin.js";
import { toPinNode } from "../scheduler/node-pin-store.js";
import { automationOf, isSystemAction, schedulesFor, type AutomationView } from "../scheduler/system-automation.js";
import { RUN_LIMIT_MAX_MIN, runLimitMin } from "../scheduler/run-limit.js";
import { JOB_DAILY_MAX, ruledParams } from "../scheduler/job-rule.js";

/** #6097 node_action 잡의 id 이름공간 — 노드 화면만 쓴다. */
const NODE_ACTION_ID_PREFIX = "nodeact-";

/** 도구를 쓰며 판단하는 종류인가. 맡을 에이전트를 정한다. */
const byAgent = (action: string | undefined): boolean => !!action && !!jobDefinition(action)?.agent;
/** #6830 이 작업을 맡기로 정한 에이전트(params.agent_key). 없으면 빈 글. */
const agentOnJob = (action: string | undefined, params: Record<string, unknown> | null | undefined): string =>
  (byAgent(action) && typeof params?.agent_key === "string" ? params.agent_key.trim() : "");
/** #6933 — 반복 예약에 맡을 에이전트가 없으면 무엇을 정할지 알린다. 에이전트 앱을 끈 워크스페이스에는 고를 에이전트가 없다. */
async function assertAssigned(): Promise<void> {
  if (!(await (await import("../v6/record/enabled.js")).agentRecordEnabled())) return;
  const key = await (await import("../agent-runtime/live.js")).defaultAgentKey().catch(() => null);
  throw new HttpError(400, `반복 예약은 맡을 에이전트를 정해야 저장할 수 있습니다. params.agent_key 에 에이전트의 키를 적어 주세요.${key ? ` 기본 에이전트의 키는 ${key} 입니다.` : ""} 한 번만 실행하는 예약(run_once)은 정하지 않아도 됩니다`);
}
/**
 * #6830 — 에이전트를 정한 작업은 그 에이전트의 이름으로, 그 에이전트에 할당된 AI 계정으로 돈다. 그래서 그 에이전트에게 일을 맡길 수 있는 사람만 만들고, 고치고, 지금 돌린다(아니면 403).
 *  끄기와 지우기는 막지 않는다. 그런 에이전트가 없으면 false.
 */
export async function assertMayAsk(agentKey: string, member: string): Promise<boolean> {
  const may = await (await import("../v6/record/session-agent.js")).mayAskAgent(agentKey, member);
  if (may === false) throw new HttpError(403, `에이전트 '${agentKey}' 에게 일을 맡길 수 있는 사람만 이 작업을 만들거나 고치거나 지금 실행할 수 있습니다. 끄기는 누구나 할 수 있습니다`);
  return may !== null;
}

/** 노드 지정 잡의 손잡이 판정(run_now · delete) — 통과 못 하면 403. 노드 지정이 아니면 아무것도 안 한다. */
async function assertPinHandle(job: { action: string; params: Record<string, unknown> | null } | undefined, user: any, ctx: any, kind: "narrow" | "widen"): Promise<void> {
  const target = job ? nodePinTarget(job.action, job.params) : null;
  if (!target || !job) return;
  const actor = String(ctx?.actor ?? user?.userId ?? "");
  const node = toPinNode(await getNode(target));
  const requester = typeof job.params?.requester === "string" ? job.params.requester.trim() : "";
  if (!pinHandleAllowed({ action: job.action, node, actor, admin: isAdmin(user), requester, kind })) {
    throw new HttpError(403, kind === "widen"
      ? `공유하지 않은 개인 컴퓨터입니다: ${target}. 이 컴퓨터에서 실행하는 예약은 컴퓨터 주인만 실행하거나 바꿀 수 있습니다.`
      : `${target}에서 실행하는 예약은 그 컴퓨터의 주인, 관리자, 예약을 요청한 사람만 끄거나 지울 수 있습니다.`);
  }
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** 지금 실행하려는 예약. 없으면 404. */
export async function jobToRun(id: unknown): Promise<CronJobState> {
  const key = parseCronId(id), job = await getCronJobState(key);
  if (!job) throw new HttpError(404, `예약 '${key}'이(가) 없습니다`);
  return job;
}
/** 이 사람이 그 예약을 지금 실행할 수 있나. 실행(cron_run_now)과 모의 실행이 같은 문을 쓴다. */
export async function assertMayRun(job: Pick<CronJobState, "action" | "params" | "created_by">, user: any, ctx: any): Promise<void> {
  //  #6097 — 노드를 지정한 잡은 실행도 넓히는 손잡이다(개인 노드면 주인만).
  await assertPinHandle(job, user, ctx, "widen");
  if (!nodePinTarget(job.action, job.params)) await requireScheduleOwner(user?.userId ?? "", job);
  const agentKey = agentOnJob(job.action, job.params);
  if (agentKey) await assertMayAsk(agentKey, String(ctx?.actor ?? user?.userId ?? ""));
}

function parseCronId(v: unknown): string {
  const id = String(v ?? "").trim().toLowerCase();
  if (!ID_RE.test(id)) throw new HttpError(400, "id 는 소문자 슬러그(a-z0-9_-, 64자 이내)여야 합니다");
  return id;
}

/** 지금 이 예약의 실행을 막고 있는 앱. app 은 앱 속성을 열 앱이고, module 이면 그 앱 안에서 끈 기능이다. */
interface StoppedBy { app: string; title: string; module?: true }

/** 예약을 켜 두어도 맡은 앱이나 필요한 앱이 꺼져 있으면 실행하지 않는다. 실행할 때와 같은 판정으로 그 앱을 적는다. */
async function withStoppingApp<T extends { action: string }>(jobs: readonly T[]): Promise<Array<T & { stopped_by?: StoppedBy }>> {
  const checked = new Map<string, Promise<boolean>>();
  const on = (id: string): Promise<boolean> => {
    const seen = checked.get(id) ?? appIsOn(id);
    checked.set(id, seen);
    return seen;
  };
  const found = new Map<string, StoppedBy>();
  for (const action of new Set(jobs.map(j => j.action))) {
    const spec = jobDefinition(action), server = await jobServerId(action);
    const app = spec && await unavailableApp(spec, on) || (server && !await on(server) ? server : null);
    const product = app ? packageOf({ kind: "builtin", id: app }) : undefined;
    if (!app || !product) continue;
    found.set(action, product.key === app ? { app, title: product.label } : { app: product.key, title: moduleTitle(product.key, app) ?? product.label, module: true });
  }
  return jobs.map(j => ({ ...j, ...(found.has(j.action) ? { stopped_by: found.get(j.action) } : {}) }));
}

const cronList: Capability = {
  name: "cron_list",
  title: "스케줄 잡 목록",
  description: "워크스페이스 자동화 목록. 시스템 일정과 그 실행 이력은 view=system으로 조회한다. " +
    "timezone = cron_expr 을 해석하는 벽시계 기준(조직 시간대). " +
    "stopped_by 가 있는 예약은 켜져 있어도 그 앱(module=true 면 앱 안의 기능)이 꺼져 있어 실행하지 않는다.",
  scope: "memory",
  input: { view: z.enum(["workspace", "system", "all"]).optional().describe("기본은 워크스페이스 자동화. system은 시스템 일정, all은 전용 설정 화면용 전체 목록") },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/cron"], parse: (req) => ({ view: req.query?.view }) }],
  },
  // timezone(#778): cron_expr 이 '서버 로컬 TZ' 가 아니라 조직 시간대로 해석된다는 걸 호출자(웹 폼·MCP)가 알아야
  //  '0 9 * * *' 를 UTC 로 오해하지 않는다. 폼이 이 값을 그대로 힌트로 띄운다.
  handler: async (input: { view?: AutomationView }, user: LivelyUser, ctx?: CapabilityCtx) => {
    const view = input?.view ?? "workspace";
    const jobs = schedulesFor(await listCronJobs(), view);
    //  이미 있는 예약의 종류는 고칠 수 있게 늘 싣는다. 새로 만들 수 있는지는 creatable, 다른 종류로 바뀐 것은 replaced 로 알린다.
    const actions = CRON_ACTIONS.flatMap(a => {
      const spec = jobDefinition(a.key), creatable = !!spec && canAdd(spec);
      return view === "all" || jobs.some(j => j.action === a.key) || (view === "workspace" && (creatable || spec?.reserved))
        ? [{ ...a, system: isSystemAction(a.key), creatable, ...(spec?.replaced ? { replaced: spec.replaced } : {}) }] : [];
    });
    return { jobs:await withStoppingApp(await withLastExecution(jobs,user,ctx)), actions, timezone: await orgTimezone() };
  },
};

//  시각형 1회성이 언제 도는지 — 이미 지난 날짜를 넣으면 다음 해를 조용히 기다리게 되니 저장 응답에서 보이게 한다(#5235).
async function firstRunOf(job: Record<string, unknown>): Promise<{ first_run_at?: string | null }> {
  const expr = typeof job.cron_expr === "string" ? job.cron_expr : "";
  //  꺼진 잡은 말하지 않는다 — 켜는 저장이 기준 시각을 옮긴다.
  if (!job.run_once || job.enabled === false || job.last_run_at || !isValidCron(expr)) return {};
  const next = nextCronTime(parseCron(expr), new Date(), await orgTimezone());
  return { first_run_at: next ? next.toISOString() : null };
}

const cronSet: Capability = {
  name: "cron_set",
  title: "스케줄 잡 생성/수정",
  description:
    "스케줄 잡을 upsert(id 기준). action 은 등록된 액션 레지스트리(CRON_ACTIONS) 중 하나(임의 셸 불가). " +
    "스케줄 2모드: cron_expr(절대 벽시계 5필드, 예 '0 9 * * 1-5')가 있으면 그게 우선, 없으면 interval_sec(상대, 최소 60s). " +
    "⚠ cron_expr 은 **조직 시간대**(org_profile.timezone, 기본 Asia/Seoul — cron_list 의 timezone)의 벽시계로 해석된다(UTC·서버 로컬 아님). " +
    "cron_expr=\"\"(빈문자열)로 보내면 interval 모드로 되돌림. " +
    "run_once=true 면 한 번 돈 뒤 스스로 꺼진다 — cron_expr 가 있으면 저장 뒤 첫 매치에 돌고(응답 first_run_at 으로 언제인지 확인한다 · 이미 지난 날짜를 주면 다음 해다), 없으면 다음 틱에 돈다. " +
    "params=액션 인자(예: refresh_repo→{repo}, connector_sync→{system}). 커스텀 잡은 이걸로 추가. " +
    "agent_headless · map_unmapped_headless 의 agent_key 는 맡을 에이전트다 — 그 에이전트로 일하고, 실행이 그 에이전트의 화면에 남고, 그 에이전트를 멈추면 쉰다. 반복 예약을 새로 만들 때는 꼭 준다. " +
    "권한은 실행하는 사람(params.requester, agent_headless 는 저장한 사람)의 것이다. AI 사용량은 그 사람의 계정에서 먼저 쓰고, 한도나 로그인 때문에 멈추면 그 에이전트에 할당된 계정과 워크스페이스 계정으로 잇는다. " +
    "항상 켜 둔 세션에 지시를 넣던 종류(agent_inject · map_unmapped · bootstrap_is · classify_knowledge · distill_sources)는 새로 만들 수 없다. cron_list 의 actions[].replaced 가 대신 쓸 종류를 알려 준다. " +
    "agent_headless 의 timeout_min 은 한 번의 실행에 주는 시간(분, 1~360, 비우면 60)이다. 넘으면 멈추고 실패로 적는다. " +
    "agent_headless 의 active_window({start,end} UTC 시각) · exceptions(조직 시간대의 날짜 목록) · daily_limit(최근 24시간 1~" + JOB_DAILY_MAX + "회)는 에이전트 호출 규칙과 같은 뜻이다. " +
    "여기에 걸린 차례는 까닭을 적고 건너뛴다. 지금 실행(cron_run_now)은 막지 않고, 한 번만 실행하는 예약에는 정할 수 없다.",
  scope: "memory",
  input: {
    id: z.string(),
    view: z.literal("workspace").optional().describe("워크스페이스 자동화 편집에서 시스템 설정과의 이름 충돌 방지"),
    action: z.string().optional(),
    label: z.string().max(200).optional(),
    params: z.record(z.unknown()).optional(),
    interval_sec: z.number().int().min(60).optional(),
    cron_expr: z.string().max(120).optional(),
    run_once: z.boolean().optional(), // true = 1회 실행 후 자동 비활성(반복 안 함). cron_expr 가 있으면 저장 뒤 첫 매치에, 없으면 다음 틱에.
    enabled: z.boolean().optional(),
    note: z.string().max(2000).optional(),
    // #1675 ④ — 이 잡이 연속 몇 번 실패하면 스스로 멈출지. 0=이 잡만 브레이커 끔.
    //  적정값이 잡마다 다르다: 증류처럼 자주 도는 잡은 짧게, 외부 API 커넥터는 일시 장애를 견디게 길게.
    max_fail_streak: z.number().int().min(0).max(100).optional(),
  },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/cron"], parse: (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      return {
        id: b.id, view: b.view, action: b.action, label: b.label, params: b.params,
        interval_sec: b.interval_sec != null ? Number(b.interval_sec) : undefined,
        cron_expr: b.cron_expr != null ? String(b.cron_expr) : undefined,
        run_once: typeof b.run_once === "boolean" ? b.run_once : undefined,
        enabled: typeof b.enabled === "boolean" ? b.enabled : undefined,
        note: b.note,
        max_fail_streak: b.max_fail_streak != null ? Number(b.max_fail_streak) : undefined,
      };
    } }],
  },
  handler: async (input: any, user: any, ctx: any) => {
    const id = parseCronId(input.id);
    const actor = ctx?.actor ?? user?.userId ?? null;
    if (input.action && !CRON_ACTION_KEYS.includes(input.action)) {
      throw new HttpError(400, "action 이 allowlist 밖입니다 — 등록된 액션: " + CRON_ACTION_KEYS.join(", "));
    }
    // 실행 신원을 별도 설정에서 지정하는 업무는 일반 일정 변경으로 만들 수 없다.
    const reserved = input.action && jobDefinition(input.action)?.reserved;
    if (reserved) throw new HttpError(400, reserved);
    // cron_expr: ""=명시적 비움(interval 모드 복귀), 미제공=유지(수정 시), 값=검증 후 설정.
    if (input.cron_expr != null && input.cron_expr !== "" && !isValidCron(input.cron_expr)) {
      throw new HttpError(400, "cron_expr 가 올바르지 않습니다(5필드: 분 시 일 월 요일, 예: '0 9 * * 1-5' / '*/10 * * * *')");
    }
    const cronProvided = input.cron_expr !== undefined;
    const cronVal: string | null = input.cron_expr === "" ? null : (input.cron_expr ?? null);

    const existing = await getCronJobState(id);
    if (input.view === "workspace" && ((existing && automationOf(existing).kind === "system") ||
        (input.action && automationOf({ id, action: input.action, params: input.params }).kind === "system"))) {
      throw new HttpError(409, "시스템이 사용하는 이름입니다. 다른 이름으로 등록하세요.");
    }
    if (existing && input.action && input.action !== existing.action &&
        (automationOf(existing).kind === "system" || automationOf({ id, action: input.action }).kind === "system")) {
      throw new HttpError(409, "시스템 자동화와 워크스페이스 자동화 사이에 작업을 옮길 수 없습니다. 새 이름으로 등록하세요.");
    }
    //  #6097 — node_action(노드 작업)은 노드 화면만 깐다. 이 도구는 일반 구성원도 부르므로 여기서 받으면 남의 노드에 남의 이름으로
    //   삭제 작업을 걸 수 있다. 생성·수정 모두 — 기존 잡을 node_action 으로 바꾸는 길도 막는다(updateCronJob 은 action 을 바꾼다).
    //   `nodeact-` id 이름공간도 노드 화면 몫이다(결정적 id 를 남이 먼저 차지하면 켜기가 막히거나 엉뚱한 잡이 켜진다).
    //   단 **켜기/끄기만**은 받는다(자동화 목록의 토글이 정확히 이 모양이다) — 권한은 노드 화면과 같은 술어(node-action-jobs).
    const enabledOnly = !!existing && input.enabled != null
      && [input.label, input.action, input.params, input.interval_sec, input.cron_expr, input.note, input.run_once, input.max_fail_streak].every((v) => v === undefined);
    if (existing?.action === "node_action" && enabledOnly) {
      const { setNodeActionJobEnabled } = await import("../scheduler/node-action-jobs.js");
      const job = await setNodeActionJobEnabled({ jobId: id, enable: !!input.enabled, actor: String(actor ?? ""), admin: isAdmin(user) }, existing);
      return { job, ...(await firstRunOf(job)) };
    }
    if (input.action === "node_action" || existing?.action === "node_action" || (!existing && id.startsWith(NODE_ACTION_ID_PREFIX))) {
      throw new HttpError(400, "[고급 설정]의 [내 컴퓨터]나 [컴퓨터]에서 만든 저장 공간 정리 예약입니다. 여기서는 켜거나 끌 수만 있습니다.");
    }
    //  #6097 — 노드를 지정한 잡(node-pin.ts 머리말). 개인 노드는 그 주인만 만들고 고치며 주인 이름으로만 돈다 · 공유 노드는
    //   위탁과 같은 술어. 실행 신원(requester)과 켠 사람(enabled_by)은 서버가 다시 쓴다(입력값을 믿지 않는다).
    const actorId = String(actor ?? "");
    const finalAction: string | undefined = input.action ?? existing?.action;
    const inputParams: Record<string, unknown> | null = input.params != null ? (input.params as Record<string, unknown>) : null;
    const finalParams: Record<string, unknown> = inputParams ?? ((existing?.params as Record<string, unknown> | null) ?? {});
    const oldTarget = existing ? nodePinTarget(existing.action, existing.params) : null;
    const newTarget = nodePinTarget(finalAction, finalParams);
    //  «끄기만» — 기존 잡에 enabled:false 만 보냈다(목록의 켬/끔 토글이 정확히 이 모양이다). 좁히는 방향이라 판정이 넓다.
    const narrowingOnly = !!existing && input.enabled === false
      && [input.label, input.action, input.params, input.interval_sec, input.cron_expr, input.note, input.run_once, input.max_fail_streak].every((v) => v === undefined);
    let saveParams: Record<string, unknown> | null = inputParams;
    // 지정 노드의 실행 계정은 아래 pinSaveVerdict가 직접 정한다. 기존 설정에 새 입력을 덮기 전에도 확인한다.
    const changesRun = !existing || inputParams || input.action !== undefined || input.enabled === true ||
      input.interval_sec !== undefined || cronProvided || input.run_once !== undefined || input.max_fail_streak !== undefined;
    // 업무 도구에서 이전부터 허용한 중지 상태의 시간 편집만 유지한다. 켜기·실행·본문 변경·노드 지정에는 적용하지 않는다.
    // 저장 직전에도 updateCronJob이 처음 읽은 판과 중지 상태가 같은지 확인한다.
    const pausedEdit = user?.run && !user.run.grant && !user.appId && existing?.enabled === false &&
      existing.action === "agent_headless" && !oldTarget && !newTarget && input.enabled !== true &&
      !finalParams.session && [input.action, input.params, input.run_once, input.max_fail_streak].every(v => v === undefined) &&
      (input.interval_sec !== undefined || cronProvided);
    const runs = pausedEdit ? await import("../v6/record/run-store.js") : null, run = await runs?.loadRun(user.run.run);
    const agentSchedule = run && !run.closed && run.identity.kind === "agent" && run.identity.memberId === user.userId;
    //  맡은 에이전트가 멈춰 둔 자기 예약의 시간을 고치는 것은 일을 맡기는 것이 아니다.
    const ownTime = agentSchedule && agentOnJob(existing?.action, existing?.params) === await runs!.runAgentKey(run);
    if (!narrowingOnly && !agentSchedule && changesRun) {
      const member = user?.userId ?? "";
      if (existing && !oldTarget) await requireScheduleOwner(member, existing);
      if (!newTarget) {
        await requireScheduleOwner(member, { action: finalAction, params: finalParams, created_by: existing?.created_by });
        // 사람이 직접 지정한 지시는 실행 시점에 웍스의 다른 실행 계정으로 바뀌지 않게 한다.
        if (finalAction === "agent_inject" || finalAction === "agent_headless") {
          saveParams = { ...finalParams, requester: member };
        }
      }
    }
    if (oldTarget && existing) {
      await assertPinHandle({ action: existing.action, params: existing.params }, user, ctx, narrowingOnly ? "narrow" : "widen");
    }
    if (newTarget && !narrowingOnly) {
      const nodeRow = await getNode(newTarget);
      const node = toPinNode(nodeRow);
      if (node?.shared === true) await assertPinHandle({ action: finalAction ?? "", params: finalParams }, user, ctx, "widen");
      const harness = typeof finalParams.harness === "string" ? finalParams.harness.trim() : "";
      const leaseRequester = pinSaveRequester(finalParams, actorId);
      let hasLease = false;
      if (node?.shared === true && harness) {
        const { leaseEnvFor } = await import("../node/task-scheduler.js");
        hasLease = !!(await leaseEnvFor({ requester: leaseRequester, harness }).catch(() => undefined));
      }
      const enabledAfter = input.enabled != null ? !!input.enabled : (existing ? !!existing.enabled : true);
      const enabling = enabledAfter && (!existing || !existing.enabled || input.enabled === true);
      const existingEnabledBy = existing && typeof existing.params?.enabled_by === "string" ? String(existing.params.enabled_by) : null;
      const v = pinSaveVerdict({
        node, actor: actorId, params: finalParams, enabledAfter, enabling, existingEnabledBy,
        harness, harnesses: nodeHarnesses(nodeRow?.agent_harnesses), hasLease,
      });
      if (!v.ok) throw new HttpError(v.status, v.message);
      saveParams = v.params;
    }

    //  #6830 — 맡을 에이전트. 이미 정해 둔 에이전트를 빼거나 바꾸는 것도 고치는 것이다. 관리자도 할 수 있고, 그 에이전트가 지워졌으면 누구나 한다.
    if (!narrowingOnly && !ownTime) {
      const kept = saveParams ?? finalParams, agentKey = agentOnJob(finalAction, kept), before = agentOnJob(existing?.action, existing?.params);
      if (before && before !== agentKey && !isAdmin(user)) await assertMayAsk(before, actorId);
      //  #6933 — 반복해서 도는 일은 맡을 에이전트를 정해야 새로 만든다. 담당 없이 이미 돌던 예약은 그대로 고칠 수 있다.
      const unassigned = !!existing && existing.action === finalAction && !existing.run_once && !before;
      if (!agentKey && !unassigned && byAgent(finalAction) && !(input.run_once ?? existing?.run_once)) await assertAssigned();
      if (agentKey) {
        if (kept.agent_key !== agentKey) saveParams = { ...kept, agent_key: agentKey };   // 앞뒤 빈칸을 떼어 저장한다 — «맡은 업무»와 물러날 때의 검사가 저장된 글자 그대로 찾는다
        if (!(await assertMayAsk(agentKey, actorId))) throw new HttpError(400, `에이전트 '${agentKey}' 가 없습니다`);
        //  돌리는 사람이 맡길 수 없으면 저장해도 돌 때마다 실패한다.
        const runner = newTarget ? String(kept.requester ?? "") : await (await import("../scheduler/actions/_headless.js")).resolveJobRunner(kept.requester, existing ? existing.created_by : actorId);
        if (runner && !(await (await import("../v6/record/session-agent.js")).mayAskAgent(agentKey, runner))) throw new HttpError(400, `이 작업을 실행하는 사람(${runner})은 에이전트 '${agentKey}' 에게 일을 맡길 수 없어, 저장해도 실행되지 않습니다. 실행하는 사람(params.requester)을 바꾸거나, 그 사람도 맡길 수 있게 에이전트의 책임자가 정해야 합니다`);
      }
    }

    //  다른 종류로 바뀐 것은 새로 만들지 않는다. 이미 있는 예약은 고치고 켜고 끌 수 있다.
    const replaced = input.action && input.action !== existing?.action && jobDefinition(input.action)?.replaced;
    if (replaced) throw new HttpError(400, `${replaced.why} (action: ${replaced.by})`);

    //  #6830 — 시간 상한. 받을 수 없는 값을 그대로 저장하면 말없이 60분에서 끊긴다.
    if (finalAction === "agent_headless" && inputParams && "timeout_min" in inputParams) {
      const min = runLimitMin(inputParams.timeout_min), { timeout_min: _was, ...rest } = saveParams ?? inputParams;
      if (min === undefined) throw new HttpError(400, `시간 상한(timeout_min)은 1분부터 ${RUN_LIMIT_MAX_MIN}분까지 정할 수 있습니다`);
      saveParams = min === null ? rest : { ...rest, timeout_min: min };
    }

    //  #6933 — 앱 호출 · 슬랙 호출과 같은 실행 기간 · 제외일 · 하루 상한. 반복 예약에만 건다.
    if (finalAction === "agent_headless" && (inputParams || input.run_once === true)) {
      //  위탁은 시킨 사람의 도구를 그대로 쓴다. 고른 것처럼 저장해 두면 실제로는 모두 쓴다.
      if (inputParams && "tools" in inputParams) throw new HttpError(400, "이 예약은 실행하는 사람의 도구를 그대로 씁니다. 도구를 고르려면 에이전트의 업무로 등록하세요(agent_duty_set의 execution.tools)");
      const ruled = ruledParams(saveParams ?? finalParams, input.run_once ?? !!existing?.run_once);
      if (ruled.issue) throw new HttpError(400, ruled.issue);
      if (inputParams) saveParams = ruled.params;
    }

    if (!existing) {
      if (!input.action) throw new HttpError(400, "신규 잡은 action 이 필요합니다");
      const job = await insertCronJob({
        id, label: input.label ?? null, action: input.action, params: JSON.stringify(saveParams ?? {}),
        interval_sec: input.interval_sec ?? 600, cron_expr: cronVal,
        enabled: input.enabled ?? null, note: input.note ?? null, run_once: input.run_once ?? null,
        max_fail_streak: input.max_fail_streak ?? null, actor,
      });
      return { job, ...(await firstRunOf(job)) };
    }
    const job = await updateCronJob({
      id, label: input.label ?? null, action: input.action ?? null,
      params: saveParams != null ? JSON.stringify(saveParams) : null,
      interval_sec: input.interval_sec ?? null, cron_provided: cronProvided, cron_expr: cronVal,
      enabled: input.enabled ?? null, note: input.note ?? null, run_once: input.run_once ?? null,
      max_fail_streak: input.max_fail_streak ?? null, actor,
    }, existing);
    return { job, ...(await firstRunOf(job)) };
  },
};

const cronDelete: Capability = {
  name: "cron_delete",
  title: "스케줄 잡 삭제",
  description:
    "스케줄 잡을 삭제한다. ⚠ 시드 기본 잡(refresh-all-domainmap)은 삭제해도 재부팅 시 시드(ON CONFLICT DO NOTHING)가 다시 만든다 — 끄려면 cron_set 으로 enabled=false.",
  scope: "memory",
  input: { id: z.string() },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/cron/:id/delete"], parse: (req) => ({ id: req.params?.id }) }],
  },
  handler: async (input: any, user: any, ctx: any) => {
    const id = parseCronId(input.id);
    //  #6097 — 노드를 지정한 잡은 그 노드 주인 · 관리자 · 잡의 의뢰자만 지운다(좁히는 방향). node_action 은 노드 화면의 몫이지만
    //   지우는 것은 끄는 것과 같은 방향이라 같은 판정으로 연다.
    const job = await getCronJobState(id);
    if (!job) return { deleted: false, id };
    await assertPinHandle(job, user, ctx, "narrow");
    return { deleted: await deleteCronJob(id, job), id };
  },
};

/** 증류 잡이 아니면 거절한다 — 모르는 값을 조용히 넘기면 시범 삼아 준 값이 안 듣고 그냥 돈다. */
async function distillJob(id: string): Promise<{ action: string; params: Record<string, unknown> | null; created_by: string | null }> {
  const job = await getCronJobState(id);
  if (!job) throw new HttpError(404, `잡 '${id}' 이(가) 없습니다`);
  if (!DISTILL_ACTIONS.has(job.action)) throw new HttpError(400, `증류 설정은 증류 예약에만 쓸 수 있습니다. ${id} 예약은 증류 예약이 아닙니다.`);
  return job;
}

const cronRunNow: Capability = {
  name: "cron_run_now",
  title: "스케줄 잡 즉시 실행",
  description: "스케줄 잡을 주기와 무관하게 지금 1회 실행(온디맨드 'refresh now'). 결과 요약 반환. 이미 실행 중이면 skip. " +
    "⚠ 증류 잡(distill_sources·distill_sources_headless)을 업무 지정 없이 돌리면 켜진 업무뿐 아니라 **맡은 업무가 없는 자료도 기본 기준으로 함께 나간다**. " +
    "시범 실행이면 먼저 cron_run_plan 으로 무엇이 나가는지 보고, 업무 몫만 돌리려면 lanes_only=true 로 실행한다. " +
    "증류 잡은 다른 증류 잡이 배치를 내는 중이면 최대 1분 기다리고, 그래도 차례가 안 오면 실행하지 않고 status=skipped 로 돌아온다.",
  scope: "memory",
  input: {
    id: z.string(),
    lanes_only: z.boolean().optional().describe("증류 잡 전용 — 이번 1회는 켜진 업무 몫만 낸다. 맡은 업무가 없는 자료는 빠진다(잡 설정은 안 바뀌고, 켜 둔 자동 실행은 다음 주기에 그 자료를 낸다). 증류가 아닌 잡에 주면 400."),
  },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/cron/:id/run"], parse: (req) => ({ id: req.params?.id, lanes_only: (req.body as { lanes_only?: unknown } | undefined)?.lanes_only === true }) }],
  },
  handler: async (input: any, user: any, ctx: any) => {
    const id = parseCronId(input.id);
    //  #6097 — node_action 은 [정리](미리보기 → 승인) 를 쓴다 —
    //   즉시 실행은 곧 적용이라 «미리 보고 고른 것만 지운다» 를 건너뛴다.
    const state = await getCronJobState(id);
    if (!state) {
      if (input.lanes_only === true) throw new HttpError(404, `잡 '${id}' 이(가) 없습니다`);
      // 없는 일정을 다시 읽어 그 사이 새로 생긴 같은 번호의 작업을 실행하지 않는다.
      return { status: "error", summary: { error: "no such cron job: " + id } };
    }
    if (state.action === "node_action") throw new HttpError(400, "저장 공간 정리는 여기서 바로 실행할 수 없습니다. [고급 설정]의 [내 컴퓨터]나 [컴퓨터]에서 [미리 보기]를 누른 뒤 [정리]를 눌러 주세요.");
    await assertMayRun(state, user, ctx);
    if (input.lanes_only === true && !DISTILL_ACTIONS.has(state.action))
      throw new HttpError(400, `증류 설정은 증류 예약에만 쓸 수 있습니다. ${id} 예약은 증류 예약이 아닙니다.`);
    return runCronById(id, input.lanes_only === true ? { lanes_only: true } : undefined, state);
  },
};

//  (#5235) ⚠ 미리보기를 cron_run_now 의 인자로 얹지 **않는다**. 옛 코어는 모르는 인자를 떨구고 그 요청을 실제 실행으로 처리한다 —
//   배포·롤백 중 새 화면이 옛 게이트웨이를 만나면 «무엇이 나가는지 보려던» 호출이 곧 배치 접수가 되고, 확인창 없이 기본 기준 배치가 나간다.
//   안전장치가 그 사고를 일으키는 셈이다. 이름이 다르면 옛 코어는 없는 도구·404 로 멈추고 화면은 실행하지 않는다.
//   다른 동작은 다른 이름으로(apps/builtin/distill/server/tools/classifiers.ts 머리말 · #4194).
const cronRunPlan: Capability = {
  name: "cron_run_plan",
  title: "증류 잡 실행 계획",
  description: "증류 잡(distill_sources·distill_sources_headless)을 지금 돌리면 무엇이 나갈지만 돌려준다 — 접수하지 않고 AI 도 안 부르며 잡 기록도 안 바뀐다. " +
    "plan.lanes = 업무별 이번 배치 · plan.unassigned = 맡은 업무가 없어 기본 기준으로 나갈 자료(sources 이번 · total 앞으로 나갈 전체, 없으면 null) · plan.notice · plan.skipped(안 도는 이유) · plan.lane_errors(배치 준비에 실패해 이번에 빠질 업무 — 나머지 업무는 그대로 나간다). " +
    "plan.runs = 배치마다 누구의 권한(runner)으로 무엇이(by: ai 새 세션 · lively 라이블리 AI · session 켜 둔 세션) 도는지와 앞선 배치가 남아 이번에 빠지는지(busy). null 은 여기서 알 수 없는 값이다. " +
    "plan.agent = 증류를 맡은 에이전트 · plan.recipient = 결과가 남는 곳 · cost = 어느 AI 계정부터 쓰는지. " +
    "판정은 실행과 같은 코드다. 증류가 아닌 잡이면 400, 없는 잡이면 404. agent_headless 예약은 run_settings_preview(purpose=schedule, simulation.cron_id)로 확인한다.",
  scope: "memory",
  input: {
    id: z.string(),
    lanes_only: z.boolean().optional().describe("true 면 cron_run_now 를 lanes_only 로 돌렸을 때의 계획을 본다"),
  },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/cron/:id/run-plan"], parse: (req) => ({ id: req.params?.id, lanes_only: req.query?.lanes_only === "true" }) }],
  },
  handler: async (input: any) => {
    const id = parseCronId(input.id);
    const job = await distillJob(id);
    const params = { ...(job.params ?? {}), ...(input.lanes_only === true ? { lanes_only: true } : {}) };
    const plan = await askApp("distill.runPlan", { action: job.action, params, createdBy: job.created_by });
    if (!plan) throw new HttpError(409, "증류 앱이 꺼져 있어 이 예약은 결과를 만들지 않습니다. 앱 목록에서 증류를 켜면 다시 실행됩니다.");
    return { id, action: job.action, plan, cost: (await import("../node/sandbox-task.js")).sandboxAvailable()
      ? "담당 에이전트, 웍스, 실행하는 사람의 AI 계정 순으로 사용합니다. 어느 계정인지는 실행할 때 정합니다."
      : "실행하는 사람의 AI 계정을 먼저 사용합니다. 한도나 로그인 때문에 멈추면 담당 에이전트와 웍스의 AI 계정으로 이어갑니다." };
  },
};

export const cronCapabilities: Capability[] = [cronList, cronSet, cronDelete, cronRunNow, cronRunPlan];
