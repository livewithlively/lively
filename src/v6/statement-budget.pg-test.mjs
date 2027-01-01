// startStatementBudget PG 통합 테스트 — 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=… node src/v6/statement-budget.pg-test.mjs
//
//   B1 상한을 넘긴 문장은 statement_timeout 이 아니라 취소로 끊긴다 — DB 로그 문구가 갈려야 운영 감시가 예정된 포기를 세지 않는다
//   B2 상한 안에 끝나면 취소를 보내지 않고, 그 연결은 그대로 다시 쓸 수 있다
//   B3 취소가 닿지 못해도 문장은 끝없이 돌지 않는다 — statement_timeout 이 대신 끊는다
//   B4 queryWithinBudget 이 상한에 걸리면 취소로 던지고, 신호를 보낸 연결은 풀에 돌려주지 않는다(늦게 닿은 신호가 다음 문장을 끊는다)
//   B5 상한 안에 끝나거나 SQL 오류로 끝나면 트랜잭션을 닫고 그 연결을 돌려준다
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { queryWithinBudget, startStatementBudget } = await import(`${DIST}/v6/statement-budget.js`);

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

  const PID = "SELECT pg_backend_pid() AS pid";
  const { pid } = (await queryWithinBudget(PID, [], 1000)).rows[0];
  const again = (await itemsPool.query(`${PID}, now() = statement_timestamp() AS fresh`)).rows[0];
  chk("B5 상한 안 — 결과를 주고 같은 연결을 트랜잭션 없이 돌려준다", again.pid === pid && again.fresh, JSON.stringify([pid, again]));
  const broken = await settle(queryWithinBudget("SELECT 1/0", [], 1000));
  const kept = (await itemsPool.query(PID)).rows[0].pid;
  chk("B5 SQL 오류 — 그 오류를 던지고 연결은 돌려준다", broken.e?.code === "22012" && kept === pid, JSON.stringify([broken.e?.code, pid, kept]));

  const late = await settle(queryWithinBudget("SELECT pg_sleep($1)", [10], 300));
  const next = (await itemsPool.query(PID)).rows[0].pid;
  chk("B4 상한에 걸리면 취소로 던진다", late.e?.code === "57014" && /user request/.test(late.e.message), `${late.e?.code} ${late.e?.message}`);
  chk("B4 신호를 보낸 연결은 풀에 남지 않는다", next !== pid, JSON.stringify([pid, next]));
} finally {
  await itemsPool.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
