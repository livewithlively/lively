// #6685 · #6705. 실행 중인 세션이 자기 CPU·메모리를 조회하고, 늘리고, 줄이고, 돌려준다.
//  x-lively-session은 세션을 찾는 힌트다. 권한과 도는 자리는 게이트웨이의 장부로 판정한다.
//  실행기를 새로 띄우지 않는다. 실행 중에 바꿀 수 없는 요청은 #6706의 인계에 넘겨 턴이 끝난 뒤 새 사양으로 잇는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http/rest-util.js";
import { getSessionState } from "../sessions/session-state.js";
import { normalizeSessionKind } from "../sessions/session-kind.js";
import { foreignSessionCaller } from "./nested-caller.js";
import { isHumanSurface } from "./record-identity.js";
import { effectiveSessionMemoryPolicy, type SessionMemoryPolicy } from "../sessions/session-memory-policy.js";
import { getRuntimeConfig } from "../org/store/runtime-config.js";
import { inId } from "../agent-runtime/plan.js";
import { itemsPool, one } from "../db/client.js";
import { tenantSlug } from "../terminal/catalog.js";
import { createKeyedSerializer } from "../terminal/restore-adopt.js";
import { tmuxInSessionContainer } from "../terminal/session-tmux.js";
import { localSessionResources, type ResourceReport, type ResourceRequest } from "../terminal/local-resources.js";
import { isSessionHostNode, nodeOnline, nodeRpc, nodeSupports } from "../node/registry.js";
import type { SpecRate } from "./delivery/plan-gate.js";

const input = {
  action: z.enum(["inspect", "resize", "release"]).describe("inspect=조회 · resize=늘리거나 줄이기 · release=기본 사양으로 돌려주기"),
  version: z.string().regex(/^[a-f0-9]{32}$/).optional().describe("resize·release에 직전 응답의 version을 넣는다."),
  cpus: z.number().finite().min(0.01).max(1024).optional().describe("목표 CPU 코어 수. 바꾸지 않으려면 생략한다."),
  memMb: z.number().int().min(1).max(1048576).optional().describe("목표 메모리 상한(MiB). 바꾸지 않으려면 생략한다."),
};
type Request = z.infer<z.ZodObject<typeof input>> & { /** 사람이 화면에서 골랐다. */ chosen?: true };

/** 자원을 바꿀 실행. node가 있으면 그 컴퓨터에서 돈다. */
export interface ResourceSeat { session: string; node: string | null; run: string | null }

type Job = { session: string; node: string | null; live: boolean };
/** 이 토큰을 받은 작업. live는 지금 도는 중인가이고, 등록 실행이면 실행 번호까지 같아야 한다. */
export async function tokenJob(prefix: string, runId: number | null, pool: Parameters<typeof one>[0] = itemsPool): Promise<Job | null> {
  const row = await one(pool, `SELECT j.session_id, j.node_id, coalesce(j.status='running' AND NOT j.cancel_requested
        AND CASE WHEN $2::bigint IS NULL THEN j.run_segment IS NULL ELSE r.id=$2 AND r.ended_at IS NULL AND s.state<>'ended' END, false) AS live
      FROM org_agent_job j LEFT JOIN org_agent_run_segment s ON j.run_segment=s.id LEFT JOIN org_agent_run r ON r.id=s.run_id
    WHERE left(j.mcp_token_hash,12)=$1 ORDER BY live DESC, j.id DESC LIMIT 1`, [prefix, runId]);
  return row ? { session: String(row.session_id ?? ""), node: typeof row.node_id === "string" ? row.node_id : null, live: row.live === true } : null;
}
/** 상시 세션은 세션 장부에 행이 없다. 등록부가 가리키는 지금 세션만 받는다. */
async function managedOwner(session: string): Promise<string | null> {
  const { managedAccount } = await import("../sessions/managed-sessions.js");
  const row = await one(itemsPool, "SELECT account FROM org_managed_session WHERE session_id=$1 AND enabled", [session]);
  return row ? managedAccount({ account: typeof row.account === "string" ? row.account : null }) : null;
}

