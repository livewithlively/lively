// 그리기 — 표에서 글을 그려 지식(knowledge)으로 올린다. 정본은 표이고 지식은 찾아 읽는 사본이다(#5827).
//  규칙(스키마 ⑧과 같다)
//   · 같은 입력이면 본문이 글자까지 같다 — 그린 시각 · 판 번호 · 지금 지표 값처럼 자주 바뀌는 것을 본문에 넣지 않는다.
//   · 본문의 지문(sha256)이 같으면 다시 올리지 않는다(지식은 글이 바뀌면 벡터를 비우고 뒤에서 다시 채운다).
//   · 줄 이름(label)으로 표의 행을 되찾는다(record_doc_line — record_resolve 가 읽는다).
//   · 잠긴 자료에서 나온 근거 줄은 더 넓게 열린 문서에 싣지 않는다.
//  지식 올리기는 코어의 저장 함수(upsertKnowledge)를 같은 트랜잭션에서 부른다 — 판(이력) · 감사가 다른 지식과 같은 길로 남는다.
//   임베딩 표시와 본문의 [[연결]] 은 커밋 뒤로 미룬다(그 함수의 deferPost — 아직 커밋 안 된 행을 스스로 기다리지 않게).
import { dataStores } from "../../db/data-stores.js";
import { upsertKnowledge } from "../knowledge-store.js";
import { principleHeld, principleStatement } from "./guidance-memory.js";
import { sha256, day, num, maxRelease, TIER_KO, type Def, type ToolMeta, type Q, type RecordCtx, type Row } from "./service.js";

const SYS: ToolMeta = { kind: "write", surfaces: ["system", "web"] };
const STANCE: Readonly<Record<string, string>> = { support: "지지", refute: "반박", context: "배경" };
const BELIEF_ROLE: Readonly<Record<string, string>> = { assumed: "근거로 삼음", against: "반대 근거인데 진행", tested: "이 결정으로 시험" };
const CLOSED: Readonly<Record<string, string>> = { refuted: "틀린 것으로 판정", superseded: "새 판으로 바뀜", stale: "낡음" };
const f = (x: unknown): string => (x === null || x === undefined ? "" : String(num(x)));

// 그린 문서가 처음 올라갈 분류 — 코어는 새 지식에 분류 하나를 요구한다(v6/knowledge-store upsertKnowledge).
//  믿음 문서는 그 자리의 분류(belief.category_id)가 있으면 그리로 가고, 나머지는 이 분류로 간다. 없으면 처음 그릴 때 만든다.
//  이미 있는 문서는 분류를 다시 넘기지 않는다 — 사람이 옮긴 분류를 다음 그리기가 되돌리지 않게.
const RECORD_CATEGORY = {
  key: "agent-record",
  name: "에이전트 기록",
  should: "범위: 사업 목표를 맡은 에이전트의 기록에서 그려 올린 문서. "
    + "포함: 목적과 잣대(record-goal-*), 보통 이상의 결정과 그 예상 · 결과(record-decision-*), 회사 공용 믿음의 판과 근거(record-belief-*), 에이전트의 일하는 방식(record-principles-*). "
    + "경계: 이 문서들은 표에서 그려 올린 사본이라 여기서 고치지 않는다 — 고칠 곳은 에이전트 기록의 도구다. 사람이 직접 쓴 결정 기록 · 회의록 · 설계 문서는 각자의 분류에 둔다.",
} as const;
async function recordCategoryKey(q: Q, now: string): Promise<string> {
  const hit = await q.one(`SELECT key FROM category WHERE key=$1 AND state='active'`, [RECORD_CATEGORY.key]);
  if (hit) return hit.key;
  await dataStores.brain(q.tx).query(`INSERT INTO category(key, name, should, origin, status, state, created_at, updated_at) VALUES ($1, $2, $3, 'system', 'confirmed', 'active', $4::timestamptz, $4::timestamptz)`,
    [RECORD_CATEGORY.key, RECORD_CATEGORY.name, RECORD_CATEGORY.should, now]);
  return RECORD_CATEGORY.key;
}

