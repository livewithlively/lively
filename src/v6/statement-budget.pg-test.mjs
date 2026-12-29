// startStatementBudget PG 통합 테스트 — 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=… node src/v6/statement-budget.pg-test.mjs
//
//   B1 상한을 넘긴 문장은 statement_timeout 이 아니라 취소로 끊긴다 — DB 로그 문구가 갈려야 운영 감시가 예정된 포기를 세지 않는다
//   B2 상한 안에 끝나면 취소를 보내지 않고, 그 연결은 그대로 다시 쓸 수 있다
//   B3 취소가 닿지 못해도 문장은 끝없이 돌지 않는다 — statement_timeout 이 대신 끊는다
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { startStatementBudget } = await import(`${DIST}/v6/statement-budget.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));

async function run(ms, sql, clientOf = (c) => c) {
  const client = await itemsPool.connect();
  let budget = null;
  try {
    await client.query("BEGIN");
    budget = await startStatementBudget(clientOf(client), ms);
    const t0 = Date.now();
    const r = await settle(client.query(sql));
    return { ...r, ms: Date.now() - t0, cancelled: await budget.end(), after: await settle(client.query("ROLLBACK")) };
  } finally {
    client.release(new Error("test done"));
  }
}

try {
  const over = await run(300, "SELECT pg_sleep(10)");
  chk("B1 취소로 끊긴다", over.e?.code === "57014" && /user request/.test(over.e.message) && over.cancelled === true, `${over.e?.code} ${over.e?.message} ${over.cancelled}`);
  chk("B1 상한 무렵 끝난다", over.ms >= 250 && over.ms < 2000, `${over.ms}ms`);

  const within = await run(1000, "SELECT 1 AS v");
  chk("B2 취소를 보내지 않는다", within.v?.rows[0].v === 1 && within.cancelled === false && !within.after.e, JSON.stringify({ e: within.e?.message, c: within.cancelled }));

  const lost = await run(300, "SELECT pg_sleep(10)", (c) => ({ query: (q) => c.query(q), processID: 0 }));
  chk("B3 취소가 닿지 못하면 statement_timeout 이 끊는다", lost.e?.code === "57014" && /statement timeout/.test(lost.e.message) && lost.ms < 5000, `${lost.e?.message} ${lost.ms}ms`);
} finally {
  await itemsPool.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
