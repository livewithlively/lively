// AI 크레딧 장부(#6493) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖, CI pg 잡이 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/v6/recall-v2-ai-credit.pg-test.mjs
//
// 왜 이 계층인가: 약속이 SQL 에 있다 — 회수 기록 한 줄의 ai_credits 가 남는가, 계정 서버로 가는 합계가 **KST 날짜**로 묶이는가
//  (UTC 로 묶으면 오전 9시 전 회상이 전날로 간다), 8일 창의 경계, 칸이 아직 없는 DB 에서 회상이 깨지지 않는가.
//
//  사양 · 엣지 표:
//   A1 크레딧을 쓴 회상은 ai_credits=1 로 닫힌다 · 쓰지 않은 회상은 칸이 비어 있다(0 을 적지 않는다)
//   A2 합계는 KST 날짜로 묶인다 — KST 자정 1초 뒤는 오늘, 1초 앞은 어제
//   A3 창은 오늘 포함 8일 — 7일 전 KST 자정 1초 뒤는 들고, 1초 앞은 빠진다 · 크레딧 없는 줄은 날을 만들지 않는다
//   A4 칸이 없는 DB — 크레딧을 쓴 회상도 기록은 닫히고(크레딧만 빠짐) 합계는 빈 목록이다
//   A5 회상 흐름(뒤의 일) — 우리 키로 Haiku 가 고르면 1 · 보고가 한 번 걸린다 / 워크스페이스 키면 비고 보고 없음 /
//      그림자는 우리 키여도 비고 보고 없음 / 우리 키로 결정모델이 고르면 1 / 읽는 모델 실패면 비고 보고 없음
import pg from "pg";
import http from "node:http";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_aicredit_6493";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector");
await dbc.end();
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER"]) delete process.env[k];
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";

