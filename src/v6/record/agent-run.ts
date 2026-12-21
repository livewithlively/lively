// 에이전트의 실행 — 설정(일하는 방식 · 손발 · 리듬)을 한 번의 실행으로 옮기는 DB 쪽(#5827 · 대표 결정 2026-12-01 «앱 판을 올리지 않고 바꾼다»).
//  · planAgentRun: 그 실행이 쓸 지시 · 도구 · 리듬 · 실을 피드백을 짓는다(ai-runs submitRun 의 agent_key 가 부른다). 앱 매니페스트를 고치지 않는다.
//  · markFeedbackDelivered: 실린 피드백에 그 실행 번호를 적는다(전달됨).
//  · syncRoutineCrons: 리듬을 정기 작업 행(org_cron 'agent:<key>:<리듬>')에 맞춘다 — 에이전트 변경안이 반영될 때(service.applyChange) 같은 트랜잭션에서.
//  · runsOfAgent: 그 에이전트의 실행 기록(한눈에 보기의 «행동»).
//  꼴 · 지시 글은 agent-spec.ts(순수). 실행 자체(작업 컨테이너 · 토큰)는 ai-runs · agent-jobs 가 맡는다.
import { itemsPool } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { logger } from "../../log.js";
import { agentRecordEnabled, AGENT_RECORD_APP_ID } from "./enabled.js";
import { composeRunInstructions, runCeiling, effectiveRequesters, appMayCall, personMayRequest, externalMayRequest, RUN_INSTRUCTIONS_MAX, type Routine } from "./agent-spec.js";
import type { Asker } from "./member-tools.js";
import { toolMeta, type Q, type Row } from "./service.js";
import { toolCandidates } from "../../mcp/mcp-surface.js";

const kst = (d: Date): string => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
const displayNameOf = async (id: string): Promise<string> =>
  String((await itemsPool.query(`SELECT display_name FROM org_member WHERE id = $1`, [id]).catch(() => ({ rows: [] }))).rows[0]?.display_name ?? id);

/**
 * 그 에이전트를 돌리는 앱 — 정했으면 그 앱, 안 정했으면 라이블리가 싣는 「에이전트」 앱(agent-record). 에이전트를 만드는 데 앱을 만들 필요가 없게.
 *  기본 앱의 울타리(동의받을 수 있는 도구)는 그 앱의 매니페스트 permissions.tools 다 — 기록 도구 · 지식 읽기 · 프로젝트 읽기 같은 회사 맥락 도구.
 *  슬랙 같은 바깥 연결이 필요한 에이전트는 그 연결을 가진 앱(예: 슬랙에 붙어 대화를 받는 앱)을 잇는다.
 */
export const runHostOf = (a: { app_id?: unknown }): string => (typeof a.app_id === "string" && a.app_id ? a.app_id : AGENT_RECORD_APP_ID);

/** 리듬 행의 id — 앱 설치의 'app:<앱>:<key>' 와 같은 앵커. 일반 크론 도구(cron_set)는 콜론 id 를 받지 않는다. */
export const routineCronId = (agentKey: string, routine: string): string => `agent:${agentKey}:${routine}`;
/** 리듬이 도는 단계 — 멈춤 · 물러남은 돌지 않는다(행은 남기고 끈다). */
const RUNS_IN: ReadonlySet<string> = new Set(["learning", "probation", "working"]);

export interface AgentRunPlan {
  key: string;
  name: string;
  appId: string;
  sponsor: string;
  instructions: string;
  /** 에이전트의 손발(null = 아직 정하지 않음 — 부르는 쪽이 그 앱 작업의 선언을 쓴다). 기본 기록 도구는 runCeiling 이 더한다. */
  tools: string[] | null;
  /** #6666 워크스페이스가 «필수 · 기본 켬» 으로 배정한 도구 — 손발을 정했든 아니든 더한다. 배정이 없으면 빈 목록(종전과 같다). */
  assignedTools: string[];
  routine: Routine | null;
  feedbackIds: number[];
  label: string;
  /** 일하는 방식을 적었나 — 안 적었으면(옮기기 전) 부르는 쪽이 그 앱 작업의 지시를 뒤에 붙인다. */
  hasInstructions: boolean;
  /** #5827 1단계 — 이어진 에이전트 구성원(이 실행의 신원). null = 칸이 아직 없는 롤 창(종전 갈래 — 책임자 · 앱 동의 · 앱 토큰). */
  memberId: string | null;
}

/**
 * 한 번의 실행을 짓는다. 거절은 HttpError 로 던진다 — 스위치 꺼짐 404 · 없는 에이전트 404 · 멈춤 · 물러남 409 · 그 앱의 에이전트가 아님 403 · 없는 리듬 404.
 *  appId 를 주면 그 에이전트를 돌리는 앱이어야 한다(앱 토큰이 다른 앱의 에이전트로 돌지 못한다). 주지 않으면 에이전트의 앱을 쓴다.
 */
