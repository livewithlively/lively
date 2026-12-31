// 에이전트 기록(#5827)의 호출 신원 — 이 요청이 «어느 표면에서 · 어느 구성원이 · 어느 에이전트로» 부른 것인가.
//  기록 서비스(v6/record)는 이 판정을 받아서만 돈다. 판정은 여기 한 곳에서 한다(MCP · REST 가 같은 규칙).
//
// ── 표면 ────────────────────────────────────────────────────────────────────────────────────────
//  'mcp'  세션의 AI 가 불렀다. MCP 요청 전부와, 사람의 화면에서 오지 않은 REST(스크립트 · 앱 서버 · 작업)가 여기 든다.
//  'web'  사람이 화면에서 눌렀다. 변경안의 판정 · 검토 확정 · 사람의 평가 · 질문의 답 · 계산법 확인 · «바로 확정» 은 이 표면에서만 된다.
//
// ── 사람의 화면인가(isHumanSurface) ─────────────────────────────────────────────────────────────
//  ① 웹 로그인(쿠키) 세션 — 사람 구성원만 받는 자격이다(auth/sessions.ts).
//  ② 데스크톱 앱 — 쿠키가 아니라 그 컴퓨터의 로그인 토큰으로 인증한다(desktop/preload/web.cjs 가 CLI 토큰을 화면에 넣는다).
//     그래서 «화면이 보낸 요청»(x-lively-client: web-ui) 이고 «사람이 자기 컴퓨터를 연결해 받은 로그인 토큰»일 때 받는다.
//     로그인 토큰의 이름표는 둘이다 — device-cli(코어의 기기 로그인 · 셀프호스팅) · «라이블리 데스크톱»(매니지드 관제의 클라우드 로그인).
//     세션 · 작업 · 중앙 박스 · 앱 · OAuth 토큰은 AI 가 쥐는 자격이라 이름표에서 걸러진다.
//  ⚠ ②의 남는 틈: 화면 표식은 요청 머리글이라 스크립트도 흉내 낼 수 있고, 로그인 토큰은 그 컴퓨터의 AI 세션도 읽을 수 있다.
//     즉 자기 컴퓨터에서 도는 AI 가 토큰을 읽어 표식까지 지어 보내면 통과한다. 데스크톱 앱에서 판정을 받기로 하면서 치르는 값이다
//     (2026-12-01 결정 — 채널 허용 설정 channel-policy.ts 의 «쿠키 세션만» 과 다른 선택이다). 그래서 판정마다 어느 표면으로 왔는지를 남긴다(viaOf).
//
// ── 에이전트 ────────────────────────────────────────────────────────────────────────────────────
//  실행은 실행 원장과 작업에 기록한 신원을 쓰고, 일반 대화는 명시적 배정 또는 웍스 기본 담당을 따른다.
//  앱 연결을 신원으로 해석하지 않으며 사람 화면에서는 에이전트로 기록하지 않는다.
import { ownWorkRequest } from "../v6/record/conversation-agent.js";
import { answerReader } from "../v6/record/run-setup.js";
import type { LivelyUser } from "../context.js";
import type { CapabilityCtx } from "./types.js";
import { isAdmin } from "./principal.js";
import { WEB_UI_CLIENT } from "./writing-style.js";
import { itemsPool } from "../db/client.js";
import { canAttach } from "../terminal/terminal-sessions.js";
import { executionSessionProject } from "../v6/execution-session-store.js";
import { resolveSourceViewer } from "../v6/source-store.js";
import { RecordError, type RecordCallCtx, type SessionRead, type Surface } from "../v6/record/service.js";
import { directPersonRequest, matchesSessionCredential, matchesSessionHarness } from "./session-agent-access.js";

/**
 * 사람이 자기 컴퓨터를 연결해 받는 로그인 토큰의 이름표.
 *  · "device-cli" — 코어의 기기 로그인(org/auth/device-auth.ts — lively login · 셀프호스팅에 붙은 데스크톱 앱).
 *  · "라이블리 데스크톱" — 매니지드의 클라우드 로그인(매니지드 관제가 사람의 승인 뒤 굽는다).
 *   매니지드에서 데스크톱 앱이 받는 토큰은 이것이다. 빠뜨리면 데스크톱 앱에서 누른 판정이 «세션의 AI» 로 읽혀 거절된다(2026-12-01 실측).
 *  둘 다 사람이 화면에서 승인한 뒤에만 나온다(세션 · 훅 · 노드 · 앱 토큰은 다른 이름표다). 화면 표식(web-ui)도 함께 본다(isHumanSurface).
 */
