// 에이전트 기록(#5827) — 석 달치 쓰임을 «도구 호출만으로» 실제 Postgres 위에서 돌린다. 실제 Postgres 필요(기본 유닛 체인 밖).
//  CI 의 services:postgres 잡에서(run-tests --pg 가 자동 수집), 또는 로컬에서 수동 실행:
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/record-scenarios.pg-test.mjs
//
//  왜 이 계층인가: 이 서비스의 규칙은 표의 제약(CHECK · UNIQUE · 외래키) · 트랜잭션 · 칸 자료형과 맞물려 있다. 목으로는
//   «빠진 것이 있으면 아무것도 저장되지 않는다» · «표의 제약에 걸리면 그 정의를 문구로 돌려준다» · «번호가 수로 돌아온다» 를 볼 수 없다.
//   다른 시험과 섞이지 않게 DB 를 따로 만들어 코어 스키마 전체를 올린 뒤 돈다(비슷한 질문 찾기 · 목록 읽기가 남의 행에 흔들리지 않게).
//
//  무엇을 보나
//   S1 시나리오 1(testdata/scenario-main.mjs) — 목적을 맡은 에이전트의 석 달: 목적에 이의 · 결정과 예상 · 결과 · 옛 믿음이 틀린 것으로 닫힘 ·
//      사람이 뒤집은 이유가 피드백이 됨 · 옛 원칙 · 결정권이 넓어짐 · 그리기(표 → 지식). 확인마다 한 줄.
//   S2 시나리오 2(testdata/scenario-rest.mjs) — 첫 시나리오가 지나가지 않은 길: 결정권의 네 층 · 다른 에이전트의 판정 · 사람의 결정 ·
//      초안과 접기 · 기각 · 보강 · 질문의 답 · 잠긴 자료 · 목적의 연결과 닫기 · 옛 원칙의 교체와 전사로 올리기 · 멈춤.
//   막힘  설계대로 막혀야 하는 호출이 그 까닭(code)으로 막힌다 — 스스로 승인 · 시스템이 재는 값을 손으로 적기 · 없어진 입력 · 모르는 입력 …
//   C1 새 표의 모든 칸에 도구나 옛 기록으로 닿는 길이 있다(쓰지 않기로 한 칸은 까닭을 적는다) · 부른 적 없는 도구 없음 · 행이 없는 표 없음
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
const { call, toolNames, toolMeta, toolSource, recordTables, traceRecordWrites, RecordError, READS_BY_LIST } = await import(`${D}/v6/record/index.js`);
//  능력 모듈을 올리면 정의의 입력 이름이 구현의 허용 목록으로 들어간다(실제 배선 그대로).
const { recordCapabilities } = await import(`${D}/capabilities/record.js`);
const { RECORD_TOOL_SPECS } = await import(`${D}/capabilities/record-spec.js`);
//  앱이 기록 도구로 얹은 것(애자일의 계획 · 스크럼 · 회고)도 함께 잰다 — 부팅(index.ts)과 같은 길이다.
const appTools = (await (await import(`${D}/apps/builtin-tools.js`)).joinAppTools()).flatMap(({ server }) => server.tools ?? []);
const RECORD_TABLES = recordTables();
const { forbiddenToolsOfAgent } = await import(`${D}/v6/record/denied-tools.js`);
const { markFeedbackDelivered } = await import(`${D}/v6/record/agent-run.js`);
const { buildToolCandidates } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
//  #5827 1단계 — 에이전트의 책임자는 활성 사람 구성원이어야 한다(agent_define). 시나리오의 사람들을 구성원으로 심는다.
const { upsertMember } = await import(`${D}/org/store/members.js`);
for (const id of ["m-ceo", "m-growth", "m-sales", "m-admin2"]) await upsertMember({ id, display_name: id, state: "active" }, "pgt");
const { main, who, T } = await import("./testdata/scenario-main.mjs");
const { rest } = await import("./testdata/scenario-rest.mjs");
const { oldRecords } = await import("./testdata/old-records.mjs");

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why ?? ""}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, typeof why === "string" ? why : JSON.stringify(why ?? "")));

const trace = [];
traceRecordWrites(trace);
const calls = [], blocks = [], snaps = {};
const h = {
  //  옛 판의 도구가 남긴 믿음 · 원칙(#6933) — 새로 쓰는 도구가 없어 SQL 로 심는다. 심은 칸도 trace 에 적힌다.
  old: oldRecords((text, params) => itemsPool.query(text, params), trace),
  //  시나리오가 코어 표(분류 · 팀 · 자료 · 프로젝트)에 심는 것과 그린 지식을 되읽는 데 쓴다. 그 밖의 기록 표에는 쓰지 않는다.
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
  deniedTools: async (key) => [...(await forbiddenToolsOfAgent(key))].sort(),
  async snap(name, now) {
    const g = who.growth(now), c = who.ceo(now);
    snaps[name] = {
      list: await call("agent_list", g, {}), overview: await call("agent_overview", g, { agent: "conversion" }),
      inbox: { "m-growth": await call("record_inbox", g, {}), "m-ceo": await call("record_inbox", c, {}) },
      brief: await call("agent_brief", who.job(now), {}),
    };
  },
};

// toolSource는 등록한 함수까지만 돌려준다. 입력을 다른 함수에 넘기는 도구는 실제로
// 등록한 함수에서 출발해 같은 입력 객체를 받는 인자만 따라간다. 모듈의 다른 도구나
// 중첩된 patch에 같은 이름이 있어도 이 도구가 읽은 입력으로 세지 않는다.
async function delegatedInputs() {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const uses = new Map();
  for (const file of ["self-duty", "self-trigger", "app-recommendation"]) {
    const code = await readFile(new URL(`${D}/v6/record/${file}.js`), "utf8");
    const tree = ts.createSourceFile(file + ".js", code, ts.ScriptTarget.ES2022, true);
    const functions = new Map(tree.statements.filter(ts.isFunctionDeclaration).map(fn => [fn.name.text, fn]));
    function handlerInputs(handler) {
      const fields = new Set(), seen = new Set();
      function inspect(fn, index) {
        const id = fn.pos + ":" + index;
        if (seen.has(id)) return;
        seen.add(id);
        const aliases = new Set([fn.parameters[index].name.text]);
        const fromInput = n => ts.isIdentifier(n) ? aliases.has(n.text)
          : ts.isConditionalExpression(n) && (fromInput(n.whenTrue) || fromInput(n.whenFalse));
        function visit(n) {
          if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && fromInput(n.initializer)) aliases.add(n.name.text);
          if (ts.isPropertyAccessExpression(n) && fromInput(n.expression)) fields.add(n.name.text);
          if (ts.isElementAccessExpression(n) && fromInput(n.expression) && ts.isStringLiteral(n.argumentExpression)) fields.add(n.argumentExpression.text);
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
            const next = functions.get(n.expression.text);
            if (next) n.arguments.forEach((arg, i) => { if (fromInput(arg)) inspect(next, i); });
          }
          ts.forEachChild(n, visit);
        }
        visit(fn.body);
      }
      inspect(handler, 2); // def 이름과 메타 정보 뒤에 등록된 (q, c, i) 함수의 세 번째 인자
      return fields;
    }
    function registration(n) {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "def") {
        const [name, , handler] = n.arguments;
        uses.set(name.text, handlerInputs(handler));
      }
      ts.forEachChild(n, registration);
    }
    registration(tree);
  }
  return uses;
}

