// 증류하는 AI 가 자료를 읽는 자리마다 시각과 멘션이 풀려 있나(#5244 · #6777) — **실제 Postgres 필요**(기본 유닛 체인 밖).
//  실행: npm run build && ITEMS_DATABASE_URL=…(슈퍼유저) node src/org/distill/distill-reading.pg-test.mjs
//
//  왜: 지시문의 시각이 시간대 표시 없이 나가 AI 가 UTC 를 현지 시각으로 읽었고(새벽 메시지의 날짜가 하루 밀렸다), 멘션은 <@U…> 그대로라 AI 가 사람을 짐작했다.
//  서버는 UTC, 워크스페이스는 뉴욕으로 둔다. 시간대를 넘기지 않은 자리가 있으면 기본값(서울)이나 서버 시간대가 찍혀 드러난다.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import http from "node:http";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_distill_reading";   // 자기 DB 를 쓴다 — 배치는 워크스페이스 전체를 보고 정해진다
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE });
await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const boot = new pg.Client({ connectionString: dsnFor(DB) });
await boot.connect();
await boot.query("CREATE EXTENSION IF NOT EXISTS vector");
await boot.end();
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "LIVELY_CONTEXT_RUNNER_MEMBER"]) delete process.env[k];
process.env.LIVELY_CENTRAL_TASK_CAP = "0";    // 이 기계에서 진짜 판을 띄우지 않는다

//  가벼운 증류가 부르는 가짜 모델 — 받은 지시문을 적어 두고, 1단계는 자료 1번을 쓰라고, 2단계는 쓸 것이 없다고 답한다.
const asked = [];
const model = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const { messages, model: name } = JSON.parse(raw), prompt = String(messages[0].content);
    asked.push(prompt);
    const answer = prompt.includes("[1단계 절차")
      ? { units: [{ source_ids: [1], verdict: "write", confident: true, update_target: "", queries: [], reason: "근거" }] }
      : { items: [{ action: "skip", target_name: "", name: "", title: "", type: "", category: "", lifecycle: "", body_md: "", edits: [], derived_from: [1], reason: "없음" }] };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: name, stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify(answer) }] }));
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
process.env.LIVELY_ANTHROPIC_BASE_URL = `http://127.0.0.1:${model.address().port}`;

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { cronCapabilities } = await import(`${D}/capabilities/cron.js`);
const { sourceCapabilities } = await import(`${D}/capabilities/source.js`);
const { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
const { loadBuiltinServers } = await import(`${D}/apps/builtin-servers.js`);
const tools = [...cronCapabilities, ...sourceCapabilities, ...(await loadBuiltinServers()).flatMap(({ server }) => server.tools ?? [])];
const sql = (text, values = []) => itemsPool.query(text, values).then((r) => r.rows);
const OWNER = "t-owner", USER = { userId: OWNER, scopes: ["admin"] }, CTX = { source: "web", actor: OWNER, viewer: null };
const call = async (name, input) => JSON.parse(JSON.stringify(await tools.find((c) => c.name === name).handler(input, USER, CTX)));
const headOf = (prompt, id) => prompt.split("\n").find((l) => l.startsWith(`--- id=${id} `)) ?? "";

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.error(`✗  ${name}\n   ${String(e?.message ?? e).split("\n").slice(0, 6).join("\n   ")}`); } };