const HUMAN_LOGIN_LABELS: ReadonlySet<string> = new Set(["device-cli", "라이블리 데스크톱"]);

/** 이 토큰이 사람이 자기 컴퓨터를 연결해 받은 로그인 토큰인가 — 지문 앞자리로 토큰 행을 찾아 이름표를 본다(판정 요청에서만 부른다). */
export async function isPersonalLoginToken(user: LivelyUser): Promise<boolean> {
  const prefix = user.tokenHashPrefix;
  if (!prefix || !/^[0-9a-f]{12,64}$/.test(prefix)) return false;
  const rows = (await itemsPool.query(
    `SELECT label, member_id, client_id, app_id FROM auth_token WHERE token_hash LIKE $1 || '%' AND revoked_at IS NULL`, [prefix])).rows as
    Array<{ label: string | null; member_id: string | null; client_id: string | null; app_id: string | null }>;
  //  앞자리가 겹치는 토큰이 둘이면 전부 사람의 로그인 토큰이어야 한다(닫힌 쪽).
  return rows.length > 0 && rows.every((r) => HUMAN_LOGIN_LABELS.has(String(r.label)) && r.member_id === user.userId && !r.client_id && !r.app_id);
}

/** 이 요청이 사람의 화면에서 온 것인가(머리말 «사람의 화면인가»). */
export async function isHumanSurface(user: LivelyUser | undefined, ctx: CapabilityCtx | undefined): Promise<boolean> {
  if (!user?.userId || ctx?.source === "mcp") return false;
  if (user.sessionCredential || !directPersonRequest(user, ctx)) return false;
  if (user.tokenSource === "session") return true;
  if (user.tokenSource !== "db" || ctx?.client !== WEB_UI_CLIENT) return false;
  return isPersonalLoginToken(user);
}

/**
 * 앱 토큰으로 도는 작업에 적힌 에이전트가 지금도 그 작업의 신원인가 — 이어진 구성원이 활성이고, 작업을 접수한 앱의 요청을 여전히 받는지로 본다.
 *  예전 담당 앱(agent.app_id)은 보지 않는다. 그 관계는 requesters 로 옮겼다(v6/schema/record.migrateAgentRequesters). 구성원이 아직 없으면 실행 때처럼 여기서 잇는다.
 */
async function stampedAgentStands(key: string, appId: string): Promise<boolean> {
  const a = (await itemsPool.query(`SELECT requesters FROM agent WHERE key = $1 AND stage <> 'retired'`, [key])).rows[0] as { requesters: unknown } | undefined;
  if (!a) return false;
  const [{ appMayCall, effectiveRequesters }, { agentRunMember }, { getMember }] = await Promise.all([
    import("../v6/record/agent-spec.js"), import("../v6/record/agent-member.js"), import("../org/store/members.js")]);
  if (!appMayCall(effectiveRequesters(a.requesters), appId)) return false;
  const member = await agentRunMember(key);
  return !!member && (await getMember(member))?.state === "active";
}

/**
 * #5827 1단계 — 에이전트 구성원의 작업 토큰(도구 상한 · 앱 없음)이면 그 구성원에 이어진 에이전트와 그 작업. 아니면 null.
 *  살아 있는 작업 행(그 에이전트가 박힌 · 이 토큰의 지문)이 있어야 받는다 — 상한 없는 토큰 · 끝난 작업의 토큰으로 «에이전트로» 적지 못하게(격리 리뷰 R1 F5).
 */
async function agentMemberJob(user: LivelyUser): Promise<{ key: string; stage: string; jobId: number | null } | null> {
  if (user.appId || user.toolCeiling == null || !user.userId) return null;
  const { agentOfMember } = await import("../v6/record/agent-member.js");
  const a = await agentOfMember(user.userId);
  if (!a) return null;
  const prefix = user.tokenHashPrefix;
  if (!prefix || !/^[0-9a-f]{12,64}$/.test(prefix)) return { key: a.key, stage: a.stage, jobId: null };
  const row = (await itemsPool.query(
    `SELECT id FROM org_agent_job j WHERE j.status IN ('starting','running') AND j.mcp_token_hash LIKE $1 || '%' AND to_jsonb(j)->>'record_agent' = $2 ORDER BY id DESC LIMIT 1`,
    [prefix, a.key])).rows[0] as { id?: string | number } | undefined;
  return { key: a.key, stage: a.stage, jobId: row?.id != null ? Number(row.id) : null };
}

