// 옛 판의 도구가 남긴 믿음 · 원칙을 SQL 로 심는다(#6933). 새로 쓰는 도구는 없어졌지만 옛 기록은 계속 읽히고 대기 중이던 승인은 판정할 수 있어야 한다.
//  넣는 칸은 옛 판(f2918ce38 의 tools-write.ts)과 같다. 판정은 심지 않는다 — 시험이 change_review 로 실제로 한다.
//  c 는 도구를 부를 때의 맥락(surface · member · agent · now)이고, trace 를 주면 어느 칸을 심었는지 적는다.

const J = new Set(["payload", "locator"]);
const byOf = (c) => (c.agent ? `agent:${c.agent}` : String(c.member));

export function oldRecords(query, trace = null) {
  const one = async (text, params = []) => (await query(text, params)).rows[0] ?? null;
  const note = (table, cols) => { for (const col of cols) trace?.push({ tool: "old-records", table, col }); };
  const ins = async (table, row) => {
    const cols = Object.keys(row).filter((k) => row[k] !== undefined && row[k] !== null);
    note(table, cols);
    return one(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((_, n) => `$${n + 1}`).join(", ")}) RETURNING *`,
      cols.map((k) => (J.has(k) ? JSON.stringify(row[k]) : row[k])));
  };
  const agentId = async (key) => (key ? Number((await one(`SELECT id FROM agent WHERE key = $1`, [key])).id) : null);
  const openVersion = (belief) => one(`SELECT * FROM belief_version WHERE belief_id = $1 AND valid_to IS NULL`, [belief]);
  const recount = async (version) => {
    note("belief_version", ["support_n", "refute_n"]);
    const n = (stance) => `(SELECT count(DISTINCT coalesce(e.lineage_key, 'e:' || e.id)) FROM belief_evidence e
      WHERE (e.version_id = v.id OR e.candidate_id = v.candidate_id) AND e.counted AND e.status = 'active' AND e.stance = '${stance}')`;
    await query(`UPDATE belief_version v SET support_n = ${n("support")}, refute_n = ${n("refute")} WHERE v.id = $1`, [version]);
  };

  /** 판정을 기다리는 변경안 한 건. */
  async function change(c, { agent = c.agent, ...row }) {
    const cr = await ins("change_request", { ...row, proposed_by: byOf(c), proposed_via: c.agent ? "agent" : "human", agent_id: await agentId(agent),
      steered_by: c.agent && c.steered_by ? c.steered_by : undefined, created_at: c.now });
    return Number(cr.id);
  }
  async function evidenceRow(c, belief, e) {
    const lineage = e.lineage_key ?? (e.source_id ? `source:${e.source_id}` : e.knowledge_name ? `knowledge:${e.knowledge_name}` : e.url ? `url:${e.url}`
      : e.ref_kind === "member" ? `member:${e.member ?? c.member}:${e.stated_on ?? String(c.now).slice(0, 10)}` : undefined);
    const ref = e.ref_kind ?? (e.source_id ? "source" : e.knowledge_name ? "knowledge" : e.outcome_id ? "decision_outcome" : e.url ? "url" : undefined);
    return ins("belief_evidence", { belief_id: belief, candidate_id: e.candidate_id, version_id: e.version_id, kind: e.kind, stance: e.stance, body: e.body, ref_kind: ref,
      source_id: e.source_id, knowledge_name: e.knowledge_name, outcome_id: e.outcome_id, locator: e.locator, url: e.url,
      method: e.method ?? (e.kind === "excerpt" || e.kind === "statement" ? "statement" : undefined), counted: e.stance === "context" ? false : e.counted ?? true,
      lineage_key: lineage, stated_on: e.stated_on, created_by: byOf(c), created_at: c.now });
  }

  return {
    change,
    /** 믿음의 자리(없으면 새로)와 판정을 기다리는 후보 하나. slot 이나 belief_id 를 준다. */
    async belief(c, i) {
      const by = byOf(c), cur = i.belief_id ? await openVersion(i.belief_id) : null;
      let b = i.belief_id ? await one(`SELECT * FROM belief WHERE id = $1`, [i.belief_id]) : null;
      if (!b) b = await this.slot(c, i.slot);
      const state = i.state ?? "claim", relation = cur ? i.relation ?? "conflict" : "new";
      const cand = await ins("belief_candidate", { belief_id: b.id, state, claim: i.claim, confidence: i.confidence, origin: i.origin ?? "agent_inference", origin_ref: i.origin_ref,
        relation, relation_by: by, relation_note: i.relation_note, created_by: by, created_at: c.now });
      for (const e of i.evidence ?? []) await evidenceRow(c, b.id, { ...e, candidate_id: cand.id });
      const change_request_id = await change(c, { kind: b.status === "proposed" ? "belief_add" : "belief_decision", target_kind: "belief", target_id: b.id,
        payload: { belief_id: Number(b.id), candidate_id: Number(cand.id), action: "adopt", close_current_as: cur ? i.close_current_as ?? "superseded" : undefined,
          answers_question_id: i.answers_question_id, tested_at: i.tested_at }, reason: i.reason ?? "옛 기록", decision_id: i.decision_id, review_id: i.review_id });
      note("belief_candidate", ["change_request_id"]);
      await query(`UPDATE belief_candidate SET change_request_id = $2 WHERE id = $1`, [cand.id, change_request_id]);
      return { belief_id: Number(b.id), candidate_id: Number(cand.id), change_request_id };
    },
    /** 아직 주장이 없는 자리 — 옛 질문이 이 자리에 붙었다. */
    async slot(c, s) {
      const metric = s.metric ? await one(`SELECT id FROM metric WHERE key = $1`, [s.metric]) : null;
      const b = await ins("belief", { question: s.question, kind: s.kind ?? "fact", scope_md: s.scope_md, category_id: s.category_id, metric_id: metric?.id,
        visibility: s.visibility ?? "open", status: "proposed", created_by: byOf(c), created_at: c.now });
      if (s.visibility === "members") for (const a of s.audience?.length ? s.audience : [{ id: c.member }])
        await ins("record_audience", { record_kind: "belief", record_id: b.id, subject_kind: a.kind ?? "member", subject_id: a.id, added_at: c.now });
      return b;
    },
    /** 믿음의 자리를 폐기하자는 변경안. */
    deprecate: (c, belief_id, why) => change(c, { kind: "belief_deprecate", target_kind: "belief", target_id: belief_id, payload: { belief_id, note: why }, reason: why }),
    /** 있던 자리에 근거를 더한다. 지지 · 반박은 판이나 후보에 붙고 셈이 다시 된다. */
    async evidence(c, belief_id, e) {
      const version_id = e.version_id ?? (e.stance !== "context" && !e.candidate_id ? (await openVersion(belief_id))?.id : undefined);
      const row = await evidenceRow(c, belief_id, { ...e, version_id });
      if (version_id) await recount(version_id);
      return Number(row.id);
    },
    /** 근거를 낡은 것 · 거둔 것으로 표시한다. */
    async mark(id, status) {
      note("belief_evidence", ["status"]);
      const row = await one(`UPDATE belief_evidence SET status = $2 WHERE id = $1 RETURNING version_id, candidate_id`, [id, status]);
      const v = row.version_id ? row : await one(`SELECT id AS version_id FROM belief_version WHERE candidate_id = $1`, [row.candidate_id]);
      if (v) await recount(v.version_id);
    },
    /** 결정이 기댄 믿음(그때의 판). */
    async decisionBeliefs(decision_id, list) {
      for (const b of list) await ins("decision_belief", { decision_id, belief_version_id: b.version_id ?? (await openVersion(b.belief_id)).id, role: b.role, note: b.note });
    },
    /** 결정의 결과가 믿음의 근거가 된 것. new_claim 이 있으면 그 결과로 낸 새 후보가 판정을 기다린다. */
    async outcomeEffect(c, { decision_id, outcome_id, belief_id, stance, body, method, counted = true, new_claim: nc }) {
      const v = await openVersion(belief_id), from = { kind: "outcome", ref_kind: "decision_outcome", outcome_id, method, lineage_key: `decision:${decision_id}` };
      await this.evidence(c, belief_id, { ...from, version_id: v.id, stance, body, counted });
      note("belief_version", ["last_tested_at"]);
      await query(`UPDATE belief_version SET last_tested_at = $2 WHERE id = $1`, [v.id, c.now]);
      return nc ? this.belief(c, { belief_id, claim: nc.claim, confidence: nc.confidence, origin: "decision_outcome", origin_ref: `decision:${decision_id}`, relation: "conflict", relation_note: nc.relation_note,
        close_current_as: "refuted", tested_at: c.now, evidence: [{ ...from, stance: "support", body: nc.evidence_body ?? body }], reason: nc.reason, decision_id }) : null;
    },
    /** 원칙을 더하고 내리고 경험을 덧붙이자는 변경안. agent 를 비우면 부른 에이전트, company 면 웍스 공통 원칙이다. */
    async principle(c, i) {
      const agent = i.company ? null : i.agent ?? c.agent ?? null;
      return change(c, { agent, kind: "principle_change", target_kind: "principle", payload: { agent_id: await agentId(agent), add: i.add, retire: i.retire, add_cases: i.add_cases }, reason: i.reason ?? "옛 기록", review_id: i.review_id });
    },
    /** 에이전트의 원칙을 웍스 공통 원칙으로 올리자는 변경안. */
    promote: (c, principle_id, reason) => change(c, { kind: "principle_promote", target_kind: "principle", target_id: principle_id, payload: { principle_id }, reason }),
    /** 믿음의 자리에 붙은 옛 질문. 답 칸과 공개범위 칸은 비어 있다. */
    async question(c, i) {
      const q = await ins("open_question", { belief_id: i.belief_id, question: i.question, reason: i.reason ?? "unknown", ask_whom: i.ask_whom, status: i.ask_whom ? "asked" : "open",
        task_id: i.task_id, created_by: byOf(c), created_at: c.now });
      return Number(q.id);
    },
  };
}
