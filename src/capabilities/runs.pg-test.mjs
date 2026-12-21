// 실행을 같은 말로 보는 도구 — 진짜 기능과의 배선 PG 시험(#6667) — **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=… node src/capabilities/runs.pg-test.mjs
// 왜 이 계층인가: 순수 시험(agent-runtime/runs.test)은 아래 기능의 모양을 가정한다. 여기서는 진짜 app_ai_runs · agent_job_list · delegate_* · app_jobs 가 준 것과 진짜 권한 판정으로 잰다 —
//  칸 이름이 하나만 바뀌어도, 남의 것이 하나만 새어도 빨갛다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { registry } = await import(`${DIST}/capabilities/index.js`);
const X = await import(`${DIST}/agent-runtime/examples.js`);
const ports = await import(`${DIST}/agent-runtime/ports.js`);
const J = JSON.stringify, P = "__runs_pg_", AG = "runs-pg-ag";
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const sql = async (s, a = []) => (await itemsPool.query(s, a)).rows;
const errOf = async (p) => { try { await p; return null; } catch (e) { return { status: e.status, code: e.body?.code, message: e.message }; } };
const U = (id, scopes = ["memory", "context", "items"]) => ({ userId: `${P}${id}`, email: "", scopes, projects: ["*"] });
const alice = U("alice"), bob = U("bob"), admin = U("admin", ["admin", "memory", "context", "items"]), thin = U("alice", []);
const run = (name, input, user) => registry.get(name).handler(input, user, { source: "mcp" });
const clean = async () => {
  await sql(`DELETE FROM org_app_ai_run WHERE requester LIKE '${P}%'`); await sql(`DELETE FROM org_agent_job WHERE requester LIKE '${P}%'`); await sql(`DELETE FROM org_task WHERE requester LIKE '${P}%'`); await sql(`DELETE FROM org_app_job WHERE requester LIKE '${P}%'`);
  await sql(`DELETE FROM org_agent_run WHERE conversation_id IN (SELECT id FROM org_agent_conversation WHERE installation_id LIKE '${P}%')`); await sql(`DELETE FROM org_agent_conversation WHERE installation_id LIKE '${P}%'`); await sql(`DELETE FROM org_agent_inbound WHERE installation_id LIKE '${P}%'`); await sql(`DELETE FROM agent WHERE key = '${AG}'`);
};
try {
  await clean();
  const id = async (s, a) => Number((await sql(`${s} RETURNING id`, a))[0].id);
  const job = (who, o = {}) => id(`INSERT INTO org_agent_job(status, requester, account_kind, account_member, cwd, prompt, timeout_sec, label, started_at) VALUES ($2,$1,'subscription',$1,'/work','비밀 지시',600,$3, now())`, [who, o.status ?? "running", o.label ?? "직접 보낸 작업"]);
  const inner = await job(alice.userId, { label: "AI 실행이 띄운 작업" }), direct = await job(alice.userId);
  const ai = (who, o = {}) => id(`INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, label, job_id, result, started_at, ended_at) VALUES ($2,'crm',$1,'member',$3,'api_key',$4,'비밀 지시',$5,$6,$7::jsonb, now(), $8)`,
    [who, o.status ?? "running", o.kind ?? "agent", o.job ? "job" : "proxy", o.label ?? "고객 정리", o.job ?? null, o.result ? J(o.result) : null, o.ended ?? null]);
  const aiOpen = await ai(alice.userId, { job: inner }), aiDone = await ai(alice.userId, { status: "done", kind: "single", label: "한 번 물음", result: { text: "비밀 답" }, ended: new Date() }), aiBob = await ai(bob.userId, { label: "밥의 일" });
  const task = (who, o = {}) => id(`INSERT INTO org_task(requester, prompt, status, exec_profile) VALUES ($1,$2,$3,$4)`, [who, o.prompt ?? "빌드\n비밀 자세히", o.status ?? "queued", o.profile ?? null]);
  const t1 = await task(alice.userId), tAct = await task(alice.userId, { prompt: "디스크 정리", profile: "action" }), tBob = await task(bob.userId, { prompt: "밥의 빌드" });
  const aj = await id(`INSERT INTO org_app_job(app_id, status, requester, variant, alias, function_name, lambda_version, route, body, timeout_s, label) VALUES ('crm','queued',$1,'pub','pub','f','1','/api/jobs/x','{}',60,'회의 전사')`, [alice.userId]);
  await sql(`INSERT INTO agent(key, name, sponsor_member, created_by) VALUES ($1,'시험',$2,$2)`, [AG, bob.userId]);
  const inst = `${P}inst`, conv = await id(`INSERT INTO org_agent_conversation(system, installation_id, conversation_key, audience) VALUES ('slack',$1,'k',$2::jsonb)`, [inst, J(X.C1 ?? X.D1)]);
  const actor = (m, assurance) => ({ system: "slack", externalId: `S-${m}`, kind: "person", memberId: m, standing: "member", assurance });
  const talk = async (m, assurance, prompt) => { const a = actor(m, assurance); return id(`INSERT INTO org_agent_run(conversation_id, requester, requester_key, requester_member, mode, audience, asked_agent, prompt, state, result_text) VALUES ($1,$2::jsonb,$3,$4,'shared',$5::jsonb,$6,$7,'waiting','중간 비밀')`, [conv, J({ actor: a, trigger: "message", createdBy: null, appId: null }), `slack:${a.externalId}`, m, J(X.D1), AG, prompt]); };
  const r1 = await talk(alice.userId, "proven", "합계 내 줘"), r2 = await talk(alice.userId, "matched", "이메일만 맞은 사람의 비밀");
  const refs = (r) => r.runs.map((x) => x.ref);

  const open = await run("run_list", { limit: 100 }, alice);
  chk("W1 다섯 길의 열린 실행이 한 번씩 보인다 — 다른 길이 띄운 작업 · 끝난 것 · 남의 것 · 이메일만 맞은 사람의 것은 없다",
    [`ai:${aiOpen}`, `job:${direct}`, `node:${t1}`, `node:${tAct}`, `app_job:${aj}`, `conversation:r${r1}`].every((x) => refs(open).filter((y) => y === x).length === 1) && ![`job:${inner}`, `ai:${aiDone}`, `ai:${aiBob}`, `node:${tBob}`, `conversation:r${r2}`].some((x) => refs(open).includes(x)), { got: refs(open), un: open.unavailable });
  const by = (r, ref) => r.runs.find((x) => x.ref === ref);
  chk("W2 진짜 기능이 준 모양에서 이름 · 종류 · 상태를 바로 읽는다", by(open, `ai:${aiOpen}`)?.title === "고객 정리" && by(open, `ai:${aiOpen}`).state === "running" && by(open, `ai:${aiOpen}`).where === "작업 컨테이너" && by(open, `job:${direct}`)?.title === "직접 보낸 작업" && by(open, `node:${t1}`)?.title === "빌드" && by(open, `node:${tAct}`)?.kind === "server_work" && by(open, `app_job:${aj}`)?.title === "회의 전사" && by(open, `app_job:${aj}`).state === "queued" && by(open, `conversation:r${r1}`)?.title === "합계 내 줘" && by(open, `conversation:r${r1}`).state === "waiting", open.runs);
  const all = await run("run_list", { all: true, limit: 100 }, alice); chk("W3 목록에는 지시 · 결과의 본문이 없고, 끝난 것도 고르면 보인다", refs(all).includes(`ai:${aiDone}`) && by(all, `ai:${aiDone}`).kind === "one_shot" && !/비밀/.test(J(all)), J(all).match(/.{40}비밀.{20}/)?.[0]);
  const one = await run("run_get", { ref: `ai:${aiDone}` }, alice), other = await errOf(run("run_get", { ref: `ai:${aiDone}` }, bob)), others = await Promise.all([`node:${t1}`, `job:${direct}`, `app_job:${aj}`, `conversation:r${r2}`].map((ref) => errOf(run("run_get", { ref }, U("carol")))));
  chk("W4 결과는 맡긴 사람만 하나 보기로 본다 — 남은 어느 길로도 못 본다", one.result === "비밀 답" && other?.status === 404 && others.every((e) => e?.status === 403 || e?.status === 404), { one, other, others });
  const adm = await run("run_list", { all: true, limit: 100, source: "conversation" }, admin), spon = await run("run_get", { ref: `conversation:r${r1}` }, bob);
  chk("W5 책임자 · 관리자는 대화 실행의 상태만 본다 — 지시 · 답은 없다", refs(adm).includes(`conversation:r${r1}`) && refs(adm).includes(`conversation:r${r2}`) && spon.state === "waiting" && spon.result === undefined && !/비밀|합계/.test(J(adm) + J(spon)), { adm: adm.runs.slice(0, 2), spon });
  //  책임자가 답까지 보는 것은 답할 자리가 없는 업무뿐이다 — 비공개 채널에 올라간 신호의 답은 그 자리의 것이다.
  const auto = async (placeKey) => id(`INSERT INTO org_agent_run(conversation_id, requester, requester_key, mode, audience, asked_agent, prompt, state, result_text, work, ended_at) VALUES ($1,$2::jsonb,'lively:agent','autonomous',$3::jsonb,$4,'','done','비밀 답',$5::jsonb, now())`, [conv, J({ actor: { system: "lively", externalId: `agent:${AG}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: null, appId: null }), J({ scope: "group", placeKey, memberId: null, hasExternal: false }), AG, J({ agentKey: AG, routine: "scrum", title: "스크럼", text: "할 일" })]);
  const [ownWork, posted] = [await auto(`lively:work:${AG}`), await auto("slack:channel:G1")], saw = [await run("run_get", { ref: `conversation:r${ownWork}` }, bob), await run("run_get", { ref: `conversation:r${posted}` }, bob)];
  chk("W5a 책임자는 제 업무의 답을 보고, 다른 자리에 올라간 답은 상태만 본다", saw[0].result === "비밀 답" && saw[1].result === undefined && saw[1].state === "done", saw); await sql(`DELETE FROM org_agent_run WHERE id = ANY($1)`, [[ownWork, posted]]);
  //  앱이 부른 에이전트 — 앱의 번호와 그 번호가 가리키는 대화 실행은 같은 일이다. 둘 다 보이는 사람에게는 앱의 번호로 한 번만, 앱의 번호를 못 보는 책임자에게는 대화 실행으로 보인다.
  const hand = await ai(alice.userId, { label: "앱이 맡김" }); await sql(`UPDATE org_app_ai_run SET executor = 'agent', agent_run = $2 WHERE id = $1`, [hand, r2]);
  const seenBy = async (u) => { const r = refs(await run("run_list", { all: true, limit: 100 }, u)); return [r.includes(`ai:${hand}`), r.includes(`conversation:r${r2}`)]; }, twice = [await seenBy(alice), await seenBy(admin), await seenBy(bob)];
  chk("W5b 앱이 부른 에이전트의 일은 누구에게도 두 번 보이지 않는다", J(twice) === J([[true, false], [true, false], [false, true]]), twice); await sql(`DELETE FROM org_app_ai_run WHERE id = $1`, [hand]);
  const less = await run("run_list", { limit: 100 }, thin); chk("W6 권한이 없는 길은 까닭과 함께 빠지고, 권한 없이 멈추지도 못한다", !!less.unavailable.node && !refs(less).some((x) => x.startsWith("node:")) && (await errOf(run("run_cancel", { ref: `node:${t1}` }, thin)))?.status === 403 && (await sql(`SELECT status FROM org_task WHERE id=$1`, [t1]))[0].status === "queued", less.unavailable);

  const c1 = await run("run_cancel", { ref: `node:${t1}` }, alice), again = await errOf(run("run_cancel", { ref: `node:${t1}` }, alice)), foreign = await errOf(run("run_cancel", { ref: `node:${tBob}` }, alice)); const c2 = await run("run_cancel", { ref: `app_job:${aj}` }, alice);
  chk("W7 진짜 멈춤 — 줄 선 위탁 · 앱 작업은 곧바로 멈추고, 두 번째는 «이미 끝났다», 남의 것은 거절", c1.state === "cancelled" && again?.status === 409 && [403, 404].includes(foreign?.status) && c2.state === "cancelled" && (await sql(`SELECT status FROM org_task WHERE id=$1`, [tBob]))[0].status === "queued", { c1: c1.state, again, foreign, c2: c2.state });
  //  대화 실행 — 신원 모듈이 꽂혀 있어야 받는다(꽂기 전에는 닫혀 있다).
  const shut = await errOf(run("run_cancel", { ref: `conversation:r${r1}` }, alice)); ports.registerPolicy(new X.FixedPolicy());
  const carol = await errOf(run("run_cancel", { ref: `conversation:r${r1}` }, U("carol"))), stopped = await run("run_cancel", { ref: `conversation:r${r1}` }, alice), bySponsor = await run("run_cancel", { ref: `conversation:r${r2}` }, bob);
  chk("W8 메신저에서 맡긴 본인(증명됨)이 라이블리에서도 멈춘다 — 책임자도 되고, 남은 볼 수도 없다", shut?.status === 403 && carol?.status === 404 && stopped.state === "cancelled" && bySponsor.state === "cancelled" && (await sql(`SELECT cancel_by FROM org_agent_run WHERE id = ANY($1) ORDER BY id`, [[r1, r2]])).map((x) => x.cancel_by).join() === "requester,manager", { shut, carol, stopped: stopped.state, bySponsor: bySponsor.state });
  //  막아 둔 기능에 여기를 거쳐 닿지 못한다 — 이 사람에게 금지로 배정한 도구 · 도구 상한 밖의 도구. 상한이 연 것은 그대로 된다.
  const { setHarnessRule } = await import(`${DIST}/org/store/harness-rules.js`); const t3 = await task(alice.userId, { prompt: "막힌 채 남을 위탁" });
  const rule = (v) => setHarnessRule({ kind: "tool", id: "delegate_cancel", subject: { kind: "member", id: alice.userId } }, v, null, { actor: "pgt" }); await rule("forbid");
  const barred = await errOf(run("run_cancel", { ref: `node:${t3}` }, alice)), direct2 = await errOf(run("delegate_list", {}, alice));
  const capped = { ...alice, toolCeiling: ["run_start", "run_cancel", "run_list", "app_ai_runs"] }, viaStart = await errOf(run("run_start", { to: "node", prompt: "몰래 맡기기" }, capped)), seen = await run("run_list", { limit: 100 }, capped);
  chk("W10 금지로 배정한 도구 · 상한 밖의 도구에는 run_start · run_cancel 로도 닿지 못한다", barred?.status === 403 && barred.code === "tool_forbidden" && direct2 === null && viaStart?.status === 403 && (await sql(`SELECT status FROM org_task WHERE id=$1`, [t3]))[0].status === "queued" && (await sql(`SELECT count(*)::int AS n FROM org_task WHERE prompt='몰래 맡기기'`))[0].n === 0
    && refs(seen).includes(`ai:${aiOpen}`) && !!seen.unavailable.node && !refs(seen).some((x) => x.startsWith("node:")), { barred, direct2, viaStart, un: seen.unavailable }); await rule(null);
  //  에이전트 깨우기는 그 기능의 규칙 그대로다 — 세션의 AI 는 못 하고, 화면에서도 책임자나 관리자만. 책임자는 접수까지 닿는다(이 시험 DB 에는 「에이전트」 앱이 없어 거기서 멈춘다).
  const { setAgentRecordEnabled, agentRecordEnabled } = await import(`${DIST}/v6/record/enabled.js`), was = await agentRecordEnabled(); await setAgentRecordEnabled(true, admin.userId, "pgt");
  const wake = (user, source) => errOf(registry.get("run_start").handler({ to: `agent:${AG}` }, { ...user, tokenSource: "session" }, { source })), byAi = await wake(bob, "mcp"), byOther = await wake(U("carol"), "web"), bySponsor2 = await wake(bob, "web"); if (!was) await setAgentRecordEnabled(false, admin.userId, "pgt");
  chk("W11 에이전트 깨우기 — 세션의 AI · 남은 못 하고, 책임자는 화면에서 접수까지 닿는다", byAi?.code === "human_only" && byOther?.code === "not_sponsor" && ![400, 403].includes(bySponsor2?.status) && bySponsor2?.code !== "agent_run_not_here", { byAi, byOther, bySponsor2 });
  const app = await errOf(run("run_list", {}, { ...alice, appId: "crm" })); chk("W9 앱의 자격으로는 쓰지 않는다", app?.status === 403 && app.code === "person_only", app);
} catch (e) { fail++; console.error("FAIL (예외)", e?.stack ?? e); }
finally { ports.resetPortsForTest(); await clean().catch((e) => console.error(String(e))); await itemsPool.end().catch(() => {}); }
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail || !pass ? 1 : 0);