try {
  const wired = [...recordCapabilities, ...appTools];
  chk("배선 — 능력이 정의마다 하나씩 올라왔다", RECORD_TOOL_SPECS.length === 59 &&
    new Set(RECORD_TOOL_SPECS.map(s => s.name)).size === RECORD_TOOL_SPECS.length &&
    RECORD_TOOL_SPECS.every(s => wired.filter(c => c.name === s.name).length === 1),
    [recordCapabilities.length, appTools.length, RECORD_TOOL_SPECS.length]);

  // ── S1 · S2 ──
  const ids = await main(h);
  await rest(h, ids);

  // ── D 동적 설정(#5827 · 대표 결정 2026-12-01 «앱 판을 올리지 않고 에이전트 설정을 바꾼다 · 권한도») — 일하는 방식 · 손발 · 리듬 · 피드백 · 회사 목표 ──
  {
    setToolCandidates(buildToolCandidates());   // 부팅이 하는 주입 — 손발(도구 이름)을 이 목록으로 검사한다
    const now = T("2027-05-03");
    //  시나리오의 전환 담당은 이 자리에서 이미 물러났다 — 새 에이전트 하나로 본다(책임자 m-growth · 앱 없음 = 기본 「에이전트」 앱으로 돈다).
    await h.call(who.ceo(now), "agent_define", { key: "dyn-cfg", name: "가격 담당", sponsor_member: "m-growth", charter_md: "가격 실험을 맡는다", reason: "동적 설정 시험", apply: true });
    const dynJob = { surface: "mcp", member: "m-growth", agent: "dyn-cfg", agent_job_id: 9002, now };
    const agentRow = async () => (await itemsPool.query(`SELECT a.instructions_md AS legacy, m.body_md AS instructions_md, m.pinned, a.tools, a.routines
      FROM agent a LEFT JOIN knowledge_agent_memory m ON m.owner_agent=a.id AND m.origin='instruction' AND NOT m.archived
      WHERE a.key='dyn-cfg'`)).rows[0];
    const ROUTINE = { key: "weekly", title: "주간 점검", cron: "0 9 * * 1", task_md: "지난주 전환을 재고 다음 주에 할 실험 하나를 정한다" };
    // D1 사람(관리자)이 화면에서 바꾼다 → 바로 반영 · 변경안이 판 이력으로 남는다
    const d1 = await h.call(who.ceo(now), "agent_define", { key: "dyn-cfg", instructions_md: "숫자를 먼저 말한다. 실험은 한 번에 하나.", tools: ["knowledge_search"], like_member: true, tools_off: ["project_create_v6"], routines: [ROUTINE], reason: "설정을 코어로 옮긴다", apply: true });
    const r1 = await agentRow();
    chk("D1 화면에서 바꾼 일하는 방식은 고정 기억과 구판이 일치하고 손발과 리듬은 유지된다", d1.status === "applied" && r1.legacy === r1.instructions_md && r1.pinned && r1.instructions_md === "숫자를 먼저 말한다. 실험은 한 번에 하나." && JSON.stringify(r1.tools) === '["knowledge_search"]' && r1.routines?.[0]?.key === "weekly" && r1.routines[0].enabled === true, { d1, r1 });
    const d1note = (await itemsPool.query(`SELECT r.note FROM state_release r JOIN change_request cr ON cr.id=r.change_request_id JOIN agent a ON a.id=cr.agent_id WHERE a.key='dyn-cfg' ORDER BY r.id DESC LIMIT 1`)).rows[0]?.note;
    chk("D1 변경 이력은 고친 칸을 설정 화면의 이름으로 적는다", d1note?.replace("설정을 고침 — ", "").split(" · ").sort().join() === "리듬,손발,업무 지침", d1note);
    const cron = (await itemsPool.query(`SELECT action, cron_expr, enabled, last_run_at FROM org_cron WHERE id='agent:dyn-cfg:weekly'`)).rows[0];
    chk("D1 리듬은 정기 작업 행이 된다 — 바로 돌지 않는다(마지막 실행 = 저장한 때)", cron?.action === "agent_routine" && cron.cron_expr === "0 9 * * 1" && cron.enabled === true && cron.last_run_at != null, cron);
    // D2 에이전트가 스스로 손발을 넓히자고 낸다 → 변경안 · 판정 주체는 책임자 · 판정 전에는 그대로 · 판정하면 반영
    const d2 = await h.call(dynJob, "agent_define", { key: "dyn-cfg", tools: ["knowledge_search", "knowledge_get"], reason: "원문을 읽어야 근거를 단다" });
    const r2 = await agentRow();
    chk("D2 에이전트가 낸 손발 넓히기는 사람의 판정을 기다린다(책임자) · 그 전에는 그대로", d2.status === "proposed" && d2.judge === "m-growth" && JSON.stringify(r2.tools) === '["knowledge_search"]', { d2, r2 });
    const d2b = await h.call(who.growth(now), "change_review", { id: d2.change_request_id, action: "approve", note: "원문 읽기는 된다" });
    chk("D2 책임자가 승인하면 반영된다", d2b.status === "applied" && JSON.stringify((await agentRow()).tools) === '["knowledge_search","knowledge_get"]', d2b);
    // D3 틀린 설정은 한 번에 모아 거절 · 아무것도 바뀌지 않는다
    await h.blocked(who.ceo(now), "agent_define", { key: "dyn-cfg", tools: ["없는도구"], routines: [{ ...ROUTINE, cron: "매주 월요일" }], reason: "틀림", apply: true }, "invalid", "D3 모르는 도구 · 틀린 cron");
    // D4 리듬을 고치면 행이 맞춰지고(시각이 바뀌면 다시 센다) 빠진 리듬의 행은 지워진다 · 멈추면 꺼진다
    await h.call(who.ceo(now), "agent_define", { key: "dyn-cfg", routines: [{ ...ROUTINE, key: "daily", title: "아침 확인", cron: "0 9 * * 1-5" }], reason: "매일로", apply: true });
    const rows4 = (await itemsPool.query(`SELECT id, enabled FROM org_cron WHERE id LIKE 'agent:dyn-cfg:%' ORDER BY id`)).rows;
    chk("D4 리듬을 갈아 끼우면 정기 작업 행도 갈린다(빠진 리듬의 행은 지운다)", JSON.stringify(rows4) === '[{"id":"agent:dyn-cfg:daily","enabled":true}]', rows4);
    await h.call(who.ceo(now), "agent_define", { key: "dyn-cfg", stage: "paused", reason: "잠시 멈춤", apply: true });
    const paused = (await itemsPool.query(`SELECT enabled FROM org_cron WHERE id='agent:dyn-cfg:daily'`)).rows[0];
    await h.call(who.ceo(now), "agent_define", { key: "dyn-cfg", stage: "working", reason: "다시", apply: true });
    const resumed = (await itemsPool.query(`SELECT enabled FROM org_cron WHERE id='agent:dyn-cfg:daily'`)).rows[0];
    chk("D4 멈추면 리듬이 꺼지고 다시 일하면 켜진다", paused?.enabled === false && resumed?.enabled === true, { paused, resumed });
    // D5 피드백 — 사람이 남긴다(에이전트는 못 남긴다) · 다음 실행에 실리면 전달됨
    const f1 = await h.call(who.growth(now), "feedback_add", { agent: "dyn-cfg", body_md: "보고를 세 줄로 줄여 주세요" });
    await h.blocked(dynJob, "feedback_add", { agent: "dyn-cfg", body_md: "스스로 칭찬" }, "forbidden", "D5 에이전트는 피드백을 남기지 못한다");
    await h.blocked(who.growth(now), "feedback_add", { agent: "dyn-cfg", body_md: "  " }, "incomplete", "D5 빈 피드백");
    await h.blocked(who.growth(now), "feedback_add", { agent: "dyn-cfg", body_md: "가".repeat(4001) }, "invalid", "D5 4001자 피드백");
    const brief = await h.call(dynJob, "agent_brief", {});
    chk("D5 깨어날 때 받는 글에 일하는 방식 · 리듬 · 아직 전하지 않은 피드백이 실린다", brief.agent.instructions_md?.startsWith("숫자를 먼저") && brief.agent.routines?.[0]?.key === "daily" && brief.feedback?.some((f) => f.id === f1.feedback_id), { agent: brief.agent, feedback: brief.feedback });
    const marked = await markFeedbackDelivered([f1.feedback_id], 777);
    const brief2 = await h.call(dynJob, "agent_brief", {});
    chk("D5 실린 피드백은 전달됨 — 다음 글에는 없다", marked === 1 && !brief2.feedback.some((f) => f.id === f1.feedback_id), { marked, feedback: brief2.feedback });
    // D6 한눈에 보기 — 설정 · 실행 기록 · 피드백(전달됨 표시)
    const ov = await h.call(who.growth(now), "agent_overview", { agent: "dyn-cfg" });
    //  #5827 1단계 — 노출 경고(책임자가 본다). 이 시험 자리에는 공개범위가 걸린 자료가 없어 아무도 원래 못 보는 것이 없다.
    const ex = await h.call(who.growth(now), "agent_exposure", { agent: "dyn-cfg" });
    //  #5827 2단계 — 바깥 앱 쓰기 범위(빈 목록 = 어디에도 쓰지 못한다). 다리 · 채널이 있는 경우는 org/bridge/agent-bridge.pg-test 가 잰다.
    await h.call(who.ceo(now), "agent_define", { key: "dyn-cfg", writes: [], reason: "쓰기 범위 비움", apply: true });
    chk("D6' 노출 경고 — 에이전트 구성원이 생겨 셀 수 있다 · 막힌 자료가 없으면 0명", ex.ready === true && ex.exposure?.people === 0 && ex.exposure?.direct_people === 0, ex);
    //  #5827 1단계 — «돌리는 앱» 은 없어졌다. 설정에는 요청 관계(새 에이전트의 기본은 모두)와 손발 후보(허용 목록)가 실린다.
    chk("D6 한눈에 보기에 설정 · 피드백이 실린다 — 요청 관계(기본 모두) · 손발 후보 · 돌리는 앱 칸 없음", ov.spec?.instructions_md?.startsWith("숫자를 먼저") && ov.spec.routines?.[0]?.key === "daily"
      && JSON.stringify(ov.spec.requesters) === '[{"kind":"all"}]' && ov.spec.requesters_set === true && !("app_id" in ov.spec) && !("run_host" in ov.spec)
      && Array.isArray(ov.spec.tool_choices) && Array.isArray(ov.runs) && ov.feedback?.[0]?.delivered === true && ov.viewer_may_request === true, ov.spec);
    // D7 회사 목표 — 볼 수 있는 목적 전부와 주인 · 대표 지표
    const goals = await h.call(who.growth(now), "record_goals", { status: "all" });
    const mine = goals.goals.find((g) => g.id === ids.goal);
    chk("D7 회사 목표 — 그 목적이 주인(에이전트)과 지표와 함께 실린다", mine?.owner?.kind === "agent" && mine.owner.key === "conversion" && Array.isArray(mine.measures) && mine.measures.length > 0, mine);
  }
  // ── P 계획(#5975 · 대표 결정 2026-12-07 «목표와 계획은 코어에, 실행은 프로젝트 · 태스크에, 둘은 매핑으로») — 주기 · 계획 항목 · 실행 잇기 · 스크럼 · 회고 ──
  {
    const now = T("2027-05-03");                    // 월요일
    const g = who.growth(now), ceo = who.ceo(now), sales = who.sales(now);
    const job = { surface: "mcp", member: "m-growth", agent: "dyn-cfg", agent_job_id: 9002, now };
    // P1 주기 — 사람이 만들고 연다 · 겹치는 기간은 거절 · 에이전트는 열지 못한다
    const c1 = await h.call(ceo, "plan_cycle_set", { period_start: "2027-05-03", note_md: "결제 전환 실험을 마무리한다" });
    chk("P1 주기를 만든다 — 끝날은 이레째 · 이름은 기간 · 계획 중", c1.period?.[1] === "2027-05-09" && c1.title === "5/3 ~ 5/9" && c1.status === "planned", c1);
    await h.blocked(ceo, "plan_cycle_set", { period_start: "2027-05-06" }, "exists", "P1 다른 주기와 겹치는 기간");
    await h.blocked(ceo, "plan_cycle_set", { note_md: "첫날 없음" }, "incomplete", "P1 첫날 없이 주기를 만든다");
    await h.blocked(job, "plan_cycle_set", { id: c1.cycle_id, status: "active" }, "forbidden", "P1 에이전트가 주기를 연다");
    const c1a = await h.call(ceo, "plan_cycle_set", { id: c1.cycle_id, status: "active", title: "5월 1주" });
    const cyRow = (await itemsPool.query(`SELECT planned_by, planned_at FROM plan_cycle WHERE id=$1`, [c1.cycle_id])).rows[0];
    chk("P1 주기를 열면 진행 중 — 연 사람과 때가 남는다", c1a.status === "active" && c1a.title === "5월 1주" && cyRow.planned_by === "m-ceo" && cyRow.planned_at != null, { c1a, cyRow });
    const CY = c1.cycle_id;

    // P2 계획 항목 — 편집 권한을 확인하지 않은 에이전트 호출은 제안과 자기 항목 관리만 허용한다.
    const goal = await h.call(g, "goal_get", { id: ids.goal });
    const i1 = await h.call(g, "plan_item_set", { cycle_id: CY, statement: "카드 등록 시점 실험 결과를 정리한다", detail_md: "표와 결론 한 쪽", goal_id: ids.goal, priority: "high", due_on: "2027-05-07", sort: 1 });
    const i2 = await h.call(ceo, "plan_item_set", { cycle_id: CY, statement: "세금계산서를 발급한다", track: "fundamental", owner: { member: "m-sales" }, sort: 2 });
    const i3 = await h.call(job, "plan_item_set", { cycle_id: CY, statement: "가격 실험 초안을 쓴다", sort: 3 });
    chk("P2 기본 담당은 작성자이고 따로 지정할 수 있다. 계획 편집 권한이 확인되지 않은 에이전트는 제안만 한다",
      i1.status === "planned" && i1.owner === "m-growth" && i2.status === "planned" && i2.owner === "m-sales" &&
      i3.status === "proposed" && i3.owner === "agent:dyn-cfg" && /계획 편집 권한이 있는 구성원이 확정/.test(i3.note ?? ""), { i1, i2, i3 });
    await h.blocked(g, "plan_item_set", { cycle_id: CY, track: "없는구분" }, "incomplete", "P2 결과 한 줄 없이 · 모르는 구분");
    await h.blocked(job, "plan_item_set", { cycle_id: CY, statement: "바로 계획으로", status: "planned" }, "forbidden", "P2 에이전트가 계획으로 바로 적는다");
    await h.blocked(job, "plan_item_set", { id: i3.item_id, status: "planned" }, "forbidden", "P2 에이전트가 자기 제안을 계획으로 받는다");
    await h.blocked(job, "plan_item_set", { id: i1.item_id, statement: "남의 항목" }, "not_yours", "P2 에이전트가 남의 계획 항목을 고친다");
    await h.blocked(g, "plan_item_set", { id: i1.item_id, goal_id: 999999 }, "not_found", "P2 없는 목적에 잇는다");
    //  돌아가는 길 — 제안을 거뒀다가(버림) 계획으로 되살리면 사람의 승인 없이 계획이 된다. 에이전트가 옮기는 길은 정해 둔 것뿐이다(격리 검토 2026-12-07).
    const loop = await h.call(job, "plan_item_set", { cycle_id: CY, statement: "돌아가는 길로 스스로 받으려는 제안" });
    await h.call(job, "plan_item_set", { id: loop.item_id, status: "dropped", close_note: "거둔다" });
    await h.blocked(job, "plan_item_set", { id: loop.item_id, status: "planned" }, "forbidden", "P2 에이전트가 거둔 제안을 계획으로 되살린다(제안 → 버림 → 계획)");
    await h.blocked(job, "plan_item_set", { id: loop.item_id, status: "active" }, "forbidden", "P2 에이전트가 거둔 제안을 진행으로 되살린다");
    await h.blocked(job, "plan_item_set", { id: loop.item_id, status: "carried_over", carry_to: CY }, "forbidden", "P2 에이전트가 거둔 제안을 다음 주기로 넘겨 계획으로 만든다");
    const loopRow = (await itemsPool.query(`SELECT status, (SELECT count(*)::int FROM plan_item WHERE carried_from_id = $1) AS next FROM plan_item WHERE id=$1`, [loop.item_id])).rows[0];
    chk("P2 막힌 뒤에도 그 제안은 버림 그대로이고 넘겨 만든 항목이 없다", loopRow.status === "dropped" && loopRow.next === 0, loopRow);
    await itemsPool.query(`DELETE FROM plan_item WHERE id=$1`, [loop.item_id]);   // 뒤의 수 세기(항목 셋)에 섞이지 않게 걷는다
    await h.call(g, "plan_item_set", { id: i3.item_id, status: "planned" });
    await h.blocked(job, "plan_item_set", { id: i3.item_id, status: "proposed" }, "forbidden", "P2 에이전트가 받은 계획을 제안으로 되돌린다");
    const i3b = await h.call(job, "plan_item_set", { id: i3.item_id, status: "active" });
    chk("P2 사람이 제안을 받으면 계획 · 그 뒤 에이전트가 자기 항목을 진행으로 옮긴다", i3b.status === "active", i3b);
    const i1m = await h.call(g, "plan_item_set", { id: i1.item_id, measure_id: goal.measures[0].id, clear: ["due_on"] });
    const i1row = (await itemsPool.query(`SELECT measure_id, due_on, priority FROM plan_item WHERE id=$1`, [i1.item_id])).rows[0];
    chk("P2 목적의 지표를 달고 칸을 비운다(clear)", i1m.item_id === i1.item_id && Number(i1row.measure_id) === goal.measures[0].id && i1row.due_on === null && i1row.priority === "high", i1row);
    const back = await h.call(ceo, "plan_item_set", { statement: "온보딩 문서를 고친다", owner: { none: true } });
    chk("P2 주기 없이 적으면 후보 — 맡은 쪽을 비울 수 있다", back.cycle_id === null && back.owner === null, back);

    // P3 실행 잇기 — 누가 어떤 길로 이었는지 남는다 · 에이전트는 자기가 이은 것만 뗀다
    const l1 = await h.call(g, "plan_item_link", { id: i1.item_id, add_project_ids: [100], via: "session" });
    const l3 = await h.call(job, "plan_item_link", { id: i3.item_id, add_project_ids: [101, 101], note: "이의 검토가 가격 실험의 앞 단계다" });
    const linkRows = (await itemsPool.query(`SELECT plan_item_id::int AS item, project_id, linked_by, linked_via, note FROM plan_item_project ORDER BY project_id`)).rows;
    chk("P3 실행을 잇는다 — 사람(세션) · 에이전트(까닭과 함께) · 같은 것을 두 번 이어도 한 번", l1.linked === 1 && l3.added.length === 1 && linkRows.length === 2
      && linkRows[0].linked_via === "session" && linkRows[0].linked_by === "m-growth" && linkRows[1].linked_via === "agent" && linkRows[1].linked_by === "agent:dyn-cfg" && /앞 단계/.test(linkRows[1].note), linkRows);
    await h.blocked(job, "plan_item_link", { id: i1.item_id, remove_project_ids: [100] }, "not_yours", "P3 에이전트가 사람이 이은 연결을 뗀다");
    await h.blocked(g, "plan_item_link", { id: i1.item_id, add_project_ids: [999999] }, "not_found", "P3 없는 프로젝트를 잇는다");
    await h.blocked(g, "plan_item_link", { id: i1.item_id }, "incomplete", "P3 이을 것도 뗄 것도 없다");

    // P4 주기의 계획 읽기 — 붙은 실행 · 목적 · 어긋남(실행 없음 · 목적 없음) · 후보
    const board = await h.call(g, "plan_board", { cycle_id: CY, backlog: true });
    const bi = (id) => board.items.find((x) => x.id === id);
    chk("P4 주기의 계획 — 항목 셋이 차례대로 · 맡은 쪽의 얼굴(에이전트는 kind agent) · 목적과 지표 · 붙은 실행",
      board.items.map((x) => x.id).join() === [i1.item_id, i2.item_id, i3.item_id].join() && bi(i3.item_id).owner?.kind === "agent" && bi(i2.item_id).owner?.id === "m-sales"
      && bi(i1.item_id).goal?.id === ids.goal && bi(i1.item_id).measure?.id === goal.measures[0].id && bi(i1.item_id).projects?.[0]?.id === 100 && bi(i1.item_id).projects[0].name === "카드 등록 시점 실험"
      && bi(i3.item_id).projects?.[0]?.level === "task" && bi(i3.item_id).projects[0].parent_id === 100, board.items);
    chk("P4 어긋남과 후보 — 실행이 안 붙은 항목 하나 · 목적에 안 이어진 항목 둘 · 후보 하나", board.summary.unlinked === 1 && board.summary.no_goal === 2 && board.summary.active === 1
      && board.backlog?.length === 1 && board.backlog[0].id === back.item_id && board.cycles?.[0]?.id === CY && board.cycles[0].items === 3, { summary: board.summary, backlog: board.backlog });
    const mineOnly = await h.call(sales, "plan_board", { on: "2027-05-05", owner: "me", track: "fundamental", status: "planned" });
    chk("P4 날짜로 주기를 찾고 맡은 쪽 · 구분 · 상태로 거른다", mineOnly.cycle?.id === CY && mineOnly.items.length === 1 && mineOnly.items[0].id === i2.item_id && mineOnly.backlog === undefined, mineOnly.items);
    const byGoal = await h.call(g, "plan_board", { cycle_id: CY, goal_id: ids.goal });
    const none = await h.call(g, "plan_board", { on: "2028-01-05" });
    chk("P4 목적으로 거른다 · 주기가 없는 날은 빈 계획과 안내", byGoal.items.length === 1 && none.cycle === null && none.items.length === 0 && /plan_cycle_set/.test(none.note ?? ""), { byGoal: byGoal.items.length, none: none.note });

    // P5 계획에 이어지지 않은 실행 — 그 기간에 생긴 것 가운데 자기도 윗 프로젝트도 안 붙은 것
    await h.sql(`INSERT INTO project (id, level, name, created_by, created_at) VALUES (110, 'project', '계획에 없던 경쟁사 조사', 'm-growth', '2027-05-04T03:00:00Z');
                 INSERT INTO project (id, level, parent_id, name, created_at) VALUES (111, 'task', 100, '실험 표 만들기', '2027-05-04T03:00:00Z');
                 SELECT setval(pg_get_serial_sequence('project','id'), (SELECT max(id) FROM project));`);
    const un = await h.call(job, "plan_unlinked", { cycle_id: CY });
    const unMine = await h.call(sales, "plan_unlinked", { from: "2027-05-03", to: "2027-05-09", owner: "me", limit: 5 });
    chk("P5 이어지지 않은 실행 — 윗 프로젝트가 붙은 태스크는 빼고 · 이을 후보(그 주기의 항목)와 함께 · 만든 쪽으로 거른다",
      un.rows.map((r) => r.id).join() === "110" && un.candidates.length === 3 && un.from === "2027-05-03" && un.to === "2027-05-09" && unMine.rows.length === 0 && /plan_item_link/.test(un.next), { rows: un.rows, mine: unMine.rows });

    // P5' 공개범위 — 볼 수 없는 프로젝트는 «있다» 만(이름 없음) · 볼 수 없는 목적은 글 없이 · 그것으로 거르거나 이을 수 없다
    await h.sql(`INSERT INTO project (id, level, name, draft, created_by, created_at) VALUES (120, 'project', '대표만 보는 인수 검토', true, 'm-ceo', '2027-05-04T03:00:00Z');
                 SELECT setval(pg_get_serial_sequence('project','id'), (SELECT max(id) FROM project));`);
    await h.call(ceo, "plan_item_link", { id: i2.item_id, add_project_ids: [120] });
    const seenByCeo = (await h.call(ceo, "plan_board", { cycle_id: CY })).items.find((x) => x.id === i2.item_id).projects[0];
    const seenByGrowth = (await h.call(g, "plan_board", { cycle_id: CY })).items.find((x) => x.id === i2.item_id).projects[0];
    const oneByGrowth = (await h.call(g, "plan_item_get", { id: i2.item_id })).projects[0];
    const unGrowth = await h.call(g, "plan_unlinked", { from: "2027-05-03", to: "2027-05-09" });
    await h.sql(`INSERT INTO project (id, level, name, draft, created_by, created_at) VALUES (121, 'project', '대표만 보는 다른 초안', true, 'm-ceo', '2027-05-04T03:00:00Z');
                 SELECT setval(pg_get_serial_sequence('project','id'), (SELECT max(id) FROM project));`);
    const unGrowth2 = await h.call(g, "plan_unlinked", { from: "2027-05-03", to: "2027-05-09" }), unCeo2 = await h.call(ceo, "plan_unlinked", { from: "2027-05-03", to: "2027-05-09" });
    chk("P5' 볼 수 없는 프로젝트 — 만든 사람에게는 이름이, 다른 사람에게는 «있다» 만 간다(주기의 계획 · 항목 하나) · 이어지지 않은 실행에도 남의 비공개는 안 실린다",
      seenByCeo.name === "대표만 보는 인수 검토" && seenByGrowth.hidden === true && seenByGrowth.id === 120 && !("name" in seenByGrowth) && !("parent_name" in seenByGrowth) && oneByGrowth.hidden === true && !("name" in oneByGrowth)
      && !JSON.stringify(unGrowth).includes("인수 검토") && !unGrowth2.rows.some((r) => r.id === 121) && unCeo2.rows.some((r) => r.id === 121), { seenByGrowth, oneByGrowth, growth: unGrowth2.rows.map((r) => r.id), ceo: unCeo2.rows.map((r) => r.id) });
    await h.blocked(g, "plan_item_link", { id: i1.item_id, add_project_ids: [121] }, "not_found", "P5' 볼 수 없는 프로젝트를 잇는다");
    await h.sql(`DELETE FROM project WHERE id = 121`);
    const secret = await h.call(ceo, "goal_propose", { statement: "내년 가격을 올린다", criteria_md: "이사회 승인", owner: { member: "m-ceo" }, visibility: "members", reason: "대표만 아는 목적", apply: true });
    const hid = await h.call(ceo, "plan_item_set", { statement: "가격 인상안을 쓴다", goal_id: secret.goal_id, owner: { member: "m-ceo" } });
    const blCeo = (await h.call(ceo, "plan_board", { cycle_id: CY, backlog: true })).backlog.find((x) => x.id === hid.item_id);
    const blGrowth = (await h.call(g, "plan_board", { cycle_id: CY, backlog: true })).backlog.find((x) => x.id === hid.item_id);
    chk("P5' 볼 수 없는 목적 — 볼 수 있는 사람에게는 목적의 글이, 다른 사람에게는 글 없이 «있다» 만 간다", blCeo.goal?.statement === "내년 가격을 올린다" && blGrowth.goal?.hidden === true && !("statement" in blGrowth.goal) && !JSON.stringify(blGrowth).includes("가격을 올린다"), { blCeo: blCeo.goal, blGrowth: blGrowth.goal });
    await h.blocked(g, "plan_board", { cycle_id: CY, goal_id: secret.goal_id }, "not_found", "P5' 볼 수 없는 목적으로 계획을 거른다");
    await h.blocked(g, "plan_item_set", { id: i1.item_id, goal_id: secret.goal_id }, "not_found", "P5' 볼 수 없는 목적에 잇는다");
    await h.call(ceo, "plan_item_set", { id: hid.item_id, status: "dropped", close_note: "시험 자료를 걷는다" });

    // P6 스크럼 — 자기 하루만 · 번호가 같은 줄은 제자리에서 · 끝냄 표시는 날을 가리지 않는다
    const s1 = await h.call(g, "scrum_write", { day: "2027-05-03", plan: [{ body: "(업무) 실험 결과 표를 정리한다", plan_item_id: i1.item_id }, { body: "표 검산", depth: 1 }, { body: "세금계산서 확인" }], note_md: "막힌 것 없음" });
    await h.call(job, "scrum_write", { day: "2027-05-03", plan: [{ body: "가격 실험 초안을 쓴다", plan_item_id: i3.item_id }] });
    const wk = await h.call(g, "scrum_get", { on: "2027-05-05" });
    const mine0 = wk.entries.find((e) => e.owner.id === "m-growth" && e.day === "2027-05-03");
    chk("P6 스크럼을 적고 한 주로 읽는다 — 주체 × 날 · 줄의 차례 · 세부 항목 · 가리키는 계획 항목 · 처음 쓴 때",
      s1.plan === 3 && wk.from === "2027-05-03" && wk.to === "2027-05-09" && wk.me === "m-growth" && wk.entries.length === 2 && mine0.plan.map((l) => l.depth).join() === "0,1,0"
      && mine0.plan[0].plan_item_id === i1.item_id && /정리한다/.test(mine0.plan[0].plan_item_statement) && mine0.written_at != null && mine0.note_md === "막힌 것 없음"
      && wk.entries.find((e) => e.owner.kind === "agent")?.owner.key === "dyn-cfg", wk.entries);
    const g2 = who.growth(T("2027-05-04"));
    const ck = await h.call(g2, "scrum_write", { check: [{ id: mine0.plan[0].id, done: true }] });
    await h.call(g2, "scrum_write", { day: "2027-05-04", plan: [{ body: "세금계산서 확인", first_day: "2027-05-03" }], extra: [{ body: "고객 문의에 답했다", done: true }] });
    await h.blocked(job, "scrum_write", { check: [{ id: mine0.plan[0].id, done: false }] }, "not_yours", "P6 남의 스크럼 줄을 고친다");
    await h.blocked(g2, "scrum_write", { day: "2027-05-04" }, "incomplete", "P6 적을 것 없이 스크럼을 적는다");
    await h.blocked(g2, "scrum_write", { day: "2027-05-04", plan: [{ body: "  " }] }, "incomplete", "P6 빈 줄");
    //  고치기 — 첫 줄은 번호를 실어 제자리에서(끝냄과 그때가 남는다), 세부 항목은 빼고, 메모는 비운다
    await h.call(g2, "scrum_write", { day: "2027-05-03", plan: [{ id: mine0.plan[0].id, body: "(업무) 실험 결과 표를 정리했다" }, { id: mine0.plan[2].id, body: "세금계산서 확인" }], clear: ["note_md"] });
    const wk2 = await h.call(g2, "scrum_get", { from: "2027-05-03", to: "2027-05-04", owner: "me" });   // 내 것만 — 다른 사람의 줄은 섞이지 않는다
    const d3 = wk2.entries.find((e) => e.day === "2027-05-03"), d4 = wk2.entries.find((e) => e.day === "2027-05-04");
    chk("P6 끝냄 표시 · 제자리 고치기 · 넘겨 온 일 · 계획 밖에 한 일", ck.checked?.length === 1 && d3.plan.length === 2 && d3.plan[0].id === mine0.plan[0].id && d3.plan[0].done === true && d3.plan[0].done_at != null
      && /정리했다/.test(d3.plan[0].body) && d3.note_md === null && d4.plan[0].first_day === "2027-05-03" && d4.extra.length === 1 && d4.extra[0].done === true && wk2.entries.length === 2, { d3, d4 });
    chk("P6 적은 줄의 번호를 차례대로 돌려준다(화면이 받아 두어 다음 저장이 제자리에서 고친다)", JSON.stringify(s1.line_ids?.plan) === JSON.stringify(mine0.plan.map((l) => l.id)), { got: s1.line_ids, read: mine0.plan.map((l) => l.id) });
    //  같은 열쇠로 다시 부르면 처음의 응답을 돌려주고 다시 쓰지 않는다 · 같은 번호가 두 번 오면 뒤의 것은 새 줄이다(앞 줄을 덮어쓰지 않는다)
    const sal = who.sales(T("2027-05-04"));
    const k1 = await h.call(sal, "scrum_write", { day: "2027-05-04", plan: [{ body: "견적서를 보낸다" }], op_key: "p6-sales-1" });
    const k2 = await h.call(sal, "scrum_write", { day: "2027-05-04", plan: [{ body: "견적서를 보낸다" }], op_key: "p6-sales-1" });
    const dup = await h.call(sal, "scrum_write", { day: "2027-05-04", plan: [{ id: k1.line_ids.plan[0], body: "견적서를 보냈다", done: true }, { id: k1.line_ids.plan[0], body: "같은 번호를 단 둘째 줄" }] });
    const salDay = (await h.call(sal, "scrum_get", { from: "2027-05-04", to: "2027-05-04", owner: "me" })).entries[0];
    chk("P6 같은 열쇠의 재시도는 줄을 다시 넣지 않는다 · 같은 번호를 두 번 실으면 앞 줄은 제자리에서, 뒤 줄은 새 줄로", k2.replayed === true && k2.entry_id === k1.entry_id && dup.line_ids.plan[0] === k1.line_ids.plan[0] && dup.line_ids.plan[1] !== k1.line_ids.plan[0]
      && salDay.plan.length === 2 && salDay.plan[0].body === "견적서를 보냈다" && salDay.plan[0].done === true && salDay.plan[1].body === "같은 번호를 단 둘째 줄", { k2, dup, plan: salDay.plan });
    //  #6578 보던 판 — 읽은 그날의 updated_at 을 실어 오면 그 사이 바뀐 날은 쓰지 않고 stale(409) · 안 실으면 종전 그대로
    const iso = (v) => (v ? new Date(v).toISOString() : "");
    const seen = (await h.call(sal, "scrum_get", { from: "2027-05-04", to: "2027-05-04", owner: "me" })).entries[0];
    const fresh = await h.call(who.sales(T("2027-05-04", 10)), "scrum_write", { day: "2027-05-04", plan: [...seen.plan.map((l) => ({ id: l.id, body: l.body })), { body: "다른 창에서 더한 줄" }], base_updated_at: iso(seen.updated_at) });
    const stale = await h.blocked(who.sales(T("2027-05-04", 11)), "scrum_write", { day: "2027-05-04", plan: [{ id: seen.plan[0].id, body: "옛 화면에서 고친 줄" }], base_updated_at: iso(seen.updated_at) }, "stale", "P6 옛 판을 보고 통째로 맞춘다");
    await h.blocked(who.sales(T("2027-05-04", 11)), "scrum_write", { day: "2027-05-04", note_md: "옛 판", base_updated_at: "none" }, "stale", "P6 없던 날이라 믿고 적는데 그날이 이미 있다");
    const after = (await h.call(sal, "scrum_get", { from: "2027-05-04", to: "2027-05-04", owner: "me" })).entries[0];
    const nextOk = await h.call(who.sales(T("2027-05-04", 12)), "scrum_write", { day: "2027-05-04", plan: after.plan.map((l) => ({ id: l.id, body: l.body })), base_updated_at: iso(after.updated_at) });
    const newDay = await h.call(who.sales(T("2027-05-07", 9)), "scrum_write", { day: "2027-05-07", plan: [{ body: "새 날의 첫 줄" }], base_updated_at: "none" });
    await h.blocked(who.sales(T("2027-05-04", 12)), "scrum_write", { day: "2027-05-04", plan: [{ body: "틀린 판" }], base_updated_at: "어제쯤" }, "incomplete", "P6 판이 시각이 아니다");
    chk("P6 보던 판이 같으면 쓰고 새 판(updated_at)을 돌려준다 · 다르면 쓰지 않는다(그 사이 더한 줄이 남는다) · 없던 날은 'none' 으로 처음 쓴다",
      iso(fresh.updated_at) === iso(after.updated_at) && iso(fresh.updated_at) !== iso(seen.updated_at) && stale.status === 409 && stale.extra?.updated_at === iso(after.updated_at)
      && after.plan.some((l) => l.body === "다른 창에서 더한 줄") && !after.plan.some((l) => l.body === "옛 화면에서 고친 줄") && after.note_md !== "옛 판"
      && iso(nextOk.updated_at) !== iso(after.updated_at) && newDay.plan === 1, { fresh: fresh.updated_at, seen: seen.updated_at, after: after.updated_at, stale: stale.extra, plan: after.plan.map((l) => l.body) });
    //  끝냄 표시만 바꾼 것(check)도 그날의 판을 올린다 — 옛 판을 보고 통째로 맞추는 저장이 그 표시를 되돌리지 않는다
    const cur = (await h.call(sal, "scrum_get", { from: "2027-05-04", to: "2027-05-04", owner: "me" })).entries[0];
    const open1 = cur.plan.find((l) => !l.done);
    if (open1) await h.call(who.sales(T("2027-05-04", 13)), "scrum_write", { check: [{ id: open1.id, done: true }] });
    if (open1) await h.blocked(who.sales(T("2027-05-04", 14)), "scrum_write", { day: "2027-05-04", plan: cur.plan.map((l) => ({ id: l.id, body: l.body, done: !!l.done })), base_updated_at: iso(cur.updated_at) }, "stale", "P6 옛 판을 보고 끝냄 표시를 되돌린다");
    const cur2 = (await h.call(sal, "scrum_get", { from: "2027-05-04", to: "2027-05-04", owner: "me" })).entries[0];
    chk("P6 끝냄 표시만 바꿔도 판이 오른다 · 옛 판의 저장은 그 표시를 되돌리지 않는다",
      !!open1 && cur2.plan.find((l) => l.id === open1.id)?.done === true && iso(cur2.updated_at) !== iso(cur.updated_at), { open1, before: cur.updated_at, after: cur2.updated_at, plan: cur2.plan });
    //  같은 사람이 같은 날을 동시에 처음 쓴다(탭 둘 · 화면과 세션) — 둘 다 되고 그날은 하나다
    const both = await Promise.allSettled([call("scrum_write", who.sales(T("2027-05-05")), { day: "2027-05-05", plan: [{ body: "동시에 쓴 첫째" }] }), call("scrum_write", who.sales(T("2027-05-05")), { day: "2027-05-05", plan: [{ body: "동시에 쓴 둘째" }] })]);
    const dayRows = (await itemsPool.query(`SELECT count(*)::int AS n FROM scrum_entry WHERE owner='m-sales' AND day='2027-05-05'`)).rows[0];
    chk("P6 같은 날을 동시에 처음 써도 둘 다 되고 그날의 스크럼은 하나다(유일 제약에 걸려 실패하지 않는다)", both.every((r) => r.status === "fulfilled") && dayRows.n === 1, { both: both.map((r) => r.status === "fulfilled" ? "ok" : String(r.reason?.message).slice(0, 80)), dayRows });
    const late = await h.call(who.growth(T("2027-05-05", 20)), "scrum_write", { plan: [{ body: "날을 주지 않은 스크럼" }] });
    chk("P6 날을 안 주면 워크스페이스 시간대의 오늘이다(UTC 5일 20시 = 서울 6일)", late.day === "2027-05-06", late);
    const one = await h.call(g, "plan_item_get", { id: i1.item_id });
    chk("P6 계획 항목 하나 — 주기 · 붙은 실행 · 그 항목을 가리키는 스크럼 줄", one.cycle?.id === CY && one.projects.length === 1 && one.scrum_lines.length === 1 && one.scrum_lines[0].day === "2027-05-03" && one.scrum_lines[0].done === true && one.scrum.done === 1, one);

    // P7 회고 · 주기 닫기 — 못 끝낸 항목은 다음 주기로 넘어가고 붙은 실행도 따라간다
    const r1 = await h.call(g, "retro_write", { cycle_id: CY, keep: [{ body: "아침 스크럼으로 하루를 정했다" }], problem: [{ body: "회고를 한 번 건너뛰었다" }, { body: "수요일", depth: 1 }], tries: [{ body: "금요일 4시에 회고한다" }] });
    await h.call(job, "retro_write", { cycle_id: CY, keep: [{ body: "초안을 먼저 보였다" }] });
    await h.blocked(g, "retro_write", { on: "2028-01-05", keep: [{ body: "주기 없는 날" }] }, "not_found", "P7 주기가 없는 날의 회고");
    await h.call(g, "plan_item_set", { id: i1.item_id, status: "done", close_note: "표와 결론을 공유했다" });
    const closed = await h.call(ceo, "plan_cycle_set", { id: CY, status: "closed", close_note: "실험 정리 끝 · 가격 초안은 다음 주기로", carry_unfinished: true });
    const next = await h.call(g, "plan_board", { cycle_id: closed.carried_to?.cycle_id });
    const carried3 = next.items.find((x) => x.carried_from_id === i3.item_id);
    chk("P7 주기를 닫으며 못 끝낸 항목 둘을 넘긴다 — 다음 주기가 없으면 같은 길이로 만든다 · 붙은 실행이 따라간다 · 남은 것 없음",
      r1.keep === 1 && r1.problem === 2 && r1.tries === 1 && closed.status === "closed" && closed.carried_item_ids?.length === 2 && closed.unfinished === 0 && next.cycle?.title === "5/10 ~ 5/16" && next.cycle.status === "planned"
      && next.items.length === 2 && next.items.every((x) => x.status === "planned") && carried3?.projects?.[0]?.id === 101 && carried3.owner?.key === "dyn-cfg", { closed, next: next.items });
    const old = await h.call(g, "plan_board", { cycle_id: CY });
    chk("P7 닫힌 주기 — 끝낸 것 하나 · 넘긴 것 둘(어디로 넘겼는지)", old.summary.done === 1 && old.summary.carried_over === 2 && old.items.find((x) => x.id === i3.item_id).carried_to_id === carried3.id && old.cycle.closed_by === "m-ceo", old.summary);
    await h.blocked(g, "plan_item_set", { cycle_id: CY, statement: "닫힌 주기에 넣는다" }, "bad_state", "P7 닫힌 주기에 항목을 넣는다");
    const c3 = await h.call(job, "plan_cycle_set", { period_start: "2027-05-17", title: "5월 3주" });
    const moved = await h.call(g, "plan_item_set", { id: carried3.id, status: "carried_over", carry_to: c3.cycle_id, close_note: "가격 회의가 밀렸다" });
    const chain = await h.call(g, "plan_item_get", { id: moved.carried_item_id });
    chk("P7 에이전트는 계획 중인 주기를 만들어 둘 수 있다 · 항목 하나만 넘기면 내력이 이어진다(두 주기째)", c3.status === "planned" && moved.status === "carried_over" && moved.carried_to?.cycle_id === c3.cycle_id
      && chain.carried_chain.length === 2 && chain.carried_chain[1].id === i3.item_id && chain.projects?.[0]?.id === 101, { moved, chain: chain.carried_chain });
    await h.blocked(g, "plan_item_set", { id: i2.item_id, status: "carried_over" }, "incomplete", "P7 넘겨받을 주기 없이 넘긴다");
    //  끝낸 항목은 넘기지 못한다 — 넘기면 끝낸 일이 다음 주기의 계획으로 다시 선다(넘겨받을 주기는 열려 있는 다른 주기다 — 막는 까닭이 상태뿐이게).
    await h.blocked(g, "plan_item_set", { id: i1.item_id, status: "carried_over", carry_to: c3.cycle_id }, "bad_state", "P7 끝낸 항목을 다음 주기로 넘긴다(계획 · 진행인 항목만 넘긴다)");

    // P7b 함께 하는 쪽 · 지난 계획 복사(#6081) — 맡은 쪽 말고 같이 하는 쪽 · 복사해 온 일은 앞 주기를 닫으며 또 넘기지 않는다(앞의 수 세기와 섞이지 않게 먼 주기로)
    const cA = await h.call(ceo, "plan_cycle_set", { period_start: "2027-07-05", status: "active" });
    const cB = await h.call(ceo, "plan_cycle_set", { period_start: "2027-07-12" });
    const w1 = await h.call(ceo, "plan_item_set", { cycle_id: cA.cycle_id, statement: "온보딩을 같이 검수한다", with: [{ member: "m-sales" }, { member: "m-ceo" }, { member: "m-sales" }] });
    const w1v = await h.call(g, "plan_item_get", { id: w1.item_id });
    chk("P7b 함께 하는 쪽 — 맡은 쪽과 겹친 사람은 빼고 한 번씩만 남는다", w1v.owner?.id === "m-ceo" && w1v.with?.length === 1 && w1v.with[0].id === "m-sales" && w1v.with[0].kind === "member", { owner: w1v.owner, with: w1v.with });
    const salesBoard = await h.call(who.sales(T("2027-07-06")), "plan_board", { cycle_id: cA.cycle_id, owner: "me" });
    chk("P7b 맡은 쪽으로 거르면 함께 하는 항목도 나온다", salesBoard.items.some((x) => x.id === w1.item_id), salesBoard.items.map((x) => x.id));
    await h.blocked(ceo, "plan_item_set", { id: w1.item_id, with: [{ none: true }] }, "invalid", "P7b 함께 하는 쪽에 «없음»을 넣는다");
    const w3 = await h.call(ceo, "plan_item_set", { cycle_id: cA.cycle_id, statement: "가입 화면 문구를 고친다", with: [{ member: "m-growth" }] });
    await h.call(ceo, "plan_item_set", { id: w3.item_id, owner: { member: "m-growth" } });
    const w3v = await h.call(g, "plan_item_get", { id: w3.item_id });
    chk("P7b 함께 하던 쪽이 맡은 쪽이 되면 함께 하는 쪽에서 빠진다", w3v.owner?.id === "m-growth" && (w3v.with ?? []).length === 0, { owner: w3v.owner, with: w3v.with });
    const w2 = await h.call(ceo, "plan_item_set", { cycle_id: cA.cycle_id, statement: "가격표를 고친다" });
    const cp = await h.call(ceo, "plan_item_set", { cycle_id: cB.cycle_id, statement: "가격표를 고친다", copied_from_id: w2.item_id });
    await h.blocked(ceo, "plan_item_set", { id: cp.item_id, copied_from_id: w2.item_id }, "incomplete", "P7b 있는 항목에 복사해 온 출처를 단다(새 항목만)");
    await h.blocked(ceo, "plan_item_set", { cycle_id: cB.cycle_id, statement: "없는 항목의 복사", copied_from_id: 999999 }, "not_found", "P7b 없는 항목을 복사해 온다");
    const closedA = await h.call(ceo, "plan_cycle_set", { id: cA.cycle_id, status: "closed", carry_unfinished: true });
    const nextB = await h.call(g, "plan_board", { cycle_id: cB.cycle_id });
    const carriedW1 = nextB.items.find((x) => x.carried_from_id === w1.item_id);
    chk("P7b 주기를 닫으며 넘길 때 넘겨받을 주기에 복사본이 있는 일은 또 넘기지 않는다 · 넘긴 항목에 함께 하는 쪽도 따라간다",
      closedA.already_copied?.length === 1 && closedA.already_copied[0].item_id === w2.item_id && closedA.already_copied[0].copy_id === cp.item_id && closedA.carried_item_ids?.length === 2
      && nextB.items.filter((x) => x.statement === "가격표를 고친다").length === 1 && nextB.items.find((x) => x.id === cp.item_id)?.copied_from_id === w2.item_id
      && carriedW1?.with?.length === 1 && carriedW1.with[0].id === "m-sales" && closedA.unfinished === 1 && /복사본/.test(closedA.note ?? ""),
      { closedA, items: nextB.items.map((x) => [x.id, x.statement, x.copied_from_id, x.carried_from_id, (x.with ?? []).map((w) => w.id)]) });

    // P8 다음 회고 — 앞 회고의 Try 를 곁에 두고 지켰는지 적는다 · 못 지킨 것은 이어 적는다
    const g3 = who.growth(T("2027-05-14"));
    const rg = await h.call(g3, "retro_get", { on: "2027-05-14" });
    const tryId = rg.previous?.authors?.find((a) => a.author.id === "m-growth")?.tries?.[0]?.id;
    await h.call(g3, "retro_write", { check: [{ id: tryId, done: true }] });
    const r2 = await h.call(g3, "retro_write", { on: "2027-05-14", tries: [{ body: "금요일 4시에 회고한다(달력에 건다)", carried_from_id: tryId }] });
    await h.blocked(who.sales(T("2027-05-14")), "retro_write", { check: [{ id: tryId, done: false }] }, "not_yours", "P8 남의 Try 를 지켰다고 표시한다");
    const firstRetro = await h.call(g3, "retro_get", { cycle_id: CY });
    const meIn = firstRetro.authors.find((a) => a.author.id === "m-growth");
    const rg2 = await h.call(g3, "retro_get", { on: "2027-05-14" });
    chk("P8 회고 읽기 — 주체별 Keep · Problem · Try · 앞 회고의 Try · 그 주기에 끝낸 계획 항목 · 이어 적은 Try",
      rg.cycle?.title === "5/10 ~ 5/16" && rg.previous?.cycle?.id === CY && tryId != null && r2.tries === 1 && firstRetro.authors.length === 2 && meIn.keep.length === 1 && meIn.problem.length === 2 && meIn.problem[1].depth === 1
      && meIn.tries[0].done === true && firstRetro.done_items.length === 1 && firstRetro.done_items[0].id === i1.item_id && firstRetro.previous === null
      && rg2.authors[0].tries[0].carried_from_id === tryId && (await h.call(g3, "retro_get", { on: "2028-01-05" })).cycle === null, { rg: rg.previous, firstRetro, rg2: rg2.authors });

    // P9 옮겨 적기(plan_import) — 관리자가 다른 곳(슬랙 스레드)에 적던 스크럼 · 회고를 그 주인의 것으로 옮긴다.
    //  주인이 직접 적은 것은 덮지 않는다 · 옮겨 온 것은 replace 로만 갈아 끼운다 · 어디서 · 누가 옮겼는지와 처음 쓴 때가 남는다.
    {
      const adm = who.ceo(T("2027-05-20"));
      const SRC = "슬랙 #애자일", URL1 = "https://example.slack.com/archives/C1/p1000", URL2 = "https://example.slack.com/archives/C1/p2000";
      const W1 = "2027-05-10T01:20:00.000Z";
      const iso = (x) => (x == null ? null : new Date(x).toISOString());
      //  빠진 것은 한 번에 — 출처 · 주인(none 은 주인이 아니다) · 날 형식
      const miss = await h.blocked(adm, "plan_import", { scrum: [{ owner: { none: true }, day: "5월 10일", plan: [{ body: "x" }] }] }, "incomplete", "P9 출처 · 주인 · 날 형식이 빠진 옮겨 적기");
      const mf = (miss.extra?.missing ?? []).map((x) => x.field);
      chk("P9 빠진 것을 한 번에 돌려준다 — 출처 · 주인 · 날", ["source", "scrum[0].owner", "scrum[0].day"].every((f) => mf.includes(f)), mf);
      await h.blocked(adm, "plan_import", { source: SRC }, "incomplete", "P9 옮길 스크럼도 회고도 없다");
      //  서로 다른 501일 — 상한이 없으면 그대로 다 적히는 묶음이라 막는 까닭이 상한뿐이다
      await h.blocked(adm, "plan_import", { source: SRC, scrum: Array.from({ length: 501 }, (_, n) => ({ owner: { member: "m-sales" }, day: new Date(Date.UTC(2028, 0, 1 + n)).toISOString().slice(0, 10), note_md: `${n}` })) }, "incomplete", "P9 한 번에 501개를 옮긴다(500개까지)");
      //  관리자가 아니면 · 에이전트면(관리자가 붙인 실행이어도) 막힌다 — 아무것도 적히지 않는다
      const one = { source: SRC, scrum: [{ owner: { member: "m-sales" }, day: "2027-05-10", plan: [{ body: "견적서를 보낸다" }] }] };
      await h.blocked(who.growth(T("2027-05-20")), "plan_import", one, "forbidden", "P9 관리자가 아닌 사람이 남의 스크럼을 옮겨 적는다");
      await h.blocked({ surface: "mcp", member: "m-ceo", admin: true, agent: "dyn-cfg", agent_job_id: 9003, now: T("2027-05-20") }, "plan_import", one, "forbidden", "P9 에이전트가 옮겨 적는다(관리자의 신원으로 돌아도)");
      chk("P9 막힌 옮겨 적기는 아무것도 남기지 않는다", (await itemsPool.query(`SELECT count(*)::int AS n FROM scrum_entry WHERE day='2027-05-10'`)).rows[0].n === 0, "");
      //  주인이 이 앱에서 직접 적은 날(5/11) — 옮겨 오는 것이 그 날을 덮지 않는다(replace 여도)
      await h.call(who.sales(T("2027-05-11")), "scrum_write", { day: "2027-05-11", plan: [{ body: "직접 적은 줄" }] });
      const batch = { source: SRC, scrum: [
        { owner: { member: "m-sales" }, day: "2027-05-10", written_at: W1, ref: URL1, note_md: "막힌 것 없음",
          plan: [{ body: "견적서를 보낸다", depth: 1, done: true, done_at: "2027-05-11T01:00:00.000Z" }, { body: "세부", depth: 1, done: true }, { body: "계약서 검토", first_day: "2027-05-07" }],
          extra: [{ body: "고객 전화에 답했다", done: true }] },
        { owner: { agent: "dyn-cfg" }, day: "2027-05-10", plan: [{ body: "가격 실험 표" }] },
        { owner: { member: "m-sales" }, day: "2027-05-11", plan: [{ body: "옮겨 온 줄" }] },
      ] };
      const dry = await h.call(adm, "plan_import", { ...batch, dry_run: true });
      const after0 = (await itemsPool.query(`SELECT count(*)::int AS n FROM scrum_entry WHERE imported_from IS NOT NULL`)).rows[0].n;
      chk("P9 dry_run 은 세기만 한다 — 새로 둘 · 주인이 직접 적은 날은 건너뜀 · 적힌 것 없음", dry.dry_run === true && dry.scrum.created === 2 && dry.scrum.skipped.length === 1 && dry.scrum.skipped[0].why === "own" && after0 === 0, { dry, after0 });
      const im = await h.call(adm, "plan_import", batch);
      const wk = await h.call(who.growth(T("2027-05-20")), "scrum_get", { from: "2027-05-10", to: "2027-05-11" });
      const s10 = wk.entries.find((e) => e.owner.id === "m-sales" && e.day === "2027-05-10");
      const a10 = wk.entries.find((e) => e.owner.kind === "agent" && e.day === "2027-05-10");
      const s11 = wk.entries.find((e) => e.owner.id === "m-sales" && e.day === "2027-05-11");
      const row10 = (await itemsPool.query(`SELECT written_at, imported_by FROM scrum_entry WHERE owner='m-sales' AND day='2027-05-10'`)).rows[0];
      chk("P9 옮긴 스크럼은 주인의 것 — 처음 쓴 때 · 원문 · 옮긴 사람이 남고 줄(끝냄 · 끝낸 때 · 처음 계획한 날 · 계획 밖)이 그대로 · 맨 앞 줄은 세부 항목이 아니다 · 끝낸 때가 없으면 처음 쓴 때",
        im.scrum.created === 2 && s10?.imported_from === URL1 && row10?.imported_by === "m-ceo" && iso(row10.written_at) === W1 && s10.note_md === "막힌 것 없음"
        && s10.plan.map((l) => l.depth).join() === "0,1,0" && s10.plan[0].done === true && iso(s10.plan[0].done_at) === "2027-05-11T01:00:00.000Z"
        && iso(s10.plan[1].done_at) === W1 && s10.plan[2].done === false && s10.plan[2].first_day === "2027-05-07" && s10.extra[0]?.done === true
        && a10?.owner.key === "dyn-cfg" && a10.imported_from === SRC, { im, s10, a10, row10 });
      chk("P9 주인이 직접 적은 날은 덮지 않는다 — 건너뛰고 까닭(own) · 그 날의 줄은 주인의 것 그대로", im.scrum.skipped.length === 1 && im.scrum.skipped[0].why === "own" && im.scrum.skipped[0].day === "2027-05-11"
        && s11?.plan.length === 1 && s11.plan[0].body === "직접 적은 줄" && s11.imported_from === null, { skipped: im.scrum.skipped, s11 });
      //  같은 것을 다시 옮긴다 — replace 없이는 건너뛰고, replace 면 옮겨 온 것만 갈아 끼운다(줄이 겹치지 않는다)
      const again = await h.call(adm, "plan_import", batch);
      const swap = await h.call(adm, "plan_import", { source: SRC, replace: true, scrum: [{ owner: { member: "m-sales" }, day: "2027-05-10", ref: URL1, plan: [{ body: "다시 옮긴 한 줄" }] },
        { owner: { member: "m-sales" }, day: "2027-05-11", plan: [{ body: "덮으려는 줄" }] }] });
      const bodies = async (d) => (await itemsPool.query(`SELECT l.body FROM scrum_line l JOIN scrum_entry e ON e.id = l.entry_id WHERE e.owner='m-sales' AND e.day=$1 ORDER BY l.section, l.seq`, [d])).rows.map((r) => r.body);
      const b10 = await bodies("2027-05-10"), b11 = await bodies("2027-05-11");
      chk("P9 다시 옮기면 — replace 없이는 건너뜀(imported) · replace 면 갈아 끼움(겹치지 않음) · 주인이 직접 적은 것은 replace 여도 그대로",
        again.scrum.created === 0 && again.scrum.replaced === 0 && again.scrum.skipped.filter((x) => x.why === "imported").length === 2 && again.scrum.skipped.filter((x) => x.why === "own").length === 1
        && swap.scrum.replaced === 1 && swap.scrum.skipped[0]?.why === "own" && b10.join() === "다시 옮긴 한 줄" && b11.join() === "직접 적은 줄", { again, swap, b10, b11 });
      //  하나라도 잘못이면 앞의 것도 적히지 않는다 — 없는 구성원 · 없는 계획 항목을 가리키는 줄
      await h.blocked(adm, "plan_import", { source: SRC, scrum: [{ owner: { member: "m-growth" }, day: "2027-05-12", plan: [{ body: "앞 것" }] }, { owner: { member: "m-nobody" }, day: "2027-05-12", plan: [{ body: "없는 사람" }] }] }, "not_found", "P9 없는 구성원의 스크럼을 옮긴다");
      await h.blocked(adm, "plan_import", { source: SRC, scrum: [{ owner: { member: "m-growth" }, day: "2027-05-12", plan: [{ body: "없는 항목", plan_item_id: 999999 }] }] }, "not_found", "P9 없는 계획 항목을 가리키는 줄을 옮긴다");
      chk("P9 막힌 호출은 앞의 것도 남기지 않는다(호출 하나 = 트랜잭션 하나)", (await itemsPool.query(`SELECT count(*)::int AS n FROM scrum_entry WHERE day='2027-05-12'`)).rows[0].n === 0, "");
      //  회고 — 그 날을 품은 주기로 옮긴다 · 그 주기에 주인이 직접 쓴 회고가 있으면 건너뛴다(5/10~5/16 에는 m-growth 가 직접 쓴 Try 가 있다 — P8)
      const rim = await h.call(adm, "plan_import", { source: SRC, replace: true, retro: [
        { author: { member: "m-sales" }, on: "2027-05-14", written_at: "2027-05-14T05:00:00.000Z", ref: URL2, keep: [{ body: "견적을 빨리 보냈다" }],
          problem: [{ body: "문의가 밀렸다" }, { body: "금요일", depth: 1 }], tries: [{ body: "문의는 그날 답한다", done: true }] },
        { author: { member: "m-growth" }, on: "2027-05-14", keep: [{ body: "덮으려는 회고" }] },
      ] });
      await h.blocked(adm, "plan_import", { source: SRC, retro: [{ author: { member: "m-sales" }, on: "2028-01-05", keep: [{ body: "주기 없는 날" }] }] }, "not_found", "P9 주기가 없는 날의 회고를 옮긴다");
      const rr = await h.call(who.sales(T("2027-05-20")), "retro_get", { on: "2027-05-14" });
      const salesR = rr.authors.find((a) => a.author.id === "m-sales"), growthR = rr.authors.find((a) => a.author.id === "m-growth");
      const rrow = (await itemsPool.query(`SELECT created_at, imported_by FROM retro_note WHERE author='m-sales' AND kind='keep'`)).rows[0];
      chk("P9 옮긴 회고 — 그 주기에 주인의 것으로 · 원문 · 옮긴 사람 · 처음 쓴 때 · 세부 항목 · Try 의 지켰음이 남는다 / 주인이 직접 쓴 회고는 건너뛴다",
        rim.retro.created === 1 && rim.retro.skipped.length === 1 && rim.retro.skipped[0].why === "own" && salesR?.imported_from === URL2 && rrow?.imported_by === "m-ceo"
        && iso(rrow.created_at) === "2027-05-14T05:00:00.000Z" && salesR.problem.map((l) => l.depth).join() === "0,1" && salesR.tries[0]?.done === true
        && growthR?.imported_from === null && !growthR.keep.some((l) => l.body === "덮으려는 회고"), { rim, salesR, growthR, rrow });

      //  옮겨 온 것을 주인이 손대면(끝냄 표시 · 줄 고치기) 주인의 것이 된다 — 그 뒤의 replace 가 주인의 손질을 덮지 않는다(격리 검토 2026-12-07)
      const salesAt = who.sales(T("2027-05-21"));
      const s10b = (await h.call(salesAt, "scrum_get", { from: "2027-05-10", to: "2027-05-10", owner: "me" })).entries[0];
      await h.call(salesAt, "scrum_write", { check: [{ id: s10b.plan[0].id, done: true }] });
      const touched = await h.call(adm, "plan_import", { source: SRC, replace: true, scrum: [{ owner: { member: "m-sales" }, day: "2027-05-10", ref: URL1, plan: [{ body: "주인의 끝냄을 덮으려는 줄" }] }] });
      const s10c = (await h.call(salesAt, "scrum_get", { from: "2027-05-10", to: "2027-05-10", owner: "me" })).entries[0];
      const viaWrite = await h.call(adm, "plan_import", { source: SRC, scrum: [{ owner: { agent: "dyn-cfg" }, day: "2027-05-13", plan: [{ body: "옮겨 온 줄" }] }] });
      await h.call(job, "scrum_write", { day: "2027-05-13", plan: [{ body: "에이전트가 고친 줄" }] });
      const touched2 = await h.call(adm, "plan_import", { source: SRC, replace: true, scrum: [{ owner: { agent: "dyn-cfg" }, day: "2027-05-13", plan: [{ body: "다시 덮으려는 줄" }] }] });
      const a13 = (await h.call(job, "scrum_get", { from: "2027-05-13", to: "2027-05-13", owner: "me" })).entries[0];
      chk("P9 옮겨 온 스크럼을 주인이 손대면(끝냄 표시 · 줄 고치기) 주인의 것 — replace 여도 건너뛰고(own) 손질이 남는다 · «옮겨 옴» 표가 떨어진다",
        touched.scrum.replaced === 0 && touched.scrum.skipped[0]?.why === "own" && s10c.plan[0].done === true && s10c.plan[0].body === "다시 옮긴 한 줄" && s10c.imported_from === null
        && viaWrite.scrum.created === 1 && touched2.scrum.skipped[0]?.why === "own" && a13.plan.map((l) => l.body).join() === "에이전트가 고친 줄" && a13.imported_from === null, { touched, s10c, touched2, a13 });
      const salesTry = rr.authors.find((a) => a.author.id === "m-sales").tries[0];
      await h.call(salesAt, "retro_write", { check: [{ id: salesTry.id, done: false }] });
      const rtouched = await h.call(adm, "plan_import", { source: SRC, replace: true, retro: [{ author: { member: "m-sales" }, on: "2027-05-14", keep: [{ body: "덮으려는 회고" }] }] });
      const salesR2 = (await h.call(salesAt, "retro_get", { on: "2027-05-14" })).authors.find((a) => a.author.id === "m-sales");
      chk("P9 옮겨 온 회고의 Try 를 주인이 표시하면 주인의 것 — replace 여도 건너뛴다(own) · 표시가 남는다",
        rtouched.retro.skipped[0]?.why === "own" && rtouched.retro.replaced === 0 && salesR2.tries[0].done === false && salesR2.keep[0].body === "견적을 빨리 보냈다", { rtouched, salesR2 });
      //  회고 줄을 제자리에서(번호를 실어) 고쳐도 주인의 것 — 새 줄을 더하지 않아도
      const g21 = who.growth(T("2027-05-21"));
      const im21 = await h.call(adm, "plan_import", { source: SRC, retro: [{ author: { member: "m-growth" }, on: "2027-05-21", keep: [{ body: "옮겨 온 Keep" }] }] });
      const k21 = (await h.call(g21, "retro_get", { on: "2027-05-21" })).authors.find((a) => a.author.id === "m-growth").keep[0];
      await h.call(g21, "retro_write", { on: "2027-05-21", keep: [{ id: k21.id, body: "제자리에서 고친 Keep" }] });
      const r21 = await h.call(adm, "plan_import", { source: SRC, replace: true, retro: [{ author: { member: "m-growth" }, on: "2027-05-21", keep: [{ body: "덮으려는 Keep" }] }] });
      const k21b = (await h.call(g21, "retro_get", { on: "2027-05-21" })).authors.find((a) => a.author.id === "m-growth");
      chk("P9 옮겨 온 회고 줄을 주인이 제자리에서 고쳐도 주인의 것 — replace 여도 건너뛰고(own) 고친 글이 남는다", im21.retro.created === 1 && r21.retro.skipped[0]?.why === "own"
        && k21b.keep.map((l) => l.body).join() === "제자리에서 고친 Keep" && k21b.imported_from === null, { r21, k21b });

      //  들어오는 값 — 달력에 없는 날 · 번호가 아닌 번호 · 목록인 주인 · 빈 회고 · 같은 날 두 번 · 줄 상한 · 메모 상한 — DB 오류가 아니라 까닭으로 막힌다
      const bad = await h.blocked(adm, "plan_import", { source: SRC,
        scrum: [{ owner: [{ member: "m-sales" }], day: "2027-02-30", written_at: "2027-02-30T01:00:00Z", plan: [{ body: "x", first_day: "2027-02-29", plan_item_id: "abc" }], note_md: "가".repeat(8001) },
          { owner: { member: "m-sales" }, day: "2027-05-18", plan: [] }],
        retro: [{ author: { member: "m-sales" }, cycle_id: "주기", keep: [], problem: [], tries: [] }] }, "incomplete", "P9 달력에 없는 날 · 번호가 아닌 번호 · 목록인 주인 · 빈 내용 · 긴 메모");
      const bf = (bad.extra?.missing ?? []).map((x) => x.field);
      const wantBad = ["scrum[0].owner", "scrum[0].day", "scrum[0].written_at", "scrum[0].plan[0].first_day", "scrum[0].plan[0].plan_item_id", "scrum[0].note_md", "scrum[1].plan | extra | note_md", "retro[0].cycle_id | on", "retro[0].keep | problem | tries"];
      chk("P9 잘못 든 값은 한 번에 까닭으로 — 2/30 · 없는 시각 · 없는 처음 날 · 번호가 아닌 계획 항목 · 목록인 주인 · 빈 스크럼 · 빈 회고 · 번호가 아닌 주기 · 긴 메모", wantBad.every((f) => bf.includes(f)), { missing: bf, lacking: wantBad.filter((f) => !bf.includes(f)) });
      await h.blocked(adm, "plan_import", { source: SRC, scrum: [{ owner: { member: "m-sales" }, day: "2027-05-18", plan: [{ body: "가" }] }, { owner: { member: "m-sales" }, day: "2027-05-18", plan: [{ body: "나" }] }] }, "invalid", "P9 같은 사람의 같은 날이 한 번에 두 번 온다");
      //  서로 다른 51일 × 200줄 = 10,200줄 — 상한이 없으면 그대로 다 적히는 묶음이라 막는 까닭이 상한뿐이다
      await h.blocked(adm, "plan_import", { source: SRC, scrum: Array.from({ length: 51 }, (_, n) => ({ owner: { member: "m-sales" }, day: new Date(Date.UTC(2027, 5, 1 + n)).toISOString().slice(0, 10), plan: Array.from({ length: 200 }, (_, k) => ({ body: `줄 ${k}` })) })) }, "incomplete", "P9 한 번에 10,000줄을 넘긴다(51일 × 200줄)");
      chk("P9 막힌 값의 호출은 아무것도 남기지 않는다", (await itemsPool.query(`SELECT count(*)::int AS n FROM scrum_entry WHERE day IN ('2027-05-18') OR day >= '2027-06-01'`)).rows[0].n === 0, "");
    }
  }
  chk(`S1 · S2 — 호출 ${calls.length}번이 성공했고 막혀야 하는 호출 ${blocks.length}번이 그 까닭으로 막혔다`, calls.length >= 150 && blocks.length >= 20, { calls: calls.length, blocks: blocks.length });

  // ── L 슬랙 맞추기(#6081 scrum_slack_sync) — 수집기가 자료로 옮겨 둔 슬랙 스크럼 글로 스크럼을 채우고 고친다.
  //  주인이 앱에서 적었거나 손댄 날 · 다른 곳에서 옮겨 온 날은 건드리지 않는다 · 같은 채널에서 옮겨 온 날은 셈이 달라졌을 때만 갈아 끼운다 ·
  //  부른 쪽이 볼 수 있는 자료만 읽는다 · 관리자와 에이전트의 실행만 부른다.
  {
    const CH = "C0TEST01", NAME = "scrum", INST = "T0TEST01";
    const at = (isoT) => (Date.parse(isoT) / 1000).toFixed(6);
    const iso = (x) => (x == null ? null : new Date(x).toISOString());
    const now = T("2027-07-08");                                   // 7/8(목) 18:00 KST — 기본 기간의 끝(오늘)
    const adm = who.ceo(now), job = { surface: "mcp", member: "m-growth", agent: "dyn-cfg", agent_job_id: 9005, now };
    //  수집기(v6/mirror/mirror-source)가 남기는 칸 그대로 — external_id '<채널>:<ts>' · 답글이면 parent_external_id '<채널>:<스레드 ts>' · raw = 슬랙 글 원본
    const put = async (when, user, text, { root = null, bot = false, vis = "open" } = {}) => {
      const ts = at(when), thread = root ? at(root) : bot ? ts : null;
      const raw = { ts, text, ...(bot ? { bot_id: "B0BOT001", subtype: "bot_message" } : { user }), ...(thread ? { thread_ts: thread } : {}) };
      const fields = { ts, ...(thread ? { thread_ts: thread } : {}), container_ref: CH, container_name: NAME, author_external_id: bot ? "B0BOT001" : user, author_is_bot: bot, _item_type: "message" };
      return (await itemsPool.query(`INSERT INTO source (kind, title, body_md, raw, fields, provenance, external_system, external_instance, external_id, parent_external_id, occurred_at, author, visibility)
        VALUES ('slack', $1, $2, $3::jsonb, $4::jsonb, 'observed', 'slack', $5, $6, $7, $8, 'connector:slack', $9) RETURNING id`,
        [text.split("\n")[0], text, JSON.stringify(raw), JSON.stringify(fields), INST, `${CH}:${ts}`, root ? `${CH}:${thread}` : null, when, vis])).rows[0].id;
    };
    //  #6805 — 스크럼을 슬랙에 올리는 단추는 댓글을 달 리마인더가 올라오는 곳에만 선다. 화면은 내 게시 설정이 답한 reminder 로 정한다.
    {
      const settings = appTools.find((c) => c.name === "agile_slack_publish_settings"), me = { userId: "m-growth", projects: ["*"], scopes: ["memory", "context", "items"] };
      const reminder = async () => (await settings.handler({}, me)).reminder, ago = (days) => new Date(Date.now() - days * 86400e3).toISOString(), ASK = "10:30까지 스크럼 내용을 적어주세요.";
      const seen = [await reminder()], put0 = [];
      for (const [days, o] of [[1, {}], [20, { bot: true }], [2, { bot: true, vis: "members" }], [3, { bot: true }]]) { put0.push(await put(ago(days), "U0SALES01", ASK, o)); seen.push(await reminder()); }
      await itemsPool.query(`DELETE FROM source WHERE id = ANY($1)`, [put0]);
      chk("★ L0 게시 단추 — 리마인더가 없거나, 사람이 쓴 글이거나, 14일보다 오래됐거나, 내가 볼 수 없으면 내지 않는다 · 봇의 리마인더가 올라오면 낸다", seen.join() === "false,false,false,false,true", seen);
    }
    const R5 = "2027-07-05T01:00:00Z", R6 = "2027-07-06T01:00:00Z", R7 = "2027-07-07T01:00:00Z";
    for (const r of [R5, R6, R7]) await put(r, null, "10:30까지 스크럼 내용을 적어주세요.", { bot: true });
    const S5 = "2027-07-05T01:30:00Z", S6 = "2027-07-06T01:30:00Z", G5 = "2027-07-05T01:40:00Z", G6 = "2027-07-06T01:40:00Z", LATE = "2027-07-08T15:00:00Z", S7 = "2027-07-07T01:30:00Z";
    await put(S5, "U0SALES01", "직전 영업일 한 일\n [고객] 덱 논의 w/ m-ceo\n\n오늘 할 일\n [고객] 견적서 보내기\n [제품] 로그인 고치기 (w/ m-growth)", { root: R5 });
    await put(G5, "U0GROWTH1", "오늘 할 일\n• 회의록 정리\n• 채용 공고 올리기", { root: R5 });
    await put("2027-07-05T01:45:00Z", "U0STRANGE", "오늘 할 일\n• 남의 일", { root: R5 });                 // 신원이 없는 사람
    await put("2027-07-05T01:47:00Z", "U0PROPOSE", "오늘 할 일\n• 확정 안 된 사람의 일", { root: R5 });     // 신원이 제안(proposed)뿐인 사람
    await put("2027-07-05T01:50:00Z", "U0ADMIN02", "오늘 할 일\n• 슬랙에 쓴 줄", { root: R5 });           // m-admin2 의 7/5 는 시트에서 옮겨 왔다
    const s6id = await put(S6, "U0SALES01", "직전 영업일 한 일\n• 견적서 보내기\n• 고객 전화\n\n오늘 할 일\n• 로그인 고치기\n• 계약서 검토", { root: R6 });
    await put(G6, "U0GROWTH1", "직전 영업일 한 일\n• 회의록 정리\n\n오늘 할 일\n• 슬랙에만 쓴 줄", { root: R6 });    // m-growth 는 7/6 을 앱에서 적었다
    await put(LATE, "U0ADMIN02", "오늘 할 일\n• 늦게 단 답", { root: R6 });                             // 7/9 00:00 KST — 7/6 스레드에 이틀 늦게 단 답
    const s7id = await put(S7, "U0SALES01", "직전 영업일 한 일\n• 계약서 검토\n\n오늘 할 일\n• 잠긴 글의 줄", { root: R7, vis: "members" });
    await h.sql(`INSERT INTO source_member (source_id, subject_kind, member_id) VALUES (${Number(s7id)}, 'member', 'm-growth');
      INSERT INTO person (id, display_name) VALUES ('m-sales', 'm-sales'), ('m-growth', 'm-growth'), ('m-admin2', 'm-admin2'), ('m-ceo', 'm-ceo') ON CONFLICT DO NOTHING;
      INSERT INTO person_identity (person_id, system, external_id, origin, state) VALUES ('m-sales', 'slack', 'U0SALES01', 'manual', 'confirmed'),
        ('m-growth', 'slack', 'U0GROWTH1', 'manual', 'confirmed'), ('m-admin2', 'slack', 'U0ADMIN02', 'manual', 'confirmed'), ('m-ceo', 'slack', 'U0PROPOSE', 'observed', 'proposed');`);
    //  주인이 앱에서 적은 날(m-growth 7/6) · 다른 곳(시트)에서 옮겨 온 날(m-admin2 7/5)
    await h.call(who.growth(T("2027-07-06")), "scrum_write", { day: "2027-07-06", plan: [{ body: "앱에서 적은 줄" }] });
    await h.call(adm, "plan_import", { source: "시트", scrum: [{ owner: { member: "m-admin2" }, day: "2027-07-05", plan: [{ body: "시트에서 옮긴 줄" }] }] });
    const ours = async () => (await itemsPool.query(`SELECT count(*)::int AS n FROM scrum_entry WHERE imported_from LIKE '슬랙 #scrum · %'`)).rows[0].n;
    const entry = async (owner, d) => (await h.call(adm, "scrum_get", { from: d, to: d, owner })).entries[0];

    // L1 누가 · 무엇을 — 관리자가 아닌 사람(대화에서 에이전트로 일해도)은 막힌다 · 빠진 것은 한 번에 · 기간의 상한(31일 · 경계 30일은 된다)
    await h.blocked(who.growth(now), "scrum_slack_sync", { channel: CH }, "forbidden", "L1 관리자가 아닌 사람이 슬랙 맞추기를 부른다");
    await h.blocked({ surface: "mcp", member: "m-growth", agent: "dyn-cfg", steered_by: "m-growth", session_id: "sess-l1", now }, "scrum_slack_sync", { channel: CH }, "forbidden",
      "L1 관리자가 아닌 사람이 대화에서 에이전트로 슬랙 맞추기를 부른다");
    const miss = await h.blocked(adm, "scrum_slack_sync", { channel: "general", from: "2027-02-30" }, "incomplete", "L1 채널 id 가 아니고 달력에 없는 날");
    chk("L1 빠진 것을 한 번에 — 채널 · 날", ["channel", "from"].every((f) => (miss.extra?.missing ?? []).some((x) => x.field === f)), miss.extra?.missing);
    await h.blocked(adm, "scrum_slack_sync", { channel: CH, from: "2027-07-08", to: "2027-07-05" }, "invalid", "L1 from 이 to 보다 뒤");
    await h.blocked(adm, "scrum_slack_sync", { channel: CH, from: "2027-06-01", to: "2027-07-02" }, "invalid", "L1 한 번에 32일을 맞춘다(31일 미만까지)");
    const edge = await h.call(adm, "scrum_slack_sync", { channel: CH, from: "2027-06-02", to: "2027-07-02", dry_run: true });
    chk("L1 경계 — 31일(from + 30)은 된다 · 기간에 글이 없으면 적을 날이 없다(끝냄을 맞추려고 다음 영업일 7/5 의 글까지 읽지만 그 날은 세지 않는다 — 못 맞춘 사람도)",
      edge.window?.from === "2027-06-02" && edge.window.to === "2027-07-02" && edge.window.read_to === "2027-07-05" && edge.created === 0 && edge.skipped.length === 0
      && edge.messages === 5 && edge.unknown_slack_users.length === 0, edge);

    // L2 세어 보기 — 기본 기간(오늘까지 열 영업일) · 적힌 것 없음 · 주인의 날 · 다른 곳에서 옮긴 날 · 못 맞춘 사람(신원 없음 · 제안뿐) · 잠긴 자료는 못 본다
    const dry = await h.call(adm, "scrum_slack_sync", { channel: CH, dry_run: true });
    chk("L2 dry_run 은 세기만 한다 — 기본 기간 6/25 ~ 7/8 · 새로 넷 · 주인의 날(own) · 시트에서 옮긴 날(other_source) · 못 맞춘 사람 둘 · 잠긴 글은 안 읽는다 · 적힌 것 없음",
      dry.dry_run === true && dry.window?.from === "2027-06-25" && dry.window.to === "2027-07-08" && dry.window.read_to === "2027-07-09" && dry.channel_name === NAME
      && dry.created === 4 && dry.replaced === 0 && dry.unchanged === 0 && dry.messages === 8
      && JSON.stringify(dry.skipped.map((s) => [s.owner, s.day, s.why])) === JSON.stringify([["m-admin2", "2027-07-05", "other_source"], ["m-growth", "2027-07-06", "own"]])
      && JSON.stringify(dry.unknown_slack_users) === '["U0PROPOSE","U0STRANGE"]' && (await ours()) === 0, { dry, written: await ours() });

    // L3 적기 — 좁은 기간(7/5 ~ 7/6)이라 7/6 스레드에 늦게 단 답은 읽은 끝 뒤의 글이다(스레드의 답으로 한 번 더 읽는다)
    const w1 = await h.call(adm, "scrum_slack_sync", { channel: CH, from: "2027-07-05", to: "2027-07-06", op_key: "l3-sync-1" });
    const s5e = await entry("m-sales", "2027-07-05"), s6e = await entry("m-sales", "2027-07-06"), g5e = await entry("m-growth", "2027-07-05"), g6e = await entry("m-growth", "2027-07-06");
    const a5e = await entry("m-admin2", "2027-07-05"), a6e = await entry("m-admin2", "2027-07-06");
    const s5row = (await itemsPool.query(`SELECT written_at, imported_by FROM scrum_entry WHERE owner='m-sales' AND day='2027-07-05'`)).rows[0];
    chk("L3 새로 넷 — 끝냄은 다음 영업일 글의 «직전 영업일 한 일» 로(끝낸 때 = 그 글을 쓴 때) · 맞지 않은 줄은 계획 밖 · 처음 쓴 때 · 원문 «슬랙 #채널 · 스레드 · 글» · 옮긴 사람",
      w1.created === 4 && w1.replaced === 0 && w1.window.read_to === "2027-07-07"
      && JSON.stringify(s5e.plan.map((l) => [l.body, l.done])) === JSON.stringify([["[고객] 견적서 보내기", true], ["[제품] 로그인 고치기 (w/ m-growth)", false]])
      && iso(s5e.plan[0].done_at) === S6.replace("Z", ".000Z") && s5e.plan[1].done_at === null && JSON.stringify(s5e.extra.map((l) => [l.body, l.done])) === '[["고객 전화",false]]'
      && iso(s5row.written_at) === S5.replace("Z", ".000Z") && s5row.imported_by === "m-ceo" && s5e.imported_from === `슬랙 #scrum · 스레드 ${at(R5)} · 글 ${at(S5)}`
      && JSON.stringify(g5e.plan.map((l) => [l.body, l.done])) === '[["회의록 정리",true],["채용 공고 올리기",false]]', { w1, s5e, s5row, g5e });
    chk("L3 넘겨 온 날 · 늦게 단 답 — 7/6 의 «로그인 고치기» 는 7/5 의 안 끝낸 같은 일에서(처음 계획한 날 7/5) · 이틀 늦게 단 답도 7/6 스레드의 스크럼",
      JSON.stringify(s6e.plan.map((l) => [l.body, l.first_day, l.done])) === JSON.stringify([["로그인 고치기", "2027-07-05", false], ["계약서 검토", null, false]])
      && JSON.stringify(a6e?.plan.map((l) => l.body)) === '["늦게 단 답"]' && a6e.imported_from === `슬랙 #scrum · 스레드 ${at(R6)} · 글 ${at(LATE)}`, { s6e, a6e });
    chk("L3 주인이 앱에서 적은 날 · 시트에서 옮겨 온 날은 그대로 — 슬랙 글이 그 날에 적히지 않는다",
      JSON.stringify(g6e.plan.map((l) => l.body)) === '["앱에서 적은 줄"]' && g6e.imported_from === null && JSON.stringify(a5e.plan.map((l) => l.body)) === '["시트에서 옮긴 줄"]' && a5e.imported_from === "시트"
      && w1.skipped.some((s) => s.owner === "m-growth" && s.day === "2027-07-06" && s.why === "own") && w1.skipped.some((s) => s.owner === "m-admin2" && s.day === "2027-07-05" && s.why === "other_source"), { g6e, a5e, skipped: w1.skipped });

    // L4 다시 맞추기 — 같은 글이면 아무것도 다시 적지 않는다(줄 번호 그대로) · 같은 열쇠는 처음 응답
    const ids0 = (await itemsPool.query(`SELECT l.id FROM scrum_line l JOIN scrum_entry e ON e.id = l.entry_id WHERE e.imported_from LIKE '슬랙 #scrum · %' ORDER BY l.id`)).rows.map((r) => r.id);
    const w2 = await h.call(adm, "scrum_slack_sync", { channel: CH });
    const w2b = await h.call(adm, "scrum_slack_sync", { channel: CH, from: "2027-07-05", to: "2027-07-06", op_key: "l3-sync-1" });
    const ids1 = (await itemsPool.query(`SELECT l.id FROM scrum_line l JOIN scrum_entry e ON e.id = l.entry_id WHERE e.imported_from LIKE '슬랙 #scrum · %' ORDER BY l.id`)).rows.map((r) => r.id);
    chk("L4 같은 글로 다시 맞추면 넷 다 unchanged — 줄 번호가 그대로다 · 같은 열쇠의 재시도는 처음 응답",
      w2.created === 0 && w2.replaced === 0 && w2.unchanged === 4 && ids0.length === 8 && JSON.stringify(ids0) === JSON.stringify(ids1) && w2b.replayed === true && w2b.created === 4, { w2, ids0, ids1 });

    // L5 슬랙 글을 고치면(수집기가 본문을 갈아 씀) 그 셈이 바뀐 날만 갈아 끼운다
    await itemsPool.query(`UPDATE source SET body_md = $2, raw = jsonb_set(raw, '{text}', to_jsonb($2::text)) WHERE id = $1`,
      [s6id, "직전 영업일 한 일\n• 고객 전화\n\n오늘 할 일\n• 로그인 고치기\n• 계약서 검토"]);
    const w3 = await h.call(adm, "scrum_slack_sync", { channel: CH });
    const s5f = await entry("m-sales", "2027-07-05");
    chk("L5 7/6 글에서 «견적서 보내기» 를 지우면 7/5 만 갈아 끼운다 — 그 줄은 다시 안 끝냄 · 나머지는 unchanged",
      w3.replaced === 1 && w3.unchanged === 3 && w3.created === 0 && s5f.plan[0].done === false && s5f.plan[0].done_at === null && s5f.extra.map((l) => l.body).join() === "고객 전화", { w3, s5f });

    // L6 옮겨 온 날을 주인이 손대면(끝냄 표시) 주인의 것 — 그 뒤 맞추기는 건너뛴다(own) · 손질이 남는다
    await h.call(who.sales(T("2027-07-08")), "scrum_write", { check: [{ id: s5f.plan[0].id, done: true }] });
    const w4 = await h.call(adm, "scrum_slack_sync", { channel: CH });
    const s5g = await entry("m-sales", "2027-07-05");
    chk("L6 주인이 끝냄을 표시한 날은 주인의 것 — 맞추기가 건너뛰고(own) 표시가 남는다",
      w4.skipped.some((s) => s.owner === "m-sales" && s.day === "2027-07-05" && s.why === "own") && w4.replaced === 0 && s5g.plan[0].done === true && s5g.imported_from === null, { w4, s5g });

    // L7 공개범위 — 잠긴 자료(7/7 m-sales 글 · m-growth 만 본다)는 관리자의 맞추기에 안 읽혔다. 그 자료를 보는 에이전트 실행은 읽어 적는다(옮긴 쪽 = 에이전트)
    const w5 = await h.call(job, "scrum_slack_sync", { channel: CH });
    const s7e = await entry("m-sales", "2027-07-07"), s6g = await entry("m-sales", "2027-07-06");
    const s7row = (await itemsPool.query(`SELECT imported_by FROM scrum_entry WHERE owner='m-sales' AND day='2027-07-07'`)).rows[0];
    chk("L7 잠긴 글은 그것을 보는 쪽만 읽는다 — 에이전트 실행이 7/7 을 새로 적고(옮긴 쪽 agent:dyn-cfg) 7/6 의 «계약서 검토» 를 끝냄으로 갈아 끼운다",
      w5.created === 1 && w5.replaced === 1 && s7row?.imported_by === "agent:dyn-cfg" && JSON.stringify(s7e?.plan.map((l) => l.body)) === '["잠긴 글의 줄"]'
      && JSON.stringify(s6g.plan.map((l) => [l.body, l.done])) === JSON.stringify([["로그인 고치기", false], ["계약서 검토", true]]) && w5.messages === 9, { w5, s7e, s6g });

    // L8 셈과 적기 사이 — 셀 때 비어 있던 날이 잠금을 기다리는 동안 다른 곳에서 옮겨 왔으면, 잠근 뒤 다시 읽어 건너뛴다(other_source).
    //  다른 연결이 스크럼 쓰기와 같은 열쇠(scrum:<주인>:<날>)를 쥐고 있는 동안 맞추기가 그 날에서 기다리는 것도 함께 본다.
    await put("2027-07-07T01:40:00Z", "U0GROWTH1", "오늘 할 일\n• 경합 시험 줄", { root: R7 });
    const rival = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL });
    await rival.connect();
    let waited = false, w6 = null;
    try {
      await rival.query("BEGIN");
      await rival.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["scrum:m-growth:2027-07-07"]);
      const pending = h.call(job, "scrum_slack_sync", { channel: CH });
      for (let k = 0; k < 100 && !waited; k++) {
        waited = (await itemsPool.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`)).rows[0].n > 0;
        if (!waited) await new Promise((r) => setTimeout(r, 100));
      }
      await rival.query(`WITH e AS (INSERT INTO scrum_entry (owner, day, imported_from, imported_by, written_at) VALUES ('m-growth', '2027-07-07', '시트2', 'm-ceo', now()) RETURNING id)
        INSERT INTO scrum_line (entry_id, section, seq, body) SELECT id, 'plan', 0, '시트에서 경합한 줄' FROM e`);
      await rival.query("COMMIT");
      w6 = await pending;
    } finally { await rival.query("ROLLBACK").catch(() => {}); await rival.end().catch(() => {}); }
    const g7e = await entry("m-growth", "2027-07-07");
    chk("L8 잠금을 기다리는 동안 다른 곳(시트)에서 옮겨 온 날은 잠근 뒤 다시 읽어 건너뛴다(other_source) — 그 날은 시트의 것 그대로",
      waited && w6?.skipped.some((s) => s.owner === "m-growth" && s.day === "2027-07-07" && s.why === "other_source") && w6.created === 0
      && g7e?.imported_from === "시트2" && JSON.stringify(g7e.plan.map((l) => l.body)) === '["시트에서 경합한 줄"]', { waited, w6, g7e });
  }

  // ── A 관리자 세션의 바로 확정(#6107 · 상민 2026-12-11 «사람이 일일히 판정이 의무인 건 너무 별로 · 네가 만들고 확인하고 이 플로우가 너 스스로 못하자나») ──
  //  꺼짐(기본): 세션의 «바로 확정» 은 막힌다(종전). 켜짐: 관리자의 대화 세션(에이전트로 일하지 않는 세션)이 낸 변경은 바로 반영되고 그렇게 적힌다.
  //  관리자가 아닌 세션 · 에이전트로 일하는 세션은 켜져도 판정을 받는다.
  {
    const { setRecordSessionApply, recordSessionApplyEnabled } = await import(`${D}/v6/record/enabled.js`);
    const now = T("2027-08-02");
    const adminSess = { surface: "mcp", member: "m-ceo", admin: true, session_id: "sess-a1", now };
    const memberSess = { surface: "mcp", member: "m-growth", session_id: "sess-a2", now };
    const def = (key) => ({ key, name: `세션 확정 ${key}`, sponsor_member: "m-growth", charter_md: "세션에서 바로 확정되는지 본다", reason: "A 시험", apply: true });
    const crOf = async (id) => (await itemsPool.query(`SELECT status, reviewed_by, decision_note FROM change_request WHERE id = $1`, [id])).rows[0];
    const agentOf = async (key) => (await itemsPool.query(`SELECT key FROM agent WHERE key = $1`, [key])).rows[0];

    await setRecordSessionApply(false);
    const a1 = await h.blocked(adminSess, "agent_define", def("sa-off"), "human_only", "A1 꺼진 워크스페이스 — 관리자 세션의 바로 확정");
    chk("A1 꺼져 있으면 그 까닭(관리자가 판정함 위에서 켠다)을 말하고, 에이전트는 만들어지지 않는다", /관리자 세션의 바로 확정/.test(a1.message) && !(await agentOf("sa-off")), a1.message);

    const on = await setRecordSessionApply(true, "m-ceo", "pgt");
    chk("A2 켠다 — 읽는 함수가 켜짐", on.enabled === true && on.changed === true && (await recordSessionApplyEnabled()) === true, on);
    const a2 = await h.call(adminSess, "agent_define", def("sa-on"));
    const cr2 = await crOf(a2.change_request_id);
    chk("A2 ★ 관리자의 대화 세션이 낸 변경이 판정함을 거치지 않고 반영된다 — 판정한 사람 = 그 관리자 · «대화 세션에서 바로 확정» 으로 적힌다",
      a2.status === "applied" && a2.confirmed_via === "session" && !!(await agentOf("sa-on")) && cr2?.status === "applied" && cr2?.reviewed_by === "m-ceo" && /대화 세션에서 바로 확정/.test(cr2?.decision_note ?? ""), { a2, cr2 });

    await h.blocked(memberSess, "agent_define", def("sa-member"), "human_only", "A3 켜져 있어도 관리자가 아닌 세션의 바로 확정");
    chk("A3 관리자가 아닌 세션은 켜져 있어도 만들지 못한다", !(await agentOf("sa-member")));

    //  에이전트로 일하는 세션(대화의 관리자가 방금 만든 에이전트 sa-on 으로) — via agent 라 사람의 바로 확정 갈래에 오지 않는다. 켜져 있어도 판정을 기다린다.
    const steeredCtx = { surface: "mcp", member: "m-ceo", admin: true, agent: "sa-on", steered_by: "m-ceo", session_id: "sess-a3", now };
    const steered = await h.call(steeredCtx, "goal_propose", { intent: "new", owner: { agent: "sa-on" }, statement: "A4 세션에서 에이전트로 낸 목적", criteria_md: "세션에서 낸 목적이 판정을 기다리면 된다", reason: "A 시험", apply: true });
    chk("A4 에이전트로 일하는 세션이 낸 변경은 켜져 있어도 바로 반영되지 않는다(판정을 기다린다)", steered.status !== "applied" && steered.confirmed_via !== "session", steered);

    const w5 = await h.call(who.ceo(now), "agent_define", def("sa-web"));
    chk("A5 사람의 화면(web)에서의 바로 확정은 종전 그대로 — «낸 사람이 바로 확정»", w5.status === "applied" && w5.confirmed_via === undefined && /낸 사람이 바로 확정/.test((await crOf(w5.change_request_id))?.decision_note ?? ""), w5);

    await setRecordSessionApply(false, "m-ceo", "pgt");
    await h.blocked(adminSess, "agent_define", def("sa-off2"), "human_only", "A6 다시 끄면 관리자 세션의 바로 확정도 다시 막힌다");
  }

  // 한 앱의 추천을 승인한 담당이 자기 업무와 호출 규칙을 직접 관리한다.
  {
    const { parseAppManifest } = await import(`${D}/apps/manifest.js`);
    const now = T("2027-10-14"), sponsor = who.growth(now);
    const app = "scenario-news", agent = "news-review", template = "editor";
    const manifest = parseAppManifest({ id: app, title: "소식", version: "1.0.0", permissions: { tools: ["app_signal"] },
      provides: { agents: [{ key: template, title: "소식 검토", role: "새 글을 검토합니다.",
          permissions:["knowledge_search"], duties:[{key:"digest",title:"새 글 확인",task:"검토한 글을 요약한다",cron:"0 9 * * *"}],
          subscriptions:[{kind:"event",name:"post",duty:"digest"}] }],
        events: [{ key: "post", title: "새 글" }], requests: [{ key: "summary", title: "요약" }] } });
    await itemsPool.query(`INSERT INTO org_app (id,version,manifest,status,title,content_hash)
      VALUES ($1,'1.0.0',$2,'active','소식','scenario')`, [app, JSON.stringify(manifest)]);
    const readAgent = async () => (await itemsPool.query("SELECT stage, requesters, routines FROM agent WHERE key=$1", [agent])).rows[0];
    await h.blocked(sponsor, "agent_recommendations", {}, "incomplete", "추천을 받을 앱을 비웠다");
    const offer = (await h.call(sponsor, "agent_recommendations", { app })).recommendations[0];
    chk("앱이 추천해도 담당을 자동으로 만들지 않는다", offer?.key === template && !!offer.revision && !await readAgent(), offer);
    const choice = { app, template, agent, revision: offer.revision, create: true, sponsor_member: sponsor.member, reason: "소식 검토를 맡긴다" };
    await h.blocked(sponsor, "agent_from_app", { ...choice, revision: "old" }, "stale", "낡은 추천으로 담당을 만든다");
    const proposed = await h.call(sponsor, "agent_from_app", choice);
    chk("담당 신원 생성은 승인 전까지 보류한다", proposed.status === "proposed" && !await readAgent(), proposed);
    await h.call(who.ceo(now), "change_review", { id: proposed.change_request_id, action: "approve", note: "소식 검토에 동의합니다." });
    const created = await readAgent();
    chk("승인한 앱의 요청만 받는 담당이 업무 없이 생긴다", created?.stage === "learning" && !created.routines?.length &&
      created.requesters.length === 1 && created.requesters[0].kind === "app" && created.requesters[0].id === app, created);

    const self = { surface: "mcp", member: sponsor.member, agent, agent_job_id: 9023, self_run: true, now };
    const duties = () => h.call(self, "agent_duties", { agent });
    const triggers = () => h.call(self, "agent_triggers", { agent });
    await h.blocked(self, "agent_duties", { agent: "dyn-cfg" }, "forbidden", "다른 담당의 업무를 조회한다");
    await h.blocked({ ...self, self_run: false }, "agent_triggers", { agent }, "forbidden", "외부 호출로 자기 설정을 조회한다");
    const start = await duties(), duty = "digest";
    const recommendation={app,template,revision:offer.revision};
    const prepared=offer.plans?.[0];
    chk("담당 연결 뒤 업무·구독 제안을 별도 검토한다",prepared?.duty===duty && prepared?.triggers?.[0]?.patch?.name==="post" &&
      (await h.call(sponsor,"agent_recommendations",{app})).connected?.some(x=>x.key===agent) && !start.duties.length,offer);
    if (prepared) {
      const suggested={...prepared,agent,revision:start.revision,recommendation,reason:"추천 구독 확인"};
      const view=await h.call(self,"agent_duty_preview",suggested);
      chk("추천안에는 승인되지 않은 도구를 실행 설정으로 넣지 않는다",view.after.task_md===prepared.patch.task_md &&
        !view.after.execution?.tools && view.triggers[0].after.name==="post" && !(await duties()).duties.length,view);
      await h.blocked(self,"agent_duty_set",{...suggested,recommendation:{...recommendation,revision:"old"}},"stale","다른 판 추천으로 업무를 저장할 수 없다");
    }
    const task = { agent, duty, revision: start.revision, reason: "새 소식 검토를 매일 맡는다",
      patch: { title: "새 글 확인", task_md: "검토한 글을 요약한다", cron: "0 9 * * *", enabled: true } };
    const preview = await h.call(self, "agent_duty_preview", task);
    chk("업무를 미리 봐도 업무와 예약이 생기지 않는다", preview.decision === "apply" && preview.after?.key === duty &&
      (await duties()).revision === start.revision && !(await triggers()).schedules.length, preview);
    await h.blocked(self, "agent_duty_preview", { ...task, remove: true }, "invalid", "업무 변경과 보관을 함께 요청한다");
    const added = await h.call(self, "agent_duty_set", task);
    const updated = await duties(), rules = await triggers();
    chk("자기 업무는 승인 없이 적용하고 예약과 앱의 호출 후보를 함께 조회한다", added.status === "applied" &&
      updated.revision !== start.revision && updated.duties[0]?.key === duty &&
      rules.schedules[0]?.duty === duty && rules.schedules[0].enabled && rules.schedules[0].cron === task.patch.cron &&
      rules.sources[0]?.app === app && rules.sources[0].events[0]?.key === "post" && rules.sources[0].requests[0]?.key === "summary",
      { added, updated, rules });
    await h.blocked(self, "agent_duty_set", task, "stale", "옛 판으로 업무를 다시 저장한다");

    const trigger = { agent, trigger: "new-post", revision: 0, reason: "새 글이 올라오면 검토한다",
      patch: { kind: "event", app, name: "post", duty, delay_seconds: 90 } };
    await h.blocked(self, "agent_trigger_preview", { ...trigger, patch: { ...trigger.patch, name: "absent" } },
      "invalid", "앱이 제공하지 않는 사건을 구독한다");
    const check = await h.call(self, "agent_trigger_preview", trigger);
    chk("호출 규칙을 미리 봐도 적용되지 않는다", check.decision === "apply" && check.after?.duty === duty &&
      !(await triggers()).triggers.length, check);
    const saved = await h.call(self, "agent_trigger_set", trigger);
    const after = (await triggers()).triggers[0];
    chk("자기 호출은 승인 없이 적용하고 대상 업무와 지연을 보존한다", saved.status === "applied" && after?.revision === 1 &&
      after.key === trigger.trigger && after.spec.duty === duty && after.spec.delay_seconds === 90 && !after.archived, { saved, after });
    await h.blocked(self, "agent_trigger_set", trigger, "stale", "옛 판으로 호출을 다시 저장한다");
    const manager=who.ceo(now);
    await h.blocked(self,"agent_connection_set",{agent,connection:"slack:team:1",enabled:true,revision:"old",reason:"공유 규칙 확인"},
      "human_only","실행 중인 담당은 슬랙의 외부 호출을 스스로 켤 수 없다");
    await itemsPool.query("INSERT INTO org_slack_bridge(id,app_id,route) VALUES('scenario-team',$1,'/team')",[app]);
    await itemsPool.query(`INSERT INTO org_bridge_agent_route(bridge_id,seq,agent_key,match,enabled)
      VALUES('scenario-team',1,$1,'{"on":"mention"}',true)`,[agent]);
    const connections=await h.call(manager,"agent_triggers",{agent});
    const turnedOff=await h.call(manager,"agent_connection_set",{agent,connection:"slack:scenario-team:1",
      enabled:false,revision:connections.connection_revision,reason:"외부 호출을 점검하는 동안 중지한다"});
    chk("관리자가 지정한 호출만 중지하고 봇 자체는 켜 둔다",turnedOff.connections.some(x=>x.key==="slack:scenario-team:1" && !x.on) &&
      (await itemsPool.query("SELECT enabled FROM org_slack_bridge WHERE id='scenario-team'")).rows[0]?.enabled);
    const impact=await h.call(manager,"agent_retirement",{agent});
    chk("은퇴 영향에서 업무·일정·실제 앱 호출을 함께 본다",impact.can_handover &&
      ["duty","schedule","event"].every(kind=>impact.connections.some(x=>x.kind===kind && x.on && x.duty===duty)),impact);
    const successor="next-reviewer";
    await h.call(manager,"agent_define",{key:successor,name:"후임",sponsor_member:sponsor.member,
      charter_md:"소식을 검토한다",requesters:[{kind:"app",id:app}],reason:"담당을 바꾼다",apply:true});
    const transfer={agent,successor,revision:impact.revision,connections:["duty:"+duty],reason:"업무를 넘긴다"};
    await h.blocked(self,"agent_handover",transfer,"human_only","실행 중인 담당은 스스로 다른 담당에게 업무를 넘길 수 없다");
    const result=await h.call(manager,"agent_handover",transfer);
    const next=await h.call(manager,"agent_retirement",{agent:successor});
    chk("업무·일정·호출 이전을 함께 적용하고 같은 확인판의 중복 반영을 막는다",
      result.moved.includes("trigger:new-post") && next.connections.some(x=>x.on && x.kind==="schedule") &&
      !(await duties()).duties.length,result);
    await h.blocked(manager,"agent_handover",transfer,"stale","이관한 판으로 다시 이관할 수 없다");

    // record.ts는 구성원의 내용 편집 권한을 검사한 뒤에만 호출 맥락에 can_manage_plan을 넣는다.
    const item = { statement: "다음 주 소식의 범위를 정한다", status: "planned" };
    await h.blocked(self, "plan_item_set", { ...item, can_manage_plan: true }, "unknown_input", "입력으로 계획 편집 권한을 부여한다");
    await h.blocked(self, "plan_item_set", item, "forbidden", "계획 편집 권한을 확인하지 않은 호출이 확정한다");
    const planned = await h.call({ ...self, can_manage_plan: true }, "plan_item_set", item);
    chk("P2 계획 편집 권한이 확인된 에이전트도 자기 이름으로 계획을 확정한다",
      planned.status === "planned" && planned.owner === "agent:" + agent && !planned.note, planned);
  }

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
  //  옛 기록으로만 닿는 칸은 믿음과 원칙의 표, 그리고 그것을 가리키는 칸뿐이어야 한다 — 다른 칸의 쓰는 길이 사라지면 여기서 드러난다.
  const oldOnly = Object.entries(by).filter(([, tools]) => tools.size === 1 && tools.has("old-records")).map(([k]) => k);
  const OLD = /^(belief|belief_candidate|belief_version|belief_evidence|decision_belief|principle|principle_case)\.|^open_question\.belief_id$/;
  chk("C1 옛 기록으로만 닿는 칸은 믿음 · 원칙과 그것을 가리키는 칸뿐이다", oldOnly.every((k) => OLD.test(k)), oldOnly.filter((k) => !OLD.test(k)));
  const EXEMPT = (t, c) =>
    c === "tenant_id" ? "코어가 붙이는 칸(db/tenant-column.ts)"
    : c === "id" && t !== "record_doc" ? "DB 가 매기는 번호"
    : c === "src_key" ? "옮기기 전용 — 도구가 쓰지 않는다"
    : c === "belief_id" && (t === "goal_link" || t === "metric_link") ? "옛 연결의 근거 — 새 연결은 근거를 글(basis_md)로 적는다. 옛 연결의 읽기는 record-questions.pg-test 가 확인"
    : t === "belief_candidate" && c === "duplicate_of" ? "옛 도구가 같은 주장을 중복으로 표시한 칸 — 읽기만 한다"
    : t === "agent_feedback" && (c === "delivered_run" || c === "delivered_at") ? "실행이 적는 칸(agent-run.markFeedbackDelivered — 실행 접수 뒤 · 위 D5 가 확인)"
    : t === "metric_def" && (c === "measure_error" || c === "measure_error_at") ? "계산법 실행기가 적는 칸(scheduler/actions/metric-measure — metric-measure.pg-test 가 확인)"
    : t === "agent" && c === "member_id" ? "에이전트 구성원 — 커밋 뒤 agent-member.ensureAgentMember 가 잇는다(기록 도구 밖 · agent-identity.pg-test 가 확인)"
    : t === "agent" && c === "app_id" ? "1단계 전의 «돌리는 앱» — 롤 창 · 옛 실행 해석용으로 남긴 칸(쓰는 도구 없음 · agent_define 이 거절한다)"
    : t === "agent" && c === "instructions_md" ? "기존 자료 복구용이다. D1에서 새 저장이 이 칸을 변경하지 않는지와 기억 본문을 검사한다."
    : (t === "change_request" || t === "decision") && c === "steered_by" ? "사람이 대화 세션에서 에이전트로 부른 호출만 적는 칸(#5827 4단계 — session-agent.pg-test R1 이 확인)"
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
  const drift = [], delegated = await delegatedInputs();
  for (const spec of RECORD_TOOL_SPECS) {
    const src0 = toolSource(spec.tool);
    if (!src0) { drift.push(`정의에만 있는 도구: ${spec.name}`); continue; }
    const read = new Set([...(READS_BY_LIST[spec.tool] ?? []), ...(delegated.get(spec.tool) ?? [])]);
    //  전환 중에 열려 있던 옛 화면은 답과 함께 확신을 보낸다 — 거절하지 않고 받기만 한다.
    if (spec.name === "question_answer") read.add("confidence");
    for (const k of Object.keys(spec.input)) if (k !== "op_key" && !read.has(k) && !new RegExp(`\\bi\\.${k}\\b|['"\`]${k}['"\`]`).test(src0)) drift.push(`${spec.name}: 정의의 입력 ${k} 를 구현이 읽지 않는다`);
    if (spec.tool === spec.name) {
      for (const m of src0.matchAll(/\bi\.([a-z_]+)\b/g)) read.add(m[1]);
      for (const key of read) if (!(key in spec.input)) drift.push(`${spec.name}: 구현이 읽는 입력 ${key} 가 정의에 없다`);
    }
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
