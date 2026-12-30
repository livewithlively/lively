// #6114 증류 판의 라이블리 도구 상한 — 게이트웨이 배선 시험(**실제 Postgres 필요**, 기본 유닛 체인 밖).
//  실행: npm run build && ITEMS_DATABASE_URL=… node apps/builtin/distill/server/distill/distill-tools.pg-test.mjs
//
//  왜 이 층인가: 판정 함수(distill-tools.test.ts)는 «이 머리글이면 상한» 만 본다. 실제 /mcp 경로가 그 판정을 불러 tools/list 를
//   좁히는지는 경로를 띄워 tools/list 를 불러야 보인다(위탁 행 · 크론 잡을 DB 에서 읽는다).
//
//  사양 엣지 표(행마다 단언):
//   G1 머리글 없음 → 종전 표면(도구 수십 개 이상)
//   G2 머리글 = 내가 실행 계정인 증류 위탁 → 증류 도구만(DISTILL_MCP_TOOLS 안) · knowledge_save · source_get 은 있다 · repo_list 등은 없다
//   G3 머리글 = 카테고리 붙이기 잡의 위탁 → 종전 표면
//   G4 머리글 = 남의 증류 위탁 → 종전 표면(좁히기를 남에게 걸지 않는다)
//   G5 머리글 모양 아님 → 종전 표면
//   G2~G6 의 위탁은 규칙 칸 없이 심는다 — 이 칸이 생기기 전에 접수된 행이 전과 같이 도는지를 잰다. G7 · G8 이 칸이 적힌 행이다.
//   G7 칸에 증류 규칙이 적힌 위탁 → G2 와 같은 도구 · 표식이 증류 잡이 아니어도 적힌 대로
//   G8 칸에 규칙은 있는데 도구 목록이 없음 → 종전 표면(표식이 증류 잡이어도)
//   G6 닫힌 도구를 부르면 실행되지 않는다(등록되지 않은 도구)
//   B4 · B5 · B6(#6110 후속) 증류 판이면 증류 도구 전부 상시 로드 표시 · 아니면 종전 · codex 하네스엔 표시 없음
import crypto from "node:crypto";
const DIST = new URL("../../../../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const express = (await import("express")).default;
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { registerMcpTransport } = await import(`${DIST}/boot/mcp-transport.js`);
const { loadBuiltinServers } = await import(`${DIST}/apps/builtin-servers.js`);
await loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
const APP = `${DIST}/builtin-apps/distill/server`;
const { DISTILL_MCP_TOOLS, DISTILL_RULES, resetDistillToolCache } = await import(`${APP}/distill/distill-tools.js`);
const { resetTaskRuleCache } = await import(`${DIST}/node/task-rules.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };

const TAG = `dtpg${crypto.randomBytes(3).toString("hex")}`;
const ME = `__${TAG}_me`, OTHER = `__${TAG}_other`;
const JOB = `${TAG}-job`, CJOB = `${TAG}-cjob`;

const app = express();
app.use(express.json({ limit: "1mb" }));
//  인증은 이 시험의 몫이 아니다 — 요청자(머리글 x-test-user)를 그대로 신원으로 싣는다.
const auth = (req, _res, next) => { req.auth = { token: "t", clientId: "pg-test", scopes: [], extra: { userId: String(req.headers["x-test-user"] ?? ME), scopes: ["items", "context", "memory", "db", "code"] } }; next(); };
registerMcpTransport(app, auth);
const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}`;

/** tools/list 의 이름들 — SSE 응답(event-stream)의 data 줄을 읽는다. */
async function call(method, params, headers = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data: "));
  return line ? JSON.parse(line.slice(6)) : JSON.parse(text || "null");
}
const listNames = async (headers) => ((await call("tools/list", {}, headers))?.result?.tools ?? []).map((t) => t.name);

async function cleanup() {
  await itemsPool.query("DELETE FROM org_app WHERE id='previews' AND source->>'fixture'=$1", [TAG]);
  await itemsPool.query(`DELETE FROM org_task WHERE requester_session LIKE $1 OR requester_session LIKE $2`, [`cron:${JOB}%`, `cron:${CJOB}%`]);
  await itemsPool.query(`DELETE FROM org_cron WHERE id = ANY($1::text[])`, [[JOB, CJOB]]);
  resetDistillToolCache(); resetTaskRuleCache();
}

try {
  await cleanup();
  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES($1,$1,'distill_sources_headless','{}'::jsonb,600,true)`, [JOB]);
  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES($1,$1,'classify_knowledge_headless','{}'::jsonb,600,true)`, [CJOB]);
  const task = async (marker, requester) => Number((await itemsPool.query(
    `INSERT INTO org_task(requester, requester_session, prompt, status, exec_profile) VALUES($1,$2,'p','queued','context') RETURNING id`, [requester, marker])).rows[0].id);
  const mine = await task(`cron:${JOB}#lane`, ME);
  const classify = await task(`cron:${CJOB}#default`, ME);
  const others = await task(`cron:${JOB}#lane`, OTHER);

  // 일반 대화에서 실제로 쓸 수 있는 도구가 증류 위탁에서만 빠지는지 확인한다.
  const before = await listNames({});
  const { appIsOn } = await import(`${DIST}/apps/builtin-servers.js`);
  chk("G1 개발 도구를 켜기 전에는 웍스의 설치 설정을 따른다", before.includes("repo_list") === await appIsOn("previews"));
  await itemsPool.query(`INSERT INTO org_app(id,status,enabled,source)
    VALUES ('previews','active',true,jsonb_build_object('kind','builtin','fixture',$1::text))
    ON CONFLICT DO NOTHING`, [TAG]);
  const plain = await listNames({});
  chk("G1 머리글 없음 → 종전 표면", plain.length > 50 && plain.includes("knowledge_save") && plain.includes("repo_list"), `도구 ${plain.length}개`);

  const narrowed = await listNames({ "x-lively-task": String(mine) });
  const allow = new Set(DISTILL_MCP_TOOLS);
  chk("G2 증류 위탁 → 증류 도구만", narrowed.length > 0 && narrowed.every((n) => allow.has(n)), `밖의 도구: ${narrowed.filter((n) => !allow.has(n)).join(",")}`);
  chk("G2 저장 · 자료 읽기 · 비슷한 지식 찾기는 있다", ["knowledge_save", "source_get", "knowledge_similar", "category_list"].every((n) => narrowed.includes(n)), narrowed.join(","));
  chk("G2 레포 · 신원 · 프로젝트 · 세션 도구는 없다", !["repo_list", "whoami", "project_get_v6", "session_rename", "activity_log"].some((n) => narrowed.includes(n)));

  chk("G3 카테고리 붙이기 잡의 위탁 → 종전 표면", (await listNames({ "x-lively-task": String(classify) })).length === plain.length);
  chk("G4 남의 증류 위탁 → 종전 표면", (await listNames({ "x-lively-task": String(others) })).length === plain.length);
  for (const bad of ["abc", "0", "-1", `${mine}x`]) {
    chk(`G5 머리글 ${JSON.stringify(bad)} → 종전 표면`, (await listNames({ "x-lively-task": bad })).length === plain.length);
  }

  const ruled = async (marker, rules) => Number((await itemsPool.query(
    `INSERT INTO org_task(requester, requester_session, prompt, status, run_rules) VALUES($1,$2,'p','queued',$3::jsonb) RETURNING id`, [ME, marker, JSON.stringify(rules)])).rows[0].id);
  const byRow = await listNames({ "x-lively-task": String(await ruled(`cron:${CJOB}#ruled`, DISTILL_RULES)) });
  chk("G7 규칙이 적힌 위탁 → 옛 행과 같은 도구", byRow.length > 0 && byRow.join() === narrowed.join(), byRow.join(","));
  const noList = await listNames({ "x-lively-task": String(await ruled(`cron:${JOB}#nolist`, { save: DISTILL_RULES.save })) });
  chk("G8 도구 목록이 없는 규칙 → 종전 표면", noList.length === plain.length, `도구 ${noList.length}개`);

  const r = await call("tools/call", { name: "whoami", arguments: {} }, { "x-lively-task": String(mine) });
  const shut = r?.error != null || r?.result?.isError === true;
  chk("G6 닫힌 도구를 부르면 실행되지 않는다", shut, JSON.stringify(r).slice(0, 300));

  //  #6110 후속(사양 B4 · B5 · B6) — 증류 판이면 그 도구들을 상시 로드 표시로 싣는다(불러오기 왕복 없이 바로 쓰게).
  //   증류 판이 아니면 종전 그대로 · codex 하네스엔 anthropic 표시를 싣지 않는다(하네스별 규칙 — resolveToolMeta).
  const listTools = async (headers) => (await call("tools/list", {}, headers))?.result?.tools ?? [];
  const always = (t) => t?._meta?.["anthropic/alwaysLoad"] === true;
  //   하네스 머리글은 샌드박스 claude 판의 mcp.json 이 싣는 값 그대로다(sandbox-task.ts HARNESS_STAMP) — 없으면 fetch 의 UA 가 «모르는 하네스»라 표시가 꺼진다.
  const CC = { "x-lively-harness": "claude-code" };
  const dTools = await listTools({ ...CC, "x-lively-task": String(mine) });
  chk("B4 증류 판 → 증류 도구 전부 상시 로드", dTools.length > 0 && dTools.every(always), `표시 없는 도구: ${dTools.filter((t) => !always(t)).map((t) => t.name).join(",")}`);
  const byName = new Map((await listTools(CC)).map((t) => [t.name, t]));
  chk("B5 증류 판 아님 → 종전(source_get 표시 없음 · knowledge_get 표시 있음)", byName.size > 50 && !always(byName.get("source_get")) && always(byName.get("knowledge_get")));
  const cTools = await listTools({ "x-lively-task": String(mine), "x-lively-harness": "codex" });
  chk("B6 증류 판 + codex 하네스 → anthropic 표시 없음", cTools.length > 0 && !cTools.some(always), `표시 있는 도구: ${cTools.filter(always).map((t) => t.name).join(",")}`);
} catch (e) {
  fail++; console.error(`FAIL 예외 — ${e?.stack ?? e}`);
} finally {
  await cleanup().catch((e) => { fail++; console.error(`FAIL 정리 — ${e}`); });
  server.close();
  await itemsPool.end().catch(() => {});
}
console.log(`\n${fail ? "✗" : "✓"} distill-tools pg — 통과 ${pass} · 실패 ${fail}`);
process.exit(fail ? 1 : 0);