export async function planAgentRun(agentKey: string, o: { appId?: string | null; routine?: string | null; trigger: "schedule" | "now" | "app" | "bridge"; now?: Date; wokenBy?: string | null; requester?: string | null; bridge?: { external: boolean; private: boolean; signal: boolean } }): Promise<AgentRunPlan> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
  const key = String(agentKey ?? "").trim();
  const a = (await itemsPool.query(`SELECT * FROM agent WHERE key = $1`, [key])).rows[0] as Row | undefined;
  if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`, { body: { code: "not_found" } });
  if (!RUNS_IN.has(String(a.stage))) throw new HttpError(409, `에이전트 '${key}' 는 지금 ${a.stage === "paused" ? "멈춤" : "물러남"} 상태라 돌지 않습니다`, { body: { code: "bad_state" } });
  const host = runHostOf(a);
  //  #5827 1단계 — 에이전트 구성원을 보장한다(구성원 없는 옛 에이전트도 첫 실행에 생긴다). 이어지면 에이전트는 그 신원으로 돈다(작업 토큰 — agent-jobs/live).
  //   앱이 부르면: 그 앱이 «부를 수 있는 앱» 이어야 하고, 앱이 실어 보낸 사람이 요청 관계(모두 · 그 사람 · 그 사람의 팀 · 책임자) 안이어야 한다.
  //   칸이 아직 없는 롤 창(null)은 종전 판정 그대로다(그 에이전트를 돌리는 앱만 — 격리 리뷰 R1 F8).
  const { agentRunMember } = await import("./agent-member.js");
  const memberId = await agentRunMember(key);
  if (memberId) {
    //  #5827 2단계 — 다리가 넘긴 글: 구성원이면 요청 관계 안이어야 한다. 바깥 사람(관리자가 다리 경로에서 켬)은 책임자가 요청 관계에 «바깥 사람» 을 넣었을 때만 받는다
    //   (두 열쇠 — 격리 리뷰 2단계 R1 F16). 봇 글 신호(리마인더 · 워크플로가 리듬을 깨움)는 사람 판정을 하지 않는다(요청자 = 에이전트 구성원 · 관리자가 경로를 정했다).
    if (o.trigger === "bridge") {
      const reqs = effectiveRequesters(a.requesters ?? null, a.app_id ?? null, AGENT_RECORD_APP_ID);
      if (o.bridge?.external) {
        if (!externalMayRequest(reqs)) throw new HttpError(403, `에이전트 '${key}' 는 라이블리 구성원이 아닌 사람의 요청을 받지 않습니다 — 책임자가 «요청할 수 있는 사람» 에 «바깥 사람» 을 넣어야 합니다`, { body: { code: "not_requester_external" } });
      } else if (!o.bridge?.signal) {
        const person = o.requester ?? null;
        if (!personMayRequest(reqs, person, person ? await teamsOfMember(person) : [], String(a.sponsor_member))) {
          throw new HttpError(403, `${person ?? "(알 수 없음)"} 님은 에이전트 '${key}' 에게 일을 맡길 수 있는 사람이 아닙니다 — 책임자가 «요청할 수 있는 사람» 을 넓혀야 합니다`, { body: { code: "not_requester" } });
        }
      }
    }
    if (o.trigger === "app") {
      const reqs = effectiveRequesters(a.requesters ?? null, a.app_id ?? null, AGENT_RECORD_APP_ID);
      if (!appMayCall(reqs, o.appId ?? null)) throw new HttpError(403, `앱 '${o.appId}' 는 에이전트 '${key}' 를 부를 수 있는 곳이 아닙니다 — 책임자가 «요청할 수 있는 사람» 의 «부를 수 있는 앱» 에 넣어야 합니다`, { body: { code: "not_requester_app" } });
      const person = o.requester ?? null;
      if (!personMayRequest(reqs, person, person ? await teamsOfMember(person) : [], String(a.sponsor_member))) {
        throw new HttpError(403, `${person ?? "(알 수 없음)"} 님은 에이전트 '${key}' 에게 일을 맡길 수 있는 사람이 아닙니다 — 책임자가 «요청할 수 있는 사람» 을 넓혀야 합니다`, { body: { code: "not_requester" } });
      }
    }
  } else if (o.trigger === "bridge") throw new HttpError(409, `에이전트 '${key}' 의 신원이 아직 없어 다리에서 부를 수 없습니다(배포 중)`, { body: { code: "not_ready" } });
  else if (o.appId && o.appId !== host) throw new HttpError(403, `에이전트 '${key}' 는 앱 '${host}' 가 돌립니다 — 앱 '${o.appId}' 는 이 에이전트로 실행하지 못합니다`, { body: { code: "not_this_app" } });
  const routines = Array.isArray(a.routines) ? (a.routines as Routine[]) : [];
  let routine: Routine | null = null;
  if (o.routine) {
    routine = routines.find((r) => r.key === o.routine) ?? null;
    if (!routine) throw new HttpError(404, `에이전트 '${key}' 에 리듬 '${o.routine}' 이(가) 없습니다 — 있는 리듬: ${routines.map((r) => r.key).join(", ") || "(없음)"}`, { body: { code: "not_found" } });
  }
  const sponsorName = String((await itemsPool.query(`SELECT display_name FROM org_member WHERE id = $1`, [a.sponsor_member]).catch(() => ({ rows: [] }))).rows[0]?.display_name ?? a.sponsor_member);
  //  피드백 표가 아직 없는 롤 창(42P01 — 새 게이트웨이가 마이그레이션보다 먼저 뜬다)에는 실을 피드백이 없다.
  let fb: Array<{ id: string | number; body_md: string; created_at: Date; author: string; author_member: string }> = [];
  try {
    fb = (await itemsPool.query(
      `SELECT f.id, f.body_md, f.created_at, f.author_member, COALESCE(m.display_name, f.author_member) AS author
         FROM agent_feedback f LEFT JOIN org_member m ON m.id = f.author_member
        WHERE f.agent_id = $1 AND f.delivered_run IS NULL ORDER BY f.id`, [a.id])).rows;
  } catch (e) {
    if ((e as { code?: string })?.code !== "42P01") throw e;
  }
  //  쓸 때만 관계를 보면 «모두» 일 때 · 배포 전 · 되돌린 판에서 쌓인 피드백이 관계를 좁힌 뒤에도 지시로 들어간다 — 실을 때 지금 관계 · 책임자로 다시 거른다.
  //   거른 것은 전달하지 않고 남긴다(관계를 다시 넓히면 실린다 — 격리 리뷰 R3 N7).
  if (fb.length) {
    const reqsNow = effectiveRequesters(a.requesters ?? null, a.app_id ?? null, AGENT_RECORD_APP_ID);
    const ok = new Map<string, boolean>();
    for (const f of fb) {
      if (!ok.has(f.author_member)) ok.set(f.author_member, personMayRequest(reqsNow, f.author_member, await teamsOfMember(f.author_member), String(a.sponsor_member)));
    }
    fb = fb.filter((f) => ok.get(f.author_member));
  }
  const now = o.now ?? new Date();
  const composed = composeRunInstructions({
    agent: { key: String(a.key), name: String(a.name), stage: String(a.stage), charter_md: a.charter_md ?? null, instructions_md: a.instructions_md ?? null },
    sponsorName, routine, trigger: o.trigger, nowText: kst(now), ...(o.trigger === "bridge" && o.bridge ? { bridge: o.bridge } : {}),
    feedback: fb.map((f) => ({ id: Number(f.id), author: f.author, at: kst(new Date(f.created_at)).slice(0, 10), body_md: f.body_md, bySponsor: f.author_member === a.sponsor_member })),
  });
  //  #6666 배정된 시작 문구 · 도구. 배정하지 않았으면 지시도 도구도 종전 그대로다 — 기본 에이전트만 «모두에게 가는 문구» 를 배정 없이 받는다.
  //   구성원이 아직 없는 롤 창이면 싣지 않는다.
  //   맡긴 쪽 — 정해 둔 업무는 에이전트 자신의 것이다(만든 변경안을 책임자가 판정했다). 봇 글이 깨운 신호는 누가 썼는지 모르므로 구성원이 맡긴 일로 보지 않는다.
  const asker: Asker = o.trigger === "schedule" || (o.trigger === "now" && !o.wokenBy) ? "itself"
    : o.trigger === "now" ? { member: o.wokenBy! } : o.requester && !o.bridge?.external && !o.bridge?.signal ? { member: o.requester } : "outside";
  const { openings, assignedTools } = memberId ? await assignedTo(key, Number(a.id), RUN_INSTRUCTIONS_MAX - composed.text.length - 2, { asker, memberId, agent: a }) : NOTHING_ASSIGNED;
  const text = openings ? `${composed.text}\n\n${openings}` : composed.text, feedbackIds = composed.feedbackIds;
  //  #5827 4단계 — 그 에이전트의 기억(주인 라벨 지식 — 에이전트 구성원이 볼 수 있는 것) · 스킬(주인 라벨 하네스 자산)을 지시 끝에 싣는다.
  //   구성원이 아직 없는 롤 창이면 싣지 않는다(누구의 눈으로 거를지 모른다).
  //   실행 지시 상한(RUN_INSTRUCTIONS_MAX) 안에서 남은 만큼만 싣는다(격리 리뷰 4단계 R1 F9 — 상한을 계산한 뒤에 덧붙였다).
  const extra = memberId ? await (await import("./session-agent.js")).agentMemorySkillsMd(key, memberId, { budget: RUN_INSTRUCTIONS_MAX - text.length - 2, where: "run" }).catch(() => "") : "";
  return {
    key: String(a.key), name: String(a.name), appId: host, sponsor: String(a.sponsor_member), instructions: extra ? `${text}\n\n${extra}` : text, memberId,
    tools: Array.isArray(a.tools) ? (a.tools as string[]) : null, assignedTools, routine, feedbackIds,
    //  책임자가 아닌 사람이 깨웠으면 그 사람을 이름표에 남긴다(관계 밖 관리자가 깨우면 요청자는 에이전트 구성원이라 이름표가 유일한 흔적이다 — record-run 머리말).
    label: `${a.name} · ${routine ? routine.title : o.trigger === "now" ? "지금 깨움" : "요청"}${o.wokenBy && o.wokenBy !== a.sponsor_member ? ` · ${await displayNameOf(o.wokenBy)} 깨움` : ""}`.slice(0, 120),
    hasInstructions: typeof a.instructions_md === "string" && a.instructions_md.trim() !== "",
  };
}

const NOTHING_ASSIGNED: { openings: string; assignedTools: string[] } = { openings: "", assignedTools: [] };
/** 이 에이전트에게 배정된 시작 문구의 절과 도구. 읽지 못하면 배정 없이 돈다 — 문구는 막는 장치가 아니고 도구는 줄어드는 쪽이라, 이것 때문에 정기 업무가 멈추지 않게 한다. */
async function assignedTo(key: string, agentId: number, room: number, by: { asker: Asker; memberId: string; agent: Row }): Promise<{ openings: string; assignedTools: string[] }> {
  try {
    const [{ chosenTexts, readDefaultAgent }, { runAssetsOf }, { openingsSection }, { toolRulesOf }, { memberTools }, { runOpenings }] = await Promise.all([
      import("./default-agent.js"), import("./run-assets.js"), import("./run-instructions.js"), import("../../org/store/harness-rules.js"), import("./member-tools.js"), import("../../org/delivery/publish.js")]);
    const base = await readDefaultAgent(), isDefault = base?.id === agentId;
    const [assets, rules, byDefault] = await Promise.all([runAssetsOf({ key, isDefault }, null), toolRulesOf({ agent: key }),
      isDefault && base?.likeMember ? memberTools({ asker: by.asker, as: { kind: "agent", memberId: by.memberId } }) : null]);
    const off = new Set([...rules.off, ...rules.forbid]), follows = byDefault ? [...byDefault.own, ...byDefault.shared].filter((t) => !off.has(t)) : [];
    //  배정한 뒤에 고를 수 없게 된 도구(관리 도구가 됨 · 사라짐)는 싣지 않는다.
    const can = rules.on.length ? await agentToolNames() : new Set<string>();
    //  채울 값(팀 · 분류 · 고정한 글)을 읽지 못했으면 적힌 글 그대로 싣는다 — 그것 때문에 문구와 도구가 함께 빠지지 않게.
    const own = assets.filter((x) => x.kind === "opening").map(({ id, body }) => ({ id, body }));
    const texts = await runOpenings(own, by.memberId, isDefault).catch((e: unknown) => { logger.warn({ agent: key, err: String((e as Error)?.message ?? e) }, "[agent-run] 시작 문구의 자리표시를 채우지 못했다 — 적힌 글 그대로 싣는다"); return own; });
    return { openings: openingsSection(texts, { chars: room, chosen: chosenTexts(by.agent) }), assignedTools: [...new Set([...rules.on.filter((t) => can.has(t)), ...follows])] };
  } catch (e) {
    logger.warn({ agent: key, err: (e as Error)?.message ?? String(e) }, "[agent-run] 배정을 읽지 못했다 — 배정 없이 돈다");
    return NOTHING_ASSIGNED;
  }
}

/** 그 사람이 든 팀(보관하지 않은 팀) — 요청 관계의 팀 판정. */
export async function teamsOfMember(member: string): Promise<string[]> {
  const rows = (await itemsPool.query(
    `SELECT tm.team_id::text AS id FROM team_member tm JOIN team t ON t.id = tm.team_id WHERE tm.member_id = $1 AND t.state <> 'archived'`, [member])).rows as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/** 실행의 도구 상한(plan.tools 가 null 이면 그 앱 작업의 선언 manifest) — agent-spec.runCeiling 을 그대로 쓴다. */
export { runCeiling };

/** 실린 피드백에 그 실행 번호를 적는다 — 이미 다른 실행에 실린 것은 건드리지 않는다(동시에 두 실행이 실었으면 먼저 적은 쪽). */
export async function markFeedbackDelivered(ids: readonly number[], runId: number): Promise<number> {
  if (!ids.length) return 0;
  const r = await itemsPool.query(`UPDATE agent_feedback SET delivered_run = $2, delivered_at = now() WHERE id = ANY($1::bigint[]) AND delivered_run IS NULL`, [ids, runId]);
  return r.rowCount ?? 0;
}

/**
 * 칸 · 표가 아직 없는 롤 창의 읽기 — 그 오류(42703 · 42P01)면 저장점으로 되돌리고 대신 값을 쓴다(트랜잭션을 깨지 않는다). 그 밖은 던진다.
 *  ⚠ 기록 서비스의 트랜잭션 안(q — wrap(tx))에서만 부른다. SAVEPOINT 는 트랜잭션 밖에서는 오류다.
 */
export async function readOr<T>(q: Q, name: string, read: () => Promise<T>, fallback: () => Promise<T> | T): Promise<T> {
  await q.all(`SAVEPOINT ${name}`);
  try {
    const out = await read();
    await q.all(`RELEASE SAVEPOINT ${name}`);
    return out;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code !== "42703" && code !== "42P01") throw e;
    await q.all(`ROLLBACK TO SAVEPOINT ${name}`);
    return fallback();
  }
}

/**
 * 리듬을 정기 작업 행에 맞춘다(같은 트랜잭션) — 리듬마다 'agent:<key>:<리듬>' 행 하나. 없는 리듬의 행은 지운다. 멈춤 · 물러남이면 끈다.
 *  새 행과 시각이 바뀐 행은 last_run_at 을 지금으로 둔다 — 정기 작업은 «마지막 실행 뒤 첫 매치» 에 돈다(scheduler/cron-due). 비워 두면 저장하자마자 한 번 돈다.
 *   시각이 바뀌면 지난 결과(last_status · last_summary)도 지운다 — 예전 시각의 결과를 새 시각의 «지난번» 으로 보이지 않게(routineStatusOf).
 */
export async function syncRoutineCrons(q: Q, agent: Row, actor: string): Promise<{ upserted: number; removed: number }> {
  const prefix = `agent:${agent.key}:`;
  const routines = Array.isArray(agent.routines) ? (agent.routines as Routine[]) : [];
  const live = RUNS_IN.has(String(agent.stage));
  const existing = await q.all(`SELECT id, cron_expr FROM org_cron WHERE id LIKE $1`, [`${prefix}%`]) as Array<{ id: string; cron_expr: string | null }>;
  //  리듬 행을 넣기 — 정기 작업의 액션 제약(org_cron_action_chk)에 agent_routine 이 아직 없는 롤 창(23514)이면 «준비 중» 으로 말한다
  //   (기록 서비스의 마지막 그물은 «표의 제약에 걸렸다» 로만 말해 까닭이 보이지 않는다). 트랜잭션은 통째로 되돌려진다(리듬과 행이 어긋나지 않게).
  const insertRow = async (args: unknown[]): Promise<void> => {
    await q.all(`SAVEPOINT routine_row`);
    try {
      await q.all(`INSERT INTO org_cron(id, label, action, params, interval_sec, cron_expr, enabled, note, created_by, updated_by, last_run_at)
                   VALUES($1, $2, 'agent_routine', $3::jsonb, 600, $4, $5, $6, $7, $7, now())`, args);
      await q.all(`RELEASE SAVEPOINT routine_row`);
    } catch (e) {
      if ((e as { code?: string; constraint?: string })?.code === "23514" && /action/.test(String((e as { constraint?: string }).constraint ?? ""))) {
        await q.all(`ROLLBACK TO SAVEPOINT routine_row`);
        throw new HttpError(503, "리듬을 받을 준비가 아직 안 됐습니다(배포 중) — 잠시 뒤 다시 저장하세요", { body: { code: "not_ready" } });
      }
      throw e;
    }
  };
  //  정해 둔 때가 없는 리듬(cron 빈 글 — 바깥 앱 신호 · 지금 깨우기로만)은 정기 작업 행을 두지 않는다(있던 행은 지운다).
  const scheduled = routines.filter((r) => typeof r.cron === "string" && r.cron.trim() !== "");
  const want = new Set(scheduled.map((r) => routineCronId(String(agent.key), r.key)));
  let removed = 0;
  for (const row of existing) if (!want.has(row.id)) { await q.all(`DELETE FROM org_cron WHERE id = $1`, [row.id]); removed++; }
  for (const r of scheduled) {
    const id = routineCronId(String(agent.key), r.key);
    const prev = existing.find((x) => x.id === id);
    const params = JSON.stringify({ agent_key: agent.key, routine: r.key });
    const label = `에이전트 ${agent.name} · ${r.title}`.slice(0, 200);
    const enabled = live && r.enabled !== false;
    if (!prev) {
      await insertRow([id, label, params, r.cron, enabled, "에이전트의 리듬 — 「에이전트」 화면의 설정에서 바꾼다", actor]);
    } else {
      //  연속 실패로 멈춘 것(브레이커)은 시각이 바뀌거나 꺼진 것을 켤 때만 되살린다 — 이름만 고친 저장이 멈춘 리듬을 다시 켜지 않게(격리 리뷰 2026-12-01).
      await q.all(`UPDATE org_cron SET label = $2, params = $3::jsonb, cron_expr = $4, enabled = $5,
                          last_run_at = CASE WHEN cron_expr IS DISTINCT FROM $4 THEN now() ELSE last_run_at END,
                          last_status = CASE WHEN cron_expr IS DISTINCT FROM $4 THEN NULL ELSE last_status END,
                          last_summary = CASE WHEN cron_expr IS DISTINCT FROM $4 THEN NULL ELSE last_summary END,
                          fail_streak = CASE WHEN $5 AND (NOT enabled OR cron_expr IS DISTINCT FROM $4) THEN 0 ELSE fail_streak END,
                          auto_disabled_at = CASE WHEN $5 AND (NOT enabled OR cron_expr IS DISTINCT FROM $4) THEN NULL ELSE auto_disabled_at END,
                          version = version + 1, updated_at = now(), updated_by = $6
                    WHERE id = $1`, [id, label, params, r.cron, enabled, actor]);
    }
  }
  return { upserted: routines.length, removed };
}

/**
 * 옛 길(앱 AI 실행)로 돈 기록 — 실행 행(org_app_ai_run)의 record_agent 로 찾는다.
 *  record_agent 가 생기기 전의 실행(옛 실행)은 그 앱에 에이전트가 하나뿐일 때만 그 앱의 실행으로 센다(여럿이면 누구의 실행인지 모른다).
 *  칸이 아직 없는 DB(롤 창 — 42703)는 옛 실행만 본다.
 */
async function oldRunsOf(q: Q, agent: Row, limit: number): Promise<Row[]> {
  const cols = `r.id, r.label, r.status, r.source, r.job_name, r.created_at, r.started_at, r.ended_at, r.error, r.input_tokens, r.output_tokens,
                r.result->>'cost_usd' AS cost_usd, r.result->>'num_turns' AS turns`;
  const soleAgent = agent.app_id
    ? Number((await q.one(`SELECT count(*)::int AS n FROM agent WHERE app_id = $1 AND stage <> 'retired'`, [agent.app_id]))?.n ?? 0) === 1
    : false;
  let rows: Row[];
  try {
    await q.all(`SAVEPOINT runs_of_agent`);
    rows = await q.all(
      `SELECT ${cols} FROM org_app_ai_run r
        WHERE r.record_agent = $1 OR ($2::text IS NOT NULL AND r.app_id = $2 AND r.record_agent IS NULL AND $3::boolean)
        ORDER BY r.id DESC LIMIT $4`, [agent.key, agent.app_id ?? null, soleAgent, limit]);
    await q.all(`RELEASE SAVEPOINT runs_of_agent`);
  } catch (e) {
    if ((e as { code?: string })?.code !== "42703") throw e;
    await q.all(`ROLLBACK TO SAVEPOINT runs_of_agent`);
    rows = soleAgent ? await q.all(`SELECT ${cols} FROM org_app_ai_run r WHERE r.app_id = $1 ORDER BY r.id DESC LIMIT $2`, [agent.app_id, limit]) : [];
  }
  return rows.map((r) => ({
    id: Number(r.id), label: r.label, status: r.status, source: r.source, routine: r.job_name, at: r.created_at, ended_at: r.ended_at,
    error: r.error ? String(r.error).slice(0, 300) : null,
    tokens: r.input_tokens == null && r.output_tokens == null ? null : Number(r.input_tokens ?? 0) + Number(r.output_tokens ?? 0),
    cost_usd: r.cost_usd == null || r.cost_usd === "" ? null : Number(r.cost_usd),
  }));
}

/** 실행 코어(#6667)의 상태를 화면이 아는 말로 — 사람의 답을 기다리는 것은 도는 중과 가른다. */
const RUN_STATE: Readonly<Record<string, string>> = { queued: "queued", starting: "running", running: "running", resuming: "running", waiting: "waiting", done: "done", failed: "failed", cancelled: "canceled" };
/**
 * 실행 코어로 돈 기록 — 대화와 맡긴 일(정기 업무 · 깨우기 · 신호)이 한 표(org_agent_run)에 있다. 표나 칸이 아직 없는 DB(롤 창)면 빈 목록이다.
 *  ★ 대화는 그 사람의 것이다 — 무엇을 물었고 뭐라고 답했는지, 왜 실패했는지는 싣지 않는다(어디서 돈 대화였고 어떻게 끝났는지까지만). 맡긴 일의 결과와 실패한 까닭은 그 에이전트를 책임지는 사람과 관리자가 본다.
 */
async function coreRunsOf(q: Q, agent: Row, limit: number, viewer: { member?: string | null; admin?: boolean }): Promise<Row[]> {
  try {
    await q.all(`SAVEPOINT core_runs_of_agent`);
    const rows = await q.all(
      `SELECT r.id, r.state, r.mode, r.audience->>'scope' AS scope, r.work, r.created_at, r.ended_at, r.error_message, left(r.result_text, 2000) AS result_text FROM org_agent_run r
        WHERE COALESCE(r.agent->>'key', r.asked_agent, r.work->>'agentKey') = $1 ORDER BY r.id DESC LIMIT $2`, [agent.key, limit]);
    await q.all(`RELEASE SAVEPOINT core_runs_of_agent`);
    const responsible = viewer.admin === true || (!!viewer.member && viewer.member === String(agent.sponsor_member));
    return rows.map((r) => ({ id: Number(r.id), ref: `conversation:r${r.id}`, label: r.work ? String(r.work.title ?? "맡긴 일") : r.scope === "person" ? "1:1 대화" : "채널 대화", status: RUN_STATE[String(r.state)] ?? "running", source: r.work ? "work" : "conversation", routine: r.work?.routine ?? null, at: r.created_at, ended_at: r.ended_at,
      error: r.work && responsible && r.error_message ? String(r.error_message).slice(0, 300) : null, tokens: null, cost_usd: null, ...(r.work && responsible && r.result_text ? { result: String(r.result_text) } : {}) }));
  } catch (e) {
    if (!["42703", "42P01"].includes((e as { code?: string })?.code ?? "")) throw e;
    await q.all(`ROLLBACK TO SAVEPOINT core_runs_of_agent`);
    return [];
  }
}
/** 그 에이전트의 실행 기록(최근 것부터) — 옛 길과 실행 코어의 것을 때로 섞는다. */
export async function runsOfAgent(q: Q, agent: Row, limit = 20, viewer: { member?: string | null; admin?: boolean } = {}): Promise<Row[]> {
  const all = [...await coreRunsOf(q, agent, limit, viewer), ...await oldRunsOf(q, agent, limit)];
  return all.sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, limit);
}

/**
 * 고를 수 있는 손발 — 그 에이전트를 돌리는 앱이 동의받은 도구(매니페스트 permissions.tools) 가운데 기록 도구가 아닌 것.
 *  기록 도구는 늘 켜져 있어(runCeiling 의 기본) 고르지 않는다. 그 앱 밖의 도구는 골라도 실행에서 빠지므로(앱 토큰) 보이지 않는다.
 *  이름 · 설명은 도구 후보(mcp-surface)에서 — 지금 이 게이트웨이에 없는 도구는 빠진다.
 */
/**
 * 앱 문맥이 있어야 도는 도구(#5827 1단계) — 앱 토큰의 appId 로 «어느 앱의 표 · 알림 · 자격 · 작업» 인지 정한다. 에이전트는 자기 신원(구성원 토큰 · appId 없음)으로
 *  일하므로 이 도구들은 부르면 실패한다. 손발 후보에서도, 손발을 정하지 않은 에이전트의 호환 상한(그 앱 작업의 선언)에서도 뺀다(격리 리뷰 R1 F9).
 *  앱의 표를 에이전트가 쓰는 길(신원–앱 매핑)은 4단계에서 연다.
 */
export function isAppContextTool(name: string): boolean {
  return name.startsWith("store_") || APP_CONTEXT_TOOL_SET.has(name);
}
const APP_CONTEXT_TOOL_SET: ReadonlySet<string> = new Set(["app_notify", "app_credential_call", "slack_bridge_call", "slack_bridge_file",
  "app_job_start", "app_job_get", "app_jobs", "app_job_cancel", "session_app_attach", "session_app_detach", "session_apps"]);

/** 손발 후보의 묶음 — 화면이 묶어 보인다. */
export function toolGroupOf(name: string): string {
  const pre: Array<[RegExp, string]> = [[/^knowledge_|^category_/, "지식"], [/^source_/, "자료"], [/^(project|task|board)_/, "프로젝트 · 태스크"],
    [/^activity_/, "활동"], [/^repo_/, "코드 저장소"], [/^db_/, "데이터"], [/^nas_|^file_/, "파일 · 공유 폴더"], [/^team_|^whoami$/, "사람 · 팀"], [/^bridge_/, "바깥 앱"],
    [WORKSPACE_READ_RE, "워크스페이스 설정 보기"]];
  return pre.find(([re]) => re.test(name))?.[1] ?? "그 밖";
}

/**
 * 손발로 고를 수 있는 도구인가(#5827 1단계 · 격리 리뷰 R2 S5) — **허용 목록**이다. 에이전트는 자기 신원으로 일하고, 그 신원의 권한(관리자가 정한다)이
 *  할 수 있는 일의 끝이다. 그런데 어떤 도구는 그 끝을 넘는 일을 한다 — 그래서 묶음으로 열고, 묶음 안에서도 막는다.
 *  연다: 라이블리 안에서 읽고 일하는 묶음(지식 · 자료 · 프로젝트 · 태스크 · 활동 · 데이터 조회 · 코드 읽기 · 팀 · 파일 주소 · 공유 폴더 읽기).
 *  막는다(묶음 밖이라 안 열린다): 자기 계정 · 연결 · 동의(me_*) · 워크스페이스 연결 · 승격 · 초대(workspace_*) · 정기 작업(cron_*) · 실행 띄우기(agent_job_run ·
 *   app_ai_run · delegate_* · broker_run) · 세션(session_* 중 실행 토큰으로 자기 작업만 조정하는 session_resources 제외) · 앱 만들기 · 앱 문맥(app_* · store_* — 4단계) · 바깥 전송 · 바깥 읽기(browser_* · link_preview ·
 *   슬랙 · 깃허브 … — 2단계에서 앱마다 범위와 함께) · 관리(org_*).
 *  묶음 안에서도 막는다: 지우기 · 비우기 · 되살리기(사람의 일) · 공개범위 · 구성원 바꾸기(누가 보는지를 바꾼다) · 저장소 만들기 · 이름 바꾸기 · 카테고리 고치기(조직의 틀).
 *  읽기만 연다(#6666): 워크스페이스가 어떻게 돌아가는지 — 수집 · 증류 · 정기 작업 · 하네스 · 사람 목록. 일반 구성원이면 누구나 보는 것이다. 바꾸는 것은 위와 같이 막는다.
 */
const AGENT_TOOL_FAMILIES: readonly string[] = ["knowledge_", "source_", "project_", "task_", "board_", "activity_", "repo_", "team_", "file_", "nas_", "category_"];
//  bridge_post — 바깥 앱에 쓰기(#5827 2단계). 손발로 골라도 그 에이전트의 쓰기 범위(agent.writes) 밖에는 쓰지 못한다.
const AGENT_TOOL_SINGLES: ReadonlySet<string> = new Set(["db_query", "db_schema", "db_sources", "whoami", "context_overview", "debt_list", "list_unmapped", "bridge_post", "session_move", "session_resources"]);
const AGENT_TOOL_DENY: readonly RegExp[] = [
  /(_delete|_purge|_trash|_restore|_remove)(_v6)?$/,
  /^project_(set_access|set_members|list_set_members|list_set_teams|list_set_settings|list_delete|folder_delete)(_v6)?$/,
  /^repo_(create|delete|rename|deprecate|set_source|refresh)$/,
  /^category_(create|update|edge_set|group_upsert|set_repos)$/,
  /^nas_manage$/, /^shared_folder_acl_set$/,
];
const WORKSPACE_READ_RE = /^(org|cron|collect|feed_target)_|^(shared_folder_acl_get|deleted_list)$/;
//  부르는 사람 자신의 연결 · 실행을 보거나, 사람이 누를 링크 · 화면을 돌려주는 것 — 에이전트에게는 뜻이 없다.
const WORKSPACE_READ_SKIP: ReadonlySet<string> = new Set(["org_app_ui", "org_slack_app_manifest", "org_outlook_admin_consent", "org_connect_registration", "org_collect_scope_options", "org_github_connect_status",
  "org_liv_answers", "org_mcp_server_presets", "org_http_tool_presets", "org_asset_prefs", "collect_claude_run_get", "collect_unit_find", "org_app_activity", "org_classifier_list",
  //   상태와 목록이 아니라 담긴 내용이 나온다(실행 로그 · 자료 표본 · 채널 이름 · 사람의 외부 계정) — 에이전트의 답은 그 채널에 있는 사람이 모두 본다.
  "org_connector_run_log", "org_auto_run_detail", "org_distiller_preview", "org_distiller_category_preview", "org_source_channels", "org_manager_findings", "org_connector_members"]);
/** reads 는 읽기만 하는 도구인가(mcp-surface 의 mutates === false). 모르면 넘기지 않는다 — 워크스페이스 설정 묶음은 읽기로 확인된 것만 연다. */
export function agentToolAllowed(name: string, reads = false): boolean {
  if (isAppContextTool(name)) return false;
  if (WORKSPACE_READ_RE.test(name)) return reads && !WORKSPACE_READ_SKIP.has(name);
  if (!(AGENT_TOOL_SINGLES.has(name) || AGENT_TOOL_FAMILIES.some((p) => name.startsWith(p)))) return false;
  return !AGENT_TOOL_DENY.some((re) => re.test(name));
}

/**
 * 에이전트가 고를 수 있는 손발(#5827 1단계 · 대표 결정 2026-12-02) — 돌리는 앱의 동의 목록이 아니라 게이트웨이 도구 가운데 허용 목록(agentToolAllowed) 안에서 고른다.
 *  빼는 것: 기록 도구(늘 켜져 있다) · 메타 도구 · 관리자 · 실행 환경 범위 도구(에이전트 구성원은 관리자가 될 수 없다).
 */
export async function agentToolChoices(base: readonly string[] = []): Promise<Array<{ name: string; title: string; description: string; group: string }>> {
  const baseSet = new Set(base);
  const out: Array<{ name: string; title: string; description: string; group: string }> = [];
  for (const c of toolCandidates()) {
    //  기록 도구(늘 켜짐)는 기록 서비스의 등록(toolMeta)으로 뺀다 — base 를 주면 그것도 뺀다(실행 접수는 능력 층의 이름 목록을 준다).
    if (baseSet.has(c.name) || toolMeta(c.name) || !agentToolAllowed(c.name, c.mutates === false)) continue;
    if (c.scope === "admin" || c.scope === "runtime" || c.need?.perm === "admin" || c.need?.perm === "secrets") continue;
    out.push({ name: c.name, title: c.title, description: String(c.description ?? "").split("\n")[0].slice(0, 160), group: toolGroupOf(c.name) });
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

/** 손발로 받을 수 있는 이름(agent_define 이 본다). */
export async function agentToolNames(base: readonly string[] = []): Promise<Set<string>> {
  return new Set((await agentToolChoices(base)).map((c) => c.name));
}

/** 그 에이전트에게 남긴 피드백(최근 것부터) — 누가 · 언제 · 전달됐나. */
export async function feedbackOf(q: Q, agentId: number, limit = 30): Promise<Row[]> {
  //  표가 아직 없는 롤 창(42P01)에는 빈 목록 — 깨어날 때 받는 글 · 한눈에 보기가 그 몇 분 동안 깨지지 않게(저장점으로 트랜잭션을 지킨다).
  const rows = await readOr(q, "feedback_of", () => q.all(`SELECT f.id, f.author_member AS author, COALESCE(m.display_name, f.author_member) AS author_name, f.body_md, f.created_at, f.delivered_run, f.delivered_at
                         FROM agent_feedback f LEFT JOIN org_member m ON m.id = f.author_member WHERE f.agent_id = $1 ORDER BY f.id DESC LIMIT $2`, [agentId, limit]), () => [] as Row[]);
  return rows.map((f) => ({ id: Number(f.id), author: f.author, author_name: f.author_name, body_md: f.body_md, at: f.created_at, delivered: f.delivered_run != null,
      delivered_run: f.delivered_run == null ? null : Number(f.delivered_run), delivered_at: f.delivered_at }));
}

/**
 * 그 사람이 이 앱을 쓰겠다고 동의했나 — ok(지금 선언을 덮는다) · stale(예전 범위 — 다시 동의가 필요하다) · none(동의 없음).
 *  #5827 1단계 뒤로는 롤 창(에이전트 구성원이 아직 없음)의 지금 깨우기만 본다 — 그때는 종전대로 책임자 ∩ 그 앱의 동의로 돈다(capabilities/record-run).
 */
export async function consentOf(appId: string, member: string): Promise<"ok" | "stale" | "none"> {
  const [{ consentCoverage }, { grantGapEmpty }, { getActiveGrant }] = await Promise.all([
    import("../../apps/app-consent-gap.js"), import("../../apps/grant.js"), import("../../org/store/apps.js")]);
  const cov = await consentCoverage(appId, member).catch(() => null);
  if (cov) return grantGapEmpty(cov.gap) ? "ok" : "stale";
  return (await getActiveGrant(appId, member).catch(() => null)) ? "ok" : "none";
}

/**
 * 리듬마다 정기 작업 행의 지금 상태 — 다음 때(조직 시간대) · 지난번 결과(ok · skipped · error)와 그 까닭 한 줄 · 꺼짐(사람이 · 연속 실패로).
 *  화면의 «설정 ▸ 리듬» 이 줄마다 보인다. 행이 아직 없으면(반영 전) 빈 꼴.
 */
export async function routineStatusOf(q: Q, agentKey: string, now: Date = new Date()): Promise<Record<string, Row>> {
  const [{ parseCron, nextCronTime }, { orgTimezone }] = await Promise.all([import("../../scheduler/cron-expr.js"), import("../../org/timezone.js")]);
  const tz = await orgTimezone().catch(() => "Asia/Seoul");
  const rows = await q.all(`SELECT id, cron_expr, enabled, last_run_at, last_status, last_summary, auto_disabled_at FROM org_cron WHERE id LIKE $1`, [`agent:${agentKey}:%`]);
  const out: Record<string, Row> = {};
  for (const r of rows) {
    const key = String(r.id).slice(`agent:${agentKey}:`.length);
    let next: Date | null = null;
    try { next = r.enabled && r.cron_expr ? nextCronTime(parseCron(String(r.cron_expr)), now, tz) : null; } catch { next = null; }
    const s = r.last_summary;
    const note = s == null ? null : typeof s === "string" ? s : typeof s.reason === "string" ? s.reason : null;
    //  last_run_at 은 저장할 때도 적는다(저장하자마자 돌지 않게 — syncRoutineCrons). 정기 작업이 실제로 돈 적이 있을 때(last_status)만 «지난번» 이다.
    out[key] = { next_at: next, last_at: r.last_status ? r.last_run_at ?? null : null, last_status: r.last_status ?? null, last_note: note ? String(note).slice(0, 200) : null,
      run: s && typeof s === "object" && s.run != null ? Number(s.run) : null, stopped: r.auto_disabled_at != null };
  }
  return out;
}
