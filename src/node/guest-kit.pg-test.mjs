// 게스트의 구성원 토큰 PG 통합 시험 (#6707) — 누구에게 주고 언제 거두는지를 실제 라우트와 행으로 본다.
//    npm run build && ITEMS_DATABASE_URL=… node src/node/guest-kit.pg-test.mjs
import express from "express";
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`);
const store = await import(`${DIST}/node/store.js`);
const { verifyDbToken } = await import(`${DIST}/org/store.js`);
const { registerNodeRoutes } = await import(`${DIST}/node/routes.js`);

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why ?? ""}`); } };
const ME = "__guestkit_pg__", OTHER = "__guestkit_pg2__", PLAIN = "guestkit-plain-pg", DEVICE = "0123456789abcdef";
const cleanup = async () => {
  await itemsPool.query(`DELETE FROM org_node WHERE owner_member = ANY($1)`, [[ME, OTHER]]).catch(() => {});
  await itemsPool.query(`DELETE FROM auth_token WHERE member_id = ANY($1)`, [[ME, OTHER]]).catch(() => {});
};
let server;
try {
  await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
  await cleanup();
  for (const [id, scopes] of [[ME, ["items"]], [OTHER, []]])
    await itemsPool.query(`INSERT INTO org_member(id, kind, display_name, state, scopes) VALUES($1,'human','pg','active',$2::jsonb) ON CONFLICT DO NOTHING`, [id, JSON.stringify(scopes)]);
  const app = express(); app.use(express.json());
  registerNodeRoutes(app, { verifyAccessToken: async (token) => ({ token, clientId: "pg", scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 600, extra: { userId: token, scopes: [] } }) });
  app.use((e, _req, res, _next) => res.status(e.status ?? 500).json({ error: String(e.message) }));
  server = await new Promise((ok) => { const s = app.listen(0, "127.0.0.1", () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, token, body) => { const r = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body && JSON.stringify(body) }); const b = Buffer.from(await r.arrayBuffer()); let json = null; try { json = JSON.parse(b.toString()); } catch { /* 묶음 */ } return { status: r.status, json, bytes: b }; };
  const enroll = () => call("POST", "/api/ui/nodes/guest", ME, { device: DEVICE, os: "win32", name: "pg" });
  const alive = async (t) => !!(await verifyDbToken(t).catch(() => null));

  const g = (await enroll()).json;
  const a = await call("POST", "/node/guest-kit", g.token);
  chk("K1 게스트의 노드 토큰으로 그 사람의 토큰을 받는다", a.status === 200 && await alive(a.json.token), JSON.stringify(a.json));
  const who = await verifyDbToken(a.json.token);
  await itemsPool.query(`UPDATE org_member SET scopes='["items","admin"]'::jsonb WHERE id=$1`, [ME]);
  const later = await verifyDbToken(a.json.token);
  chk("K1 그 토큰은 그 사람의 것이고, 발급한 때가 아니라 지금의 권한을 따른다", who.userId === ME && !who.scopes.includes("admin") && later.scopes.includes("admin"), JSON.stringify([who, later]));
  chk("K1 그 토큰으로 온 요청은 어느 격리 실행의 것인지 안다", who.guestNode === g.node && (await verifyDbToken(g.token))?.guestNode === undefined, JSON.stringify(who));
  const kit = await call("GET", "/node/guest-kit", g.token);
  chk("K1 묶음은 gzip 이다", kit.status === 200 && kit.bytes[0] === 0x1f && kit.bytes[1] === 0x8b, `${kit.status} ${kit.bytes.length}`);
  chk("K2 그 토큰으로는 다시 토큰을 받지 못한다", (await call("POST", "/node/guest-kit", a.json.token)).status === 403);
  chk("K2 토큰이 없으면 받지 못한다", (await call("POST", "/node/guest-kit")).status === 403 && (await call("GET", "/node/guest-kit")).status === 403);
  const plain = await store.createNode({ id: PLAIN, owner: ME });
  chk("K3 보통 노드에는 주지 않는다", (await call("POST", "/node/guest-kit", plain.token)).status === 403 && (await call("GET", "/node/guest-kit", plain.token)).status === 403);
  const b = await call("POST", "/node/guest-kit", g.token);
  chk("K4 다시 받으면 앞의 것은 거둔다", await alive(b.json.token) && !(await alive(a.json.token)));
  chk("K5 남은 이 컴퓨터를 끊지 못한다", (await call("POST", `/api/ui/nodes/${g.node}/enable`, OTHER, { enabled: false })).status === 403 && await alive(b.json.token));
  await call("POST", `/api/ui/nodes/${g.node}/enable`, ME, { enabled: false });
  chk("K5 연결을 끊으면 세션 토큰도 죽고, 새로 받지도 못한다", !(await alive(b.json.token)) && (await call("POST", "/node/guest-kit", g.token)).status === 403);
  await call("POST", `/api/ui/nodes/${g.node}/enable`, ME, { enabled: true });
  const again = (await enroll()).json, c = await call("POST", "/node/guest-kit", again.token);
  chk("K6 다시 허용하면 새 토큰을 받는다", c.status === 200 && await alive(c.json.token), JSON.stringify(c.json));
  chk("K7 컴퓨터를 지우면 세션 토큰도 죽는다", (await call("DELETE", `/api/ui/nodes/${g.node}`, ME)).status === 200 && !(await alive(c.json.token)));
} catch (e) {
  fail++; console.error(`FAIL 예외 — ${e && e.stack || e}`);
} finally {
  server?.close(); await cleanup();
  await itemsPool.query(`DELETE FROM org_member WHERE id = ANY($1)`, [[ME, OTHER]]).catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`guest-kit.pg-test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