/**
 * 실행 토큰(#6666)이면 그 실행의 에이전트 — 실행이 끝났으면 던진다(끝난 실행의 토큰으로 기록을 남기지 못하게).
 *  본인과의 1:1 대화에서 그 사람의 권한으로 도는 실행이면 그 사람이 조종하는 것으로 적는다(결정권의 바로 확정을 쓰지 않는다 — steered_by).
 */
async function runAgentOf(user: LivelyUser): Promise<{ key: string; stage: string; steeredBy: string | null; asker: string | null; self: boolean; reader: string | null } | null> {
  if (!user.run) return null;
  const { loadRun, agentById } = await import("../v6/record/run-store.js");
  const run = await loadRun(user.run.run);
  const a = run && !run.closed ? await agentById(run.agentId) : null;
  if (!run || !a || run.identity.memberId !== user.userId) throw new RecordError("forbidden", "이 실행은 끝났다 — 끝난 실행으로는 기록을 적지 않는다");
  return { key: String(a.key), stage: String(a.stage), steeredBy: run.identity.kind === "member" ? run.identity.memberId : null,
    //  사람이 말로 맡긴 실행일 때만 — 정기 업무 · 신호 · 앱의 부탁에는 지금 부탁하는 본인이 없다.
    asker: run.requester.trigger === "message" || run.requester.trigger === "manual" ? run.requesterMember : null,
    //  누가 일정을 바꾸라고 말한 것이 아니다 — 정한 때에 돌았거나, 사람이 라이블리 화면에서 «지금 깨우기» 를 눌렀을 뿐이다(#6802).
    //   ⚠ manual 만 보면 안 된다 — 메신저에서 업무를 깨우는 사람의 글도 manual 이다(messenger/inbound.startTask · org/bridge/agent). 화면의 사람은 라이블리의 증명된 신원이다(agent-runtime/work.personHere).
    self: ownWorkRequest(run.requester, String(a.key), run.mode, run.identity.kind),
    reader: answerReader(run.requester, run.audience, String(a.key)) };
}

/** 이 요청의 에이전트 작업 번호 — 작업 토큰의 지문 앞자리로 찾는다(자율 실행의 MCP 요청에는 세션 머리글이 없다). */
async function agentJobIdOf(user: LivelyUser): Promise<number | null> {
  const prefix = user.tokenHashPrefix;
  if (!user.appId || !prefix || !/^[0-9a-f]{12,64}$/.test(prefix)) return null;
  const row = (await itemsPool.query(
    `SELECT id FROM org_agent_job WHERE app_id = $1 AND status IN ('starting','running') AND mcp_token_hash LIKE $2 || '%' ORDER BY id DESC LIMIT 1`,
    [user.appId, prefix])).rows[0] as { id?: string | number } | undefined;
  return row?.id != null ? Number(row.id) : null;
}

/**
 * #5827 그 작업에 박힌 에이전트(org_agent_job.record_agent — agent-jobs/store.agentJobRecordAgent 와 같은 칸 · 칸이 아직 없으면 null).
 *  한 앱이 에이전트 여럿을 돌리므로, 작업 토큰이 기록 도구를 부르면 입력의 agent 가 아니라 실행에 박힌 에이전트로 적는다.
 */
async function jobRecordAgentOf(jobId: number): Promise<string | null> {
  try {
    const a = (await itemsPool.query(`SELECT record_agent AS a FROM org_agent_job WHERE id = $1`, [jobId])).rows[0]?.a;
    return typeof a === "string" && a !== "" ? a : null;
  } catch (e) {
    if ((e as { code?: string })?.code === "42703") return null;   // undefined_column — 마이그레이션 전
    throw e;
  }
}

const READ_HOW: Readonly<Record<string, SessionRead["how"]>> = { knowledge_get: "fetched", knowledge_search: "searched", knowledge_grep: "searched", knowledge_list: "searched" };
/**
 * 결정할 때 본 것 — 그 세션의 지식 찾기 기록(knowledge_search_log)에서 옮긴다: 이름으로 꺼낸 것은 fetched, 찾아서 받은 것은 searched,
 *  서버가 넣어 준 것(소환 — 도구 이름이 위 표에 없는 줄)은 injected. 마지막으로 정한 결정 뒤의 줄만, 지식마다 처음 한 번만 싣는다.
 *  ⚠ 그 기록은 세션이 부른 찾기만 남긴다(앱 토큰의 찾기는 남지 않는다 — capabilities/knowledge/shared.ts isSessionCall). 자율 실행의 «본 것» 은 인용(refs)으로만 채워진다.
 */
