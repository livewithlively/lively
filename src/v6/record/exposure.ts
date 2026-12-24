// 노출 경고(#5827 1단계 · 대표 결정 2026-12-02) — 에이전트를 통해 원래 못 보는 자료가 전달될 수 있는지.
//  실행마다 읽기를 좁히지 않는 대신(에이전트가 아는 것은 그 에이전트의 결과를 받는 사람 모두가 알 수 있다고 본다), 만들기 · 고치기 때 이 차이를 보인다.
//  받는 사람을 둘로 센다(격리 리뷰 R2 S6):
//   · 바로 받는 사람 = 요청 관계를 펼친 사람 ∪ 책임자(답 · 실행 결과를 받는다 — R1 F3)
//   · 열린 자리로 받는 사람 = 워크스페이스 사람 전원 — 기록 · 지식의 기본 공개범위가 open 이라, 에이전트가 쓴 것은 모두가 볼 수 있다
//  사람 집합은 사람 수를 세는 한 벌(WORKSPACE_PERSON_SQL — 커넥터가 미러한 바깥 사람 · 운영 계정 제외)의 활성 사람이다(R1 F6).
//  세는 것: 공개범위가 members 인 지식 · 자료 · 기록(목표 · 믿음) · 데이터소스 지정 · DB 언마스크 · 비공개 목록(프로젝트 · 폴더).
//   같은 공개범위 SQL 을 두 신원에 돌린다(손으로 옮겨 적지 않는다). 공유 폴더 ACL 은 아직 세지 않는다(다음 판).
//  긴급 열람은 세지 않는다(에이전트 구성원은 관리자가 될 수 없어 열지 못한다). 꺼진 공개범위 축은 건너뛴다. 바깥 DB 의 행 보안은 셀 수 없어 «걸러질 수 있음» 만 적는다.
import { itemsPool } from "../../db/client.js";
import { knowledgeVisSql } from "../knowledge-common.js";
import { sourceVisSql } from "../source-store.js";
import { privateProjectSql, visibleListIds } from "../visibility.js";
import { axisOn } from "../visibility-axes.js";
import { memberHasDbSource } from "../../org/store/db-source-grants.js";
import { listSourceConfigs, refreshSources } from "../../db/sources.js";
import type { Requester } from "./agent-spec.js";

export const EXPOSURE_PEOPLE_MAX = 200;
const ROWS_MAX = 5000;

export interface ExposureCount { count: number; top: Array<{ name: string; n: number }> }
export interface Exposure {
  /** 워크스페이스 사람 가운데 원래 못 보는 것이 하나라도 있는 사람 수(에이전트가 열린 자리에 쓰면 볼 수 있다) */
  people: number;
  /** 그 가운데 이 에이전트에게 요청할 수 있는 사람(책임자 포함 — 답으로 바로 받는다) */
  direct_people: number;
  /** 센 사람 수(200 을 넘으면 200) */
  checked: number;
  /** 사람이 200 을 넘어 일부만 셌나 */
  capped: boolean;
  knowledge: ExposureCount;
  sources: ExposureCount;
  records: ExposureCount;
  db_sources: string[];
  /** 에이전트에게 있고 누군가에게는 없는 DB 언마스크 권한 수 */
  unmask: number;
  lists: number;
  /** 에이전트가 팀원 · 만든 사람인 비공개 프로젝트(초안 · 초대제) 가운데 누군가는 못 보는 것 */
  projects: number;
  /** 에이전트에게 데이터소스가 있으면 — 바깥 DB 는 신원에 따라 따로 걸러질 수 있다 */
  db_note: boolean;
  axes_off: string[];
}

/** 워크스페이스 사람(사람 수를 세는 한 벌)의 활성 사람 — 커넥터가 미러한 바깥 사람 · 운영 계정은 빠진다. */
export async function workspacePeople(): Promise<string[]> {
  const [{ workspacePersonIds }, { managedMode }] = await Promise.all([import("../../org/store/members.js"), import("../../org/tenancy/state.js")]);
  const ids = await workspacePersonIds({ managed: managedMode() });
  //  상태는 여기서 고른다(그 함수는 비활성 사람도 사람으로 센다) — 받는 사람은 활성 사람이다.
  const active = (await itemsPool.query(`SELECT id FROM org_member WHERE id = ANY($1::text[]) AND state = 'active' ORDER BY id`, [[...ids]])).rows as Array<{ id: string }>;
  return active.map((r) => r.id);
}

