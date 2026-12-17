// OAuth 갱신 칸 잠금 PG 통합 시험 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node src/org/credentials/oauth-refresh-lock.pg-test.mjs
//  (금고 암호화 키가 없으면 이 시험이 시험용 키를 쓴다.)
//
// 왜 이 계층인가: 잠금은 Postgres advisory lock 이고, 막으려는 틈은 프로세스 둘(blue-green 두 색)이 같은 만료 묶음을 같은 순간
//  갱신하는 것이다. 유닛(oauth-refresh-lock.test)은 판정 표만 본다. 여기서는 갱신 토큰을 회전시키고 재사용을 탐지하는 토큰
//  발급처 고정물을 띄우고, 자식 프로세스 둘이 실제 금고·잠금·저장을 거쳐 갱신하게 한다.
//
//  R1 두 프로세스가 같은 만료 묶음을 동시에 갱신해도 토큰 교환은 한 번이고 두 쪽 모두 새 토큰을 쓴다
//  R2 칸 잠금을 시한 안에 못 얻으면 금고를 다시 읽어 ① 이미 회전된 칸이면 옛 갱신 토큰을 보내지 않고 ② 여전히 옛 칸이면 한 번 갱신한다
//  R3 서로 다른 칸의 동시 갱신이 풀 크기보다 많아도 잠금이 풀 연결을 다 쥐지 않아 전부 저장되고 수초 안에 끝난다
//  R4 매니지드 게이트웨이(요청 문맥)가 갱신 중인 칸을 같은 워크스페이스의 수집 자식(문맥 없는 고정 바인딩)은 기다렸다가 저장된 새 토큰을 쓴다
if (!process.env.CONNECTOR_SECRET_KEY?.trim()) process.env.CONNECTOR_SECRET_KEY = "a11c".repeat(16);
delete process.env.LIVELY_TENANT_HEADER_SECRET;

