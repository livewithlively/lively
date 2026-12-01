// 에이전트 기록(#5827) — 석 달치 쓰임을 «도구 호출만으로» 실제 Postgres 위에서 돌린다. 실제 Postgres 필요(기본 유닛 체인 밖).
//  CI 의 services:postgres 잡에서(run-tests --pg 가 자동 수집), 또는 로컬에서 수동 실행:
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/record-scenarios.pg-test.mjs
//
//  왜 이 계층인가: 이 서비스의 규칙은 표의 제약(CHECK · UNIQUE · 외래키) · 트랜잭션 · 칸 자료형과 맞물려 있다. 목으로는
//   «빠진 것이 있으면 아무것도 저장되지 않는다» · «표의 제약에 걸리면 그 정의를 문구로 돌려준다» · «번호가 수로 돌아온다» 를 볼 수 없다.
//   다른 시험과 섞이지 않게 DB 를 따로 만들어 코어 스키마 전체를 올린 뒤 돈다(비슷한 질문 찾기 · 목록 읽기가 남의 행에 흔들리지 않게).
//
//  무엇을 보나
//   S1 시나리오 1(testdata/scenario-main.mjs) — 목적을 맡은 에이전트의 석 달: 목적에 이의 · 결정과 예상 · 결과 · 믿음이 틀린 것으로 닫힘 ·
//      사람이 뒤집은 이유가 믿음이 됨 · 원칙 · 결정권이 넓어짐 · 그리기(표 → 지식). 확인마다 한 줄.
//   S2 시나리오 2(testdata/scenario-rest.mjs) — 첫 시나리오가 지나가지 않은 길: 결정권의 네 층 · 다른 에이전트의 판정 · 사람의 결정 ·
//      초안과 접기 · 기각 · 중복 · 보강 · 질문의 답 · 잠긴 자료 · 목적의 연결과 닫기 · 원칙의 교체와 전사로 올리기 · 멈춤.
//   막힘  설계대로 막혀야 하는 호출이 그 까닭(code)으로 막힌다 — 스스로 승인 · 시스템이 재는 값을 손으로 적기 · 볼 수 없는 자료를 근거로 · 모르는 입력 …
//   C1 새 표의 모든 칸에 도구로 닿는 길이 있다(도구가 쓰지 않기로 한 칸은 까닭을 적는다) · 부른 적 없는 도구 없음 · 행이 없는 표 없음
//   C2 도구 정의(capabilities/record-spec)와 구현이 어긋나지 않는다 — 정의의 입력을 구현이 읽고, 구현이 읽는 입력이 정의에 있다
//   C3 응답이 «다음에 부를 도구» 로 알려 주는 문구가 정의에 없는 입력 이름을 가리키지 않는다(이름을 바꾼 뒤 옛 이름이 문구에 남는 것을 잡는다)
//   T1 번호(bigserial)는 수로, 날짜(date)는 서버 시간대와 무관하게 돌아온다
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_record_5827";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
//  날짜가 서버 시간대에 흔들리지 않는지 보려고 일부러 UTC 가 아닌 시간대로 돈다(T1).
process.env.TZ = "Asia/Seoul";

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { RECORD_TABLES } = await import(`${D}/v6/schema/record.js`);
const { call, toolNames, toolMeta, toolSource, traceRecordWrites, RecordError, READS_BY_LIST } = await import(`${D}/v6/record/index.js`);
//  능력 모듈을 올리면 정의의 입력 이름이 구현의 허용 목록으로 들어간다(실제 배선 그대로).
const { recordCapabilities } = await import(`${D}/capabilities/record.js`);
const { RECORD_TOOL_SPECS } = await import(`${D}/capabilities/record-spec.js`);
const { forbiddenToolsOfApp } = await import(`${D}/v6/record/denied-tools.js`);
const { main, who, T } = await import("./testdata/scenario-main.mjs");
const { rest } = await import("./testdata/scenario-rest.mjs");

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why ?? ""}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, typeof why === "string" ? why : JSON.stringify(why ?? "")));