/**
 * 바로 받는 사람 — 요청 관계를 펼친 사람 ∪ 책임자, 사람 집합과 교집합. 앱(«부를 수 있는 곳»)은 그 앱을 볼 수 있는 사람(공개면 모두 · 아니면 책임자 · 만든 사람).
 */
export async function audienceOf(reqs: readonly Requester[], sponsor: string, people: readonly string[]): Promise<string[]> {
  const set = new Set(people);
  const out = new Set<string>();
  if (set.has(sponsor)) out.add(sponsor);
  for (const r of reqs) {
    if (r.kind === "all") { for (const p of set) out.add(p); continue; }
    if (r.kind === "member" && r.id && set.has(r.id)) { out.add(r.id); continue; }
    if (r.kind === "team" && r.id) {
      const rows = (await itemsPool.query(`SELECT tm.member_id FROM team_member tm WHERE tm.team_id::text = $1`, [r.id])).rows as Array<{ member_id: string }>;
      for (const x of rows) if (set.has(x.member_id)) out.add(x.member_id);
      continue;
    }
    if (r.kind === "app" && r.id) {
      const a = (await itemsPool.query(`SELECT to_jsonb(a)->>'visibility' AS visibility, to_jsonb(a)->>'owner' AS owner, to_jsonb(a)->>'made_by' AS made_by FROM org_app a WHERE a.id = $1`, [r.id])).rows[0] as
        { visibility?: string | null; owner?: string | null; made_by?: string | null } | undefined;
      if (!a) continue;
      if ((a.visibility ?? "all") === "all") { for (const p of set) out.add(p); continue; }
      for (const x of [a.owner, a.made_by]) if (x && set.has(x)) out.add(x);
    }
  }
  return [...out].sort();
}

const top = (counts: Map<string, number>): Array<{ name: string; n: number }> =>
  [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([name, n]) => ({ name, n }));
const tally = (rows: Array<{ id: string; group: string }>, hidden: Set<string>, none: string): ExposureCount => {
  const g = new Map<string, number>();
  for (const r of rows) if (hidden.has(r.id)) g.set(r.group || none, (g.get(r.group || none) ?? 0) + 1);
  return { count: hidden.size, top: top(g) };
};
//  기록 공개범위의 대상 판정(v6/record/service.subjectSql 과 같은 꼴).
const subjectOf = (p: number): string =>
  `((ra.subject_kind='member' AND ra.subject_id=$${p}::text) OR (ra.subject_kind='team' AND EXISTS (SELECT 1 FROM team_member tm WHERE tm.team_id::text=ra.subject_id AND tm.member_id=$${p}::text)))`;

/**
 * 에이전트 구성원이 보는데 사람 가운데 누군가는 못 보는 것. direct = 바로 받는 사람(요청 관계 ∪ 책임자), everyone = 워크스페이스 사람 전원.
 *  셀 사람은 바로 받는 사람을 먼저 넣고 200 명까지다.
 */
