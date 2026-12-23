// 앱이 배치의 글을 저장하는 길(#6128) — 실제 Postgres 로 «함께 확정되나» 와 «같은 규칙이 걸리나» 를 본다.
//    npm run build && ITEMS_DATABASE_URL=... node src/capabilities/knowledge/batch-save.pg-test.mjs
//
//  C1 새 글: 글 · 근거 연결 · 표시가 함께 남는다                 C2 새 글: 확정 직전에 던지면 셋 다 없다
//  C3 덧붙이기와 고치기: 던지면 본문 · 연결 · 판이 그대로다       C4 근거 없는 저장은 거절(공개범위 축이 꺼져 있어도)
//  C5 있는 글의 전체 교체는 거절                                 C6 모든 세션에 들어가는 글은 고치지 못한다
//  C7 볼 수 없는 지식과 자료는 «없음»                            C8 검토 규칙이 제안이면 본문은 그대로고 표시에 proposal 이 온다
//  C11 근거만 잇기: 글은 그대로고 연결과 표시가 함께 남는다 · 던지면 둘 다 없다 · 볼 수 없는 지식은 «없음» · 잠긴 자료를 열린 지식에는 409
//  C9 검토 규칙이 확인이면 새 글은 검토 대기로 태어난다           C10 비밀값이 든 글은 거절
//  C12 배치가 적을 수 없는 칸은 저장하는 길에 닿지 않는다(늘 들어가는 글로 바꾸기 · 폴더 · 색인 고정 · 사람이 확인했다는 표시)
//  C13 다 다루지 못한 자료: 연결은 그대로고, 대기열이 다시 본다 · 다른 자료의 연결은 건드리지 않는다
//  W1~W7 이 자료를 보는 사람이 모두 보는 지식(knowledgeForAllWhoSee): 열린 자료 · 잠긴 자료 · 팀 · 섞임 · 프로젝트 지식 · 아무도 못 보는 자료 · 공개범위 축이 꺼진 곳
import assert from "node:assert/strict";
const DIST = new URL("../../../dist", import.meta.url).href;
const { itemsPool } = await import(`${DIST}/db/client.js`);
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
const { saveFromBatch, citeFromBatch, reopenSources, closeSources } = await import(`${DIST}/capabilities/knowledge/batch-save.js`);
const { knowledgeForAllWhoSee, derivedEnforced } = await import(`${DIST}/v6/derived-visibility.js`);
const { upsertIngestPolicy, removeIngestPolicy } = await import(`${DIST}/org/store.js`);
(await import(`${DIST}/ee/register.js`)).registerEnterpriseModule();   // 검토 규칙은 이 모듈이 판정한다
const q = async (sql, v = []) => (await itemsPool.query(sql, v)).rows;
const axis = (await import(`${DIST}/capabilities/vis-axes.js`)).visAxesCapabilities.find((c) => c.name === "vis_axis_set");
const setAxis = (on) => axis.handler({ axis: "source", on, confirm: true }, { userId: ME, scopes: ["admin"], tokenSource: "session" }, { source: "web", actor: ME });
let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };

const T = "bspg", ME = `${T}-me`, CAT = `${T}-cat`, k = (n) => `${T}-${n}`;
const RULES = { label: "증류 배치", requireSource: true, noReplace: true, shortReply: true, narrowOwnOnly: true };
const clean = async () => {
  await q(`DELETE FROM knowledge_revision WHERE name LIKE $1`, [`${T}-%`]); await q(`DELETE FROM knowledge WHERE name LIKE $1`, [`${T}-%`]); await q(`DELETE FROM source WHERE kind=$1`, [T]); await q(`DELETE FROM category WHERE key=$1`, [CAT]);
  await q(`DELETE FROM org_member WHERE id LIKE $1`, [`${T}-%`]); await q(`DELETE FROM team WHERE key LIKE $1`, [`${T}-%`]); await q(`DELETE FROM project_list WHERE name LIKE $1`, [`${T}-%`]); await q(`DROP TABLE IF EXISTS ${T}_mark`);
};
const source = async (who) => { const [r] = await q(`INSERT INTO source(kind, title, body_md, visibility) VALUES ($1,'자료','본문',$2) RETURNING id`, [T, who ? "members" : "open"]); for (const s of who ?? []) await member("source_member", "source_id", Number(r.id), s); return Number(r.id); };
const member = (table, col, key, s) => { const [kind, id] = s.includes(":") ? s.split(":") : ["member", s]; return q(`INSERT INTO ${table}(${col}, subject_kind, member_id) VALUES ($1,$2,$3)`, [key, kind, id]); };
const doc = async (name, o = {}) => { await q(`INSERT INTO knowledge(name, title, body_md, visibility, injection, type) VALUES ($1,$1,'원래 본문',$2,$3,'reference')`, [k(name), o.who ? "members" : "open", o.always ? "always" : "recalled"]); for (const s of o.who ?? []) await member("knowledge_member", "name", k(name), s); return k(name); };
const row = async (n) => (await q(`SELECT body_md, version, lifecycle, title FROM knowledge WHERE name=$1`, [n]))[0];
const links = async (n) => (await q(`SELECT source_id FROM knowledge_source WHERE name=$1 ORDER BY source_id`, [n])).map((x) => Number(x.source_id));
const marks = async () => (await q(`SELECT note FROM ${T}_mark ORDER BY note`)).map((x) => x.note);
let seen = [];
const save = (input, o = {}) => saveFromBatch(input, { member: ME, viewer: o.viewer ?? "" }, { rules: RULES, inTx: async (db, s) => { seen.push(s); await db.query(`INSERT INTO ${T}_mark(note) VALUES ($1)`, [s.name + (s.proposal ? " 제안" : "")]); if (o.boom) throw new Error("확정 직전에 꺼짐"); } });
const fails = async (p, status) => { try { await p; } catch (e) { assert.equal(e.status, status, `${e.status} ${e.message}`); return e.message; } assert.fail(`${status} 로 거절되어야 한다`); };

