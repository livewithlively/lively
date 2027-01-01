// 세션 발자국(#1850 P2) — "이 세션이 조직에 남긴 것"을 좌표로 모으고, 고른 것만 실제로 지운다.
//
// 세션을 지워도 만든 지식과 수정 내용은 보존한다. 지식에 연결된 자료와 분류도 삭제 후보에서 뺀다.
//
//  ── 세션 id 가 두 체계다 ──
//   대화 기록은 하네스 대화 uuid(`session.session_id`), 작업 기록은 tmux 세션 id(`activity.session_id`,
//   `box-<slug>-<8hex>`)를 쓴다. 둘을 잇는 다리가 `org_session_state.claude_session_id` 뿐이다.
//   다리가 없으면(그 매핑이 안 남은 옛 세션) 작업 기록을 못 찾는다 — 그때는 **빈 목록**을 돌려주고
//   화면이 "찾지 못했다"고 말하게 한다. 추측으로 남의 작업을 끌어오지 않는다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, withTx } from "../db/client.js";
import { auditOrgContent } from "./content-audit.js";

export interface FootprintProject { id: number; name: string; created_here: boolean; touched_after: boolean; other_sessions: number }
export interface FootprintSource { id: number; title: string | null; kind: string | null; linked: false }
//  태스크(#1850 P4) — 세션이 **살아남는 프로젝트 안에** 만든 작업. 프로젝트째 지워지는 것은 CASCADE 가 맡지만,
//  프로젝트가 남으면 그 안의 태스크는 종전 발자국에 안 잡혀 영영 남았다. 좌표는 project.created_by + created_at 창.
//  ⚠ 외부 미러(external_id 있는 것)는 빼고, 창이 끝난 뒤 감사 행이 붙은 것도 뺀다(규칙 B).
export interface FootprintTask { id: number; name: string; project_id: number | null; project_name: string | null }
export interface FootprintCategory { id: number; key: string; name: string | null }
export interface SessionFootprint {
  tmux_session_id: string | null;
  window: { from: string; to: string } | null;
  projects: FootprintProject[];
  sources: FootprintSource[];
  tasks: FootprintTask[];
  categories: FootprintCategory[];
  activities: number;
}

// 대화 uuid → tmux 세션 id. 없으면 null(그 세션의 작업 기록은 추적 불가 — 위 주석).
export async function tmuxSessionIdFor(sessionId: string): Promise<string | null> {
  // ⚠ 이 표의 세션 키 컬럼은 `id` 다(`session_id` 아님 — 실측으로 밟았다). 값은 tmux 세션 id(box-<slug>-<8hex>).
  const r = await itemsPool.query(
    `SELECT id FROM org_session_state WHERE claude_session_id = $1 LIMIT 1`, [sessionId]);
  return (r.rows[0]?.id as string | undefined) ?? null;
}

// tmux 세션 id → 중앙 기록이 있는 대화 uuid 들(#1850 P4 — 프로젝트 완전 삭제가 묶음 세션의 발자국을 서버에서
//  스스로 지울 때 쓴다). 다리는 최신 uuid 하나만 담지만, 값이 있으면 그 uuid 의 중앙 기록 위치(node_id)까지 찾아 준다.
export async function claudeSessionIdsFor(tmuxSessionId: string): Promise<Array<{ nodeId: string; sessionId: string }>> {
  const out: Array<{ nodeId: string; sessionId: string }> = [];
  const st = await itemsPool.query(
    `SELECT claude_session_id FROM org_session_state WHERE id = $1 AND claude_session_id IS NOT NULL`, [tmuxSessionId]);
  for (const r of st.rows) {
    const sid = String(r.claude_session_id ?? "");
    if (!sid) continue;
    const s = await itemsPool.query(`SELECT node_id FROM session WHERE session_id = $1 ORDER BY node_id LIMIT 1`, [sid]);
    if (s.rows.length) out.push({ nodeId: String(s.rows[0].node_id ?? ""), sessionId: sid });
  }
  return out;
}