// ── 가짜 Anthropic(Haiku) · 가짜 OpenRouter(결정모델) — 후보 «가» 만 높게 준다. llmFail 이면 500. ──
let llmFail = false;
const anth = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => { body += c; });
  req.on("end", () => {
    if (llmFail) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { type: "api_error", message: "boom" } })); return; }
    const prompt = String(JSON.parse(body || "{}").messages?.[0]?.content ?? "");
    const scores = [...prompt.matchAll(/--- i: (\d+)\n([^\n]*)/g)].map((m) => ({ i: Number(m[1]), p: m[2] === "가" ? 90 : 5 }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(scores) }], usage: { input_tokens: 10, output_tokens: 5 }, model: "claude-haiku-5-5", stop_reason: "end_turn" }));
  });
});
await new Promise((r) => anth.listen(0, "127.0.0.1", r));
process.env.LIVELY_ANTHROPIC_BASE_URL = `http://127.0.0.1:${anth.address().port}`;
const orsrv = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const j = JSON.parse(body || "{}");
    const titles = {};
    for (const m of String(j.state ?? "").matchAll(/^\[(\d+)\] ([^\n]*)$/gm)) titles[m[1]] = m[2];
    const answers = Object.fromEntries(Object.keys(j.questions ?? {}).map((n) => [n, { type: "noul", noul: titles[/^c(\d+)_/.exec(n)?.[1]] === "가" ? 0.95 : 0.02 }]));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ answers, usage: { input_tokens: 100, output_tokens: 0, cost: 0.0005 } }));
  });
});
await new Promise((r) => orsrv.listen(0, "127.0.0.1", r));
process.env.LIVELY_OPENROUTER_BASE_URL = `http://127.0.0.1:${orsrv.address().port}/api`;

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const store = await import(`${D}/v6/recall-v2-store.js`);
const v2 = await import(`${D}/v6/recall-v2.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;

/** 회상 한 줄을 열고 닫는다 — ts 를 그 시각으로 옮긴다. */
async function recall(tsIso, credits) {
  const id = await store.openRecallAttempt({ member: "amy", session: null, mode: "on" });
  await store.finishRecallAttempt(id, { status: "done", picked: ["k"], readerStatus: "ok", usage: { key: credits ? "platform" : "workspace" }, aiCredits: credits });
  await q(`UPDATE knowledge_recall_log SET ts=$2::timestamptz WHERE id=$1`, [id, tsIso]);
  return id;
}

try {
  //  지금의 KST 자정(오늘 0시 KST)을 DB 시계로 — 시험이 언제 돌든 같은 경계를 잰다.
  const [{ mid, today, yday, d7 }] = await q(`
    SELECT ((now() AT TIME ZONE 'Asia/Seoul')::date::timestamp AT TIME ZONE 'Asia/Seoul') AS mid,
           to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS today,
           to_char((now() AT TIME ZONE 'Asia/Seoul')::date - 1, 'YYYY-MM-DD') AS yday,
           to_char((now() AT TIME ZONE 'Asia/Seoul')::date - 7, 'YYYY-MM-DD') AS d7`);
  const at = (ms) => new Date(new Date(mid).getTime() + ms).toISOString();
  const DAY = 86_400_000;

  // ── A1 ──
  const charged = await recall(at(1000), 1);
  const free = await recall(at(2000), 0);
  const [c1] = await q(`SELECT status, ai_credits FROM knowledge_recall_log WHERE id=$1`, [charged]);
  const [c0] = await q(`SELECT status, ai_credits FROM knowledge_recall_log WHERE id=$1`, [free]);
  chk("A1 크레딧을 쓴 회상은 ai_credits=1 · 쓰지 않은 회상은 비어 있다", c1.status === "done" && c1.ai_credits === 1 && c0.status === "done" && c0.ai_credits === null, JSON.stringify([c1, c0]));

  // ── A2 ── KST 자정 1초 앞(어제) 둘 · 1초 뒤(오늘)는 위의 1건과 더해 2
  await recall(at(-1000), 1);
  await recall(at(-60_000), 1);
  await recall(at(3000), 1);
  // ── A3 ── 7일 전 KST 자정 1초 뒤(듦) · 1초 앞(빠짐)
  await recall(at(-7 * DAY + 1000), 1);
  await recall(at(-7 * DAY - 1000), 1);
  const days = await store.aiCreditDays(8);
  const by = Object.fromEntries(days.map((d) => [d.date, d.credits]));
  chk("A2 KST 날짜로 묶는다 — 자정 뒤는 오늘(2), 앞은 어제(2)", by[today] === 2 && by[yday] === 2, JSON.stringify(days));
  chk("A3 창은 오늘 포함 8일 — 7일 전 자정 뒤는 들고(1) 앞은 빠진다", by[d7] === 1 && days.length === 3 && days.every((d) => d.date >= d7), JSON.stringify(days));
  chk("A3 날짜 순 · 숫자", days.map((d) => d.date).join() === [d7, yday, today].join() && days.every((d) => typeof d.credits === "number"), JSON.stringify(days));

  // ── A4 ──
  await q(`ALTER TABLE knowledge_recall_log RENAME COLUMN ai_credits TO ai_credits_hidden`);
  let thrown = null, closed = null, sums = null;
  try {
    const id = await store.openRecallAttempt({ member: "amy", session: null, mode: "on" });
    await store.finishRecallAttempt(id, { status: "done", picked: ["k"], readerStatus: "ok", usage: { key: "platform" }, aiCredits: 1 });
    closed = (await q(`SELECT status, picked FROM knowledge_recall_log WHERE id=$1`, [id]))[0];
    sums = await store.aiCreditDays(8);
  } catch (e) { thrown = e; }
  finally { await q(`ALTER TABLE knowledge_recall_log RENAME COLUMN ai_credits_hidden TO ai_credits`); }
  chk("A4 칸이 없는 DB — 회상 기록은 닫히고 합계는 빈 목록", thrown === null && closed?.status === "done" && closed.picked?.[0] === "k" && Array.isArray(sums) && sums.length === 0,
    String(thrown?.message ?? JSON.stringify([closed, sums])));

  // ── A5 회상 흐름 — 첫 단계는 만들어 준다(후보 둘). 읽는 모델의 자격 출처만 바꿔 가며 돌린다. ──
  const cand = (name, title) => ({ name, score: 1, vec: 0.5, bm25: null, chunk_id: null, title, summary: null, line: null, section: "", body: title });
  const s1 = () => Promise.resolve({ cands: [cand("k-ga", "가"), cand("k-na", "나")], pieces: 0, note: null });
  const cfg = (reader) => ({ mode: "on", reader, immediate_gap: 0.025, compare_rate: 0, judge_rate: 0 });
  const readerDeps = (source) => ({
    apiKey: async () => ({ key: "sk-test", source }), apiWorkspaceId: async () => null, memberToken: async () => null, claudeBin: () => null,
    decisionKey: async () => ({ key: "or-test", source }),
  });
  async function flow(o) {
    let notes = 0;
    const deps = { embed: async () => null, reader: async () => readerDeps(o.source), aiNote: () => { notes++; } };
    const id = await store.openRecallAttempt({ member: "amy", session: null, mode: o.mode });
    await v2.runRecallV2(id, { text: "질문", ctx: "", member: "amy", session: null, mode: o.mode, viewer: null, cfg: cfg(o.reader) }, deps, s1(), Date.now());
    const [row] = await q(`SELECT status, reader_status, picked, ai_credits, reader_usage->>'key' AS key FROM knowledge_recall_log WHERE id=$1`, [id]);
    return { row, notes };
  }
  const h1 = await flow({ source: "platform", mode: "on", reader: "api_key" });
  chk("A5 우리 키 · Haiku 가 고름 → 1 · 보고 한 번", h1.row.reader_status === "ok" && h1.row.picked?.[0] === "k-ga" && h1.row.ai_credits === 1 && h1.row.key === "platform" && h1.notes === 1, JSON.stringify(h1));
  const h2 = await flow({ source: "workspace", mode: "on", reader: "api_key" });
  chk("A5 워크스페이스 키 → 비고 보고 없음", h2.row.reader_status === "ok" && h2.row.ai_credits === null && h2.notes === 0, JSON.stringify(h2));
  const h3 = await flow({ source: "platform", mode: "shadow", reader: "api_key" });
  chk("A5 그림자 · 우리 키 → 비고 보고 없음", h3.row.reader_status === "ok" && h3.row.ai_credits === null && h3.notes === 0, JSON.stringify(h3));
  const h4 = await flow({ source: "platform", mode: "on", reader: "decision" });
  chk("A5 우리 키 · 결정모델이 고름 → 1 · 보고 한 번", h4.row.reader_status === "ok" && h4.row.picked?.[0] === "k-ga" && h4.row.ai_credits === 1 && h4.notes === 1, JSON.stringify(h4));
  llmFail = true;
  const h5 = await flow({ source: "platform", mode: "on", reader: "api_key" });
  llmFail = false;
  chk("A5 읽는 모델 실패 → 첫 단계 상위로 넣고 비고 보고 없음", h5.row.reader_status === "failed" && h5.row.ai_credits === null && h5.notes === 0, JSON.stringify(h5));
} catch (e) {
  fail++; console.error("FAIL (예외)", e?.stack || e);
} finally {
  await itemsPool.end().catch(() => {});
  anth.close(); orsrv.close();
  const su2 = new pg.Client({ connectionString: BASE }); await su2.connect();
  await su2.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su2.end(); await su.end();
}
console.log(`ai-credit pg tests: ${pass} passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