export async function sessionReadsOf(sessionId: string | null | undefined, member: string | null): Promise<SessionRead[]> {
  if (!sessionId || !member) return [];
  const since = (await itemsPool.query(`SELECT max(decided_at) AS at FROM decision WHERE session_id = $1 AND decided_at IS NOT NULL`, [sessionId])).rows[0] as { at?: Date | null } | undefined;
  const rows = (await itemsPool.query(
    `SELECT tool, q, names FROM knowledge_search_log
      WHERE session_id = $1 AND member = $2 AND ts > COALESCE($3::timestamptz, now() - interval '7 days') ORDER BY ts DESC LIMIT 60`,
    [sessionId, member, since?.at ?? null])).rows as Array<{ tool: string | null; q: string | null; names: string[] | null }>;
  const seen = new Set<string>(), out: SessionRead[] = [];
  for (const r of rows.reverse()) {
    const how = READ_HOW[String(r.tool ?? "")] ?? "injected";
    (r.names ?? []).slice(0, 10).forEach((name, n) => {
      if (!name || seen.has(name) || out.length >= 80) return;
      seen.add(name);
      out.push({ how, ref_kind: "knowledge", knowledge_name: name, query: r.q ? r.q.slice(0, 300) : null, rank: n + 1 });
    });
  }
  return out;
}

/** 바깥 판정(시험이 갈아 끼운다). */
export interface RecordIdentityDeps {
  /** 이 구성원이 그 세션에 들어갈 수 있나 — 세션 좌표는 머리글의 자기주장이라 확인하고서야 받는다(activity_log 와 같은 판정: 박스 세션 · 실행 세션). */
  sessionAllowed(sessionId: string, member: string): Promise<boolean>;
}
const LIVE_DEPS: RecordIdentityDeps = {
  sessionAllowed: async (sessionId, member) => (await canAttach(sessionId, member).catch(() => false))
    || !!(await executionSessionProject(sessionId, member).catch(() => null)),
};

export interface RecordCtxOpts {
  /** 입력의 agent는 조회 또는 변경할 대상을 가리킨다. 기록 신원은 서버가 확인한다. */
  askedAgent?: unknown;
  /** 그 세션의 지식 찾기 기록을 옮겨 싣는다(결정을 정할 때만) */
  withSessionReads?: boolean;
  /** 이 실행의 시작 글을 함께 읽는다(agent_brief 만) */
  withStartText?: boolean;
}

