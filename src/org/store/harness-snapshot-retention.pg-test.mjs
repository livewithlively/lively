// 하네스 관측 스냅샷 보관 규칙 PG 통합 테스트 — 실제 Postgres 필요(기본 npm test 체인 밖).
//  로컬: npm run build && ITEMS_DATABASE_URL=… node src/org/store/harness-snapshot-retention.pg-test.mjs
//
// 사양(보고를 저장할 때 — org_member.harness_snapshot 의 컴퓨터별 관측):
//  · 마지막 관측(at)이 30일을 넘은 컴퓨터 키는 지운다.
//  · 남은 것 중 최근 관측 순으로 50대까지만 둔다(지금 보고한 컴퓨터 포함).
//  · 지금 보고한 컴퓨터는 늘 남긴다(그 관측이 오래됐다고 적혀 와도).
//  · 다른 계정의 관측은 건드리지 않는다.
//  · 관측 시각을 알 수 없는 키(at 없음 · 모양이 다름 · 옛 단일 형태의 잔재)는 지우고, 그 때문에 보고가 실패하지 않는다.
//  · 같은 계정의 보고가 동시에 와도 서로 지운 키를 되살리거나 남의 새 관측을 지우지 않는다.
//  목적은 세션마다 다시 쓰는 칸의 크기다 — 컴퓨터 721대 × 자산 60개 꼴에서 저장 크기가 크게 줄어야 한다.
//  엣지 표: K1 30일 경계(보고 경로 그대로) · K2 51대째 · K2b 있던 컴퓨터의 다시 보고 · K3 보고한 컴퓨터는 늘 남김 · K4 다른 계정 ·
//   K5 시각 모를 키 · K6 크기 · K7 잠금 대기 중 다른 쓰기(되살림·잃음 없음) · K8 동시 보고 30건.
import { randomBytes } from "node:crypto";
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { setHarnessSnapshot, getHarnessSnapshots } = await import(`${DIST}/org/store/members.js`);
const { meSelfCapabilities } = await import(`${DIST}/capabilities/delivery/me-self.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const eq = (n, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(n) : bad(n, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const P = "hsnap-pg-";
const A = `${P}a`, B = `${P}b`;
const DAY = 86_400_000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const snap = (at, assets = [{ id: "s1", kind: "skill", managed: true }]) => ({ at, host: "h", harness: "claude", default_mode: "normal", assets });
const stored = async (id) => (await itemsPool.query(`SELECT harness_snapshot AS s FROM org_member WHERE id=$1`, [id])).rows[0]?.s ?? null;
const keysOf = async (id) => Object.keys((await stored(id)) ?? {}).sort();
const seed = async (id, snapshot) => {
  await itemsPool.query(`DELETE FROM org_member WHERE id=$1`, [id]);
  await itemsPool.query(`INSERT INTO org_member(id, display_name, updated_by, harness_snapshot) VALUES($1, $1, 'pg-test', $2::jsonb)`, [id, JSON.stringify(snapshot)]);
};
const machines = (n, msAgoOf, assets) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${String(i).padStart(3, "0")}`, snap(iso(msAgoOf(i)), assets)]));
const report = (member, machineId) => meSelfCapabilities.find((c) => c.name === "me_harness_report").handler(
  { harness: "claude", host: `${machineId}-host`, machine_id: machineId, assets: [{ id: "s1", kind: "skill", managed: true }] },
  { userId: member, email: "", scopes: [], projects: [] }, { source: "web" });

async function cleanup() { await itemsPool.query(`DELETE FROM org_member WHERE left(id, $2) = $1`, [P, P.length]); }

