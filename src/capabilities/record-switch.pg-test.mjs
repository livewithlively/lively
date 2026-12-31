// 에이전트 기록(#5827)의 워크스페이스 스위치 — 꺼진 워크스페이스가 이 기능이 들어오기 전과 같은가, 켜면 그 워크스페이스에서만 서는가.
//  실제 Postgres 필요(run-tests --pg 가 자동 수집).   npm run build && ITEMS_DATABASE_URL=... node src/capabilities/record-switch.pg-test.mjs
//
//  진짜 Express(registerWebUi · registerMcpTransport)와 진짜 토큰 검증기에 저장소가 구운 토큰으로 요청한다 — 세션의 도구 목록은 /mcp 의 tools/list 로,
//   기록의 주소는 정의(record-spec)에 있는 주소 전부를 한 번씩 쳐서 잰다.
//  이게 틀리면: 머지된 코드가 일일 반영으로 배포되면서 다른 워크스페이스와 셀프호스팅에 써 보지 않은 도구 서른 개와 앱이 뜬다. 또는 켠 워크스페이스에서 서지 않는다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   W1  새 DB → 켜짐(#6666 — 모든 워크스페이스에 켠다). 설정 표에 칸이 없는 DB · 표가 없는 DB → 꺼짐으로 읽힌다(오류 없음) · 스키마를 다시 올리면 칸이 붙는다(옛 DB 를 올리는 길)
//   W2  설정 행이 없는 워크스페이스 → 켜짐 · 끄면 행이 생기고 감사 기록 한 줄
//   W3  꺼짐: 기록의 주소 전부(정의에 있는 것 전부) → 404 · DB 에 쓰인 것 없음 · 입력이 틀려도(모르는 이름 · 수가 아닌 번호 · 선언에 없는 값) 404 다(켜져 있으면 400)
//   W4  꺼짐: 세션의 도구 목록 → 기록 도구 0개 · 다른 도구는 그대로
//   W5  꺼짐: 내 정보 → agent_record = false · 「에이전트」 앱은 켜진 채이고 그 안의 세션 · 지난 세션 · 자동화가 열린다(#6933) — 담당(agents)만 닫힌다
//   W6  꺼짐: 관리 화면의 도구 목록 · 자동 승인 목록 → 기록 도구 없음
//   W7  꺼짐: 빌트인 앱 시딩 → 세션 화면이 든 필수 앱이라 agent-record 도 깔린다(#6933) · 스위치는 꺼진 채다
//   W8  꺼짐: 자율 실행의 금지 도구 → 금지 결정권에 도구가 묶여 있어도 빈 목록
//   W9  켜기: 관리자가 아닌 구성원 → 403 · 그대로 꺼짐
//   W10 켜기: 앱의 자격(관리자 권한이 실려 있어도) → 거절 · 그대로 꺼짐
//   W11 켜기: 관리자 → 200 · 켜짐 · 감사 기록 한 줄 · agent-record 앱 행이 없던 곳이면 생긴다
//   W11b 켰는데 앱 패키지를 깔지 못함(패키지 폴더가 없는 배포) → 스위치는 켜지고 기록의 주소가 열린다 · 앱은 «failed» 로 답한다(«그대로» 가 아니다)
//   W12 켜짐: 기록의 주소 · 도구 목록 · 내 정보 · 관리 화면 · 자동 승인 · 금지 도구 → 전부 선다
//   W13 켜짐: 관리자가 기록 도구 하나를 따로 꺼 둠 → 그 도구만 목록에 없다
//   W11c 켜면 기본 에이전트가 하나 선다(#6666) — 책임자는 켠 관리자 · 껐다 켜도 늘지 않는다
//   W14 켰다가 끔 → 기록의 행 수 그대로 · 주소 404 · 도구 0개 · 다시 켜면 읽힌다
//   W15 같은 값으로 다시 저장 → changed=false · 감사 기록이 늘지 않는다
//   W16 enabled 가 불이 아님(문자열 · 없음) → 400 · 그대로
//   W17 스위치 읽기 실패(칸 · 표 없음이 아닌 오류) → 읽는 함수는 던진다 · 화면용 읽기는 꺼짐으로 접는다 · 금지 도구 읽기도 던진다
//   W21 다른 워크스페이스의 값은 읽히지 않는다 — 다른 워크스페이스가 꺼져 있어도 이 워크스페이스는 켜짐이고, 이 워크스페이스를 꺼도 다른 워크스페이스는 기본값(켜짐)이다
//   W22 「애자일」 은 제 스위치가 따로 있다(#6666) — 기본은 켜짐(#6805): 내 정보 true · 계획 도구 열둘이 세션에 선다 · 슬랙에서 가져오기 주소가 열린다
//   W23 관리자가 애자일만 끈다 → 내 정보 false · 계획 도구 열둘만 빠진다 · 주소는 404 · 감사 기록 한 줄 · 에이전트 스위치는 그대로. 불이 아닌 값은 400
//   W24 애자일이 켜진 채 에이전트를 끄면 애자일도 꺼짐으로 읽힌다(계획의 기록이 함께 닫힌다)
//   W26 예전에 앱 등록부에서 끈 agent-record(#6933) → 담당만 닫히고 다른 화면은 열린다 · 정비가 꺼 둔 값을 덮지 않는다 · 스위치를 켜면 함께 켜진다 · 같은 이름의 웍스 앱은 건드리지 않는다
//   W27 agile 만 보냄 → 에이전트 스위치는 그대로 · 등록부에서 끈 애자일 행도 함께 켜진다
//   W25 설정 행이 없는 워크스페이스에서 애자일을 끔 → 바뀐 것으로 치고 감사 기록이 남는다(직접 끈 것을 뒤에 알아본다) · 다른 워크스페이스는 그대로
import "../../scripts/test-apps-root.mjs";
import "../../scripts/test-tmux-isolation.mjs";   // 터미널 모듈보다 먼저 — 시험이 실제 tmux 자리를 건드리지 않게
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_record_switch_5827";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-switch-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool, installTenantResolver, clearTenantResolver } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { mintToken } = await import(`${D}/org/store/tokens.js`);
const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
const { bearerWithResourceMetadata } = await import(`${D}/auth/http-auth.js`);
const { registerWebUi } = await import(`${D}/web.js`);
const { registerMcpTransport } = await import(`${D}/boot/mcp-transport.js`);
const { buildToolCandidates } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
const { RECORD_TOOL_SPECS, RECORD_MCP_TOOL_NAMES } = await import(`${D}/capabilities/record-spec.js`);
const { recordSwitchCapabilities } = await import(`${D}/capabilities/record-switch.js`);
const { agentRecordEnabled, agentRecordEnabledSafe, agileEnabled, isAgileTool, recordSessionApplyEnabled, setAgentRecordEnabled, setAgileEnabled } = await import(`${D}/v6/record/enabled.js`);
const { deniedToolsOfJob, forbiddenToolsOfAgent } = await import(`${D}/v6/record/denied-tools.js`);
const { listAutoApproveToolIds } = await import(`${D}/org/delivery/auto-approve.js`);
const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
const { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`);
const { withTenant, currentTenant } = await import(`${D}/org/tenant-context.js`);
const record = await import(`${D}/v6/record/index.js`);
await (await import(`${D}/apps/builtin-tools.js`)).joinAppTools();   // 애자일의 도구는 앱이 얹는다
setToolCandidates(buildToolCandidates());   // 부팅(index.ts)이 하는 주입 — 관리 화면의 도구 목록이 이것을 읽는다

let pass = 0, fail = 0;
//  서버의 비동기 핸들러가 던지면(예: 세션의 도구 목록을 짓다가) 프로세스가 말없이 죽는다 — 무엇 때문인지 남기고 끝낸다.
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절(서버의 핸들러가 던졌다) — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const OWNER = "sw-owner", MEMBER = "sw-member", APP = "sw-app";
const REC = new Set(RECORD_MCP_TOOL_NAMES);
let server;

try {
  // ── W1 칸 · 표가 없는 DB ──
  chk("★ W1 새로 올린 DB 는 켜짐이다(기본값) · 애자일도 켜짐이다", (await agentRecordEnabled()) === true && (await agileEnabled()) === true);
  await itemsPool.query(`ALTER TABLE org_runtime_config DROP COLUMN agile`);
  chk("W1 애자일 칸만 아직 없는 DB(롤 창)에서는 에이전트 스위치를 따른다 — 쓰던 곳에서 앱이 사라지지 않게", (await agileEnabled()) === true);
  await itemsPool.query(`ALTER TABLE org_runtime_config DROP COLUMN agent_record`);
  chk("W1 두 칸이 다 없으면 애자일도 꺼짐이다", (await agileEnabled()) === false);
  let noColumn = null; try { noColumn = await agentRecordEnabled(); } catch (e) { noColumn = `던짐: ${e.message}`; }
  chk("W1 설정 표에 칸이 없는 DB(이 기능이 올라오기 전)는 꺼짐으로 읽힌다 — 던지지 않는다", noColumn === false, noColumn);
  await itemsPool.query(`ALTER TABLE org_runtime_config RENAME TO org_runtime_config_gone`);
  let noTable = null; try { noTable = await agentRecordEnabled(); } catch (e) { noTable = `던짐: ${e.message}`; }
  await itemsPool.query(`ALTER TABLE org_runtime_config_gone RENAME TO org_runtime_config`);
  chk("W1 설정 표가 없는 DB 도 꺼짐으로 읽힌다 — 던지지 않는다", noTable === false, noTable);
  await initAllSchemas({ quiet: true });
  const col = (await itemsPool.query(`SELECT data_type, column_default, is_nullable FROM information_schema.columns WHERE table_name='org_runtime_config' AND column_name='agent_record'`)).rows[0];
  chk("W1 스키마를 다시 올리면 칸이 붙는다 — 불 · 기본 true · 비지 않음(옛 DB 를 올리는 길)", col?.data_type === "boolean" && col?.column_default === "true" && col?.is_nullable === "NO" && (await agentRecordEnabled()) === true, col);

  // ── W2 설정 행이 없는 워크스페이스 ──
  await itemsPool.query(`DELETE FROM org_runtime_config`);
  chk("★ W2 설정 행이 없는 워크스페이스는 켜짐이다 · 애자일도 켜짐이다", (await agentRecordEnabled()) === true && (await agileEnabled()) === true && (await itemsPool.query(`SELECT 1 FROM org_runtime_config`)).rowCount === 0);

  // ── 준비 — 구성원 · 토큰 · 기록(서비스로 직접: 꺼져 있어도 표는 있다) ──
  const scopes = ["items", "context", "memory"], adminScopes = [...scopes, "admin", "runtime"];
  await upsertMember({ id: OWNER, display_name: "관리자", state: "active", scopes: adminScopes }, "pgt");
  await upsertMember({ id: MEMBER, display_name: "구성원", state: "active", scopes }, "pgt");
  const mint = async (member, label, sc, extra = {}) => (await mintToken({ userId: member, memberId: member, scopes: sc, label, ...extra }, "pgt")).token;
  const loginA = await mint(OWNER, "device-cli", adminScopes), loginM = await mint(MEMBER, "device-cli", scopes);
  const appTok = await mint(OWNER, "app:sw-app", adminScopes, { appId: APP });
  await record.call("agent_define", { surface: "web", member: OWNER, admin: true }, { key: "sw-alpha", name: "알파", sponsor_member: MEMBER, stage: "working", charter_md: "전환을 맡는다", reason: "준비", apply: true });
  //  #5827 1단계 — «돌리는 앱» 입력은 없어졌다. 앱에 묶인 옛 에이전트(1단계 전의 자료)로 심는다 — 명시한 담당의 금지 도구만 뺀다.
  await itemsPool.query(`UPDATE agent SET app_id = $1 WHERE key = 'sw-alpha'`, [APP]);
  const right = await record.call("right_propose", { surface: "web", member: MEMBER }, { agent: "sw-alpha", area: "refund", tier: "forbidden", limits: { tools: ["refund_issue"] }, basis_md: "환불은 재무가 정한다", reason: "준비", apply: true });
  const forbidden = await forbiddenToolsOfAgent("sw-alpha");
  chk("준비 — 그 앱의 에이전트에 금지된 결정 유형이 있고 도구가 묶여 있다", JSON.stringify(forbidden) === JSON.stringify(["refund_issue"]), [right, forbidden]);
  const rowsNow = async () => (await itemsPool.query(`SELECT (SELECT count(*)::int FROM agent) AS agents, (SELECT count(*)::int FROM decision_right) AS rights, (SELECT count(*)::int FROM change_request) AS changes`)).rows[0];
  const rows0 = await rowsNow();
  const audits = async () => (await itemsPool.query(`SELECT count(*)::int AS n FROM org_content_audit WHERE entity='org_runtime_config' AND after::text LIKE '%agent_record%'`)).rows[0].n;

  // ── 빌트인 앱 자리 — 실제 agent-record 패키지와 보통 빌트인 하나 ──
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-builtin-"));
  fs.cpSync(path.join(REPO, "apps", "builtin", "agent-record"), path.join(FIX, "agent-record"), { recursive: true });
  fs.mkdirSync(path.join(FIX, "sw-plain"));
  fs.writeFileSync(path.join(FIX, "sw-plain", "lively-app.json"), JSON.stringify({ id: "sw-plain", title: "보통 앱", version: "1.0.0", permissions: { scopes: [], tools: [] } }));
  setBuiltinAppsRootForTest(FIX);
  const appIds = async () => (await itemsPool.query(`SELECT id FROM org_app ORDER BY id`)).rows.map((r) => r.id);

  // ── 진짜 Express · 진짜 토큰 검증기 ──
  const app = express(); app.use(express.json());
  const verifier = new BearerVerifier();
  registerMcpTransport(app, bearerWithResourceMetadata(verifier));
  registerWebUi(app, verifier);
  server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const call = async (method, p, tok, body) => {
    const headers = { ...(tok ? { authorization: `Bearer ${tok}` } : {}), "x-lively-client": "web-ui", ...(body ? { "content-type": "application/json" } : {}) };
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* 본문이 JSON 이 아님 */ }
    return { status: res.status, json, text: text.slice(0, 240) };
  };
  //  세션의 도구 목록 — /mcp 에 tools/list 를 그대로 묻는다(무상태 모드: 요청마다 새 서버).
  const toolNames = async (tok) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data: "));
    let msg = null; try { msg = JSON.parse(line ? line.slice(6) : text); } catch { /* 아래에서 빈 목록으로 드러난다 */ }
    return { status: res.status, names: (msg?.result?.tools ?? []).map((t) => t.name), raw: text.slice(0, 200) };
  };
  const setSwitch = (tok, body) => call("POST", "/api/ui/org/agent-record", tok, body);
  //  정의에 있는 기록의 주소 전부 — 경로의 자리표는 값으로 채운다.
  const routes = RECORD_TOOL_SPECS.filter((s) => s.rest).map((s) => ({ name: s.name, method: s.rest.method, path: s.rest.path.replace(/:agent\b/g, "sw-alpha").replace(/:[a-z_]+/g, "1") }));
  //  «켜져 있지 않다» 의 404(code not_enabled)와 «그 번호의 기록이 없다» 의 404(code not_found)는 본문의 code 로 가른다.
  const hitAll = async () => { const out = []; for (const r of routes) { const res = await call(r.method, r.path, loginA, r.method === "POST" ? {} : undefined); out.push({ ...r, status: res.status, code: res.json?.code ?? null }); } return out; };
  const closed = (r) => r.status === 404 && r.code === "not_enabled";

  // ══════════ 꺼짐(관리자가 끈 워크스페이스) ══════════
  const turnedOff = await setAgentRecordEnabled(false, OWNER, "pgt"), baseAudits = await audits();
  chk("W2 행이 없던 워크스페이스를 끄면 행이 생기고 감사 기록이 한 줄 남는다(직접 끈 것을 뒤에 알아본다)", turnedOff.changed === true && baseAudits === 1 && (await itemsPool.query(`SELECT agent_record FROM org_runtime_config WHERE id=1`)).rows[0]?.agent_record === false, [turnedOff, baseAudits]);
  const off = await hitAll();
  chk("W3 꺼짐 — 정의에 있는 기록의 주소가 전부 404 다(«켜져 있지 않다»)", routes.length === RECORD_TOOL_SPECS.length && routes.length >= 30 && off.every(closed), off.filter((r) => !closed(r)));
  const offOne = await call("GET", "/api/ui/record/agents", loginA);
  chk("W3 꺼짐 — 404 의 본문이 «켜져 있지 않다» 를 말한다(code not_enabled)", offOne.status === 404 && offOne.json?.code === "not_enabled", offOne);
  chk("W3 꺼짐 — 주소를 전부 쳐도 기록에 쓰인 것이 없다", JSON.stringify(await rowsNow()) === JSON.stringify(rows0), [rows0, await rowsNow()]);
  //  입력이 틀린 요청 셋 — 모르는 입력 이름 · 수가 아닌 번호 · 선언에 없는 값. 주소가 «있다» 고 답하지 않는다.
  const badInputs = () => Promise.all([call("POST", "/api/ui/record/changes/1/judge", loginA, { action: "approve", foo: 1 }), call("GET", "/api/ui/record/goals/abc", loginA), call("POST", "/api/ui/record/rights/propose", loginA, { agent: "sw-alpha", area: "refund", tier: "없는 층" })]);
  const badOff = await badInputs();
  chk("W3 꺼짐 — 입력이 틀린 요청도 404 다(입력 꼴을 말하는 400 이 먼저 나가지 않는다)", badOff.every((r) => r.status === 404 && r.json?.code === "not_enabled"), badOff.map((r) => [r.status, r.json?.code ?? r.text.slice(0, 60)]));
  const t0 = await toolNames(loginA);
  chk("W4 꺼짐 — 세션의 도구 목록에 기록 도구가 하나도 없고 다른 도구는 그대로다", t0.status === 200 && t0.names.length > 50 && t0.names.includes("knowledge_search") && t0.names.includes("whoami") && !t0.names.some((n) => REC.has(n)), [t0.status, t0.names.length, t0.names.filter((n) => REC.has(n)), t0.raw]);
  const me0 = await call("GET", "/api/ui/me", loginA);
  chk("W5 꺼짐 — 내 정보의 agent_record 가 false 다", me0.status === 200 && me0.json?.agent_record === false, [me0.status, me0.json?.agent_record]);
  const agentApp = (me) => me.json?.product_apps?.find((p) => p.id === "agent-record");
  const screensOpen = (me, agents) => agentApp(me)?.enabled === true && JSON.stringify(agentApp(me).modules) === JSON.stringify({ "ai-session": true, archive: true, automation: true, agents });
  chk("★ W5 꺼짐 — 세션 · 지난 세션 · 자동화는 열린 채이고 담당 화면만 닫힌다", screensOpen(me0, false), agentApp(me0));
  const tools0 = await call("GET", "/api/ui/org/tools", loginA), auto0 = await listAutoApproveToolIds();
  chk("W6 꺼짐 — 관리 화면의 도구 목록 · 자동 승인 목록에 기록 도구가 없다(다른 도구는 있다)", tools0.status === 200 && tools0.json?.builtins?.length > 50 && !tools0.json.builtins.some((b) => REC.has(b.name))
    && auto0.includes("mcp__lively__knowledge_search") && !auto0.some((id) => REC.has(id.replace("mcp__lively__", ""))), [tools0.status, tools0.json?.builtins?.filter((b) => REC.has(b.name)).length, auto0.filter((id) => REC.has(id.replace("mcp__lively__", ""))).length]);
  const seed0 = await seedBuiltinApps();
  const me00 = await call("GET", "/api/ui/me", loginA);
  chk("★ W7 꺼짐 — 세션 화면이 든 agent-record 도 다른 빌트인과 함께 깔리고, 스위치와 담당 화면은 꺼진 채다", JSON.stringify(await appIds()) === JSON.stringify(["agent-record", "sw-plain"]) && seed0.seeded.includes("sw-plain") && seed0.seeded.includes("agent-record")
    && (await agentRecordEnabled()) === false && screensOpen(me00, false), [seed0, await appIds(), agentApp(me00)]);
  chk("W8 꺼짐 — 금지 결정권에 도구가 묶여 있어도 자율 실행에서 뺄 도구는 없다(종전 그대로)", JSON.stringify(await deniedToolsOfJob({app_id:APP,record_agent:"sw-alpha"})) === "[]", await deniedToolsOfJob({app_id:APP,record_agent:"sw-alpha"}));

  const w9 = await setSwitch(loginM, { enabled: true });
  chk("W9 관리자가 아닌 구성원은 켜지 못한다", w9.status === 403 && (await agentRecordEnabled()) === false, w9);
  const w10 = await setSwitch(appTok, { enabled: true });
  let direct = null; try { await recordSwitchCapabilities[0].handler({ enabled: true }, { userId: OWNER, scopes: adminScopes, appId: APP }, { source: "web" }); direct = "통과함"; } catch (e) { direct = e.status; }
  chk("W10 앱의 자격으로는 관리자 권한이 실려 있어도 켜지 못한다(주소로도 · 능력을 곧장 불러도)", [401, 403].includes(w10.status) && direct === 403 && (await agentRecordEnabled()) === false, [w10, direct]);
  const w16a = await setSwitch(loginA, { enabled: "true" }), w16b = await setSwitch(loginA, {});
  chk("W16 enabled 가 불이 아니면(문자열 · 없음) 400 이고 그대로 꺼짐이다", w16a.status === 400 && w16b.status === 400 && (await agentRecordEnabled()) === false && (await audits()) === baseAudits, [w16a, w16b]);

  // ══════════ 켰는데 앱 패키지를 깔지 못한 경우 — 스위치와 앱 설치는 따로다 ══════════
  await itemsPool.query(`DELETE FROM org_app WHERE id = 'agent-record'`);   // 앱 행이 아직 없는 워크스페이스
  const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-empty-"));
  setBuiltinAppsRootForTest(EMPTY);
  const onNoPkg = await setSwitch(loginA, { enabled: true }), openNoPkg = await call("GET", "/api/ui/record/agents", loginA);
  chk("W11b 앱 패키지를 깔지 못해도 스위치는 켜지고 기록의 주소가 열린다 — 앱은 «failed» 로 답한다", onNoPkg.status === 200 && onNoPkg.json?.enabled === true && onNoPkg.json?.changed === true && onNoPkg.json?.app === "failed"
    && openNoPkg.status === 200 && !(await appIds()).includes("agent-record"), [onNoPkg, openNoPkg.status, await appIds()]);
  await setSwitch(loginA, { enabled: false });
  setBuiltinAppsRootForTest(FIX);
  fs.rmSync(EMPTY, { recursive: true, force: true });
  const a0 = await audits();   // 여기까지의 감사 기록(처음 끔 + 위에서 켰다 껐다 = 3)

  // ══════════ 켬 ══════════
  const on = await setSwitch(loginA, { enabled: true });
  chk("W11 관리자가 켠다 — 켜짐 · 감사 기록 한 줄 · agent-record 앱 행이 생긴다", on.status === 200 && on.json?.enabled === true && on.json?.changed === true && on.json?.app === "installed"
    && (await agentRecordEnabled()) === true && a0 === baseAudits + 2 && (await audits()) === a0 + 1 && JSON.stringify(await appIds()) === JSON.stringify(["agent-record", "sw-plain"]), [on, a0, await audits(), await appIds()]);
  chk("W2 설정 행이 없던 워크스페이스에 행이 생겼다(다른 칸은 표의 기본값)", (await itemsPool.query(`SELECT agent_record, version FROM org_runtime_config WHERE id=1`)).rows[0]?.agent_record === true);
  const onAll = await hitAll();
  const agentsOn = await call("GET", "/api/ui/record/agents", loginA);
  chk("W12 켜짐 — 기록의 주소가 전부 열린다(«켜져 있지 않다» 가 하나도 없다 · 목록에 그 에이전트가 있다)", !onAll.some(closed) && onAll.some((r) => r.status === 200) && agentsOn.status === 200 && agentsOn.json?.agents?.some((a) => a.key === "sw-alpha"), [onAll.filter(closed), agentsOn.status]);
  const badOn = await badInputs();
  chk("W12 켜짐 — 입력이 틀린 요청은 종전처럼 거절된다(400 · 404 not_enabled 가 아니다)", badOn.every((r) => r.status === 400), badOn.map((r) => [r.status, r.json?.code ?? r.text.slice(0, 60)]));
  const t1 = await toolNames(loginA), me1 = await call("GET", "/api/ui/me", loginA), tools1 = await call("GET", "/api/ui/org/tools", loginA), auto1 = await listAutoApproveToolIds();
  const humanOnly = RECORD_TOOL_SPECS.filter((s) => s.face === "human").map((s) => s.name);
  const SESSION_AGENT_TOOLS = ["session_agent_attach", "session_agent_detach", "session_agent", "session_agents"];
  const SELF_SERVICE = ["agent_recommendations","agent_from_app","agent_triggers","agent_trigger_preview",
    "agent_trigger_set","agent_duties","agent_duty_preview","agent_duty_set"];
  const AGILE = RECORD_MCP_TOOL_NAMES.filter(isAgileTool);
  const original = RECORD_MCP_TOOL_NAMES.filter(n => !SELF_SERVICE.includes(n));
  const PERSONAL_MEMORY = ["agent_memory_pin", "agent_memory_history"];
  const REMOVED = ["belief_propose", "belief_evidence_add", "belief_evidence_mark", "principle_propose"];
  chk("W12 켜짐 — 이전 기록 40개·공통 원칙 내리기 1개·새 업무와 도구 8개·세션 담당 4개·기억 2개만 늘고 사람 전용 9개와 없앤 4개는 나오지 않는다",
    original.length===41 && new Set(original).size===41 && original.includes("principle_retire") && AGILE.length===12 &&
    RECORD_MCP_TOOL_NAMES.length===49 && new Set(RECORD_MCP_TOOL_NAMES).size===49 && !REMOVED.some(n => REC.has(n) || t1.names.includes(n)) &&
    SELF_SERVICE.every(n => REC.has(n)) && RECORD_MCP_TOOL_NAMES.every(n => t1.names.includes(n) && !t0.names.includes(n))
    && ["agent_memory_review","agent_memory_feedback","agent_memory_progress"].every(n=>!t0.names.includes(n) && !t1.names.includes(n))
    && [...SESSION_AGENT_TOOLS,...PERSONAL_MEMORY].every((n) => t1.names.includes(n) && !t0.names.includes(n)) && t1.names.length === t0.names.length + RECORD_MCP_TOOL_NAMES.length + SESSION_AGENT_TOOLS.length + PERSONAL_MEMORY.length
    && humanOnly.length === 10 && ["agent_connection_set","agent_handover","agent_retirement"].every((n) => humanOnly.includes(n)) && !humanOnly.some((n) => t1.names.includes(n) || REC.has(n)), [t1.names.length, t0.names.length, RECORD_MCP_TOOL_NAMES.filter((n) => !t1.names.includes(n)), humanOnly.filter((n) => t1.names.includes(n)), [...SESSION_AGENT_TOOLS,...PERSONAL_MEMORY].filter((n) => t0.names.includes(n) || !t1.names.includes(n))]);
  chk("W12 켜짐 — 내 정보 true · 관리 화면의 도구 목록 · 자동 승인 목록에 기록 도구가 있다", me1.json?.agent_record === true && RECORD_MCP_TOOL_NAMES.every((n) => tools1.json?.builtins?.some((b) => b.name === n)) && auto1.includes("mcp__lively__goal_get"), [me1.json?.agent_record, auto1.includes("mcp__lively__goal_get")]);
  chk("W12 켜짐 — 금지된 결정 유형에 묶인 도구가 자율 실행에서 빠진다", JSON.stringify(await deniedToolsOfJob({app_id:APP,record_agent:"sw-alpha"})) === JSON.stringify(["refund_issue"]) && JSON.stringify(await deniedToolsOfJob({app_id:APP,record_agent:null})) === "[]", await deniedToolsOfJob({app_id:APP,record_agent:"sw-alpha"}));
  const seed1 = await seedBuiltinApps();
  chk("W12 켜짐 — 부팅의 시딩이 agent-record 를 그대로 둔다(바뀐 것 없음 → 건너뜀 · 지우지 않는다)", seed1.skipped.includes("agent-record") && !seed1.retired.length && (await appIds()).includes("agent-record"), seed1);

  const offOneTool = await call("POST", "/api/ui/org/tool", loginA, { kind: "builtin", name: "goal_get", enabled: false });
  const t2 = await toolNames(loginA);
  chk("W13 켜짐 — 관리자가 따로 꺼 둔 기록 도구 하나만 목록에 없다(스위치가 덮어쓰지 않는다)", offOneTool.status === 200 && !t2.names.includes("goal_get") && t2.names.includes("goal_propose") && t2.names.filter((n) => REC.has(n)).length === RECORD_MCP_TOOL_NAMES.length - 1, [offOneTool, t2.names.filter((n) => REC.has(n)).length]);

  const again = await setSwitch(loginA, { enabled: true });
  chk("W15 같은 값으로 다시 저장하면 바뀐 것이 없다고 답하고 감사 기록이 늘지 않는다", again.status === 200 && again.json?.changed === false && again.json?.app === "unchanged" && (await audits()) === a0 + 1, [again, await audits()]);

  // ══════════ 애자일 — 제 스위치 ══════════
  const slackIn = (tok) => call("GET", "/api/ui/record/scrum/slack?channel=C1&from=2026-12-21&to=2026-12-21", tok), s0 = await slackIn(loginA);
  chk("★ W22 애자일은 기본이 켜짐이다 — 내 정보 true · 슬랙에서 가져오기의 주소가 열린다", me1.json?.agile === true && s0.json?.code !== "not_enabled", [me1.json?.agile, s0]);
  const badAgile = await setSwitch(loginA, { enabled: true, agile: "true" }), offAgile = await setSwitch(loginA, { enabled: true, agile: false });
  const tA = await toolNames(loginA), meA = await call("GET", "/api/ui/me", loginA), sA = await slackIn(loginA);
  const agileAudits = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_content_audit WHERE entity='org_runtime_config' AND after->'agile' = 'false'::jsonb`)).rows[0].n;
  chk("★ W23 관리자가 애자일만 끈다 — 계획 도구 열둘만 빠지고 내 정보가 false 다 · 슬랙에서 가져오기 404 · 에이전트 스위치는 그대로 · 감사 기록 한 줄 · 불이 아닌 값은 400", badAgile.status === 400 && offAgile.status === 200 && offAgile.json?.changed === false && !AGILE.some((n) => tA.names.includes(n)) && tA.names.length === t2.names.length - AGILE.length
    && meA.json?.agile === false && meA.json?.agent_record === true && sA.status === 404 && sA.json?.code === "not_enabled" && agileAudits === 1 && (await audits()) === a0 + 1, [badAgile.status, offAgile, AGILE.filter((n) => tA.names.includes(n)), [tA.names.length, t2.names.length], meA.json?.agile, sA, agileAudits]);
  await setSwitch(loginA, { enabled: true, agile: true });
  const agileBack = (await call("GET", "/api/ui/me", loginA)).json?.agile;
  await setSwitch(loginA, { enabled: false });
  const meOff = await call("GET", "/api/ui/me", loginA);
  chk("W24 애자일을 다시 켜면 돌아온다 · 에이전트를 끄면 애자일도 꺼짐으로 읽히고 에이전트를 켜면 함께 돌아온다", agileBack === true && meOff.json?.agent_record === false && meOff.json?.agile === false && (await setSwitch(loginA, { enabled: true })).json?.enabled === true && (await agileEnabled()) === true, [agileBack, meOff.json?.agent_record, meOff.json?.agile]);

  // ══════════ 예전에 앱 등록부에서 끈 값(#6933) ══════════
  const appRow = async (id) => (await itemsPool.query(`SELECT enabled, status, source->>'kind' AS kind FROM org_app WHERE id = $1`, [id])).rows[0];
  await itemsPool.query(`UPDATE org_app SET enabled = false WHERE id = 'agent-record'`);
  const seedOff = await seedBuiltinApps(), meRow = await call("GET", "/api/ui/me", loginA);
  chk("★ W26 앱 등록부에서 끈 에이전트 — 담당만 닫히고 세션 · 지난 세션 · 자동화는 열린다 · 정비가 꺼 둔 값을 덮지 않는다", screensOpen(meRow, false) && meRow.json?.agent_record === false && seedOff.skipped.includes("agent-record") && (await appRow("agent-record")).enabled === false, [agentApp(meRow), seedOff, await appRow("agent-record")]);
  const rowOn = await setSwitch(loginA, { enabled: true }), meRowOn = await call("GET", "/api/ui/me", loginA);
  chk("★ W26 스위치를 켜면 등록부의 꺼짐도 함께 풀려 담당 화면이 돌아온다", rowOn.status === 200 && rowOn.json?.changed === true && (await appRow("agent-record")).enabled === true && screensOpen(meRowOn, true) && meRowOn.json?.agent_record === true, [rowOn, agentApp(meRowOn)]);
  await itemsPool.query(`INSERT INTO org_app(id, title, manifest, source, status, enabled) VALUES('agile', '우리 애자일', '{}', '{"kind":"inline"}', 'active', false)`);
  const own = await setSwitch(loginA, { agile: true });
  chk("W26 같은 이름으로 만든 웍스 앱의 꺼짐은 그대로 둔다", own.status === 200 && (await appRow("agile")).enabled === false && (await appRow("agile")).kind === "inline", [own, await appRow("agile")]);
  await itemsPool.query(`UPDATE org_app SET source = '{"kind":"builtin"}' WHERE id = 'agile'`);
  await setSwitch(loginA, { enabled: false });
  const agileOnly = await setSwitch(loginA, { agile: true });
  chk("★ W27 agile 만 보내면 에이전트는 끈 채로 두고 애자일의 꺼짐만 푼다", agileOnly.status === 200 && agileOnly.json?.enabled === false && agileOnly.json?.changed === true && (await agentRecordEnabled()) === false && (await appRow("agile")).enabled === true, [agileOnly, await appRow("agile")]);
  const agileOff = await setSwitch(loginA, { agile: false });
  chk("W27 애자일만 끈다 — 에이전트 스위치를 따로 보내지 않아도 된다", agileOff.status === 200 && agileOff.json?.changed === true && agileOff.json?.agile === false && (await itemsPool.query(`SELECT agile FROM org_runtime_config WHERE id=1`)).rows[0].agile === false, agileOff);
  await setSwitch(loginA, { enabled: true });
  const agileOn = await setSwitch(loginA, { agile: true });
  chk("W27 저장한 뒤의 애자일 상태를 응답으로 알린다", agileOn.status === 200 && agileOn.json?.agile === true && agileOn.json?.enabled === true, agileOn);
  await itemsPool.query(`DELETE FROM org_app WHERE id = 'agile'`);
  const a1 = await audits();

  // ══════════ 다른 워크스페이스 ══════════
  //  워크스페이스 맥락을 쿼리에 거는 길을 켠다(멀티테넌트 배포의 부팅이 하는 주입 — db/client.ts). 맥락이 없으면 종전처럼 기본 워크스페이스다.
  const OTHER_WS = "11111111-1111-4111-8111-111111111111";
  installTenantResolver(() => currentTenant()?.id ?? null);
  await itemsPool.query(`INSERT INTO org_runtime_config(tenant_id, id, agent_record) VALUES($1, 1, false)`, [OTHER_WS]);
  chk("W21 다른 워크스페이스가 꺼져 있어도 이 워크스페이스는 켜짐이다", (await withTenant({ id: OTHER_WS, slug: "other" }, () => agentRecordEnabled())) === false && (await agentRecordEnabled()) === true);
  await itemsPool.query(`DELETE FROM org_runtime_config WHERE tenant_id = $1`, [OTHER_WS]);
  const inOther = (fn) => withTenant({ id: OTHER_WS, slug: "other" }, fn), offNoRow = await inOther(() => setAgileEnabled(false, OWNER, "pgt"));
  const otherAudits = (await itemsPool.query(`SELECT count(*)::int AS n FROM org_content_audit WHERE tenant_id = $1 AND after->'agile' = 'false'::jsonb`, [OTHER_WS])).rows[0].n;
  chk("★ W25 설정 행이 없는 워크스페이스에서 애자일을 꺼도 감사 기록이 남는다 · 이 워크스페이스는 켜진 채다", offNoRow.changed === true && otherAudits === 1 && (await inOther(agileEnabled)) === false && (await agileEnabled()) === true, [offNoRow, otherAudits]);
  await itemsPool.query(`DELETE FROM org_runtime_config WHERE tenant_id = $1`, [OTHER_WS]);

  // ══════════ S 관리자 세션의 바로 확정(#6107) — 사람이 화면에서만 켜고 끈다 ══════════
  const setApply = (tok, body) => call("POST", "/api/ui/org/record-session-apply", tok, body);
  const auditsApply = async () => (await itemsPool.query(`SELECT count(*)::int AS n FROM org_content_audit WHERE entity='org_runtime_config' AND after::text LIKE '%record_session_apply%'`)).rows[0].n;
  const sMe0 = await call("GET", "/api/ui/me", loginA);
  chk("S1 기본은 꺼짐 — 내 정보 record_session_apply=false · 읽는 함수도 false", sMe0.json?.record_session_apply === false && (await recordSessionApplyEnabled()) === false, sMe0.json?.record_session_apply);
  const sM = await setApply(loginM, { enabled: true }), sApp = await setApply(appTok, { enabled: true });
  chk("S2 관리자가 아니면 403 · 앱의 자격도 403 — 켜지지 않는다", sM.status === 403 && sApp.status === 403 && (await recordSessionApplyEnabled()) === false, [sM, sApp]);
  //  같은 관리자 토큰이라도 화면 표식이 없으면(스크립트 · AI 의 REST) 사람의 화면이 아니다 — AI 가 스스로 켜고 스스로 확정하는 길을 막는다.
  const sRaw = await fetch(`http://127.0.0.1:${port}/api/ui/org/record-session-apply`, { method: "POST", headers: { authorization: `Bearer ${loginA}`, "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });
  const sRawJson = await sRaw.json().catch(() => null);
  chk("S3 화면 표식이 없는 관리자 토큰(스크립트 · AI)은 403 human_only — 켜지지 않는다", sRaw.status === 403 && sRawJson?.code === "human_only" && (await recordSessionApplyEnabled()) === false, [sRaw.status, sRawJson]);
  const sTools = await toolNames(loginA);
  chk("S4 세션의 도구 목록에 이 스위치가 없다", sTools.status === 200 && sTools.names.length > 0 && !sTools.names.includes("org_record_session_apply_set"), sTools.names.length);
  const sA0 = await auditsApply();
  const sOn = await setApply(loginA, { enabled: true }), sMe1 = await call("GET", "/api/ui/me", loginA);
  chk("S5 관리자가 화면에서 켠다 — 켜짐 · 내 정보 true · 감사 기록 한 줄", sOn.status === 200 && sOn.json?.enabled === true && sOn.json?.changed === true && sMe1.json?.record_session_apply === true
    && (await recordSessionApplyEnabled()) === true && (await auditsApply()) === sA0 + 1, [sOn, sMe1.json?.record_session_apply, await auditsApply()]);
  const sAgain = await setApply(loginA, { enabled: true });
  chk("S6 같은 값으로 다시 — 바뀐 것 없음 · 감사 기록이 늘지 않는다", sAgain.status === 200 && sAgain.json?.changed === false && (await auditsApply()) === sA0 + 1, sAgain);
  const sBad = await setApply(loginA, { enabled: "true" });
  chk("S7 enabled 가 불이 아니면 400 — 값은 그대로", sBad.status === 400 && (await recordSessionApplyEnabled()) === true, sBad);
  const sOff = await setApply(loginA, { enabled: false });
  chk("S8 끈다 — 꺼짐 · 감사 기록 한 줄 더", sOff.status === 200 && sOff.json?.enabled === false && (await recordSessionApplyEnabled()) === false && (await auditsApply()) === sA0 + 2, sOff);

  // ══════════ 끔 ══════════
  const rowsOn = await rowsNow();
  const def = (await itemsPool.query(`SELECT a.name, a.sponsor_member FROM agent_default d JOIN agent a ON a.id = d.agent_id`)).rows;
  chk("W11c 켜면 기본 에이전트가 하나 선다 — 여러 번 껐다 켜도 하나", def.length === 1 && def[0].name === "리브" && def[0].sponsor_member === OWNER
    && JSON.stringify(rowsOn) === JSON.stringify({ ...rows0, agents: rows0.agents + 1, changes: rows0.changes + 1 }), [def, rows0, rowsOn]);
  const offAgain = await setSwitch(loginA, { enabled: false });
  const offAll = await hitAll(), t3 = await toolNames(loginA), me3 = await call("GET", "/api/ui/me", loginA);
  chk("W14 끄면 기록의 행은 그대로이고 길만 닫힌다(주소 404 · 도구 0개 · 내 정보 false · 금지 도구 빼기도 멈춘다)", offAgain.status === 200 && offAgain.json?.changed === true && offAgain.json?.app === null
    && JSON.stringify(await rowsNow()) === JSON.stringify(rowsOn) && offAll.every(closed) && !t3.names.some((n) => REC.has(n)) && me3.json?.agent_record === false
    && JSON.stringify(await deniedToolsOfJob({app_id:APP,record_agent:"sw-alpha"})) === "[]" && (await audits()) === a1 + 1, [offAgain, await rowsNow(), offAll.filter((r) => !closed(r)).length, t3.names.filter((n) => REC.has(n)).length]);
  const seed2 = await seedBuiltinApps();
  chk("W14 끈 워크스페이스에 이미 깔린 앱 행은 시딩이 건드리지 않는다(지우지 않는다)", seed2.skipped.includes("agent-record") && (await appIds()).includes("agent-record"), seed2);
  //  이 워크스페이스만 끈 꼴 — 이 워크스페이스의 행은 false, 다른 워크스페이스는 행이 없다(기본값).
  chk("★ W21 이 워크스페이스를 꺼도 다른 워크스페이스는 켜짐이다(행이 없어도 기본값)", (await agentRecordEnabled()) === false && (await withTenant({ id: OTHER_WS, slug: "other" }, () => agentRecordEnabled())) === true
    && (await call("GET", "/api/ui/record/agents", loginA)).status === 404, [await agentRecordEnabled()]);
  clearTenantResolver();
  const back = await setSwitch(loginA, { enabled: true });
  const agentsBack = await call("GET", "/api/ui/record/agents", loginA);
  chk("W14 다시 켜면 남아 있던 기록이 그대로 읽힌다", back.json?.changed === true && agentsBack.status === 200 && agentsBack.json?.agents?.some((a) => a.key === "sw-alpha"), [back, agentsBack.status]);

  // ══════════ 읽기 실패 ══════════
  const realQuery = itemsPool.query.bind(itemsPool);
  let thrown = null, safe = null, deniedThrown = null, recordStatus = null, meFail = null, toolsFail = null, reads = 0, failFirst = 0, deniedOnce = null, readsOnce = 0;
  itemsPool.query = async (sql, ...rest) => {
    if (typeof sql === "string" && /SELECT agent_record FROM org_runtime_config/.test(sql)) { reads++; if (failFirst === 0 || reads <= failFirst) throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }); }
    return realQuery(sql, ...rest);
  };
  try {
    try { await agentRecordEnabled(); thrown = "통과함"; } catch (e) { thrown = e.code; }
    try { safe = await agentRecordEnabledSafe(); } catch (e) { safe = `던짐: ${e.code}`; }
    reads = 0;
    try { await deniedToolsOfJob({app_id:APP,record_agent:"sw-alpha"}); deniedThrown = "통과함"; } catch (e) { deniedThrown = e.code; }
    const readsWhenDown = reads;
    //  잠깐의 실패 — 첫 읽기만 실패한다. 작업의 금지 도구 읽기는 한 번 더 읽어 답을 얻는다.
    failFirst = 1; reads = 0;
    try { deniedOnce = await deniedToolsOfJob({app_id:APP,record_agent:"sw-alpha"}); } catch (e) { deniedOnce = `던짐: ${e.code}`; }
    readsOnce = reads; failFirst = 0; reads = readsWhenDown;
    recordStatus = (await call("GET", "/api/ui/record/agents", loginA)).status;
    meFail = await call("GET", "/api/ui/me", loginA);
    toolsFail = await toolNames(loginA);
  } finally { itemsPool.query = realQuery; }
  chk("W17 스위치를 읽지 못하면 읽는 함수는 던지고, 금지 도구 읽기도 두 번 읽은 뒤 던진다(그 작업은 돌지 않는다) · 기록의 주소는 500 이다", thrown === "57014" && deniedThrown === "57014" && recordStatus === 500, [thrown, deniedThrown, recordStatus]);
  chk("W17 잠깐의 읽기 실패 한 번은 작업의 금지 도구 읽기를 넘어뜨리지 않는다(한 번 더 읽어 그 답을 쓴다)", JSON.stringify(deniedOnce) === JSON.stringify(["refund_issue"]) && readsOnce === 2, [deniedOnce, readsOnce]);
  chk("W17 스위치를 읽지 못해도 내 정보와 세션의 도구 목록은 뜬다 — 꺼짐으로 접는다", safe === false && meFail.status === 200 && meFail.json?.agent_record === false && toolsFail.status === 200 && toolsFail.names.length === t0.names.length && !toolsFail.names.some((n) => REC.has(n)), [safe, meFail.status, toolsFail.names.length]);
  chk("W17 읽기가 돌아오면 다시 켜짐으로 읽힌다(가로챈 것을 되돌렸다)", (await agentRecordEnabled()) === true);
  fs.rmSync(FIX, { recursive: true, force: true });
} catch (e) {
  fail++; console.error(`FAIL 예외 — ${e?.stack ?? e}`);
} finally {
  try { server?.close(); } catch { /* 이미 닫힘 */ }
  try { const { itemsPool: p } = await import(`${D}/db/client.js`); await p.end(); } catch { /* 이미 닫힘 */ }
  try { await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.end(); } catch { /* 정리 실패는 시험 결과와 무관 */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 정리 실패는 시험 결과와 무관 */ }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
