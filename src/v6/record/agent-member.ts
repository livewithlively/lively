// 에이전트 구성원(#5827 1단계) — 에이전트마다 워크스페이스 신원 하나(org_member kind 'agent', agent.member_id 로 잇는다).
//  에이전트는 이 신원의 권한으로 일한다(책임자 · 요청자의 신원을 빌리지 않는다). 권한(역할 · 팀 · 데이터소스)은 관리자가 구성원처럼 정한다.
//  «에이전트 구성원» 판정은 kind 가 아니라 agent.member_id 연결이다 — kind 는 관리자가 바꿀 수 있어서다(격리 리뷰 R1 F5).
//  만들기는 기록 트랜잭션 밖(커밋 뒤)에서 한다: 기록 트랜잭션은 기록 표만 알고, 구성원 저장은 따로 커밋해서 되돌려지면 고아가 남는다(R1 F1).
import { dataStores } from "../../db/data-stores.js";
import { fillAgentAvatar } from "./agent-avatar.js";
import { itemsPool } from "../../db/client.js";
import { announcePeopleChanged } from "../../org/people-notify.js";
import { getMember, upsertMember } from "../../org/store/members.js";
import { registryModeActive } from "../../org/tenancy/state.js";
import { currentTenant } from "../../org/tenant-context.js";
import { addWorkspaceMember, invalidateRegistryCache, PRIMARY_TENANT_ID } from "../../org/tenancy/registry.js";
import { logger } from "../../log.js";

/** 이 칸이 아직 없는 롤 창 — 부르는 쪽이 종전 갈래로 간다. */
export class AgentIdentityNotReady extends Error { constructor() { super("에이전트 신원을 받을 준비가 아직 안 됐습니다(배포 중)"); } }

const isUndefinedColumn = (e: unknown): boolean => (e as { code?: string })?.code === "42703";

/**
 * 구성원 id 후보 — agent-<key>, 겹치면 agent-<key>-2 … -9. ws 를 주면(registry 모드의 보조 워크스페이스) agent-<key>-<ws> … 로 워크스페이스마다 갈린다:
 *  registry 모드에서 구성원은 박스 전역인데 에이전트 표는 워크스페이스마다 갈려(RLS) «이어졌나» 를 그 워크스페이스 안에서만 본다 — 같은 key 를 쓰는
 *  다른 워크스페이스의 에이전트 구성원을 «이어지지 않은 옛 구성원» 으로 보고 다시 쓰면 한 신원이 두 에이전트가 된다(격리 리뷰 R3 N4).
 */
export function memberIdCandidates(key: string, ws?: string | null): string[] {
  const base = ws ? `agent-${key}-${ws}` : `agent-${key}`;
  return [base, ...Array.from({ length: 8 }, (_, i) => `${base}-${i + 2}`)];
}
/** registry 모드의 보조 워크스페이스면 그 워크스페이스 id 의 앞 8자(영숫자 · 소문자). 아니면 null. */
function workspaceTag(): string | null {
  if (!registryModeActive()) return null;
  const t = currentTenant();
  if (!t || t.id === PRIMARY_TENANT_ID) return null;
  return String(t.id).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || null;
}
/** registry 모드의 보조 워크스페이스면 그 워크스페이스의 구성원 행을 넣고 등록부 캐시를 지운다(프로세스마다 30초 캐시라 첫 실행이 403 을 받지 않게). */
async function joinWorkspace(memberId: string): Promise<void> {
  if (!registryModeActive()) return;
  const t = currentTenant();
  if (t && t.id !== PRIMARY_TENANT_ID) {
    await addWorkspaceMember(t.id, memberId, "member");
    invalidateRegistryCache();
  }
}

/** 그 에이전트에 이어진 구성원 id(없으면 null). 칸이 없으면 AgentIdentityNotReady. */
export async function agentMemberId(agentId: number | string): Promise<string | null> {
  try {
    const r = (await itemsPool.query(`SELECT member_id FROM agent WHERE id = $1`, [agentId])).rows[0] as { member_id?: string | null } | undefined;
    return r?.member_id ?? null;
  } catch (e) {
    if (isUndefinedColumn(e)) throw new AgentIdentityNotReady();
    throw e;
  }
}