/** 요청 → 기록 서비스의 호출 맥락. */
export async function recordCtxOf(user: LivelyUser, ctx: CapabilityCtx | undefined, opts: RecordCtxOpts = {}, deps: RecordIdentityDeps = LIVE_DEPS): Promise<RecordCallCtx> {
  const member = user.userId || null;
  const surface: Surface = (await isHumanSurface(user, ctx)) ? "web" : "mcp";
  const claimed = ctx?.session ? String(ctx.session) : null;
  if (!matchesSessionCredential(user, claimed)) throw new RecordError("forbidden", "이 대화에서 발급한 자격으로는 다른 대화에 기록을 남길 수 없습니다.");
  const sessionId = claimed && member && (await deps.sessionAllowed(claimed, member)) ? claimed : null;
  const direct = directPersonRequest(user, ctx) && (!claimed || (!!sessionId && await matchesSessionHarness(ctx)));
  let agent: string | null = null;
  let agentJobId: number | null = null;
  let steeredBy: string | null = null;
  let reader: string | null = null;
  const inRun = surface === "mcp" ? await runAgentOf(user) : null;
  const own = surface === "mcp" && !inRun ? await agentMemberJob(user) : null;
  if (inRun) {
    if (inRun.stage === "retired") throw new RecordError("agent_stopped", `에이전트 '${inRun.key}' 는 물러났다`);
    if (typeof opts.askedAgent === "string" && opts.askedAgent && opts.askedAgent !== inRun.key)
      throw new RecordError("invalid", `이 실행은 에이전트 '${inRun.key}' 의 실행이다 — 다른 에이전트('${opts.askedAgent}')로 적지 못한다`);
    agent = inRun.key;
    steeredBy = inRun.steeredBy;
    reader = inRun.reader;
  } else if (own) {
    //  #5827 1단계 — 에이전트 구성원의 작업 토큰. 그 에이전트가 신원이다(입력 agent 로 다른 에이전트를 고르지 못한다).
    if (own.jobId == null) throw new RecordError("forbidden", `에이전트 '${own.key}' 의 작업이 끝났거나 이 토큰의 작업이 아니다 — 에이전트의 기록은 도는 작업에서만 적는다`);
    if (own.stage === "retired") throw new RecordError("agent_stopped", `에이전트 '${own.key}' 는 물러났다`);
    if (typeof opts.askedAgent === "string" && opts.askedAgent && opts.askedAgent !== own.key)
      throw new RecordError("invalid", `이 실행은 에이전트 '${own.key}' 의 실행이다 — 다른 에이전트('${opts.askedAgent}')로 적지 못한다`);
    agent = own.key;
    agentJobId = own.jobId;
    reader = "";   // 결과를 누가 볼지 작업에 적혀 있지 않다
  } else if (surface === "mcp") {
    if (user.appId) {
      //  #5827 작업 토큰이면 그 작업에 박힌 에이전트가 신원이다 — 입력 agent 로 같은 앱의 다른 에이전트를 고르지 못한다(고르면 거절).
      //   박힌 에이전트가 이 앱의 요청을 더 받지 않거나 멈췄거나 물러났으면 에이전트 없이 두지 않고 거절한다(누구의 기록인지 모른 채 쓰지 않게).
      const jobId = await agentJobIdOf(user);
      const stamped = jobId != null ? await jobRecordAgentOf(jobId) : null;
      if (stamped) {
        //  박힌 작업은 접수 때 그 앱에 묶여 있었다는 증거다 — 그 뒤 구성원이 이어졌어도(배포 전에 구운 작업 · 롤 창 · 옛 슬롯이 접수한 작업) 끝까지 적게 둔다.
        //   이어진 에이전트를 빼는 막기(R2 S4)는 박히지 않은 앱 토큰 · 세션 갈래에만 둔다(격리 리뷰 R3 N2). 이어진 에이전트의 새 작업은 앱 토큰을 받지 않는다(작업 토큰).
        if (!(await stampedAgentStands(stamped, user.appId))) throw new RecordError("forbidden", `이 실행은 에이전트 '${stamped}' 의 실행인데 그 에이전트가 멈췄거나 물러났거나, 앱 '${user.appId}' 의 요청을 더 받지 않는다`);
        if (typeof opts.askedAgent === "string" && opts.askedAgent && opts.askedAgent !== stamped)
          throw new RecordError("invalid", `이 실행은 에이전트 '${stamped}' 의 실행이다 — 다른 에이전트('${opts.askedAgent}')로 적지 못한다`);
        agent = stamped;
        agentJobId = jobId;
      } else {
        // 예전 앱 토큰은 작업에 저장한 담당이 없으면 누구의 결정권도 대신할 수 없다.
        if (jobId != null || opts.askedAgent) throw new RecordError("forbidden", "앱에서 업무를 맡길 담당을 지정해 다시 시작해 주세요.");
      }
    } else if (sessionId && member && direct) {
      const { effectiveSessionAgentOf } = await import("../v6/record/session-agent.js");
      const attached = await effectiveSessionAgentOf(sessionId, member);
      const asked = typeof opts.askedAgent === "string" && opts.askedAgent ? opts.askedAgent : null;
      // 다른 담당에게 피드백을 남기는 경우에는 사람이 직접 요청한 것으로 판정한다.
      if (attached && (!asked || asked === attached)) agent = attached;
      //  사람이 대화에서 에이전트로 일한다 — 기록은 그 에이전트의 이름으로 적히지만 결정권(바로 확정 · 판정)은 쓰지 않는다(격리 리뷰 4단계 R1 F1).
      if (agent) steeredBy = member;
    }
  }
  //  자료 공개범위를 거를지는 코어의 판정을 그대로 쓴다(공개범위 축이 꺼졌거나 긴급 열람 중이면 거르지 않는다). 구성원이 없는 호출은 거른다(닫힌 쪽).
  const srcAll = member ? (await resolveSourceViewer(member)) === null : false;
  return {
    surface, member, admin: isAdmin(user), agent,
    session_id: sessionId, agent_job_id: agentJobId, steered_by: steeredBy, reader,
    asker: inRun ? inRun.asker : direct && user.sessionCredential?.purpose !== "hook" ? member : null, self_run: inRun?.self ?? false, src_all: srcAll,
    session_reads: opts.withSessionReads && !user.appId ? await sessionReadsOf(sessionId, member) : [],
    ...(opts.withStartText && inRun && user.run ? { start_text: await (await import("../v6/record/run-store.js")).startTextOf(user.run.run) } : {}),
  };
}
