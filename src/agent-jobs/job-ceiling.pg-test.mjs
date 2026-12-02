// 에이전트 작업의 권한 상한 (#5806 후속) — 작업 행에 적히고(롤 창에 안전하게), 판이 뜰 때 그 범위로 토큰이 구워지나(실 Postgres).
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/agent-jobs/job-ceiling.pg-test.mjs
//  보낸 주체의 상한을 정하는 규칙은 auth/job-ceiling.test(순수), 접수 · 부트 배선은 agent-jobs/service.test(S1~S5)가 잰다.
//
//  엣지 표:
//   C1 상한을 실은 작업 → 행에 그 상한(db:<source> 포함) · 읽기 함수가 그대로 돌려준다
//   C2 상한 없는 작업 → 행에 상한 없음(null) · 칸을 쓰지 않는다
//   C3 롤 창(칸이 아직 없음) → 상한 없는 작업은 그대로 접수 · 읽기는 null · 상한을 실은 작업은 접수가 실패하고 행을 남기지 않는다(닫힘)
//   C4 판의 토큰 굽기 — 상한 있는 사람 작업: 토큰의 유효 권한이 그 상한을 넘지 않는다(구성원이 더 넓어도) · 소스 한정 DB 는 그 소스만
//   C5 판의 토큰 굽기 — 상한 없는 사람 작업: 종전대로 구성원을 따른다(구성원 권한 그대로)
//   C6 굽힌 토큰은 구성원의 지금 권한도 넘지 않는다 — 상한에 있어도 구성원이 잃은 scope 는 빠진다
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { initAllSchemas } = await import(`${DIST}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${DIST}/db/client.js`);
const st = await import(`${DIST}/agent-jobs/store.js`);
const { liveAgentJobDeps } = await import(`${DIST}/agent-jobs/live.js`);
const { upsertMember } = await import(`${DIST}/org/store/members.js`);
const { verifyDbToken } = await import(`${DIST}/org/store/tokens.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const J = (x) => JSON.stringify(x);
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };

const REQ = "__jobceil_pg__";
const MEMBER = `${REQ}alice`;
const FIVE = ["items", "context", "memory", "db", "code"];
const ROOMY = { max_queued: 500, max_running: 20 };
const job = (extra = {}) => ({
  requester: MEMBER, accountKind: "subscription", accountMember: MEMBER, appId: null, projectId: 1,
  cwd: "/work/shared/project/1", harness: "claude", model: null, label: null, prompt: "pg-test", resumeConversation: null,
  resumeJobId: null, timeoutSec: 900, ...extra,
});
const cleanup = async () => {
  await itemsPool.query(`DELETE FROM org_agent_job WHERE requester LIKE $1`, [`${REQ}%`]);
  await itemsPool.query(`DELETE FROM auth_token WHERE user_id LIKE $1 OR member_id LIKE $1`, [`${REQ}%`]);
  await itemsPool.query(`DELETE FROM org_member WHERE id LIKE $1`, [`${REQ}%`]);
};

await cleanup();
try {
  // ── C1 · C2 ──
  const r1 = await st.insertAgentJob(job({ scopeCeiling: ["db:crm", "memory"] }), ROOMY);
  const r2 = await st.insertAgentJob(job(), ROOMY);
  chk("C1 상한을 실은 작업 — 행에 그 상한 · 읽기가 그대로", !!r1.row && J(await st.agentJobScopeCeiling(r1.row.id)) === J(["db:crm", "memory"]), J(r1));
  chk("C2 상한 없는 작업 — 행에 상한 없음", !!r2.row && (await st.agentJobScopeCeiling(r2.row.id)) === null, J(r2));

  // ── C4 · C5 · C6 판의 토큰 굽기(실제 발급 · 인증) ──
  await upsertMember({ id: MEMBER, display_name: "alice", state: "active", scopes: FIVE }, "pgt");
  const deps = await liveAgentJobDeps();
  const rowOf = async (id) => st.getAgentJob(id);
  const t4 = await deps.mintMcpToken(await rowOf(r1.row.id), { toolCeiling: null, scopeCeiling: ["db:crm", "memory"] });
  const v4 = t4 ? await verifyDbToken(t4.token) : null;
  chk("C4 ★ 상한 있는 사람 작업 — 토큰의 유효 권한이 상한(memory · db:crm)을 넘지 않는다 · 소스 상한은 crm 하나",
    !!v4 && J([...v4.scopes].sort()) === J(["db:crm", "memory"]) && J(v4.dbSourceCeiling) === J(["crm"]), J(v4 && { scopes: v4.scopes, src: v4.dbSourceCeiling }));
  const t5 = await deps.mintMcpToken(await rowOf(r2.row.id), { toolCeiling: null, scopeCeiling: null });
  const v5 = t5 ? await verifyDbToken(t5.token) : null;
  chk("C5 상한 없는 사람 작업 — 종전대로 구성원 권한 그대로(구성원을 따른다)", !!v5 && J([...v5.scopes].sort()) === J([...FIVE].sort()) && v5.dbSourceCeiling == null,
    J(v5 && { scopes: v5.scopes, src: v5.dbSourceCeiling }));
  await upsertMember({ id: MEMBER, scopes: ["items", "context"] }, "pgt");   // 구성원이 memory · db 를 잃는다
  const v6 = await verifyDbToken(t4.token);
  const v6b = await verifyDbToken(t5.token);
  chk("C6 구성원이 잃은 scope 는 상한에 있어도 빠진다 · 구성원을 따르는 토큰도 함께 줄어든다",
    !!v6 && J(v6.scopes) === "[]" && !!v6b && J([...v6b.scopes].sort()) === J(["context", "items"]), J({ v6: v6?.scopes, v6b: v6b?.scopes }));

  // ── C3 롤 창 ──
  const nBefore = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM org_agent_job WHERE requester LIKE $1`, [`${REQ}%`])).rows[0].n);
  let plain = null, capped = null, readBack = "unset";
  await itemsPool.query(`ALTER TABLE org_agent_job DROP COLUMN IF EXISTS scope_ceiling`);
  try {
    plain = await st.insertAgentJob(job(), ROOMY).catch((e) => ({ err: String(e?.message ?? e) }));
    capped = await errOf(st.insertAgentJob(job({ scopeCeiling: ["memory"] }), ROOMY));
    readBack = plain?.row ? await st.agentJobScopeCeiling(plain.row.id) : "no-row";
  } finally {
    await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS scope_ceiling TEXT[]`);
  }
  const nAfter = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM org_agent_job WHERE requester LIKE $1`, [`${REQ}%`])).rows[0].n);
  chk("C3 롤 창 — 상한 없는 작업은 접수 · 읽기는 null · 상한을 실은 작업은 접수 실패 · 행을 남기지 않는다(닫힘)",
    !!plain?.row && readBack === null && !!capped && nAfter === nBefore + 1, J({ plain: plain?.err ?? !!plain?.row, capped: String(capped?.message ?? capped), readBack, n: [nBefore, nAfter] }));
} catch (e) {
  fail++; console.error(`FAIL 예외 — ${e?.stack || e}`);
} finally {
  await cleanup().catch(() => {});
  await itemsPool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS scope_ceiling TEXT[]`).catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`\njob-ceiling.pg-test: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
