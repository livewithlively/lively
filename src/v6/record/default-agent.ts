// 기본 에이전트 세우기(#6666) — 워크스페이스마다 정식 «리브» 하나. 여러 곳(스위치를 켤 때 · 정비 · 첫 대화 · 팀 온보딩)에서 동시에 · 되풀이해 불러도 하나만 남는다.
//
//  어느 에이전트가 기본인가는 agent_default 한 줄이 정한다. 세울 때의 차례:
//   ① 이미 정해져 있으면 그대로 둔다 — 멈췄어도 새로 만들지 않는다(사람이 멈춘 것이다).
//   ② 팀 온보딩이 만든 에이전트가 있으면 그것을 기본으로 쓴다. key 나 이름이 같다는 것만으로는 쓰지 않는다 — 그 온보딩이 확정한 변경안이 남아 있어야 한다.
//   ③ 없으면 새로 만든다. 사람이 쓰는 key 는 비켜 간다.
//  에이전트 기록이 꺼진 워크스페이스는 아무것도 하지 않는다(그 기능이 들어오기 전과 같다 — enabled.ts).
//
//  만드는 길은 다른 에이전트와 같다: 변경안 하나가 확정되고 판이 오른다. 그래서 언제 · 왜 생겼는지가 기록에 남고, 고치는 것도 같은 판정을 거친다.
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { logger } from "../../log.js";
import { listActiveAdminIds, workspacePersonIds } from "../../org/store/members.js";
import { registryModeActive } from "../../org/tenancy/state.js";
import { listWorkspaceMembers, PRIMARY_TENANT_ID } from "../../org/tenancy/registry.js";
import { currentTenant, managedMode } from "../../org/tenant-context.js";
import { agentRecordEnabled } from "./enabled.js";
import { refreshDefaultAvatar } from "./agent-avatar.js";
import { DEFAULT_AGENT_KEYS, ONBOARDING_AGENT_KEY, PRODUCT_CHARTERS, PRODUCT_INSTRUCTIONS, defaultAgentCreate } from "./default-agent-spec.js";
import { TEAM_AGENT_CHARTER, TEAM_AGENT_INSTRUCTIONS } from "../../org/team-onboarding/plan.js";
import { callInternal, fail, review, ONBOARDING_CREATE_NOTE, type Q, type RecordCtx, type Row } from "./service.js";

export interface DefaultAgent { id: number; key: string; name: string; stage: string; sponsor: string; source: "created" | "onboarding"; /** 일반 구성원의 AI 가 기본으로 쓰는 도구를 함께 쓰나(member-tools.ts). 기본은 켬 — 끄면 손발에서 고른 것만 쓴다. */ likeMember: boolean; /** 누군가 정한 역할(제품의 기본 글이면 null). */ role: string | null }
export type EnsureDefaultAgent =
  | { agent: DefaultAgent; done: "kept" | "adopted" | "created" }
  /** off = 에이전트 기록이 꺼졌다 · not_installed = 표가 아직 없는 롤 창 · no_sponsor = 책임질 관리자가 아직 없다(다음 정비가 다시 본다) */
  | { agent: null; why: "off" | "not_installed" | "no_sponsor" };

/** 기본 에이전트의 변경안을 확정한 쪽으로 남는 이름 — 사람도 에이전트도 아니다. */
export const DEFAULT_AGENT_REVIEWER = "policy:default-agent";

const absent = (e: unknown): boolean => ["42P01", "42703"].includes(String((e as { code?: string })?.code));
//  like_member 칸이 아직 없는 롤 창에는 켜진 것으로 본다(그 칸의 기본값).
const SELECT_DEFAULT = `SELECT a.id, a.key, a.name, a.stage, a.sponsor_member, a.charter_md, d.source, COALESCE((to_jsonb(d)->>'like_member')::boolean, true) AS like_member FROM agent_default d JOIN agent a ON a.id = d.agent_id WHERE d.id = 1`;
const viewOf = (r: Row): DefaultAgent => ({ id: Number(r.id), key: String(r.key), name: String(r.name), stage: String(r.stage), sponsor: String(r.sponsor_member), source: r.source === "onboarding" ? "onboarding" : "created", likeMember: r.like_member !== false, role: chosenTexts(r).charter ? String(r.charter_md).trim() : null });

const chosen = (v: unknown, product: readonly string[]): boolean => { const t = String(v ?? "").trim(); return t !== "" && !product.includes(t); };
/**
 * 그 에이전트의 역할 · 일하는 방식을 누군가 정했나 — 비었거나 제품이 넣은 글(기본 에이전트 · 팀 온보딩) 그대로면 아니다.
 *  정한 것은 워크스페이스의 공통 문구보다 앞선다(그 에이전트에게 따로 이른 말이다). 제품의 글은 공통 문구에 양보한다 — 워크스페이스가 정해 둔 것을 제품의 기본값이 덮지 않게.
 */