export async function sessionFootprint(nodeId: string, sessionId: string, owner?: string | null): Promise<SessionFootprint> {
  const empty: SessionFootprint = {
    tmux_session_id: null, window: null, projects: [], sources: [], tasks: [], categories: [], activities: 0,
  };

  // 활동 창 — 이 세션이 살아 있던 구간. '만든 것' 판정의 기준자다.
  const s = await itemsPool.query(
    `SELECT first_seen, last_seen FROM session WHERE node_id=$1 AND session_id=$2`, [nodeId, sessionId]);
  if (!s.rows.length) return empty;
  const from = s.rows[0].first_seen as string;
  const to = s.rows[0].last_seen as string;
  const tmux = await tmuxSessionIdFor(sessionId);
  const who = (owner ?? "").trim() || null;   // 세션 주인 — '만든 사람' 판정의 기준. 없으면(옛 호출) 보수 판정.

  // 프로젝트 귀속은 두 id 어느 쪽으로도 기록될 수 있다(캡처 훅은 대화 uuid, 세션 바인딩은 tmux id).
  const ids = [sessionId, ...(tmux ? [tmux] : [])];
  const proj = await itemsPool.query(
    `SELECT DISTINCT p.id, p.name, (p.created_at >= $2 AND p.created_at <= $3) AS created_here,
            EXISTS (SELECT 1 FROM org_content_audit a WHERE a.entity='project' AND a.entity_key = p.id::text AND a.at > $3) AS touched_after,
            (SELECT count(DISTINCT sp2.session_id)::int FROM session_project sp2
              WHERE sp2.project_id = p.id AND NOT (sp2.session_id = ANY($1))) AS other_sessions
       FROM session_project sp JOIN project p ON p.id = sp.project_id
      WHERE sp.session_id = ANY($1)
      ORDER BY p.id`,
    [ids, from, to]);
  const projRows = (): FootprintProject[] => proj.rows.map((r) => ({
    id: Number(r.id), name: String(r.name), created_here: !!r.created_here,
    touched_after: !!r.touched_after, other_sessions: Number(r.other_sessions ?? 0),
  }));

  if (!tmux) return { ...empty, window: { from, to }, projects: projRows() };

  const act = await itemsPool.query(`SELECT count(*)::int AS n FROM activity WHERE session_id = $1`, [tmux]);

  // 세션 중 주인이 작성했고 어느 지식에서도 인용하지 않는 자료만 지울 수 있다.
  let sources: FootprintSource[] = [];
  if (who) {
    const src = await itemsPool.query(
      `SELECT s.id, s.title, s.kind
         FROM source s
        WHERE s.provenance = 'authored' AND s.created_at >= $1 AND s.created_at <= $2
          AND (s.author = $3 OR s.updated_by = $3)
          AND NOT EXISTS (SELECT 1 FROM knowledge_source ks WHERE ks.source_id = s.id)
        ORDER BY s.id LIMIT 100`,
      [from, to, who]);
    sources = src.rows.map((r) => ({ id: Number(r.id), title: r.title ?? null, kind: r.kind ?? null, linked: false }));
  }

  // 태스크 — 살아남는 프로젝트 안에 창 안에서 주인이 만든 작업(#1850 P4). 이 세션이 만든 프로젝트(created_here)
  //  안의 것은 프로젝트째 CASCADE 로 지워지므로 뺀다(이중 표시 방지). 외부 미러·규칙 B 위반도 뺀다.
  let tasks: FootprintTask[] = [];
  if (who) {
    const createdProjIds = new Set(proj.rows.filter((r) => !!r.created_here).map((r) => Number(r.id)));
    const tk = await itemsPool.query(
      `WITH RECURSIVE cand AS (
          SELECT t.id FROM project t
           WHERE t.level <> 'project' AND t.created_by = $1
             AND t.created_at >= $2 AND t.created_at <= $3
             AND t.external_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM org_content_audit a WHERE a.entity='project' AND a.entity_key = t.id::text AND a.at > $3)
        ), up AS (
          SELECT c.id AS task_id, p.id AS cur, p.parent_id, p.level FROM cand c JOIN project p ON p.id = c.id
          UNION ALL
          SELECT up.task_id, p.id, p.parent_id, p.level FROM up JOIN project p ON p.id = up.parent_id
        )
        SELECT t.id, t.name, root.cur AS project_id, rp.name AS project_name
          FROM cand c JOIN project t ON t.id = c.id
          LEFT JOIN LATERAL (SELECT u.cur FROM up u WHERE u.task_id = c.id AND u.level = 'project' LIMIT 1) root ON true
          LEFT JOIN project rp ON rp.id = root.cur
         ORDER BY t.id LIMIT 100`,
      [who, from, to]);
    tasks = tk.rows
      .filter((r) => r.project_id == null || !createdProjIds.has(Number(r.project_id)))
      .map((r) => ({
        id: Number(r.id), name: String(r.name ?? ""),
        project_id: r.project_id == null ? null : Number(r.project_id),
        project_name: (r.project_name as string) ?? null,
      }));
  }

  // 카테고리 — 창 안에 주인이 만든 분류(첫 감사 행 기준). entity_key 는 key(category-store) —
  //  옛 행은 id 이거나 `<옛 space>/key` 일 수 있어(#1631 space 폐기) 셋 다 본다.
  //  지식이 하나라도 연결된 분류는 뺀다.
  let categories: FootprintCategory[] = [];
  if (who) {
    const cat = await itemsPool.query(
      `SELECT c.id, c.key, c.name
         FROM category c
        WHERE c.created_at >= $1 AND c.created_at <= $2
          AND (SELECT a1.actor FROM org_content_audit a1
                WHERE a1.entity='category' AND (a1.entity_key = c.key OR a1.entity_key = c.id::text
                       OR a1.entity_key ~ ('^[a-z]+/' || c.key || '$'))
                ORDER BY a1.at ASC, a1.id ASC LIMIT 1) = $3
          AND NOT EXISTS (SELECT 1 FROM knowledge_category kc
                           WHERE kc.category_id = c.id)
        ORDER BY c.id LIMIT 50`,
      [from, to, who]);
    categories = cat.rows.map((r) => ({ id: Number(r.id), key: String(r.key), name: (r.name as string) ?? null }));
  }

  return {
    tmux_session_id: tmux,
    window: { from, to },
    projects: projRows(),
    sources,
    tasks,
    categories,
    activities: Number(act.rows[0]?.n ?? 0),
  };
}

