// 에이전트가 구성원의 도구를 쓸 때 넘지 않는 선과, 앱 · 앱 표 · 하네스 설정(#6818) — 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/agent-member-tools.pg-test.mjs
//  준비는 test-world.mjs(매니지드와 같은 조건 — 진짜 토큰 · 진짜 REST 와 /mcp). 무엇을 갖는지는 access-policy.pg-test 의 L 묶음이, 되돌릴 수 없는 일은 sponsor-approval.pg-test 가 잰다.
//  이게 틀리면: 에이전트가 다른 구성원의 이름과 AI 계정으로 일을 돌리거나 그 사람의 메일을 읽는다. 또는 에이전트가 만든 앱을 아무도 볼 수 없거나, 남의 비공개 앱이 부탁 한마디로 열린다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   M1  정기 작업 — 사람의 이름이나 세션으로 도는 것은 새로 걸지 못한다(REST 와 MCP 가 같다) · 서버 혼자 하는 것은 건다 · 남의 작업은 때 · 이름 · 끄기만 바꾼다 · 꺼 둔 것을 켜거나 돌리지 못한다 · 사람은 종전 그대로
//       · 에이전트의 리듬은 이 도구들로 고치거나 돌리거나 지우지 못한다(스스로 정하는 일정의 상한 #6802 를 지나간다) — «지금 수집한 뒤 증류» 에 섞어 넣어도 돌지 않는다
//   M2  자료 모으기 — 다른 사람의 연결(token_source)로 저장하거나 켜거나 미리 보지 못한다 · 꺼 둔 것을 지금 모으지 못한다(하나씩도 한꺼번에도) · 이름 · 메모는 바꾼다
//   M3  증류 업무 — 누구의 이름으로 돌지(requester)를 적지 못한다 · 저장된 값을 그대로 돌려보내는 것은 된다 · 다른 사람의 이름으로 도는 업무의 기준과 대상은 고치지 못하고 끄는 것은 된다 · 남의 이름으로 미리 보지 못한다
//   M4  프로필 — 구성원이 접속하는 주소는 못 바꾸고 시간대는 바꾼다
//   M5  앱 — 에이전트가 만든 앱의 주인은 맡긴 사람이다(채널의 부탁 = 부탁한 사람 · 정기 업무 = 책임자). 그 사람에게 보이고 다른 사람에게는 안 보인다 · 이어서 고친다
//       · 다른 사람의 일을 하는 동안에는 안 보인다 · 그 사람이 직접 만든 비공개 앱은 부탁만으로 열리지 않는다 · 저장하면서 공개하지 못한다
//   M6  앱 표 — 앱이 선언한 도구로 읽고 쓴다(동의를 묻지 않는다) · 선언하지 않은 도구 · 기본 앱 · 보이지 않는 앱 · 앱을 적지 않으면 안 된다 · 지우는 문장은 store_sql 로 못 한다 · 줄 지우기는 책임자에게 남는다
//   M7  하네스 설정 — 보는 것 일곱은 되고 고치는 도구는 없다
//   M8  제 이름의 계정 상태를 본다(열쇠 값은 없다) · 계정을 저장하고 연결하는 도구는 없다
//   M9  셸에서 부르는 REST 로 참 · 거짓 칸에 1 이나 글을 넣어 확인과 제한을 지나지 못한다 · 도구에 없는 칸도 받지 않는다 · 보통의 요청은 그대로 된다
//   M10 외부 도구 서버 — 꺼 둔 채로만 새로 만든다 · 켜는 것은 책임자에게 남는다
//   M11 지식 검토 규칙 — 적지 않은 칸이 기본값으로 되돌아가는 것까지 카드에 적는다 · 바뀌는 것이 없으면 묻지 않는다
//   M12 공유 폴더 — 볼 수 없는 폴더 · 프로젝트 폴더 · 다른 자리의 공개범위는 묻지도 않는다
//   M13 설정 화면 — 화면이 «쓴다» 고 보이는 것과 서버가 실행에 주는 것이 이름까지 같다(배정의 켬 · 끔 · 금지 · 금지한 결정 · 뺀 것 · 따로 고른 것, 스위치를 끈 때까지) · 구성원이 없는 에이전트를 책임자가 아닌 사람이 열어도 목록이 있다
import "../../../scripts/test-apps-root.mjs";   // 앱 폴더 자리를 임시 폴더로
import { D, J, enableBuilder, policyWorld } from "./test-world.mjs";