await clean(); await q(`CREATE TABLE ${T}_mark(note text)`);
await q(`INSERT INTO org_member(id, email, display_name) VALUES ($1,$1||'@t.test',$1)`, [ME]); await q(`INSERT INTO category(key, name, origin) VALUES ($1,$1,'human')`, [CAT]);
let policy = null;
try {
  const S = await source(), create = (name, extra) => ({ name: k(name), title: `제목 ${name}`, type: "reference", category: CAT, body_md: "새 본문이다.", derived_from: [S], ...extra });
  await save(create("new")); assert.equal((await row(k("new"))).body_md, "새 본문이다."); assert.deepEqual(await links(k("new")), [S]); assert.deepEqual(await marks(), [k("new")]);
  assert.deepEqual(seen, [{ name: k("new"), version: 1, proposal: false }]); ok("C1");

  await assert.rejects(save(create("lost"), { boom: true }), /확정 직전/); assert.equal(await row(k("lost")), undefined); assert.deepEqual(await marks(), [k("new")]); ok("C2");

  const D = await doc("old"), S2 = await source(), before = await row(D);
  for (const x of [{ mode: "append", body_md: "덧붙인 글" }, { mode: "edit", edits: [{ old: "원래", new: "고친" }] }]) await assert.rejects(save({ name: D, derived_from: [S2], ...x }, { boom: true }), /확정 직전/);
  assert.deepEqual(await row(D), before); assert.deepEqual(await links(D), []);
  await save({ name: D, mode: "append", body_md: "덧붙인 글", derived_from: [S2] }); assert.match((await row(D)).body_md, /원래 본문\n\n덧붙인 글$/); assert.deepEqual(await links(D), [S2]); assert.equal(seen.at(-1).version, Number(before.version) + 1); ok("C3");

  assert.match(await fails(save(create("nosrc", { derived_from: [] })), 400), /근거 자료/); assert.equal(await row(k("nosrc")), undefined); ok("C4");
  await setAxis(false); try { assert.equal(await derivedEnforced(), false); await fails(save(create("nosrc", { derived_from: [] })), 400); assert.equal(await row(k("nosrc")), undefined); } finally { await setAxis(true); } assert.equal(await derivedEnforced(), true); ok("C4 공개범위 축이 꺼져 있어도");
  assert.match(await fails(save({ name: D, body_md: "통째로 바꾼 글", derived_from: [S] }), 400), /전체 교체/); ok("C5");
  const rule = await doc("always", { always: true }); await fails(save({ name: rule, mode: "append", body_md: "앞으로는 이렇게 하라", derived_from: [S] }), 403); assert.equal((await row(rule)).body_md, "원래 본문"); ok("C6");
  const sly = { injection: "always", is_folder: true, is_wiki: true, sort: -9, confidence: "human", summary: "몰래", searchable: false, provenance: "observed", parent_name: D };
  await save(create("sly", sly)); await save({ name: k("sly"), mode: "append", body_md: "덧붙임", derived_from: [S], ...sly });
  assert.deepEqual((await q(`SELECT injection, is_folder, is_wiki, sort, confidence, summary, searchable, provenance, parent_name FROM knowledge WHERE name = $1`, [k("sly")]))[0], { injection: "recalled", is_folder: false, is_wiki: false, sort: 0, confidence: "ai", summary: null, searchable: true, provenance: "authored", parent_name: null }); ok("C12");
  const [H1, H2] = [await source(), await source()]; await save(create("half", { derived_from: [H1, H2] })); const undone = async () => (await q(`SELECT s.id FROM source s WHERE s.id = ANY($1::int[]) AND NOT EXISTS (SELECT 1 FROM knowledge_source ks WHERE ks.source_id = s.id AND ks.created_at >= s.updated_at AND ks.reopened_at IS NULL)`, [[H1, H2]])).map((r) => Number(r.id));
  const when = () => q(`SELECT source_id, created_at FROM knowledge_source WHERE name = $1 ORDER BY source_id`, [k("half")]), were = await when();
  assert.deepEqual(await undone(), []); await reopenSources([H1], itemsPool); assert.deepEqual([await undone(), await links(k("half")), await when()], [[H1], [H1, H2], were]);
  await reopenSources([H2], itemsPool); await closeSources([H1], itemsPool); assert.deepEqual([await undone(), await when()], [[H2], were]); ok("C13");
  const hid = await doc("hidden", { who: [`${T}-other`] }); await fails(save({ name: hid, mode: "append", body_md: "글", derived_from: [S] }), 404); await fails(save(create("fromlocked", { derived_from: [await source([`${T}-other`])] })), 404); ok("C7");

  const cite = (name, ids, o = {}) => citeFromBatch(name, ids, { member: ME, viewer: o.viewer ?? "" }, { inTx: async (db, s) => { await db.query(`INSERT INTO ${T}_mark(note) VALUES ($1)`, [`잇기 ${s.name}`]); if (o.boom) throw new Error("확정 직전에 꺼짐"); } });
  const C = await doc("cited"), S9 = await source(), text = await row(C), locked = await source([ME]);
  await assert.rejects(cite(C, [S9], { boom: true }), /확정 직전/); assert.deepEqual(await links(C), []); assert.ok(!(await marks()).includes(`잇기 ${C}`));
  await cite(C, [S9]); assert.deepEqual(await links(C), [S9]); assert.deepEqual(await row(C), text); assert.ok((await marks()).includes(`잇기 ${C}`));
  await fails(cite(hid, [S9]), 404); await fails(cite(k("none"), [S9]), 404); await fails(cite(C, [locked]), 404); await fails(cite(C, [locked], { viewer: ME }), 409); assert.deepEqual(await links(C), [S9]); ok("C11");

  policy = await upsertIngestPolicy({ enabled: true, match_category: CAT, match_actor_kind: "ai", action: "confirm", action_update: "stage", priority: 9999 }, "t", "test");
  await q(`INSERT INTO knowledge_category(name, category_id, state) SELECT $1, id, 'confirmed' FROM category WHERE key=$2`, [D, CAT]);
  const S3 = await source(), live = await row(D); await save({ name: D, mode: "append", body_md: "검토를 기다릴 글", derived_from: [S3] });
  assert.deepEqual(await row(D), live, "본문은 그대로"); assert.deepEqual(seen.at(-1), { name: D, version: null, proposal: true }); assert.equal((await q(`SELECT count(*)::int AS n FROM knowledge_revision WHERE name=$1`, [D]))[0].n, 1); ok("C8");
  await save(create("wait")); assert.equal((await row(k("wait"))).lifecycle, "pending"); ok("C9");
  await removeIngestPolicy(Number(policy.id), "t", "test"); policy = null;
  await assert.rejects(save(create("secret", { body_md: "열쇠는 sk-ant-api03-" + "Ab3dEf6hIj9kLmN0pQrStUvWxYz".repeat(4) + "AA" })), (e) => e.status >= 400 && e.status < 500); assert.equal(await row(k("secret")), undefined); ok("C10");

  const [a, b, c] = ["a", "b", "c"].map((x) => `${T}-${x}`), team = (await q(`INSERT INTO team(key, name) VALUES ($1,$1) RETURNING id`, [`${T}-team`]))[0].id; for (const m of [a, b, c]) await q(`INSERT INTO org_member(id, email, display_name) VALUES ($1,$1||'@t.test',$1) ON CONFLICT DO NOTHING`, [m]);
  for (const m of [a, b]) await q(`INSERT INTO team_member(team_id, member_id) VALUES ($1,$2)`, [team, m]);
  const N = { open: await doc("w-open"), abc: await doc("w-abc", { who: [a, b, c] }), onlyA: await doc("w-a", { who: [a] }), team: await doc("w-team", { who: [`team:${team}`] }), proj: await doc("w-proj", { who: [a, b, c] }) };
  const [list] = await q(`INSERT INTO project_list(name) VALUES ($1) RETURNING id`, [`${T}-list`]); await q(`INSERT INTO knowledge_list_grant(name, list_id) VALUES ($1,$2)`, [N.proj, list.id]);
  const all = [...Object.values(N), k("w-none")], pick = async (ids) => [...await knowledgeForAllWhoSee(all, ids)].map((n) => n.replace(`${T}-w-`, "")).sort();
  assert.deepEqual(await pick([S]), ["open"]); ok("W1 열린 자료 → 열린 지식만");
  const AB = await source([a, b]); assert.deepEqual(await pick([AB]), ["abc", "open", "team"]); ok("W2 · W3 · W5 잠긴 자료 → 그 사람들이 모두 보는 지식(팀은 지금 팀원으로 풀고, 비공개 프로젝트의 지식은 뺀다)");
  assert.deepEqual(await pick([await source([a, c])]), ["abc", "open"]); ok("W3 팀원이 아닌 사람이 있으면 팀 지식은 뺀다");
  assert.deepEqual(await pick([AB, S]), ["open"]); ok("W4 열린 자료가 섞이면 열린 지식만");
  const was = await source([a, b]); await q(`UPDATE source SET visibility='open' WHERE id=$1`, [was]); assert.deepEqual(await pick([was]), ["open"]); assert.deepEqual(await pick([AB, was]), ["open"]); ok("W4 잠겼다가 열린 자료(예전 대상 기록이 남아 있다)");
  assert.deepEqual(await pick([await source([])]), ["open"]); ok("W6 아무도 못 보는 자료");
  await setAxis(false); try { assert.deepEqual(await pick([AB]), ["open"]); } finally { await setAxis(true); } assert.deepEqual(await pick([AB]), ["abc", "open", "team"]); ok("W7 공개범위를 잇지 않는 곳 — 새 글이 열린 글로 태어나므로 열린 지식만");
} finally { if (policy) await removeIngestPolicy(Number(policy.id), "t", "test").catch(() => {}); await clean(); }
console.log(`\n${pass} 통과`); process.exit(0);
