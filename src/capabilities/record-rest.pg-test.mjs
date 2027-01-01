// 에이전트 기록(#5827) — 판정이 «실제 HTTP 길» 에서 사람에게만 열리는가. 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/capabilities/record-rest.pg-test.mjs
//
//  왜 따로인가: record-identity.pg-test 는 주체(LivelyUser)를 손으로 지어 판정 함수에 넣는다. 여기는 진짜 Express(registerWebUi)와 진짜 토큰 검증기(BearerVerifier)에
//   저장소가 구운 토큰으로 요청한다 — 검증기가 만들어 주는 주체의 꼴(tokenSource · 토큰 지문)과 REST 가 넘기는 화면 표식이 판정 함수의 가정과 맞는지를 잰다.
//   이게 틀리면: 데스크톱 앱(로그인 토큰 + 화면 표식)에서 사람이 판정하지 못하거나, 세션 토큰 · 화면 표식 없는 스크립트가 판정한다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   R1  읽기 — 로그인 토큰으로 에이전트 목록 · 판정함이 열린다(판정함에 그 변경안이 있다)
//   R2  토큰 없이 판정 → 401
//   R3  같은 구성원의 세션 토큰(session-mcp:…)에 화면 표식을 달아 판정 → 403 human_only · 변경안 그대로
//   R4  로그인 토큰인데 화면 표식 없이 판정(스크립트) → 403 human_only
//   R5  판정 주체가 아닌 사람이 로그인 토큰 + 화면 표식으로 판정 → 403 not_judge
//   R6  정의에 없는 입력 → 400 · 경로의 번호가 수가 아님 → 400 · 변경안 그대로
//   R7  판정 주체가 로그인 토큰 + 화면 표식으로 판정(데스크톱 앱의 길) → 200 반영 · 믿음의 판이 열린다 · 판정함에서 빠진다
//   R8  관리자가 아닌 사람이 판정함을 전체로 읽기(?all=true) → 403 · 관리자는 200
import "../../scripts/test-apps-root.mjs";
import "../../scripts/test-tmux-isolation.mjs";   // 터미널 모듈보다 먼저 — 시험이 실제 tmux 자리를 건드리지 않게
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { oldRecords } from "../v6/record/testdata/old-records.mjs";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_record_rest_5827";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-rest-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER"]) delete process.env[k];

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { mintToken } = await import(`${D}/org/store/tokens.js`);
const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
const { registerWebUi } = await import(`${D}/web.js`);
await import(`${D}/capabilities/record.js`);
const record = await import(`${D}/v6/record/index.js`);
const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
await setAgentRecordEnabled(true, "pgt", "pgt");   // 에이전트 기록은 워크스페이스마다 켠다(기본 꺼짐). 여기는 켜진 워크스페이스의 판정 길을 잰다 — 꺼진 쪽은 record-switch.pg-test.mjs.

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const OWNER = "rr-owner", GROWTH = "rr-growth", OTHER = "rr-other";
let server;