/** 이 구성원이 어느 에이전트에 이어져 있나(없으면 null). 칸이 없으면 null. */
export async function agentOfMember(memberId: string | null | undefined): Promise<{ id: number; key: string; name: string; stage: string; sponsor_member: string } | null> {
  if (!memberId) return null;
  try {
    const r = (await itemsPool.query(`SELECT id, key, name, stage, sponsor_member FROM agent WHERE member_id = $1`, [memberId])).rows[0] as
      { id: string | number; key: string; name: string; stage: string; sponsor_member: string } | undefined;
    return r ? { ...r, id: Number(r.id) } : null;
  } catch (e) {
    if (isUndefinedColumn(e) || (e as { code?: string })?.code === "42P01") return null;
    throw e;
  }
}

/** 그 구성원이 에이전트에 이어져 있나 — 구성원 저장 · 역할 · 토큰 발급이 막을 때 쓴다. */
export async function isLinkedAgentMember(memberId: string): Promise<boolean> {
  return (await agentOfMember(memberId)) != null;
}

//  멈춤 · 물러남이면 구성원을 끈다 — 그 구성원의 작업 토큰은 바로 거절되고(verifyDbToken 의 구성원 상태) 도는 작업도 다음 박동에 멈춘다(작업 허락).
//   멈춤은 기록 쓰기만 막아서, 멈춘 뒤에도 작업 시간 + 15분 동안 손발이 돌았다(격리 리뷰 R2 S10).
const stateOf = (stage: string): "active" | "inactive" => (stage === "retired" || stage === "paused" ? "inactive" : "active");

/**
 * 에이전트 구성원을 보장한다(멱등) — 이어져 있으면 이름 · 상태만 맞추고, 없으면 만들어 한 번만 잇는다.
 *  잇기는 «member_id 가 비었을 때만» 이라 동시에 두 곳이 만들어도 하나만 이긴다. 진 쪽이 새로 만든 구성원은 inactive 로 돌린다.
 *  id 후보가 이미 있으면(사람 · 다른 에이전트에 이어진 구성원 · 운영 계정) 다음 후보로 넘긴다. 이어지지 않은 옛 에이전트 구성원(진 쪽이 남긴 것)은 다시 쓴다.
 *  registry 모드의 보조 워크스페이스면 그 워크스페이스의 구성원 행을 넣고 등록부 캐시를 지운다(프로세스마다 30초 캐시라 첫 실행이 403 을 받지 않게).
 */
export async function ensureAgentMember(agent: { id: number | string; key: string; name: string; stage: string }): Promise<string> {
  const linked = await agentMemberId(agent.id);
  if (linked) {
    await syncAgentMember({ ...agent, member_id: linked });
    return linked;
  }
  let chosen: string | null = null;
  let created = false;
  for (const cand of memberIdCandidates(agent.key, workspaceTag())) {
    const m = await getMember(cand);
    if (!m) { chosen = cand; created = true; break; }
    if (m.kind === "agent" && !(await agentOfMember(cand))) { chosen = cand; break; }
  }
  if (!chosen) throw new Error(`에이전트 '${agent.key}' 의 구성원 id 를 고르지 못했습니다(agent-${agent.key} … -9 가 모두 쓰임)`);
  await upsertMember({ id: chosen, kind: "agent", display_name: agent.name, state: stateOf(agent.stage) }, "system", "agent-record");
  const won = (await dataStores.agents(itemsPool).query(`UPDATE agent SET member_id = $1 WHERE id = $2 AND member_id IS NULL RETURNING member_id`, [chosen, agent.id])).rows[0] as { member_id?: string } | undefined;
  if (!won) {
    //  다른 쪽이 먼저 이었다 — 내가 새로 만든 구성원은 쓰지 않는다. 단 두 쪽이 같은 후보를 골랐으면(둘 다 «없음» 을 보고 같은 id 를 만들었다) 그 구성원이 곧
    //   이긴 쪽의 구성원이라 끄지 않는다 — 끄면 이긴 쪽 실행이 띄우기에서 실패한다(격리 리뷰 R3 N1).
    const winner = await agentMemberId(agent.id);
    if (!winner) throw new Error(`에이전트 '${agent.key}' 의 구성원을 잇지 못했습니다`);
    if (created && chosen !== winner) await upsertMember({ id: chosen, state: "inactive" }, "system", "agent-record").catch((e) => logger.warn({ err: String(e), member: chosen }, "[agent-member] 진 쪽 구성원을 끄지 못했다"));
    await fillAgentAvatar(agent.key, winner);
    return winner;
  }
  await fillAgentAvatar(agent.key, chosen);
  await joinWorkspace(chosen);
  void announcePeopleChanged("agent-member");   // 열려 있는 화면의 팀원 · 담당 고르기에 새 에이전트가 나온다
  return chosen;
}

