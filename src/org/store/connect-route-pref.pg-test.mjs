// 외부 앱 연결 길 설정(#5999 결정 6) PG 통합 테스트 — **실제 Postgres 필요**.
//    npm run build && ITEMS_DATABASE_URL=… node src/org/store/connect-route-pref.pg-test.mjs
//
// 사양: 워크스페이스가 앱마다 구성원 토큰 길(app | token)을 정해 둔다. 정하지 않은 앱은 없다(자동). 한 앱을 바꿔도 다른 앱은 그대로다.
//  P1 처음엔 비어 있다 · 정하면 읽힌다 · 같은 값으로 다시 정하면 «바뀌지 않음»
//  P2 다른 앱을 정해도 앞의 앱이 남는다 · null 로 풀면 그 앱만 빠진다
//  P3 저장된 값이 이상해도(모르는 길 · 모양이 다름) 정하지 않은 것으로 읽는다 — 길 판정이 깨지지 않는다
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { connectRoutePrefs, setConnectRoutePref, normalizeRoutePrefs } = await import(`${DIST}/org/store/connect-route-pref.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why || ""}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const saved = (await itemsPool.query(`SELECT connect_route_pref FROM org_runtime_config WHERE id=1`)).rows[0]?.connect_route_pref ?? {};

try {
  await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES(1) ON CONFLICT DO NOTHING`);
  await itemsPool.query(`UPDATE org_runtime_config SET connect_route_pref='{}'::jsonb WHERE id=1`);
  const p0 = await connectRoutePrefs();
  const c1 = await setConnectRoutePref("GitHub ", "token", { actor: "pgtest" });
  const c1b = await setConnectRoutePref("github", "token", { actor: "pgtest" });
  chk("P1 처음엔 비어 있다 · 정하면 읽힌다(앱 키는 소문자로) · 같은 값은 «바뀌지 않음»",
    eq(p0, {}) && c1 === true && c1b === false && eq(await connectRoutePrefs(), { github: "token" }), JSON.stringify({ p0, c1, c1b }));

  await setConnectRoutePref("notion", "app", { actor: "pgtest" });
  const both = await connectRoutePrefs();
  const c2 = await setConnectRoutePref("github", null, { actor: "pgtest" });
  chk("P2 다른 앱을 정해도 앞의 앱이 남는다 · null 로 풀면 그 앱만 빠진다",
    eq(both, { github: "token", notion: "app" }) && c2 === true && eq(await connectRoutePrefs(), { notion: "app" }), JSON.stringify({ both }));

  await itemsPool.query(`UPDATE org_runtime_config SET connect_route_pref=$1::jsonb WHERE id=1`, [JSON.stringify({ github: "mcp", slack: 3, linear: "app" })]);
  chk("P3 모르는 길 · 모양이 다른 값은 버리고 읽는다",
    eq(await connectRoutePrefs(), { linear: "app" }) && eq(normalizeRoutePrefs(["app"]), {}) && eq(normalizeRoutePrefs(null), {}) && eq(normalizeRoutePrefs("app"), {}));
} catch (e) {
  fail++; console.error("FAIL 예외 —", e?.stack ?? String(e));
} finally {
  await itemsPool.query(`UPDATE org_runtime_config SET connect_route_pref=$1::jsonb WHERE id=1`, [JSON.stringify(saved)]).catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