// ── 실제 삭제 ───────────────────────────────────────────────────────────────

// 감사 스냅샷 비우기 — **행은 남기고 내용만 비운다**(원준 결정 2026-08-23).
//  행까지 지우면 '누가 언제 지웠나'라는 감사 자체가 사라져 운영이 눈을 잃는다. 반대로 내용을 남기면
//  "지웠는데 본문이 감사 테이블에 그대로"가 되어 파기 요구의 답이 못 된다 — 그 사이가 이것이다.
async function blankAuditSnapshots(client: { query: (sql: string, p: unknown[]) => Promise<unknown> }, entity: string, keys: string[]): Promise<void> {
  if (!keys.length) return;
  await dataStores.auth(client).query(
    `UPDATE org_content_audit SET before = NULL, after = NULL
      WHERE entity = $1 AND entity_key = ANY($2) AND (before IS NOT NULL OR after IS NOT NULL)`,
    [entity, keys]);
}

export interface PurgeSelection {
  projects?: number[];     // 완전 삭제할 프로젝트 id
  sources?: number[];      // 완전 삭제할 자료 id
  tasks?: number[];        // 완전 삭제할 태스크 id (#1850 P4 — 살아남는 프로젝트 안에 만든 것)
  categories?: number[];   // 완전 삭제할 카테고리 id (#1850 P4 — 빈 분류만, 지우기 직전에 서버가 다시 확인)
  activities?: boolean;    // 이 세션의 작업 기록을 지운다
}
export interface PurgeFootprintResult {
  // 예전 화면과의 응답 호환용. 지식은 삭제하거나 되돌리지 않는다.
  knowledge_deleted: 0; knowledge_reverted: 0; knowledge_revert_failed: [];
  projects_deleted: number; project_folders: string[]; sources_deleted: number;
  tasks_deleted: number; categories_deleted: number; activities_deleted: number;
}

