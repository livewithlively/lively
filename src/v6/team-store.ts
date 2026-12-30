// v6 team 데이터 접근 — 조직 내 팀(스쿼드/사일로)과 팀원.
//  ⚠ #4233(원준 2026-09-25): 분류를 팀에 할당하는 개념(team_category · 담당/이해관계)은 폐기했다 — 표도 부팅 때 지운다.
//   권한은 scopes[]/projects[] 와 team_member 로 따로 정해진다(처음부터 분류 담당과 무관했다).
//  itemsPool 직접 + q/one 헬퍼(domainmap/db) 재사용. 감사 org_content_audit(entity='team', entity_key=id) — category-store 동형.
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { q, one } from "../db/client.js";
import { auditOrgContent, restoreSnapshot, type WriteCtx } from "./content-audit.js";

const TEAM_COLS =
  `id, key, name, description, body_md, lead_member_id, state, sort, created_at, updated_at`;

export interface TeamRow {
  id: number; key: string; name: string | null; description: string | null;
  body_md: string | null; lead_member_id: string | null;
  state: string; sort: number; created_at: string; updated_at: string;
  /** 종류(#5799) — team = 소속 팀 · group = 권한 그룹(접근 판정은 같고 보이는 자리만 다르다). */
  kind?: TeamKind;
  /** 이 팀의 구성원이 함께 받는 역할 · 개별 권한(#5799) — 역할을 받은 구성원에게만 더해진다. 없으면 null. */
  access_role?: string | null;
  access_grants?: unknown;
}
export type TeamKind = "team" | "group";
export const isTeamKind = (s: unknown): s is TeamKind => s === "team" || s === "group";
/** 종류 칸을 행에서 꺼내는 식 — 칸 이름으로 고르지 않는다(롤 창에 칸이 아직 없어도 팀 조회가 깨지지 않게 · 없으면 소속 팀). ref = 표 이름 또는 별칭. */
//  팀이 주는 권한(access_role · access_grants)도 같은 까닭으로 행에서 꺼낸다 — 이 식 하나에 함께 싣는다(팀을 읽는 자리가 전부 이 식을 쓴다).
const KIND = (ref: string): string =>
  `COALESCE(to_jsonb(${ref}) ->> 'kind', 'team') AS kind, to_jsonb(${ref}) ->> 'access_role' AS access_role, to_jsonb(${ref}) -> 'access_grants' AS access_grants`;

export interface TeamMemberRow {
  member_id: string; role: string; sort: number;
  display_name?: string | null; // org_member 조인(표시용)
}

export interface TeamDetail extends TeamRow {
  members: TeamMemberRow[];
}

// append-only 감사(org_content_audit, entity='team') — 공유 헬퍼 위임(category/project 동형).
const auditTeam = (entityKey: string, op: string, before: unknown, after: unknown, ctx?: WriteCtx): Promise<void> =>
  auditOrgContent("team", entityKey, op, before, after, ctx);

// ── 조회 ──────────────────────────────────────────────────────────────────
// 목록 — 어드민 팀 패널용. member_count 를 서브쿼리로 동봉(facepile/요약).
export interface TeamListRow extends TeamRow { member_count: number }
export async function listTeams(opts?: { includeArchived?: boolean }): Promise<TeamListRow[]> {
  const where = opts?.includeArchived ? "" : `WHERE state <> 'archived'`;
  const rows: TeamListRow[] = await q(itemsPool, `
    SELECT ${TEAM_COLS.split(",").map((c) => "t." + c.trim()).join(", ")}, ${KIND("t")},
      (SELECT COUNT(*) FROM team_member tm WHERE tm.team_id=t.id)::int AS member_count
    FROM team t ${where} ORDER BY t.sort, t.name NULLS LAST, t.key`);
  //  #5827 1단계 — 팀 인원은 사람만: 에이전트에 이어진 구성원(«에이전트 구성원» 판정은 kind 가 아니라 agent.member_id 연결이다)을 뺀다(격리 리뷰 R4 F6).
  //   기록 표가 없는 배포(42P01)에서는 뺄 것도 없다.
  const agents = await q(itemsPool, `SELECT tm.team_id, count(*)::int AS n FROM team_member tm JOIN agent a ON to_jsonb(a)->>'member_id' = tm.member_id GROUP BY tm.team_id`)
    .catch(() => []) as Array<{ team_id: number; n: number }>;
  if (!agents.length) return rows;
  const byTeam = new Map(agents.map((x) => [Number(x.team_id), Number(x.n)]));
  return rows.map((r) => ({ ...r, member_count: Math.max(0, Number(r.member_count) - (byTeam.get(Number(r.id)) ?? 0)) }));
}