export async function exposureOf(agentMemberId: string, direct: readonly string[], everyone: readonly string[]): Promise<Exposure> {
  const all = [...new Set([...direct, ...everyone])].filter((p) => p !== agentMemberId);
  const checked = all.slice(0, EXPOSURE_PEOPLE_MAX);
  const directSet = new Set(direct);
  const exposed = new Set<string>();
  const axesOff: string[] = [];
  const listsOf = new Map<string, Set<number> | null>();
  const lists = async (m: string): Promise<Set<number> | null> => { if (!listsOf.has(m)) listsOf.set(m, await visibleListIds(m)); return listsOf.get(m)!; };

  // 지식(공개범위 members)
  let knowledge: ExposureCount = { count: 0, top: [] };
  if (await axisOn("knowledge")) {
    const rows = (await itemsPool.query(
      `SELECT k.name AS id, COALESCE(c.name, '') AS "group" FROM knowledge k
         LEFT JOIN knowledge_category kc ON kc.name = k.name LEFT JOIN category c ON c.id = kc.category_id
        WHERE k.visibility = 'members' AND ${knowledgeVisSql(1, await lists(agentMemberId), "k")} LIMIT ${ROWS_MAX}`, [agentMemberId])).rows as Array<{ id: string; group: string }>;
    if (rows.length) {
      const names = rows.map((r) => r.id);
      const hidden = new Set<string>();
      for (const p of checked) {
        const h = (await itemsPool.query(
          `SELECT k.name FROM knowledge k WHERE k.name = ANY($2::text[]) AND NOT ${knowledgeVisSql(1, await lists(p), "k")}`, [p, names])).rows as Array<{ name: string }>;
        if (h.length) { exposed.add(p); for (const x of h) hidden.add(x.name); }
      }
      knowledge = tally(rows, hidden, "분류 없음");
    }
  } else axesOff.push("knowledge");

  // 자료(공개범위 members)
  let sources: ExposureCount = { count: 0, top: [] };
  if (await axisOn("source")) {
    const rows = (await itemsPool.query(
      `SELECT s.id::text AS id, COALESCE(s.external_system, s.kind, '') AS "group" FROM source s WHERE s.visibility = 'members' AND ${sourceVisSql(1)} LIMIT ${ROWS_MAX}`,
      [agentMemberId])).rows as Array<{ id: string; group: string }>;
    if (rows.length) {
      const ids = rows.map((r) => Number(r.id));
      const hidden = new Set<string>();
      for (const p of checked) {
        const h = (await itemsPool.query(`SELECT s.id::text AS id FROM source s WHERE s.id = ANY($2::int[]) AND NOT ${sourceVisSql(1)}`, [p, ids])).rows as Array<{ id: string }>;
        if (h.length) { exposed.add(p); for (const x of h) hidden.add(x.id); }
      }
      sources = tally(rows, hidden, "기타");
    }
  } else axesOff.push("source");

  // 기록(목표 · 믿음 — 공개범위 members). 축과 무관하게 기록의 공개범위는 늘 걸린다(v6/record/service.canSeeRecord).
  let records: ExposureCount = { count: 0, top: [] };
  try {
    const rows = (await itemsPool.query(
      `SELECT ra.record_kind || ':' || ra.record_id AS id, ra.record_kind AS "group" FROM record_audience ra
        WHERE ${subjectOf(1)} AND (
          (ra.record_kind = 'goal' AND EXISTS (SELECT 1 FROM goal g WHERE g.id = ra.record_id AND g.visibility = 'members'))
          OR (ra.record_kind = 'belief' AND EXISTS (SELECT 1 FROM belief b WHERE b.id = ra.record_id AND b.visibility = 'members')))
        GROUP BY ra.record_kind, ra.record_id LIMIT ${ROWS_MAX}`, [agentMemberId])).rows as Array<{ id: string; group: string }>;
    if (rows.length) {
      const keys = rows.map((r) => r.id);
      const hidden = new Set<string>();
      for (const p of checked) {
        const seen = new Set(((await itemsPool.query(
          `SELECT DISTINCT ra.record_kind || ':' || ra.record_id AS id FROM record_audience ra WHERE (ra.record_kind || ':' || ra.record_id) = ANY($2::text[]) AND ${subjectOf(1)}`,
          [p, keys])).rows as Array<{ id: string }>).map((r) => r.id));
        const miss = keys.filter((k) => !seen.has(k));
        if (miss.length) { exposed.add(p); for (const k of miss) hidden.add(k); }
      }
      records = tally(rows.map((r) => ({ ...r, group: r.group === "goal" ? "목표" : "믿음" })), hidden, "기록");
    }
  } catch (e) {
    if ((e as { code?: string })?.code !== "42P01") throw e;   // 기록 표가 없는 배포
  }

  // 데이터소스 지정
  const dbSources: string[] = [];
  const agentSources: string[] = [];
  await refreshSources();
  for (const s of listSourceConfigs()) if (await memberHasDbSource(agentMemberId, s.name)) agentSources.push(s.name);
  for (const s of agentSources) {
    let any = false;
    for (const p of checked) if (!(await memberHasDbSource(p, s))) { exposed.add(p); any = true; }
    if (any) dbSources.push(s);
  }

  // DB 언마스크 권한(구성원마다 — 가린 칸을 그대로 본다)
  let unmask = 0;
  try {
    const live = `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`;
    const mine = (await itemsPool.query(`SELECT DISTINCT source, table_name, column_name FROM org_db_unmask_grant WHERE member_id = $1 AND ${live}`, [agentMemberId])).rows as
      Array<{ source: string; table_name: string; column_name: string }>;
    if (mine.length) {
      const hidden = new Set<string>();
      for (const p of checked) {
        const theirs = (await itemsPool.query(`SELECT DISTINCT source, table_name, column_name FROM org_db_unmask_grant WHERE member_id = $1 AND ${live}`, [p])).rows as
          Array<{ source: string; table_name: string; column_name: string }>;
        let hit = false;
        for (const g of mine) {
          const covered = theirs.some((t) => t.source === g.source && t.table_name === g.table_name && (t.column_name === g.column_name || t.column_name === "*"));
          if (!covered) { hidden.add(`${g.source}.${g.table_name}.${g.column_name}`); hit = true; }
        }
        if (hit) exposed.add(p);
      }
      unmask = hidden.size;
    }
  } catch (e) {
    if ((e as { code?: string })?.code !== "42P01") throw e;
  }

  // 비공개 목록(프로젝트 · 폴더) · 비공개 프로젝트
  let listCount = 0, privateProjects = 0;
  if (await axisOn("project")) {
    const a = await lists(agentMemberId);
    if (a) {
      const hidden = new Set<number>();
      for (const p of checked) {
        const v = await lists(p);
        if (v === null) continue;
        let hit = false;
        for (const id of a) if (!v.has(id)) { hidden.add(id); hit = true; }
        if (hit) exposed.add(p);
      }
      listCount = hidden.size;
    }
    //  비공개 프로젝트(초안 · 초대제 — 만든 사람과 팀원만 본다) — 에이전트가 들어 있는 것을 그 밖의 사람은 못 본다(격리 리뷰 R4 F8).
    try {
      const priv = (await itemsPool.query(
        `SELECT p.id, p.created_by FROM project p WHERE p.level = 'project' AND ${privateProjectSql("p")}
            AND (p.created_by = $1 OR EXISTS (SELECT 1 FROM project_member pm WHERE pm.project_id = p.id AND pm.member_id = $1))`, [agentMemberId])).rows as Array<{ id: number; created_by: string | null }>;
      if (priv.length) {
        const mem = new Map<number, Set<string>>();
        for (const r of priv) mem.set(Number(r.id), new Set(r.created_by ? [r.created_by] : []));
        for (const r of (await itemsPool.query(`SELECT project_id, member_id FROM project_member WHERE project_id = ANY($1::int[])`, [priv.map((x) => Number(x.id))])).rows as Array<{ project_id: number; member_id: string }>) {
          mem.get(Number(r.project_id))?.add(r.member_id);
        }
        const hidden = new Set<number>();
        for (const p of checked) {
          let hit = false;
          for (const [id, set] of mem) if (!set.has(p)) { hidden.add(id); hit = true; }
          if (hit) exposed.add(p);
        }
        privateProjects = hidden.size;
      }
    } catch (e) {
      if (!["42P01", "42703"].includes((e as { code?: string })?.code ?? "")) throw e;
    }
  } else axesOff.push("project");

  return {
    people: exposed.size, direct_people: [...exposed].filter((p) => directSet.has(p)).length,
    checked: checked.length, capped: all.length > EXPOSURE_PEOPLE_MAX,
    knowledge, sources, records, db_sources: dbSources, unmask, lists: listCount, projects: privateProjects, db_note: agentSources.length > 0, axes_off: axesOff,
  };
}
