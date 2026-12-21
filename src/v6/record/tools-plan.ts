// =====================================================================
// 계획 도구(#5975) — 목표(goal) → 계획(여기) → 실행(project · task) 가운데 «계획» 층을 읽고 쓴다.
//  표: plan_cycle(주기) · plan_item(계획 항목) · plan_item_project(계획 항목의 실행) · scrum_entry · scrum_line(스크럼) · retro_note(회고)
//   — v6/schema/record.ts ⑪. 변경안 · 판정을 거치지 않는다: 매주 수십 줄이 생기고 날마다 고치는 기록이라 바로 적는다.
//  누가 무엇을 하나
//   · 사람(구성원): 주기를 열고 닫는다 · 계획 항목을 적고 고친다 · 에이전트의 제안을 계획으로 받는다 · 실행을 잇고 뗀다.
//   · 에이전트: 계획 항목을 «제안»으로 적는다(자기 것 · 남의 것) · 자기 항목을 진행 · 끝냄으로 옮긴다 · 실행을 잇는다(뗄 수 있는 것은 자기가 이은 것).
//     제안을 계획으로 받는 것 · 주기를 열고 닫는 것은 하지 못한다 — 에이전트는 자기 약속을 스스로 확정하지 않는다(목적과 같은 규칙).
//   · 스크럼 · 회고는 저마다 자기 것만 적는다(사람은 사람의 것, 에이전트는 에이전트의 것). 에이전트를 붙인 대화 세션에서는 그 에이전트의 것으로 적힌다.
//  주체 표기는 이 기록의 관례다 — 구성원 id 또는 'agent:<key>'(actorOf).
//  입력은 도구 함수 안에서 `i.이름` 으로 읽는다 — 정의(record-spec)와 구현을 대조하는 시험(C2)이 그 꼴을 본다.
// =====================================================================
import { fail, missing, day, actorOf, agentByKey, canSeeRecord, type Q, type RecordCtx, type Row, type Def, type ToolMeta } from "./service.js";
import { projectVisFor, projectVisPredicate, canSeeProjectRowVis } from "../visibility.js";
import { orgTimezone } from "../../org/timezone.js";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type V = any;   // 입력 · 행에서 꺼낸 값 — 꼴은 도구 정의(record-spec)와 스키마(v6/schema/record.ts)가 정한다

const R: ToolMeta = { kind: 'read', surfaces: ['mcp', 'web', 'system'] };
const W: ToolMeta = { kind: 'write', surfaces: ['mcp', 'web'] };

const CYCLE_STATUS = ['planned', 'active', 'closed'];
const ITEM_STATUS = ['proposed', 'planned', 'active', 'done', 'dropped', 'carried_over'];
const ITEM_CLOSED = ['done', 'dropped', 'carried_over'];
const ITEM_LIVE = ['proposed', 'planned', 'active'];
const TRACKS = ['sprint', 'fundamental'];
const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
const ITEM_CLEARABLE = ['detail_md', 'goal_id', 'measure_id', 'priority', 'due_on', 'cycle_id', 'owner'];
/** 함께 하는 쪽의 수 — 맡은 쪽 말고 같이 하는 주체들. 두 사람이 같이 하는 검수 같은 일이 대부분이다. */
const CO_OWNERS_MAX = 8;
/** 에이전트가 스스로 옮길 수 있는 길 — 출발 상태 → 도착 상태. 제안은 거둘 수만 있고(사람이 받는다), 닫힌 항목을 다시 여는 것 · 계획으로 받는 것은 사람의 일이다.
 *  «제안 → 버림 → 계획» 처럼 돌아가는 길로 자기 제안을 스스로 계획으로 만들지 못하게, 막을 것을 적지 않고 되는 것만 적는다(격리 검토 2026-12-07). */
const AGENT_MOVES: Readonly<Record<string, readonly string[]>> = { proposed: ['dropped'], planned: ['active', 'done', 'dropped', 'carried_over'], active: ['done', 'dropped', 'carried_over'] };
const LINES_MAX = 200, LINE_BODY_MAX = 2000;
/** 옮겨 적기 한 번에 받는 스크럼 · 회고의 수 — 넉 달 치 한 팀(사람 다섯 × 영업일 90)이 한 번에 들어간다. */
const IMPORT_MAX = 500;
/** 옮겨 적기 한 번의 줄 수 · 메모 길이 — 한 트랜잭션이 잠금을 오래 쥐지 않게(넉 달 치 한 팀이 수천 줄이다). */
const IMPORT_LINES_MAX = 10_000, IMPORT_NOTE_MAX = 8_000;