export const chosenTexts = (a: { charter_md?: unknown; instructions_md?: unknown }): { charter: boolean; instructions: boolean } =>
  ({ charter: chosen(a.charter_md, [...PRODUCT_CHARTERS, TEAM_AGENT_CHARTER]), instructions: chosen(a.instructions_md, [...PRODUCT_INSTRUCTIONS, TEAM_AGENT_INSTRUCTIONS]) });

/** 지금 정해진 기본 에이전트(없거나 표가 아직 없으면 null). 만들지 않는다. */
export async function readDefaultAgent(): Promise<DefaultAgent | null> {
  try {
    const r = (await itemsPool.query(SELECT_DEFAULT)).rows[0] as Row | undefined;
    return r ? viewOf(r) : null;
  } catch (e) { if (absent(e)) return null; throw e; }
}

/** 이 에이전트가 기본 에이전트인가 — 기록 서비스의 트랜잭션 안에서 묻는다(물러남 막기 · 온보딩의 좁은 확정). 표가 아직 없으면 아니다. */
export async function isDefaultAgent(q: Q, agentId: unknown): Promise<boolean> {
  await q.all(`SAVEPOINT is_default_agent`);
  try {
    const hit = !!(await q.one(`SELECT 1 AS ok FROM agent_default WHERE id = 1 AND agent_id = $1`, [agentId]));
    await q.all(`RELEASE SAVEPOINT is_default_agent`);
    return hit;
  } catch (e) {
    if (!absent(e)) throw e;
    await q.all(`ROLLBACK TO SAVEPOINT is_default_agent`);
    return false;
  }
}

//  온보딩이 만들었다는 증거 — 그 온보딩만 쓰는 확정 문구가 붙은 변경안이 이 에이전트를 만들었다. 이름 · key 는 누구나 같은 것을 쓸 수 있어 증거가 아니다.
const ONBOARDING_AGENT_SQL = `SELECT a.* FROM agent a JOIN change_request cr ON cr.kind = 'agent_change' AND cr.target_kind = 'agent' AND cr.target_id = a.id
  WHERE a.key = $1 AND a.stage <> 'retired' AND cr.status = 'applied' AND cr.payload->'create'->>'key' = $1 AND cr.decision_note = $2 ORDER BY cr.id LIMIT 1`;
/** 팀 온보딩이 만든 에이전트(생성 기록으로 확인한 것) — 없으면 null. */
export async function onboardingMadeAgent(): Promise<{ key: string; name: string; stage: string } | null> {
  try {
    const r = (await itemsPool.query(ONBOARDING_AGENT_SQL, [ONBOARDING_AGENT_KEY, ONBOARDING_CREATE_NOTE])).rows[0] as Row | undefined;
    return r ? { key: String(r.key), name: String(r.name), stage: String(r.stage) } : null;
  } catch (e) { if (absent(e)) return null; throw e; }
}

/**
 * 책임질 사람 — 부른 쪽이 준 사람, 아니면 이 워크스페이스에서 실제로 에이전트를 맡고 있는 사람. 권한 요청이 이 사람에게 가므로 «아무 관리자» 로 정하지 않는다
 *  (관리자 가운데에는 여럿이 쓰는 회사 계정도 있어, 거기로 잡히면 물음에 답할 사람이 없다). 차례: 물러나지 않은 에이전트를 가장 많이 맡은 관리자 → 에이전트 기록을 켠 관리자 → 첫 관리자.
 *  없으면 null(에이전트의 책임자는 사람이어야 한다).
 */
export async function sponsorFor(wanted: string | null | undefined): Promise<string | null> {
  //  매니지드에는 계정 서버가 워크스페이스마다 심는 운영 계정이 관리자로 먼저 생긴다(잠시 «사람» 이다가 곧 system 이 된다). 그 계정이 책임자가 되면 물음에 답할 사람이 없다 — 사람을 가르는 잣대로 거른다.
  const people = managedMode() ? await workspacePersonIds({ managed: true }) : null;
  const admins = (await listActiveAdminIds()).filter((id) => !people || people.has(id));
  const t = currentTenant();
  let may = admins;
  if (registryModeActive() && t && t.id !== PRIMARY_TENANT_ID) {
    //  셀프호스트의 둘째 워크스페이스 — 구성원 표는 박스 전체의 것이라 박스 관리자를 그대로 쓰면 그 워크스페이스에 들어오지 않은 사람이 책임자가 된다. 소유자가 앞이다.
    const people = await listWorkspaceMembers(t.id);
    const active = new Set(((await itemsPool.query(`SELECT id FROM org_member WHERE kind = 'human' AND state = 'active' AND id = ANY($1)`, [people.map((p) => p.member_id)])).rows as Array<{ id: string }>).map((r) => r.id));
    if (wanted && active.has(wanted)) return wanted;
    const here = people.filter((p) => active.has(p.member_id));
    may = [...here.filter((p) => p.role === "owner"), ...here.filter((p) => p.role !== "owner" && admins.includes(p.member_id))].map((p) => p.member_id);
  } else if (wanted && admins.includes(wanted)) return wanted;
  if (may.length < 2) return may[0] ?? null;
  const seen = (await itemsPool.query(
    `SELECT id FROM (SELECT sponsor_member AS id, 1 AS rank, count(*) AS n FROM agent WHERE stage <> 'retired' AND sponsor_member = ANY($1) GROUP BY 1
       UNION ALL (SELECT actor, 2, 0 FROM org_content_audit WHERE entity = 'org_runtime_config' AND after->>'agent_record' = 'true' AND actor = ANY($1) ORDER BY id DESC LIMIT 1)) x
      ORDER BY rank, n DESC, id LIMIT 1`, [may])).rows[0] as { id: string } | undefined;
  return seen?.id ?? may[0];
}