export async function getTeam(id: number): Promise<TeamDetail | undefined> {
  const team: TeamRow | undefined = await one(itemsPool, `SELECT ${TEAM_COLS}, ${KIND("team")} FROM team WHERE id=$1`, [id]);
  if (!team) return undefined;
  const members: TeamMemberRow[] = await q(itemsPool, `
    SELECT tm.member_id, tm.role, tm.sort, m.display_name, COALESCE(m.kind, 'human') AS kind
    FROM team_member tm LEFT JOIN org_member m ON m.id=tm.member_id
    WHERE tm.team_id=$1 ORDER BY tm.sort, m.display_name NULLS LAST, tm.member_id`, [id]);
  return { ...team, members };
}

export async function getTeamByKey(key: string): Promise<TeamRow | undefined> {
  return one(itemsPool, `SELECT ${TEAM_COLS} FROM team WHERE key=$1 AND state<>'archived'`, [key]);
}

// 주어진 id 중 **실재하는 팀**만(#1313 R45) — grant 대상(공개범위) 검증 공용. 오타 id 로 잠그면 아무도 못 여는
//  리스트가 되므로, 잠그기 전에 대상 팀이 실재하는지 확인한다(archived 도 실재로 친다 — 존재 확인이지 상태 판정이 아니다).
export async function existingTeamIds(ids: number[]): Promise<number[]> {
  const rows = await q(itemsPool, `SELECT id FROM team WHERE id = ANY($1::int[])`, [ids]);
  return rows.map((r: { id: number }) => Number(r.id));
}

// 팀이 실제로 접근권한의 주체가 됐나(#1291 v2) — 팀을 대상(subject)으로 지정한 grant 가 하나라도 있으면
//  팀 편집 = 권한 편집이다. 리스트·폴더·지식·소스·DB 소스, 그리고 팀이 구성원에게 주는 권한(#5799)을 한 번에 본다(어느 하나라도 있으면 true).
//  #5827 1단계 — 에이전트의 요청 관계에 팀이 있어도 같다(그 팀에 들면 그 에이전트에게 일을 맡긴다 — 자기를 넣어 요청자가 되지 못하게 · 격리 리뷰 R2 S1).
//   기록 표가 없는 배포(42P01)에서는 그 갈래만 뺀다 — 이 판정이 깨지면 팀 편집이 통째로 닫힌다(anyTeamGrantCached 는 실패를 «있음» 으로 본다).
export async function anyTeamGrant(): Promise<boolean> {
  try {
    //   기록(목적 · 믿음)을 팀 대상으로 연 것도 같다 — 그 팀에 들면 그 기록이 열린다(격리 리뷰 R4 F5).
    const a = await itemsPool.query(`SELECT 1 WHERE EXISTS (SELECT 1 FROM agent a WHERE COALESCE(to_jsonb(a) -> 'requesters', '[]'::jsonb) @> '[{"kind":"team"}]'::jsonb)
                                         OR EXISTS (SELECT 1 FROM record_audience ra WHERE ra.subject_kind = 'team')`);
    if ((a.rowCount ?? 0) > 0) return true;
  } catch (e) {
    if ((e as { code?: string })?.code !== "42P01") throw e;
  }
  const r = await itemsPool.query(
    `SELECT 1 WHERE EXISTS(SELECT 1 FROM project_list_team)
               OR EXISTS(SELECT 1 FROM project_folder_member WHERE subject_kind='team')
               OR EXISTS(SELECT 1 FROM knowledge_member WHERE subject_kind='team')
               OR EXISTS(SELECT 1 FROM source_member WHERE subject_kind='team')
               OR EXISTS(SELECT 1 FROM org_db_source_grant WHERE subject_kind='team')
               OR EXISTS(SELECT 1 FROM team t WHERE to_jsonb(t) ->> 'access_role' IS NOT NULL
                                                 OR COALESCE(to_jsonb(t) ->> 'access_grants', '{}') NOT IN ('{}', 'null')) LIMIT 1`);
  return (r.rowCount ?? 0) > 0;
}

