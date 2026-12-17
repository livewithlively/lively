// latestQuery PG 통합 테스트 — 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=… node src/v6/latest-query.pg-test.mjs
//
//   L1 같은 열쇠: 새 차례가 앞 차례의 문장을 끊는다 — 앞 차례는 409 로 곧바로 끝나고 새 차례는 결과를 낸다
//   L2 끊긴 연결은 풀로 돌아가지 않는다(늦게 닿은 취소 신호가 다음 차례 문장을 끊지 않게) — 그 백엔드가 사라진다
//   L3 다른 열쇠끼리는 서로 끊지 않는다
//   L4 남이 끊은 문장(이 장치가 보낸 취소가 아님)은 409 로 바꾸지 않고 원래 오류를 낸다
//   L5 문장 전에 추월당한 차례는 연결을 꺼내지 않고 409 — 준비 단계에서 온 새 차례도 놓치지 않는다
//   L6 공유 풀이 가득 차도 취소는 닿는다 — 취소가 공유 풀 슬롯을 기다리지 않는다
//   L7 워크스페이스가 다르면 같은 열쇠라도 끊지 않는다 — 한 프로세스가 워크스페이스 여럿을 받는 배포(등록부 · 매니지드)에서 구성원 id 는
//      워크스페이스를 가르지 못한다. 같은 워크스페이스면 바인딩 모드에서도 여전히 끊고, 끊긴 연결을 버린다
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool, itemsPoolConfig, installTenantResolver, clearTenantResolver } = await import(`${DIST}/db/client.js`);
const { currentTenant, withTenant } = await import(`${DIST}/org/tenant-context.js`);
const { latestQuery } = await import(`${DIST}/v6/latest-query.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));
const KEY = "latest-query-test:" + Math.floor(Math.random() * 1e6);
const pidOf = async (marker) => {
  for (let i = 0; i < 50; i++) {
    const r = await itemsPool.query("SELECT pid FROM pg_stat_activity WHERE query LIKE $1 AND pid <> pg_backend_pid()", [`%${marker}%`]);
    if (r.rows[0]) return r.rows[0].pid;
    await wait(50);
  }
  return 0;
};
const alive = async (pid) => (await itemsPool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1", [pid])).rows[0].n;

try {
  // L1 · L2
  {
    const t0 = Date.now();
    const first = settle(latestQuery(KEY)("SELECT pg_sleep(10) /* l1-slow */", []));
    const slowPid = await pidOf("l1-slow");
    const second = await settle(latestQuery(KEY)("SELECT 'second' AS v", []));
    const a = await first;
    chk("L1 새 차례는 결과를 낸다", second.v?.[0]?.v === "second", String(second.e?.message));
    chk("L1 앞 차례는 409 로 끝난다", a.e?.status === 409, `got ${a.e?.status} ${a.e?.message}`);
    chk("L1 앞 문장은 10초를 기다리지 않는다", Date.now() - t0 < 5000, `${Date.now() - t0}ms`);
    await wait(300);
    chk("L2 끊긴 연결은 버려진다", slowPid > 0 && (await alive(slowPid)) === 0, `pid=${slowPid}`);
  }

  // L3
  {
    const other = settle(latestQuery(KEY + ":a")("SELECT pg_sleep(0.5), 'a' AS v", []));
    await wait(100);
    const b = await settle(latestQuery(KEY + ":b")("SELECT 'b' AS v", []));
    const oa = await other;
    chk("L3 다른 열쇠는 끊지 않는다", oa.v?.[0]?.v === "a" && b.v?.[0]?.v === "b", JSON.stringify({ oa: oa.e?.message, b: b.e?.message }));
  }

  // L4
  {
    const own = settle(latestQuery(KEY)("SELECT pg_sleep(5) /* l4-slow */", []));
    const pid = await pidOf("l4-slow");
    await itemsPool.query("SELECT pg_cancel_backend($1)", [pid]);
    const r = await own;
    chk("L4 남이 끊은 문장은 원래 오류", r.e?.code === "57014" && r.e?.status === undefined, `${r.e?.status} ${r.e?.code} ${r.e?.message}`);
  }

  // L5
  {
    const stale = latestQuery(KEY);
    const fresh = latestQuery(KEY);
    const t0 = Date.now();
    const s = await settle(stale("SELECT pg_sleep(3) /* l5-stale */", []));
    chk("L5 추월당한 차례는 문장을 돌리지 않고 409", s.e?.status === 409 && Date.now() - t0 < 1000, `${s.e?.status} ${Date.now() - t0}ms`);
    const f = await settle(fresh("SELECT 1 AS v", []));
    chk("L5 새 차례는 그대로 돈다", f.v?.[0]?.v === 1, String(f.e?.message));
  }

  // L6
  {
    const max = itemsPoolConfig().max;
    const t0 = Date.now();
    const running = settle(latestQuery(KEY)("SELECT pg_sleep(10) /* l6-slow */", []));
    await pidOf("l6-slow");
    const held = [];
    try {
      for (let i = 0; i < max - 1; i++) held.push(await itemsPool.connect());
      const next = latestQuery(KEY);
      const r = await running;
      chk("L6 풀이 가득 차도 앞 문장은 곧 끊긴다", r.e?.status === 409 && Date.now() - t0 < 5000, `${r.e?.status} ${Date.now() - t0}ms`);
      const n = await settle(next("SELECT 'next' AS v", []));
      chk("L6 끊긴 자리로 새 차례가 돈다", n.v?.[0]?.v === "next", String(n.e?.message));
    } finally {
      for (const c of held) c.release();
    }
  }

  // L7 — 요청별 바인딩(매니지드 공유 게이트웨이, db/tenant-binding-boot.ts 의 request 모드)과 같은 리졸버로 돈다
  {
    installTenantResolver(() => currentTenant()?.id ?? null);
    try {
      const A = { id: "11111111-1111-4111-8111-111111111111", slug: "l7-a" };
      const B = { id: "22222222-2222-4222-8222-222222222222", slug: "l7-b" };
      const inA = settle(withTenant(A, () => latestQuery(KEY)("SELECT pg_sleep(2), 'a' AS v /* l7-ws-a */", [])));
      await pidOf("l7-ws-a");
      const inB = await settle(withTenant(B, () => latestQuery(KEY)("SELECT 'b' AS v", [])));
      const ra = await inA;
      chk("L7 다른 워크스페이스의 같은 열쇠는 끊지 않는다", ra.v?.[0]?.v === "a" && inB.v?.[0]?.v === "b",
        JSON.stringify({ a: ra.e ? `${ra.e.status ?? ""} ${ra.e.message}` : ra.v?.[0]?.v, b: inB.e?.message }));

      const t0 = Date.now();
      const a1 = settle(withTenant(A, () => latestQuery(KEY)("SELECT pg_sleep(10) /* l7-same-ws */", [])));
      const a1Pid = await pidOf("l7-same-ws");
      const a2 = await settle(withTenant(A, () => latestQuery(KEY)("SELECT 'a2' AS v", [])));
      const r1 = await a1;
      chk("L7 같은 워크스페이스는 여전히 끊는다", r1.e?.status === 409 && a2.v?.[0]?.v === "a2" && Date.now() - t0 < 8000,
        `${r1.e?.status} ${a2.e?.message} ${Date.now() - t0}ms`);
      await wait(300);
      chk("L7 바인딩 모드에서도 끊긴 연결은 버려진다", a1Pid > 0 && (await alive(a1Pid)) === 0, `pid=${a1Pid}`);
    } finally {
      clearTenantResolver();
    }
  }
} finally {
  await itemsPool.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