// 선택한 항목을 한 트랜잭션에서 지운다.
export async function purgeFootprint(
  sel: PurgeSelection, tmuxSessionId: string | null, actor?: string,
): Promise<PurgeFootprintResult> {
  const ctx = { actor: actor ?? null, source: "web" };
  const pIds = sel.projects ?? [];
  const sIds = sel.sources ?? [];
  const tIds = sel.tasks ?? [];
  const cIds = sel.categories ?? [];
  return withTx(async (client) => {
    const out: PurgeFootprintResult = {
      knowledge_deleted: 0, knowledge_reverted: 0, knowledge_revert_failed: [],
      projects_deleted: 0, project_folders: [], sources_deleted: 0,
      tasks_deleted: 0, categories_deleted: 0, activities_deleted: 0,
    };

    // 프로젝트 완전 삭제 — 같은 원칙(활성 행 + 감사 스냅샷 + 내용 없는 삭제 기록).
    //   폴더(첨부·자료 파일이 사는 곳)는 여기서 지우지 않고 **경로만 돌려준다** — 트랜잭션 밖에서 라우트가 지운다
    //   (DB 롤백은 되지만 디스크 삭제는 되돌릴 수 없으니, DB 가 확정된 뒤에만 손댄다). 원준 결정: 프로젝트를 완전히
    //   지우면 그 안의 자료도 함께.
    if (pIds.length) {
      const f = await client.query(`SELECT folder FROM project WHERE id = ANY($1) AND folder IS NOT NULL`, [pIds]);
      out.project_folders = f.rows.map((r) => String(r.folder)).filter(Boolean);
      const r = await dataStores.projects(client).query(`DELETE FROM project WHERE id = ANY($1)`, [pIds]);
      out.projects_deleted = r.rowCount ?? 0;
      await blankAuditSnapshots(client, "project", pIds.map((n) => String(n)));
      for (const id of pIds) await auditOrgContent("project", String(id), "delete", null, null, ctx);
    }

    // 목록을 읽은 뒤 지식에 연결된 자료는 보존한다. 실제로 지운 행만 감사 기록에 반영한다.
    if (sIds.length) {
      const r = await dataStores.brain(client).query(
        `DELETE FROM source s WHERE s.id = ANY($1)
           AND NOT EXISTS (SELECT 1 FROM knowledge_source ks WHERE ks.source_id = s.id)
         RETURNING s.id`, [sIds]);
      const deleted = r.rows.map((row) => String(row.id));
      out.sources_deleted = deleted.length;
      await blankAuditSnapshots(client, "source", deleted);
      for (const id of deleted) await auditOrgContent("source", id, "delete", null, null, ctx);
    }

    // 태스크 완전 삭제(#1850 P4) — 살아남는 프로젝트 안의 것만 온다(발자국이 그렇게 모은다).
    //   ⚠ level='project' 는 여기로 절대 안 지운다. 하위(subtask)는 FK CASCADE.
    if (tIds.length) {
      const r = await dataStores.projects(client).query(`DELETE FROM project WHERE id = ANY($1) AND level <> 'project'`, [tIds]);
      out.tasks_deleted = r.rowCount ?? 0;
      await blankAuditSnapshots(client, "project", tIds.map((n) => String(n)));
      for (const id of tIds) await auditOrgContent("project", String(id), "delete", null, null, ctx);
    }

    // 카테고리 완전 삭제(#1850 P4) — 지우기 직전에 **빈 분류인지 다시 확인**한다(발자국 조회와 지금 사이에
    //   누가 지식을 물렸을 수 있다). 물려 있으면 그 카테고리는 건너뛴다 — 분류는 조직의 뼈대다.
    if (cIds.length) {
      const r = await dataStores.brain(client).query(
        `DELETE FROM category c WHERE c.id = ANY($1)
           AND NOT EXISTS (SELECT 1 FROM knowledge_category kc WHERE kc.category_id = c.id)
         RETURNING c.id, c.key`, [cIds]);
      out.categories_deleted = r.rowCount ?? 0;
      const ck = r.rows.map((x) => String(x.key));
      await blankAuditSnapshots(client, "category", [...ck, ...r.rows.map((x) => String(x.id))]);
      for (const k of ck) await auditOrgContent("category", k, "delete", null, null, ctx);
    }

    // 작업 기록 — activity_knowledge·activity_touch 는 FK CASCADE 로 함께 정리된다.
    //   tmux 세션 id 로 전부 지운다 — 이 id 는 박스 세션 하나에 고정이고, 같은 박스에서 이어진 옛 대화의 기록도
    //   '이 세션의 기록'이다(#1850 P4 검토 후 유지).
    if (sel.activities && tmuxSessionId) {
      const r = await dataStores.projects(client).query(`DELETE FROM activity WHERE session_id = $1`, [tmuxSessionId]);
      out.activities_deleted = r.rowCount ?? 0;
    }
    return out;
  });
}
