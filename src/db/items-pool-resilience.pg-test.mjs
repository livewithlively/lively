// items 풀 복원력 — 실 Postgres(C1~C4). 스키마가 없어도 된다(SELECT·pg_sleep·pg_terminate_backend 만 쓴다).
//  실행: npm run build && ITEMS_DATABASE_URL=postgres://... node src/db/items-pool-resilience.pg-test.mjs
//  풀은 이 파일 안의 TCP 중계를 거쳐 DB 에 붙는다 — 중계가 전달을 멈추면(소켓은 열어 둔 채) «반쯤 끊긴 TCP» 가 된다.
//  상한은 짧게 준다: 문장 500ms, 응답 1000ms 요청 → 사양 A3 에 따라 응답 상한 15500ms.
import net from "node:net";
import pg from "pg";

const REAL = process.env.ITEMS_DATABASE_URL;
if (!REAL) { console.error("ITEMS_DATABASE_URL 이 필요하다"); process.exit(1); }
const real = new URL(REAL);

// ── 중계 ────────────────────────────────────────────────────────────────────
const pairs = [];
const relay = net.createServer((down) => {
  const up = net.connect(Number(real.port || 5432), real.hostname);
  const pair = { down, up, frozen: false };
  pairs.push(pair);
  down.on("data", (b) => { if (!pair.frozen) up.write(b); });
  up.on("data", (b) => { if (!pair.frozen) down.write(b); });
  down.on("end", () => { if (!pair.frozen) up.end(); });
  up.on("end", () => { if (!pair.frozen) down.end(); });
  down.on("error", () => up.destroy());
  up.on("error", () => down.destroy());
  down.on("close", () => { if (!pair.frozen) up.destroy(); });
  up.on("close", () => { if (!pair.frozen) down.destroy(); });
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
const relayUrl = new URL(REAL);
relayUrl.hostname = "127.0.0.1";
relayUrl.port = String(relay.address().port);

process.env.ITEMS_DATABASE_URL = relayUrl.toString();
process.env.LIVELY_DB_STATEMENT_TIMEOUT_MS = "500";
process.env.LIVELY_DB_QUERY_TIMEOUT_MS = "1000";

const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool, withTx, QUERY_TIMEOUT_MS, STATEMENT_TIMEOUT_MS } = await import(`${DIST}/db/client.js`);

const admin = new pg.Client({ connectionString: REAL });
await admin.connect();

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (e) => (e instanceof Error ? `${e.message} [${e.code ?? ""}]` : String(e));
async function waitFor(pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(20); }
  return pred();
}
const counts = () => ({ total: itemsPool.totalCount, idle: itemsPool.idleCount });
// 처리되지 않은 오류로 프로세스가 죽는 것도 이름 붙은 실패로 남긴다(사양: 끊겨도 프로세스가 죽지 않는다).
process.on("uncaughtException", (e) => bad("프로세스를 죽일 처리되지 않은 오류", msg(e)));

