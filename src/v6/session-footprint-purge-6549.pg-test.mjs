// #6549 실제 PG: 세션 완전 삭제가 **고른 것만** 지우는가.
//  (a) 작업 기록을 id 로 고르면 그 세션 것 중 그 id 만 지운다. 남의 세션 작업 기록 id 를 실어도 0건이다.
//  (b) ClickUp 미러 프로젝트(external_id 있음)는 골라 보내도 남는다(1안).
//  (c) 남는 지식이 쓰는 자료는 골라 보내도 남는다. 고른 지식에만 붙은 자료는 지운다.
//  (d) 아무것도 고르지 않으면 결과물은 하나도 지우지 않는다.
//  그리고 발자국이 확인창에 필요한 새 필드(activity_list · has_folder · task_count · external · knowledge_names)를 준다.
import assert from 'node:assert/strict';
const { itemsPool } = await import('../../dist/db/client.js');
const { sessionFootprint, purgeFootprint, sourcePurgeable } = await import('../../dist/v6/session-footprint-store.js');

const TAG = '__fp6549__';
const OWNER = TAG + 'owner';
const SID = '6549aaaa-0000-4000-8000-000000000001';
const TMUX = 'box-fp6549-aaaa0001';
const TMUX_OTHER = 'box-fp6549-bbbb0002';
const q = (sql, p = []) => itemsPool.query(sql, p);

async function cleanup() {
  await q(`DELETE FROM activity WHERE session_id = ANY($1)`, [[TMUX, TMUX_OTHER]]);
  await q(`DELETE FROM session_project WHERE session_id = ANY($1)`, [[SID, TMUX]]);
  await q(`DELETE FROM project WHERE name LIKE $1`, [TAG + '%']);
  await q(`DELETE FROM knowledge WHERE name LIKE $1`, [TAG + '%']);
  await q(`DELETE FROM source WHERE title LIKE $1`, [TAG + '%']);
  await q(`DELETE FROM session WHERE session_id = $1`, [SID]);
  await q(`DELETE FROM org_session_state WHERE id = ANY($1)`, [[TMUX, TMUX_OTHER]]);
  await q(`DELETE FROM org_content_audit WHERE actor = $1 OR entity_key LIKE $2`, [OWNER, TAG + '%']);
}

async function seed() {
  await q(`INSERT INTO session(node_id, session_id, first_seen, last_seen) VALUES ('', $1, now() - interval '2 hours', now() + interval '1 hour')`, [SID]);
  await q(`INSERT INTO org_session_state(id, owner, claude_session_id) VALUES ($1, $2, $3)`, [TMUX, OWNER, SID]);
  await q(`INSERT INTO org_session_state(id, owner) VALUES ($1, $2)`, [TMUX_OTHER, OWNER]);
  const acts = [];
  for (const t of ['첫 기록', '둘째 기록', '셋째 기록']) {
    acts.push(Number((await q(`INSERT INTO activity(type, title, session_id, created_at) VALUES ('other', $1, $2, now()) RETURNING id`, [TAG + t, TMUX])).rows[0].id));
  }
  const other = Number((await q(`INSERT INTO activity(type, title, session_id, created_at) VALUES ('other', $1, $2, now()) RETURNING id`, [TAG + '남의 기록', TMUX_OTHER])).rows[0].id);
  const p1 = Number((await q(`INSERT INTO project(level, name, status, folder, created_at) VALUES ('project', $1, 'todo', $2, now()) RETURNING id`, [TAG + 'p1', 'fp6549-p1'])).rows[0].id);
  await q(`INSERT INTO project(level, name, status, parent_id, created_at) VALUES ('task', $1, 'todo', $2, now())`, [TAG + 'p1-task', p1]);
  const p2 = Number((await q(`INSERT INTO project(level, name, status, external_system, external_id, created_at) VALUES ('project', $1, 'todo', 'clickup', 'cu-fp6549', now()) RETURNING id`, [TAG + 'p2'])).rows[0].id);
  for (const p of [p1, p2]) await q(`INSERT INTO session_project(session_id, project_id) VALUES ($1, $2)`, [SID, p]);
  const k1 = TAG + 'k1', k2 = TAG + 'k2';
  for (const k of [k1, k2]) {
    await q(`INSERT INTO knowledge(name, title, body_md, created_at) VALUES ($1, $1, 'body', now())`, [k]);
    await q(`INSERT INTO org_content_audit(entity, entity_key, op, actor, at, after) VALUES ('knowledge', $1, 'insert', $2, now(), $3)`, [k, OWNER, { body_md: 'body' }]);
  }
  const s1 = Number((await q(`INSERT INTO source(kind, title) VALUES ('other', $1) RETURNING id`, [TAG + 's1-both'])).rows[0].id);
  const s2 = Number((await q(`INSERT INTO source(kind, title) VALUES ('other', $1) RETURNING id`, [TAG + 's2-k1only'])).rows[0].id);
  await q(`INSERT INTO knowledge_source(name, source_id) VALUES ($1, $2), ($3, $2), ($1, $4)`, [k1, s1, k2, s2]);
  return { acts, other, p1, p2, k1, k2, s1, s2 };
}

const count = async (sql, p) => Number((await q(sql, p)).rows[0].n);

