// 앱이 이름으로 부른 에이전트(#6667) — 진짜 DB · 진짜 접수(submitRun) · 진짜 정책 · 진짜 대화 실행 코어로 끝까지 잰다. 작업 컨테이너를 띄우는 자리만 가짜다.
// 실행: npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:55840/postgres node src/ai-runs/agent-handle.pg-test.mjs
//   ⚠ 슈퍼유저 DSN 필수(전용 DB 를 만들고 지운다). 운영 · dev DB 금지. 직접 실행 스크립트(node:test 아님) — chk 통과/실패를 세고 process.exit.
// 사양(엣지 표 — 순수 갈래(400 · 형식 판정)는 service.test):
//   H1 앱 화면의 사람이 부른다 — 번호가 나오고 코어의 실행 하나(맡긴 쪽 = 그 사람 · 계기 = 앱) · 부탁은 «부탁한 말» 로 · 끝나면 같은 번호로 답   H2 wait 로 기다리면 끝나는 대로 답
//   H3 받지 않으면(멈춘 에이전트 · 없는 업무) 까닭과 상태 번호 · 떠도는 «대기» 가 없다
//   H4 책임자가 넣지 않은 앱 · 맡길 수 없는 사람 — 그 번호가 까닭과 함께 실패로 끝나고 작업은 뜨지 않는다   H5 앱이 아닌 자리 — 403 · 행 없음
//   H8 결과 형식이 어긋나면 앞 답을 실어 한 번만 다시(같은 번호 · 새 실행) · 맞으면 json   H9 취소 — 부탁한 사람 · 관리자만 · 도는 일이 멈춘다 · 늦은 답이 덮지 않는다
//   H11 접수 직후 게이트웨이가 꺼져 번호를 못 적은 손잡이는 정비가 닫는다 · 갓 만든 것은 두고 본다   H13 컴퓨터 — 앱 화면의 구성원이 부탁하면 켜지고 그 일만의 폴더, 앱 서버가 부탁하면 꺼진다
//   S1 책임자는 남이 앱에서 맡긴 일의 내용을 보지 못한다(「에이전트」 화면의 최근 실행에서도) · 관리자는 상태만
import "../../scripts/test-apps-root.mjs";
import "../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_agent_handle_6667", TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6667-ah-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal"); process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.query(`CREATE DATABASE ${DB}`);
{ const u = new URL(BASE); u.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = u.toString(); }
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
await (await import(`${D}/boot/schemas.js`)).initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`), { upsertMember } = await import(`${D}/org/store/members.js`), record = await import(`${D}/v6/record/index.js`);
const { buildToolCandidates } = await import(`${D}/capabilities/index.js`), { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`), { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { seedBuiltinApps } = await import(`${D}/apps/seed.js`), { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`), { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
const { submitRun, getRunFor, cancelRunFor, sweepAiRuns } = await import(`${D}/ai-runs/service.js`), { liveAiRunDeps } = await import(`${D}/ai-runs/live.js`), surface = await import(`${D}/agent-jobs/surface.js`), jobStore = await import(`${D}/agent-jobs/store.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.body?.code ?? e?.code, msg: String(e?.message ?? e) }; } };
const sql = async (text, params = []) => (await itemsPool.query(text, params)).rows, settled = async (f) => { for (let k = 0; k < 160; k++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } return null; };
const OWNER = "ah-owner", SPONSOR = "ah-sponsor", MATE = "ah-mate", OTHER = "ah-other";