try {
  chk("전제 — 상수가 env 를 따른다(문장 500 · 응답 15500)", STATEMENT_TIMEOUT_MS === 500 && QUERY_TIMEOUT_MS === 15_500,
    `STATEMENT=${STATEMENT_TIMEOUT_MS} QUERY=${QUERY_TIMEOUT_MS}`);

  // ── C1 ── 유휴 연결이 서버에서 끊겨도 프로세스가 살고 다음 쿼리가 된다
  {
    const pid = (await itemsPool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const idleBefore = itemsPool.idleCount;
    await admin.query("SELECT pg_terminate_backend($1)", [pid]);
    const dropped = await waitFor(() => itemsPool.idleCount < idleBefore, 3000);
    chk("C1 전제 — 끊긴 유휴 연결이 풀에서 빠진다", dropped, JSON.stringify(counts()));
    let r = null, err = null;
    try { r = await itemsPool.query("SELECT 1 AS one, pg_backend_pid() AS pid"); } catch (e) { err = e; }
    chk("C1 유휴 연결이 서버에서 끊겨도 프로세스가 살고 다음 쿼리가 된다", r?.rows[0]?.one === 1 && r.rows[0].pid !== pid,
      err ? msg(err) : JSON.stringify(r?.rows));
  }

  // ── C2 ── 문장 상한을 넘는 쿼리는 57014 로 끝나고 풀은 계속 쓰인다
  {
    const t0 = Date.now();
    let err = null;
    try { await itemsPool.query("SELECT pg_sleep(5)"); } catch (e) { err = e; }
    const took = Date.now() - t0;
    chk("C2 문장 상한을 넘는 쿼리는 57014 로 끝난다", err?.code === "57014" && took < 4000, `${err ? msg(err) : "오류 없음"} · ${took}ms`);
    let r = null, err2 = null;
    try { r = await itemsPool.query("SELECT 2 AS two"); } catch (e) { err2 = e; }
    chk("C2 그 뒤에도 풀이 정상으로 쓰인다", r?.rows[0]?.two === 2, err2 ? msg(err2) : "");
  }

  // ── C3 ── 반쯤 끊긴 TCP: 응답 상한 근처에서 Query read timeout, release() 해도 풀로 안 돌아간다
  {
    // 이미 있는 유휴 연결을 전부 빌려 두어 다음 connect() 가 새 중계 연결을 만들게 한다(그 연결만 얼린다).
    const held = [];
    while (itemsPool.idleCount > 0) held.push(await itemsPool.connect());
    const pairsBefore = pairs.length;
    const client = await itemsPool.connect();
    await client.query("SELECT 1");
    const target = pairs.length === pairsBefore + 1 ? pairs[pairs.length - 1] : null;
    chk("C3 전제 — 새 연결이 중계로 하나 생겼다", target !== null, `pairs ${pairsBefore} → ${pairs.length}`);
    for (const h of held) h.release();
    await sleep(50);
    if (target) target.frozen = true;

    const t0 = Date.now();
    let err = null;
    try { await client.query("SELECT 3"); } catch (e) { err = e; }
    const took = Date.now() - t0;
    chk("C3 반쯤 끊긴 TCP 에서 쿼리가 응답 상한 근처에서 Query read timeout 으로 실패한다",
      /Query read timeout/.test(err?.message ?? "") && took >= 14_000 && took < 25_000, `${err ? msg(err) : "오류 없음"} · ${took}ms`);

    // 반납 직전에 잰다 — 기다리는 동안 다른 유휴 연결은 유휴 만료로 빠질 수 있다.
    const at = counts();
    client.release();
    await sleep(50);
    const now = counts();
    chk("C3 인자 없이 release() 해도 그 연결은 풀의 유휴로 돌아가지 않는다",
      now.idle === at.idle && now.total === at.total - 1, `반납 전 ${JSON.stringify(at)} → 반납 후 ${JSON.stringify(now)}`);

    let r = null, err2 = null;
    const c2 = await itemsPool.connect().catch((e) => { err2 = e; return null; });
    if (c2) {
      try { r = await c2.query("SELECT 4 AS four"); } catch (e) { err2 = e; } finally { c2.release(); }
    }
    chk("C3 그 뒤 새 연결로는 정상 쿼리가 된다", r?.rows[0]?.four === 4, err2 ? msg(err2) : "");
    if (target) { target.down.destroy(); target.up.destroy(); }
  }

  // ── C4 ── withTx 도중 서버가 연결을 끊으면 오류로 끝나고, 풀은 그 연결을 버리고 다음 withTx 가 된다
  {
    let killed = null, inside = null, err = null;
    try {
      await withTx(async (c) => {
        killed = (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        inside = counts();
        await admin.query("SELECT pg_terminate_backend($1)", [killed]);
        await sleep(100);
        await c.query("SELECT 5");
      });
    } catch (e) { err = e; }
    chk("C4 withTx 도중 서버가 연결을 끊으면 오류로 끝난다", err !== null, "오류 없이 끝났다");
    await sleep(50);
    const now = counts();
    chk("C4 풀은 그 연결을 버린다", inside !== null && now.total === inside.total - 1 && now.idle === inside.idle,
      `withTx 안 ${JSON.stringify(inside)} → 뒤 ${JSON.stringify(now)} · ${err ? msg(err) : ""}`);
    let pid2 = null, err2 = null;
    try { pid2 = await withTx(async (c) => (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid); } catch (e) { err2 = e; }
    chk("C4 다음 withTx 가 성공한다(다른 연결로)", pid2 !== null && pid2 !== killed, err2 ? msg(err2) : `pid ${pid2} vs ${killed}`);
  }
} catch (e) {
  bad("예상 못 한 예외", e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  for (const p of pairs) { p.down.destroy(); p.up.destroy(); }
  await Promise.race([itemsPool.end().catch(() => {}), sleep(2000)]);
  await admin.end().catch(() => {});
  await new Promise((r) => relay.close(() => r()));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