type Row = { owner: string; kind?: string | null; node_id?: string | null; app_id?: string | null; exited_at?: string | null; superseded_by?: string | null };
export interface SeatDeps {
  session(id: string): Promise<Row | null | undefined>;
  job(prefix: string, runId: number | null): Promise<Job | null>;
  managed(id: string): Promise<string | null>;
  foreign: typeof foreignSessionCaller;
  /** 사람이 로그인한 화면에서 온 요청인가. */
  human: typeof isHumanSurface;
}
const live: SeatDeps = { session: getSessionState, job: tokenJob, managed: managedOwner, foreign: foreignSessionCaller, human: isHumanSurface };

/** 부른 쪽 자신의 실행을 찾는다. 남의 실행이나 이미 끝난 실행이면 403이다. */
export async function resourceSeat(user: LivelyUser, ctx: CapabilityCtx | undefined, d: SeatDeps = live): Promise<ResourceSeat> {
  const denied = () => new HttpError(403, "자신이 실행 중인 세션에서만 자원을 조정할 수 있습니다.");
  if (ctx?.nested || user.run?.grant) throw denied();
  const prefix = /^[a-f0-9]{12}$/.test(user.tokenHashPrefix ?? "") ? user.tokenHashPrefix! : null;
  const runId = user.run ? inId("r", user.run.run) : null;
  if (user.run && (!runId || !prefix)) throw denied();
  // 작업의 토큰은 그 작업 하나에만 발급된다. 등록 실행·사람이 맡긴 작업·앱의 AI 작업이 모두 여기서 갈린다.
  // 끝났거나 취소 중인 작업의 토큰은 여기서 끝낸다. 같은 사람의 다른 세션으로 넘어가지 않는다.
  const job = prefix ? await d.job(prefix, runId) : null;
  if (job) {
    if (!job.live || !/^job-[0-9]+-[0-9a-f]{8}$/.test(job.session)) throw denied();
    return { session: job.session, node: job.node, run: user.run?.run ?? null };
  }
  // 앱의 서버와 화면, OAuth로 붙은 바깥 AI에는 자기 실행이 없다. 앱의 토큰은 그 앱으로 연 세션의 AI가 부른 것만 받는다.
  if (user.run || user.appServer || user.oauthClientId || (user.appId && ctx?.source !== "mcp")) throw denied();
  const sid = ctx?.session ?? "";
  const seat = await ownSession(sid, user, d);
  if (!seat || await d.foreign(sid, ctx)) throw denied();
  return seat;
}

/** 이 사람이 주인이고 아직 도는 세션인가. 앱의 토큰이면 그 앱으로 연 세션이어야 한다. 아니면 null. */
async function ownSession(sid: string, user: LivelyUser, d: SeatDeps): Promise<ResourceSeat | null> {
  const me = user.userId || user.email;
  if (!me || !/^box-[a-zA-Z0-9_-]{1,60}$/.test(sid)) return null;
  const row = await d.session(sid);
  if (user.appId && row?.app_id !== user.appId) return null;
  if (!row) return await d.managed(sid) === me ? { session: sid, node: null, run: null } : null;
  if (row.owner !== me || row.exited_at || row.superseded_by) return null;
  // 로그인 창과 수집 실행은 서버가 크기를 정해 한 번 쓰고 끝낸다.
  if (["login", "collect"].includes(normalizeSessionKind(row.kind))) return null;
  return { session: sid, node: row.node_id ?? null, run: null };
}