/**
 * 이어진 구성원의 이름 · 상태를 에이전트에 맞춘다(이름이 바뀌었거나 물러남 · 되살아남). 바뀐 것이 없으면 쓰지 않는다.
 *  구성원 행이 없어졌으면(되돌린 판에서 지움 등) 같은 id 로 다시 만든다 — 두면 그 에이전트는 영구히 못 돈다(격리 리뷰 R3 N5).
 *  관리자 · 소유자 역할이나 admin · runtime 권한을 받아 있으면(가드가 없던 판에서 받음) 구성원 역할로 내린다 — 두면 이름 · 단계 변경마다 저장이 거절돼
 *   실행 접수가 막히고 멈춤이 구성원을 끄지 못한다(R3 N5).
 */
export async function syncAgentMember(agent: { key: string; name: string; stage: string; member_id: string }): Promise<void> {
  const m = await getMember(agent.member_id);
  const want = stateOf(agent.stage);
  if (!m) {
    logger.warn({ agent: agent.key, member: agent.member_id }, "[agent-member] 이어진 구성원이 없어 다시 만든다");
    await upsertMember({ id: agent.member_id, kind: "agent", display_name: agent.name, state: want }, "system", "agent-record");
    await fillAgentAvatar(agent.key, agent.member_id);
    await joinWorkspace(agent.member_id);
    void announcePeopleChanged("agent-member");
    return;
  }
  if (m.kind === "agent" && !m.avatar && !m.avatar_char && !m.avatar_color) await fillAgentAvatar(agent.key, agent.member_id);
  const scopes = Array.isArray(m.scopes) ? m.scopes : [];
  const overpowered = m.role === "admin" || m.role === "owner" || scopes.some((x) => x === "admin" || x === "runtime");
  if (!overpowered && m.display_name === agent.name && m.state === want && m.kind === "agent") return;
  if (overpowered) logger.warn({ agent: agent.key, member: agent.member_id, role: m.role }, "[agent-member] 에이전트 구성원의 관리 권한을 걷는다");
  await upsertMember({
    id: agent.member_id, kind: "agent", display_name: agent.name, state: want,
    ...(overpowered ? (m.role ? { role: "member" as const } : { scopes: scopes.filter((x) => x !== "admin" && x !== "runtime") }) : {}),
  }, "system", "agent-record");
  void announcePeopleChanged("agent-member");
}