try {
  for (const [id, name, admin] of [[OWNER, "관리자", true], [SPONSOR, "책임자"], [MATE, "팀원"], [OTHER, "다른 사람"]])
    await upsertMember({ id, display_name: name, state: "active", identities: [{ system: "lvly_account", external_id: id }], ...(admin ? { scopes: ["items", "context", "memory", "admin", "runtime"] } : {}) }, "pgt");
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6667-ah-builtin-")); fs.cpSync(path.join(REPO, "apps", "builtin", "agent-record"), path.join(FIX, "agent-record"), { recursive: true }); setBuiltinAppsRootForTest(FIX);
  await setAgentRecordEnabled(true, "pgt", "pgt"); await seedBuiltinApps(undefined, undefined, { only: ["agent-record"] });
  await setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-ant-pgt-not-real" }, "pgt");
  for (const [id, title] of [["crm", "고객 관리"], ["memo", "메모"]]) await sql(`INSERT INTO org_app(id, title, version, manifest, source, status, enabled, visibility) VALUES ($1,$2,'1.0.0','{}'::jsonb,'{"kind":"inline"}'::jsonb,'active',true,'all')`, [id, title]);
  const web = { surface: "web", member: OWNER, admin: true }, define = (o) => record.call("agent_define", web, { sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true, ...o });
  await define({ key: "ah-main", name: "가온", requesters: [{ kind: "member", id: MATE }, { kind: "app", id: "crm" }], routines: [{ key: "daily", title: "아침", cron: "0 9 * * 1-5", task_md: "밀린 것을 본다" }] });
  await define({ key: "ah-paused", name: "쉬는 이", requesters: [{ kind: "all" }, { kind: "app", id: "crm" }] }); await define({ key: "ah-paused", stage: "paused" });
  surface.setJobSurfaceForTest({ kind: "broker", subscriptionTranscripts: true, available: async () => true, unavailableMessage: () => "", launch: async () => ({ container: "x" }), kill: async () => {}, paneView: async (j) => ({ cwd: j.cwd, gateway: "http://127.0.0.1", workspace: null }) });
  await (await import(`${D}/agent-runtime/connect.js`)).connectAgentRuntime();
  const rt = await (await import(`${D}/agent-runtime/live.js`)).agentRuntime(), live = await liveAiRunDeps();
  const person = (id, o = {}) => ({ userId: id, email: "", scopes: ["items", "context", "memory"], projects: ["*"], ...o }), inApp = (id, appId = "crm", o = {}) => person(id, { appId, ...o }), admin = person(OWNER, { scopes: ["items", "context", "memory", "admin", "runtime"] });
  const send = (input, user) => submitRun(input, user, { source: "app" }, live), rowOf = async (id) => (await sql(`SELECT * FROM org_app_ai_run WHERE id = $1`, [id]))[0], count = async () => (await sql(`SELECT count(*)::int AS n FROM org_app_ai_run`))[0].n;
  /** 그 번호가 가리키는 코어의 실행과 마지막 작업. */
  const core = async (id) => (await sql(`SELECT r.*, j.id AS job, j.mcp_only, j.cwd, j.prompt AS said, j.record_agent AS job_agent FROM org_app_ai_run a JOIN org_agent_run r ON r.id = a.agent_run LEFT JOIN org_agent_run_segment s ON s.run_id = r.id LEFT JOIN org_agent_job j ON j.run_segment = s.id WHERE a.id = $1 ORDER BY j.id DESC NULLS LAST LIMIT 1`, [id]))[0] ?? null;
  const launched = (id, not = null) => settled(async () => { const c = await core(id); return c && c.id !== not && (c.job || c.ended_at) ? c : null; });
  /** 판이 끝났다고 알린 것처럼 — 결과를 적고 코어에 알린다. */
  const finish = async (id, text, not = null) => { const c = await launched(id, not); await jobStore.finishAgentJob(Number(c.job), { status: "done", error: null, result: { text, usage: { input_tokens: 7, output_tokens: 3 } }, from: ["queued", "starting", "running"] }); await rt.segmentEnded(String(c.job)); return c; };
  const ended = (id) => settled(async () => { const r = await rowOf(id); return ["done", "failed", "canceled"].includes(r.status) ? r : null; });

  // ── H1 · H13 앱 화면의 사람 ──
  const h1 = await send({ agent_key: "ah-main", prompt: "이번 주 숫자를 정리해 줘" }, inApp(MATE)), c1 = await launched(h1.id);
  chk("H1 번호가 나오고 코어의 실행이 하나 생긴다 — 맡긴 쪽 = 그 사람 · 계기 = 앱 · 볼 사람 = 그 앱의 자리 · 계정은 «에이전트의 설정»", h1.id > 0 && ["queued", "running"].includes(h1.status) && h1.executor === "agent" && h1.job_id === null && JSON.stringify(h1.account) === '{"kind":"agent"}'
    && c1.requester.trigger === "app_call" && c1.requester.appId === "crm" && c1.requester.actor.memberId === MATE && c1.requester.actor.assurance === "matched" && c1.asked_agent === "ah-main" && c1.job_agent === "ah-main" && c1.audience.placeKey === "lively:app:crm" && c1.audience.hasExternal === false && c1.mode === "shared", { h1, c1 });
  chk("H1b 부탁은 «부탁한 말» 로, 답이 어디로 가는지와 함께 실린다", /부탁한 말:\n> 이번 주 숫자를 정리해 줘/.test(c1.said) && /이 부탁을 한 앱 «고객 관리» 이 받아 쓴다/.test(c1.said) && !/밀린 것부터/.test(c1.said), c1.said);
  chk("H13 앱 화면의 구성원이 부탁하면 컴퓨터가 켜지고 그 일만의 폴더에서 돈다", c1.mcp_only === false && /^\/work\/agents\/ah-main@c\d+$/.test(c1.cwd), [c1.mcp_only, c1.cwd]);
  await finish(h1.id, "이번 주는 12건입니다"); const r1 = await ended(h1.id), seen1 = await getRunFor(h1.id, inApp(MATE), live);
  chk("H1c 끝나면 같은 번호로 답 · 토큰 수", r1.status === "done" && seen1.status === "done" && seen1.result?.text === "이번 주는 12건입니다" && seen1.usage?.input_tokens === 7 && seen1.usage?.output_tokens === 3, seen1);

  // ── H2 기다리기 ──
  const t2 = Date.now(), wait2 = send({ agent_key: "ah-main", prompt: "바로 답해", wait: 20 }, inApp(MATE)), id2 = await settled(async () => { const r = (await sql(`SELECT id FROM org_app_ai_run WHERE prompt = '바로 답해'`))[0]; return r ? Number(r.id) : null; });
  await finish(id2, "네"); const h2 = await wait2;
  chk("H2 기다리면 끝나는 대로 답을 준다(기다리기로 한 때까지 붙잡지 않는다)", h2.id === id2 && h2.status === "done" && h2.result?.text === "네" && Date.now() - t2 < 15_000, { h2, ms: Date.now() - t2 });

  // ── H3 받지 않는다 ──
  const h3 = [await attempt(() => send({ agent_key: "ah-main", routine: "nope", prompt: "해 줘" }, inApp(MATE))), await attempt(() => send({ agent_key: "ah-none", prompt: "해 줘" }, inApp(MATE))), await attempt(() => send({ agent_key: "ah-paused", prompt: "해 줘" }, inApp(MATE)))];
  const left3 = await sql(`SELECT id, status, error, agent_run FROM org_app_ai_run WHERE prompt = '해 줘' ORDER BY id`); for (const x of left3) if (x.agent_run) await ended(Number(x.id));
  const end3 = await sql(`SELECT id, status, error FROM org_app_ai_run WHERE prompt = '해 줘' ORDER BY id`);
  chk("H3 없는 업무 · 없는 에이전트 · 멈춘 에이전트 — 까닭이 나오고, 대기로 떠도는 번호가 없다", h3[0].status === 400 && /daily/.test(h3[0].msg) && h3.slice(1).every((x) => (x.threw ? x.status >= 400 && x.status < 500 : true)) && end3.length === 3 && end3.every((x) => x.status === "failed" && !!x.error) && /멈춰/.test(end3[2].error), { h3, end3 });

  // ── H4 부를 수 없는 앱 · 맡길 수 없는 사람 ──
  const byApp = await send({ agent_key: "ah-main", prompt: "다른 앱에서" }, inApp(MATE, "memo")), byWho = await send({ agent_key: "ah-main", prompt: "관계 밖 사람이" }, inApp(OTHER)), e4 = [await ended(byApp.id), await ended(byWho.id)], c4 = [await core(byApp.id), await core(byWho.id)];
  chk("H4 책임자가 넣지 않은 앱 · 맡길 수 없는 사람 — 그 번호가 까닭과 함께 실패로 끝나고 작업은 뜨지 않는다", e4.every((x) => x.status === "failed") && /부를 수 있는 앱이 아닙니다/.test(e4[0].error) && /맡길 수 있는 사람이 아닙니다/.test(e4[1].error) && c4.every((x) => x.error_code === "not_allowed" && !x.job), { e4: e4.map((x) => x.error), c4: c4.map((x) => [x.error_code, x.job]) });

  // ── H5 앱이 아닌 자리 ──
  const n5 = await count(), h5 = await attempt(() => send({ agent_key: "ah-main", app_id: "crm", prompt: "사람이 직접" }, person(MATE)));
  chk("H5 앱의 토큰이 아니면 403 · 행이 생기지 않는다", h5.status === 403 && h5.code === "agent_run_not_here" && (await count()) === n5, h5);

  // ── H8 결과 형식 ──
  const schema = { type: "object", required: ["total"], properties: { total: { type: "number" } } }, h8 = await send({ agent_key: "ah-main", prompt: "합계를 다오", schema }, inApp(MATE)), first8 = await finish(h8.id, "합계는 열둘입니다"), again8 = await launched(h8.id, first8.id);
  chk("H8 형식이 어긋나면 앞 답과 까닭을 실어 다시 맡긴다 — 같은 번호 · 새 실행 · 맡긴 쪽은 그대로", again8 && again8.id !== first8.id && /합계는 열둘입니다/.test(again8.said) && again8.requester.actor.memberId === MATE && again8.requester.trigger === "app_call" && again8.audience.placeKey === "lively:app:crm" && /이 부탁을 한 앱 «고객 관리» 이 받아 쓴다/.test(again8.said) && (await rowOf(h8.id)).status !== "failed", again8 && again8.said.slice(-500));
  await finish(h8.id, '{"total": 12}', first8.id); const r8 = await ended(h8.id);
  chk("H8b 다시 한 답이 맞으면 json 이 실린다", r8.status === "done" && r8.result?.json?.total === 12 && r8.retries === 1, r8);
  const bad8 = await send({ agent_key: "ah-main", prompt: "합계를 또", schema }, inApp(MATE)), f8 = await finish(bad8.id, "모르겠다"); await finish(bad8.id, "여전히 모르겠다", f8.id); const rb8 = await ended(bad8.id);
  chk("H8c 또 어긋나면 실패로 끝나고 원문을 준다 — 세 번째는 없다", rb8.status === "failed" && /결과 형식에 맞지 않습니다/.test(rb8.error) && rb8.result?.text === "여전히 모르겠다" && (await sql(`SELECT count(*)::int AS n FROM org_agent_run WHERE source_event IN ($1, $2)`, [`app-run:${bad8.id}`, `app-run:${bad8.id}:again`]))[0].n === 2 && (await sql(`SELECT count(*)::int AS n FROM org_agent_run WHERE source_event LIKE $1`, [`app-run:${bad8.id}:%`]))[0].n === 1, rb8);

  // ── H9 · H10 취소 ──
  const h9 = await send({ agent_key: "ah-main", prompt: "오래 걸리는 일" }, inApp(MATE)), c9 = await launched(h9.id), no9 = await attempt(() => cancelRunFor(h9.id, inApp(OTHER), live)), still9 = (await rowOf(h9.id)).status, sp9 = await attempt(() => cancelRunFor(h9.id, person(SPONSOR), live));
  await cancelRunFor(h9.id, inApp(MATE), live); const asked9 = await core(h9.id); await jobStore.finishAgentJob(Number(c9.job), { status: "canceled", error: "취소", result: null, from: ["queued", "starting", "running"] }); await rt.segmentEnded(String(c9.job)); const r9 = await ended(h9.id), k9 = await core(h9.id);
  chk("H9 남 · 책임자는 취소하지 못한다(404) · 부탁한 사람이 취소하면 도는 일이 멈추고 번호도 취소로 끝난다", no9.status === 404 && sp9.status === 404 && ["queued", "running"].includes(still9) && !c9.cancel_requested_at && !!asked9.cancel_requested_at && r9.status === "canceled" && k9.state === "cancelled", { no9, sp9, still9, r9: r9?.status, k9: k9?.state });
  await jobStore.finishAgentJob(Number(c9.job), { status: "done", error: null, result: { text: "늦은 답" }, from: ["queued", "starting", "running", "canceled"] }).catch(() => {}); await rt.segmentEnded(String(c9.job)).catch(() => {}); await sweepAiRuns(live);
  chk("H10 취소한 뒤에 온 답이 덮지 않는다", (await rowOf(h9.id)).status === "canceled" && !/늦은 답/.test(JSON.stringify(await rowOf(h9.id))), await rowOf(h9.id));
  const h9b = await send({ agent_key: "ah-main", prompt: "관리자가 멈출 일" }, inApp(MATE)), c9b = await launched(h9b.id); await cancelRunFor(h9b.id, admin, live); await jobStore.finishAgentJob(Number(c9b.job), { status: "canceled", error: "취소", result: null, from: ["queued", "starting", "running"] }); await rt.segmentEnded(String(c9b.job));
  chk("H9b 관리자는 남이 맡긴 일을 멈춘다", (await ended(h9b.id)).status === "canceled");

  // ── H11 번호를 못 적은 손잡이 ──
  const orphan = async (ago) => Number((await sql(`INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, record_agent, created_at) VALUES ('queued','crm',$1,'member','agent','api_key','agent','붙지 못한 일','ah-main', now() - make_interval(secs => $2)) RETURNING id`, [MATE, ago]))[0].id);
  const old11 = await orphan(360), new11 = await orphan(60); await sweepAiRuns(live); const o11 = await rowOf(old11), n11 = await rowOf(new11);
  chk("H11 일이 붙지 못한 채 5분이 지난 손잡이는 정비가 실패로 닫는다 · 갓 만든 것은 두고 본다", o11.status === "failed" && /맡기지 못했습니다/.test(o11.error) && n11.status === "queued", [o11.status, o11.error, n11.status]); await sql(`DELETE FROM org_app_ai_run WHERE id = $1`, [new11]);

  // ── H13b 앱 서버 ──
  const h13 = await send({ agent_key: "ah-main", prompt: "서버가 부탁" }, inApp(MATE, "crm", { appServer: true })), c13 = await launched(h13.id);
  chk("H13b 앱 서버가 부탁하면 컴퓨터는 꺼진 채로 돈다 — 답을 누가 볼지 알 수 없다", !!c13.job && c13.mcp_only === true && c13.audience.hasExternal === true, [c13.job, c13.mcp_only, c13.audience]); await finish(h13.id, "네");

  // ── S1 누가 내용을 보나 ──
  const s1 = { sponsor: await attempt(() => getRunFor(h1.id, person(SPONSOR), live)), other: await attempt(() => getRunFor(h1.id, inApp(OTHER), live)), admin: await attempt(() => getRunFor(h1.id, admin, live)) };
  const screens = [], own = { sponsor: { surface: "web", member: SPONSOR }, admin: web }; for (const who of Object.values(own)) screens.push((await record.call("agent_overview", who, { agent: "ah-main" })).runs);
  chk("S1b 「에이전트」 화면의 최근 실행 — 책임자 · 관리자에게도 앱에서 맡긴 일은 한 줄씩 상태만 보인다(답 · 부탁한 말이 없다)", screens.every((rs) => rs.length >= 8 && rs.filter((r) => r.ref === `conversation:r${c1.id}`).length === 1 && rs.filter((r) => !r.ref).every((r) => r.label === "받지 못한 부탁" && r.status === "failed") && !/12건|합계|이번 주 숫자/.test(JSON.stringify(rs)) && rs.some((r) => /부를 수 있는 앱이 아닙니다/.test(r.error ?? ""))), screens.map((rs) => rs.map((r) => [r.id, r.ref, r.label, r.status, r.result, r.error])));
  chk("S1 책임자 · 남은 앱에서 맡긴 일의 내용을 보지 못한다(404) · 관리자는 상태만 본다", s1.sponsor.status === 404 && s1.other.status === 404 && s1.admin.out?.status === "done" && s1.admin.out.result === undefined && !/12건/.test(JSON.stringify(s1.admin.out)), s1);
} catch (e) { fail++; console.error("FAIL 예외 —", e?.stack || e); }
finally {
  surface.setJobSurfaceForTest(null); await itemsPool.end().catch(() => {}); await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {}); await su.end().catch(() => {}); fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
