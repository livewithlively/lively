// 게이트웨이가 꺼질 때(#6667) — 진짜 뒷일(later) · 진짜 런타임 · 진짜 DB 로, 하던 보내기를 마치고 차지를 놓는지.
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/live.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  이게 틀리면: 배포할 때마다 꺼지는 쪽이 90초짜리 차지를 쥔 채 사라져, 그때 나가던 답이 늦게 보인다(실측 2026-12-21 — 40초).
//  런타임의 규칙은 runtime.pg-test 의 W 절이 본다. 여기는 배선이다 — 쓴 적 없으면 곧바로 · 도는 뒷일을 기다림 · 멎으면 시간까지만 · index.ts 가 종료 때 부름.
import { readFileSync } from "node:fs";
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), at = (p) => import(`${D}/${p}`);
const { itemsPool } = await at("db/client.js"), live = await at("agent-runtime/live.js"), ports = await at("agent-runtime/ports.js");
let pass = 0, fail = 0; const chk = (name, ok, why) => { ok ? pass++ : fail++; console.log(ok ? `ok  ${name}` : `FAIL ${name} — ${JSON.stringify(why)}`); };
const rows = async (sql, args = []) => (await itemsPool.query(sql, args)).rows, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = async () => { await itemsPool.query(`DELETE FROM org_agent_event WHERE conversation_id IN (SELECT id FROM org_agent_conversation WHERE installation_id='pgl-1')`); await itemsPool.query(`DELETE FROM org_agent_run WHERE conversation_id IN (SELECT id FROM org_agent_conversation WHERE installation_id='pgl-1')`); await itemsPool.query(`DELETE FROM org_agent_conversation WHERE installation_id='pgl-1'`); };

const mode = process.argv[2];
if (mode) {
  //  종료는 프로세스에 한 번뿐이다 — 갈래마다 따로 뜬 프로세스에서 잰다.
  let out = null;
  if (mode === "unused") { const t0 = Date.now(); await live.stopAgentRuntime(); out = { ms: Date.now() - t0 }; }
  else {
    const sent = []; let started; const begun = new Promise((r) => { started = r; });
    ports.registerMessenger({ system: "pgl", deliver: async (_t, e) => { started(); await (mode === "hang" ? new Promise(() => {}) : sleep(300)); sent.push(e.seq); } });
    const conv = Number(process.argv[3]); const rt = await live.agentRuntime(); void live.later(() => rt.sweep(), 0); await begun;
    const t0 = Date.now(); await live.stopAgentRuntime(); out = { ms: Date.now() - t0, sent, lease: (await rows(`SELECT deliver_lease FROM org_agent_conversation WHERE id=$1`, [conv]))[0].deliver_lease, left: (await rows(`SELECT count(*)::int AS n FROM org_agent_event WHERE conversation_id=$1 AND delivered_at IS NULL`, [conv]))[0].n };
  }
  console.log(`OUT ${JSON.stringify(out)}`); process.exit(0);
}
const { spawnSync } = await import("node:child_process"), { fileURLToPath } = await import("node:url");
const run = (...a) => { const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a.map(String)], { encoding: "utf8", timeout: 30_000 }), l = r.stdout.split("\n").find((x) => x.startsWith("OUT ")); return l ? JSON.parse(l.slice(4)) : { failed: (r.stderr || r.stdout).slice(-600) }; };
const seed = async (n) => {
  await clean(); const conv = Number((await rows(`INSERT INTO org_agent_conversation(system, installation_id, conversation_key, audience) VALUES ('pgl','pgl-1','k1','{}'::jsonb) RETURNING id`))[0].id);
  const id = Number((await rows(`INSERT INTO org_agent_run(conversation_id, state, requester, requester_key, audience, mode, prompt, ended_at, policy_closed) VALUES ($1,'done','{}'::jsonb,'pgl','{}'::jsonb,'shared','일',now(),true) RETURNING id`, [conv]))[0].id);
  for (let i = 1; i <= n; i++) await itemsPool.query(`INSERT INTO org_agent_event(conversation_id, run_id, seq, kind, payload) VALUES ($1,$2,$3,'progress','{"stage":"working","text":"t"}'::jsonb)`, [conv, id, i]);
  return conv;
};
try {
  const a = run("unused"); chk("L1 대화 실행을 쓴 적이 없으면 곧바로 끝난다", a.ms < 100, a);
  const b = run("work", await seed(2)); chk("L2 하던 보내기를 마치고 차지를 놓는다", b.sent?.[0] === 1 && b.lease === null && b.ms >= 250 && b.ms < 1_300, b);
  const c = run("hang", await seed(1)); chk("L3 멎은 보내기는 1.2초에서 놓는다 — 종료를 막지 않는다", c.ms >= 1_100 && c.ms < 1_450 && c.left === 1, c);
  const src = readFileSync(new URL("../index.ts", import.meta.url), "utf8"), on = src.slice(src.indexOf('for (const sig of ["SIGTERM", "SIGINT"]')).split("\n}\n")[0];
  chk("L4 게이트웨이가 SIGTERM 을 받으면 부른다", /stopAgentRuntime\(\)/.test(on), on.slice(0, 200));
} finally { await clean().catch((e) => console.log(e.message)); await itemsPool.end(); }
console.log(`\n${pass} 통과 · ${fail} 실패`); process.exit(fail || !pass ? 1 : 0);
