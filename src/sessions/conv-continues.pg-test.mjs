// 같은 대화가 **새 id 로 옮겨 이어졌다**(org_session_conv.continues, #6254)의 DB 쪽 — **실제 Postgres 필요**(기본 npm test 체인 밖).
//  CI 의 pg 잡(run-tests --pg)이 자동 수집한다. 로컬:
//    npm run build && ITEMS_DATABASE_URL=<테스트 DB> node src/sessions/conv-continues.pg-test.mjs
//
//  신고(상민님 2026-12-15): Claude Code 가 박스의 대화(145b8751)를 백그라운드 작업으로 옮기며 새 대화(4f2fcdfc)를 열자, 같은 세션이 사이드바에
//   «기록만 남은 세션» 으로 한 줄 더 섰다. 훅이 «새 대화는 옛 대화를 옮겨 이어 간 것» 을 밝히면(/claude-uuid {continues}) 서버가 그 이어짐을
//   적고(recordConvContinuation), 기록 목록(listSessionsForOwner)이 옛 대화 행에 continued_in 을 실어 화면이 한 줄로 접는다.
//  왜 이 계층인가: 무엇을 적고 무엇을 거절하나가 **전부 SQL 조건**이다(같은 박스 · 같은 주인 · 옛 대화가 이 주인의 것인가 · 목록의 주인 조건 ·
//   여럿일 때 고르는 순서). 목 풀로는 조건 하나를 지워도 초록이다 — 그래서 부작용을 SELECT 로 되읽어 판정한다.
//
//  사양·엣지 표(스크래치패드 spec.md 의 C 표):
//   C1  ★(박스, 옛 대화) 행이 있고 같은 박스·같은 주인이 «새 대화는 옛 대화를 이어 갔다» → (박스, 새 대화).continues = 옛 · 목록의 옛 행 continued_in = 새
//   C1b 옛 대화가 박스 사슬엔 없고 이 주인의 대화 기록(session)에만 있다 → 적는다
//   C1c 같은 값을 다시 적으면 false(할 일 없음) · 값은 그대로(멱등)
//   C2  옛 대화가 **남의 것**(다른 주인의 사슬·기록에만 있다) → 적지 않는다
//   C2b 다른 주인이 **자기 대화**를 남의 (박스, 새 대화) 행에 «이어 갔다» 고 적으려 한다 → 적지 않는다(행의 주인 조건)
//   C3  옛 대화 = 새 대화(자기 자신) · 빈 값 → 적지 않는다
//   C5  이어짐이 없는 대화 → 목록 continued_in = null(종전)
//   C7  다른 주인의 행이 같은 옛 대화를 «이어 갔다» 고 적혀 있어도(나중에 생김) → 내 목록의 continued_in 은 내 이어짐
//  ⚠ 실 테이블을 쓴다(CI 의 테스트 DB 는 initAllSchemas 전체 체인) — 이 시험 전용 id·주인만 쓰고 끝에 지운다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const st = await import(`${DIST}/sessions/session-state.js`);
const logs = await import(`${DIST}/v6/session-log-store.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const A = "__conv_cont_pg_a__", B = "__conv_cont_pg_b__";
const BOX = "box-__pgtest-cont-0a1b2c3d", BOX_B = "box-__pgtest-cont-9f8e7d6c";
const NODE = "__pgtest-cont-node__";
const P = "6f1d3c1e-4a8b-4f2e-9c11-2b7f0a9e5d31";   // 옛 대화(A)
const X = "0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a";   // 옮겨 이어 간 대화(A)
const P2 = "11111111-2222-4333-8444-555555555555";  // A 의 대화 기록에만 있는 옛 대화
const X2 = "22222222-3333-4444-8555-666666666666";
const Y = "33333333-4444-4555-8666-777777777777";   // 이어짐 없는 A 의 대화
const FOREIGN = "44444444-5555-4666-8777-888888888888";   // B 의 대화
const X3 = "55555555-6666-4777-8888-999999999999";
const Z = "66666666-7777-4888-8999-aaaaaaaaaaaa";   // B 의 행(나중에 생김)
const ALL = [P, X, P2, X2, Y, FOREIGN, X3, Z];

async function cleanup() {
  await itemsPool.query(`DELETE FROM org_session_conv WHERE box_id = ANY($1::text[]) OR conv_uuid = ANY($2::text[])`, [[BOX, BOX_B], ALL]);
  for (const t of ["session_msg", "session_msg_cursor", "session_log_chunk", "session_log", "session"]) {
    await itemsPool.query(`DELETE FROM ${t} WHERE session_id = ANY($1::text[])`, [ALL]).catch(() => {});
  }
}
const jl = (o) => JSON.stringify(o) + "\n";
const logOf = (id, owner, text) => logs.appendSessionLog({ nodeId: NODE, sessionId: id, atOffset: 0, owner, harness: "claude",
  data: Buffer.from(jl({ type: "user", timestamp: "2026-12-15T01:00:00.000Z", message: { role: "user", content: text } })) });
//  행이 없으면 «(행 없음)», 행이 있고 이어짐이 비었으면 null — 둘을 가른다(?? 로 합치면 «비었다» 가 «행 없음» 으로 읽힌다).
const contOf = async (box, conv) => {
  const rows = (await itemsPool.query(`SELECT continues FROM org_session_conv WHERE box_id=$1 AND conv_uuid=$2`, [box, conv])).rows;
  return rows.length ? (rows[0].continues ?? null) : "(행 없음)";
};
const listed = async (owner) => new Map((await logs.listSessionsForOwner(owner, 2000)).filter((r) => ALL.includes(r.session_id)).map((r) => [r.session_id, r]));

try {
  await cleanup();
  //  재료 — A 의 박스가 옛 대화 P 를 돌렸고(보고 때 쌓인 사슬) 새 대화 X 로 갈아탔다. 두 대화 모두 기록이 있다.
  await st.recordSessionConv(BOX, P, A, `/Users/x/.claude/projects/p/${P}.jsonl`, NODE);
  await st.recordSessionConv(BOX, X, A, `/Users/x/.claude/projects/p/${X}.jsonl`, NODE);
  for (const [id, who, t] of [[P, A, "현황 정리해줘"], [X, A, "챗지피티 로그인했어"], [P2, A, "옛 대화"], [X2, A, "이어 간 대화"], [Y, A, "따로 연 대화"], [FOREIGN, B, "남의 대화"], [X3, A, "남의 것을 이었다고"]]) {
    await logOf(id, who, t);
  }
  const wired = await listed(A);
  chk("배선 — 재료가 실제로 쌓였다(A 의 기록 목록에 P·X·Y 가 선다 · B 의 대화는 안 선다)",
    wired.has(P) && wired.has(X) && wired.has(Y) && !wired.has(FOREIGN), JSON.stringify([...wired.keys()]));

  // C1
  const w1 = await st.recordConvContinuation(BOX, X, P, A);
  const c1 = await contOf(BOX, X);
  const l1 = await listed(A);
  chk("C1 ★같은 박스·같은 주인의 옛 대화를 이어 갔다 → 적힘 · 목록의 옛 행 continued_in = 새 · 새 행은 null",
    w1 === true && c1 === P && l1.get(P)?.continued_in === X && (l1.get(X)?.continued_in ?? null) === null,
    JSON.stringify({ w1, c1, pIn: l1.get(P)?.continued_in, xIn: l1.get(X)?.continued_in }));

  // C1b
  await st.recordSessionConv(BOX, X2, A, null, NODE);
  const w1b = await st.recordConvContinuation(BOX, X2, P2, A);
  chk("C1b 옛 대화가 이 주인의 대화 기록(session)에만 있다 → 적는다", w1b === true && (await contOf(BOX, X2)) === P2, JSON.stringify({ w1b, c: await contOf(BOX, X2) }));

  // C1c
  const w1c = await st.recordConvContinuation(BOX, X, P, A);
  chk("C1c 같은 값을 다시 → false(할 일 없음) · 값 그대로", w1c === false && (await contOf(BOX, X)) === P, JSON.stringify({ w1c }));

  // C2 — 옛 대화가 남의 것(B 의 사슬·기록에만 있다)
  await st.recordSessionConv(BOX_B, FOREIGN, B, null, NODE);
  await st.recordSessionConv(BOX, X3, A, null, NODE);
  const w2 = await st.recordConvContinuation(BOX, X3, FOREIGN, A);
  chk("C2 옛 대화가 남의 것 → 적지 않는다", w2 === false && (await contOf(BOX, X3)) === null, JSON.stringify({ w2, c: await contOf(BOX, X3) }));

  // C2b — 다른 주인(B)이 **자기 대화**를 A 의 (박스, 새 대화) 행에 «이어 갔다» 고 적으려 한다 — 옛 대화는 B 의 것이라 그 확인은 통과한다.
  //  행의 주인 조건만이 막는다(가로채기 모양 — 남의 사이드바에 내 대화를 접어 넣는다).
  const w2b = await st.recordConvContinuation(BOX, X3, FOREIGN, B);
  chk("C2b 주인이 아닌 사람이 자기 대화를 남의 행에 잇게 한다 → 적지 않는다", w2b === false && (await contOf(BOX, X3)) === null, JSON.stringify({ w2b, c: await contOf(BOX, X3) }));

  // C3 — 자기 자신 · 빈 값
  await st.recordSessionConv(BOX, Y, A, null, NODE);
  const w3a = await st.recordConvContinuation(BOX, Y, Y, A), w3b = await st.recordConvContinuation(BOX, Y, "", A);
  chk("C3 자기 자신 · 빈 값 → 적지 않는다", w3a === false && w3b === false && (await contOf(BOX, Y)) === null, JSON.stringify({ w3a, w3b }));

  // C5 — 이어짐 없는 대화
  const l5 = await listed(A);
  chk("C5 이어짐이 없는 대화 → continued_in null(종전)", (l5.get(Y)?.continued_in ?? null) === null, JSON.stringify(l5.get(Y)));

  // C7 — 다른 주인의 행이 같은 옛 대화를 «이어 갔다» 고 (나중에) 적혀 있어도 내 목록은 내 이어짐
  await itemsPool.query(`INSERT INTO org_session_conv(box_id, conv_uuid, owner, node_id, continues, first_seen) VALUES($1,$2,$3,$4,$5, now() + interval '1 minute')`,
    [BOX_B, Z, B, NODE, P]);
  const l7 = await listed(A);
  chk("C7 다른 주인의 행(더 늦게 생김)이 같은 옛 대화를 가리켜도 → 내 목록의 continued_in 은 내 이어짐(X)", l7.get(P)?.continued_in === X, JSON.stringify(l7.get(P)?.continued_in));
} catch (e) {
  bad("예외", String(e && e.stack || e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`conv-continues pg tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