/** 화면에서 고른 내 세션. 사람이 로그인해 부른 요청만 받는다. 실행 중인 AI는 자기 실행만 다루므로 이 길을 쓰지 않는다. */
export async function chosenSeat(sessionId: string, user: LivelyUser, ctx: CapabilityCtx | undefined, d: SeatDeps = live): Promise<ResourceSeat> {
  if (ctx?.nested || user.run || !await d.human(user, ctx)) throw new HttpError(403, "화면에서 로그인한 사람만 쓸 수 있습니다.");
  const seat = await ownSession(sessionId, user, d);
  if (!seat) throw new HttpError(404, "내가 연 실행 중인 세션이 없습니다.");
  return seat;
}

/**
 * 중앙에서 이 워크스페이스에 허용하는 최대치(순수). 세션 하나는 기본 상한의 두 배까지, 모든 세션이 기본보다 더 쥐는 예약의 합도 그만큼이다.
 *  늘린 몫은 전부 예약으로 잡히므로(브로커), 이 값이 한 워크스페이스가 공용 컴퓨터에서 더 차지할 수 있는 최대다.
 */
export function centralLimits(p: Pick<SessionMemoryPolicy, "per_session_max_mb" | "per_session_high_mb">): { memMb: number; extraMb: number } | undefined {
  const base = p.per_session_max_mb > 0 ? p.per_session_max_mb : p.per_session_high_mb;
  return base > 0 ? { memMb: base * 2, extraMb: base * 2 } : undefined;
}

/** 다른 노드의 브로커가 박동으로 알기 전까지, 이 게이트웨이가 방금 늘려 준 몫을 기억하는 시간. */
const HELD_MS = 120_000;
const grown = new Map<string, { mb: number; at: number }>();
const growing = createKeyedSerializer();
/** 이 워크스페이스의 다른 세션들이 기본보다 더 쥔 예약(MiB). 오래된 것은 브로커가 이미 안다. */
export function heldByOthers(tenant: string, session: string, nowMs = Date.now()): number {
  let sum = 0;
  for (const [key, g] of grown) {
    if (nowMs - g.at > HELD_MS) { grown.delete(key); continue; }
    if (key.startsWith(`${tenant}|`) && key !== `${tenant}|${session}`) sum += g.mb;
  }
  return sum;
}
/** 브로커가 답한 예약에서 이 세션이 더 쥔 몫을 기억한다. */
export function rememberHeld(tenant: string, session: string, r: ResourceReport, nowMs = Date.now()): ResourceReport {
  const mb = Number(r.requestMb) - Number((r.base as { requestMb?: number } | undefined)?.requestMb);
  if (Number.isFinite(mb)) { if (mb > 0) grown.set(`${tenant}|${session}`, { mb, at: nowMs }); else grown.delete(`${tenant}|${session}`); }
  return r;
}

export function assertRequest(q: Request): void {
  if (q.action !== "inspect" && !q.version) throw new HttpError(400, "먼저 inspect로 자원을 조회하세요.");
  if ((q.action === "resize") !== (q.memMb != null || q.cpus != null)) throw new HttpError(400, "resize에만 CPU나 메모리 목표치를 하나 이상 지정하세요.");
}

export type ResourcePlace = { place: { kind: "central" } | { kind: "node"; id: string }; cpus: number; memMb: number };
/** 실행 중에 바꿀 수 없는 요청을 잇는 길(#6706). 연결되기 전에는 사유만 알린다. */
export interface ResourceHandoff {
  respec(seat: ResourceSeat, user: LivelyUser, need: { cpus?: number; memMb?: number; reason: string; chosen?: true }): Promise<{ status: string; expiresAt?: number }>;
  places(seat: ResourceSeat, user: LivelyUser, need: { cpus?: number; memMb?: number }): Promise<ResourcePlace[]>;
}
let handoff: ResourceHandoff | null = null;
export function bindResourceHandoff(h: ResourceHandoff | null): void { handoff = h; }

