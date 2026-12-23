// #6112 · #6113 증류 배치 세션의 지식 저장 규약 — PG 통합 시험(**실제 Postgres 필요**, 기본 유닛 체인 밖).
//  실행: npm run build && ITEMS_DATABASE_URL=… node apps/builtin/distill/server/distill/distill-save.pg-test.mjs
//
//  왜 PG 통합인가: «증류 배치 세션인가» 는 세션 → 위탁 행 → 크론 잡 액션을 DB 로 잇는 판정이고(node/task-rules.ts), 거절은 쓰기 **전에**
//   걸려 행이 그대로여야 한다. 순수 함수 시험(capabilities/knowledge/task-save.test.ts)은 문장과 응답 모양만 본다 — 핸들러가 그 판정을 실제로 부르는지,
//   사람 세션 · 다른 자동화가 종전대로인지는 핸들러를 불러 DB 를 되읽어야 보인다.
//
//  사양 엣지 표(행마다 단언):
//   D1 증류 배치 · 기존 지식 · mode 없음 → 400(이름·판·줄·append/edit) · 행 그대로 · 연결 안 생김
//   D2 mode='replace' 명시도 같다
//   D3 append → 저장 · 응답은 이름·판·생애주기만(E6 — 본문 · appended 없음)
//   D4 edit → 저장(그 부분만)
//   D5 새 이름 → 저장 · 응답 지식 칸은 이름·판·생애주기만(E1)
//   E4 없는 지식 링크 경고는 남고 정상 연결 목록은 빠진다
//   D6 증류 배치가 아닌 세션 · 기존 지식 · replace → 종전대로 저장 · 응답도 종전대로(E8 — 본문 포함)
//   D7 세션 머리글 없음 → 종전대로
//   D8 다른 자동화(카테고리 붙이기 잡)의 위탁 판 → 종전대로
//   D9 위탁 행에 규약 하나만 적힌 판 → 그 규약만 걸린다(전체 교체 거절 · 짧은 응답이 따로 선다) · 거절 문구는 적힌 이름으로 부른다
import crypto from "node:crypto";
const DIST = new URL("../../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { knowledgeSave } = await import(`${DIST}/capabilities/knowledge/authoring.js`);
const { resetTaskRuleCache } = await import(`${DIST}/node/task-rules.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const TAG = `dspg${crypto.randomBytes(3).toString("hex")}`;
const A = `__${TAG}_a`;
const CAT = `${TAG}-cat`;
const SYS = `${TAG}sys`;
const JOB = `${TAG}-job`;              // 증류 잡(distill_sources_headless)
const CJOB = `${TAG}-cjob`;            // 카테고리 붙이기 잡(classify_knowledge_headless) — 다른 자동화
const BATCH = `box-${TAG}-1a2b3c4d`;
const PLAIN = `box-${TAG}-5e6f7a8b`;
const CLASSIFY = `box-${TAG}-9c0d1e2f`;
const kname = (s) => `${TAG}-${s}`;
const BODY = "원래 본문 — 사람이 쓴 절이다.\n둘째 줄";

const ctxOf = (session) => ({ actor: A, source: "mcp", viewer: A, ...(session ? { session } : {}) });
const attempt = async (fn) => { try { return { ok: true, v: await fn() }; } catch (e) { return { ok: false, status: e?.status ?? 500, msg: String(e?.message ?? e) }; } };
const save = (input, session) => attempt(() => knowledgeSave.handler(input, { userId: A }, ctxOf(session)));
const row = async (name) => (await itemsPool.query(`SELECT body_md, version FROM knowledge WHERE name=$1`, [name])).rows[0];
const links = async (name) => Number((await itemsPool.query(`SELECT count(*)::int n FROM knowledge_source WHERE name=$1`, [name])).rows[0].n);
const keysOf = (o) => Object.keys(o ?? {}).sort().join(",");

async function mkKnowledge(name) {
  await itemsPool.query(
    `INSERT INTO knowledge(name, title, body_md, provenance, lifecycle, visibility, type, updated_by)
     VALUES($1, $1, $2, 'authored', 'active', 'open', 'reference', 'someone-else')`, [name, BODY]);
}
async function cleanup() {
  await itemsPool.query(`DELETE FROM knowledge WHERE name LIKE $1`, [`${TAG}-%`]);
  await itemsPool.query(`DELETE FROM org_content_audit WHERE entity='knowledge' AND entity_key LIKE $1`, [`${TAG}-%`]);
  await itemsPool.query(`DELETE FROM source WHERE external_system=$1`, [SYS]);
  await itemsPool.query(`DELETE FROM org_task WHERE requester_session LIKE $1 OR requester_session LIKE $2`, [`cron:${JOB}%`, `cron:${CJOB}%`]);
  await itemsPool.query(`DELETE FROM org_cron WHERE id = ANY($1::text[])`, [[JOB, CJOB]]);
  await itemsPool.query(`DELETE FROM category WHERE key=$1`, [CAT]);
  await itemsPool.query(`DELETE FROM org_member WHERE id=$1`, [A]);
  resetTaskRuleCache();
}

try {
  await cleanup();
  await itemsPool.query(`INSERT INTO org_member(id, email, display_name) VALUES($1,$2,$1) ON CONFLICT DO NOTHING`, [A, `${A}@dspg.test`]);
  await itemsPool.query(`INSERT INTO category(key, name, origin) VALUES($1,$1,'human')`, [CAT]);
  const src = Number((await itemsPool.query(
    `INSERT INTO source(kind, title, body_md, fields, provenance, external_system, external_instance, external_id, visibility)
     VALUES('other', '자료', '본문', '{}'::jsonb, 'observed', $1, 'default', $2, 'open') RETURNING id`, [SYS, `${TAG}-s1`])).rows[0].id);
  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES($1,$1,'distill_sources_headless','{}'::jsonb,600,true)`, [JOB]);
  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES($1,$1,'classify_knowledge_headless','{}'::jsonb,600,true)`, [CJOB]);
  for (const [marker, session] of [[`cron:${JOB}#lane`, BATCH], [`cron:${CJOB}#default`, CLASSIFY]]) {
    await itemsPool.query(
      `INSERT INTO org_task(requester, requester_session, prompt, status, session_id, started_at, exec_profile)
       VALUES($1, $2, '대상 자료 id: …', 'running', $3, now() - interval '5 minutes', 'context')`, [A, marker, session]);
  }
  resetTaskRuleCache();

  // ── D1 · D2 증류 배치의 기존 지식 전체 교체 → 거절 · 행 그대로 ──
  await mkKnowledge(kname("k0"));
  for (const [n, mode] of [["D1 mode 없음", undefined], ["D2 mode='replace'", "replace"]]) {
    const r = await save({ name: kname("k0"), title: "새 제목", body_md: "통째로 새로 쓴 전문", derived_from: [src], ...(mode ? { mode } : {}) }, BATCH);
    const after = await row(kname("k0"));
    chk(`${n} → 400 · 고치는 길(append · edit)과 판 · 줄을 말한다`,
      !r.ok && r.status === 400 && r.msg.includes(`'${kname("k0")}'(판 1 · 2줄)`) && r.msg.includes("mode='append'") && r.msg.includes("mode='edit'"), JSON.stringify(r));
    chk(`${n} → 행 그대로(판 1 · 본문) · 근거 연결 안 생김`, after.version === 1 && after.body_md === BODY && (await links(kname("k0"))) === 0, JSON.stringify(after));
  }

  // ── D3 append · D4 edit → 저장 · 응답은 줄인 모양(E6) ──
  {
    const r = await save({ name: kname("k0"), mode: "append", body_md: "## 2026-12 갱신\n증류가 덧붙인 절이다.", derived_from: [src] }, BATCH);
    const after = await row(kname("k0"));
    chk("D3 append → 저장(판 2 · 기존 본문 보존 · 끝에 덧붙음)", r.ok && after.version === 2 && after.body_md.startsWith(BODY) && after.body_md.endsWith("증류가 덧붙인 절이다."), JSON.stringify({ r, after }));
    chk("E6 append 응답 — 지식은 이름·판·생애주기만 · 본문 · appended 없음",
      r.ok && keysOf(r.v.knowledge) === "lifecycle,name,version" && r.v.knowledge.version === 2 && !("appended" in r.v) && !JSON.stringify(r.v).includes("body_md"),
      JSON.stringify(r.v));
  }
  {
    const r = await save({ name: kname("k0"), mode: "edit", edits: [{ old: "둘째 줄", new: "둘째 줄(증류가 고침)" }], derived_from: [src] }, BATCH);
    const after = await row(kname("k0"));
    chk("D4 edit → 저장(그 부분만 · 사람이 쓴 절 그대로)", r.ok && after.version === 3 && after.body_md.includes("둘째 줄(증류가 고침)") && after.body_md.startsWith("원래 본문 — 사람이 쓴 절이다."), JSON.stringify({ r, after }));
  }

  // ── D5 새 지식 · E1 · E4 응답 모양 ──
  {
    const body = `새 결정이다. 근거는 [[${kname("k0")}]] 이고 [[${kname("nowhere")}]] 도 본다.`;
    const r = await save({ name: kname("new1"), title: "결정: 새 것", body_md: body, type: "decision", category: CAT, derived_from: [src] }, BATCH);
    chk("D5 새 지식 → 저장", r.ok && (await row(kname("new1")))?.version === 1, JSON.stringify(r));
    chk("E1 신규 응답 — 지식 칸은 이름·판·생애주기만(본문 · 값 없는 칸 없음)",
      r.ok && keysOf(r.v.knowledge) === "lifecycle,name,version" && !JSON.stringify(r.v).includes("body_md") && !JSON.stringify(r.v).includes("external_system"), JSON.stringify(r.v));
    chk("E4 없는 지식 링크 경고는 남고 정상 연결 목록은 빠진다",
      r.ok && typeof r.v.wikilink_warning === "string" && r.v.wikilink_warning.includes(kname("nowhere")) && !("wikilinks" in r.v), JSON.stringify(r.v));
    chk("E1 근거 연결 결과(derived)는 남는다", r.ok && r.v.derived?.linked === 1, JSON.stringify(r.v));
  }

  // ── D6 · D7 · D8 증류 배치가 아니면 종전대로(E8) ──
  for (const [n, session, key] of [["D6 사람 세션", PLAIN, "k6"], ["D7 세션 머리글 없음", undefined, "k7"], ["D8 카테고리 붙이기 잡의 판", CLASSIFY, "k8"]]) {
    await mkKnowledge(kname(key));
    const r = await save({ name: kname(key), title: "새 제목", body_md: "통째로 새로 쓴 전문" }, session);
    const after = await row(kname(key));
    chk(`${n} → replace 종전대로 저장(판 2 · 전문 교체)`, r.ok && after.version === 2 && after.body_md === "통째로 새로 쓴 전문", JSON.stringify({ r: r.ok ? "ok" : r, after }));
    chk(`${n} → 응답도 종전대로(지식 행 전체 · 본문 포함)`, r.ok && r.v.knowledge?.body_md === "통째로 새로 쓴 전문" && "updated_at" in r.v.knowledge, keysOf(r.v?.knowledge));
  }

  // ── D9 적힌 규약만 걸린다 ──
  for (const [n, save1, key] of [["noReplace", { noReplace: true }, "k9a"], ["shortReply", { shortReply: true }, "k9b"], ["narrowOwnOnly", { narrowOwnOnly: true }, "k9c"]]) {
    const session = `box-${TAG}-${key}`;
    await itemsPool.query(
      `INSERT INTO org_task(requester, requester_session, prompt, status, session_id, started_at, run_rules) VALUES($1, $2, 'x', 'running', $3, now(), $4)`,
      [A, `cron:${CJOB}#${key}`, session, JSON.stringify({ save: { label: "시험 배치", ...save1 } })]);
    await mkKnowledge(kname(key));
    const r = await save({ name: kname(key), title: "새 제목", body_md: "통째로 새로 쓴 전문" }, session);
    if (save1.noReplace) chk(`D9 ${n}만 → 전체 교체 거절 · «시험 배치»`, !r.ok && r.status === 400 && r.msg.startsWith("시험 배치에서는") && (await row(kname(key))).version === 1, JSON.stringify(r));
    else chk(`D9 ${n}만 → 전체 교체는 저장된다`, r.ok && (await row(kname(key))).version === 2, JSON.stringify(r));
    const a = await save({ name: kname(key), mode: "append", body_md: "덧붙임" }, session);
    chk(`D9 ${n}만 → 응답은 ${save1.shortReply ? "짧다" : "종전대로"}`, a.ok && (keysOf(a.v.knowledge) === "lifecycle,name,version") === !!save1.shortReply, JSON.stringify(a));
  }
} catch (e) {
  bad("예외", e?.stack ?? String(e));
} finally {
  await cleanup().catch((e) => bad("정리", String(e)));
  await itemsPool.end().catch(() => {});
}
console.log(`\n${fail ? "✗" : "✓"} distill-save pg — 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