/** 에이전트 구성원의 권한 요약 — 「에이전트」 설정의 «권한» 타일(역할 · 팀 · 데이터소스). 관리자가 구성원처럼 정한다. */
export async function identitySummary(memberId: string): Promise<{ member_id: string; state: string | null; role: string | null; teams: Array<{ id: string; name: string }>; db_sources: string[] }> {
  const m = (await itemsPool.query(`SELECT state, to_jsonb(m)->>'role' AS role FROM org_member m WHERE m.id = $1`, [memberId])).rows[0] as { state?: string; role?: string | null } | undefined;
  const teams = (await itemsPool.query(
    `SELECT t.id::text AS id, COALESCE(t.name, t.key) AS name FROM team_member tm JOIN team t ON t.id = tm.team_id WHERE tm.member_id = $1 AND t.state <> 'archived' ORDER BY t.sort, t.name`, [memberId])).rows as Array<{ id: string; name: string }>;
  const [{ listSourceConfigs, refreshSources }, { memberHasDbSource }] = await Promise.all([import("../../db/sources.js"), import("../../org/store/db-source-grants.js")]);
  const dbs: string[] = [];
  await refreshSources();
  for (const s of listSourceConfigs()) if (await memberHasDbSource(memberId, s.name)) dbs.push(s.name);
  return { member_id: memberId, state: m?.state ?? null, role: m?.role ?? null, teams, db_sources: dbs };
}

/** 그 에이전트(key)에 이어진 구성원 id — 없거나 칸이 아직 없으면(롤 창) null. 작업 토큰 · 작업 허락이 부른다. */
export async function memberOfAgentKey(key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  try {
    const r = (await itemsPool.query(`SELECT member_id FROM agent WHERE key = $1`, [key])).rows[0] as { member_id?: string | null } | undefined;
    return r?.member_id ?? null;
  } catch (e) {
    if (isUndefinedColumn(e) || (e as { code?: string })?.code === "42P01") return null;
    throw e;
  }
}

/**
 * 이 구성원이 물러난 에이전트의 것이면 바깥 앱 계정을 지우고 true(#6818) — 로그인 창을 열어 둔 사이에 물러나면 물러날 때 지운 뒤에 토큰이 들어온다(oauth-broker 의 state 는 10분 산다).
 *  물러나는 트랜잭션이 그 줄을 쥐고 있으면 끝날 때까지 기다렸다가 본다(FOR SHARE). 사람이거나 일하는 에이전트면 아무것도 하지 않는다.
 */
export async function dropAccountsIfRetired(memberId: string): Promise<boolean> {
  let stage: string | undefined;
  try { stage = ((await itemsPool.query(`SELECT stage FROM agent WHERE member_id = $1 FOR SHARE`, [memberId])).rows[0] as { stage?: string } | undefined)?.stage; }
  catch (e) { if (isUndefinedColumn(e) || (e as { code?: string })?.code === "42P01") return false; throw e; }
  if (stage !== "retired") return false;
  await dataStores.auth(itemsPool).query(`DELETE FROM member_secret WHERE owner = $1`, [`member:${memberId}`]);
  return true;
}

/**
 * 실행 전에 그 에이전트의 구성원을 보장하고 id 를 돌려준다(I3 — 구성원 없는 옛 에이전트도 첫 실행에 생긴다). 칸이 아직 없으면(롤 창) null —
 *  부르는 쪽은 종전 갈래 전체(책임자 이름 · 앱 동의 · 앱 토큰)로 간다(격리 리뷰 R1 F8).
 */
export async function agentRunMember(key: string): Promise<string | null> {
  const a = (await itemsPool.query(`SELECT id, key, name, stage FROM agent WHERE key = $1`, [key])).rows[0] as { id: number; key: string; name: string; stage: string } | undefined;
  if (!a) return null;
  try { return await ensureAgentMember(a); }
  catch (e) { if (e instanceof AgentIdentityNotReady) return null; throw e; }
}

/** 에이전트 구성원의 실행 신원(리듬이 이 이름으로 접수한다) — 권한은 구성원의 지금 권한이다. 활성이 아니면 null. */
export async function agentMemberUser(memberId: string): Promise<import("../../context.js").LivelyUser | null> {
  const m = await getMember(memberId);
  if (!m || m.state !== "active") return null;
  const { grantsField, effectiveScopes } = await import("../../auth/permissions.js");
  return { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] };
}