// ---------- 날짜 — 'YYYY-MM-DD' 글자로 다룬다(시간대와 무관한 달력 날짜) ----------
/** 'YYYY-MM-DD' 이고 달력에 있는 날 — Date.parse 는 2/30 을 3/2 로 굴려 받으므로 되돌려 같은지 본다(없는 날이 DB 오류로 가지 않게). */
const isDay = (x: unknown): x is string => {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const t = Date.parse(`${x}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === x;
};
/** 시각(ISO) — 옮겨 온 글을 처음 쓴 때. */
const isTime = (x: unknown): x is string => typeof x === 'string' && isDay(x.slice(0, 10)) && x[10] === 'T' && !Number.isNaN(Date.parse(x));
/** 번호(양의 정수) — 글자 · 객체가 bigint 칸까지 가서 DB 오류가 되지 않게. */
const isId = (x: unknown): boolean => (typeof x === 'number' || (typeof x === 'string' && /^\d+$/.test(x))) && Number.isSafeInteger(Number(x)) && Number(x) > 0;
/** 주인의 꼴 — {member} · {agent}(목록 · none 은 주인이 아니다). */
const isOwnerArg = (x: unknown): boolean => !!x && typeof x === 'object' && !Array.isArray(x) && !(x as V).none && (typeof (x as V).member === 'string' || typeof (x as V).agent === 'string');
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** 그 날이 든 주의 월요일. */
const mondayOf = (d: string): string => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const md = (d: string): string => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
/** 워크스페이스 시간대의 오늘 — «오늘 스크럼» 이 서버 시간대(UTC)의 어제로 적히지 않게. */
async function todayOf(c: RecordCtx): Promise<string> {
  const tz = await orgTimezone();
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(c.now));
}

// ---------- 주체 ----------
type Faces = Map<string, Row>;
/** 주체 표기 → 화면이 그릴 꼴. 에이전트는 이어진 구성원 id(얼굴 명부의 열쇠)를 함께 준다. */
async function face(q: Q, who: string | null | undefined, cache: Faces): Promise<Row | null> {
  if (!who) return null;
  const hit = cache.get(who);
  if (hit) return hit;
  let v: Row;
  if (who.startsWith('agent:')) {
    const a = await q.one(`SELECT a.key, a.name, to_jsonb(a)->>'member_id' AS member_id FROM agent a WHERE a.key=$1`, [who.slice(6)]);
    v = { kind: 'agent', id: who, key: who.slice(6), name: a?.name ?? who.slice(6), member_id: a?.member_id ?? null };
  } else {
    const m = await q.one(`SELECT display_name FROM org_member WHERE id=$1`, [who]);
    v = { kind: 'member', id: who, name: m?.display_name ?? who };
  }
  cache.set(who, v);
  return v;
}
/** 입력의 주인({agent} · {member} · {none:true}) → 주체 표기. 에이전트의 구성원 id 를 member 로 줘도 그 에이전트로 읽는다. undefined = 주지 않았다. */
async function ownerOf(q: Q, x: V): Promise<string | null | undefined> {
  if (x === undefined || x === null) return undefined;
  if (typeof x !== 'object' || Array.isArray(x)) fail('invalid', 'owner 는 {agent} · {member} · {none:true} 가운데 하나다');
  if (x.none) return null;
  if (x.agent) {
    const a = await agentByKey(q, String(x.agent));
    if (a.stage === 'retired') fail('bad_state', `에이전트 ${a.key} 는 물러났다`);
    return `agent:${a.key}`;
  }
  if (x.member) {
    const m = (await q.one(`SELECT id, kind FROM org_member WHERE id=$1 AND state='active'`, [String(x.member)])) ?? fail('not_found', `구성원 '${x.member}' 없음`);
    if (m.kind !== 'agent') return String(m.id);
    const a = (await q.one(`SELECT a.key FROM agent a WHERE to_jsonb(a)->>'member_id' = $1::text AND a.stage <> 'retired'`, [m.id])) ?? fail('not_found', `구성원 '${x.member}' 에 이어진 에이전트가 없다`);
    return `agent:${a.key}`;
  }
  return fail('invalid', 'owner 는 {agent} · {member} · {none:true} 가운데 하나다');
}
/** 입력의 «함께 하는 쪽»([{member} | {agent}]) → 주체 표기의 목록. 같은 주체 · 맡은 쪽은 뺀다. undefined = 주지 않았다 · [] = 비운다. */
async function coOwnersOf(q: Q, x: V, owner: string | null): Promise<string[] | undefined> {
  if (x === undefined) return undefined;
  if (x === null) return [];
  if (!Array.isArray(x)) fail('invalid', 'with 는 [{member} | {agent}] 목록이다 — 비우려면 []');
  if (x.length > CO_OWNERS_MAX) fail('invalid', `함께 하는 쪽은 ${CO_OWNERS_MAX}까지다`);
  const out: string[] = [];
  for (const one of x) {
    if (!one || typeof one !== 'object' || Array.isArray(one) || one.none) fail('invalid', 'with 의 줄은 {member} · {agent} 가운데 하나다');
    const who = await ownerOf(q, one);
    if (who && who !== owner && !out.includes(who)) out.push(who);
  }
  return out;
}
/** 저장된 «함께 하는 쪽» — jsonb 배열(옛 행 · 칸이 아직 없는 롤 창은 비어 있다). */
const coOwnersRow = (r: Row): string[] => (Array.isArray(r.co_owners) ? r.co_owners.filter((x: unknown): x is string => typeof x === 'string' && !!x) : []);
/** 걸러 볼 주체(글자) — 'me' 는 부른 쪽. */
const whoFilter = (c: RecordCtx, x: V): string | null => (x == null || x === '' ? null : x === 'me' ? actorOf(c) : String(x));

// ---------- 주기 ----------
const cycleView = (cy: Row): Row => ({ id: cy.id, title: cy.title, period: [day(cy.period_start), day(cy.period_end)], status: cy.status, note_md: cy.note_md,
  planned_at: cy.planned_at, planned_by: cy.planned_by, closed_at: cy.closed_at, closed_by: cy.closed_by, close_note: cy.close_note });
const cycleById = async (q: Q, id: unknown): Promise<Row> => (await q.one(`SELECT * FROM plan_cycle WHERE id=$1`, [id])) ?? fail('not_found', `주기 ${id} 없음`);
/** 번호로, 아니면 그 날(기본 오늘)을 품은 주기 — 없으면 null. */
async function cycleFor(q: Q, c: RecordCtx, cycleId: V, on: V): Promise<Row | null> {
  if (cycleId != null) return cycleById(q, cycleId);
  if (on != null && !isDay(on)) fail('invalid', 'on 은 YYYY-MM-DD 다');
  return q.one(`SELECT * FROM plan_cycle WHERE period_start <= $1::date AND period_end >= $1::date ORDER BY period_start DESC LIMIT 1`, [on ?? await todayOf(c)]);
}
const recentCycles = async (q: Q): Promise<Row[]> => (await q.all(
  `SELECT cy.*, (SELECT count(*)::int FROM plan_item pi WHERE pi.cycle_id = cy.id) AS items,
          (SELECT count(*)::int FROM plan_item pi WHERE pi.cycle_id = cy.id AND pi.status = 'done') AS done
     FROM plan_cycle cy ORDER BY cy.period_start DESC LIMIT 16`)).map((cy: V) => ({ ...cycleView(cy), items: cy.items, done: cy.done }));
async function overlapping(q: Q, start: string, end: string, exceptId: unknown): Promise<Row | null> {
  return q.one(`SELECT id, title FROM plan_cycle WHERE period_start <= $2::date AND period_end >= $1::date AND ($3::bigint IS NULL OR id <> $3::bigint) LIMIT 1`, [start, end, exceptId ?? null]);
}

// ---------- 계획 항목 ----------
/** 항목 행들 → 화면 · 에이전트가 읽는 꼴. 붙은 실행 · 이어진 목적 · 넘겨 온/넘긴 항목 · 스크럼 줄 수를 한 번에 붙인다. */
async function itemViews(q: Q, c: RecordCtx, rows: Row[], faces: Faces): Promise<Row[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const vis = await projectVisFor(c.member);
  const links = await q.all(
    `SELECT l.plan_item_id, l.project_id, l.linked_by, l.linked_via, l.note, p.level, p.name, p.status_category, p.parent_id, par.name AS parent_name,
            (${projectVisPredicate('COALESCE(pr.list_id, p.list_id)', 'COALESCE(pr.id, p.id)', vis)}) AS visible
       FROM plan_item_project l
       JOIN project p ON p.id = l.project_id
       LEFT JOIN project par ON par.id = p.parent_id
       LEFT JOIN project pr ON pr.id = CASE WHEN p.level = 'subtask' THEN par.parent_id WHEN p.level = 'task' THEN par.id ELSE p.id END
      WHERE l.plan_item_id = ANY($1::bigint[]) AND p.trashed_at IS NULL
      ORDER BY l.created_at, l.project_id`, [ids]);
  const goalIds = [...new Set(rows.map((r) => r.goal_id).filter((x) => x != null).map(Number))];
  const goals = new Map<number, Row>();
  for (const g of goalIds.length ? await q.all(`SELECT * FROM goal WHERE id = ANY($1::bigint[])`, [goalIds]) : [])
    goals.set(Number(g.id), (await canSeeRecord(q, c, 'goal', g)) ? { id: g.id, statement: g.statement, status: g.status } : { id: g.id, hidden: true });
  const measureIds = [...new Set(rows.map((r) => r.measure_id).filter((x) => x != null).map(Number))];
  const measures = new Map<number, Row>((measureIds.length
    ? await q.all(`SELECT gm.id, gm.goal_id, m.key AS metric, m.label, m.unit FROM goal_measure gm JOIN metric m ON m.id = gm.metric_id WHERE gm.id = ANY($1::bigint[])`, [measureIds]) : [])
    .map((m: V) => [Number(m.id), m]));
  const next = new Map<number, number>((await q.all(`SELECT id, carried_from_id FROM plan_item WHERE carried_from_id = ANY($1::bigint[])`, [ids])).map((r: V) => [Number(r.carried_from_id), Number(r.id)]));
  const scrum = new Map<number, Row>((await q.all(
    `SELECT plan_item_id, count(*)::int AS lines, count(*) FILTER (WHERE done)::int AS done FROM scrum_line WHERE plan_item_id = ANY($1::bigint[]) GROUP BY plan_item_id`, [ids]))
    .map((r: V) => [Number(r.plan_item_id), { lines: r.lines, done: r.done }]));
  const out: Row[] = [];
  for (const r of rows) {
    const mine = links.filter((l: V) => Number(l.plan_item_id) === Number(r.id));
    const goal = r.goal_id != null ? goals.get(Number(r.goal_id)) ?? null : null;
    const measure = r.measure_id != null && goal && !goal.hidden ? measures.get(Number(r.measure_id)) ?? null : null;
    out.push({
      id: r.id, cycle_id: r.cycle_id, statement: r.statement, detail_md: r.detail_md, track: r.track, status: r.status, priority: r.priority, due_on: day(r.due_on), sort: r.sort,
      owner: await face(q, r.owner, faces),
      with: (await Promise.all(coOwnersRow(r).map((w) => face(q, w, faces)))).filter((f): f is Row => !!f),
      goal, measure: measure ? { id: measure.id, metric: measure.metric, label: measure.label, unit: measure.unit } : null,
      carried_from_id: r.carried_from_id, carried_to_id: next.get(Number(r.id)) ?? null, copied_from_id: r.copied_from_id ?? null,
      //  볼 수 없는 프로젝트는 «있다» 만 싣는다(이름을 싣지 않는다 — 프로젝트의 공개범위를 계획 화면이 넘지 않게).
      projects: mine.map((l: V) => (l.visible === false ? { id: l.project_id, hidden: true, linked_via: l.linked_via }
        : { id: l.project_id, level: l.level, name: l.name, status_category: l.status_category, parent_id: l.parent_id, parent_name: l.parent_name,
          linked_by: l.linked_by, linked_via: l.linked_via, note: l.note })),
      progress: { linked: mine.length, done: mine.filter((l: V) => l.status_category === 'done').length },
      scrum: scrum.get(Number(r.id)) ?? { lines: 0, done: 0 },
      closed_at: r.closed_at, close_note: r.close_note, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at,
    });
  }
  return out;
}

/** 못 끝낸 항목을 다음 주기로 넘긴다 — 앞 항목은 «넘김» 으로 닫고, 같은 내용의 새 항목을 만들어 붙은 실행을 그대로 잇는다. */
async function carryItem(q: Q, c: RecordCtx, it: Row, to: Row): Promise<Row> {
  await q.upd('plan_item', { id: it.id }, { status: 'carried_over', closed_at: c.now, close_note: it.close_note ?? `«${to.title}» 주기로 넘김`, updated_at: c.now });
  const n = await q.ins('plan_item', { cycle_id: to.id, statement: it.statement, detail_md: it.detail_md, track: it.track, goal_id: it.goal_id, measure_id: it.measure_id, owner: it.owner,
    co_owners: coOwnersRow(it), status: 'planned', priority: it.priority, sort: it.sort, carried_from_id: it.id, created_by: actorOf(c), created_at: c.now, updated_at: c.now });
  await q.all(`INSERT INTO plan_item_project (plan_item_id, project_id, linked_by, linked_via, note, created_at)
               SELECT $1, project_id, linked_by, linked_via, note, created_at FROM plan_item_project WHERE plan_item_id = $2`, [n.id, it.id]);
  q.note('plan_item_project', ['plan_item_id', 'project_id', 'linked_by', 'linked_via', 'note', 'created_at']);
  return n;
}

// ---------- 줄(스크럼 · 회고) — 번호가 같은 줄은 제자리에서 고치고, 빠진 줄은 지우고, 새 줄은 넣는다 ----------
function checkLines(m: ReturnType<typeof missing>, xs: V, at: string): void {
  if (xs === undefined) return;
  m.req(Array.isArray(xs) && xs.length <= LINES_MAX, at, `줄의 목록(${LINES_MAX}줄까지)`);
  if (!Array.isArray(xs)) return;
  xs.forEach((x: V, n: number) => m.req(x && typeof x.body === 'string' && x.body.trim() && x.body.length <= LINE_BODY_MAX, `${at}[${n}].body`, `글(${LINE_BODY_MAX.toLocaleString()}자까지)`));
}
/** 맞춘 뒤의 줄 번호를 입력의 차례대로 돌려준다 — 화면이 새 줄의 번호를 받아 두어야 다음 저장이 그 줄을 제자리에서 고친다(안 그러면 저장마다 줄을 새로 넣는다). */
async function syncLines(q: Q, table: 'scrum_line' | 'retro_note', scope: Row, existing: Row[], incoming: V[], now: string, extra: (x: V, old: Row | undefined) => Row): Promise<number[]> {
  const byId = new Map(existing.map((r) => [Number(r.id), r]));
  const kept = new Set<number>();
  const ids: number[] = [];
  for (const [n, x] of incoming.entries()) {
    //  같은 번호가 두 번 오면 뒤의 것은 새 줄이다(앞 줄을 덮어쓰지 않는다). 이 묶음의 것이 아닌 번호도 새 줄이다(남의 줄을 가리켜도 그 줄은 그대로다).
    const hit = x.id != null ? byId.get(Number(x.id)) : undefined;
    const old = hit && !kept.has(Number(hit.id)) ? hit : undefined;
    const done = x.done === undefined ? !!old?.done : !!x.done;
    const row: Row = { seq: n, body: String(x.body).trim(), depth: x.depth ? 1 : 0, done, done_at: done ? (old?.done ? old.done_at : now) : null, ...extra(x, old) };
    if (old) { kept.add(Number(old.id)); await q.upd(table, { id: old.id }, row); ids.push(Number(old.id)); }
    else ids.push(Number((await q.ins(table, { ...scope, ...row, created_at: now })).id));
  }
  for (const r of existing) if (!kept.has(Number(r.id))) await q.del(table, { id: r.id });
  return ids;
}
/** 같은 열쇠의 쓰기를 한 줄로 세운다(트랜잭션이 끝나면 풀린다) — «읽고 없으면 넣는다» 가 동시에 둘 들어와 유일 제약에 걸리지 않게. ON CONFLICT (자연키) 는 쓰지 않는다(스키마 머리말). */
const serialize = (q: Q, key: string): Promise<unknown> => q.all(`SELECT pg_advisory_xact_lock(hashtext($1))`, [key]);
const lineView = (l: Row): Row => ({ id: l.id, body: l.body, depth: l.depth, done: l.done, done_at: l.done_at });

export function registerPlan(def: Def): void {
  // =====================================================================
  // 읽기
  // =====================================================================

  // 주기 하나의 계획 — 계획 화면과 에이전트가 «이번 주에 무엇을 하기로 했나» 를 한 번에 읽는다.
  def('plan_board', R, async (q, c, i) => {
    const today = await todayOf(c);
    const cy = await cycleFor(q, c, i.cycle_id, i.on);
    const faces: Faces = new Map();
    const conds: string[] = [], p: unknown[] = [];
    const owner = whoFilter(c, i.owner);
    //  맡은 쪽으로 거르면 함께 하는 쪽으로 든 항목도 나온다 — «내가 이번 주기에 할 일» 이다.
    if (owner) { p.push(owner); conds.push(`(pi.owner = $${p.length} OR pi.co_owners @> jsonb_build_array($${p.length}::text))`); }
    if (i.goal_id != null) {
      //  볼 수 없는 목적으로는 거르지 못한다 — 그 목적에 어떤 일이 걸려 있는지가 드러난다.
      if (!(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [i.goal_id])))) fail('not_found', `목적 ${i.goal_id} 없음`);
      p.push(i.goal_id); conds.push(`pi.goal_id = $${p.length}`);
    }
    if (i.track != null) { if (!TRACKS.includes(i.track)) fail('invalid', `track 은 ${TRACKS.join(' · ')}`); p.push(i.track); conds.push(`pi.track = $${p.length}`); }
    if (i.status != null) { if (!ITEM_STATUS.includes(i.status)) fail('invalid', `status 는 ${ITEM_STATUS.join(' · ')}`); p.push(i.status); conds.push(`pi.status = $${p.length}`); }
    const where = conds.length ? ` AND ${conds.join(' AND ')}` : '';
    const items = cy ? await itemViews(q, c, await q.all(`SELECT pi.* FROM plan_item pi WHERE pi.cycle_id = $${p.length + 1}${where} ORDER BY pi.sort, pi.id`, [...p, cy.id]), faces) : [];
    //  후보 — 아직 어느 주기에도 넣지 않은 살아 있는 항목(계획 회의가 여기서 골라 주기에 넣는다).
    const backlog = i.backlog ? await itemViews(q, c, await q.all(`SELECT pi.* FROM plan_item pi WHERE pi.cycle_id IS NULL AND pi.status = ANY($${p.length + 1}::text[])${where} ORDER BY pi.sort, pi.id`, [...p, ITEM_LIVE]), faces) : undefined;
    const count = (s: string): number => items.filter((x) => x.status === s).length;
    return { as_of: today, cycle: cy ? cycleView(cy) : null, cycles: await recentCycles(q), items, backlog,
      summary: { total: items.length, proposed: count('proposed'), planned: count('planned'), active: count('active'), done: count('done'), dropped: count('dropped'), carried_over: count('carried_over'),
        unlinked: items.filter((x) => !x.projects.length).length, no_goal: items.filter((x) => !x.goal).length },
      note: cy ? undefined : '그 날을 품은 주기가 없다 — plan_cycle_set {period_start} 로 주기를 만든다' };
  });

  def('plan_item_get', R, async (q, c, i) => {
    const it = (await q.one(`SELECT * FROM plan_item WHERE id=$1`, [i.id])) ?? fail('not_found', `계획 항목 ${i.id} 없음`);
    const faces: Faces = new Map();
    const [v] = await itemViews(q, c, [it], faces);
    v.cycle = it.cycle_id != null ? cycleView(await cycleById(q, it.cycle_id)) : null;
    //  넘겨 온 내력 — 앞 주기의 항목을 거슬러 올라간다(같은 일이 몇 주기째인가).
    const chain: Row[] = [];
    let prev = it.carried_from_id;
    while (prev != null && chain.length < 12) {
      const r = await q.one(`SELECT pi.id, pi.status, pi.carried_from_id, cy.title AS cycle_title FROM plan_item pi LEFT JOIN plan_cycle cy ON cy.id = pi.cycle_id WHERE pi.id=$1`, [prev]);
      if (!r) break;
      chain.push({ id: r.id, status: r.status, cycle_title: r.cycle_title });
      prev = r.carried_from_id;
    }
    v.carried_chain = chain;
    const lines = await q.all(`SELECT l.id, l.body, l.depth, l.done, l.done_at, l.section, e.owner, e.day FROM scrum_line l JOIN scrum_entry e ON e.id = l.entry_id
                                WHERE l.plan_item_id = $1 ORDER BY e.day, e.owner, l.seq`, [it.id]);
    v.scrum_lines = [];
    for (const l of lines) v.scrum_lines.push({ ...lineView(l), section: l.section, day: day(l.day), owner: await face(q, l.owner, faces) });
    return v;
  });

  // 계획에 이어지지 않은 실행 — 그 기간에 생긴 프로젝트 · 태스크 가운데 어느 계획 항목에도(자기도 · 윗 프로젝트도) 붙지 않은 것.
  //  연결을 점검하는 쪽(에이전트 · 회고)이 읽고, 맞는 항목이 있으면 plan_item_link 로 잇는다.
  def('plan_unlinked', R, async (q, c, i) => {
    const cy = i.from == null && i.to == null ? await cycleFor(q, c, i.cycle_id, null) : null;
    const today = await todayOf(c);
    const from = i.from ?? (cy ? day(cy.period_start) : mondayOf(today));
    const to = i.to ?? (cy ? day(cy.period_end) : addDays(mondayOf(today), 6));
    if (!isDay(from) || !isDay(to) || to < from) fail('invalid', 'from · to 는 YYYY-MM-DD 이고 to 가 from 보다 앞서지 않는다');
    const vis = await projectVisFor(c.member);
    if (i.limit != null && !Number.isInteger(Number(i.limit))) fail('invalid', 'limit 은 정수다(1~300)');
    const limit = Math.min(Math.max(Number(i.limit ?? 100), 1), 300);
    const who = whoFilter(c, i.owner);
    const tz = await orgTimezone();
    const rows = await q.all(
      `SELECT p.id, p.level, p.name, p.parent_id, par.name AS parent_name, p.created_by, p.assignee, p.created_at, p.status_category, to_jsonb(p)->>'name_source' AS name_source
         FROM project p
         LEFT JOIN project par ON par.id = p.parent_id
         LEFT JOIN project pr ON pr.id = CASE WHEN p.level = 'task' THEN par.id ELSE p.id END
        WHERE p.level IN ('project','task') AND p.trashed_at IS NULL AND p.archived_at IS NULL
          AND (p.created_at AT TIME ZONE $3)::date BETWEEN $1::date AND $2::date
          AND NOT EXISTS (SELECT 1 FROM plan_item_project l WHERE l.project_id = p.id OR l.project_id = p.parent_id)
          AND ($4::text IS NULL OR p.created_by = $4 OR p.assignee = $4)
          AND ${projectVisPredicate('COALESCE(pr.list_id, p.list_id)', 'COALESCE(pr.id, p.id)', vis)}
        ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit + 1}`, [from, to, tz, who]);
    const faces: Faces = new Map();
    const candidates = cy ? (await q.all(`SELECT id, statement, owner, status FROM plan_item WHERE cycle_id = $1 AND status = ANY($2::text[]) ORDER BY sort, id`, [cy.id, [...ITEM_LIVE, 'done']])) : [];
    const cand: Row[] = [];
    for (const x of candidates) cand.push({ id: x.id, statement: x.statement, status: x.status, owner: await face(q, x.owner, faces) });
    return { from, to, cycle: cy ? cycleView(cy) : null, truncated: rows.length > limit,
      rows: rows.slice(0, limit).map((r: V) => ({ id: r.id, level: r.level, name: r.name, parent_id: r.parent_id, parent_name: r.parent_name, created_by: r.created_by, assignee: r.assignee,
        created_at: r.created_at, status_category: r.status_category, name_source: r.name_source })),
      candidates: cand,
      next: '맞는 계획 항목이 있으면 plan_item_link {id, add_project_ids, note} 로 잇는다 — 없으면 그대로 둔다(계획 밖 실행)' };
  });

  // 스크럼 — 기간(기본 그 주 월~일)의 사람 × 날. «직전 영업일에 한 일» 은 직전 영업일의 줄에서 끝낸 것과 계획 밖에 한 일이다.
  def('scrum_get', R, async (q, c, i) => {
    const today = await todayOf(c);
    if (i.on != null && !isDay(i.on)) fail('invalid', 'on 은 YYYY-MM-DD 다');
    const from = i.from ?? mondayOf(i.on ?? today);
    const to = i.to ?? addDays(from, 6);
    if (!isDay(from) || !isDay(to) || to < from || daysBetween(from, to) > 92) fail('invalid', 'from · to 는 YYYY-MM-DD 이고 석 달을 넘지 않는다');
    const who = whoFilter(c, i.owner);
    const entries = await q.all(`SELECT * FROM scrum_entry WHERE day BETWEEN $1::date AND $2::date AND ($3::text IS NULL OR owner = $3) ORDER BY day, owner`, [from, to, who]);
    const lines = entries.length ? await q.all(
      `SELECT l.*, pi.statement AS plan_item_statement FROM scrum_line l LEFT JOIN plan_item pi ON pi.id = l.plan_item_id WHERE l.entry_id = ANY($1::bigint[]) ORDER BY l.entry_id, l.section, l.seq, l.id`,
      [entries.map((e: V) => Number(e.id))]) : [];
    const faces: Faces = new Map();
    const out: Row[] = [];
    for (const e of entries) {
      const of = (section: string): Row[] => lines.filter((l: V) => Number(l.entry_id) === Number(e.id) && l.section === section)
        .map((l: V) => ({ ...lineView(l), first_day: day(l.first_day), plan_item_id: l.plan_item_id, plan_item_statement: l.plan_item_statement }));
      out.push({ id: e.id, owner: await face(q, e.owner, faces), day: day(e.day), note_md: e.note_md, written_at: e.written_at, updated_at: e.updated_at, plan: of('plan'), extra: of('extra'),
        //  옮겨 온 것(슬랙 스레드 등에서 관리자가 옮겨 적은 것)이면 어디서 · 누가 — 옮겨 적기가 «주인이 손댄 것» 을 가르는 데 쓴다(화면에는 표시하지 않는다).
        imported_from: e.imported_from ?? null, imported_by: e.imported_by ?? null });
    }
    return { as_of: today, from, to, me: actorOf(c), entries: out };
  });

  // 회고 — 주기 하나의 Keep · Problem · Try 와, 곁에 둘 것(앞 회고의 Try · 이 주기에 끝낸 계획 항목).
  def('retro_get', R, async (q, c, i) => {
    const cy = await cycleFor(q, c, i.cycle_id, i.on);
    if (!cy) return { cycle: null, cycles: await recentCycles(q), authors: [], previous: null, done_items: [], note: '그 날을 품은 주기가 없다 — plan_cycle_set {period_start} 로 주기를 만든다' };
    const faces: Faces = new Map();
    const group = async (notes: Row[]): Promise<Row[]> => {
      const by = new Map<string, Row>();
      for (const n of notes) {
        const a = by.get(n.author) ?? { author: await face(q, n.author, faces), keep: [], problem: [], tries: [], imported_from: null };
        by.set(n.author, a);
        if (n.imported_from && !a.imported_from) a.imported_from = n.imported_from;   // 옮겨 온 회고면 어디서(원문)
        a[n.kind === 'try' ? 'tries' : n.kind].push({ ...lineView(n), carried_from_id: n.carried_from_id });
      }
      return [...by.values()];
    };
    const authors = await group(await q.all(`SELECT * FROM retro_note WHERE cycle_id = $1 ORDER BY author, kind, seq, id`, [cy.id]));
    //  앞 회고 — 바로 앞 주기를 건너뛰었으면 그 전 것(다섯 주기 안에서 가장 최근).
    let previous: Row | null = null;
    for (const pc of await q.all(`SELECT * FROM plan_cycle WHERE period_start < $1::date ORDER BY period_start DESC LIMIT 5`, [day(cy.period_start)])) {
      const notes = await q.all(`SELECT * FROM retro_note WHERE cycle_id = $1 AND kind = 'try' ORDER BY author, seq, id`, [pc.id]);
      if (!notes.length) continue;
      previous = { cycle: cycleView(pc), authors: (await group(notes)).map((a) => ({ author: a.author, tries: a.tries })) };
      break;
    }
    const done = await q.all(`SELECT id, statement, owner FROM plan_item WHERE cycle_id = $1 AND status = 'done' ORDER BY owner, sort, id`, [cy.id]);
    const done_items: Row[] = [];
    for (const d of done) done_items.push({ id: d.id, statement: d.statement, owner: await face(q, d.owner, faces) });
    return { cycle: cycleView(cy), me: actorOf(c), authors, previous, done_items };
  });

  // =====================================================================
  // 쓰기
  // =====================================================================

  // 주기 — 만들기 · 고치기 · 열기(진행 중) · 닫기. 닫으면서 못 끝낸 항목을 다음 주기로 넘길 수 있다.
  def('plan_cycle_set', W, async (q, c, i) => {
    const me = actorOf(c), agent = !!c.agent;
    const cur: Row | null = i.id != null ? await cycleById(q, i.id) : null;
    const m = missing();
    if (!cur) m.req(isDay(i.period_start), 'period_start', '주기의 첫날 YYYY-MM-DD');
    else if (i.period_start !== undefined) m.req(isDay(i.period_start), 'period_start', 'YYYY-MM-DD');
    if (i.period_end !== undefined) m.req(isDay(i.period_end), 'period_end', 'YYYY-MM-DD');
    if (i.status !== undefined) m.req(CYCLE_STATUS.includes(i.status), 'status', CYCLE_STATUS.join(' · '));
    if (i.title !== undefined) m.req(typeof i.title === 'string' && i.title.trim(), 'title', '주기의 이름');
    if (i.carry_unfinished || i.carry_to != null) m.req(i.status === 'closed', 'status', '못 끝낸 항목을 넘기는 것은 주기를 닫을 때(status closed) 한다');
    m.stop(cur ? '주기를 고치려면' : '주기를 만들려면');
    await serialize(q, 'plan_cycle');   // 기간이 겹치는지는 읽고 판단한다 — 동시에 둘이 만들면 서로를 못 본다
    if (!cur) {
      const start = String(i.period_start), end = i.period_end ?? addDays(start, 6);
      if (end < start) fail('invalid', '주기의 끝날이 첫날보다 앞선다');
      const hit = await overlapping(q, start, end, null);
      if (hit) fail('exists', `그 기간은 주기 «${hit.title}»(${hit.id})와 겹친다`);
      const status = i.status ?? 'planned';
      if (status === 'closed') fail('invalid', '새 주기를 닫힌 채로 만들지 않는다');
      if (agent && status !== 'planned') fail('forbidden', '주기를 여는 것(진행 중으로 넘기기)은 사람이 한다 — 에이전트는 계획 중인 주기를 만들어 둘 수 있다');
      const made: Row = await q.ins('plan_cycle', { title: i.title?.trim() || `${md(start)} ~ ${md(end)}`, period_start: start, period_end: end, status, note_md: i.note_md,
        planned_at: status === 'active' ? c.now : null, planned_by: status === 'active' ? me : null, created_by: me, created_at: c.now, updated_at: c.now });
      return { cycle_id: made.id, title: made.title, period: [day(made.period_start), day(made.period_end)], status: made.status };
    }
    const moving = i.status !== undefined && i.status !== cur.status;
    if (agent && (moving || cur.status !== 'planned')) fail('forbidden', '주기를 열고 닫는 것은 사람이 한다 — 에이전트는 계획 중인 주기의 이름 · 메모만 고친다');
    const patch: Row = {};
    if (i.title !== undefined) patch.title = i.title.trim();
    if (i.note_md !== undefined) patch.note_md = i.note_md;
    if (i.period_start !== undefined || i.period_end !== undefined) {
      const start = i.period_start ?? day(cur.period_start), end = i.period_end ?? day(cur.period_end);
      if (end < start) fail('invalid', '주기의 끝날이 첫날보다 앞선다');
      const hit = await overlapping(q, start, end, cur.id);
      if (hit) fail('exists', `그 기간은 주기 «${hit.title}»(${hit.id})와 겹친다`);
      patch.period_start = start; patch.period_end = end;
    }
    if (moving && i.status === 'closed') Object.assign(patch, { status: 'closed', closed_at: c.now, closed_by: me, close_note: i.close_note ?? null });
    else if (moving) Object.assign(patch, { status: i.status, closed_at: null, closed_by: null, close_note: null,
      ...(i.status === 'active' ? { planned_at: cur.planned_at ?? c.now, planned_by: cur.planned_by ?? me } : {}) });
    else if (i.close_note !== undefined) patch.close_note = i.close_note;
    if (!Object.keys(patch).length) fail('incomplete', '주기를 고치려면 — 빠진 것 1가지: title | note_md | period_start | period_end | status(무엇을 고칠지)');
    const cy: Row = await q.upd('plan_cycle', { id: cur.id }, { ...patch, updated_at: c.now });
    const out: Row = { cycle_id: cy.id, title: cy.title, period: [day(cy.period_start), day(cy.period_end)], status: cy.status };
    if (moving && i.status === 'closed') {
      if (i.carry_unfinished) {
        //  넘겨받을 주기 — 준 것, 없으면 바로 다음 주기, 그것도 없으면 같은 길이로 하나 만든다.
        let to = i.carry_to != null ? await cycleById(q, i.carry_to)
          : await q.one(`SELECT * FROM plan_cycle WHERE period_start > $1::date AND id <> $2 ORDER BY period_start LIMIT 1`, [day(cy.period_end), cy.id]);
        if (!to) {
          const start = addDays(String(day(cy.period_end)), 1), end = addDays(start, daysBetween(String(day(cy.period_start)), String(day(cy.period_end))));
          to = await q.ins('plan_cycle', { title: `${md(start)} ~ ${md(end)}`, period_start: start, period_end: end, status: 'planned', created_by: me, created_at: c.now, updated_at: c.now });
        }
        if (Number(to.id) === Number(cy.id) || to.status === 'closed') fail('bad_state', `주기 «${to.title}» 로는 넘기지 못한다(같은 주기이거나 닫혔다)`);
        const moved: number[] = [];
        const copied: Row[] = [];
        for (const it of await q.all(`SELECT * FROM plan_item WHERE cycle_id = $1 AND status IN ('planned','active') ORDER BY sort, id`, [cy.id])) {
          //  넘겨받을 주기에 이미 복사해 온 일(계획 회의의 «지난 계획 복사»)은 또 만들지 않는다 — 그 복사본이 이어 간다.
          const copy = await q.one(`SELECT id FROM plan_item WHERE copied_from_id = $1 AND cycle_id = $2 AND status <> 'dropped' ORDER BY id LIMIT 1`, [it.id, to.id]);
          if (copy) { copied.push({ item_id: it.id, copy_id: copy.id }); continue; }
          moved.push(Number((await carryItem(q, c, it, to)).id));
        }
        out.carried_to = { cycle_id: to.id, title: to.title };
        out.carried_item_ids = moved;
        if (copied.length) out.already_copied = copied;
      }
      out.unfinished = Number((await q.one(`SELECT count(*)::int AS n FROM plan_item WHERE cycle_id = $1 AND status = ANY($2::text[])`, [cy.id, ITEM_LIVE])).n);
      if (out.unfinished) out.note = `못 끝낸 항목 ${out.unfinished}개가 이 주기에 남아 있다${out.already_copied ? `(그 가운데 ${out.already_copied.length}개는 넘겨받을 주기에 복사본이 있어 넘기지 않았다)` : ''} — 넘기려면 plan_item_set {id, status:'carried_over', carry_to}, 그만두려면 {id, status:'dropped'}`;
    }
    return out;
  });

  // 계획 항목 — 적기 · 고치기 · 상태 옮기기(끝냄 · 버림 · 다음 주기로 넘김).
  def('plan_item_set', W, async (q, c, i) => {
    const me = actorOf(c), agent = !!c.agent;
    const it = i.id != null ? (await q.one(`SELECT * FROM plan_item WHERE id=$1`, [i.id])) ?? fail('not_found', `계획 항목 ${i.id} 없음`) : null;
    const clear: string[] = i.clear ?? [];
    const m = missing();
    if (!it) m.req(typeof i.statement === 'string' && i.statement.trim(), 'statement', '끝내기로 한 결과 한 줄');
    else if (i.statement !== undefined) m.req(typeof i.statement === 'string' && i.statement.trim(), 'statement', '끝내기로 한 결과 한 줄');
    if (i.track !== undefined) m.req(TRACKS.includes(i.track), 'track', 'sprint(그 주기의 목표에 걸린 일) · fundamental(계속 해야 하는 일)');
    if (i.status !== undefined) m.req(ITEM_STATUS.includes(i.status), 'status', ITEM_STATUS.join(' · '));
    if (i.priority !== undefined) m.req(PRIORITIES.includes(i.priority), 'priority', PRIORITIES.join(' · '));
    if (i.due_on !== undefined) m.req(isDay(i.due_on), 'due_on', 'YYYY-MM-DD');
    m.req(clear.every((k) => ITEM_CLEARABLE.includes(k)), 'clear', `비울 수 있는 칸: ${ITEM_CLEARABLE.join(' · ')}`);
    if (i.status === 'carried_over') m.req(it && i.carry_to != null, 'carry_to', '넘겨받을 주기 id(있는 항목만 넘긴다)');
    if (i.copied_from_id != null) m.req(!it && isId(i.copied_from_id), 'copied_from_id', '복사해 온 원래 계획 항목 id — 새로 적을 때만 단다');
    m.stop(it ? '계획 항목을 고치려면' : '계획 항목을 적으려면');
    if (it && agent && it.owner !== me && it.created_by !== me) fail('not_yours', '에이전트는 자기가 맡았거나 자기가 적은 계획 항목만 고친다');

    const patch: Row = {};
    if (i.statement !== undefined) patch.statement = String(i.statement).trim();
    if (i.detail_md !== undefined) patch.detail_md = i.detail_md;
    if (i.track !== undefined) patch.track = i.track;
    if (i.priority !== undefined) patch.priority = i.priority;
    if (i.due_on !== undefined) patch.due_on = i.due_on;
    if (i.sort !== undefined) patch.sort = i.sort;
    if (i.cycle_id != null) {
      const cy = await cycleById(q, i.cycle_id);
      if (cy.status === 'closed') fail('bad_state', `주기 «${cy.title}» 는 닫혔다 — 닫힌 주기에는 항목을 넣지 않는다`);
      patch.cycle_id = cy.id;
    }
    if (i.goal_id != null) {
      const g = await q.one(`SELECT * FROM goal WHERE id=$1`, [i.goal_id]);
      if (!(await canSeeRecord(q, c, 'goal', g))) fail('not_found', `목적 ${i.goal_id} 없음`);
      patch.goal_id = g.id;
      if (it?.measure_id != null && Number(it.goal_id) !== Number(g.id) && i.measure_id == null) patch.measure_id = null;   // 목적이 바뀌면 앞 목적의 지표는 뗀다
    }
    if (i.measure_id != null) {
      const gm = (await q.one(`SELECT id, goal_id FROM goal_measure WHERE id=$1 AND status='active'`, [i.measure_id])) ?? fail('not_found', `지표(goal_measure) ${i.measure_id} 없음`);
      const gid = patch.goal_id ?? (clear.includes('goal_id') ? null : it?.goal_id);
      if (gid != null && Number(gid) !== Number(gm.goal_id)) fail('invalid', `지표 ${gm.id} 는 이 항목에 이어진 목적의 것이 아니다`);
      if (gid == null) {
        if (!(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [gm.goal_id])))) fail('not_found', `지표(goal_measure) ${i.measure_id} 없음`);
        patch.goal_id = gm.goal_id;
      }
      patch.measure_id = gm.id;
    }
    const owner = await ownerOf(q, i.owner);
    if (owner !== undefined) patch.owner = owner;
    for (const k of clear) { patch[k] = null; if (k === 'goal_id') patch.measure_id = null; }
    //  함께 하는 쪽 — 맡은 쪽과 겹치면 뺀다. 맡은 쪽만 바꿨는데 그 쪽이 함께 하는 쪽에 있었으면 거기서 뺀다(한 사람이 두 번 서지 않게).
    const ownerNow: string | null = patch.owner !== undefined ? patch.owner : it ? it.owner : me;
    const co = await coOwnersOf(q, i.with, ownerNow);
    if (co !== undefined) patch.co_owners = co;
    else if (it && ownerNow && coOwnersRow(it).includes(ownerNow)) patch.co_owners = coOwnersRow(it).filter((w) => w !== ownerNow);
    if (i.copied_from_id != null) patch.copied_from_id = ((await q.one(`SELECT id FROM plan_item WHERE id=$1`, [i.copied_from_id])) ?? fail('not_found', `계획 항목 ${i.copied_from_id} 없음`)).id;

    if (!it) {
      if (agent && i.status !== undefined && i.status !== 'proposed') fail('forbidden', '에이전트가 적는 계획 항목은 제안(proposed)으로 들어간다 — 사람이 계획으로 받는다');
      const status = agent ? 'proposed' : i.status ?? 'planned';
      const closed = ITEM_CLOSED.includes(status);
      const row = await q.ins('plan_item', { ...patch, owner: patch.owner === undefined ? me : patch.owner, status, closed_at: closed ? c.now : null, close_note: closed ? i.close_note : null,
        created_by: me, created_at: c.now, updated_at: c.now });
      return { item_id: row.id, status: row.status, cycle_id: row.cycle_id, owner: row.owner,
        note: agent ? '제안으로 적혔다 — 사람이 계획으로 받으면(plan_item_set {id, status:\'planned\'}) 그 주기의 계획이 된다' : undefined };
    }

    const moving = i.status !== undefined && i.status !== it.status;
    if (moving && agent && !(AGENT_MOVES[it.status] ?? []).includes(i.status)) fail('forbidden', it.status === 'proposed'
      ? '제안을 계획으로 받는 것은 사람이 한다 — 에이전트는 자기 제안을 거둘(dropped) 수만 있다'
      : `에이전트는 ${it.status} 인 항목을 ${i.status} 로 옮기지 못한다 — 계획으로 받는 것 · 닫힌 항목을 다시 여는 것은 사람이 한다(에이전트가 옮기는 길: 계획 → 진행 · 끝냄 · 버림 · 넘김, 진행 → 끝냄 · 버림 · 넘김)`);
    const carrying = moving && i.status === 'carried_over';
    if (carrying && !['planned', 'active'].includes(it.status)) fail('bad_state', `${it.status} 인 항목은 다음 주기로 넘기지 못한다 — 계획 · 진행인 항목만 넘긴다`);
    if (moving && !carrying) {
      patch.status = i.status;
      if (ITEM_CLOSED.includes(i.status)) { patch.closed_at = c.now; patch.close_note = i.close_note ?? null; }
      else { patch.closed_at = null; patch.close_note = null; }
    } else if (i.close_note !== undefined) patch.close_note = i.close_note;
    if (!Object.keys(patch).length && !carrying) fail('incomplete', '계획 항목을 고치려면 — 빠진 것 1가지: statement | status | owner | cycle_id | goal_id | …(무엇을 고칠지)');
    let row = Object.keys(patch).length ? await q.upd('plan_item', { id: it.id }, { ...patch, updated_at: c.now }) : it;
    const out: Row = { item_id: row.id, status: row.status, cycle_id: row.cycle_id, owner: row.owner };
    if (carrying) {
      const to = await cycleById(q, i.carry_to);
      if (to.status === 'closed' || Number(to.id) === Number(row.cycle_id)) fail('bad_state', `주기 «${to.title}» 로는 넘기지 못한다(같은 주기이거나 닫혔다)`);
      const n = await carryItem(q, c, row, to);
      row = (await q.one(`SELECT * FROM plan_item WHERE id=$1`, [row.id])) ?? row;
      out.status = row.status;
      out.carried_item_id = n.id;
      out.carried_to = { cycle_id: to.id, title: to.title };
    }
    return out;
  });

  // 계획 항목의 실행 — 프로젝트 · 태스크를 잇고 뗀다. 세션 없이 하는 일은 붙일 것이 없다(0개가 정상).
  def('plan_item_link', W, async (q, c, i) => {
    const it = (await q.one(`SELECT * FROM plan_item WHERE id=$1`, [i.id])) ?? fail('not_found', `계획 항목 ${i.id} 없음`);
    const add: number[] = (i.add_project_ids ?? []).map(Number), rem: number[] = (i.remove_project_ids ?? []).map(Number);
    const m = missing();
    m.req(add.length || rem.length, 'add_project_ids | remove_project_ids', '이을 · 뗄 프로젝트 · 태스크 id');
    if (i.via !== undefined) m.req(i.via === 'session', 'via', 'session(계획 항목에서 연 세션이 이었다) — 그 밖에는 주지 않는다');
    m.stop('실행을 이으려면');
    const me = actorOf(c), agent = !!c.agent;
    const vis = await projectVisFor(c.member);
    const added: number[] = [], removed: number[] = [];
    for (const pid of add) {
      const p = await q.one(`SELECT id, trashed_at FROM project WHERE id=$1`, [pid]);
      if (!p || p.trashed_at || !(await canSeeProjectRowVis(pid, vis))) fail('not_found', `프로젝트 · 태스크 ${pid} 없음`);
      if (await q.one(`SELECT 1 AS x FROM plan_item_project WHERE plan_item_id=$1 AND project_id=$2`, [it.id, pid])) continue;
      await q.ins('plan_item_project', { plan_item_id: it.id, project_id: pid, linked_by: me, linked_via: agent ? 'agent' : i.via === 'session' ? 'session' : 'human', note: i.note, created_at: c.now });
      added.push(pid);
    }
    for (const pid of rem) {
      const l = await q.one(`SELECT linked_by FROM plan_item_project WHERE plan_item_id=$1 AND project_id=$2`, [it.id, pid]);
      if (!l) continue;
      if (agent && l.linked_by !== me) fail('not_yours', `에이전트는 자기가 이은 연결만 뗀다 — ${pid} 는 ${l.linked_by} 가 이었다`);
      await q.del('plan_item_project', { plan_item_id: it.id, project_id: pid });
      removed.push(pid);
    }
    if (added.length || removed.length) await q.upd('plan_item', { id: it.id }, { updated_at: c.now });
    const linked = Number((await q.one(`SELECT count(*)::int AS n FROM plan_item_project WHERE plan_item_id=$1`, [it.id])).n);
    return { item_id: it.id, added, removed, linked };
  });

  // 스크럼 — 부른 쪽의 하루를 적는다(남의 것은 적지 못한다). plan · extra 를 주면 그 묶음을 통째로 맞춘다(번호가 같은 줄은 제자리에서).
  def('scrum_write', W, async (q, c, i) => {
    const me = actorOf(c);
    const today = await todayOf(c);
    const m = missing();
    if (i.day !== undefined) m.req(isDay(i.day), 'day', 'YYYY-MM-DD(생략 = 오늘)');
    checkLines(m, i.plan, 'plan');
    checkLines(m, i.extra, 'extra');
    if (i.check !== undefined) m.req(Array.isArray(i.check) && i.check.every((x: V) => x && x.id != null && typeof x.done === 'boolean'), 'check', '[{id, done}] — 끝냄 표시만 바꿀 줄');
    m.req(i.plan !== undefined || i.extra !== undefined || i.note_md !== undefined || (i.check ?? []).length || (i.clear ?? []).length, 'plan | extra | note_md | check', '무엇을 적을지');
    m.req((i.clear ?? []).every((k: V) => k === 'note_md'), 'clear', '비울 수 있는 칸: note_md');
    if (i.base_updated_at !== undefined) m.req(i.base_updated_at === '' || i.base_updated_at === 'none' || (typeof i.base_updated_at === 'string' && !Number.isNaN(Date.parse(i.base_updated_at))), 'base_updated_at', "읽은 그날의 updated_at(아직 없던 날이면 'none')");
    m.stop('스크럼을 적으려면');
    const out: Row = { owner: me };
    //  끝냄 표시만 — 날을 가리지 않는다(직전 영업일의 줄을 오늘 체크한다). 자기 줄만.
    const checked: number[] = [];
    for (const x of i.check ?? []) {
      const l = (await q.one(`SELECT l.id, l.done, l.entry_id, e.owner, e.imported_from FROM scrum_line l JOIN scrum_entry e ON e.id = l.entry_id WHERE l.id=$1`, [x.id])) ?? fail('not_found', `스크럼 줄 ${x.id} 없음`);
      if (l.owner !== me) fail('not_yours', `스크럼 줄 ${x.id} 는 ${l.owner} 의 것이다 — 자기 줄만 고친다`);
      if (l.done !== x.done) {
        await q.upd('scrum_line', { id: l.id }, { done: x.done, done_at: x.done ? c.now : null });
        //  옮겨 온 하루를 주인이 고쳤다 — 이제 주인의 것이다(옮겨 적기의 replace 가 이 표시를 덮지 않게 옮겨 온 표를 뗀다).
        //  끝냄 표시만 바꿔도 그날의 판(updated_at)을 올린다(#6578) — 옛 판을 보고 통째로 맞추는 저장이 이 표시를 되돌리지 않고 stale 이 되게.
        await q.upd('scrum_entry', { id: l.entry_id }, l.imported_from ? { imported_from: null, imported_by: null, updated_at: c.now } : { updated_at: c.now });
        checked.push(Number(l.id));
      }
    }
    if (checked.length) out.checked = checked;
    if (i.plan === undefined && i.extra === undefined && i.note_md === undefined && !(i.clear ?? []).length) return out;
    const d = i.day ?? today;
    const itemIds = [...new Set([...(i.plan ?? []), ...(i.extra ?? [])].map((x: V) => x.plan_item_id).filter((x: V) => x != null).map(Number))];
    for (const id of itemIds) if (!(await q.one(`SELECT 1 AS x FROM plan_item WHERE id=$1`, [id]))) fail('not_found', `계획 항목 ${id} 없음`);
    for (const x of [...(i.plan ?? []), ...(i.extra ?? [])]) if (x.first_day != null && !isDay(x.first_day)) fail('invalid', 'first_day 는 YYYY-MM-DD 다');
    await serialize(q, `scrum:${me}:${d}`);
    let e = await q.one(`SELECT * FROM scrum_entry WHERE owner=$1 AND day=$2::date`, [me, d]);
    //  #6578 보던 판 — plan · extra 는 통째로 맞추기라, 옛 화면에서 한 글자만 고쳐도 그 사이 다른 곳(세션 · 다른 창)에서 더한 줄이 지워졌다.
    //   읽은 그날의 updated_at(없던 날이면 'none')을 실어 오면, 그 사이 바뀌었을 때 쓰지 않고 stale 로 답한다 — 부른 쪽이 다시 읽어 합친다.
    //   주지 않으면 종전 그대로 쓴다. 잠근(serialize) 뒤에 견주므로 같은 날의 다른 쓰기와 엇갈리지 않는다.
    if (i.base_updated_at !== undefined) {
      const at = e?.updated_at ? new Date(e.updated_at).toISOString() : '';
      const seen = i.base_updated_at && i.base_updated_at !== 'none' ? new Date(i.base_updated_at).toISOString() : '';   // 'none' — REST 는 빈 글자를 «안 줌» 으로 버린다(record.ts restParse)
      if (at !== seen) fail('stale', `그 사이 ${d} 의 스크럼이 바뀌었다 — scrum_get 으로 다시 읽어 합친 뒤 그 updated_at 으로 다시 적는다`, { updated_at: at || null });
    }
    //  주인이 적으면 옮겨 온 표를 뗀다 — 옮겨 온 그대로인 것만 «옮겨 온 것» 이다(옮겨 적기가 주인의 손질을 덮지 않게).
    const epatch: Row = { updated_at: c.now, imported_from: null, imported_by: null };
    if (i.note_md !== undefined) epatch.note_md = i.note_md;
    if ((i.clear ?? []).includes('note_md')) epatch.note_md = null;
    if (!e?.written_at && (i.plan ?? []).length) epatch.written_at = c.now;
    e = e ? await q.upd('scrum_entry', { id: e.id }, epatch) : await q.ins('scrum_entry', { owner: me, day: d, ...epatch, created_at: c.now });
    const lineIds: Record<string, number[]> = {};
    for (const section of ['plan', 'extra'] as const) {
      const incoming: V[] | undefined = section === 'plan' ? i.plan : i.extra;
      if (incoming === undefined) continue;
      const existing = await q.all(`SELECT * FROM scrum_line WHERE entry_id=$1 AND section=$2`, [e.id, section]);
      lineIds[section] = await syncLines(q, 'scrum_line', { entry_id: e.id, section }, existing, incoming, c.now,
        (x, old) => ({ first_day: x.first_day === undefined ? old?.first_day ?? null : x.first_day, plan_item_id: x.plan_item_id === undefined ? old?.plan_item_id ?? null : x.plan_item_id }));
    }
    const n = await q.one(`SELECT count(*) FILTER (WHERE section='plan')::int AS plan, count(*) FILTER (WHERE section='extra')::int AS extra, count(*) FILTER (WHERE done)::int AS done FROM scrum_line WHERE entry_id=$1`, [e.id]);
    return { ...out, entry_id: e.id, day: day(e.day), plan: n.plan, extra: n.extra, done: n.done, line_ids: lineIds, updated_at: e.updated_at };
  });

  // 회고 — 부른 쪽의 Keep · Problem · Try 를 적는다(남의 것은 적지 못한다). 닫힌 주기에도 적는다(회고는 주기가 끝난 뒤에 쓴다).
  def('retro_write', W, async (q, c, i) => {
    const me = actorOf(c);
    const m = missing();
    checkLines(m, i.keep, 'keep');
    checkLines(m, i.problem, 'problem');
    checkLines(m, i.tries, 'tries');
    if (i.check !== undefined) m.req(Array.isArray(i.check) && i.check.every((x: V) => x && x.id != null && typeof x.done === 'boolean'), 'check', '[{id, done}] — «지켰다» 표시만 바꿀 Try');
    m.req(i.keep !== undefined || i.problem !== undefined || i.tries !== undefined || (i.check ?? []).length, 'keep | problem | tries | check', '무엇을 적을지');
    m.stop('회고를 적으려면');
    const out: Row = { author: me };
    //  «지켰다» 표시만 — 앞 주기의 Try 를 이번 회고에서 체크한다. 자기 Try 만.
    const checked: number[] = [];
    for (const x of i.check ?? []) {
      const n = (await q.one(`SELECT id, author, kind, done FROM retro_note WHERE id=$1`, [x.id])) ?? fail('not_found', `회고 줄 ${x.id} 없음`);
      if (n.author !== me) fail('not_yours', `회고 줄 ${x.id} 는 ${n.author} 의 것이다 — 자기 줄만 고친다`);
      if (n.kind !== 'try') fail('invalid', `회고 줄 ${x.id} 는 Try 가 아니다 — 지켰다 표시는 Try 에만 단다`);
      if (n.done !== x.done) { await q.upd('retro_note', { id: n.id }, { done: x.done, done_at: x.done ? c.now : null, imported_from: null, imported_by: null }); checked.push(Number(n.id)); }
    }
    if (checked.length) out.checked = checked;
    if (i.keep === undefined && i.problem === undefined && i.tries === undefined) return out;
    const cy = (await cycleFor(q, c, i.cycle_id, i.on)) ?? fail('not_found', '그 날을 품은 주기가 없다 — plan_cycle_set {period_start} 로 주기를 먼저 만든다');
    for (const x of i.tries ?? []) if (x.carried_from_id != null && !(await q.one(`SELECT 1 AS x FROM retro_note WHERE id=$1 AND kind='try'`, [x.carried_from_id]))) fail('not_found', `이어 온 Try ${x.carried_from_id} 없음`);
    await serialize(q, `retro:${cy.id}:${me}`);
    const lineIds: Record<string, number[]> = {};
    for (const [kind, incoming] of [['keep', i.keep], ['problem', i.problem], ['try', i.tries]] as Array<[string, V[] | undefined]>) {
      if (incoming === undefined) continue;
      const existing = await q.all(`SELECT * FROM retro_note WHERE cycle_id=$1 AND author=$2 AND kind=$3`, [cy.id, me, kind]);
      lineIds[kind === 'try' ? 'tries' : kind] = await syncLines(q, 'retro_note', { cycle_id: cy.id, author: me, kind }, existing, incoming, c.now,
        (x, old) => ({ imported_from: null, imported_by: null, ...(kind === 'try' ? { carried_from_id: x.carried_from_id === undefined ? old?.carried_from_id ?? null : x.carried_from_id } : {}) }));
    }
    const n = await q.one(`SELECT count(*) FILTER (WHERE kind='keep')::int AS keep, count(*) FILTER (WHERE kind='problem')::int AS problem, count(*) FILTER (WHERE kind='try')::int AS tries
                             FROM retro_note WHERE cycle_id=$1 AND author=$2`, [cy.id, me]);
    return { ...out, cycle_id: cy.id, keep: n.keep, problem: n.problem, tries: n.tries, line_ids: lineIds };
  });

  // 옮겨 적기 — 다른 곳(슬랙 스레드 · 시트)에 적어 온 스크럼 · 회고를 그 주인의 것으로 옮긴다. 남의 기록을 적는 길이라 관리자만 한다
  //  (관리자의 신원으로 — 관리자가 시킨 대화 세션 포함). 에이전트는 못 한다(관리자의 신원으로 돌아도).
  //  주인의 것은 덮지 않는다 — 주인이 이 앱에서 직접 적었거나, 옮겨 온 것을 주인이 손댔으면(스크럼 · 회고 쓰기가 옮겨 온 표를 뗀다) 건너뛰고 까닭을 돌려준다.
  //  옮겨 온 그대로인 것만 replace 로 갈아 끼운다 — 같은 것을 두 번 옮겨도 겹치지 않는다.
  //  어디서(imported_from — 원문 주소 · 출처) · 누가(imported_by) 옮겼는지 남긴다(화면에는 표시하지 않는다 — 원준 2026-12-09 «칩에 옮겨옴 적지 마»).
  def('plan_import', W, async (q, c, i) => {
    if (c.agent) fail('forbidden', '옮겨 적기는 관리자가 한다 — 에이전트는 자기 스크럼 · 회고만 적는다(scrum_write · retro_write)');
    if (!c.admin) fail('forbidden', '옮겨 적기는 관리자만 한다 — 남의 스크럼 · 회고를 그 사람의 것으로 적는 길이다');
    const scrum: V[] | undefined = i.scrum, retro: V[] | undefined = i.retro;
    const m = missing();
    m.req(typeof i.source === 'string' && i.source.trim() && i.source.length <= 500, 'source', '어디서 옮기나(예: 슬랙 #애자일 · 500자까지)');
    m.req(scrum !== undefined || retro !== undefined, 'scrum | retro', '옮길 스크럼 · 회고');
    if (scrum !== undefined) m.req(Array.isArray(scrum) && scrum.length <= IMPORT_MAX, 'scrum', `스크럼 목록(${IMPORT_MAX}개까지)`);
    if (retro !== undefined) m.req(Array.isArray(retro) && retro.length <= IMPORT_MAX, 'retro', `회고 목록(${IMPORT_MAX}개까지)`);
    const S: V[] = Array.isArray(scrum) ? scrum : [], RT: V[] = Array.isArray(retro) ? retro : [];
    const count = (xs: V): number => (Array.isArray(xs) ? xs.length : 0);
    const total = S.reduce((n, x) => n + count(x?.plan) + count(x?.extra), 0) + RT.reduce((n, x) => n + count(x?.keep) + count(x?.problem) + count(x?.tries), 0);
    m.req(total <= IMPORT_LINES_MAX, 'scrum · retro 의 줄', `한 번에 ${IMPORT_LINES_MAX.toLocaleString()}줄까지(${total.toLocaleString()}줄) — 나눠서 옮긴다`);
    const ref = (x: V, at: string): void => { if (x?.ref !== undefined) m.req(typeof x.ref === 'string' && x.ref.trim() && x.ref.length <= 500, `${at}.ref`, '원문 주소 · 출처(500자까지)'); };
    const when = (x: V, at: string): void => { if (x?.written_at !== undefined) m.req(isTime(x.written_at), `${at}.written_at`, '처음 쓴 시각(ISO)'); };
    const lineFields = (xs: V, at: string): void => {
      for (const [n, l] of (Array.isArray(xs) ? xs : []).entries()) {
        if (l?.done_at !== undefined) m.req(isTime(l.done_at), `${at}[${n}].done_at`, '끝낸 시각(ISO)');
        if (l?.first_day !== undefined && l.first_day !== null) m.req(isDay(l.first_day), `${at}[${n}].first_day`, 'YYYY-MM-DD');
        if (l?.plan_item_id !== undefined && l.plan_item_id !== null) m.req(isId(l.plan_item_id), `${at}[${n}].plan_item_id`, '계획 항목 번호');
      }
    };
    for (const [n, x] of S.entries()) {
      const at = `scrum[${n}]`;
      m.req(isOwnerArg(x?.owner), `${at}.owner`, '{member} · {agent} — 누구의 스크럼인가');
      m.req(isDay(x?.day), `${at}.day`, '달력에 있는 날 YYYY-MM-DD');
      checkLines(m, x?.plan, `${at}.plan`); checkLines(m, x?.extra, `${at}.extra`);
      lineFields(x?.plan, `${at}.plan`); lineFields(x?.extra, `${at}.extra`);
      if (x?.note_md !== undefined) m.req(typeof x.note_md === 'string' && x.note_md.length <= IMPORT_NOTE_MAX, `${at}.note_md`, `메모(${IMPORT_NOTE_MAX.toLocaleString()}자까지)`);
      m.req(count(x?.plan) || count(x?.extra) || (typeof x?.note_md === 'string' && x.note_md.trim()), `${at}.plan | extra | note_md`, '옮길 내용(줄 하나 이상 또는 메모)');
      when(x, at); ref(x, at);
    }
    for (const [n, x] of RT.entries()) {
      const at = `retro[${n}]`;
      m.req(isOwnerArg(x?.author), `${at}.author`, '{member} · {agent} — 누구의 회고인가');
      m.req(x?.cycle_id != null ? isId(x.cycle_id) : isDay(x?.on), `${at}.cycle_id | on`, '주기 번호 또는 그 주기에 든 날(YYYY-MM-DD)');
      for (const k of ['keep', 'problem', 'tries']) { checkLines(m, x?.[k], `${at}.${k}`); lineFields(x?.[k], `${at}.${k}`); }
      m.req(count(x?.keep) + count(x?.problem) + count(x?.tries) > 0, `${at}.keep | problem | tries`, '옮길 줄 하나 이상');
      when(x, at); ref(x, at);
    }
    m.stop('옮겨 적으려면');
    const me = actorOf(c), source = String(i.source).trim(), dry = !!i.dry_run, replace = !!i.replace;
    const out: Row = { dry_run: dry, scrum: { created: 0, replaced: 0, skipped: [] as Row[] }, retro: { created: 0, replaced: 0, skipped: [] as Row[] } };
    //  주인 · 주기를 먼저 풀고(같은 사람의 같은 날이 두 번 오면 거절 — 뒤의 것이 앞의 것을 «옮겨 온 것» 으로 읽어 셈이 어긋난다),
    //  잠금 열쇠 차례로 적는다(옮겨 적기 둘이 동시에 돌아도 서로 다른 차례로 잠가 교착하지 않게).
    const seen = new Set<string>();
    const scrumJobs: Array<{ x: V; owner: string }> = [];
    for (const x of S) {
      const owner = (await ownerOf(q, x.owner)) as string;
      if (seen.has(`s|${owner}|${x.day}`)) fail('invalid', `${owner} 의 ${x.day} 스크럼이 두 번 왔다 — 한 날은 한 번만 옮긴다`);
      seen.add(`s|${owner}|${x.day}`);
      scrumJobs.push({ x, owner });
    }
    const retroJobs: Array<{ x: V; author: string; cy: Row }> = [];
    for (const x of RT) {
      const author = (await ownerOf(q, x.author)) as string;
      const cy = (await cycleFor(q, c, x.cycle_id ?? null, x.cycle_id != null ? null : x.on)) ?? fail('not_found', `${x.on} 을 품은 주기가 없다 — plan_cycle_set {period_start} 로 주기를 먼저 만든다`);
      if (seen.has(`r|${cy.id}|${author}`)) fail('invalid', `${author} 의 주기 «${cy.title}» 회고가 두 번 왔다 — 한 주기는 한 번만 옮긴다`);
      seen.add(`r|${cy.id}|${author}`);
      retroJobs.push({ x, author, cy });
    }
    retroJobs.sort((a, b) => Number(a.cy.id) - Number(b.cy.id) || a.author.localeCompare(b.author));

    //  스크럼은 슬랙 맞추기(scrum_slack_sync)와 같은 몸통(putImportedScrum — 아래)으로 적는다. 옮겨 온 날은 replace 일 때만 갈아 끼운다.
    const sw = await putImportedScrum(q, c, scrumJobs, { source, dry,
      holdImported: () => (replace ? null : { why: 'imported', note: '이미 옮겨 온 것이 있다 — 갈아 끼우려면 replace:true' }) });
    out.scrum = { created: sw.created, replaced: sw.replaced, skipped: sw.skipped };

    for (const { x, author, cy } of retroJobs) {
      await serialize(q, `retro:${cy.id}:${author}`);
      const ex = await q.all(`SELECT id, imported_from FROM retro_note WHERE cycle_id=$1 AND author=$2`, [cy.id, author]);
      if (ex.some((r: V) => !r.imported_from)) { out.retro.skipped.push({ author, cycle_id: cy.id, why: 'own', note: '주인이 이 앱에서 적었거나 손댄 회고가 있다 — 덮지 않는다' }); continue; }
      if (ex.length && !replace) { out.retro.skipped.push({ author, cycle_id: cy.id, why: 'imported', note: '이미 옮겨 온 것이 있다 — 갈아 끼우려면 replace:true' }); continue; }
      out.retro[ex.length ? 'replaced' : 'created'] += 1;
      if (dry) continue;
      const at = x.written_at ?? c.now;
      for (const r of ex) await q.del('retro_note', { id: r.id });
      for (const [kind, xs] of [['keep', x.keep], ['problem', x.problem], ['try', x.tries]] as Array<[string, V[] | undefined]>)
        for (const [n, l] of (xs ?? []).entries())
          await q.ins('retro_note', { cycle_id: cy.id, author, kind, ...importedLine(l, n, at), imported_from: x.ref?.trim() || source, imported_by: me, created_at: at });
    }
    if (dry) out.note = '세어 보기만 했다 — 아무것도 적지 않았다(dry_run)';
    return out;
  });
}

// =====================================================================
// 옮겨 온 스크럼 적기 — 옮겨 적기(plan_import)와 슬랙 맞추기(scrum_slack_sync · tools-slack-sync.ts)가 함께 쓰는 몸통.
// =====================================================================
/** 옮겨 적을 스크럼 하루 — owner 는 푼 주체 표기, x 는 plan_import 의 scrum[] 한 칸 꼴({day, plan, extra, note_md, written_at, ref}). 값은 부르는 쪽이 미리 검사했다. */
export interface ScrumImportJob { owner: string; x: V }
export interface ScrumImportOpts {
  /** 출처 이름 — 하루에 ref 가 없으면 이것이 imported_from 이 된다. */
  source: string;
  dry: boolean;
  /** 이미 옮겨 온 날(imported_from 이 있는 날)을 갈아 끼우지 않을 까닭(null = 갈아 끼운다). 주인의 날(imported_from 없음)은 묻지 않고 건너뛴다(own). */
  holdImported: (importedFrom: string) => { why: string; note: string } | null;
  /** 적을 것이 이미 적힌 것과 같으면 건드리지 않고 unchanged 로 센다 — 같은 글로 거듭 맞춰도 줄 번호 · 때가 그대로다. */
  keepSame?: boolean;
}
export interface ScrumImportResult { created: number; replaced: number; unchanged: number; skipped: Row[] }

/**
 * 옮겨 온 스크럼을 그 주인의 것으로 적는다. 주인 · 날마다 스크럼 쓰기(scrum_write)와 같은 열쇠로 잠그고 그 날을 다시 읽어 가른다 —
 *  주인이 이 앱에서 적었거나 손댄 날은 언제나 건너뛰고(own), 옮겨 온 날은 holdImported 가 막지 않을 때만 갈아 끼운다.
 *  잠금 열쇠 차례로 적는다(둘이 동시에 돌아도 서로 다른 차례로 잠가 교착하지 않게). 어디서(ref · 없으면 source) · 누가 옮겼는지와 처음 쓴 때를 남긴다.
 */
export async function putImportedScrum(q: Q, c: RecordCtx, jobs: readonly ScrumImportJob[], o: ScrumImportOpts): Promise<ScrumImportResult> {
  const me = actorOf(c);
  const out: ScrumImportResult = { created: 0, replaced: 0, unchanged: 0, skipped: [] };
  for (const { x, owner } of [...jobs].sort((a, b) => `${a.owner}:${a.x.day}`.localeCompare(`${b.owner}:${b.x.day}`))) {
    const lines = [...(x.plan ?? []), ...(x.extra ?? [])];
    for (const id of new Set(lines.map((l: V) => l.plan_item_id).filter((v: V) => v != null).map(Number)))
      if (!(await q.one(`SELECT 1 AS x FROM plan_item WHERE id=$1`, [id]))) fail('not_found', `계획 항목 ${id} 없음`);
    await serialize(q, `scrum:${owner}:${x.day}`);
    const e = await q.one(`SELECT * FROM scrum_entry WHERE owner=$1 AND day=$2::date`, [owner, x.day]);
    if (e && !e.imported_from) { out.skipped.push({ owner, day: x.day, why: 'own', note: '주인이 이 앱에서 적었거나 손댄 스크럼이다 — 덮지 않는다' }); continue; }
    const hold = e ? o.holdImported(String(e.imported_from)) : null;
    if (hold) { out.skipped.push({ owner, day: x.day, ...hold }); continue; }
    const at = x.written_at ?? c.now;
    const note = typeof x.note_md === 'string' && x.note_md.trim() ? x.note_md : null;
    const want: Row[] = (['plan', 'extra'] as const).flatMap((section) => ((x[section] ?? []) as V[])
      .map((l, n) => ({ section, ...importedLine(l, n, at), first_day: l.first_day ?? null, plan_item_id: l.plan_item_id ?? null })));
    if (e && o.keepSame && sameImported(e, note, await q.all(`SELECT * FROM scrum_line WHERE entry_id=$1 ORDER BY seq, id`, [e.id]), want)) { out.unchanged += 1; continue; }
    out[e ? 'replaced' : 'created'] += 1;
    if (o.dry) continue;
    const row: Row = { note_md: note, written_at: at, imported_from: x.ref?.trim() || o.source, imported_by: me, updated_at: c.now };
    const entry = e ? await q.upd('scrum_entry', { id: e.id }, row) : await q.ins('scrum_entry', { owner, day: x.day, ...row, created_at: c.now });
    if (e) await q.del('scrum_line', { entry_id: e.id });
    for (const l of want) await q.ins('scrum_line', { entry_id: entry.id, ...l, created_at: c.now });
  }
  return out;
}
/** 옮겨 온 줄 한 줄 — 맨 앞 줄은 세부 항목이 될 수 없다 · 끝낸 때가 없으면 처음 쓴 때(at). */
function importedLine(l: V, n: number, at: string): Row {
  const done = !!l.done;
  return { seq: n, body: String(l.body).trim(), depth: n > 0 && l.depth ? 1 : 0, done, done_at: done ? (l.done_at ?? at) : null };
}
/** 적을 것이 적힌 것과 같은가 — 메모와 칸마다의 줄(차례 · 글 · 세부 항목 · 끝냄 · 처음 계획한 날 · 계획 항목)을 본다. 끝낸 때 · 처음 쓴 때 · 원문 표시는 보지 않는다. */
function sameImported(e: Row, note: string | null, have: Row[], want: Row[]): boolean {
  const key = (l: Row): string => JSON.stringify([String(l.body), Number(l.depth) ? 1 : 0, !!l.done, l.first_day ? day(l.first_day) : null, l.plan_item_id == null ? null : Number(l.plan_item_id)]);
  const of = (xs: Row[], section: string): string => xs.filter((l) => l.section === section).map(key).join('\n');
  return (e.note_md ?? null) === note && have.length === want.length && ['plan', 'extra'].every((s) => of(have, s) === of(want, s));
}
//  슬랙 맞추기(tools-slack-sync.ts)가 옮겨 적기와 같은 날짜 · 상한 규칙을 쓰게 내보낸다.
export { isDay, todayOf, LINES_MAX, LINE_BODY_MAX, IMPORT_NOTE_MAX };