interface Line { text: string; label?: string; kind?: string; id?: unknown }
const L = (text: string, label?: string, kind?: string, id?: unknown): Line => ({ text, label, kind, id });
interface Doc {
  name: string; kind: string; target_kind: string; target_id: unknown; title: string; type: string; lines: Line[];
  visibility?: string;
  /** visibility 가 members 일 때 대상을 옮겨 올 자리(record_audience 의 record_kind · record_id) */
  audience?: { kind: string; id: unknown } | null;
  sources?: unknown[]; projects?: unknown[];
  /** 처음 올릴 때의 분류 번호(믿음의 자리에 적힌 분류) — 없거나 쓸 수 없으면 «에이전트 기록» 분류 */
  category_id?: unknown;
}

async function publish(q: Q, c: RecordCtx, release: number | null, doc: Doc, drawn: string[], same: string[]): Promise<void> {
  const { name, kind, target_kind, target_id, title, type, lines, visibility = "open", sources = [], projects = [] } = doc;
  const body = lines.map((l) => l.text).join("\n");
  const sha = sha256(body);
  const cur = await q.one(`SELECT body_sha256 FROM record_doc WHERE name=$1`, [name]);
  if (cur?.body_sha256 === sha) { same.push(name); return; }
  const vis = visibility === "members" ? "members" : "open";
  let category: string | undefined;
  if (!(await q.one(`SELECT 1 AS x FROM knowledge WHERE name=$1`, [name]))) {
    const own = doc.category_id ? await q.one(`SELECT key FROM category WHERE id=$1 AND state='active'`, [doc.category_id]) : null;
    category = own?.key ?? (await recordCategoryKey(q, c.now));
  }
  const saved = await upsertKnowledge({ name, title: title.slice(0, 200), body_md: body, type, provenance: "authored", confidence: "rule", ...(category ? { category } : {}) },
    { actor: "system", source: "record-draw" }, { db: q.tx, visibility: vis, deferPost: true, nameResolved: true });
  if (saved.post) c.after.push(saved.post);
  // 그린 문서의 표식과 공개범위 — 저장 함수는 고칠 때 공개범위를 바꾸지 않으므로 여기서 맞춘다(자리의 공개범위가 좁아지면 문서도 좁아진다).
  await dataStores.brain(q.tx).query(`UPDATE knowledge SET drawn_from=$2, visibility=$3 WHERE name=$1`, [name, `record:${kind}`, vis]);
  q.note("knowledge", ["drawn_from"]);
  await dataStores.brain(q.tx).query(`DELETE FROM knowledge_member WHERE name=$1`, [name]);
  if (vis === "members" && doc.audience) {
    await dataStores.brain(q.tx).query(`INSERT INTO knowledge_member(name, subject_kind, member_id)
                   SELECT $1, ra.subject_kind, ra.subject_id FROM record_audience ra WHERE ra.record_kind=$2 AND ra.record_id=$3 ON CONFLICT DO NOTHING`,
      [name, doc.audience.kind, doc.audience.id]);
  }
  if (cur) await q.upd("record_doc", { name }, { release_id: release, body_sha256: sha, published_at: c.now });
  else await q.ins("record_doc", { name, kind, target_kind, target_id, release_id: release, body_sha256: sha, published_at: c.now, created_at: c.now });
  await q.del("record_doc_line", { doc_name: name });
  const seqs: Record<string, number> = {};
  for (const l of lines) if (l.label) { seqs[l.label] = (seqs[l.label] ?? 0) + 1; await q.ins("record_doc_line", { doc_name: name, label: l.label, seq: seqs[l.label], record_kind: l.kind, record_id: l.id }); }
  for (const sid of new Set(sources)) await dataStores.brain(q.tx).query(`INSERT INTO knowledge_source (name, source_id, relation) VALUES ($1, $2, 'cites') ON CONFLICT DO NOTHING`, [name, sid]);
  for (const pid of new Set(projects)) await dataStores.projects(q.tx).query(`INSERT INTO project_knowledge (project_id, name, relation) VALUES ($1, $2, 'required') ON CONFLICT DO NOTHING`, [pid, name]);
  drawn.push(name);
}