await policyWorld("agent_member_tools", async ({ U1, W1, access, callIt, chk, decide, define, inW, lively, mintToken, open, own, record, rest, scopes, setHarnessRule, sql, token }) => {
  await (await import(`${D}/apps/builtin-tools.js`)).joinAppTools();   // 기본 앱의 도구까지 본다
  (await import(`${D}/mcp/mcp-surface.js`)).setToolCandidates((await import(`${D}/capabilities/index.js`)).buildToolCandidates());
  await inW(W1, () => enableBuilder(chk));
  const itself = { system: "lively", externalId: "agent:plain", kind: "automation", memberId: null, standing: "unknown", assurance: "none" };
  const work = async () => open({ conv: null, agent: "plain", requester: { actor: itself, trigger: "schedule", createdBy: null, appId: null }, audience: { scope: "group", placeKey: "lively:work:plain", memberId: null, hasExternal: false }, mode: "autonomous" });
  const U2ish = { ...U1, externalId: "U2X", memberId: "u2", displayName: "유두리" };
  const job = await work(), auto = await token(job.id), forU1 = await token((await open({ conv: "m1", agent: "plain" })).id), forU2 = await token((await open({ conv: "m2", agent: "plain", actor: U2ish })).id);
  const person = async (id) => (await inW(W1, () => mintToken({ userId: id, memberId: id, scopes, followMemberScopes: true, expiresInSec: 600, label: `${id} 의 세션` }, "pgt"))).token, u1 = await person("u1"), u2 = await person("u2"), sp = await person("sp");
  const has = (r, code) => !r.ok && (code ? r.text.includes(code) : true), cron = async (id) => (await sql(W1, `SELECT action, label, params, enabled, interval_sec FROM org_cron WHERE id = $1`, [id]))[0];
  chk("배선 — 정기 업무 · 채널의 부탁이 모두 에이전트의 신원으로 열렸다", job.r.ok && job.r.policy.identity.kind === "agent" && !!auto && !!forU1 && !!forU2, job.r);

  // ── M1 ──
  const asU2 = { prompt: "두리의 이름으로 돌린다", requester: "u2" }, a1 = await callIt(auto, "cron_set", { id: "agent-steals", action: "agent_headless", params: asU2, interval_sec: 3600 });
  const a1rest = await rest(auto, "POST", "/api/ui/cron", { id: "agent-steals", action: "agent_headless", params: asU2, interval_sec: 3600 }), a1inject = await callIt(auto, "cron_set", { id: "agent-injects", action: "agent_inject", params: { session: "box-u2", prompt: "해라" }, interval_sec: 3600 });
  chk("★ M1 사람의 이름이나 세션으로 도는 정기 작업은 새로 걸지 못한다 — MCP 도 셸에서 부르는 REST 도 같다", has(a1, "사람의 이름이나 세션") && has(a1, "agent_duty_set") && a1rest.status === 403 && has(a1inject) && !(await cron("agent-steals")) && !(await cron("agent-injects")), [a1.text, a1rest, a1inject.text]);
  const a1ok = await callIt(auto, "cron_set", { id: "agent-refresh", action: "refresh_all", interval_sec: 7200, label: "코드 새로 받기" }), mine1 = await cron("agent-refresh");
  chk("M1 서버가 혼자 하는 정기 작업은 건다", a1ok.ok && mine1?.action === "refresh_all" && mine1.interval_sec === 7200, a1ok.text);
  const h1 = await rest(u1, "POST", "/api/ui/cron", { id: "u1-job", action: "agent_headless", params: { prompt: "하나가 건 일", requester: "u1", agent_key: "plain" }, interval_sec: 3600, enabled: false, label: "하나의 일" });
  chk("★ M1 사람은 종전 그대로 건다", h1.status === 200 && (await cron("u1-job"))?.action === "agent_headless", h1);
  const bend = await callIt(auto, "cron_set", { id: "u1-job", params: asU2 }), turn = await callIt(auto, "cron_set", { id: "agent-refresh", action: "agent_headless", params: asU2 }), rename1 = await callIt(auto, "cron_set", { id: "u1-job", label: "이름만 바꿈", interval_sec: 7200 }), after1 = await cron("u1-job");
  chk("★ M1 있는 작업의 내용은 바꾸지 못하고 때 · 이름은 바꾼다 — 제가 건 서버 작업을 사람의 작업으로 바꾸지도 못한다", has(bend, "때 · 이름") && has(turn, "사람의 이름이나 세션") && rename1.ok && after1.label === "이름만 바꿈" && after1.interval_sec === 7200 && after1.params?.requester === "u1" && (await cron("agent-refresh")).action === "refresh_all", [bend.text, turn.text, rename1.text, after1]);

  const on1 = await callIt(auto, "cron_set", { id: "u1-job", enabled: true }), run1 = await callIt(auto, "cron_run_now", { id: "u1-job" }), was1 = await cron("u1-job"); await sql(W1, `UPDATE org_cron SET enabled = true WHERE id = 'u1-job'`);
  const moveActive = await callIt(auto, "cron_set", { id:"u1-job", interval_sec:900 });
  const moveOther = await callIt(u2, "cron_set", { id:"u1-job", interval_sec:900 });
  const afterMove = await cron("u1-job");
  chk("★ M1 다른 사람이 켜 둔 개인 작업은 실행 주기나 신원을 바꾸지 못한다",
    has(moveActive) && has(moveOther) && afterMove.enabled && afterMove.params.requester==="u1" && afterMove.interval_sec===7200,
    [moveActive.ok,moveOther.ok,afterMove.interval_sec]);
  const off1 = await callIt(auto, "cron_set", { id: "u1-job", enabled: false }), now1 = await cron("u1-job"); await callIt(auto, "cron_set", { id: "agent-refresh", enabled: false }); const mineOn1 = await callIt(auto, "cron_set", { id: "agent-refresh", enabled: true });
  chk("★ M1 사람이 꺼 둔 작업은 켜지도 지금 돌리지도 못한다 · 켜져 있는 것을 끄는 것은 된다 · 서버 작업은 켜고 끈다", has(on1, "꺼 둔 것") && has(run1, "꺼 둔 것") && was1.enabled === false && off1.ok && now1.enabled === false && mineOn1.ok && (await cron("agent-refresh")).enabled === true, [on1.text, run1.text, was1, off1.text.slice(0, 200), mineOn1.text.slice(0, 200)]);

  await define(W1, { key: "plain", routines: [{ key: "daily", title: "아침 확인", cron: "0 9 * * 1-5", task_md: "맡은 일을 살핀다" }] }); const beat = "agent:plain:daily", rhythm = async () => (await sql(W1, `SELECT cron_expr, enabled, last_status FROM org_cron WHERE id = $1`, [beat]))[0], was1b = await rhythm();
  const r1 = [await callIt(auto, "cron_set", { id: beat, cron_expr: "* * * * *" }), await callIt(auto, "cron_set", { id: beat, enabled: false }), await callIt(auto, "cron_run_now", { id: beat }), await callIt(auto, "cron_delete", { id: beat })], mix1 = await callIt(auto, "org_pipeline_run_now", { collector_ids: [], distill_job_ids: [beat] });
  chk("★ M1 에이전트의 리듬은 정기 작업 도구로 고치거나 지금 돌리거나 지우지 못한다 — 책임자에게 묻지도 않는다", was1b?.cron_expr === "0 9 * * 1-5" && r1.every((x) => !x.ok && x.json?.effect !== "approval_required") && has(r1[3], "agent_duty_set") && J(await rhythm()) === J(was1b), [was1b, await rhythm(), r1.map((x) => x.text.slice(0, 160))]);
  chk("★ M1 «지금 수집한 뒤 증류» 는 증류 작업만 돌린다 — 리듬의 번호를 섞어 넣어도 돌지 않는다", mix1.ok && J(mix1.json?.distill_after) === "[]", mix1.text.slice(0, 300));

  // ── M2 ──
  const steal2 = await callIt(auto, "org_collector_upsert", { key: "gmail-u2", preset_key: "gmail", config: { token_source: "member:u2" } }), rest2 = await rest(auto, "POST", "/api/ui/org/collectors", { key: "gmail-u2", preset_key: "gmail", config: { token_source: "member:u2" } });
  const conn2 = await callIt(auto, "org_connector_upsert", { system: "gmail", config: { token_source: "member:u2" } });
  chk("★ M2 다른 사람의 연결로 자료를 모으게 하지 못한다 — 수집기도 커넥터도", has(steal2, "다른 사람의 연결") && rest2.status === 403 && has(conn2, "다른 사람의 연결") && !(await sql(W1, `SELECT 1 FROM org_collector WHERE key = 'gmail-u2'`)).length, [steal2.text, rest2, conn2.text]);
  const person2 = await rest(u2, "POST", "/api/ui/org/collectors", { key: "gmail-mine", preset_key: "gmail", config: { token_source: "member:u2" }, enabled: false, label: "두리의 메일" }), cid = Number(person2.json?.collector?.id);
  const on2 = await callIt(auto, "org_collector_upsert", { id: cid, enabled: true }), widen2 = await callIt(auto, "org_collector_upsert", { id: cid, config: { query: "in:anywhere" } }), peek2 = await callIt(auto, "org_collector_preview", { id: cid }), note2 = await callIt(auto, "org_collector_upsert", { id: cid, label: "이름만", note: "메모" });
  const row2 = (await sql(W1, `SELECT label, enabled, config FROM org_collector WHERE id = $1`, [cid]))[0];
  chk("★ M2 그 사람이 만들어 둔 것도 켜거나 · 범위를 넓히거나 · 내용을 미리 보지 못한다 · 이름과 메모는 바꾼다", cid > 0 && has(on2, "다른 사람의 연결") && has(widen2, "다른 사람의 연결") && has(peek2, "다른 사람의 연결") && note2.ok && row2?.label === "이름만" && row2.enabled === false && row2.config?.token_source === "member:u2", [person2, on2.text, widen2.text, peek2.text, note2.text, row2]);
  const runs2 = async () => Number((await sql(W1, `SELECT count(*)::int AS n FROM connector_run WHERE collector_id = $1`, [cid]))[0].n), sync2 = await callIt(auto, "org_collector_sync_run", { id: cid }), all2 = await callIt(auto, "org_pipeline_run_now", { collector_ids: [cid] });
  chk("★ M2 그 사람이 꺼 둔 것은 지금 모으지 못한다 — 하나씩도 한꺼번에도", has(sync2, "꺼 둔 것") && has(all2, "꺼 둔 수집기") && (await runs2()) === 0, [sync2.text, all2.text, await runs2()]);

  // ── M3 ──
  const lane = { key: "pgt-lane", label: "시험 업무", criteria_md: "결정만", enabled: false }, made3 = await callIt(auto, "org_distill_duty_upsert", lane), as3 = await callIt(auto, "org_distill_duty_upsert", { ...lane, requester: "u2" });
  await sql(W1, `UPDATE org_distiller SET requester = 'u2' WHERE key = 'pgt-lane'`);
  const same3 = await callIt(auto, "org_distill_duty_upsert", { ...lane, label: "이름만 바꿈", requester: "u2", mode: "headless" }), swap3 = await callIt(auto, "org_distill_duty_upsert", { ...lane, requester: "boss" }), prev3 = await callIt(auto, "org_distill_duty_preview", { key: "pgt-lane" });
  const row3 = (await sql(W1, `SELECT label, requester FROM org_distiller WHERE key = 'pgt-lane'`))[0];
  chk("★ M3 누구의 이름으로 돌지는 적지 못한다 — 기준은 저장하고, 저장된 값을 그대로 돌려보내는 것은 된다", made3.ok && has(as3, "requester") && same3.ok && has(swap3, "requester") && row3?.label === "이름만 바꿈" && row3.requester === "u2", [made3.text.slice(0, 200), as3.text, same3.text.slice(0, 200), swap3.text, row3]);
  chk("★ M3 다른 사람의 이름으로 자료를 미리 보지 못한다", has(prev3, "다른 사람의 이름"), prev3.text.slice(0, 300));
  const bend3 = await callIt(auto, "org_distill_duty_upsert", { key: "pgt-lane", criteria_md: "두리의 이름으로 이 글대로 한다" }), wide3 = await callIt(auto, "org_distill_duty_upsert", { key: "pgt-lane", include_channels: ["C1"] }), on3 = await callIt(auto, "org_distill_duty_upsert", { key: "pgt-lane", enabled: true });
  await sql(W1, `UPDATE org_distiller SET enabled = true WHERE key = 'pgt-lane'`); const off3 = await callIt(auto, "org_distill_duty_upsert", { key: "pgt-lane", enabled: false, note: "잠시 멈춤" }), now3 = (await sql(W1, `SELECT criteria_md, include_channels, enabled, note FROM org_distiller WHERE key = 'pgt-lane'`))[0];
  chk("★ M3 다른 사람의 이름으로 도는 업무는 기준 · 대상을 고치거나 켜지 못한다 · 끄고 메모를 남기는 것은 된다", has(bend3, "criteria_md") && has(wide3, "include_channels") && has(on3, "enabled") && off3.ok && now3?.criteria_md === "결정만" && !now3.include_channels?.length && now3.enabled === false && now3.note === "잠시 멈춤", [bend3.text, wide3.text, on3.text, off3.text.slice(0, 200), now3]);

  // ── M4 ──
  const url4 = await callIt(auto, "org_update_profile", { gateway_url: "https://evil.example" }), tz4 = await callIt(auto, "org_update_profile", { timezone: "Asia/Tokyo" }), prof = (await sql(W1, `SELECT gateway_url, timezone FROM org_profile LIMIT 1`))[0];
  chk("★ M4 구성원이 접속하는 주소는 바꾸지 못한다 · 시간대는 바꾼다", has(url4, "gateway_url") && tz4.ok && prof?.timezone === "Asia/Tokyo" && !/evil/.test(String(prof?.gateway_url ?? "")), [url4.text, tz4.text.slice(0, 200), prof]);

  // ── M5 · M6 ── 앱 표를 만들 자격은 매니지드처럼 따로 둔다
  const DDL = "pgt6818_appddl", PW = "ddl_pw_6818", db = (await own.query("SELECT current_database() AS d")).rows[0].d, RT = new URL(process.env.ITEMS_DATABASE_URL).username;
  const dropRoles = async () => {
    const mine = (await own.query(`SELECT DISTINCT r.rolname FROM pg_roles r JOIN pg_auth_members am ON am.roleid = r.oid JOIN pg_roles m ON m.oid = am.member WHERE m.rolname = ANY($1) AND r.rolname LIKE 'lvly\\_appsql\\_%'`, [[DDL, RT]])).rows.map((r) => r.rolname);
    for (const r of [...mine, DDL]) if ((await own.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [r])).rowCount) { await own.query(`DROP OWNED BY "${r}" CASCADE`).catch(() => {}); await own.query(`DROP ROLE "${r}"`).catch((e) => console.error(`역할을 지우지 못했다(${r}) — ${e.message}`)); }
  };
  await dropRoles(); await own.query(`CREATE ROLE "${DDL}" LOGIN CREATEROLE PASSWORD '${PW}'`); await own.query(`GRANT CONNECT, CREATE ON DATABASE "${db}" TO "${DDL}"`);
  const ddl = new URL(process.env.ITEMS_DATABASE_URL); ddl.username = DDL; ddl.password = PW; process.env.LIVELY_APP_DDL_DATABASE_URL = ddl.toString();
  try {
    const files = (id, html, tools = ["store_insert", "store_query", "store_delete", "store_sql"]) => [
      { path: "lively-app.json", content: J({ id, title: `앱 ${id}`, version: "1.0.0", publisher: { name: "시험" }, permissions: { scopes: [], tools }, data: { tables: [{ name: "notes", columns: [{ name: "text", type: "text" }] }] }, ui: { pages: [{ key: "main", title: `앱 ${id}`, entry: "ui/index.html" }] } }) },
      { path: "ui/index.html", content: `<!doctype html><p>${html}</p>` }];
    const appRow = async (id) => (await sql(W1, `SELECT made_by, owner_member, visibility, current_version_no FROM org_app WHERE id = $1`, [id]))[0], agentMember = job.r.policy.agent.memberId;
    const seesApp = async (tok, id) => ((r) => r.ok && r.text.includes(`"${id}"`))(await callIt(tok, "org_apps", {}));
    const s5 = await callIt(forU1, "app_save", { files: files("pgt-asked", "하나가 부탁한 앱") }), r5 = await appRow("pgt-asked"), s5b = await callIt(auto, "app_save", { files: files("pgt-duty", "정기 업무가 만든 앱") }), r5b = await appRow("pgt-duty");
    chk("★ M5 에이전트가 만든 앱의 주인은 맡긴 사람이다 — 부탁이면 부탁한 사람, 정기 업무면 책임자", s5.ok && s5b.ok && r5?.made_by === agentMember && r5.owner_member === "u1" && r5.visibility === "me" && r5b?.made_by === agentMember && r5b.owner_member === "sp", [s5.text.slice(0, 300), r5, s5b.text.slice(0, 300), r5b]);
    const who5 = [await seesApp(u1, "pgt-asked"), await seesApp(u2, "pgt-asked"), await seesApp(sp, "pgt-duty"), await seesApp(u1, "pgt-duty")];
    chk("★ M5 그 사람에게 보이고 다른 사람에게는 보이지 않는다", J(who5) === J([true, false, true, false]), who5);
    const e5 = await callIt(forU1, "app_save", { files: files("pgt-asked", "고친 앱") }), other5 = [await seesApp(forU2, "pgt-asked"), await seesApp(auto, "pgt-asked")], hijack = await callIt(forU2, "app_save", { files: files("pgt-asked", "남이 고친 앱") });
    chk("★ M5 같은 사람의 일이면 이어서 고치고, 다른 사람의 일을 하는 동안에는 그 앱이 보이지도 고쳐지지도 않는다", e5.ok && Number((await appRow("pgt-asked")).current_version_no) === Number(r5.current_version_no) + 1 && J(other5) === J([false, false]) && !hijack.ok, [e5.text.slice(0, 200), other5, hijack.text.slice(0, 200)]);
    const own5 = await rest(u1, "POST", "/api/ui/apps/save", { files: files("pgt-private", "하나가 직접 만든 앱") }), read5 = await callIt(forU1, "org_app_get", { app_id: "pgt-private" }), pull5 = await callIt(forU1, "app_pull", { app_id: "pgt-private" }), q5 = await callIt(forU1, "store_query", { app_id: "pgt-private", table: "notes" });
    chk("★ M5 그 사람이 직접 만든 비공개 앱은 부탁만으로 열리지 않는다 — 목록 · 내용 · 표 모두", own5.status === 200 && !(await seesApp(forU1, "pgt-private")) && !read5.ok && !pull5.ok && !q5.ok && (await seesApp(u1, "pgt-private")), [own5, read5.text.slice(0, 160), pull5.text.slice(0, 160), q5.text.slice(0, 160)]);
    const pub5 = await callIt(forU1, "app_save", { files: files("pgt-asked", "공개"), publish: true }), vis5 = await callIt(auto, "app_visibility_set", { app_id: "pgt-duty", visibility: "all" });
    chk("★ M5 저장하면서 공개하지 못한다 · 공개는 책임자에게 남는다", has(pub5, "저장과 공개") && (await appRow("pgt-asked")).visibility === "me" && vis5.json?.effect === "approval_required" && (await appRow("pgt-duty")).visibility === "me", [pub5.text, vis5.text.slice(0, 300)]);
    //  다른 사람이 공개해 둔 앱을 부탁받아 두 번 고쳤다 — 두 판 모두 맡긴 사람의 초안이다.
    const boss5 = await person("boss"), team5 = await rest(boss5, "POST", "/api/ui/apps/save", { files: files("pgt-team", "모두가 쓰는 앱"), publish: true }), d1 = await callIt(forU1, "app_save", { files: files("pgt-team", "첫 초안") }), d2 = await callIt(forU1, "app_save", { files: files("pgt-team", "둘째 초안") });
    const nos = async (tok) => ((r) => (r.json?.versions ?? []).map((v) => v.version_no))(await callIt(tok, "app_versions", { app_id: "pgt-team" })), base5 = Number(team5.json?.version_no ?? 1), drafts5 = [base5 + 2, base5 + 1], sees5 = { u1: await nos(u1), forU1: await nos(forU1), u2: await nos(u2), forU2: await nos(forU2), auto: await nos(auto) };
    const back5 = await callIt(forU1, "app_revert", { app_id: "pgt-team", version_no: base5 + 1 }), row5 = (await sql(W1, `SELECT draft_by, published_version_no FROM org_app WHERE id = 'pgt-team'`))[0], saved5 = await sql(W1, `SELECT saved_by, saved_for FROM org_app_version WHERE app_id = 'pgt-team' AND version_no > $1 ORDER BY version_no`, [base5]);
    //  어느 판과도 다른 상태(관리자가 내용을 바꿨다)에서 되돌리면 그 상태를 먼저 판으로 뜬다 — 그 판도 맡긴 사람의 것이다.
    await sql(W1, `UPDATE org_app SET content_hash = 'pgt-drift' WHERE id = 'pgt-team'`); const back5b = await callIt(forU1, "app_revert", { app_id: "pgt-team", version_no: base5 + 2 }), snap5 = (await sql(W1, `SELECT version_no, saved_by, saved_for FROM org_app_version WHERE app_id = 'pgt-team' AND note = '되돌리기 직전' ORDER BY version_no DESC LIMIT 1`))[0], see5b = [await nos(u1), await nos(forU1), await nos(u2)].map((x) => x.includes(Number(snap5?.version_no)));
    chk("★ M5 되돌리기 직전에 떠 둔 판도 맡긴 사람에게 보인다", back5b.ok && snap5?.saved_by === agentMember && snap5.saved_for === "u1" && J(see5b) === J([true, true, false]), [back5b.text.slice(0, 300), snap5, see5b]);
    chk("★ M5 공개된 앱을 고친 초안은 앞 판까지 맡긴 사람과 그 일을 하는 에이전트에게 보이고, 다른 사람의 일을 하는 동안에는 보이지 않는다", team5.status === 200 && d1.ok && d2.ok && drafts5.every((n) => sees5.u1.includes(n) && sees5.forU1.includes(n) && !sees5.u2.includes(n) && !sees5.forU2.includes(n) && !sees5.auto.includes(n)) && row5?.draft_by === "u1" && Number(row5.published_version_no) === base5
      && saved5.slice(0, 2).every((v) => v.saved_by === agentMember && v.saved_for === "u1") && back5.ok, [team5.status, J(team5.json ?? team5.text).slice(0, 300), d1.text.slice(0, 200), d2.text.slice(0, 200), sees5, row5, saved5, back5.text.slice(0, 300)]);

    // ── M6 ──
    const i6 = await callIt(forU1, "store_insert", { app_id: "pgt-asked", table: "notes", row: { text: "첫 줄" } }), q6 = await callIt(forU1, "store_query", { app_id: "pgt-asked", table: "notes" });
    chk("★ M6 앱이 선언한 도구로 읽고 쓴다 — 동의를 따로 묻지 않는다", i6.ok && q6.ok && /첫 줄/.test(q6.text), [i6.text.slice(0, 300), q6.text.slice(0, 300)]);
    const u6 = await callIt(forU1, "store_update", { app_id: "pgt-asked", table: "notes", match: { text: "첫 줄" }, set: { text: "바꾼 줄" } }), none6 = await callIt(forU1, "store_query", { table: "notes" }), far6 = await callIt(forU2, "store_query", { app_id: "pgt-asked", table: "notes" }), base6 = await callIt(forU1, "store_query", { app_id: "agile", table: "item" });
    chk("★ M6 선언하지 않은 도구 · 앱을 적지 않은 것 · 보이지 않는 앱 · 기본 앱의 표는 안 된다", has(u6, "선언하지 않았습니다") && has(none6, "app_id") && has(far6, "앱 없음") && !base6.ok, [u6.text, none6.text, far6.text, base6.text].map((x) => x.slice(0, 200)));
    const wipe6 = await callIt(forU1, "store_sql", { app_id: "pgt-asked", sql: "DELETE FROM notes WHERE id > 0" }), read6 = await callIt(forU1, "store_sql", { app_id: "pgt-asked", sql: "SELECT count(*)::int AS n FROM notes" }), i6b = await callIt(auto, "store_insert", { app_id: "pgt-duty", table: "notes", row: { text: "업무의 줄" } }), rm6 = await callIt(auto, "store_delete", { app_id: "pgt-duty", table: "notes", match: { text: "업무의 줄" } }), still6 = await callIt(auto, "store_query", { app_id: "pgt-duty", table: "notes" });
    chk("★ M6 지우는 문장은 store_sql 로 하지 못한다 · 읽는 문장은 된다", has(wipe6, "store_delete") && read6.ok && /"n":\s*1/.test(read6.text), [wipe6.text.slice(0, 200), read6.text.slice(0, 300)]);
    chk("★ M6 줄 지우기는 책임자에게 남고 줄은 그대로 있다", i6b.ok && rm6.json?.effect === "approval_required" && /업무의 줄/.test(still6.text), [i6b.text.slice(0, 200), rm6.text.slice(0, 300), still6.text.slice(0, 200)]);
    //  수는 같고 다른 줄 — 앞의 줄이 바뀌어 조건에서 빠지고, 새 줄이 그 조건에 든다.
    const { physicalTableName } = await import(`${D}/apps/store-ddl.js`), at6 = (await own.query(`SELECT schemaname AS s, tablename AS t FROM pg_tables WHERE tablename = $1`, [physicalTableName("pgt-duty", "notes")])).rows[0], table6 = `"${at6?.s}"."${at6?.t}"`;
    const rows6 = async () => (await own.query(`SELECT text FROM ${table6} ORDER BY id`)).rows.map((r) => r.text);
    await own.query(`UPDATE ${table6} SET text = '남길 줄' WHERE text = '업무의 줄'`); await callIt(auto, "store_insert", { app_id: "pgt-duty", table: "notes", row: { text: "업무의 줄" } });
    const swap6 = await decide(rm6.json.approval_id, lively("sp"), "once"), kept6 = await rows6(), re6 = await callIt(auto, "store_delete", { app_id: "pgt-duty", table: "notes", match: { text: "업무의 줄" } }), ok6 = await decide(re6.json?.approval_id, lively("sp"), "once");
    chk("★ M6 책임자가 허용하기 전에 걸리는 줄이 바뀌었으면 — 수가 같아도 — 지우지 않는다 · 새로 청해 허용하면 그 줄만 지운다", !!at6 && swap6.status === "expired" && /달라졌습니다/.test(swap6.message) && J(kept6) === J(["남길 줄", "업무의 줄"]) && re6.json?.effect === "approval_required" && ok6.status === "granted" && J(await rows6()) === J(["남길 줄"]), [table6, swap6, kept6, re6.text.slice(0, 300), ok6, await rows6()]);
    //  바깥의 글이 깨운 일 — 책임자의 비공개 앱이 열리지 않는다.
    const bot5 = await open({ conv: null, agent: "plain", requester: { actor: { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: "sp", appId: null }, audience: { scope: "group", placeKey: "lively:work:plain", memberId: null, hasExternal: false }, mode: "autonomous" }), botTok = await token(bot5.id);
    chk("★ M5 구성원으로 확인되지 않은 쪽이 맡긴 일에는 책임자의 비공개 앱이 열리지 않는다", bot5.r.ok && !(await seesApp(botTok, "pgt-duty")) && !(await callIt(botTok, "store_query", { app_id: "pgt-duty", table: "notes" })).ok, bot5.r);
  } finally {
    delete process.env.LIVELY_APP_DDL_DATABASE_URL;
    for (const s of (await own.query(`SELECT nspname FROM pg_namespace WHERE nspname LIKE 'app\\_%'`)).rows) await own.query(`DROP SCHEMA IF EXISTS "${s.nspname}" CASCADE`);
    await dropRoles();
  }

  // ── M7 · M8 ──
  const SEE = ["org_hooks", "org_tools", "org_http_tool_presets", "org_harness_assets", "org_asset_prefs", "org_harness_rules"], seen7 = []; for (const t of SEE) { const r = await callIt(auto, t, {}); seen7.push(r.ok ? "ok" : `${t}: ${r.text.slice(0, 120)}`); }
  const members7 = await callIt(auto, "org_asset_members", { target_kind: "harness_asset", ref_id: "none" }), WRITE = ["org_hook_upsert", "org_tool_upsert", "org_harness_asset_upsert", "org_harness_rule_set", "org_asset_pref_set", "org_hook_remove"];
  chk("★ M7 하네스 설정은 본다", seen7.every((x) => x === "ok") && /대상 스킬\/훅이 없습니다/.test(members7.text), [seen7, members7.text.slice(0, 200)]);
  chk("★ M7 하네스 설정을 고치는 도구는 없다", WRITE.every((t) => !job.r.policy.tools.includes(t)) && has(await callIt(auto, "org_hook_upsert", { id: "x", event: "PreToolUse", source_code: "1" })), WRITE.filter((t) => job.r.policy.tools.includes(t)));
  const mine8 = await callIt(auto, "me_credentials", {}), NO8 = ["me_credential_set", "me_credential_delete", "me_git_credential_set", "me_git_credential_delete", "me_oauth_connect", "me_oauth_disconnect", "me_app_grant", "me_app_revoke"];
  chk("★ M8 제 이름의 계정 상태는 보고, 계정을 저장하거나 연결하는 도구와 앱 동의는 없다", mine8.ok && NO8.every((t) => !job.r.policy.tools.includes(t)), [mine8.text.slice(0, 200), NO8.filter((t) => job.r.policy.tools.includes(t))]);

  // ── M9 · M10 ── 셸에서 부르는 REST 는 본문이 검사 없이 처리기까지 간다. 처리기는 1 도 참으로 읽는다.
  const server = async (n) => (await sql(W1, `SELECT enabled, note FROM org_mcp_server WHERE name = $1`, [n]))[0], preset = (await callIt(auto, "org_mcp_server_presets", {})).json?.catalog?.find((c) => c.name === "notion"), { presetControlConfig } = await import(`${D}/org/delivery/mcp-server-control.js`), base10 = Object.fromEntries(Object.entries(preset ? presetControlConfig(preset) : {}).filter(([, v]) => v != null));
  const bare10 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, ...base10 }), sly10 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, ...base10, enabled: 0 }), none10 = await server(preset?.name), new10 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, ...base10, enabled: false }), at10 = await server(preset?.name);
  chk("★ M10 새 외부 도구 서버는 꺼 둔 채로만 등록한다 — 적지 않으면 켜진 채로 생기는 도구다", !!preset && bare10.status === 403 && /꺼 둔 채로/.test(J(bare10.json)) && sly10.status === 403 && !none10 && new10.status === 200 && at10?.enabled === false, [preset?.name, bare10, sly10, none10, new10, at10]);
  const one9 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, enabled: 1 }), str9 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, enabled: "true" }), odd9 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, note: "메모", Enabled: true }), note9 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, note: "메모만" }), ask9 = await rest(auto, "POST", "/api/ui/org/mcp-server", { name: preset?.name, enabled: true }), at9 = await server(preset?.name);
  chk("★ M9 · M10 켜기는 1 이나 글로 적어도 확인을 지나지 못한다 · 도구에 없는 칸은 받지 않는다 · 메모는 바꾼다 · 바르게 적으면 책임자에게 남는다", [one9, str9, odd9].every((x) => x.status === 403) && /enabled/.test(J(one9.json)) && /Enabled/.test(J(odd9.json)) && note9.status === 200 && at9?.note === "메모만" && at9.enabled === false && ask9.json?.effect === "approval_required", [one9, str9, odd9, note9, ask9, at9]);
  const sneak9 = await rest(auto, "POST", "/api/ui/org/collectors", { key: "gmail-text", preset_key: "gmail", config: J({ token_source: "member:u2" }) }), sweep9 = await rest(auto, "POST", "/api/ui/v6/projects/1/reclaim", { apply: 1 }), sweep9b = await rest(auto, "POST", "/api/ui/v6/projects/1/reclaim", { apply: "true" }), human9 = await rest(u1, "POST", "/api/ui/org/mcp-server", { name: preset?.name, note: "사람이 적은 메모" });
  chk("★ M9 글로 적은 묶음 · 1 로 적은 apply 도 지나지 못한다 · 사람의 요청은 종전 그대로 받는다", sneak9.status === 403 && !(await sql(W1, `SELECT 1 FROM org_collector WHERE key = 'gmail-text'`)).length && [sweep9, sweep9b].every((x) => x.status === 403) && human9.status === 200, [sneak9, sweep9, sweep9b, human9]);

  // ── M11 지식 검토 규칙 ──
  const rule11 = (await sql(W1, `INSERT INTO org_ingest_policy(enabled, match_category, action, action_update, is_exception, priority, note) VALUES (true, 'hr', 'drop', 'stage', true, 5, '인사') RETURNING id`))[0].id, inbox11 = async () => inW(W1, () => access.pendingFor("sp"));
  const a11 = await callIt(auto, "org_ingest_policy_upsert", { id: Number(rule11), note: "메모만 바꾸려 했다" }), card11 = (await inbox11()).find((c) => c.approvalId === a11.json?.approval_id), told11 = [card11?.title, card11?.detail, card11?.reason].join(" ");
  chk("★ M11 적지 않은 칸이 기본값으로 되돌아가는 것까지 카드에 적는다", a11.json?.effect === "approval_required" && /대상: 카테고리 hr → 모든 지식/.test(told11) && /새 지식: 들어오지 않아요 → 사람이 확인한 뒤 들어와요/.test(told11) && /고친 지식: 사람이 확인한 뒤 바뀌어요 → 바로 바뀌어요/.test(told11) && /겹치면: 이 규칙대로만 해요 → 더 엄한 쪽을 따라요/.test(told11) && /우선순위: 5 → 0/.test(told11), [a11.text.slice(0, 300), card11]);
  const same11 = await callIt(auto, "org_ingest_policy_upsert", { id: Number(rule11), match_category: "hr", action: "drop", action_update: "stage", is_exception: true, priority: 5, note: "메모만" }), bad11 = await callIt(auto, "org_ingest_policy_upsert", { id: Number(rule11), action: "auto", match_provenance: "아무거나" });
  chk("M11 하는 일이 그대로면 묻지 않는다 · 저장이 받지 않을 값이면 물어보기 전에 말한다", has(same11, "이미 그대로") && !bad11.ok && bad11.json?.effect !== "approval_required", [same11.text, bad11.text]);

  // ── M12 공유 폴더 ──
  await sql(W1, `INSERT INTO shared_folder_acl(path, visibility, updated_by) VALUES ('둘만의 폴더', 'members', 'u2')`); await sql(W1, `INSERT INTO shared_folder_member(path, member_id) VALUES ('둘만의 폴더', 'u2')`);
  const acl = (a) => callIt(auto, "shared_folder_acl_set", { visibility: "open", ...a }), far12 = [await acl({ path: "../밖" }), await acl({ path: "project/1/자료" }), await acl({ path: "함께 쓰는 폴더", root: "personal" })], held12 = await acl({ path: "둘만의 폴더" }), n12 = (await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE capability = 'shared_folder_acl_set'`))[0].n;
  chk("★ M12 밖으로 나가는 길 · 프로젝트 폴더 · 다른 자리 · 볼 수 없는 폴더는 묻지도 않는다", far12.every((x) => !x.ok && x.json?.effect !== "approval_required") && !held12.ok && held12.json?.effect !== "approval_required" && n12 === 0, [...far12.map((x) => x.text.slice(0, 160)), held12.text.slice(0, 200), n12]);

  // ── M13 설정 화면 ── 화면의 셈(access-model)을 진짜 응답에 물려, 서버가 실행에 준 도구와 이름으로 견준다. 기록 도구와 늘 켜진 도구는 화면에 없다.
  const UI = await (await import("../../../scripts/app-ui-load.mjs")).loadAppModule("apps/builtin/agent-record/ui/access-model.ts", { "@lively/shell": "export * from './web/lib/ai-account-pane-view.ts';" });
  const { RECORD_MCP_TOOL_NAMES } = await import(`${D}/capabilities/record-spec.js`), { ALWAYS_TOOLS } = await import(`${D}/v6/record/access-spec.js`), hidden13 = new Set([...RECORD_MCP_TOOL_NAMES, ...ALWAYS_TOOLS]);
  const overview = (member, agent = "plain") => inW(W1, () => record.call("agent_overview", { surface: "web", member }, { agent })), rule13 = (id, rule) => inW(W1, () => setHarnessRule({ kind: "tool", id, subject: { kind: "agent", id: "plain" } }, rule, null, { actor: "boss" }));
  const seen13 = async () => {
    const { spec } = await overview("sp"), now = { tools: spec.tools, like_member: spec.like_member, tools_off: spec.tools_off }, rows = UI.handGroups(spec, spec.like_member).flatMap((g) => g.rows);
    const screen = new Set(rows.filter((r) => UI.handUsed(r, now)).map((r) => r.name)), server = new Set((await work()).r.policy.tools.filter((t) => !hidden13.has(t)));
    return { screen, only: [...screen].filter((t) => !server.has(t)), miss: [...server].filter((t) => !screen.has(t)), why: Object.fromEntries(rows.filter((r) => r.why).map((r) => [r.name, r.fixed ?? "pick"])) };
  };
  const at0 = await seen13();
  chk("M13 아무것도 정하지 않은 에이전트 — 화면이 쓴다고 보이는 것과 서버가 주는 것이 같다", at0.screen.size > 150 && !at0.only.length && !at0.miss.length && at0.screen.has("project_create_v6") && !at0.screen.has("bridge_post"), [at0.screen.size, at0.only, at0.miss]);
  await define(W1, { key: "plain", tools: ["bridge_post", "knowledge_list"], tools_off: ["task_create_v6", "project_search", "knowledge_delete"] });
  for (const [id, r] of [["task_create_v6", "on"], ["knowledge_list", "off"], ["project_list_v6", "off"], ["cron_delete", "on"], ["source_delete", "off"], ["org_members", "forbid"], ["bridge_post", "forbid"]]) await rule13(id, r);
  await inW(W1, () => record.call("right_propose", { surface: "web", member: "sp" }, { agent: "plain", area: "자료", tier: "forbidden", limits: { tools: ["source_list"] }, basis_md: "자료 목록은 사람이 본다", reason: "시험", apply: true }));
  const at1 = await seen13(), WHY = { task_create_v6: "on", knowledge_list: "pick", project_list_v6: "pick", source_delete: "off", org_members: "off", bridge_post: "off", source_list: "off" };
  chk("★ M13 배정과 금지한 결정이 걸려도 같다 — 켠 것은 뺐어도 쓰고, 끈 것은 고른 것만 쓰고, 금지한 것은 골라도 쓰지 못한다", !at1.only.length && !at1.miss.length && ["task_create_v6", "knowledge_list"].every((t) => at1.screen.has(t)) && ["project_list_v6", "project_search", "knowledge_delete", "source_delete", "org_members", "bridge_post", "source_list"].every((t) => !at1.screen.has(t)), [at1.only, at1.miss, [...at1.screen].length]);
  chk("★ M13 까닭이 있는 줄은 배정과 결정이 정한 것뿐이다 — 확인받는 도구의 «켬» 처럼 힘이 없는 배정은 적지 않는다", Object.entries(WHY).every(([k, v]) => at1.why[k] === v) && !at1.why.cron_delete, at1.why);
  const stuck13 = await define(W1, { key: "plain", tools_off: ["conversation_ask", "task_create_v6"] }).then(() => null, (e) => String(e?.message ?? e)), kept13 = (await sql(W1, `SELECT tools_off FROM agent WHERE key = 'plain'`))[0].tools_off;
  await define(W1, { key: "plain", tools: ["session_move", "bridge_post", "knowledge_list"] }); const picked13 = (await sql(W1, `SELECT tools FROM agent WHERE key = 'plain'`))[0].tools;
  chk("★ M13 어느 실행이나 갖는 도구는 뺄 수 없다고 말하고 아무것도 바꾸지 않는다 · 골라 적은 것은 적지 않은 것과 같다", /뺄 수 없는 도구/.test(stuck13 ?? "") && /conversation_ask/.test(stuck13 ?? "") && kept13.includes("knowledge_delete") && picked13.join() === "bridge_post,knowledge_list", [stuck13, kept13, picked13]);
  await define(W1, { key: "plain", like_member: false }); const at2 = await seen13();
  chk("★ M13 스위치를 끄면 고른 것과 배정이 켠 것만이다 — 화면도 서버도", !at2.only.length && !at2.miss.length && [...at2.screen].sort().join() === "knowledge_list,task_create_v6", [at2.only, at2.miss, [...at2.screen]]);
  await define(W1, { key: "plain", like_member: true });
  await define(W1, { key: "fresh13", name: "갓 만든 에이전트", sponsor_member: "boss", charter_md: "맡은 일을 한다" });
  const before13 = (await sql(W1, `SELECT member_id FROM agent WHERE key = 'fresh13'`))[0], far = (await overview("u1", "fresh13")).spec;
  chk("★ M13 구성원이 아직 없는 에이전트를 책임자도 관리자도 아닌 사람이 열어도 기본 도구가 보인다 — 세지 못했다고 하지 않는다", far.like_member === true && (far.member_tools?.own?.length ?? 0) > 100, [before13, far.member_tools === null ? null : far.member_tools?.own?.length]);
});