try {
  await sql(`INSERT INTO org_member(id, display_name, kind) VALUES($1,$1,'human') ON CONFLICT DO NOTHING`, [OWNER]);
  await sql(`UPDATE org_profile SET timezone='America/New_York' WHERE id=1`);
  /** 자료 하나. by = [작성자 번호, 이름]. at = 일어난 시각, touched = 고친 시각(생략하면 같다). */
  const put = (id, { at, touched = at, system = "slack", title = `자료 ${id}`, body = "본문", channel = "회의", by = [], parent = null }) => sql(
    `INSERT INTO source(id, kind, title, body_md, provenance, external_system, external_instance, external_id, parent_external_id, fields, occurred_at, updated_at, visibility)
     VALUES($1,$2,$3,$4,'observed',$2,'T1',$5,$6,$7::jsonb,$8,$9,'open')`,
    [id, system, title, body, `x:${id}`, parent, JSON.stringify({ container_name: channel, ts: `${id}.0`, author_external_id: by[0], author_name: by[1] }), at, touched]);
  const EVENING = "2026-01-07T03:30:00Z";   // 뉴욕 1월 6일 화요일 22:30 — UTC 와 날짜가 다르고, 요일의 T 가 지워지던 날이다
  await put(1, { at: EVENING, by: ["U0MINJI", "민지"], title: "<@U0JUNHO> 배포 확인", body: "<@U0JUNHO> 배포 확인 부탁해요. <@U0GHOST> 님과 <@U0LABEL|두리> 님, <@U0BLANK> 님도요. <https://a.b|문서> &lt;그대로&gt;" });
  await put(2, { at: "2026-01-08T14:05:00Z", by: ["U0JUNHO", "준호(옛 이름)"], parent: "x:1", title: "네" });
  await put(3, { at: "2026-01-08T15:05:00Z", by: ["U0JUNHO", "준호"], title: null });
  await put(4, { at: EVENING, by: ["U0BLANK", ""], channel: "맡은 레인 없음", title: "<@U0JUNHO> 이쪽도요" });   // 이 배치는 제목만 싣고 본문은 source_get 으로 읽게 한다
  await put(5, { at: null, touched: EVENING, system: "linear", channel: "맡은 레인 없음", title: "<@U0JUNHO> 는 슬랙 글이 아니면 그대로 둔다" });
  const stored = () => sql(`SELECT id, title, body_md, occurred_at, updated_at FROM source ORDER BY id`);
  const before = await stored();
  await sql(`INSERT INTO org_distiller(key, label, enabled, include_channels, batch_size, batch_max_msgs) VALUES('talk','회의',true,'{회의}',10,50)`);
  await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES('d','d','distill_sources_headless','{"harness":"claude"}'::jsonb,600,true,$1)`, [OWNER]);

  const NIGHT = / · 2026-01-06 22:30 \(America\/New_York\) · /;
  const NAMED = "@준호 배포 확인 부탁해요. @멘션된 사람(이름 모름 · U0GHOST) 님과 @두리 님, @멘션된 사람(이름 모름 · U0BLANK) 님도요. <https://a.b|문서> &lt;그대로&gt;";
  const { prompt: seen } = await call("org_distill_duty_preview", { key: "talk" });
  await t("미리보기: 시각은 워크스페이스 시간대로 분까지, 시간대와 함께. 멘션은 이름으로", () => {
    assert.match(headOf(seen, 1), NIGHT);
    assert.ok(seen.includes(NAMED), headOf(seen, 1));
  });

  const ran = await call("cron_run_now", { id: "d" });
  const prompts = (await sql(`SELECT prompt FROM org_task ORDER BY id`)).map((r) => r.prompt);
  const lane = prompts.find((p) => headOf(p, 1)) ?? "", stranded = prompts.find((p) => headOf(p, 4)) ?? "";
  await t("배치가 둘 나갔다 — 레인 몫과 맡은 레인이 없는 몫", () => assert.equal(prompts.length, 2, JSON.stringify(ran).slice(0, 400)));
  await t("레인 배치의 시각", () => {
    assert.match(headOf(lane, 1), NIGHT);
    assert.match(headOf(lane, 2), / · 2026-01-08 09:05 \(America\/New_York\) · /);
  });
  await t("맡은 레인이 없는 배치의 시각 — 일어난 시각이 없는 자료는 고친 시각", () => { for (const id of [4, 5]) assert.match(headOf(stranded, id), NIGHT); });
  await t("멘션: 이름을 바꾼 사람은 마지막 이름, 이름을 모르는 사람은 모른다고. 나머지 글자와 슬랙이 아닌 글은 그대로", () => {
    assert.match(headOf(lane, 1), /^--- id=1 · @준호 배포 확인 · /);
    assert.ok(lane.includes(NAMED), headOf(lane, 1));
    assert.match(headOf(lane, 3), /^--- id=3 · 2026-01-08 10:05 /, "제목이 없는 글에 제목이 생기지 않는다");
    assert.match(headOf(stranded, 4), / · @준호 이쪽도요 · /);
    assert.match(headOf(stranded, 5), / · <@U0JUNHO> 는 슬랙 글이 아니면 그대로 둔다 · /);
  });

  await setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-ant-parity-test" }, OWNER);
  const { id: trial } = await call("org_distill_trial_start", { source_ids: [1] });
  for (let i = 0; i < 200 && (await call("org_distill_trial_get", { id: trial })).status !== "done"; i++) await new Promise((r) => setTimeout(r, 50));
  await t("가벼운 증류: 자료 번호로 돌려도 두 단계 모두 같다", () => {
    assert.deepEqual(["[1단계 절차", "[2단계 절차"].filter((s) => !asked.some((p) => p.includes(s))), [], "돌지 않은 단계");
    for (const p of asked) { assert.match(headOf(p, 1), NIGHT); assert.ok(p.includes(NAMED), headOf(p, 1)); }
  });

  await t("source_get: 자료와 그 스레드에 현지 시각이 있고, 불린 사람의 이름표가 있다. 원문과 UTC 시각은 그대로다", async () => {
    const { source } = await call("source_get", { id: 1 });
    assert.equal(source.occurred_at, "2026-01-07T03:30:00.000Z");
    assert.equal(source.occurred_at_local, "2026-01-06 22:30 (America/New_York)");
    assert.deepEqual([source.parent, source.replies.map((r) => r.occurred_at_local)], [null, ["2026-01-08 09:05 (America/New_York)"]]);
    assert.equal(source.body_md, before[0].body_md);
    assert.deepEqual(source.mentions, { U0JUNHO: "준호", U0GHOST: null, U0LABEL: "두리", U0BLANK: null });
  });
  await t("source_get: 답글을 열면 부모 글의 시각과, 부모 글이 부른 사람도 푼다", async () => {
    const { source } = await call("source_get", { id: 2 });
    assert.equal(source.parent.occurred_at_local, "2026-01-06 22:30 (America/New_York)");
    assert.deepEqual([source.replies, source.mentions], [[], { U0JUNHO: "준호" }]);
  });
  await t("source_get: 부른 사람이 없거나 슬랙 글이 아니면 이름표가 없고, 일어난 시각이 없으면 현지 시각도 없다", async () => {
    for (const id of [3, 5]) assert.ok(!("mentions" in (await call("source_get", { id })).source), `자료 ${id}`);
    assert.equal((await call("source_get", { id: 5 })).source.occurred_at_local, null);
  });
  await t("source_undistilled: 목록에도 현지 시각이 있다", async () => {
    const { entries } = await call("source_undistilled", {});
    assert.deepEqual(entries.map((e) => [Number(e.id), e.occurred_at_local]).sort(([a], [b]) => a - b), [
      [1, "2026-01-06 22:30 (America/New_York)"], [2, "2026-01-08 09:05 (America/New_York)"], [3, "2026-01-08 10:05 (America/New_York)"],
      [4, "2026-01-06 22:30 (America/New_York)"], [5, null],
    ]);
  });
  await t("저장된 자료는 글자 하나 바뀌지 않았다", async () => assert.deepEqual(await stored(), before));
} finally {
  model.close();
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${fail ? "✗" : "✓"} 증류가 자료를 읽는 자리 — 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
