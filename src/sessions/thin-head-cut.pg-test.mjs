// 노드 세션 얇은 판의 «앞이 잘렸나» 헤더(#6308) — **실제 Postgres + 실제 라우트**(express)로 잰다(기본 npm test 체인 밖).
//  CI 의 pg 잡(run-tests --pg)이 자동 수집한다. 로컬:
//    npm run build && ITEMS_DATABASE_URL=<테스트 DB> node src/sessions/thin-head-cut.pg-test.mjs
//
//  재현하는 사고(실측 2026-12-15 #6254): 박스가 옛 대화 P(다른 박스도 가진 대화)에서 X 로 옮겨 갔다. 얇은 판은 P 를 빼고 X 만 담았는데
//   응답의 X-Log-From 은 0 이라 화면이 «처음부터 다 있다» 고 믿고 콘솔 «처음 시킨 것» 에 X 의 첫 말 «안녕» 을 보였다.
//  왜 이 계층인가: 무엇이 빠지나가 **DB 조건**이다(org_session_conv 의 다른 박스 · session 의 주인 · 열람 게이트). 판정 자체는
//   box-chain-stitch.test.ts · conv-chain.test.ts 가 잰다 — 여기는 라우트가 그 판정에 실제 DB 의 답을 넣고 두 헤더를 싣는지를 본다.
//
//  사양(스크래치 spec.md F16):
//   H1 ★박스 B 가 P → X. P 를 다른 박스도 가졌다 → X 를 열면 Head-Cut 1 · Head-Title = P 의 제목 · 본문엔 X 만(P 는 안 붙는다 — 종전)
//   H2 같은 판에서 P 를 다른 박스가 안 가졌다 → P 가 앞까지 붙고 Head-Cut 0 · 제목 없음
//   H3 가장 오래된 옛 대화가 **남의 것**(열람 게이트를 못 넘는다) → Head-Cut 1 · 제목 없음(남의 제목은 주지 않는다)
//   H4 box 없이 열면(기록만 남은 줄) → 옛 대화 없음 · 지금 대화 안 잘림 → Head-Cut 0(종전)
//   H5 가장 오래된 기록 대화에 기록이 없다(첫 말 전에 갈아탄 빈 대화) → 그 대화는 «처음» 이 아니다 → Head-Cut 0 · 다음 대화의 첫 말이 맨 앞(격리 리뷰)
//   H6 중앙 얇은 판의 제목 찾기(ownedSessionTitle)는 이 주인의 기록에서만
//  ⚠ 실 테이블을 쓴다 — 이 시험 전용 id·주인만 쓰고 끝에 지운다.
import http from "node:http";
import express from "express";