/**
 * 못 바꾼 요청에 다음 길을 붙인다. 길을 못 찾아도 앞의 답은 그대로 돌려준다.
 *  사람이 연 대화는 턴이 끝난 뒤 새 사양으로 다시 연다. 등록 에이전트, 작업, 상시 세션은 다시 열어 잇지 못하므로 쓰는 양이 줄 때 적용한다(later).
 *  옮길 수 없는 대화도 그렇다. 기록을 남기지 않는 세션, 아직 대화 번호가 없는 새 세션, 앱으로 연 세션이다.
 */
export async function withNextStep(r: ResourceReport, seat: ResourceSeat, user: LivelyUser, q: Request, h = handoff, later?: () => Promise<ResourceReport>): Promise<ResourceReport> {
  const need = { ...(q.cpus != null ? { cpus: q.cpus } : {}), ...(q.memMb != null ? { memMb: q.memMb } : {}) };
  if (q.action !== "resize") return r;
  if (r.status === "restart-required") {
    const plan = h ? await h.respec(seat, user, { ...need, reason: String(r.reason ?? "restart-required"), ...(q.chosen ? { chosen: true as const } : {}) }).catch(() => null) : null;
    if (plan?.status === "reserved") return { ...r, appliesAt: "next-turn", handoff: "reserved", ...(plan.expiresAt ? { expiresAt: plan.expiresAt } : {}) };
    // 그사이 쓰는 양이 줄었으면 바로 적용된다. 미루기를 모르는 실행기는 다시 거절하므로 앞의 답이 남는다.
    const put = later && r.reason === "memory-in-use" && (!h || plan?.status === "unsupported") ? await later().catch(() => null) : null;
    if (put?.status === "releasing" || put?.status === "applied") return put;
    return plan ? { ...r, handoff: plan.status } : r;
  }
  if (!h || (r.status !== "limit" && r.status !== "capacity")) return r;
  const found = await h.places(seat, user, need).catch(() => []);
  return found.length ? { ...r, alternatives: [...(Array.isArray(r.alternatives) ? r.alternatives as ResourcePlace[] : []), ...found] } : r;
}

/**
 * 1시간에 쓰는 컴퓨팅 크레딧(순수). 기본 사양이면 1이고, 늘렸으면 CPU와 메모리 중 더 크게 늘린 쪽의 배수다. 늘리지 않고 작은 사양 안에서 돌면 small 이다.
 *  실제 차감은 계정 서버가 같은 식으로 한다(lvly-cloud sessionusage.ts creditRate). 기준(base)도 같은 브로커의 값이다. 바꿀 때는 함께 바꾼다.
 */
export function creditRate(r: Record<string, unknown>, small = 1): number {
  const base = (r.base ?? {}) as { cpus?: unknown; memMb?: unknown };
  const times = (a: unknown, b: unknown) => typeof a === "number" && typeof b === "number" && b > 0 && a > b ? a / b : 1;
  const grown = Math.max(times(r.memMb, base.memMb), times(r.cpus, base.cpus));
  return grown > 1 ? Math.round(grown * 100) / 100 : (r.small as { now?: unknown } | undefined)?.now === true ? small : 1;
}
/** 크레딧을 쓰는 중앙 세션의 답에 차감 속도를 붙인다. 사양을 모르는 답에는 붙이지 않는다. */
export function withCredit(r: ResourceReport, rate: SpecRate | null): ResourceReport {
  return rate && typeof r.memMb === "number" && r.base ? { ...r, credit: { perHour: creditRate(r, rate.small) } } : r;
}
const priced = async (r: ResourceReport): Promise<ResourceReport> =>
  withCredit(r, await import("./delivery/plan-gate.js").then((m) => m.specRate()).catch(() => null));