const trace = [];
traceRecordWrites(trace);
const calls = [], blocks = [], snaps = {};
const h = {
  //  시나리오가 코어 표(분류 · 팀 · 자료 · 프로젝트)에 심는 것과 그린 지식을 되읽는 데 쓴다. 기록의 표에는 쓰지 않는다.
  sql: async (text) => { const r = await itemsPool.query(text); return Array.isArray(r) ? r : [r]; },
  async call(c, tool, input = {}) {
    try {
      const out = await call(tool, c, input);
      calls.push({ tool, surface: c.surface, as: c.agent ? `agent:${c.agent}` : c.member ?? "system" });
      return out;
    } catch (e) {
      console.error(`\n✗ ${tool} (${c.surface} · ${c.agent ?? c.member}) — ${e.code ?? ""} ${e.message}`);
      throw e;
    }
  },
  async blocked(c, tool, input, code, what) {
    try { await call(tool, c, input); }
    catch (e) {
      if (e instanceof RecordError && e.code === code) { blocks.push({ what, tool, code, status: e.status }); ok(`막힘 — ${what} → ${code}`); return e; }
      throw new Error(`다른 까닭으로 막혔다(${what}): ${e.code ?? ""} ${e.message}`);
    }
    throw new Error(`막혀야 하는데 통과했다: ${what} (${tool} · ${code})`);
  },
  check(what, cond) { if (!cond) throw new Error(`확인 실패: ${what}`); ok(what); },
  //  결정권의 강제 — 그 앱에 묶인 에이전트에게 금지된 결정 유형의 도구(자율 실행의 도구 상한에서 빠질 것). 표를 읽는 실제 구현 그대로.
  deniedTools: async (appId) => [...(await forbiddenToolsOfApp(appId))].sort(),
  async snap(name, now) {
    const g = who.growth(now), c = who.ceo(now);
    snaps[name] = {
      list: await call("agent_list", g, {}), overview: await call("agent_overview", g, { agent: "conversion" }),
      inbox: { "m-growth": await call("record_inbox", g, {}), "m-ceo": await call("record_inbox", c, {}) },
      brief: await call("agent_brief", who.job(now), {}),
    };
  },
};

