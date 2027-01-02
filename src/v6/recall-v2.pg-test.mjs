// 자동 소환 v2(#6183) PG 통합 테스트 — **실제 Postgres(pgvector) 필요**(기본 npm test 체인 밖, CI pg 잡이 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/v6/recall-v2.pg-test.mjs
//
// 왜 이 계층인가: 약속이 SQL 이 어떤 문서를 후보로 내놓고 누구에게 넘기느냐다 — 요청 조각 · BM25 · 공개범위 · 수명 · 한 번만 전달이 문장에 묶여 있다.
//  벡터는 가짜 임베딩 서버가, 읽는 모델은 가짜 Anthropic 서버(LIVELY_ANTHROPIC_BASE_URL)와 가짜 claude 실행 파일이 정한다.
//
//  사양 · 엣지 표:
//   V1  첫 단계 — 요청 조각으로만 맞는 문서가 벡터 점수 1 로 위에 온다(원문 질의로는 멀다)
//   V2  첫 단계 — 요청의 드문 낱말로만 맞는 문서가 BM25 로 위에 온다
//   V3  첫 단계 — 숨은 문서는 남에게 안 나온다(가장 가까워도) · 특권 신원에게는 나온다
//   V4  첫 단계 — 보관 · 검색 제외 문서는 안 나온다
//   V5  첫 단계 — 후보는 15건까지
//   V6  첫 단계 — 조각 색인을 못 쓰면(기준선을 잰 모델이 아님) 서지 않는다 · 임베딩이 꺼지면 서지 않는다
//   V7  뒤의 일 — 읽는 모델 없음(none) → 첫 단계 상위 2건 · 기록에 후보 · 점수 · 길이 남고 요청 글은 안 남는다
//   V8  뒤의 일 — API 키로 읽는 모델 → 65점 이상만 고른다 · 점수 · 사용량 · 지연이 남는다 · 모델은 Haiku 5.5
//   V9  뒤의 일 — 읽는 모델 실패(500) → 첫 단계 상위 2건 · 실패로 남는다
//   V10 뒤의 일 — 키가 없으면 요청한 본인 구독(가짜 claude)으로 읽는다 · 그 사람의 토큰이 실린다
//   V11 전달 — 남의 줄은 gone · 진행 중은 pending · on 은 한 번만 넘기고 절의 자리를 싣는다 · shadow 는 넘기지 않는다
//   V12 전달 — 고른 뒤 잠긴 지식은 빠진다
//   V13 입구 — off 는 지금 소환 · shadow 는 지금 소환 + 기록 · on+defer 는 pending · on 인데 defer 없으면 지금 소환 + 기록 · 앱 토큰은 v2 를 안 탄다
//   V14 설정 — 관리자가 바꾸면 곧바로 따른다 · 잘못된 값 400 · 앱 자격 403 · 값이 DB 에 남는다 · 즉시 넣기 통계 · 문턱 곡선
//   V13+ 즉시 넣기 문턱 설정 — 범위 밖 400 · 바꾸면 곧바로 먹는다(문턱 0 이면 고른 요청도 즉시)
//   V15 기록 — 오래 진행 중인 줄은 실패로 읽는다 · 90일 지난 줄은 지운다 · 요약이 센다
//   V16 나중 전달 훅 — 시드는 꺼짐 · on 이 되면 켜지고(시드 전이면 시드 정의로 만든다) · shadow · off 로 가면 꺼진다 · 상태가 말한다
//   V17 그림자 · auto 는 구성원 구독을 안 쓴다(API 키가 없으면 읽는 모델 없이) · on · auto 는 본인 구독까지
//   V18 on 인데 전달 훅이 꺼졌거나 대상에서 빠지면 지금 소환 + 기록 · 상태가 경고한다
//   V2b 낱말 채널은 임베딩과 함께 뜬다(#6793)
//   V19 낱말 채널 실패는 벡터만으로 가되 stage1_note 에 남긴다
//   V20 뒤의 일이 어디서 던져도 줄은 failed 로 닫힌다
//   V13+ on 의 즉시 넣기 문턱 — 후보 점수가 고르면 즉시 0건 · 거른 것은 나중 전달로
//   V13+ on 의 견주기 — 같은 요청에 지금 소환이 넣었을 것을 v1_names 에 기록한다(넣지 않는다)
//   V21 두 단계 — on 은 첫 단계 상위 2건을 즉시 주고 기록한다 · 나중 전달은 그것을 뺀다 · 넣은 자리(tool · stop)를 남긴다 · 고르는 중이면 기다려 준다 · 첫 단계가 늦으면 즉시 넣을 것 없이 뒤에서 끝낸다
//   V22 결정모델(reader=decision · 가짜 OpenRouter) — 제때면 고른 것을 요청 시점에 · 늦으면 두 단계(다시 안 부른다) · 실패면 대체 읽는 모델 ·
//       그림자는 기록만 · auto 는 키를 안 읽는다 · 즉시 통계에서 요청 시점 줄을 뺀다 · 상태가 키를 말한다 · 키가 빠지면 예전처럼(spec-decision.md E19~E28)
import pg from "pg";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_recallv2_6183";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector");
await dbc.end();
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "LIVELY_RECALL_CLAUDE_BIN"]) delete process.env[k];

// ── 가짜 Anthropic — 후보 제목으로 점수를 정한다. 받은 요청을 남긴다. ──
const llm = [];
let llmFail = false;
const SCORE = { "메인 문서": 90, "조각 문서": 66, "낱말 문서": 64 };
const anth = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const j = JSON.parse(body || "{}");
    llm.push({ path: req.url, key: req.headers["x-api-key"], body: j });
    if (llmFail) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { type: "api_error", message: "boom" } })); return; }
    const prompt = String(j.messages?.[0]?.content ?? "");
    const scores = [...prompt.matchAll(/--- i: (\d+)\n([^\n]*)/g)].map((m) => ({ i: Number(m[1]), p: SCORE[m[2]] ?? 5 }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ content: [{ type: "text", text: "판단:\n" + JSON.stringify(scores) }], usage: { input_tokens: 1234, output_tokens: 56 }, model: j.model, stop_reason: "end_turn" }));
  });
});
await new Promise((r) => anth.listen(0, "127.0.0.1", r));
process.env.LIVELY_ANTHROPIC_BASE_URL = `http://127.0.0.1:${anth.address().port}`;

// ── 가짜 OpenRouter 결정모델(V22 · reader=decision) — 상태 글의 후보 제목으로 «예» 확률을 정한다. 받은 요청을 남긴다. ──
const orCalls = [];
let orMode = "ok";        // ok · fail(두 모델 다 500) · low(모두 낮음)
let orDelayMs = 0;
const OR_P = { "메인 문서": 0.9, "조각 문서": 0.7, "낱말 문서": 0.55 };
const orsrv = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => { body += c; });
  req.on("end", async () => {
    const j = JSON.parse(body || "{}");
    orCalls.push({ path: req.url, auth: req.headers.authorization, body: j });
    if (orDelayMs) await new Promise((r) => setTimeout(r, orDelayMs));
    if (orMode === "fail") { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "upstream down" } })); return; }
    const titles = {};
    for (const m of String(j.state ?? "").matchAll(/^\[(\d+)\] ([^\n]*)$/gm)) titles[m[1]] = m[2];
    const answers = Object.fromEntries(Object.keys(j.questions ?? {}).map((n) => [n, { type: "noul", noul: orMode === "low" ? 0.05 : (OR_P[titles[/^c(\d+)_/.exec(n)?.[1]]] ?? 0.05) }]));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ answers, usage: { input_tokens: 1000, output_tokens: 0, cost: 0.0005 }, model: j.model }));
  });
});
await new Promise((r) => orsrv.listen(0, "127.0.0.1", r));
process.env.LIVELY_OPENROUTER_BASE_URL = `http://127.0.0.1:${orsrv.address().port}/api`;
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const kst = await import(`${D}/v6/knowledge-store.js`);
const ls = await import(`${D}/v6/knowledge-lex-store.js`);
const cs = await import(`${D}/v6/knowledge-chunk-search.js`);
const { __resetQueryEmbedCache } = await import(`${D}/v6/search-util.js`);
const v2 = await import(`${D}/v6/recall-v2.js`);
const store = await import(`${D}/v6/recall-v2-store.js`);
const conf = await import(`${D}/v6/recall-v2-config.js`);
const { recallCapabilities } = await import(`${D}/capabilities/recall.js`);
const cap = (n) => recallCapabilities.find((c) => c.name === n);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const q = async (sql, params = []) => (await itemsPool.query(sql, params)).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 가짜 임베딩 서버 — 글 안의 첫 «질의<n>» 이 축을 정한다(없으면 먼 축 800). ──
const DIMS = Number((await q(`SELECT atttypmod AS d FROM pg_attribute WHERE attrelid='knowledge'::regclass AND attname='embedding_vector'`))[0]?.d) || 1024;
const basis = (i) => Array.from({ length: DIMS }, (_, j) => (j === i ? 1 : 0));
const lit = (v) => "[" + v.join(",") + "]";
const FAR = basis(900);
const embedded = [];
const emb = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const input = (JSON.parse(body || "{}").input ?? []).map(String);
    embedded.push(...input);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: basis(Number(/질의(\d+)/.exec(t)?.[1] ?? 800)) })) }));
  });
});
await new Promise((r) => emb.listen(0, "127.0.0.1", r));
await q(`INSERT INTO org_runtime_config(id) VALUES(1) ON CONFLICT DO NOTHING`);
const embCfg = (model) => JSON.stringify({ provider: "http", base_url: `http://127.0.0.1:${emb.address().port}`, model, dimensions: DIMS, send_dimensions: false, request_timeout_ms: 5000, batch_size: 8 });
await q(`UPDATE org_runtime_config SET embedding_config=$1::jsonb, embedding_backfill_paused=true WHERE id=1`, [embCfg("bge-m3")]);