export const sessionResourceCapabilities: Capability[] = [{
  name: "session_resources", title: "현재 실행의 자원 조회와 조절",
  description: "지금 이 실행의 CPU와 메모리를 조회하고 바꾼다. 큰 빌드·시험·데이터 처리를 시작하기 직전이나, 메모리가 모자라 프로세스가 종료됐을 때(코드 137, oomKills 증가. lastKilled에 무엇이 끝났는지 있다) 쓴다.\n"
    + "순서: ① inspect로 지금 쓰는 양(usedMb, 파일 캐시를 빼면 heldMb), 상한(cpus·memMb), 예약(requestMb), 지금 받을 수 있는 최대치(available)를 본다. available.memMb가 memMb보다 작으면 이 컴퓨터에 남은 메모리가 그만큼뿐이다. 늘려도 더 쓰지 못하니 동시 실행 수를 줄이거나 일을 나눈다. ② 모자라면 직전 응답의 version과 목표값으로 resize한다. ③ 일이 끝나면 release로 돌려준다. "
    + "같은 프로세스에 바로 적용되며 세션을 다시 띄우지 않는다. 세션이 다시 뜨거나, 중앙에서 늘려 놓고 한 시간 쓰지 않으면 기본 사양으로 돌아가므로, 무거운 일을 시작할 때마다 다시 조회한다.\n"
    + "applied=적용함. stale=그사이 바뀌었으니 다시 조회한다. limit=허용된 최대치(ceiling)를 넘음. capacity=지금 여유가 없음. alternatives가 있으면 그 자리로 옮기면 받을 수 있다. "
    + "restart-required=실행 중에는 못 바꿈. 상한은 그대로다. appliesAt이 next-turn이면 이번 턴이 끝난 뒤 새 사양으로 이어진다. releasing=메모리는 아직 많이 쓰는 중이라 그대로 두었다(CPU는 적용했다). appliesAt이 when-free면 쓰는 양이 줄 때 targetMemMb로 저절로 줄고, null이면 다 쓴 뒤 다시 release한다. "
    + "reconcile-required나 통신 오류면 같은 변경을 반복하지 말고 먼저 조회한다.\n"
    + "enforced가 false면 걸린 상한이 없는 실행이다. host에 남은 양을 이미 쓸 수 있으니 늘릴 필요가 없다. "
    + "credit이 있으면 라이블리 서버의 실행이다. 늘린 만큼 컴퓨팅 크레딧이 빨리 줄어든다(credit.perHour가 1시간에 쓰는 크레딧, 기본 사양은 1). 필요한 만큼만 늘리고 일이 끝나면 바로 release한다. "
    + "small이 있으면 작은 사양으로 시작한 실행이다. heldMb가 small.memMb 안이면 크레딧을 덜 쓴다. 더 필요하면 상한(memMb)까지 그대로 쓰면 되고, 그만큼은 resize로 미리 늘리지 않는다. "
    + "lastEnd가 있으면 이 세션이 앞서 통째로 꺼진 까닭이다(processes=한꺼번에 띄운 프로그램이 너무 많음, memory=메모리가 모자람, crash=격리 실행 프로그램의 오류). "
    + "늘린 뒤에도 프로그램에 보이는 총 메모리는 visibleMemMb 그대로다. 총량으로 크기를 정하는 프로그램에는 직접 알려 준다(예: NODE_OPTIONS=--max-old-space-size=4096).",
  // 읽기전용은 지식·프로젝트에 적지 않는다는 뜻이다. 자기 실행의 상한은 거기에 들지 않으므로 읽기전용 세션도 쓴다.
  // 같은 까닭으로 맥락 권한도 묻지 않는다. 그 권한이 없는 앱과 구성원의 실행도 쓰고, 누구의 실행인지는 resourceSeat이 가린다.
  scope: null, mutates: false, input, expose: { mcp: true, rest: false },
  handler: async (q: Request, user: LivelyUser, ctx?: CapabilityCtx) => apply(q, await resourceSeat(user, ctx), user),
}, {
  name: "session_resources_of", title: "내 세션의 자원 조회와 조절(화면)",
  description: "로그인한 사람이 자기가 연 세션의 CPU와 메모리를 보고 바꾼다. 응답은 session_resources와 같다.",
  scope: "memory", input: { ...input, session_id: z.string().max(128) },
  expose: { mcp: false, rest: [
    { method: "GET", paths: ["/api/ui/terminal/sessions/:id/resources"], parse: (req) => ({ session_id: String(req.params?.id ?? ""), action: "inspect" }) },
    { method: "POST", paths: ["/api/ui/terminal/sessions/:id/resources"], parse: (req) => {
      const parsed = z.object(input).safeParse(req.body ?? {});
      if (!parsed.success) throw new HttpError(400, "자원 요청 형식이 올바르지 않습니다.");
      return { ...parsed.data, session_id: String(req.params?.id ?? "") };
    } },
  ] },
  handler: async ({ session_id, ...q }: Request & { session_id: string }, user: LivelyUser, ctx?: CapabilityCtx) => apply({ ...q, chosen: true }, await chosenSeat(session_id, user, ctx), user),
}];