// ── 쓰기 ──────────────────────────────────────────────────────────────────
export async function createTeam(
  input: { key: string; name?: string; description?: string; body_md?: string; lead_member_id?: string },
  ctx?: WriteCtx,
): Promise<TeamRow> {
  const row: TeamRow = await one(dataStores.identity(itemsPool), `
    INSERT INTO team(key, name, description, body_md, lead_member_id, state, created_at, updated_at)
    VALUES($1,$2,$3,$4,$5,'active',now(),now()) RETURNING ${TEAM_COLS}`,
    [input.key, input.name ?? null, input.description ?? null, input.body_md ?? null, input.lead_member_id ?? null]);
  await auditTeam(String(row.id), "insert", null, row, ctx);
  return row;
}

export async function updateTeam(
  id: number,
  patch: { key?: string; name?: string; description?: string; body_md?: string; lead_member_id?: string | null; state?: string },
  ctx?: WriteCtx,
): Promise<TeamRow> {
  const before: TeamRow | undefined = await one(itemsPool, `SELECT ${TEAM_COLS} FROM team WHERE id=$1`, [id]);
  if (!before) throw new Error(`팀 #${id} 없음`);
  // COALESCE($n, col): undefined→null→기존값 보존(부분 수정). lead_member_id 만 명시적 null 해제 허용($6 분기).
  const row: TeamRow = await one(dataStores.identity(itemsPool), `
    UPDATE team SET
      key=COALESCE($2,key), name=COALESCE($3,name), description=COALESCE($4,description),
      body_md=COALESCE($5,body_md),
      lead_member_id=CASE WHEN $7::bool THEN $6 ELSE COALESCE($6,lead_member_id) END,
      state=COALESCE($8,state), updated_at=now()
    WHERE id=$1 RETURNING ${TEAM_COLS}`,
    [id, patch.key ?? null, patch.name ?? null, patch.description ?? null, patch.body_md ?? null,
     patch.lead_member_id ?? null, patch.lead_member_id === null, patch.state ?? null]);
  await auditTeam(String(id), "update", before, row, ctx);
  return row;
}

/** 팀 종류 바꾸기(#5799) — 만들기 · 고치기와 따로 쓴다(그 문장들에 칸을 넣으면 롤 창에 칸 없는 DB 에서 팀 저장이 전부 깨진다). */
export async function setTeamKind(id: number, kind: TeamKind, ctx?: WriteCtx): Promise<TeamRow> {
  const before: TeamRow | undefined = await one(itemsPool, `SELECT ${TEAM_COLS}, ${KIND("team")} FROM team WHERE id=$1`, [id]);
  if (!before) throw new Error(`팀 #${id} 없음`);
  const row: TeamRow = await one(dataStores.identity(itemsPool), `UPDATE team SET kind=$2, updated_at=now() WHERE id=$1 RETURNING ${TEAM_COLS}, ${KIND("team")}`, [id, kind]);
  await auditTeam(String(id), "update", before, row, ctx);
  return row;
}