const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const st = await import(`${DIST}/sessions/session-state.js`);
const logs = await import(`${DIST}/v6/session-log-store.js`);
const { registerSessionLogRoutes } = await import(`${DIST}/sessions/session-log-routes.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const A = "__thin_head_pg_a__", B = "__thin_head_pg_b__";
const NODE = "__pgtest-thin-node__";
const BOX = "box-__pgtest-thin-0a1b2c3d", OLD_BOX = "box-__pgtest-thin-9f8e7d6c", BOX2 = "box-__pgtest-thin-5e6f7a8b";
const P = "7a1d3c1e-4a8b-4f2e-9c11-2b7f0a9e5d31";    // 옛 대화(A) — 첫 지시
const X = "1d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a";    // 옮겨 이어 간 대화(A) — 첫 말 «안녕»
const Q = "8b2c4d6e-1a3b-4c5d-8e9f-0a1b2c3d4e5f";    // 남(B)의 대화
const Y = "9c3d5e7f-2b4c-4d6e-9f0a-1b2c3d4e5f60";    // BOX2 의 지금 대화(A)
const BOX3 = "box-__pgtest-thin-3c4d5e6f";
const E = "a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d";    // BOX3 의 첫 기록 대화 — 기록 없음(빈 대화)
const F = "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e";    // BOX3 의 다음 대화(A)
const G = "c2d3e4f5-a6b7-4c8d-9e0f-1a2b3c4d5e6f";    // BOX3 의 지금 대화(A)
const P_TITLE = "첫 번째 대화의 작업 내역을 정리해 주세요.";

/** 사람 말 하나 · 답 하나짜리 claude 대화 기록(JSONL). */
const convLog = (id, say, ts) => Buffer.from([
  JSON.stringify({ type: "user", uuid: `${id}-u`, sessionId: id, timestamp: ts, message: { role: "user", content: say } }),
  JSON.stringify({ type: "assistant", uuid: `${id}-a`, sessionId: id, timestamp: ts, message: { role: "assistant", content: [{ type: "text", text: "네" }] } }),
].join("\n") + "\n");

async function cleanup() {
  for (const t of ["session_log_chunk", "session_log", "session"]) {
    await itemsPool.query(`DELETE FROM ${t} WHERE node_id=$1`, [NODE]).catch(() => {});
  }
  await itemsPool.query(`DELETE FROM org_session_conv WHERE box_id = ANY($1::text[])`, [[BOX, OLD_BOX, BOX2, BOX3]]).catch(() => {});
}

/** 실제 라우트를 소켓에 띄운다 — 인증은 늘 A(가짜 검증기 · DB 무접촉). */
async function serve() {
  const app = express();
  const verifier = { verifyAccessToken: async () => ({ token: "x", clientId: A, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600,
    extra: { userId: A, email: `${A}@example.com`, scopes: [] } }) };
  registerSessionLogRoutes(app, verifier);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { port: server.address().port, close: () => server.close() };
}
async function get(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: "Bearer x" } });
  return { status: res.status, cut: res.headers.get("x-log-head-cut"), title: res.headers.get("x-log-head-title"), from: res.headers.get("x-log-from"), body: await res.text() };
}
const says = (body) => body.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((o) => o.type === "user")
  .map((o) => (Array.isArray(o.message?.content) ? o.message.content.map((c) => c.text || "").join("") : String(o.message?.content ?? "")));
const thinPath = (conv, box) => `/api/ui/v6/sessions/${conv}/log?node=${NODE}&fmt=thin${box ? `&box=${box}` : ""}`;

await cleanup();
const srv = await serve();
try {
  // 기록: P(A) · X(A) · Q(B) · Y(A). 박스 BOX 는 P 를 돌리다 X 로 옮겨 갔다(org_session_conv 에 둘 다).
  await logs.appendSessionLog({ nodeId: NODE, sessionId: P, atOffset: 0, data: convLog(P, P_TITLE, "2026-12-08T09:47:45.000Z"), owner: A, harness: "claude" });
  await logs.appendSessionLog({ nodeId: NODE, sessionId: X, atOffset: 0, data: convLog(X, "안녕", "2026-12-15T01:27:51.000Z"), owner: A, harness: "claude" });
  await logs.appendSessionLog({ nodeId: NODE, sessionId: Q, atOffset: 0, data: convLog(Q, "남의 첫 지시", "2026-12-07T00:00:00.000Z"), owner: B, harness: "claude" });
  await logs.appendSessionLog({ nodeId: NODE, sessionId: Y, atOffset: 0, data: convLog(Y, "지금 대화", "2026-12-15T02:00:00.000Z"), owner: A, harness: "claude" });
  const titleOfP = (await itemsPool.query(`SELECT title FROM session WHERE node_id=$1 AND session_id=$2`, [NODE, P])).rows[0]?.title;
  chk("배선 — 기록 제목이 굳었다(P)", titleOfP === P_TITLE, `title=${titleOfP}`);
  await st.recordSessionConv(BOX, P, A, null, NODE);
  await new Promise((r) => setTimeout(r, 15));   // first_seen 차례(P 가 먼저)
  await st.recordSessionConv(BOX, X, A, null, NODE);

  // H2 — P 를 이 박스만 가졌다 → P 가 앞까지 붙는다 · 안 잘림
  {
    const r = await get(srv.port, thinPath(X, BOX));
    const s = says(r.body);
    chk("H2 다른 박스가 안 가진 옛 대화 → 앞까지 붙고 Head-Cut 0 · 제목 없음", r.status === 200 && r.cut === "0" && r.title === null && s[0] === P_TITLE && s.includes("안녕"),
      JSON.stringify({ status: r.status, cut: r.cut, title: r.title, says: s }));
  }

  // H1 — 옛 박스도 P 를 가졌다(되살리기 전 박스) → P 는 빠지고(종전) 잘림 · 제목 = P 의 것
  await st.recordSessionConv(OLD_BOX, P, A, null, NODE);
  {
    const r = await get(srv.port, thinPath(X, BOX));
    const s = says(r.body);
    chk("H1 ★옛 대화가 빠졌다 → X-Log-From 0 이어도 Head-Cut 1 · Head-Title = P 의 제목", r.status === 200 && r.from === "0" && r.cut === "1"
      && r.title !== null && decodeURIComponent(r.title) === P_TITLE && !s.includes(P_TITLE) && s.includes("안녕"),
      JSON.stringify({ status: r.status, from: r.from, cut: r.cut, title: r.title && decodeURIComponent(r.title), says: s }));
  }

  {
    // 현재 대화를 돌린 박스의 이력만 응답에 사용한다.
    const r = await get(srv.port, thinPath(X, OLD_BOX));
    chk("H8 현재 대화와 연결되지 않은 박스의 기록과 제목을 섞지 않는다",
      r.status === 200 && r.cut === "0" && r.title === null && !says(r.body).includes(P_TITLE));
  }

  // H3 — BOX2 가 남(B)의 대화 Q 를 옛 대화로 기록했다(열람 게이트를 못 넘는다) → 붙지 않고 잘림 · 제목 없음
  await st.recordSessionConv(BOX2, Q, B, null, NODE);   // B 가 보고한 행 — 이 박스의 기록이지만 A 는 그 대화를 볼 수 없다
  await new Promise((r) => setTimeout(r, 15));
  await st.recordSessionConv(BOX2, Y, A, null, NODE);
  {
    const r = await get(srv.port, thinPath(Y, BOX2));
    const s = says(r.body);
    chk("H3 가장 오래된 옛 대화가 남의 것 → Head-Cut 1 · 제목 없음 · 남의 말은 안 붙는다", r.status === 200 && r.cut === "1" && r.title === null && !s.includes("남의 첫 지시") && s.includes("지금 대화"),
      JSON.stringify({ status: r.status, cut: r.cut, title: r.title, says: s }));
  }

  // H4 — box 없이(기록만 남은 줄) → 옛 대화 없음 · 지금 대화 안 잘림 → 종전대로 Head-Cut 0
  {
    const r = await get(srv.port, thinPath(X, null));
    chk("H4 box 없이 열면 → Head-Cut 0(종전) · 제목 없음", r.status === 200 && r.cut === "0" && r.title === null, JSON.stringify({ status: r.status, cut: r.cut, title: r.title }));
  }

  // H5 — BOX3 의 가장 오래된 기록 대화 E 는 기록이 없다(첫 말 전에 갈아탄 빈 대화) · 다음 대화 F 는 온전 → 안 잘림 · F 의 첫 말이 맨 앞(격리 리뷰)
  await st.recordSessionConv(BOX3, E, A, null, NODE);
  await new Promise((r) => setTimeout(r, 15));
  await logs.appendSessionLog({ nodeId: NODE, sessionId: F, atOffset: 0, data: convLog(F, "에프의 첫 지시", "2026-12-14T00:00:00.000Z"), owner: A, harness: "claude" });
  await st.recordSessionConv(BOX3, F, A, null, NODE);
  await new Promise((r) => setTimeout(r, 15));
  await logs.appendSessionLog({ nodeId: NODE, sessionId: G, atOffset: 0, data: convLog(G, "지금 지시", "2026-12-15T03:00:00.000Z"), owner: A, harness: "claude" });
  await st.recordSessionConv(BOX3, G, A, null, NODE);
  {
    const r = await get(srv.port, thinPath(G, BOX3));
    const s = says(r.body);
    chk("H5 ★가장 오래된 기록 대화에 기록이 없다 → Head-Cut 0 · 다음 대화의 첫 말이 맨 앞", r.status === 200 && r.cut === "0" && r.title === null && s[0] === "에프의 첫 지시" && s.includes("지금 지시"),
      JSON.stringify({ status: r.status, cut: r.cut, title: r.title, says: s }));
  }

  // H6 — 중앙 얇은 판의 제목 찾기(ownedSessionTitle)는 이 주인의 기록에서만 — 남(B)의 대화 제목은 주지 않는다
  chk("H6 제목 찾기는 주인이 같을 때만(A 의 P → 제목 · B 의 Q → 없음)",
    (await logs.ownedSessionTitle(P, A)) === P_TITLE && (await logs.ownedSessionTitle(Q, A)) === null && (await logs.ownedSessionTitle(Q, B)) === "남의 첫 지시",
    JSON.stringify({ pa: await logs.ownedSessionTitle(P, A), qa: await logs.ownedSessionTitle(Q, A) }));
  chk("H7 저장된 기록 유무 판정은 소유자와 실제 바이트를 확인한다",
    await logs.ownedSessionHasLog(P, A) && !await logs.ownedSessionHasLog(P, B) && !await logs.ownedSessionHasLog(E, A));
} catch (e) {
  bad("예외", e && e.stack || String(e));
} finally {
  srv.close();
  await cleanup();
  await itemsPool.end().catch(() => {});
}
console.log(`\n${fail ? "✗" : "✓"} thin-head-cut(pg): ${pass} 통과 · ${fail} 실패`);
if (fail) process.exit(1);