/**
 * 기본 에이전트를 보장한다(멱등 · 동시에 불러도 하나). 정하고 만드는 일은 워크스페이스마다 하나인 잠금 안에서 한 트랜잭션으로 한다 —
 *  둘이 함께 «없다» 를 보고 둘을 만들지 못하고, 만들다 실패하면 에이전트도 표시도 남지 않는다.
 */
export async function ensureDefaultAgent(o: { sponsor?: string | null } = {}): Promise<EnsureDefaultAgent> {
  if (!(await agentRecordEnabled())) return { agent: null, why: "off" };
  const cur = await readDefaultAgent();
  if (cur) return { agent: cur, done: "kept" };
  const sponsor = await sponsorFor(o.sponsor);
  try {
    return await callInternal("default_agent", async (q, c) => {
      await q.all(`SELECT pg_advisory_xact_lock(hashtextextended('lively:agent_default:' || ${TENANT_DEFAULT_EXPR}::text, 0))`);
      const now = await q.one(SELECT_DEFAULT);
      if (now) return { agent: viewOf(now), done: "kept" as const };
      const made = await q.one(ONBOARDING_AGENT_SQL, [ONBOARDING_AGENT_KEY, ONBOARDING_CREATE_NOTE]);
      if (made) return { agent: await point(q, c, made, "onboarding", null), done: "adopted" as const };
      if (!sponsor) return { agent: null, why: "no_sponsor" as const };
      const taken = new Set((await q.all(`SELECT key FROM agent WHERE key = ANY($1)`, [[...DEFAULT_AGENT_KEYS]])).map((r: Row) => String(r.key)));
      const key = DEFAULT_AGENT_KEYS.find((k) => !taken.has(k)) ?? fail("exists", `기본 에이전트의 key 후보(${DEFAULT_AGENT_KEYS[0]} … )가 모두 쓰이고 있다`);
      const cr = await q.ins("change_request", { kind: "agent_change", payload: { create: defaultAgentCreate(key, sponsor) },
        reason: "워크스페이스마다 두는 기본 에이전트를 만든다", proposed_by: "system", proposed_via: "system", created_at: c.now });
      const out = await review(q, c, cr, { action: "approve", by: DEFAULT_AGENT_REVIEWER, note: "기본 에이전트는 워크스페이스마다 자동으로 하나 만든다" });
      const row = await q.one(`SELECT * FROM agent WHERE id = $1`, [out.agent_id]);
      return { agent: await point(q, c, row, "created", cr.id), done: "created" as const };
    });
  } catch (e) {
    if (absent(e)) return { agent: null, why: "not_installed" };
    throw e;
  }
}

async function point(q: Q, c: RecordCtx, agent: Row, source: DefaultAgent["source"], changeId: unknown): Promise<DefaultAgent> {
  await q.all(`INSERT INTO agent_default(id, agent_id, source, change_request_id, set_by, set_at) VALUES (1, $1, $2, $3, 'system', $4)`, [agent.id, source, changeId, c.now]);
  // 새 구성원은 생성할 때 채운다. 온보딩에서 이미 만든 구성원은 기본 지정이 확정된 뒤 바꾼다.
  if (source === "onboarding") c.after.push(() => refreshDefaultAvatar(String(agent.key)));
  return viewOf({ ...agent, source });
}

/**
 * 워크스페이스가 생기는 자리 · 관리자가 생기는 자리에서 부른다 — 리브가 처음부터 있게. 이미 있으면 조회뿐이다. 던지지 않는다: 못 세워도 부른 일(워크스페이스 만들기 · 구성원 저장)은 그대로이고,
 *  정비(10분)와 첫 대화(policy)가 다시 세운다.
 */
export async function standDefaultAgent(sponsor?: string): Promise<void> {
  await ensureDefaultAgent({ sponsor }).catch((e: unknown) => logger.warn({ err: String((e as Error)?.message ?? e) }, "[default-agent] 워크스페이스를 만들며 기본 에이전트를 세우지 못했다(정비가 다시 세운다)"));
}

/** 정비 — 아직 없는 기본 에이전트를 세우고 기존 기본 에이전트의 빈 사진과 이전 자동 생성 사진을 맞춘다. */
export async function sweepDefaultAgent(): Promise<EnsureDefaultAgent> {
  const r = await ensureDefaultAgent();
  if (r.agent && r.done === "kept") await refreshDefaultAvatar(r.agent.key);
  if (r.agent && r.done !== "kept") logger.info({ agent: r.agent.key, done: r.done }, "[default-agent] 기본 에이전트를 세웠다");
  return r;
}