export function registerDraw(def: Def): void {
  def("draw_docs", SYS, async (q, c) => {
    const release = await maxRelease(q);
    const drawn: string[] = [], same: string[] = [];

    // ── 목적 문서 ──
    for (const g of await q.all(`SELECT g.*, a.name AS agent_name FROM goal g LEFT JOIN agent a ON a.id=g.agent_id WHERE g.status IN ('agreed','active','closed','carried_over') ORDER BY g.id`)) {
      const lines = [L(`# 목적 · ${g.statement}`), L(`- [목적] ${g.statement}`, "목적", "goal", g.id), L(`- [준거] ${g.criteria_md}`, "준거", "goal", g.id)];
      if (g.rationale_md) lines.push(L(`- 정한 이유: ${g.rationale_md}`));
      lines.push(L(`- 주인: ${g.agent_name ? `에이전트 ${g.agent_name}` : g.owner_member ?? `팀 ${g.team_id}`}${g.sponsor_member ? ` · 책임: ${g.sponsor_member}` : ""} · 기대: ${g.expectation}${g.period_start ? ` · 기간: ${day(g.period_start)} ~ ${day(g.period_end)}` : ""}${g.review_every ? ` · 검토: ${g.review_every}` : ""} · 상태: ${g.status}`));
      const ms = await q.all(`SELECT gm.*, m.key, m.label, m.unit FROM goal_measure gm JOIN metric m ON m.id=gm.metric_id WHERE gm.goal_id=$1 AND gm.status='active' ORDER BY gm.id`, [g.id]);
      if (ms.length) lines.push(L("## 잣대"));
      for (const m of ms) lines.push(L(`- [지표 ${m.key}] ${m.label}${m.unit ? `(${m.unit})` : ""} · ${m.role}${m.baseline != null ? ` · 기준선 ${f(m.baseline)}` : ""}${m.target != null ? ` → 목표 ${f(m.target)}` : ""}${m.low != null ? ` · 아래 선 ${f(m.low)}` : ""}${m.high != null ? ` · 위 선 ${f(m.high)}` : ""}${m.due_on ? ` · ${day(m.due_on)} 까지` : ""}${m.proxy_rationale_md ? ` · 대리 근거: ${m.proxy_rationale_md}` : ""}${m.target_rule_md ? ` · 목표치 고치는 규칙: ${m.target_rule_md}` : ""}`, `지표 ${m.key}`, "goal_measure", m.id));
      const bs = await q.all(`SELECT id, statement, risk_md FROM boundary WHERE status='active' AND goal_id=$1 ORDER BY id`, [g.id]);
      if (bs.length) lines.push(L("## 넘으면 안 되는 선"));
      for (const b of bs) lines.push(L(`- [경계 ${b.id}] ${b.statement}${b.risk_md ? ` — 막으려는 위험: ${b.risk_md}` : ""}`, `경계 ${b.id}`, "boundary", b.id));
      const ds = await q.all(`SELECT id, title, weight FROM decision WHERE goal_id=$1 AND status NOT IN ('draft','cancelled') ORDER BY id`, [g.id]);
      if (ds.length) lines.push(L("## 결정"));
      for (const d of ds) lines.push(L(`- 결정 ${d.id} · ${d.title}${d.weight !== "small_reversible" ? ` — [[record-decision-${d.id}]]` : ""}`));
      await publish(q, c, release, { name: `record-goal-${g.id}`, kind: "goal", target_kind: "goal", target_id: g.id, title: `목적 · ${g.statement}`, type: "reference", lines,
        visibility: g.visibility, audience: { kind: "goal", id: g.id } }, drawn, same);
    }

    // ── 결정 문서(보통 이상의 결정만) ──
    for (const d of await q.all(`SELECT d.*, a.key AS agent_key, g.visibility AS goal_vis FROM decision d LEFT JOIN agent a ON a.id=d.agent_id LEFT JOIN goal g ON g.id=d.goal_id
                                  WHERE d.weight <> 'small_reversible' AND d.status NOT IN ('draft','cancelled') ORDER BY d.id`)) {
      const lines = [L(`# 결정 · ${d.title}`),
        L(`- [결정] 유형 ${d.area} · 무게 ${d.weight}${d.tier_used ? ` · 층 ${TIER_KO[d.tier_used]}` : ""} · 정한 주체 ${d.agent_key ? `agent:${d.agent_key}` : d.actor_member}${d.decided_at ? ` · 정한 날 ${day(d.decided_at)}` : ""} · 상태 ${d.status}${d.exploratory ? " · 시험하려는 결정" : ""}`, "결정", "decision", d.id)];
      if (d.goal_id) lines.push(L(`- 목적: [[record-goal-${d.goal_id}]]`));
      if (d.situation_md) lines.push(L("## 상황"), L(d.situation_md));
      lines.push(L("## 고른 것"), L(d.chosen_md));
      if (d.rationale_md) lines.push(L(`## 이유${d.rationale_basis ? `(${d.rationale_basis})` : ""}`), L(d.rationale_md));
      if (d.revert_md) lines.push(L(`- 되돌리는 법: ${d.revert_md}`));
      const os = await q.all(`SELECT * FROM decision_option WHERE decision_id=$1 ORDER BY seq`, [d.id]);
      if (os.length) lines.push(L("## 선택지"));
      for (const o of os) lines.push(L(`- [선택지 ${o.seq}] ${o.chosen ? "(고름) " : ""}${o.label}${o.rejected_reason_md ? ` — 버린 이유: ${o.rejected_reason_md}` : ""}`, `선택지 ${o.seq}`, "decision_option", o.id));
      const ps = await q.all(`SELECT p.*, m.label, m.unit FROM decision_prediction p LEFT JOIN metric m ON m.id=p.metric_id WHERE p.decision_id=$1 ORDER BY p.id`, [d.id]);
      if (ps.length) lines.push(L("## 예상"));
      for (const p of ps) lines.push(L(p.kind === "numeric" ? `- [예상 ${p.id}] ${p.label}${p.segment ? `(${p.segment})` : ""}${p.delta_vs ? ` — ${p.delta_vs === "baseline" ? "앞 값" : p.delta_vs} 과의 차이` : ""} ${f(p.low)} ~ ${f(p.high)}${p.unit ?? ""} · ${day(p.due_at)} 까지${p.confidence != null ? ` · 확신 ${f(p.confidence)}` : ""}${p.falsify_md ? ` · 이러면 틀린 것으로 본다: ${p.falsify_md}` : ""}`
        : p.kind === "signal" ? `- [예상 ${p.id}] 신호: ${p.signal_md} · ${day(p.due_at)} 까지${p.confidence != null ? ` · 확신 ${f(p.confidence)}` : ""}` : `- [예상 ${p.id}] 적지 않음 — ${p.none_reason}`, `예상 ${p.id}`, "decision_prediction", p.id));
      const rs = await q.all(`SELECT o.*, p.kind, p.metric_def_id AS predicted_def FROM decision_outcome o JOIN decision_prediction p ON p.id=o.prediction_id WHERE p.decision_id=$1 ORDER BY o.id`, [d.id]);
      if (rs.length) lines.push(L("## 결과"));
      for (const o of rs) lines.push(L(`- [결과 ${o.id}] 예상 ${o.prediction_id}: ${o.kind === "numeric" ? `${o.baseline_value != null ? `${f(o.baseline_value)} → ` : ""}${f(o.actual_value)} · ${o.in_range === null ? "범위 판정 없음(예상 때와 계산법이 다름)" : o.in_range ? "예상 범위 안" : "예상 범위 밖"}` : `신호를 봤나: ${o.signal_observed}`} · 잰 방법 ${o.method} · 행동 때문인가 ${o.action_sensitive}${o.confounders_md ? ` · 섞인 요인: ${o.confounders_md}` : ""}${o.interpretation_md ? ` · 해석: ${o.interpretation_md}` : ""}`, `결과 ${o.id}`, "decision_outcome", o.id));
      const bl = await q.all(`SELECT db.role, v.id, v.belief_id, v.claim, b.visibility FROM decision_belief db JOIN belief_version v ON v.id=db.belief_version_id JOIN belief b ON b.id=v.belief_id WHERE db.decision_id=$1 ORDER BY v.id, db.role`, [d.id]);
      const shown = bl.filter((b: Row) => b.visibility === "open" || (d.goal_vis ?? "open") === "members");
      if (shown.length) lines.push(L("## 근거로 삼은 믿음"));
      for (const b of shown) lines.push(L(`- [믿음 판 ${b.id}] (${BELIEF_ROLE[b.role]}) «${b.claim}» — [[record-belief-${b.belief_id}]]`, `믿음 판 ${b.id}`, "belief_version", b.id));
      if (d.overridden) lines.push(L("## 사람의 판정"), L(`- ${d.status === "rejected" ? "받아들이지 않음" : "다르게 정함"}(${d.approver}): ${d.override_reason_md}`));
      const as = await q.all(`SELECT s.rating, s.judged_score, s.rationale_md, s.assessor, s.dimension FROM assessment s LEFT JOIN review r ON r.id=s.review_id WHERE s.target_kind='decision' AND s.target_id=$1 AND (s.review_id IS NULL OR r.status='held') ORDER BY s.id`, [d.id]);
      if (as.length) lines.push(L("## 평가"));
      for (const a of as) lines.push(L(`- ${a.dimension}: ${a.rating ?? f(a.judged_score)}(${a.assessor}) — ${a.rationale_md}`));
      const projects = (await q.all(`SELECT project_id FROM decision_project WHERE decision_id=$1`, [d.id])).map((x: Row) => x.project_id);
      await publish(q, c, release, { name: `record-decision-${d.id}`, kind: "decision", target_kind: "decision", target_id: d.id, title: `결정 · ${d.title}`, type: "decision", lines,
        visibility: d.goal_vis ?? "open", audience: d.goal_id ? { kind: "goal", id: d.goal_id } : null, projects }, drawn, same);
    }

    // ── 믿음 문서 ──
    for (const b of await q.all(`SELECT b.*, m.key AS metric_key FROM belief b LEFT JOIN metric m ON m.id=b.metric_id WHERE b.status='active' ORDER BY b.id`)) {
      const lines = [L(`# 믿음 · ${b.question}`), L(`- 종류 ${b.kind}${b.scope_md ? ` · 범위: ${b.scope_md}` : ""}${b.metric_key ? ` · 지표 ${b.metric_key}` : ""}`)];
      const vs = await q.all(`SELECT * FROM belief_version WHERE belief_id=$1 ORDER BY valid_from, id`, [b.id]);
      const cur = vs.find((v: Row) => !v.valid_to);
      if (cur) lines.push(L("## 지금 판"), L(`- [지금 판] ${cur.state === "unknown" ? "모름" : cur.claim}${cur.confidence != null ? ` · 확신 ${f(cur.confidence)}` : ""} · 지지 ${cur.support_n} · 반박 ${cur.refute_n} · ${day(cur.valid_from)} 부터`, "지금 판", "belief_version", cur.id));
      const ev = await q.all(`SELECT e.*, s.visibility AS src_vis FROM belief_evidence e LEFT JOIN source s ON s.id=e.source_id WHERE e.belief_id=$1 AND e.status='active' ORDER BY e.id`, [b.id]);
      const open = ev.filter((e: Row) => b.visibility === "members" || e.src_vis !== "members");
      if (open.length) lines.push(L("## 근거"));
      for (const e of open) lines.push(L(`- [근거 ${e.id}] (${STANCE[e.stance]}${e.method ? ` · ${e.method}` : ""}${e.stance !== "context" ? (e.counted ? " · 셈" : " · 세지 않음") : ""}${e.version_id ? ` · 판 ${e.version_id}` : e.candidate_id ? ` · 후보 ${e.candidate_id}` : ""}) ${e.body}`, `근거 ${e.id}`, "belief_evidence", e.id));
      if (ev.length > open.length) lines.push(L(`- 이 문서에 싣지 않은 근거 ${ev.length - open.length}줄(잠긴 자료에서 나옴)`));
      const closed = vs.filter((v: Row) => v.valid_to);
      if (closed.length) lines.push(L("## 닫힌 판"));
      for (const v of closed) lines.push(L(`- [닫힌 판 ${v.id}] ${v.claim} · ${CLOSED[v.closed_as]} · ${day(v.valid_from)} ~ ${day(v.valid_to)}${v.close_note ? ` · 까닭: ${v.close_note}` : ""}`, `닫힌 판 ${v.id}`, "belief_version", v.id));
      const pend = await q.all(`SELECT * FROM belief_candidate WHERE belief_id=$1 AND status='pending' ORDER BY id`, [b.id]);
      if (pend.length) lines.push(L("## 판정을 기다리는 후보"));
      for (const p of pend) lines.push(L(`- [후보 ${p.id}] ${p.state === "unknown" ? "모름" : p.claim}${p.relation ? ` · 지금 판과의 관계 ${p.relation}` : ""} · 낸 쪽 ${p.created_by}`, `후보 ${p.id}`, "belief_candidate", p.id));
      const oq = await q.one(`SELECT * FROM open_question WHERE belief_id=$1 AND status IN ('open','asked')`, [b.id]);
      if (oq) lines.push(L("## 열린 질문"), L(`- [열린 질문] ${oq.question}${oq.ask_whom ? ` · 물을 사람 ${oq.ask_whom}` : ""}`, "열린 질문", "open_question", oq.id));
      await publish(q, c, release, { name: `record-belief-${b.id}`, kind: "belief", target_kind: "belief", target_id: b.id, title: `믿음 · ${b.question}`, type: "concept", lines,
        visibility: b.visibility, audience: { kind: "belief", id: b.id }, sources: open.filter((e: Row) => e.source_id).map((e: Row) => e.source_id), category_id: b.category_id }, drawn, same);
    }

    // ── 일하는 방식 문서(에이전트마다) ──
    for (const a of await q.all(`SELECT * FROM agent WHERE stage <> 'retired' ORDER BY id`)) {
      const ps = await q.all(`SELECT p.id, p.rationale_md, ${principleStatement} AS statement FROM principle p WHERE status='active' AND agent_id=$1 AND ${principleHeld} ORDER BY id`, [a.id]);
      const bs = await q.all(`SELECT * FROM boundary WHERE status='active' AND (agent_id=$1 OR agent_id IS NULL) ORDER BY id`, [a.id]);
      const rs = await q.all(`SELECT * FROM decision_right WHERE agent_id=$1 AND valid_to IS NULL ORDER BY area`, [a.id]);
      if (!ps.length && !bs.length && !rs.length) continue;
      const lines = [L(`# 일하는 방식 · ${a.name}`), L(`- 역할: ${a.charter_md ?? ""} · 단계 ${a.stage} · 책임 ${a.sponsor_member}`)];
      if (ps.length) lines.push(L("## 원칙"));
      for (const p of ps) {
        const cs = await q.all(`SELECT decision_id, role FROM principle_case WHERE principle_id=$1 ORDER BY decision_id`, [p.id]);
        lines.push(L(`- [원칙 ${p.id}] ${p.statement}${p.rationale_md ? ` — ${p.rationale_md}` : ""}${cs.length ? ` · 나온 경험: ${cs.map((x: Row) => `결정 ${x.decision_id}${x.role !== "basis" ? `(${x.role})` : ""}`).join(", ")}` : ""}`, `원칙 ${p.id}`, "principle", p.id));
      }
      if (bs.length) lines.push(L("## 넘으면 안 되는 선"));
      for (const b of bs) lines.push(L(`- [경계 ${b.id}] ${b.statement}${b.risk_md ? ` — 막으려는 위험: ${b.risk_md}` : ""}`, `경계 ${b.id}`, "boundary", b.id));
      if (rs.length) lines.push(L("## 결정권"));
      for (const r of rs) lines.push(L(`- [결정권 ${r.area}] ${TIER_KO[r.tier]}${r.ratifier ? ` · 승인 ${r.ratifier}` : ""}${r.monitor ? ` · 감시 ${r.monitor}` : ""}${r.limits ? ` · 한도 ${JSON.stringify(r.limits)}` : ""} — ${r.basis_md}`, `결정권 ${r.area}`, "decision_right", r.id));
      await publish(q, c, release, { name: `record-principles-${a.key}`, kind: "principle_set", target_kind: "agent", target_id: a.id, title: `일하는 방식 · ${a.name}`, type: "how-to", lines }, drawn, same);
    }
    return { release, drawn, unchanged: same.length };
  });
}