const ctx0 = { actor: "pgt-v", source: "web" };
const HOME = "rv2home";
await q(`INSERT INTO category(key, name) VALUES($1,$1) ON CONFLICT DO NOTHING`, [HOME]);
const save = (name, title, body, extra = {}) => kst.upsertKnowledge({ name, title, body_md: body, type: "reference", category: HOME, ...extra }, ctx0);
const settled = async () => { await sleep(40); for (let i = 0; i < 100; i++) { const n = Number((await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND state='active'`))[0].n); if (!n) return; await sleep(20); } };
const sweep = async () => { await settled(); for (;;) { const r = await ls.sweepKnowledgeLex(); if (!r.indexed && !r.removed) break; } };
const fillAll = () => q(`UPDATE knowledge_chunk SET embedding_vector=$1::vector, embedding_model='bge-m3', embedding_updated_at=now() WHERE embedding_vector IS NULL`, [lit(FAR)]);
const chunkVec = (name, seq, v) => q(`UPDATE knowledge_chunk SET embedding_vector=$1::vector, embedding_model='bge-m3', embedding_updated_at=now() WHERE name=$2 AND seq=$3`, [lit(v), name, seq]);
const fresh = () => { cs.resetChunkIndex(); __resetQueryEmbedCache(); conf.resetRecallV2Config(); };
const untilDone = async (id) => { for (let i = 0; i < 200; i++) { const r = (await q(`SELECT status FROM knowledge_recall_log WHERE id=$1`, [id]))[0]; if (r && r.status !== "pending") return r.status; await sleep(25); } return "pending"; };

//  요청: 첫 문단(질의4 · 원문 질의의 축) + 둘째 문단(질의5 · 조각으로만) + 드문 낱말(BM25 로만).
const REQ = `질의4 ${"가".repeat(290)}\n\n질의5 ${"나".repeat(290)}\n희귀낱말다라 를 꼭 반영해 줘`;
const noReader = { embed: undefined, reader: async () => ({ apiKey: async () => null, apiWorkspaceId: async () => null, memberToken: async () => null, claudeBin: () => null }) };
const liveEmbedOnly = (readerDeps) => ({ embed: async (texts) => { const { activeEmbedding } = await import(`${D}/v6/search-util.js`); const a = await activeEmbedding(); return a ? a.provider.embed(texts) : null; }, reader: readerDeps });
const cfgOf = (mode, reader) => ({ mode, reader });
const AMY = "pgt-amy", BOB = "pgt-bob";

try {
  await save("v-main", "메인 문서", "# 첫 절\n메인 문서의 본문");
  await save("v-piece", "조각 문서", "# 조각 절\n조각으로만 찾히는 본문");
  await save("v-lex", "낱말 문서", "# 낱말 절\n희귀낱말다라 가 든 줄");
  await save("v-hid", "숨은 문서", "# 비밀 절\n숨겨 둔 내용");
  await save("v-arch", "보관 문서", "# 옛 절\n옛 내용");
  await save("v-unsearch", "검색 제외 문서", "# 제외 절\n제외 내용");
  for (let k = 0; k < 20; k++) { const t = String.fromCharCode(0xac00 + k * 600); await save(`v-far-${String.fromCharCode(97 + k)}`, `먼 문서 ${t}`, `# 절\n상관없는 본문 ${t}`); }   // 숫자 · 요청 낱말이 안 든 이름 · 글
  await sweep(); await fillAll();
  await chunkVec("v-main", 0, basis(4));
  await chunkVec("v-piece", 0, basis(5));
  await chunkVec("v-hid", 0, basis(4));
  await chunkVec("v-arch", 0, basis(4));
  await chunkVec("v-unsearch", 0, basis(4));
  await q(`UPDATE knowledge SET visibility='members' WHERE name='v-hid'`);
  await q(`UPDATE knowledge SET lifecycle='archived' WHERE name='v-arch'`);
  await q(`UPDATE knowledge SET searchable=false WHERE name='v-unsearch'`);
  fresh();

  // ── V1~V5 첫 단계 ──
  const s1 = await v2.recallStage1(REQ, "pgt-stranger");
  const at = (n) => s1?.cands.findIndex((c) => c.name === n);
  const c = (n) => s1?.cands.find((x) => x.name === n);
  chk("V1 조각으로만 맞는 문서 — 벡터 점수 1 · 위 셋 안", s1 && Math.abs(c("v-piece")?.vec - 1) < 1e-6 && at("v-piece") >= 0 && at("v-piece") < 3, JSON.stringify(s1?.cands.slice(0, 4)));
  chk("V1 요청 조각 수 · 임베딩에 원문 앞 1,000자 + 조각이 갔다", s1?.pieces === 3 && embedded.some((t) => t.startsWith("질의5")), JSON.stringify([s1?.pieces, embedded.length]));
  chk("V2 드문 낱말로만 맞는 문서 — BM25 점수 · 위 셋 안", c("v-lex")?.bm25 > 0 && at("v-lex") < 3, JSON.stringify(c("v-lex")));
  {
    //  #6793 — 낱말 채널은 임베딩을 기다리지 않는다. 임베딩이 «낱말 채널이 떴다» 를 기다리게 해, 차례로 돌면 3초 뒤 임베딩 없음(null)이 된다.
    let up; const started = new Promise((res) => { up = res; });
    const both = await v2.recallStage1(REQ, "pgt-stranger", {
      embed: async (texts) => (await Promise.race([started.then(() => true), sleep(3000).then(() => false)])) ? liveEmbedOnly(noReader.reader).embed(texts) : null,
      lex: async () => { up(); return new Map(); },
    });
    chk("V2b 낱말 채널은 임베딩과 함께 뜬다(차례로 기다리지 않는다)", both !== null && both.cands.length > 0, JSON.stringify(both && both.cands.length));
  }
  chk("V3 숨은 문서는 남에게 안 나온다", at("v-hid") === -1);
  const s1priv = await v2.recallStage1(REQ, null);
  chk("V3 특권 신원에게는 나온다", s1priv?.cands.some((x) => x.name === "v-hid"));
  chk("V4 보관 · 검색 제외 문서는 안 나온다", at("v-arch") === -1 && at("v-unsearch") === -1);
  chk("V5 후보는 15건 · 읽는 모델에게 보일 절(제목 · 줄 · 본문)이 실린다", s1?.cands.length === 15 && c("v-main")?.title === "메인 문서" && c("v-main")?.line > 0 && c("v-main")?.body.includes("메인 문서의 본문"), JSON.stringify(c("v-main")));

  await q(`UPDATE org_runtime_config SET embedding_config=$1::jsonb WHERE id=1`, [embCfg("other-model")]);
  fresh();
  chk("V6 기준선을 잰 모델이 아니면 서지 않는다", (await v2.recallStage1(REQ, AMY)) === null);
  await q(`UPDATE org_runtime_config SET embedding_config=$1::jsonb WHERE id=1`, [JSON.stringify({ provider: "off", explicit: true })]);
  fresh();
  chk("V6 임베딩이 꺼지면 서지 않는다", (await v2.recallStage1(REQ, AMY)) === null);
  await q(`UPDATE org_runtime_config SET embedding_config=$1::jsonb WHERE id=1`, [embCfg("bge-m3")]);
  fresh();

  // ── V7 읽는 모델 없음 ──
  const base = { text: REQ, ctx: "", member: AMY, session: "box-pgt-amy-00000001", viewer: AMY };
  const id7 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  await v2.runRecallV2(id7, { ...base, mode: "on", cfg: cfgOf("on", "auto") }, liveEmbedOnly(noReader.reader));
  const r7 = (await q(`SELECT * FROM knowledge_recall_log WHERE id=$1`, [id7]))[0];
  chk("V7 읽는 모델 없음 → 첫 단계 상위 2건 · done · skipped", r7.status === "done" && r7.reader === "none" && r7.reader_status === "skipped" && r7.picked.length === 2 && r7.picked[0] === r7.cands[0].name, JSON.stringify([r7.status, r7.reader, r7.reader_status, r7.picked]));
  chk("V7 기록에 요청 글이 안 남는다", !JSON.stringify(r7).includes("희귀낱말다라") && !JSON.stringify(r7).includes("가가가"), "요청 글이 기록에 남았다");
  chk("V7 후보 15건 · 첫 단계 지연 · 조각 수", Array.isArray(r7.cands) && r7.cands.length === 15 && r7.stage1_ms >= 0 && r7.pieces === 3);

  // ── V8 API 키 ──
  llm.length = 0;
  const keyDeps = async () => ({ apiKey: async () => "sk-pgt", apiWorkspaceId: async () => null, memberToken: async () => { throw new Error("구독을 보면 안 된다"); }, claudeBin: () => null });
  const id8 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  await v2.runRecallV2(id8, { ...base, ctx: "[사용자] 앞 대화", mode: "on", cfg: cfgOf("on", "auto") }, liveEmbedOnly(keyDeps));
  const r8 = (await q(`SELECT * FROM knowledge_recall_log WHERE id=$1`, [id8]))[0];
  chk("V8 65점 이상만 고른다(90 · 66 · 64 → 메인 · 조각)", r8.reader === "api_key" && r8.reader_status === "ok" && JSON.stringify(r8.picked) === JSON.stringify(["v-main", "v-piece"]), JSON.stringify([r8.reader_status, r8.reader_error, r8.picked]));
  chk("V8 점수 · 사용량 · 지연이 남는다", r8.scores.length === 15 && r8.reader_usage.input_tokens === 1234 && r8.reader_ms >= 0);
  const sent = llm[0]?.body;
  chk("V8 모델 · 키 · 지시문(직전 대화 · 요청 · 후보 15)", sent?.model === "claude-haiku-5-5" && llm[0].key === "sk-pgt" && String(sent.messages[0].content).includes("[사용자] 앞 대화") && String(sent.messages[0].content).includes("지식 후보 15개다"), JSON.stringify(sent?.model));

  // ── V9 읽는 모델 실패 ──
  llmFail = true;
  const id9 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  await v2.runRecallV2(id9, { ...base, mode: "on", cfg: cfgOf("on", "api_key") }, liveEmbedOnly(keyDeps));
  llmFail = false;
  const r9 = (await q(`SELECT * FROM knowledge_recall_log WHERE id=$1`, [id9]))[0];
  chk("V9 실패 → 첫 단계 상위 2건 · failed 로 남는다", r9.status === "done" && r9.reader_status === "failed" && r9.picked.length === 2 && /api_error/.test(r9.reader_error ?? ""), JSON.stringify([r9.reader_status, r9.reader_error, r9.picked]));

  // ── V10 본인 구독(가짜 claude) ──
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rv2-claude-"));
  const log = path.join(dir, "call.json"), bin = path.join(dir, "claude");
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require("fs"); let input = "";
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ token: process.env.CLAUDE_CODE_OAUTH_TOKEN, argv: process.argv.slice(2) }));
  const scores = [...input.matchAll(/--- i: (\\d+)\\n([^\\n]*)/g)].map((m) => ({ i: Number(m[1]), p: m[2] === "낱말 문서" ? 95 : 3 }));
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(scores), usage: { input_tokens: 9, output_tokens: 3 } }));
});
`, { mode: 0o755 });
  const tokens = { [AMY]: "tok-amy", [BOB]: "tok-bob" };
  const subDeps = async () => ({ apiKey: async () => null, apiWorkspaceId: async () => null, memberToken: async (m) => tokens[m] ?? null, claudeBin: () => bin });
  const id10 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  await v2.runRecallV2(id10, { ...base, mode: "on", cfg: cfgOf("on", "auto") }, liveEmbedOnly(subDeps));
  const r10 = (await q(`SELECT * FROM knowledge_recall_log WHERE id=$1`, [id10]))[0];
  const call10 = JSON.parse(fs.readFileSync(log, "utf8"));
  chk("V10 키가 없으면 본인 구독으로 읽는다 · 그 사람의 토큰", r10.reader === "subscription" && r10.reader_status === "ok" && JSON.stringify(r10.picked) === '["v-lex"]' && call10.token === "tok-amy", JSON.stringify([r10.reader, r10.reader_status, r10.reader_error, r10.picked, call10.token]));
  fs.rmSync(dir, { recursive: true, force: true });

  // ── V11 전달 ──
  chk("V11 남의 줄은 gone", (await v2.recallV2Deliver(id8, BOB, BOB)).status === "gone");
  const idp = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  chk("V11 진행 중은 pending", (await v2.recallV2Deliver(idp, AMY, AMY)).status === "pending");
  const d1 = await v2.recallV2Deliver(id8, AMY, AMY);
  const d2 = await v2.recallV2Deliver(id8, AMY, AMY);
  chk("V11 on 은 한 번만 · 고른 순서 · 절의 자리 · 스니펫", d1.status === "done" && d1.entries.map((e) => e.name).join() === "v-main,v-piece" && d1.entries[0].line > 0 && d1.entries[0].snippet.includes("메인 문서의 본문") && d1.entries[0].similarity === 0.9 && d2.entries.length === 0, JSON.stringify([d1, d2]));
  const r8b = (await q(`SELECT delivered, delivered_at FROM knowledge_recall_log WHERE id=$1`, [id8]))[0];
  chk("V11 넘긴 것 · 시각이 남는다", JSON.stringify(r8b.delivered) === '["v-main","v-piece"]' && r8b.delivered_at);
  const ids = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "shadow", v1Names: ["v-far-1"] });
  await v2.runRecallV2(ids, { ...base, mode: "shadow", cfg: cfgOf("shadow", "none") }, liveEmbedOnly(noReader.reader));
  const ds = await v2.recallV2Deliver(ids, AMY, AMY);
  chk("V11 shadow 는 넘기지 않는다", ds.status === "done" && ds.entries.length === 0);

  // ── V12 고른 뒤 잠긴 지식 ──
  const id12 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  await v2.runRecallV2(id12, { ...base, mode: "on", cfg: cfgOf("on", "auto") }, liveEmbedOnly(keyDeps));
  await q(`UPDATE knowledge SET visibility='members' WHERE name='v-main'`);
  const d12 = await v2.recallV2Deliver(id12, AMY, "pgt-stranger2");
  await q(`UPDATE knowledge SET visibility='open' WHERE name='v-main'`);
  chk("V12 고른 뒤 잠긴 지식은 빠진다", d12.status === "done" && !d12.entries.some((e) => e.name === "v-main") && d12.entries.some((e) => e.name === "v-piece"), JSON.stringify(d12.entries.map((e) => e.name)));

  // ── V13 입구 ──
  const user = { userId: AMY, scopes: ["memory"] };
  const rctx = { source: "web", session: "box-pgt-amy-00000002", viewer: AMY };
  const recall = (input, u = user) => cap("knowledge_recall").handler(input, u, rctx);
  const rows = async () => Number((await q(`SELECT count(*)::int AS n FROM knowledge_recall_log`))[0].n);
  //  답을 준 뒤에 남기는 기록이다. 정한 시간만 쉬고 세면 느린 컴퓨터에서 아직 없다.
  const logged = async (n) => { for (let i = 0; i < 100 && (await rows()) < n; i++) await sleep(50); };
  const admin = { userId: "pgt-admin", scopes: ["admin"] };
  const set = (input, u = admin) => cap("org_recall_v2_set").handler(input, u, { source: "web" });

  let n0 = await rows();
  const off = await recall({ text: REQ, defer: true });
  chk("V13 off — 지금 소환 · 기록 없음", Array.isArray(off.entries) && off.pending === undefined && off.v2 === undefined && (await rows()) === n0);

  await set({ mode: "shadow", reader: "none" });
  n0 = await rows();
  const sh = await recall({ text: REQ, defer: true });
  await logged(n0 + 1);
  const shRow = (await q(`SELECT * FROM knowledge_recall_log ORDER BY id DESC LIMIT 1`))[0];
  chk("V13 shadow — 지금 소환을 주고 기록 한 줄(지금 소환이 넣은 것 포함)", sh.pending === undefined && sh.v2 === "shadow" && (await rows()) === n0 + 1 && shRow.mode === "shadow" && JSON.stringify(shRow.v1_names) === JSON.stringify(sh.entries.map((e) => e.name)), JSON.stringify([sh, shRow?.mode]));
  chk("V13 shadow — 뒤의 일이 끝난다", (await untilDone(Number(shRow.id))) === "done");

  await set({ mode: "on" });
  const on = await recall({ text: REQ, defer: true, ctx: "[사용자] 앞" });
  const onRow = (await q(`SELECT immediate FROM knowledge_recall_log WHERE id=$1`, [on.recall_id]))[0];
  //  첫 단계 앞 2건 = v-main(벡터 1.0) · v-lex(드문 낱말로만 · 벡터 0). 후보 벡터 중앙값 0 → 튀는 v-main 만 즉시.
  chk("V13 on+defer — 앞 2건 중 튀는 것(v-main)만 즉시 주고 pending · id · 즉시 넣은 것을 기록", on.pending === true && on.v2 === "on"
    && JSON.stringify(on.entries.map((e) => e.name)) === '["v-main"]' && Number.isSafeInteger(on.recall_id)
    && JSON.stringify(onRow?.immediate) === '["v-main"]' && on.entries[0].line > 0, JSON.stringify([on, onRow]));
  //  견주기 — 같은 요청에 지금 소환이 넣었을 것을 뒤에서 계산해 기록만 한다(넣지 않는다).
  let v1rec = null;
  for (let k = 0; k < 40 && !v1rec; k++) { v1rec = (await q(`SELECT v1_names FROM knowledge_recall_log WHERE id=$1`, [on.recall_id]))[0]?.v1_names ?? null; if (!v1rec) await sleep(50); }
  const v1direct = (await cs.recallKnowledge({ text: REQ }, AMY, {})).map((e) => e.name);
  chk("V13 on — 지금 소환이 넣었을 것을 같은 줄에 기록한다(견주기)", Array.isArray(v1rec) && JSON.stringify(v1rec) === JSON.stringify(v1direct) && v1direct.length > 0, JSON.stringify([v1rec, v1direct]));
  //  읽는 모델 없음(reader none) — 고른 것 = 첫 단계 상위 2건(v-main · v-lex). 즉시 넣은 v-main 은 빼고, 즉시 거른 v-lex 는 나중에 넘긴다.
  const otherChat = await cap("knowledge_recall_result").handler({ id: on.recall_id }, user, { ...rctx, session: "box-pgt-amy-00000003" });
  chk("V13 on — 같은 사람이 연 다른 대화에서는 결과를 읽거나 소진할 수 없다", otherChat.status === "gone" && !otherChat.entries.length);
  const onLater = (await untilDone(on.recall_id)) === "done" ? await cap("knowledge_recall_result").handler({ id: on.recall_id, via: "tool" }, user, rctx) : null;
  chk("V13 on — 뒤의 일이 끝나면 즉시 넣은 것은 빼고 거른 것은 넘긴다", onLater?.status === "done" && JSON.stringify(onLater.entries.map((e) => e.name)) === '["v-lex"]', JSON.stringify(onLater));
  chk("V13 on — 남은 결과를 못 가져간다", (await cap("knowledge_recall_result").handler({ id: on.recall_id }, { userId: BOB, scopes: ["memory"] }, rctx)).status === "gone");
  //  즉시 넣기 문턱 — 후보들의 벡터 점수가 고르면(튀는 것이 없으면) 즉시 넣지 않고(훅은 안내만), 고른 것은 나중 전달로 넘긴다.
  //   «질의» 가 없는 요청 → 모든 문서와 벡터 점수 0(고름) · 드문 낱말로 v-lex 만 BM25 로 맞는다.
  const flat = await recall({ text: "희귀낱말다라 를 꼭 반영해 줘 그리고 나머지도 정리해 줘", defer: true });
  const flatRow = (await q(`SELECT immediate FROM knowledge_recall_log WHERE id=$1`, [flat.recall_id]))[0];
  chk("V13 on — 튀는 후보가 없으면 즉시 넣지 않는다(pending · 즉시 기록 비움)", flat.pending === true && flat.v2 === "on" && flat.entries.length === 0 && flatRow && flatRow.immediate === null, JSON.stringify([flat, flatRow]));
  const flatLater = (await untilDone(flat.recall_id)) === "done" ? await cap("knowledge_recall_result").handler({ id: flat.recall_id, via: "tool" }, user, rctx) : null;
  chk("V13 on — 즉시 거른 것도 나중 전달로 온다", flatLater?.status === "done" && flatLater.entries.some((e) => e.name === "v-lex"), JSON.stringify(flatLater));
  //  즉시 넣기 문턱 설정(C5 · C6) — 관리자가 바꾸면 곧바로 따른다. 문턱 0 은 «중앙값 이상» 이라 점수가 고른 요청도 즉시 넣는다.
  let e400g = null; try { await set({ immediate_gap: 0.3 }); } catch (e) { e400g = e; }
  chk("V13 문턱 설정 — 범위 밖(0.3)은 400", e400g?.status === 400, String(e400g?.status));
  const g0 = await set({ immediate_gap: 0 });
  const flat0 = await recall({ text: "희귀낱말다라 를 꼭 반영해 줘 그리고 나머지도 정리해 줘", defer: true });
  chk("V13 문턱 0 이면 점수가 고른 요청도 즉시 넣는다(설정이 곧바로 먹는다)", g0.config.immediate_gap === 0 && flat0.pending === true && flat0.entries.length > 0, JSON.stringify([g0, flat0]));
  await untilDone(flat0.recall_id);
  const g1 = await set({ immediate_gap: 0.025 });
  chk("V13 문턱을 되돌리면 다시 깐깐하다", g1.config.immediate_gap === 0.025 && (await recall({ text: "희귀낱말다라 를 꼭 반영해 줘 그리고 나머지도 정리해 줘", defer: true })).entries.length === 0);
  n0 = await rows();
  const onNoDefer = await recall({ text: REQ });
  await logged(n0 + 1);
  chk("V13 on 인데 defer 가 없으면 지금 소환 + 기록(shadow)", onNoDefer.pending === undefined && (await rows()) === n0 + 1 && (await q(`SELECT mode FROM knowledge_recall_log ORDER BY id DESC LIMIT 1`))[0].mode === "shadow");
  n0 = await rows();
  const app = await recall({ text: REQ, defer: true }, { userId: AMY, appId: "some-app", scopes: ["memory"] });
  await sleep(50);
  chk("V13 앱 토큰은 v2 를 안 탄다", app.pending === undefined && (await rows()) === n0);

  // ── V14 설정 ──
  const got = await cap("org_recall_v2").handler({}, admin, { source: "web" });
  chk("V14 상태 — 설정 · 읽는 모델 가능 여부 · 요약", got.config.mode === "on" && got.config.reader === "none" && got.config.immediate_gap === 0.025 && typeof got.reader.api_key === "boolean" && got.stats.requests > 0, JSON.stringify(got));
  //  즉시 넣기 통계 — on 줄(V13: 튀는 v-main 즉시 · 고른 요청 0건 · 문턱 0 즉시 · 되돌린 뒤 0건 + 앞 절의 on 줄들) · 문턱 곡선 7점.
  chk("V14 상태 — 즉시 넣기 통계와 문턱 곡선", got.gate && got.gate.immediate.requests >= 4 && got.gate.immediate.passed >= 2
    && got.gate.immediate.pass_rate > 0 && got.gate.curve.length === 7 && got.gate.curve.some((p) => p.gap === 0.025), JSON.stringify(got.gate));
  let e400 = null; try { await set({ mode: "켜기" }); } catch (e) { e400 = e; }
  let e403 = null; try { await set({ mode: "off" }, { userId: "pgt-admin", appId: "x", scopes: ["admin"] }); } catch (e) { e403 = e; }
  chk("V14 잘못된 값 400 · 앱 자격 403", e400?.status === 400 && e403?.status === 403, JSON.stringify([e400?.status, e403?.status]));
  const out = await set({ mode: "off" });
  const dbv = (await q(`SELECT recall_v2 FROM org_runtime_config WHERE id=1`))[0].recall_v2;
  chk("V14 바꾼 값이 곧바로 · DB 에 남는다 · 준 칸만", out.config.mode === "off" && out.config.reader === "none" && (await conf.recallV2Config()).mode === "off" && dbv.mode === "off" && dbv.reader === "none", JSON.stringify([out, dbv]));
  const audit = await q(`SELECT count(*)::int AS n FROM org_content_audit WHERE entity='org_runtime_config' AND after::text LIKE '%recall_v2%'`);
  chk("V14 바뀐 것만 감사에 남는다(켜기 · on · 문턱 0 · 문턱 0.025 · off — 잘못된 값 · 앱 자격은 안 남는다)", audit[0].n === 5, JSON.stringify(audit));

  // ── V16 나중 전달 훅 ──
  const HOOK = "knowledge-recall-deliver";
  const hookOn = async (id = HOOK) => (await q(`SELECT enabled FROM org_hook WHERE id=$1`, [id]))[0]?.enabled ?? null;
  await q(`DELETE FROM org_hook WHERE id = ANY($1::text[])`, [[HOOK, "knowledge-recall-stop"]]);
  const h1 = await set({ mode: "on" });
  const rows16 = await q(`SELECT event, harness, enabled, length(source_code) > 0 AS has_src
    FROM org_hook WHERE id = ANY($1::text[]) ORDER BY event`, [[HOOK, "knowledge-recall-stop"]]);
  chk("V16 on — 시드 전이면 도구 호출과 턴 끝 훅을 코덱스도 받을 수 있게 만들고 켠다",
    h1.deliver_hook === "on" && rows16.map((row) => row.event).join(",") === "PostToolUse,Stop" &&
    rows16.every((row) => row.enabled && row.harness === "all" && row.has_src), JSON.stringify([h1, rows16]));
  chk("V16 상태가 말한다", (await cap("org_recall_v2").handler({}, admin, { source: "web" })).deliver_hook === true);
  const h2 = await set({ mode: "shadow" });
  chk("V16 on 에서 벗어나면 끈다(둘 다)", h2.deliver_hook === "off" && (await hookOn()) === false && (await hookOn("knowledge-recall-stop")) === false, JSON.stringify(h2));
  const h3 = await set({ mode: "off" });
  chk("V16 on 과 상관없는 바꿈은 훅을 안 건드린다", h3.deliver_hook === "unchanged" && (await hookOn()) === false, JSON.stringify(h3));
  const { seedDefaultContent } = await import(`${D}/org/delivery/seed-content.js`).catch(() => ({}));
  if (seedDefaultContent) {
    await set({ mode: "on" });
    await seedDefaultContent().catch((e) => console.error("seed", e?.message));
    chk("V16 시딩이 다시 돌아도 켠 것을 그대로 둔다", (await hookOn()) === true);
    await set({ mode: "off" });
  }

  // ── V21 두 단계 — 나중 전달은 즉시 넣은 것을 빼고 · 넣은 자리를 남기고 · 고르는 중이면 기다려 준다 ──
  const mkOn = async (picked, immediate) => {
    const id = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
    await store.saveStage1(id, { cands: picked.map((n) => ({ name: n, chunk_id: null, score: 0.01, vec: 1, bm25: null })), pieces: 0, ms: 1, reader: "api_key" });
    if (immediate) await store.saveImmediate(id, immediate);
    return id;
  };
  const id21 = await mkOn(["v-main", "v-piece"], ["v-main"]);
  await store.finishRecallAttempt(id21, { status: "done", picked: ["v-main", "v-piece"], readerStatus: "ok", scores: [90, 80] });
  const d21 = await v2.recallV2Deliver(id21, AMY, AMY, { via: "stop" });
  const r21 = (await q(`SELECT delivered, delivered_via FROM knowledge_recall_log WHERE id=$1`, [id21]))[0];
  chk("V21 즉시 넣은 것(v-main)은 빼고 나머지만 · 넣은 자리 stop 을 남긴다", JSON.stringify(d21.entries.map((e) => e.name)) === '["v-piece"]' && r21.delivered_via === "stop" && JSON.stringify(r21.delivered) === '["v-piece"]', JSON.stringify([d21, r21]));
  const id21b = await mkOn(["v-lex"], null);
  setTimeout(() => { void store.finishRecallAttempt(id21b, { status: "done", picked: ["v-lex"], readerStatus: "ok", scores: [88] }); }, 500);
  const quick = await v2.recallV2Deliver(id21b, AMY, AMY, { via: "tool" });
  const waited = await v2.recallV2Deliver(id21b, AMY, AMY, { via: "stop", waitMs: 2500 });
  chk("V21 기다림 없이 물으면 pending · 기다려 달라면 끝나는 대로 받는다", quick.status === "pending" && waited.status === "done" && waited.entries[0]?.name === "v-lex", JSON.stringify([quick.status, waited]));
  //  첫 단계가 상한을 넘기면 즉시 넣을 것 없이 답하고, 첫 단계 · 고르기는 뒤에서 이어 돈다(다시 계산하지 않는다).
  let embedCalls = 0;
  const slowEmbed = { embed: async (texts) => { embedCalls++; await sleep(900); const { activeEmbedding } = await import(`${D}/v6/search-util.js`); const a = await activeEmbedding(); return a ? a.provider.embed(texts) : null; }, reader: noReader.reader };
  const late = await v2.startRecallV2On({ ...base, mode: "on", cfg: cfgOf("on", "none") }, slowEmbed, { syncMs: 150 });
  const lateStatus = await untilDone(late.id);
  const lateRow = (await q(`SELECT immediate, picked FROM knowledge_recall_log WHERE id=$1`, [late.id]))[0];
  chk("V21 첫 단계가 늦으면 즉시 넣을 것 없이 답하고 뒤에서 끝낸다(첫 단계는 한 번만)", late.immediate.length === 0 && lateStatus === "done" && lateRow.immediate === null && lateRow.picked.length === 2 && embedCalls === 1, JSON.stringify([late, lateStatus, lateRow, embedCalls]));

  // ── V17 그림자 · auto 는 구성원 구독을 안 쓴다 ──
  let touched = 0;
  const subOnly = async () => ({ apiKey: async () => null, apiWorkspaceId: async () => null, memberToken: async () => { touched++; return "tok-amy"; }, claudeBin: () => "/bin/claude" });
  const id17 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "shadow" });
  await v2.runRecallV2(id17, { ...base, mode: "shadow", cfg: cfgOf("shadow", "auto") }, liveEmbedOnly(subOnly));
  const r17 = (await q(`SELECT reader, reader_status, reader_error FROM knowledge_recall_log WHERE id=$1`, [id17]))[0];
  chk("V17 그림자 · auto — API 키가 없으면 읽는 모델 없이(구독 토큰을 보지도 않는다)", r17.reader === "none" && touched === 0 && /API 키/.test(r17.reader_error ?? ""), JSON.stringify([r17, touched]));
  chk("V17 on · auto 는 본인 구독까지 간다 · 그림자라도 subscription 을 콕 집으면 쓴다",
    v2.readerPrefFor("on", "auto") === "auto" && v2.readerPrefFor("shadow", "subscription") === "subscription" && v2.readerPrefFor("shadow", "auto") === "api_key");

  // ── V18 on 인데 전달 훅이 꺼져 있으면 지금 소환으로 ──
  await set({ mode: "on", reader: "none" });
  await q(`UPDATE org_hook SET enabled=false WHERE id=$1`, [HOOK]);
  fresh();
  n0 = await rows();
  const fb = await recall({ text: REQ, defer: true });
  await logged(n0 + 1);
  chk("V18 전달 훅이 꺼진 on — pending 대신 지금 소환 + 기록(shadow) · 표시 shadow", fb.pending === undefined && Array.isArray(fb.entries) && fb.v2 === "shadow" && (await rows()) === n0 + 1, JSON.stringify(fb));
  const st18 = await cap("org_recall_v2").handler({}, admin, { source: "web" });
  chk("V18 상태가 경고한다", st18.deliver_hook === false && /전달 훅/.test(st18.warning ?? ""), JSON.stringify(st18.warning));
  await q(`UPDATE org_hook SET enabled=true, target_members=$2::jsonb WHERE id=$1`, [HOOK, JSON.stringify([BOB])]);
  fresh();
  const fb2 = await recall({ text: REQ, defer: true });
  chk("V18 대상 구성원에서 빠진 사람도 지금 소환으로", fb2.pending === undefined && fb2.v2 === "shadow", JSON.stringify(fb2));
  await q(`UPDATE org_hook SET target_members=NULL WHERE id=$1`, [HOOK]);
  await set({ mode: "off" });
  fresh();

  // ── V19 낱말 채널 실패는 기록에 남는다 ──
  await q(`ALTER TABLE knowledge_lex_posting RENAME TO knowledge_lex_posting_hidden`);
  const id19 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "shadow" });
  try { await v2.runRecallV2(id19, { ...base, mode: "shadow", cfg: cfgOf("shadow", "none") }, liveEmbedOnly(noReader.reader)); }
  finally { await q(`ALTER TABLE knowledge_lex_posting_hidden RENAME TO knowledge_lex_posting`); }
  const r19 = (await q(`SELECT status, stage1_note FROM knowledge_recall_log WHERE id=$1`, [id19]))[0];
  chk("V19 낱말 채널이 실패하면 벡터만으로 가되 stage1_note 에 남긴다", r19.status === "done" && /bm25 실패/.test(r19.stage1_note ?? ""), JSON.stringify(r19));

  // ── V20 뒤의 일이 어디서 던져도 줄은 닫힌다 ──
  const id20 = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  await v2.runRecallV2(id20, { ...base, mode: "on", cfg: cfgOf("on", "auto") }, liveEmbedOnly(async () => { throw new Error("금고가 내려갔다"); }));
  const r20 = (await q(`SELECT status, reader_error FROM knowledge_recall_log WHERE id=$1`, [id20]))[0];
  chk("V20 읽는 모델 준비가 던져도 줄은 failed 로 닫힌다", r20.status === "failed" && /금고가 내려갔다/.test(r20.reader_error ?? ""), JSON.stringify(r20));

  // ── V22 결정모델 읽는 방식(reader=decision · 2026-12-14) — 엣지 표 spec-decision.md E19~E28 ──
  const { setMemberSecret, deleteMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
  /** 결정모델 키를 주는 읽는 모델 의존 — o.dcalls 에 키를 몇 번 읽었는지 센다. */
  const decDeps = (o = {}) => async () => ({
    apiKey: async () => o.apiKey ?? null, apiWorkspaceId: async () => null, memberToken: async () => null, claudeBin: () => null,
    decisionKey: async () => { o.dcalls = (o.dcalls ?? 0) + 1; return o.dkey === undefined ? "sk-or-pgt" : o.dkey; },
  });
  const cfgD = (reader) => ({ mode: "on", reader, immediate_gap: 0.025 });
  await setMemberSecret(GATEWAY_OWNER, "openrouter_api_key", "", { secret: "sk-or-pgt-not-real" }, "pgt");
  await set({ mode: "on", reader: "decision" });
  fresh();
  orCalls.length = 0; orMode = "ok"; orDelayMs = 0;
  const dec = await recall({ text: REQ, defer: true, ctx: "[사용자] 결정 앞 대화" });
  const decRow = (await q(`SELECT * FROM knowledge_recall_log WHERE id=$1`, [dec.recall_id]))[0];
  chk("V22 E20 on+decision 제때 — 고른 것(0.9 메인 · 0.7 조각)을 곧바로 · pending 없음 · v2 on",
    dec.pending === false && dec.v2 === "on" && JSON.stringify(dec.entries.map((e) => e.name)) === '["v-main","v-piece"]' && dec.entries[0].line > 0 && dec.entries[0].similarity > 0.9, JSON.stringify(dec));
  chk("V22 E20 줄 — done · decision · ok · 요청 시점 전달(prompt) · 즉시 칸 비움 · 넘긴 것 · 시각",
    decRow?.status === "done" && decRow.reader === "decision" && decRow.reader_status === "ok" && decRow.delivered_via === "prompt" && decRow.immediate === null
    && JSON.stringify(decRow.delivered) === '["v-main","v-piece"]' && !!decRow.delivered_at,
    JSON.stringify([decRow?.status, decRow?.reader, decRow?.reader_status, decRow?.reader_error, decRow?.delivered_via, decRow?.immediate, decRow?.delivered]));
  const decLater = await cap("knowledge_recall_result").handler({ id: dec.recall_id, via: "tool" }, user, rctx);
  chk("V22 E20 나중 전달은 아무것도 안 준다", decLater.status === "done" && decLater.entries.length === 0, JSON.stringify(decLater));
  chk("V22 E19 두 모델 · 워크스페이스 키 · deny · 질문 60 · 45",
    orCalls.length === 2 && orCalls.every((c) => c.path === "/api/alpha/decisions" && c.auth === "Bearer sk-or-pgt-not-real" && c.body.provider?.data_collection === "deny")
    && JSON.stringify(orCalls.map((c) => Object.keys(c.body.questions).length).sort((a, b) => a - b)) === "[45,60]",
    JSON.stringify(orCalls.map((c) => [c.path, c.auth, c.body.model])));
  chk("V22 E27 기록에 요청 글 · 대화가 안 남는다 · 사용량(토큰 · 비용)은 남는다",
    !JSON.stringify(decRow).includes("희귀낱말다라") && !JSON.stringify(decRow).includes("결정 앞 대화") && decRow?.reader_usage?.input_tokens === 2000 && decRow?.reader_usage?.cost_usd > 0,
    JSON.stringify(decRow?.reader_usage));
  orMode = "low";
  const decLow = await recall({ text: REQ, defer: true });
  const lowRow = (await q(`SELECT status, picked, delivered_via FROM knowledge_recall_log WHERE id=$1`, [decLow.recall_id]))[0];
  chk("V22 넘는 후보가 없으면 빈 목록 · pending 없음(훅은 아무것도 안 넣는다)",
    decLow.pending === false && decLow.entries.length === 0 && lowRow?.status === "done" && lowRow.picked.length === 0 && lowRow.delivered_via === "prompt", JSON.stringify([decLow, lowRow]));
  orMode = "ok";

  //  E21 — 늦으면 두 단계로. 결정모델은 다시 부르지 않고 뒤에서 그 결과를 기다린다.
  orCalls.length = 0; orDelayMs = 700;
  const lateD = await v2.startRecallV2On({ ...base, mode: "on", cfg: cfgD("decision") }, liveEmbedOnly(decDeps()), { decisionSyncMs: 200 });
  chk("V22 E21 늦으면 두 단계 — 튀는 v-main 만 즉시 · pending", lateD.pending === true && JSON.stringify(lateD.immediate.map((e) => e.name)) === '["v-main"]', JSON.stringify(lateD));
  const lateDStatus = await untilDone(lateD.id);
  const lateDRow = (await q(`SELECT reader, reader_status, picked FROM knowledge_recall_log WHERE id=$1`, [lateD.id]))[0];
  const lateDel = await v2.recallV2Deliver(lateD.id, AMY, AMY, { via: "tool" });
  chk("V22 E21 결정모델은 한 번만 · 뒤에서 끝낸다 · 나중 전달은 즉시 넣은 것을 뺀 나머지",
    lateDStatus === "done" && lateDRow.reader === "decision" && lateDRow.reader_status === "ok" && JSON.stringify(lateDRow.picked) === '["v-main","v-piece"]'
    && orCalls.length === 2 && JSON.stringify(lateDel.entries.map((e) => e.name)) === '["v-piece"]', JSON.stringify([lateDStatus, lateDRow, orCalls.length, lateDel]));
  orDelayMs = 0;

  //  E22 — 결정모델이 실패하면 두 단계 · 뒤에서 대체 읽는 모델(API 키 → 가짜 Anthropic: 메인 90 · 조각 66).
  orMode = "fail";
  const failD = await v2.startRecallV2On({ ...base, mode: "on", cfg: cfgD("decision") }, liveEmbedOnly(decDeps({ apiKey: "sk-pgt" })));
  const failStatus = await untilDone(failD.id);
  const failRow = (await q(`SELECT reader, reader_status, reader_error, picked FROM knowledge_recall_log WHERE id=$1`, [failD.id]))[0];
  chk("V22 E22 결정모델 실패 → pending · 뒤에서 API 키(Haiku)가 고르고 기록에 그 사실",
    failD.pending === true && failStatus === "done" && failRow.reader === "api_key" && failRow.reader_status === "ok" && /결정모델 실패/.test(failRow.reader_error ?? "")
    && JSON.stringify(failRow.picked) === '["v-main","v-piece"]', JSON.stringify([failD.pending, failStatus, failRow]));
  const id22n = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "on" });
  await v2.runRecallV2(id22n, { ...base, mode: "on", cfg: cfgOf("on", "decision") }, liveEmbedOnly(decDeps()));
  const r22n = (await q(`SELECT reader_status, reader_error, picked FROM knowledge_recall_log WHERE id=$1`, [id22n]))[0];
  chk("V22 결정모델 실패 · 대체 읽는 모델도 없음 → 첫 단계 상위 2건 · failed", r22n.reader_status === "failed" && r22n.picked.length === 2 && /대체 읽는 모델 없음/.test(r22n.reader_error ?? ""), JSON.stringify(r22n));
  orMode = "ok";

  //  E24 — 그림자 · decision: 결정모델로 기록만.
  orCalls.length = 0;
  const id22s = await store.openRecallAttempt({ member: AMY, session: base.session, mode: "shadow" });
  await v2.runRecallV2(id22s, { ...base, mode: "shadow", cfg: cfgOf("shadow", "decision") }, liveEmbedOnly(decDeps()));
  const r22s = (await q(`SELECT reader, reader_status, picked, delivered_at FROM knowledge_recall_log WHERE id=$1`, [id22s]))[0];
  chk("V22 E24 그림자 · decision — 결정모델로 기록만(넘기지 않는다)",
    r22s.reader === "decision" && r22s.reader_status === "ok" && JSON.stringify(r22s.picked) === '["v-main","v-piece"]' && !r22s.delivered_at && orCalls.length === 2, JSON.stringify(r22s));

  //  E28 — reader 가 decision 이 아니면 결정모델 키를 읽지 않는다(요청 길 · 뒤의 일 모두).
  const counter = {};
  const autoOn = await v2.startRecallV2On({ ...base, mode: "on", cfg: cfgD("auto") }, liveEmbedOnly(decDeps(counter)));
  await untilDone(autoOn.id);
  chk("V22 E28 auto 는 결정모델 키를 안 읽는다 · 두 단계 그대로", autoOn.pending === true && !counter.dcalls, JSON.stringify([autoOn.pending, counter]));

  //  E26 — 즉시 넣기 통계는 요청 시점 전달 줄을 뺀다.
  const gs = await store.recallV2GateStats(7);
  const expectReq = Number((await q(`SELECT count(*)::int AS n FROM knowledge_recall_log WHERE mode='on' AND cands IS NOT NULL AND jsonb_array_length(cands) > 0 AND delivered_via IS DISTINCT FROM 'prompt'`))[0].n);
  chk("V22 E26 즉시 넣기 통계는 요청 시점 전달 줄을 뺀다", gs.immediate.requests === expectReq && expectReq > 0, JSON.stringify([gs.immediate, expectReq]));

  //  E25 — 상태 도구 · E2 키가 빠지면 예전처럼.
  const st22 = await cap("org_recall_v2").handler({}, admin, { source: "web" });
  chk("V22 E25 상태 — 결정모델 키가 있으면 decision true · 경고 없음", st22.reader.decision === true && st22.config.reader === "decision" && !/결정모델 키/.test(st22.warning ?? ""), JSON.stringify([st22.reader, st22.warning]));
  await deleteMemberSecret(GATEWAY_OWNER, "openrouter_api_key", "");
  fresh();
  const st22b = await cap("org_recall_v2").handler({}, admin, { source: "web" });
  chk("V22 E25 상태 — reader=decision 인데 키가 없으면 경고", st22b.reader.decision === false && /결정모델 키/.test(st22b.warning ?? ""), JSON.stringify([st22b.reader, st22b.warning]));
  orCalls.length = 0;
  const noKey = await recall({ text: REQ, defer: true });
  chk("V22 E2 키가 빠지면 두 단계(pending) — 요청이 막히지 않고 결정모델을 부르지 않는다", noKey.pending === true && noKey.v2 === "on" && orCalls.length === 0, JSON.stringify([noKey, orCalls.length]));
  await untilDone(noKey.recall_id);

  // ── V23 매니지드 기본값 · 나중 전달 훅 기본 켜기 · 첫 단계 못 섬 → 지금 소환 · 첫 단계 시간 · 자격 출처 (spec-default-on 16~23) ──
  const MANAGED = { LIVELY_TENANT_HEADER_SECRET: "pgt-managed" };
  const RH = ["knowledge-recall-deliver", "knowledge-recall-stop"];
  const rhRows = async () => Object.fromEntries((await q(`SELECT id, enabled, updated_by FROM org_hook WHERE id = ANY($1::text[])`, [RH])).map((h) => [h.id, h]));
  const untouchOff = async () => { await q(`UPDATE org_hook SET enabled=false, updated_by='system' WHERE id = ANY($1::text[])`, [RH]); conf.resetRecallV2Config(); };
  await q(`UPDATE org_runtime_config SET recall_v2=NULL WHERE id=1`);
  await untouchOff();
  const p16 = await conf.promoteDeliverHooks(MANAGED);
  const h16 = await rhRows();
  chk("V23-16 매니지드 · 저장값 없음(기본 on) · 손 안 댄 꺼진 행 → 둘 다 켠다(손 안 댄 표시는 그대로)",
    p16 === 2 && RH.every((id) => h16[id]?.enabled === true && h16[id]?.updated_by === "system"), JSON.stringify([p16, h16]));
  await q(`UPDATE org_runtime_config SET recall_v2='{"mode":"off"}'::jsonb WHERE id=1`);
  await untouchOff();
  const p17 = await conf.promoteDeliverHooks(MANAGED);
  const h17 = await rhRows();
  chk("V23-17 매니지드 · mode=off 저장 → 안 켠다", p17 === 0 && RH.every((id) => h17[id]?.enabled === false), JSON.stringify([p17, h17]));
  await q(`UPDATE org_runtime_config SET recall_v2=NULL WHERE id=1`);
  await untouchOff();
  await q(`UPDATE org_hook SET updated_by='pgt-admin' WHERE id=$1`, [RH[0]]);
  const p18 = await conf.promoteDeliverHooks(MANAGED);
  const h18 = await rhRows();
  chk("V23-18 관리자가 만진(끈) 행은 그대로 · 손 안 댄 행만 켠다", p18 === 1 && h18[RH[0]]?.enabled === false && h18[RH[1]]?.enabled === true, JSON.stringify([p18, h18]));
  await untouchOff();
  const v23p19a = await conf.promoteDeliverHooks({});
  await q(`UPDATE org_runtime_config SET recall_v2='{"mode":"on"}'::jsonb WHERE id=1`);
  conf.resetRecallV2Config();
  const v23p19b = await conf.promoteDeliverHooks({});
  const v23h19 = await rhRows();
  chk("V23-19 셀프호스트 → 안 켠다(기본 꺼짐이든 on 저장이든 — 셀프호스트는 org_recall_v2_set 이 켠다)", v23p19a === 0 && v23p19b === 0 && RH.every((id) => v23h19[id]?.enabled === false), JSON.stringify([v23p19a, v23p19b, v23h19]));

  //  20 — 첫 단계를 못 세우면(조각 검색 스위치 끔) 그 요청은 지금 소환(문서 벡터)을 넣는다. 전에는 pending 으로 답하고 아무것도 안 넣었다.
  await set({ mode: "on", reader: "decision" });
  await q(`UPDATE org_runtime_config SET knowledge_chunk_search=false WHERE id=1`);
  await q(`UPDATE knowledge SET embedding_vector=$1::vector, embedding_model='bge-m3' WHERE name='v-main'`, [lit(basis(4))]);
  fresh();
  const v23n = await rows();
  const v23fb = await recall({ text: REQ, defer: true });
  let v23Row = null;
  for (let k = 0; k < 40; k++) { v23Row = (await q(`SELECT * FROM knowledge_recall_log ORDER BY id DESC LIMIT 1`))[0]; if (v23Row?.delivered_at && v23Row?.v1_names) break; await sleep(50); }
  const v23v1 = (await cs.recallKnowledge({ text: REQ }, AMY, {})).map((e) => e.name);
  chk("V23-20 첫 단계를 못 세우면 지금 소환을 넣는다 — pending 없음 · v2 on · 넣은 것 = 지금 소환(문서 벡터 v-main)",
    v23fb.pending === undefined && v23fb.v2 === "on" && v23v1.includes("v-main") && JSON.stringify(v23fb.entries.map((e) => e.name)) === JSON.stringify(v23v1), JSON.stringify([v23fb, v23v1]));
  chk("V23-20 줄 — 한 줄 · failed · 사유 · 넣은 것(prompt) · 견주기 칸에 지금 소환",
    (await rows()) === v23n + 1 && v23Row?.status === "failed" && /지금 소환을 넣었다/.test(v23Row.reader_error ?? "") && v23Row.delivered_via === "prompt"
    && JSON.stringify(v23Row.delivered) === JSON.stringify(v23v1) && JSON.stringify(v23Row.v1_names) === JSON.stringify(v23v1), JSON.stringify(v23Row));
  await q(`UPDATE org_runtime_config SET knowledge_chunk_search=true WHERE id=1`);
  await q(`UPDATE knowledge SET embedding_vector=NULL, embedding_model=NULL WHERE name='v-main'`);
  fresh();

  //  21 · 23 — 결정모델이 제때 골라도 stage1_ms 에 그 기다림이 안 섞인다 · 기록에 자격 출처(key)가 남는다.
  orCalls.length = 0; orMode = "ok"; orDelayMs = 400;
  const v23t = await v2.startRecallV2On({ ...base, mode: "on", cfg: cfgD("decision") }, liveEmbedOnly(decDeps({ dkey: { key: "sk-or-pgt", source: "platform" } })));
  const v23r = (await q(`SELECT stage1_ms, reader_ms, reader_usage, delivered_via FROM knowledge_recall_log WHERE id=$1`, [v23t.id]))[0];
  chk("V23-21 결정모델 제때 — stage1_ms 는 첫 단계만(결정모델 400ms 기다림이 안 섞인다)",
    v23t.pending === false && v23r?.delivered_via === "prompt" && v23r.reader_ms >= 400 && v23r.stage1_ms < v23r.reader_ms, JSON.stringify(v23r));
  chk("V23-23 기록에 자격 출처 — 우리 키(platform)", v23r?.reader_usage?.key === "platform" && orCalls.every((c) => c.auth === "Bearer sk-or-pgt"), JSON.stringify([v23r?.reader_usage, orCalls.map((c) => c.auth)]));
  orDelayMs = 0;

  // ── V24 세 방식 나란히 기록 · 표본 판정 · 품질 도구 (spec-arms 2~13 · 17 · 18) ──
  const v24_armsOf = async (id, want, ms = 4000) => {
    let v24_row = null;
    for (let v24_k = 0; v24_k < ms / 50; v24_k++) {
      v24_row = (await q(`SELECT arms, judge FROM knowledge_recall_log WHERE id=$1`, [id]))[0];
      if (want(v24_row)) return v24_row;
      await sleep(50);
    }
    return v24_row;
  };
  const v24_cfgA = (reader, compare_rate, judge_rate) => ({ mode: "on", reader, immediate_gap: 0.025, compare_rate, judge_rate });
  /** 키 · 토큰 · 난수를 주는 의존 — 몇 번 읽었나 센다. */
  const v24_armDeps = (o = {}) => ({
    ...liveEmbedOnly(async () => ({
      apiKey: async () => { o.apiReads = (o.apiReads ?? 0) + 1; return o.apiKey === undefined ? "sk-pgt-api" : o.apiKey; },
      apiWorkspaceId: async () => null,
      memberToken: async () => { o.tokenReads = (o.tokenReads ?? 0) + 1; return "tok-should-not-be-used"; },
      claudeBin: () => "/bin/false",
      decisionKey: async () => (o.dkey === undefined ? "sk-or-pgt" : o.dkey),
    })),
    rng: () => 0,
    ...(o.v1 ? { v1: o.v1 } : {}),
  });

  //  2 — 범위 밖 비율은 400.
  let v24_bad = null;
  try { await set({ compare_rate: 1.2 }); } catch (e) { v24_bad = e; }
  chk("V24-2 compare_rate 1.2 → 400", v24_bad?.status === 400 || /compare_rate/.test(String(v24_bad?.message ?? "")), String(v24_bad?.message));

  //  3 — 결정모델이 넣음(요청 안) · compare 1 → decision=primary · haiku=compare(Haiku 한 번).
  llm.length = 0; orCalls.length = 0; orMode = "ok"; llmFail = false;
  const v24_a3 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("decision", 1, 0) }, v24_armDeps());
  const v24_r3 = await v24_armsOf(v24_a3.id, (r) => r?.arms?.haiku);
  chk("V24-3 결정모델이 넣음 → decision primary · haiku compare(Haiku 1회)",
    v24_a3.pending === false && v24_r3?.arms?.decision?.role === "primary" && v24_r3.arms.decision.status === "ok" && JSON.stringify(v24_r3.arms.decision.picked) === '["v-main","v-piece"]'
    && v24_r3.arms.haiku?.role === "compare" && v24_r3.arms.haiku.status === "ok" && Array.isArray(v24_r3.arms.haiku.picked) && v24_r3.arms.haiku.usage?.key === "workspace"
    && llm.length === 1 && llm[0].body.model === "claude-haiku-5-5" && v24_r3.judge === null, JSON.stringify([v24_r3, llm.map((c) => c.body.model)]));

  //  4 — Haiku 가 넣음(reader auto) · compare 1 · 결정모델 키 있음 → haiku primary · decision compare(두 모델).
  llm.length = 0; orCalls.length = 0;
  const v24_a4 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("auto", 1, 0) }, v24_armDeps());
  const v24_r4 = await v24_armsOf(v24_a4.id, (r) => r?.arms?.decision && r?.arms?.haiku);
  chk("V24-4 Haiku 가 넣음 → haiku primary · decision compare(결정모델 2호출)",
    v24_r4?.arms?.haiku?.role === "primary" && v24_r4.arms.haiku.status === "ok" && v24_r4.arms.decision?.role === "compare" && v24_r4.arms.decision.status === "ok"
    && orCalls.length === 2 && llm.length === 1, JSON.stringify([v24_r4, orCalls.length, llm.length]));

  //  5 — Haiku 가 넣음 · 결정모델 키 없음 → decision 칸 없음 · 추가 호출 0.
  llm.length = 0; orCalls.length = 0;
  const v24_a5 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("auto", 1, 0) }, v24_armDeps({ dkey: null }));
  const v24_r5 = await v24_armsOf(v24_a5.id, (r) => r?.arms?.haiku);
  await sleep(300);
  const v24_r5b = (await q(`SELECT arms FROM knowledge_recall_log WHERE id=$1`, [v24_a5.id]))[0];
  chk("V24-5 결정모델 키 없음 → decision 칸 없음 · 결정모델 호출 0 · Haiku 는 넣는 1회뿐",
    v24_r5?.arms?.haiku?.role === "primary" && !v24_r5b?.arms?.decision && orCalls.length === 0 && llm.length === 1, JSON.stringify([v24_r5b, orCalls.length, llm.length]));

  //  6 — 결정모델이 넣음 · API 키 없음 · 구독 토큰 있음 → haiku 칸 없음 · 구독 토큰을 안 읽는다.
  llm.length = 0; orCalls.length = 0;
  const v24_o6 = { apiKey: null };
  const v24_a6 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("decision", 1, 0) }, v24_armDeps(v24_o6));
  await sleep(400);
  const v24_r6 = (await q(`SELECT arms FROM knowledge_recall_log WHERE id=$1`, [v24_a6.id]))[0];
  chk("V24-6 API 키 없음 → haiku 비교 없음 · 구성원 구독 토큰 0회",
    v24_a6.pending === false && v24_r6?.arms?.decision?.role === "primary" && !v24_r6.arms.haiku && (v24_o6.tokenReads ?? 0) === 0 && llm.length === 0, JSON.stringify([v24_r6, v24_o6, llm.length]));

  //  7 — compare 0 → 비교 호출 0 · compare 칸 없음.
  llm.length = 0; orCalls.length = 0;
  const v24_a7 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("decision", 0, 0) }, v24_armDeps());
  await sleep(400);
  const v24_r7 = (await q(`SELECT arms, judge FROM knowledge_recall_log WHERE id=$1`, [v24_a7.id]))[0];
  chk("V24-7 compare 0 → 비교 없음(Haiku 0회) · judge 없음", v24_a7.pending === false && v24_r7?.arms?.decision?.role === "primary" && !v24_r7.arms.haiku && v24_r7.judge === null && llm.length === 0, JSON.stringify([v24_r7, llm.length]));

  //  8 — 비교 Haiku 가 500 → haiku={compare, failed, error}.
  llm.length = 0; llmFail = true;
  const v24_a8 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("decision", 1, 0) }, v24_armDeps());
  const v24_r8 = await v24_armsOf(v24_a8.id, (r) => r?.arms?.haiku);
  llmFail = false;
  chk("V24-8 비교가 실패하면 failed · 사유", v24_r8?.arms?.haiku?.role === "compare" && v24_r8.arms.haiku.status === "failed" && v24_r8.arms.haiku.error && v24_r8.arms.haiku.picked.length === 0, JSON.stringify(v24_r8?.arms?.haiku));

  //  9 — judge 1 → Sonnet 으로 후보 전부 + 지금 소환만의 것 채점.
  llm.length = 0;
  const v24_extraV1 = async () => [{ name: "v-extra", title: "추가 문서", similarity: 0.7, snippet: "지금 소환만 고른 것" }, { name: "v-main", title: "메인 문서", similarity: 0.9, snippet: "겹침" }];
  const v24_a9 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("decision", 0, 1) }, v24_armDeps({ v1: v24_extraV1 }));
  const v24_r9 = await v24_armsOf(v24_a9.id, (r) => r?.judge);
  const v24_sc9 = v24_r9?.judge?.scores ?? {};
  chk("V24-9 판정 — Sonnet · 첫 단계 후보 15 + 지금 소환만의 것 1 · 사용량 출처",
    v24_r9?.judge?.model === "claude-sonnet-5-5" && v24_r9.judge.status === "ok" && Object.keys(v24_sc9).length === 16 && v24_sc9["v-extra"] !== undefined && v24_sc9["v-main"] === 90
    && v24_r9.judge.usage?.key === "workspace" && llm.length === 1 && llm[0].body.model === "claude-sonnet-5-5" && !v24_r9.arms?.haiku, JSON.stringify([Object.keys(v24_sc9).length, v24_sc9["v-extra"], v24_sc9["v-main"], llm.map((c) => c.body.model)]));

  //  10 — judge 0 → 판정 없음.
  llm.length = 0;
  const v24_a10 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("decision", 0, 0) }, v24_armDeps({ v1: v24_extraV1 }));
  await sleep(400);
  const v24_r10 = (await q(`SELECT judge FROM knowledge_recall_log WHERE id=$1`, [v24_a10.id]))[0];
  chk("V24-10 judge 0 → 판정 없음 · 호출 0", v24_r10?.judge === null && llm.length === 0, JSON.stringify([v24_r10, llm.length]));

  //  11 — judge 1 · API 키 없음 → 판정 없음 · 요청은 정상.
  llm.length = 0;
  const v24_a11 = await v2.startRecallV2On({ ...base, mode: "on", cfg: v24_cfgA("decision", 0, 1) }, v24_armDeps({ apiKey: null, v1: v24_extraV1 }));
  await sleep(400);
  const v24_r11 = (await q(`SELECT judge, status FROM knowledge_recall_log WHERE id=$1`, [v24_a11.id]))[0];
  chk("V24-11 API 키 없으면 판정 안 함 · 요청은 done", v24_a11.pending === false && v24_r11?.judge === null && v24_r11?.status === "done" && llm.length === 0, JSON.stringify([v24_r11, llm.length]));

  //  12 — 입구의 v1 칸: on(뒤에서 견주기) · shadow(넣은 것).
  await setMemberSecret(GATEWAY_OWNER, "openrouter_api_key", "", { secret: "sk-or-pgt-not-real" }, "pgt");
  await set({ mode: "on", reader: "decision", compare_rate: 0, judge_rate: 0 });
  fresh();
  const v24_h12 = await recall({ text: REQ, defer: true });
  const v24_r12 = await v24_armsOf(v24_h12.recall_id, (r) => r?.arms?.v1);
  await set({ mode: "shadow", reader: "none" });
  fresh();
  await recall({ text: REQ, defer: true });
  await sleep(150);
  const v24_sh12 = (await q(`SELECT id FROM knowledge_recall_log ORDER BY id DESC LIMIT 1`))[0];
  const v24_r12s = await v24_armsOf(Number(v24_sh12.id), (r) => r?.arms?.v1);
  chk("V24-12 v1 칸 — on 의 견주기 · shadow 의 넣은 것 모두 {baseline, picked, ms}",
    v24_r12?.arms?.v1?.role === "baseline" && Array.isArray(v24_r12.arms.v1.picked) && v24_r12.arms.v1.picked.length > 0 && Number.isFinite(v24_r12.arms.v1.ms)
    && v24_r12s?.arms?.v1?.role === "baseline" && Array.isArray(v24_r12s.arms.v1.picked) && Number.isFinite(v24_r12s.arms.v1.ms), JSON.stringify([v24_r12?.arms?.v1, v24_r12s?.arms?.v1]));

  //  13 — 요청 글 · 대화 글자가 어디에도 없다(arms · judge 포함 줄 전체).
  const v24_ctx13 = "[사용자] 아주특이한대화글자열";
  const v24_a13 = await v2.startRecallV2On({ ...base, ctx: v24_ctx13, mode: "on", cfg: v24_cfgA("decision", 1, 1) }, v24_armDeps({ v1: v24_extraV1 }));
  const v24_r13 = await v24_armsOf(v24_a13.id, (r) => r?.arms?.haiku && r?.judge, 6000);
  const v24_all13 = JSON.stringify((await q(`SELECT to_jsonb(v24_k) AS v24_row FROM knowledge_recall_log v24_k WHERE id=$1`, [v24_a13.id]))[0]);
  chk("V24-13 기록에 요청 글 · 대화가 없다(비교 · 판정까지)", !!v24_r13?.judge && !!v24_r13?.arms?.haiku && !v24_all13.includes("희귀낱말다라") && !v24_all13.includes("아주특이한대화글자열") && !v24_all13.includes("가".repeat(40)), v24_all13.slice(0, 300));

  //  17 — 일반 구성원이 품질 도구를 부른다 · 숫자만.
  const v24_qual = await cap("knowledge_recall_quality").handler({ days: 7 }, { userId: BOB, scopes: ["memory"] }, { source: "web" });
  const v24_qs = JSON.stringify(v24_qual);
  chk("V24-17 knowledge_recall_quality — 구성원 · 방식별 숫자 · 지식 이름 없음",
    v24_qual?.arms?.decision?.rows > 0 && v24_qual.arms.haiku.rows > 0 && v24_qual.arms.v1.rows > 0 && v24_qual.judged_rows >= 2 && typeof v24_qual.agreement?.haiku_decision?.rows === "number"
    && !/v-main|v-piece|v-lex|v-extra/.test(v24_qs) && cap("knowledge_recall_quality").scope === "memory", v24_qs.slice(0, 400));

  //  18 — arms · judge 칸이 없는 DB 에서도 기록이 던지지 않는다.
  await q(`ALTER TABLE knowledge_recall_log RENAME COLUMN arms TO arms_hidden`);
  let v24_thrown = null;
  try { await store.saveArm(v24_a13.id, "v1", { role: "baseline", status: "ok", picked: [], ms: 1 }); } catch (e) { v24_thrown = e; }
  finally { await q(`ALTER TABLE knowledge_recall_log RENAME COLUMN arms_hidden TO arms`); }
  chk("V24-18 칸이 없는 DB — saveArm 이 던지지 않는다", v24_thrown === null, String(v24_thrown?.message));

  await set({ mode: "off", reader: "none", compare_rate: 0, judge_rate: 0 });
  fresh();

  // ── V15 기록 ──
  const old = await store.openRecallAttempt({ member: AMY, session: null, mode: "on" });
  await q(`UPDATE knowledge_recall_log SET ts = now() - interval '5 minutes' WHERE id=$1`, [old]);
  chk("V15 오래 진행 중인 줄은 실패로 읽는다", (await store.getRecallAttempt(old, AMY)).status === "failed");
  await q(`UPDATE knowledge_recall_log SET ts = now() - interval '91 days' WHERE id=$1`, [old]);
  chk("V15 90일 지난 줄을 지운다", (await store.reapRecallLog()) === 1 && (await q(`SELECT 1 FROM knowledge_recall_log WHERE id=$1`, [old])).length === 0);
  const st = await store.recallV2Stats(7);
  chk("V15 요약이 센다(모드 · 읽는 모델 · 넘긴 수)", st.requests >= 8 && st.by_mode.on >= 1 && st.by_mode.shadow >= 1 && st.by_reader.api_key >= 1 && st.delivered >= 2 && st.reader_failed >= 1, JSON.stringify(st));
} catch (e) {
  fail++; console.error("FAIL (예외)", e?.stack || e);
} finally {
  await itemsPool.end().catch(() => {});
  emb.close(); anth.close(); orsrv.close();
  const su2 = new pg.Client({ connectionString: BASE }); await su2.connect();
  await su2.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su2.end(); await su.end();
}
console.log(`recall-v2 pg tests: ${pass} passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