/** 팀이 주는 권한 바꾸기(#5799) — 종류와 같은 까닭으로 만들기 · 고치기와 따로 쓴다. role null · 빈 grants = 주는 것 없음. */
export async function setTeamAccess(id: number, access: { role: string | null; grants: Record<string, string> }, ctx?: WriteCtx): Promise<TeamRow> {
  const before: TeamRow | undefined = await one(itemsPool, `SELECT ${TEAM_COLS}, ${KIND("team")} FROM team WHERE id=$1`, [id]);
  if (!before) throw new Error(`팀 #${id} 없음`);
  const grants = Object.keys(access.grants).length ? JSON.stringify(access.grants) : null;
  const row: TeamRow = await one(dataStores.identity(itemsPool),
    `UPDATE team SET access_role=$2, access_grants=$3::jsonb, updated_at=now() WHERE id=$1 RETURNING ${TEAM_COLS}, ${KIND("team")}`, [id, access.role, grants]);
  await auditTeam(String(id), "update", before, row, ctx);
  return row;
}

// 삭제 — team_member 는 FK CASCADE 동반 삭제. 감사 스냅샷으로 본체 복원 가능. 사람전용 게이트는 capability 계층.
export async function deleteTeam(id: number, ctx?: WriteCtx): Promise<{ deleted: boolean; id: number }> {
  const before: TeamRow | undefined = await one(itemsPool, `SELECT ${TEAM_COLS} FROM team WHERE id=$1`, [id]);
  if (!before) throw new Error(`팀 #${id} 없음`);
  await dataStores.identity(itemsPool).query(`DELETE FROM team WHERE id=$1`, [id]);
  await auditTeam(String(id), "delete", before, null, ctx);
  return { deleted: true, id };
}

export async function restoreTeam(before: Record<string, unknown>, ctx?: WriteCtx): Promise<TeamRow> {
  const after = await restoreSnapshot<TeamRow>("team", TEAM_COLS, "id", before);
  await auditTeam(String(after.id), "restore", null, after, ctx);
  return after;
}

// 팀원 전체 교체(셋) — project_member 패턴 동형. members=[{member_id, role}]. role 기본 'member'.
export async function setTeamMembers(
  teamId: number, members: Array<{ member_id: string; role?: string }>, ctx?: WriteCtx,
): Promise<TeamMemberRow[]> {
  const clean = members
    .map((m) => ({ member_id: String(m.member_id ?? "").trim(), role: String(m.role ?? "member").trim() || "member" }))
    .filter((m) => m.member_id);
  // 중복 member_id 제거(마지막 role 우선)
  const dedup = new Map<string, string>();
  for (const m of clean) dedup.set(m.member_id, m.role);
  const before = await q(itemsPool, `SELECT member_id, role FROM team_member WHERE team_id=$1`, [teamId]);
  await dataStores.identity(itemsPool).query(`DELETE FROM team_member WHERE team_id=$1`, [teamId]);
  let i = 0;
  for (const [member_id, role] of dedup) {
    await dataStores.identity(itemsPool).query(
      `INSERT INTO team_member(team_id, member_id, role, sort) VALUES($1,$2,$3,$4)`, [teamId, member_id, role, i++]);
  }
  await auditTeam(String(teamId), "set_members", { members: before }, { members: [...dedup].map(([member_id, role]) => ({ member_id, role })) }, ctx);
  const detail = await getTeam(teamId);
  return detail?.members ?? [];
}

// ── 해석(resolution) — 표면화·주입의 단일 소스 ───────────────────────────────
// 멤버 소속 팀(active) — 겸직이면 여럿.
export async function memberTeams(memberId: string): Promise<TeamRow[]> {
  if (!memberId) return [];
  return q(itemsPool, `
    SELECT ${TEAM_COLS.split(",").map((c) => "t." + c.trim()).join(", ")}, ${KIND("t")}
    FROM team_member tm JOIN team t ON t.id=tm.team_id
    WHERE tm.member_id=$1 AND t.state='active' ORDER BY t.sort, t.key`, [memberId]);
}