import pg from "pg";
import http from "node:http";
import { spawn } from "node:child_process";

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const J = JSON.stringify;
const KIND = "pgtest_rotating_oauth";
const OWNER_PREFIX = "member:pgtest-rlock-";
const { itemsPool, clearTenantResolver } = await import(`${D}/db/client.js`);
const { installTenantBinding } = await import(`${D}/db/tenant-binding-boot.js`);
const { withTenant } = await import(`${D}/org/tenant-context.js`);
const { setMemberSecret, getMemberSecret } = await import(`${D}/org/credentials/member-secret-store.js`);
const { resolveProxyBearer } = await import(`${D}/org/credentials/oauth-proxy-auth.js`);
const { slotLockKey } = await import(`${D}/org/credentials/oauth-refresh-lock.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const errOf = async (p) => { try { await p; return null; } catch (e) { return e; } };
const cleanup = () => itemsPool.query("DELETE FROM member_secret WHERE kind=$1 AND owner LIKE $2", [KIND, `${OWNER_PREFIX}%`]);
const owner = (s) => `${OWNER_PREFIX}${s}`;
const put = (who, tokens, expiresAt) => setMemberSecret(owner(who), KIND, "", { secret: J({ ...tokens, token_type: "Bearer" }), meta: { expires_at: expiresAt } }, "pgt");
const stored = async (who) => JSON.parse((await getMemberSecret(owner(who), KIND, ""))?.secret ?? "{}");

// 토큰 발급처 고정물: 갱신 토큰을 매번 회전시키고, 이미 쓴 갱신 토큰이 다시 오면 invalid_grant 로 거절한다.
const usedRefresh = new Set();
let exchanges = 0;
const issuer = http.createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const json = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(J(o)); };
  if (req.url !== "/token" || req.method !== "POST") return void res.writeHead(404).end();
  const f = new URLSearchParams(raw);
  if (f.get("grant_type") !== "refresh_token" || f.get("client_id") !== "cid") return json(400, { error: "invalid_request" });
  exchanges++;
  const rt = f.get("refresh_token");
  if (usedRefresh.has(rt)) return json(400, { error: "invalid_grant", error_description: "refresh token reuse; grant revoked" });
  usedRefresh.add(rt);
  await new Promise((ok) => setTimeout(ok, 50)); // 동시 호출이 겹치게
  return json(200, { access_token: `${rt}-at`, refresh_token: `${rt}-n`, token_type: "Bearer", expires_in: 3600 });
});
await new Promise((ok) => issuer.listen(0, "127.0.0.1", ok));
const TOKEN_URL = `http://127.0.0.1:${issuer.address().port}/token`;
// 갱신 경로의 바깥 의존(발급처·클라이언트·HTTP)만 고정물로 돌리고, 금고 읽기·저장과 잠금은 실제 경로를 쓴다.
const depsSrc = `({
  tokenUrlOf: () => ${J(TOKEN_URL)},
  loadClient: async () => ({ client_id: "cid" }),
  postRefresh: async (url, form) => { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() }); return { status: r.status, ok: r.ok, text: await r.text() }; },
})`;
const deps = (0, eval)(depsSrc);

try {
  await cleanup();

  // R1 — 자식 프로세스 둘이 같은 만료 묶음을 읽은 뒤 한꺼번에 갱신한다. 프로세스 안 묶음(refreshOnce)으로는 못 막는 틈이다.
  await put("a", { access_token: "AT-1", refresh_token: "RT-1" }, 1);
  const childSrc = (who) => `
    const D = ${J(D)};
    const client = await import(D + "/db/client.js");
    const { getMemberSecret } = await import(D + "/org/credentials/member-secret-store.js");
    const { resolveProxyBearer } = await import(D + "/org/credentials/oauth-proxy-auth.js");
    const resolved = await getMemberSecret(${J(owner(who))}, ${J(KIND)}, "");
    process.stdout.write("READY\\n");
    await new Promise((ok) => process.stdin.once("data", ok));
    let out;
    try { out = { bearer: await resolveProxyBearer(resolved, ${J(KIND)}, ${depsSrc}) }; } catch (e) { out = { err: String(e?.message ?? e) }; }
    process.stdout.write("RESULT " + JSON.stringify(out) + "\\n");
    await client.itemsPool.end().catch(() => {});
    process.exit(0);`;
  const runChild = (who = "a", env = process.env) => {
    const cp = spawn(process.execPath, ["--input-type=module", "-e", childSrc(who)], { env, stdio: ["pipe", "pipe", "inherit"] });
    let buf = "";
    const ready = new Promise((ok, no) => { cp.stdout.on("data", (c) => { buf += c; if (buf.includes("READY")) ok(); }); cp.on("exit", (code) => no(new Error(`자식 종료 ${code}: ${buf}`))); });
    const result = new Promise((ok) => cp.on("exit", () => { const m = /RESULT (.+)/.exec(buf); ok(m ? JSON.parse(m[1]) : { err: `결과 없음: ${buf.slice(-400)}` }); }));
    return { cp, ready, result };
  };
  const kids = [runChild(), runChild()];
  await Promise.all(kids.map((c) => c.ready));
  exchanges = 0;
  for (const c of kids) c.cp.stdin.write("go\n");
  const r1 = await Promise.all(kids.map((c) => c.result));
  const after1 = await stored("a");
  chk("R1 두 프로세스의 동시 갱신이 토큰 교환 한 번으로 끝나고 두 쪽 모두 새 토큰을 쓴다",
    exchanges === 1 && r1.every((r) => r.bearer === "RT-1-at") && after1.refresh_token === "RT-1-n",
    `교환 ${exchanges}회 ${J(r1)} ${J(after1)}`);

  // R2 — 다른 연결이 칸 잠금을 쥐고 놓지 않는다.
  const holder = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL }); await holder.connect();
  try {
    await holder.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [slotLockKey({ owner: owner("b"), kind: KIND, scope_key: "" })]);
    const staleB = { owner: owner("b"), kind: KIND, scope_key: "", secret: J({ access_token: "AT-B", refresh_token: "RT-B" }), meta: { expires_at: 1 } };
    usedRefresh.add("RT-B");
    await put("b", { access_token: "AT-B-new", refresh_token: "RT-B-n" }, Math.floor(Date.now() / 1000) + 3600);
    exchanges = 0;
    const t2 = Date.now();
    const b2 = await resolveProxyBearer(staleB, KIND, { ...deps, slotLock: { waitMs: 300 } }).catch((e) => e);
    const waited = Date.now() - t2;
    chk("R2a 잠금 시한 초과 뒤 다시 읽은 칸이 이미 회전돼 있으면 옛 갱신 토큰을 보내지 않고 그 값을 쓴다",
      b2 === "AT-B-new" && exchanges === 0 && waited >= 300, `${b2?.message ?? b2} ${waited}ms 교환 ${exchanges}회`);

    await put("b", { access_token: "AT-B2", refresh_token: "RT-B2" }, 1);
    const staleB2 = await getMemberSecret(owner("b"), KIND, "");
    exchanges = 0;
    const e2b = await errOf(resolveProxyBearer(staleB2, KIND, { ...deps, slotLock: { waitMs: 300 } }));
    const afterB = await stored("b");
    chk("R2b 잠금 시한 초과 뒤 다시 읽은 칸이 여전히 옛 묶음이면 그때 한 번 갱신한다",
      !e2b && exchanges === 1 && afterB.refresh_token === "RT-B2-n", `${e2b?.message ?? ""} 교환 ${exchanges}회 ${J(afterB)}`);
  } finally { await holder.end().catch(() => {}); }

  // R4 — 매니지드 게이트웨이는 요청 문맥으로, 같은 워크스페이스의 수집 자식은 문맥 없이 고정 바인딩(connectorChildEnv)으로 같은 칸을
  //  갱신한다. 게이트웨이가 잠금을 쥐고 갱신을 보낸 사이 자식이 다른 키로 잠금을 얻으면 아직 저장 전인 옛 칸을 읽어 이미 쓴 갱신 토큰을 다시 보낸다.
  const T4 = "11111111-2222-4333-8444-555555555555";
  await put("g", { access_token: "AT-G", refresh_token: "RT-G" }, 1);
  installTenantBinding({ LIVELY_TENANT_BINDING: "rls" });   // 게이트웨이(request)가 워크스페이스 T4 의 요청에서 짓는 키
  const gatewayKey = withTenant({ id: T4, slug: "w" }, () => slotLockKey({ owner: owner("g"), kind: KIND, scope_key: "" }));
  clearTenantResolver();
  const gw = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL }); await gw.connect();
  try {
    await gw.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [gatewayKey]);
    usedRefresh.add("RT-G"); // 게이트웨이가 RT-G 로 갱신을 보냈다
    const kid = runChild("g", { ...process.env, LIVELY_TENANT_BINDING: "rls", LIVELY_TENANT_ID: T4 });
    await kid.ready;
    exchanges = 0;
    kid.cp.stdin.write("go\n");
    await new Promise((ok) => setTimeout(ok, 500)); // 자식이 잠금 앞에 선 동안 게이트웨이는 아직 저장 전이다
    await put("g", { access_token: "AT-G-new", refresh_token: "RT-G-n" }, Math.floor(Date.now() / 1000) + 3600);
    await gw.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [gatewayKey]);
    const r4 = await kid.result;
    chk("R4 게이트웨이(요청 문맥)가 갱신 중인 칸을 같은 워크스페이스의 수집 자식(고정 바인딩)은 기다렸다가 저장된 새 토큰을 쓴다",
      r4.bearer === "AT-G-new" && exchanges === 0, `교환 ${exchanges}회 ${J(r4)}`);
  } finally { await gw.end().catch(() => {}); }

  // R3 — 칸 잠금은 풀 연결을 쥔 채 갱신 HTTP 를 기다린다. 서로 다른 칸 갱신이 풀 크기 이상 겹치면 잠금 보유자가 풀을 다 쥐고,
  //  그 안의 금고 읽기·저장이 풀을 기다려 멈춘다(회전된 갱신 토큰이 저장되지 않아 다음 갱신이 재사용 탐지에 걸린다).
  const N = 24;
  const stale3 = [];
  for (let i = 0; i < N; i++) {
    await put(`p${i}`, { access_token: `AT3-${i}`, refresh_token: `RT3-${i}` }, 1);
    stale3.push({ owner: owner(`p${i}`), kind: KIND, scope_key: "", secret: J({ access_token: `AT3-${i}`, refresh_token: `RT3-${i}` }), meta: { expires_at: 1 } });
  }
  const slowDeps = {
    ...deps,
    postRefresh: async (_u, form) => {
      await new Promise((ok) => setTimeout(ok, 500));
      const rt = form.get("refresh_token");
      return { status: 200, ok: true, text: J({ access_token: `${rt}-a`, refresh_token: `${rt}-n`, expires_in: 3600 }) };
    },
  };
  const t3 = Date.now();
  const out3 = await Promise.race([
    Promise.all(stale3.map((r) => resolveProxyBearer(r, KIND, slowDeps).catch((e) => `ERR ${e.message}`))),
    new Promise((ok) => setTimeout(() => ok(null), 30_000)),
  ]);
  const took = Date.now() - t3;
  let saved = 0;
  for (let i = 0; i < N; i++) if ((await stored(`p${i}`)).refresh_token === `RT3-${i}-n`) saved++;
  chk("R3 풀 크기보다 많은 칸의 동시 갱신이 전부 저장되고 수초 안에 끝난다",
    !!out3 && out3.every((b, i) => b === `RT3-${i}-a`) && saved === N && took < 15_000,
    `${took}ms 저장 ${saved}/${N} ${out3 ? J(out3.filter((b) => b.startsWith("ERR")).slice(0, 2)) : "30초 안에 끝나지 않음"}`);
} catch (e) {
  fail++; console.error("FAIL 예외 —", e?.stack ?? String(e));
} finally {
  await new Promise((ok) => issuer.close(() => ok()));
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
