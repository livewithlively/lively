// 웹 로그인을 «없음»과 «확인하지 못함»으로 가른다. 확인하지 못한 것을 401 로 답하면 화면이 로그인 창으로 넘어간다.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");

const D = new URL("../../dist", import.meta.url).href, ID = "session-check-" + process.pid;
const { itemsPool } = await import(D + "/db/client.js");
const { createSession, sessionCookie, userFromSession } = await import(D + "/auth/sessions.js");
const { sessionOrBearer } = await import(D + "/auth/http-auth.js");
const { InvalidTokenError } = await import("@modelcontextprotocol/sdk/server/auth/errors.js");

const verifier = { verifyAccessToken: async (token) => {
  if (token !== "good") throw new InvalidTokenError("unknown token");
  return { token, clientId: "bot", scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 60, extra: { userId: "bot", email: "", scopes: [], projects: [] } };
} };
const app = express();
app.get("/me", sessionOrBearer(verifier), (req, res) => res.json({ user: req.auth.extra.userId }));
const server = createServer(app); server.listen(0, "127.0.0.1"); await once(server, "listening");
const ask = async (headers = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/me`, { headers });
  return { status: res.status, retry: res.headers.get("retry-after"), body: await res.json().catch(() => null) };
};
let hidden = false;
try {
  await itemsPool.query("INSERT INTO org_member(id,display_name,state,kind) VALUES ($1,$1,'active','human')", [ID]);
  const opened = await createSession(ID, { ip: "127.0.0.1", userAgent: "pgtest" });
  const mine = sessionCookie(opened.sessionId, opened.expiresAt).split(";")[0], none = mine.split("=")[0] + "=" + "0".repeat(64);
  assert.deepEqual((await ask({ cookie: mine })).body, { user: ID }, "열린 세션");
  assert.equal((await ask({ cookie: none })).status, 401, "없는 세션은 로그인이 필요하다");
  assert.equal((await ask()).status, 401, "로그인하지 않았다");
  console.log("ok  1 세션이 있으면 그 사람이고, 없으면 401 이다");

  await itemsPool.query("ALTER TABLE web_session RENAME TO web_session_hidden"); hidden = true;
  const unknown = await ask({ cookie: mine });
  assert.deepEqual([unknown.status, unknown.retry, unknown.body?.error], [503, "2", "로그인을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요."]);
  console.log("ok  ★ 2 데이터베이스가 답하지 못하면 503 으로 답하고 로그인이 끝났다고 하지 않는다");
  assert.deepEqual((await ask({ cookie: mine, authorization: "Bearer good" })).body, { user: "bot" });
  assert.equal((await ask({ cookie: mine, authorization: "Bearer bad" })).status, 401);
  console.log("ok  3 토큰을 함께 보냈으면 그 토큰으로 판정한다");
  assert.equal(await userFromSession(opened.sessionId), null);
  console.log("ok  4 구분하지 않는 자리(동의 화면 · 데스크톱 로그인)는 종전대로 없음으로 읽는다");

  await itemsPool.query("ALTER TABLE web_session_hidden RENAME TO web_session"); hidden = false;
  assert.deepEqual((await ask({ cookie: mine })).body, { user: ID });
  console.log("ok  5 다시 답하면 같은 세션으로 이어진다");
} finally {
  if (hidden) await itemsPool.query("ALTER TABLE web_session_hidden RENAME TO web_session").catch(() => {});
  await itemsPool.query("DELETE FROM web_session WHERE member_id=$1", [ID]).catch(() => {});
  await itemsPool.query("DELETE FROM org_member WHERE id=$1", [ID]).catch(() => {});
  server.closeAllConnections?.(); server.close(); await itemsPool.end().catch(() => {});
}
process.exit(0);