/** 그 자리의 지금 사양. 누가 묻는지는 부르는 쪽(#6706 이동)이 이미 보았다. */
export const inspectSeat = (seat: ResourceSeat, user: LivelyUser): Promise<ResourceReport> => apply({ action: "inspect" }, seat, user);

async function apply(q: Request, seat: ResourceSeat, user: LivelyUser): Promise<ResourceReport> {
  assertRequest(q);
  const ask: ResourceRequest = { action: q.action, version: q.version, cpus: q.cpus, memMb: q.memMb };
  try {
    // 매니지드의 세션 호스트는 중앙 세션을 대신 다루는 노드다. 실제 자리는 중앙이므로 브로커로 간다.
    if (seat.node && !isSessionHostNode(seat.node)) {
      if (!nodeOnline(seat.node)) return { status: "unavailable", reason: "node-offline" };
      if (!nodeSupports(seat.node, "resources")) return { status: "unsupported", reason: "node-update-required" };
      const node = seat.node, send = (request: ResourceRequest) => nodeRpc<ResourceReport>(node, "resources", { id: seat.session, request });
      return await withNextStep(await send(ask), seat, user, q, undefined, () => send({ ...ask, whenFree: true }));
    }
    const policy = await effectiveSessionMemoryPolicy(() => getRuntimeConfig().then((c) => c.session_memory_policy));
    const tenant = tenantSlug();
    if (!tmuxInSessionContainer(tenant)) {
      // 작업은 세션과 다른 정책으로 뜬다. 그 실행면이 자기 정책을 기본값으로 쓴다.
      const report = seat.session.startsWith("job-") ? await (await (await import("../agent-jobs/surface.js")).jobSurface()).resources(seat.session, ask)
        : await localSessionResources(seat.session, { ...ask, policy: { highMb: policy.per_session_high_mb, maxMb: policy.per_session_max_mb } });
      return await withNextStep(report, seat, user, q);
    }
    if (q.action !== "resize") return await priced(rememberHeld(tenant!, seat.session, await localSessionResources(seat.session, ask)));
    // 이번 주 컴퓨팅을 다 썼으면 새 세션처럼 늘리기도 받지 않는다. 조회와 반환은 언제나 된다.
    const { assertCloudCompute } = await import("./delivery/plan-gate.js");
    await assertCloudCompute();
    // 노드가 달라도 워크스페이스 한도를 함께 지키도록, 이 워크스페이스의 변경을 차례로 보내고 앞에서 늘어난 몫을 함께 알린다.
    const send = (request: ResourceRequest) => growing.run(tenant!, async () => rememberHeld(tenant!, seat.session, await localSessionResources(seat.session,
      { ...request, limits: { ...centralLimits(policy), heldMb: heldByOthers(tenant!, seat.session) } })));
    return await priced(await withNextStep(await send(ask), seat, user, q, undefined, () => send({ ...ask, whenFree: true })));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(503, "실행기의 적용 결과를 확인할 수 없습니다. inspect로 다시 조회하세요.");
  }
}