try {
  await cleanup();

  // K1 — 보고 경로(me_harness_report) 그대로: 31일 지난 컴퓨터는 지우고 29일 된 컴퓨터는 남긴다.
  await seed(A, { "old-31d": snap(iso(31 * DAY)), "fresh-29d": snap(iso(29 * DAY)) });
  await report(A, "mach-now");
  eq("K1 31일 지난 컴퓨터는 지우고 29일 된 컴퓨터 · 보고한 컴퓨터는 남긴다", await keysOf(A), ["fresh-29d", "mach-now"]);
  eq("K1b «내 하네스» 가 읽는 컴퓨터 목록도 같다", Object.keys(await getHarnessSnapshots(A)).sort(), ["fresh-29d", "mach-now"]);

  // K2 — 30일 안의 컴퓨터 50대 + 새 컴퓨터 1대 = 51대 → 가장 오래된 한 대가 빠진다.
  await seed(A, machines(50, (i) => (i + 1) * 3_600_000));   // m000 이 가장 최근 · m049 가 가장 오래됨
  await setHarnessSnapshot(A, "new", snap(iso(0)));
  const k2 = await keysOf(A);
  eq("K2 51대째(가장 오래된 m049)는 빠지고 50대가 남는다", { n: k2.length, oldest: k2.includes("m049"), next: k2.includes("m048"), reported: k2.includes("new") },
    { n: 50, oldest: false, next: true, reported: true });

  // K2b — 이미 있던 컴퓨터(가장 최근 m000 · 가장 오래된 m049)가 다시 보고하면 50대 그대로 · 아무것도 빠지지 않는다.
  //  보고한 컴퓨터의 옛 관측이 «나머지 49대» 의 한 자리를 차지하면 m000 쪽에서 한 대가 빠진다.
  for (const again of ["m000", "m049"]) {
    await seed(A, machines(50, (i) => (i + 1) * 3_600_000));
    await setHarnessSnapshot(A, again, snap(iso(0)));
    eq(`K2b 있던 컴퓨터(${again})의 다시 보고는 다른 컴퓨터를 빼지 않는다`, (await keysOf(A)).length, 50);
  }

  // K3 — 보고한 컴퓨터는 그 관측이 40일 전이라고 적혀 와도 남는다. 다른 컴퓨터는 최근 49대까지.
  await seed(A, machines(60, (i) => (i + 1) * 60_000));
  await setHarnessSnapshot(A, "reporter", snap(iso(40 * DAY)));
  const k3 = await keysOf(A);
  eq("K3 보고한 컴퓨터는 늘 남고 나머지는 최근 49대", { n: k3.length, reporter: k3.includes("reporter"), last: k3.includes("m048"), cut: k3.includes("m049") },
    { n: 50, reporter: true, last: true, cut: false });

  // K4 — 다른 계정의 관측은 그대로다(오래된 컴퓨터 · 50대 넘는 컴퓨터가 있어도).
  const bSnap = { ...machines(60, (i) => (i + 1) * 60_000), "old-90d": snap(iso(90 * DAY)) };
  await seed(B, bSnap);
  const bBefore = JSON.stringify(await stored(B));
  await seed(A, { "old-31d": snap(iso(31 * DAY)) });
  await setHarnessSnapshot(A, "mach-now", snap(iso(0)));
  eq("K4 다른 계정의 관측은 바이트 그대로", JSON.stringify(await stored(B)) === bBefore, true);

  // K5 — 관측 시각을 알 수 없는 키는 지우고, 그 때문에 보고가 실패하지 않는다.
  await seed(A, {
    at: iso(DAY), host: "legacy", harness: "claude", assets: [{ id: "s1", kind: "skill", managed: true }],   // 옛 단일 형태의 잔재
    "no-at": { host: "h", assets: [] }, "bad-at": snap("어제쯤"), "num-at": { ...snap(iso(0)), at: 12345 },
    "not-object": "x", "no-assets": { at: iso(0), host: "h" }, "ok-1d": snap(iso(DAY)),
  });
  let k5err = null;
  try { await setHarnessSnapshot(A, "mach-now", snap(iso(0))); } catch (e) { k5err = e; }
  eq("K5 시각 모를 키 · 모양이 다른 값은 지우고 보고는 성공한다", { err: k5err ? String(k5err.message) : null, keys: await keysOf(A) },
    { err: null, keys: ["mach-now", "ok-1d"] });

  // K6 — 컴퓨터 721대 × 자산 60개(받은 판 hash 포함) 꼴: 보고 한 번이면 50대로 줄고 저장 크기도 크게 준다.
  const assets60 = () => Array.from({ length: 60 }, (_, j) => ({ id: `org-skill-${j}`, kind: "skill", managed: true, hash: randomBytes(32).toString("hex") }));
  const big = Object.fromEntries(Array.from({ length: 721 }, (_, i) => [`c${String(i).padStart(3, "0")}`, snap(iso((i + 1) * 600_000), assets60())]));
  await seed(A, big);
  const sizeOf = async () => Number((await itemsPool.query(`SELECT pg_column_size(harness_snapshot) AS n FROM org_member WHERE id=$1`, [A])).rows[0].n);
  const before = await sizeOf();
  await setHarnessSnapshot(A, "c000", snap(iso(0), assets60()));
  const after = await sizeOf();
  console.log(`    K6 저장 크기(압축): ${(before / 1e6).toFixed(2)} MB → ${(after / 1e6).toFixed(2)} MB`);
  eq("K6 721대 꼴 → 50대", (await keysOf(A)).length, 50);
  chk("K6 저장 크기가 1/5 아래로 준다", after * 5 < before, `before=${before} after=${after}`);

  // K7 — 다른 쓰기가 행 잠금을 쥔 동안 보고가 기다렸다가, 그 쓰기가 지운 키를 되살리지 않고 더한 키를 잃지 않는다.
  await seed(A, { gone: snap(iso(DAY)), stay: snap(iso(2 * DAY)) });
  const other = await itemsPool.connect();
  let k7 = null;
  try {
    await other.query("BEGIN");
    await other.query(`UPDATE org_member SET harness_snapshot = (harness_snapshot - 'gone') || jsonb_build_object('added', $2::jsonb) WHERE id=$1`,
      [A, JSON.stringify(snap(iso(0)))]);
    const pending = setHarnessSnapshot(A, "reporter", snap(iso(0)));
    let waiting = false;
    for (let t = 0; t < 100 && !waiting; t++) {
      waiting = (await itemsPool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
                                          AND query LIKE 'UPDATE org_member SET harness_snapshot%'`)).rows[0].n > 0;
      if (!waiting) await new Promise((r) => setTimeout(r, 50));
    }
    await other.query("COMMIT");
    await pending;
    k7 = { waited: waiting, keys: await keysOf(A) };
  } finally { other.release(); }
  eq("K7 잠금을 기다린 보고는 남이 지운 키를 되살리지 않고 남이 더한 키를 잃지 않는다", k7, { waited: true, keys: ["added", "reporter", "stay"] });

  // K8 — 같은 계정의 보고 30건이 한꺼번에 와도 30대 모두 남고, 기존 40대 중 최근 20대만 남는다(합 50).
  await seed(A, machines(40, (i) => (i + 1) * 60_000));
  const news = Array.from({ length: 30 }, (_, i) => `n${String(i).padStart(2, "0")}`);
  await Promise.all(news.map((m) => setHarnessSnapshot(A, m, snap(iso(0)))));
  const k8 = await keysOf(A);
  eq("K8 동시 보고 30건 — 새 컴퓨터 전부 · 기존 최근 20대 · 합 50", {
    n: k8.length, allNew: news.every((m) => k8.includes(m)), kept: k8.filter((k) => k.startsWith("m")),
  }, { n: 50, allNew: true, kept: Array.from({ length: 20 }, (_, i) => `m${String(i).padStart(3, "0")}`) });
} finally {
  await cleanup();
  await itemsPool.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