try {
  const scopes = ["items", "context", "memory"];
  await upsertMember({ id: OWNER, display_name: "관리자", state: "active", scopes: [...scopes, "admin"] }, "pgt");
  await upsertMember({ id: GROWTH, display_name: "책임자", state: "active", scopes }, "pgt");
  await upsertMember({ id: OTHER, display_name: "다른 사람", state: "active", scopes }, "pgt");
  const mint = async (member, label, sc = scopes) => (await mintToken({ userId: member, memberId: member, scopes: sc, label }, "pgt")).token;
  const loginG = await mint(GROWTH, "device-cli"), sessG = await mint(GROWTH, "session-mcp:box-rr-1"), loginO = await mint(OTHER, "device-cli"), loginA = await mint(OWNER, "device-cli", [...scopes, "admin"]);

  // 준비(서비스로 직접) — 에이전트 하나와, 그 에이전트가 낸 믿음의 후보(판정 주체 = 책임자)
  await record.call("agent_define", { surface: "web", member: OWNER, admin: true }, { key: "rr-alpha", name: "알파", sponsor_member: GROWTH, stage: "working", charter_md: "전환을 맡는다", reason: "준비", apply: true });
  const proposed = await oldRecords((text, params) => itemsPool.query(text, params)).belief({ surface: "mcp", member: GROWTH, agent: "rr-alpha", agent_job_id: 1 }, { slot: { question: "무엇이 전환을 깎나", kind: "causal" }, claim: "가격이다", confidence: 0.4,
    origin: "agent_inference", evidence: [{ kind: "rationale", stance: "support", body: "추론" }], reason: "준비" });
  const cr = proposed.change_request_id, waits = await record.call("change_get", { surface: "web", member: GROWTH }, { id: cr });
  const crStatus = async () => (await itemsPool.query(`SELECT status FROM change_request WHERE id=$1`, [cr])).rows[0].status;
  chk("준비 — 에이전트가 낸 변경안이 책임자의 판정을 기다린다", waits.status === "proposed" && waits.judge === GROWTH && Number.isSafeInteger(cr), waits);

  // ── 진짜 Express · 진짜 토큰 검증기 ──
  const app = express(); app.use(express.json());
  registerWebUi(app, new BearerVerifier());
  server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const call = async (method, p, tok, body, mark = true) => {
    const headers = { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(mark ? { "x-lively-client": "web-ui" } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* 본문이 JSON 이 아님 */ }
    return { status: res.status, json, text: text.slice(0, 300) };
  };
  const judge = (tok, body = { action: "approve" }, mark = true, id = cr) => call("POST", `/api/ui/record/changes/${id}/judge`, tok, body, mark);

  const list = await call("GET", "/api/ui/record/agents", loginG), inbox0 = await call("GET", "/api/ui/record/inbox", loginG);
  chk("R1 로그인 토큰으로 에이전트 목록 · 판정함이 열리고 그 변경안이 판정함에 있다", list.status === 200 && list.json?.agents?.some((a) => a.key === "rr-alpha") && inbox0.status === 200 && inbox0.json?.to_judge?.some((x) => x.id === cr), [list.status, inbox0.status, inbox0.text]);
  const r2 = await judge(null);
  chk("R2 토큰 없이 판정하지 못한다", r2.status === 401 && (await crStatus()) === "proposed", r2);
  const r3 = await judge(sessG);
  chk("R3 세션 토큰은 화면 표식을 달아도 판정하지 못한다", r3.status === 403 && r3.json?.code === "human_only" && (await crStatus()) === "proposed", r3);
  const r4 = await judge(loginG, { action: "approve" }, false);
  chk("R4 로그인 토큰이어도 화면 표식이 없으면(스크립트) 판정하지 못한다", r4.status === 403 && r4.json?.code === "human_only" && (await crStatus()) === "proposed", r4);
  const r5 = await judge(loginO);
  chk("R5 판정 주체가 아닌 사람은 판정하지 못한다", r5.status === 403 && r5.json?.code === "not_judge" && (await crStatus()) === "proposed", r5);
  const r6a = await judge(loginG, { action: "approve", foo: 1 }), r6b = await judge(loginG, { action: "approve" }, true, "abc");
  chk("R6 정의에 없는 입력 · 수가 아닌 번호는 400 이고 변경안은 그대로다", r6a.status === 400 && r6b.status === 400 && (await crStatus()) === "proposed", [r6a, r6b]);
  const r7 = await judge(loginG);
  const open = (await itemsPool.query(`SELECT v.claim FROM belief_version v WHERE v.belief_id=$1 AND v.valid_to IS NULL`, [proposed.belief_id])).rows;
  const inbox1 = await call("GET", "/api/ui/record/inbox", loginG);
  chk("R7 판정 주체가 로그인 토큰 + 화면 표식으로 판정하면 반영된다(데스크톱 앱의 길)", r7.status === 200 && r7.json?.status === "applied" && (await crStatus()) === "applied" && open.length === 1 && open[0].claim === "가격이다"
    && inbox1.json?.to_judge?.every((x) => x.id !== cr), [r7, open]);
  const r8a = await call("GET", "/api/ui/record/inbox?all=true", loginG), r8b = await call("GET", "/api/ui/record/inbox?all=true", loginA);
  chk("R8 판정함의 전체 보기는 관리자만", r8a.status === 403 && r8a.json?.code === "forbidden" && r8b.status === 200 && Array.isArray(r8b.json?.to_judge), [r8a, r8b.status]);
} catch (e) {
  fail++; console.error(`FAIL 예외 — ${e?.stack ?? e}`);
} finally {
  if (server) await new Promise((r) => server.close(r));
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