try {
  await cleanup();
  const d = await seed();

  // ── 발자국 새 필드 ──
  const fp = await sessionFootprint('', SID, OWNER);
  assert.equal(fp.tmux_session_id, TMUX);
  assert.equal(fp.activities, 3, '개수는 그대로 준다');
  assert.ok(Array.isArray(fp.activity_list), '작업 기록 목록(activity_list)을 준다');
  assert.deepEqual(fp.activity_list.map((a) => a.id).sort((a, b) => a - b), [...d.acts].sort((a, b) => a - b), '이 세션 것만, 전부');
  assert.ok(fp.activity_list.every((a) => typeof a.title === 'string' && a.title.startsWith(TAG) && typeof a.at === 'string'));
  const p1 = fp.projects.find((p) => p.id === d.p1), p2 = fp.projects.find((p) => p.id === d.p2);
  assert.deepEqual({ has_folder: p1.has_folder, task_count: p1.task_count, external: p1.external }, { has_folder: true, task_count: 1, external: false });
  assert.equal(p2.external, true, 'ClickUp 미러 표시');
  const s1 = fp.sources.find((s) => s.id === d.s1), s2 = fp.sources.find((s) => s.id === d.s2);
  assert.deepEqual(s1.knowledge_names, [d.k1, d.k2]);
  assert.deepEqual(s2.knowledge_names, [d.k1]);
  assert.equal(sourcePurgeable(s1, new Set([d.k1])), false, '남는 지식(k2)이 쓰는 자료');
  assert.equal(sourcePurgeable(s2, new Set([d.k1])), true, '고른 지식에만 붙은 자료');
  console.log('ok #6549 발자국: activity_list · has_folder · task_count · external · knowledge_names');

  // ── (d) 아무것도 안 고름 ──
  const before = {
    act: await count(`SELECT count(*)::int n FROM activity WHERE session_id = ANY($1)`, [[TMUX, TMUX_OTHER]]),
    pj: await count(`SELECT count(*)::int n FROM project WHERE name LIKE $1`, [TAG + '%']),
    kn: await count(`SELECT count(*)::int n FROM knowledge WHERE name LIKE $1`, [TAG + '%']),
    src: await count(`SELECT count(*)::int n FROM source WHERE title LIKE $1`, [TAG + '%']),
  };
  const r0 = await purgeFootprint({ knowledge: [], revert: [], projects: [], sources: [], tasks: [], categories: [], activities: [] }, TMUX, fp.window.from, OWNER);
  assert.deepEqual([r0.knowledge_deleted, r0.projects_deleted, r0.sources_deleted, r0.activities_deleted, r0.tasks_deleted], [0, 0, 0, 0, 0]);
  assert.equal(await count(`SELECT count(*)::int n FROM activity WHERE session_id = ANY($1)`, [[TMUX, TMUX_OTHER]]), before.act);
  assert.equal(await count(`SELECT count(*)::int n FROM project WHERE name LIKE $1`, [TAG + '%']), before.pj);
  assert.equal(await count(`SELECT count(*)::int n FROM knowledge WHERE name LIKE $1`, [TAG + '%']), before.kn);
  assert.equal(await count(`SELECT count(*)::int n FROM source WHERE title LIKE $1`, [TAG + '%']), before.src);
  console.log('ok #6549 (d) 아무것도 안 고르면 결과물은 그대로');

  // ── (a) 작업 기록 id 고르기 ──
  const ra = await purgeFootprint({ activities: [d.acts[0], d.other] }, TMUX, fp.window.from, OWNER);
  assert.equal(ra.activities_deleted, 1, '이 세션의 고른 id 하나만');
  assert.equal(await count(`SELECT count(*)::int n FROM activity WHERE id = ANY($1)`, [[d.acts[1], d.acts[2]]]), 2, '고르지 않은 작업 기록은 남는다');
  assert.equal(await count(`SELECT count(*)::int n FROM activity WHERE id = $1`, [d.other]), 1, '남의 세션 작업 기록은 남는다');
  const rOther = await purgeFootprint({ activities: [d.other] }, TMUX, fp.window.from, OWNER);
  assert.equal(rOther.activities_deleted, 0, '남의 세션 id 만 실으면 0건');
  console.log('ok #6549 (a) 작업 기록은 이 세션의 고른 id 만');

  // ── (b) ClickUp 미러 프로젝트 ──
  const rb = await purgeFootprint({ projects: [d.p2, d.p1] }, TMUX, fp.window.from, OWNER);
  assert.equal(rb.projects_deleted, 1);
  assert.equal(await count(`SELECT count(*)::int n FROM project WHERE id = $1`, [d.p2]), 1, '미러 프로젝트는 남는다');
  assert.equal(await count(`SELECT count(*)::int n FROM project WHERE id = $1`, [d.p1]), 0, '미러 아닌 프로젝트는 지운다');
  assert.deepEqual(rb.project_folders, ['fp6549-p1']);
  console.log('ok #6549 (b) ClickUp 미러 프로젝트는 골라도 남는다');

  // ── (c) 남는 지식이 쓰는 자료 ──
  const rc = await purgeFootprint({ knowledge: [d.k1], sources: [d.s1, d.s2] }, TMUX, fp.window.from, OWNER);
  assert.equal(rc.knowledge_deleted, 1);
  assert.equal(rc.sources_deleted, 1, '고른 지식에만 붙은 자료 하나');
  assert.equal(await count(`SELECT count(*)::int n FROM source WHERE id = $1`, [d.s1]), 1, 'k2 가 쓰는 자료는 남는다');
  assert.equal(await count(`SELECT count(*)::int n FROM source WHERE id = $1`, [d.s2]), 0);
  console.log('ok #6549 (c) 남는 지식이 쓰는 자료는 남는다');
} finally { await cleanup(); await itemsPool.end(); }