try {
  chk("배선 — 능력이 정의마다 하나씩 올라왔다", recordCapabilities.length === RECORD_TOOL_SPECS.length && recordCapabilities.length === 36, recordCapabilities.length);

  // ── S1 · S2 ──
  const ids = await main(h);
  await rest(h, ids);
  chk(`S1 · S2 — 호출 ${calls.length}번이 성공했고 막혀야 하는 호출 ${blocks.length}번이 그 까닭으로 막혔다`, calls.length >= 150 && blocks.length >= 20, { calls: calls.length, blocks: blocks.length });

  // ── T1 번호와 날짜 ──
  {
    const g = await call("goal_get", who.growth(T("2027-04-06")), { id: ids.goal });
    chk("T1 번호(bigserial)는 수로 돌아온다", typeof g.id === "number" && g.measures.every((m) => typeof m.id === "number"), typeof g.id);
    const d = (await itemsPool.query(`SELECT period_start::text AS s FROM goal WHERE id=$1`, [ids.goal])).rows[0];
    chk("T1 날짜(date)는 서버 시간대(Asia/Seoul)와 무관하게 적은 날 그대로 읽힌다", !d.s || g.period[0] === d.s, { read: g.period, stored: d.s });
  }

  // ── C1 칸마다 쓰는 길 ──
  const cols = (await itemsPool.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' AND (table_name = ANY($1) OR (table_name='knowledge' AND column_name='drawn_from'))
      ORDER BY table_name, ordinal_position`, [[...RECORD_TABLES]])).rows;
  const by = {};
  for (const t of trace) (by[`${t.table}.${t.col}`] ??= new Set()).add(t.tool);
  const EXEMPT = (t, c) =>
    c === "tenant_id" ? "코어가 붙이는 칸(db/tenant-column.ts)"
    : c === "id" && t !== "record_doc" ? "DB 가 매기는 번호"
    : c === "src_key" ? "옮기기 전용 — 도구가 쓰지 않는다"
    : null;
  const uncovered = cols.filter((r) => !by[`${r.table_name}.${r.column_name}`] && !EXEMPT(r.table_name, r.column_name)).map((r) => `${r.table_name}.${r.column_name}`);
  chk(`C1 새 표 ${RECORD_TABLES.length}개의 칸 ${cols.length}개 — 도구로 닿지 않는 칸이 없다`, uncovered.length === 0, uncovered);
  const called = new Set(calls.map((x) => x.tool));
  const never = toolNames().filter((n) => !called.has(n));
  chk(`C1 도구 ${toolNames().length}개 — 부른 적 없는 도구가 없다`, never.length === 0, never);
  const empty = [];
  for (const t of RECORD_TABLES) if (!Number((await itemsPool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n)) empty.push(t);
  chk("C1 행이 없는 표가 없다", empty.length === 0, empty);

  // ── C2 정의와 구현 ──
  const drift = [];
  for (const spec of RECORD_TOOL_SPECS) {
    const src0 = toolSource(spec.tool);
    if (!src0) { drift.push(`정의에만 있는 도구: ${spec.name}`); continue; }
    const src = src0 + (READS_BY_LIST[spec.tool] ?? []).map((k) => ` '${k}' i.${k}`).join("");
    for (const k of Object.keys(spec.input)) if (k !== "op_key" && !new RegExp(`\\bi\\.${k}\\b|['"\`]${k}['"\`]`).test(src)) drift.push(`${spec.name}: 정의의 입력 ${k} 를 구현이 읽지 않는다`);
    if (spec.tool === spec.name) for (const m of src.matchAll(/\bi\.([a-z_]+)\b/g)) if (!(m[1] in spec.input)) drift.push(`${spec.name}: 구현이 읽는 입력 ${m[1]} 가 정의에 없다`);
    const meta = toolMeta(spec.tool);
    if (meta.kind !== spec.kind) drift.push(`${spec.name}: 정의는 ${spec.kind} 인데 구현은 ${meta.kind}`);
  }
  //  정기 작업(draw_docs)은 능력으로 싣지 않는다 — 구현에만 있는 것이 정상이다.
  for (const name of toolNames()) if (name !== "draw_docs" && !RECORD_TOOL_SPECS.some((s) => s.tool === name)) drift.push(`구현에만 있는 도구: ${name}`);
  chk(`C2 도구 정의 ${RECORD_TOOL_SPECS.length}개와 구현이 어긋나지 않는다`, drift.length === 0, [...new Set(drift)]);

  // ── C3 안내 문구가 가리키는 입력 이름 ──
  const hintTexts = new Set();
  const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if ((k === "next" || k === "note") && typeof x === "string") hintTexts.add(x); else walk(x); } };
  walk(snaps);
  for (const now of ["2026-12-29", "2027-01-08", "2027-02-28", "2027-03-04", "2027-04-06"]) walk(await call("record_due", who.job(T(now)), {}));
  const topKeys = (text, start) => {      // «도구 {a:1, b:[{c}], d}» 에서 맨 바깥의 이름만(a · b · d)
    let depth = 0, cur = ""; const keys = [];
    for (let n = start; n < text.length; n++) {
      const ch = text[n];
      if (ch === "{" || ch === "[") { depth++; if (depth === 1) continue; }
      if (ch === "}" || ch === "]") { depth--; if (depth === 0) { keys.push(cur); break; } }
      if (depth === 1 && ch === ",") { keys.push(cur); cur = ""; } else if (depth === 1) cur += ch;
    }
    return keys.map((k) => k.split(":")[0].trim()).filter((k) => /^[a-z_]+$/.test(k));
  };
  const badHints = [];
  for (const text of hintTexts) for (const m of text.matchAll(/\b([a-z_]+) \{/g)) {
    const spec = RECORD_TOOL_SPECS.find((s) => s.name === m[1]);
    if (!spec) continue;
    for (const k of topKeys(text, m.index + m[0].length - 1)) if (!(k in spec.input)) badHints.push(`${m[1]}.${k} — «${text.slice(0, 60)}…»`);
  }
  chk(`C3 안내 문구 ${hintTexts.size}개가 정의에 없는 입력 이름을 가리키지 않는다`, hintTexts.size > 0 && badHints.length === 0, badHints);
  //  화면을 손으로 볼 때 쓰는 재료 — 네 시점의 읽기 응답(목록 · 한 에이전트 · 판정함 · 깨어날 때 받는 글)을 파일로 남긴다(환경 변수를 줬을 때만).
  if (process.env.RECORD_SNAPSHOT_OUT) (await import("node:fs")).writeFileSync(process.env.RECORD_SNAPSHOT_OUT, JSON.stringify(snaps));
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  traceRecordWrites(null);
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
