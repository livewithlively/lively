// 같은 대화가 **다른 노드 이름으로** 처음 올라올 때 — 기록을 한 벌 더 쌓지 않고 있던 기록을 옮겨 잇는다(#6165) — **실제 Postgres 필요**.
//  CI 의 services:postgres 잡(run-tests --pg)에서, 또는 로컬에서:
//    npm run build && ITEMS_DATABASE_URL=… node src/v6/session-log-adopt.pg-test.mjs   (스키마는 initAllSchemas 로 먼저)
//
//  신고(상민님 2026-12-12): 꺼진 세션의 대화가 하루 전 답에서 끊겨 보였다. 그 대화의 중앙 기록이 두 벌이었다 — 훅이 노드 이름 없이('')
//   올리던 벌(4.4MB 에서 멈춤)과, 그 컴퓨터 이름으로 처음부터 다시 올라간 벌(17.8MB). 열쇠가 (노드 이름, 대화 id)라 이름이 바뀌면
//   워터마크가 0 으로 돌아가 훅이 전문을 다시 올렸다. 매니지드 실측 두 벌 7건.
//
// 왜 이 계층인가: 약속이 전부 «어느 행이 어느 열쇠 아래에 있나» 다 — 여섯 표를 한 트랜잭션에서 옮기고, 겹치는 앞부분은 압축을 푼 원문으로
//  견준다. 목 풀로는 표 하나를 빠뜨려도 초록이다. 실제 행을 넣고 **옮긴 뒤의 행**으로 판정한다.
//
// 엣지 표(행마다 시험 하나 이상 — 스크래치패드 spec.md C). «확인» = 새 이름으로 올라오는 조각을 저장하지 않고 옛 기록의 같은 자리와 견주는 것.
//  A1 첫 조각이 옛 기록보다 짧다(같음) → 옮기지 않고 확인 중(duplicate · bytes = 조각 끝) · 아무것도 안 쌓임 · 워터마크 자리 = 조각 끝
//  A1b 이어지는 조각이 옛 기록의 끝까지 같다 → 그 조각에서 옮기고 뒤쪽만 이어 붙임 · 내용 = 전체      A15 옮긴 뒤 다음 조각이 이어 붙는다
//  A2 첫 조각이 옛 기록보다 길다 → 곧바로 옮기고 뒤쪽만                A3 길이가 같다(경계) → 옮김
//  A4 첫 조각에서 한 바이트가 다르다 → 옮기지 않고 그 조각을 종전대로 쌓는다(두 벌)
//  A4b ★ 앞 조각은 같고 **뒤 조각에서 다르다**(갈라진 사본) → 옮기지 않는다 · bytes 0 으로 답한다 · 옛 기록 그대로 · 다시 보내면 따로 쌓인다
//  A4c 옛 기록보다 짧은 사본(끝에 못 닿는다) → 옮기지도 쌓지도 않는다
//  A5 옛 기록의 주인이 다른 사람 → 옮기지 않음          A6 새 이름의 기록이 이미 있다 → 옮기지 않음(라우트 조건 · 저장소 재확인)
//  A6b 새 이름의 행이 주인 칸은 비었는데 내용이 있다 → 견주지 않고 종전대로 덧붙인다
//  A7 조각의 자리가 확인 자리와 다르다 → 견주지 않고 확인 자리(bytes)를 답한다        A8 서브에이전트 조각 → 견주지 않음
//  A9 옛 기록이 비었다 · 조각이 비었다 → 견주지 않음
//  A10 딸린 서브에이전트 기록 · 검색 색인 · 요약 카드가 함께 간다 · 카드의 한 칸짜리 열쇠(card_id)도 새 이름으로
//  A11 다른 이름의 벌이 둘 → 가장 큰 벌과 견주고 옮긴다 · 작은 벌은 그대로        A12 압축 청크는 원문으로 견준다
//  A13 옛 이름에 완전 삭제 묘비만 있다 → 쌍 없음 · 묘비는 옮기지 않는다 · 새 이름이 완전 삭제된 좌표면 옮기지 않는다
//  A14 같은 id 의 서브에이전트가 새 이름에 이미 있다 → 그것만 남김
//  S1 확인 중에 프로세스가 바뀌었다(메모리의 확인 자리를 잃음) → 중간 자리 조각엔 bytes 0 · 처음부터 다시 확인해 끝내 옮긴다
//  S2 워터마크가 답할 확인 자리는 워크스페이스(scope)마다 따로다
//  R1 같은 옮기기를 넷이 동시에 → 하나만        R2 옛 이름으로 덧붙이기와 옮기기가 겹친다 → 교착 · 예외 없이 한쪽으로 끝난다
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const S = await import(`${DIST}/v6/session-log-store.js`);
const C = await import(`${DIST}/v6/conv-index-store.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, typeof why === "string" ? why : JSON.stringify(why ?? "")));
const eq = (n, got, want) => { const a = JSON.stringify(got), b = JSON.stringify(want); return a === b ? ok(n) : bad(n, `기대 ${b} · 실제 ${a}`); };

const ME = "__adoptpg_me__", OTHER = "__adoptpg_other__";
const X = "adoptpg-node-x", Y = "adoptpg-node-y";
const SID = (n) => `adoptpg-${n}`;
const ALL = Array.from({ length: 60 }, (_, i) => SID(i)).concat(Array.from({ length: 60 }, (_, i) => SID(`${i}-sub`)), Array.from({ length: 60 }, (_, i) => SID(`${i}-sub2`)));
const q = (sql, params = []) => itemsPool.query(sql, params);
const KEYED = ["session_log_chunk", "session_log", "session_msg", "session_msg_cursor", "session_card", "session"];

const J = (o) => JSON.stringify(o) + "\n";
const U = (text) => J({ type: "user", timestamp: "2026-12-11T07:14:36.000Z", message: { role: "user", content: text } });
const AI = (text) => J({ type: "assistant", timestamp: "2026-12-11T07:15:00.000Z", message: { role: "assistant", content: [{ type: "text", text }] } });
/** 대화 원문(바이트). n 이 클수록 길다 — 앞부분은 같은 seed 면 같다. */
const convo = (seed, turns) => Buffer.from(Array.from({ length: turns }, (_, i) => U(`${seed} 질문 ${i}`) + AI(`${seed} 답 ${i} ` + "가".repeat(40))).join(""), "utf8");

/** 한 열쇠 아래에 기록을 올린다(훅이 하던 대로 자리 0 부터 · 조각을 나눠). */
async function put(node, sid, owner, buf, o = {}) {
  let at = 0;
  for (const part of o.parts ?? [buf]) {
    const r = await S.appendSessionLog({ nodeId: node, sessionId: sid, atOffset: at, data: part, harness: "claude", owner, store: o.store ?? "slim", parentSessionId: o.parent ?? null });
    if (!r.ok) throw new Error(`재료 올리기 실패 ${node}/${sid}: ${JSON.stringify(r)}`);
    at = r.bytes;
  }
}
/** 라우트가 부르는 그대로 — 이 열쇠의 주인을 먼저 묻고(없으면 null) 올린다. scope = 워크스페이스(확인 상태의 열쇠). */
async function post(node, sid, requester, at, data, o = {}) {
  const existingOwner = await S.sessionOwner(node, sid);
  return S.appendOrAdoptSessionLog({ nodeId: node, sessionId: sid, atOffset: at, data, harness: "claude", owner: requester, store: "slim", parentSessionId: o.parent ?? null, existingOwner, scope: o.scope ?? "ws-a" });
}
/** 훅이 하는 대로 — 서버가 말한 자리(bytes)를 따라 파일을 step 바이트씩 끝까지 올린다. 돌려줌: 응답들. */
async function upload(node, sid, requester, file, step, o = {}) {
  const out = []; let from = o.from ?? 0;
  for (let i = 0; i < 200 && from < file.length; i++) {
    const r = await post(node, sid, requester, from, file.subarray(from, Math.min(file.length, from + step)), o);
    out.push(r);
    if (r.bytes === from) break;                                    // 서버가 받아 주지 않고 같은 자리를 말한다 — 훅도 여기서 멈춘다
    from = r.bytes;
  }
  return out;
}
const bytesAt = async (node, sid) => { const r = await q(`SELECT bytes FROM session_log WHERE node_id=$1 AND session_id=$2`, [node, sid]); return r.rows.length ? Number(r.rows[0].bytes) : null; };
const KEYED_ALL = ["session_log_chunk", "session_log", "session_msg", "session_msg_cursor", "session_card", "session"];
const rowsAt = async (node, sid) => { const out = {}; for (const t of KEYED_ALL) out[t] = Number((await q(`SELECT count(*)::int AS n FROM ${t} WHERE node_id=$1 AND session_id=$2`, [node, sid])).rows[0].n); return out; };
const none = (r) => Object.values(r).every((n) => n === 0);
const read = async (node, sid) => (await S.readSessionLog(node, sid, 0)).data;

async function cleanup() {
  for (const t of [...KEYED, "session_purged", "session_project"]) await q(`DELETE FROM ${t} WHERE session_id = ANY($1::text[])`, [ALL]);
}

try {
  await cleanup();

  // ── 배선: 재료가 정말 두 열쇠로 따로 쌓인다(종전 동작의 바닥 — appendSessionLog 는 옮기지 않는다) ──
  {
    const sid = SID(0), old = convo("w", 6);
    await put("", sid, ME, old);
    await put(X, sid, ME, old);
    eq("W0 (배선) appendSessionLog 만 쓰면 같은 대화가 두 열쇠에 따로 쌓인다 — 옮겨 잇기는 appendOrAdoptSessionLog 의 일이다", [await bytesAt("", sid), await bytesAt(X, sid)], [old.length, old.length]);
  }

  // ── A1 · A1b · A12 · A15 · S2 ──
  {
    const sid = SID(1), full = convo("a1", 12), old = full.subarray(0, Buffer.byteLength(convo("a1", 8)));
    await put("", sid, ME, old, { parts: [old.subarray(0, 700), old.subarray(700)] });   // 청크 둘 — 견주는 범위가 청크 경계를 넘는다
    const r1 = await post(X, sid, ME, 0, full.subarray(0, 900));
    chk("A1 ★ 첫 조각이 옛 기록보다 짧으면 옮기지 않는다 — 확인 중(duplicate · bytes = 조각 끝 · verifying = 옛 이름)", r1.ok === true && r1.verdict === "duplicate" && r1.bytes === 900 && r1.verifying === "" && r1.adoptedFrom === undefined, r1);
    chk("A1 ★ 확인 중엔 어느 쪽에도 아무것도 쌓지 않는다(새 이름에 행 없음 · 옛 기록 그대로)", none(await rowsAt(X, sid)) && (await bytesAt("", sid)) === old.length, { x: await rowsAt(X, sid), old: await bytesAt("", sid) });
    eq("A1 · S2 워터마크가 답할 확인 자리 = 조각 끝 · 다른 워크스페이스(scope)에는 0", [S.adoptVerifiedTo("ws-a", X, sid), S.adoptVerifiedTo("ws-b", X, sid)], [900, 0]);
    const r2 = await post(X, sid, ME, 900, full.subarray(900, old.length + 150));     // 이 조각으로 옛 기록의 끝을 넘는다
    chk("A1b ★ 이어지는 조각이 옛 기록의 끝까지 같으면 그때 옮기고 뒤쪽만 이어 붙인다(adoptedFrom · bytes = 조각 끝)", r2.adoptedFrom === "" && r2.ok && r2.bytes === old.length + 150, r2);
    eq("A1b 새 이름 아래 길이 = 그 조각 끝 · 옛 이름 아래엔 기록이 없다 · 확인 자리는 비워진다", [await bytesAt(X, sid), await bytesAt("", sid), S.adoptVerifiedTo("ws-a", X, sid)], [old.length + 150, null, 0]);
    chk("A1b 옛 이름 아래에 어느 표에도 행이 안 남는다", none(await rowsAt("", sid)), await rowsAt("", sid));
    chk("A12 옮긴 뒤 새 이름으로 읽으면 원문과 바이트까지 같다", (await read(X, sid)).equals(full.subarray(0, old.length + 150)), { len: (await read(X, sid)).length });
    const next = await post(X, sid, ME, r2.bytes, full.subarray(r2.bytes));
    chk("A15 ★ 훅의 다음 조각(자리 = 응답 bytes)이 그대로 이어 붙는다 — 끝까지 원문과 같다", next.ok && next.verdict === "append" && next.bytes === full.length && (await read(X, sid)).equals(full), next);
    chk("A15 이어 붙인 조각은 옮겨 잇기를 다시 보지 않는다(adoptedFrom · verifying 없음)", next.adoptedFrom === undefined && next.verifying === undefined, next);
  }

  // ── A2 ──
  {
    const sid = SID(2), full = convo("a2", 10), old = full.subarray(0, Buffer.byteLength(convo("a2", 3)));
    await put("", sid, ME, old);
    const r = await post(X, sid, ME, 0, full);
    chk("A2 ★ 첫 조각이 옛 기록보다 길면(끝까지 같음) 곧바로 옮기고 뒤쪽만 이어 붙인다(bytes = 조각 길이)", r.adoptedFrom === "" && r.ok && r.bytes === full.length, r);
    chk("A2 내용이 조각과 같다 · 옛 이름엔 없다", (await read(X, sid)).equals(full) && (await bytesAt("", sid)) === null, { x: (await read(X, sid)).length, old: await bytesAt("", sid) });
    const chunks = (await q(`SELECT at_offset FROM session_log_chunk WHERE node_id=$1 AND session_id=$2 ORDER BY at_offset`, [X, sid])).rows.map((x) => Number(x.at_offset));
    eq("A2 청크는 옛 것 하나 + 뒤쪽 하나(겹쳐 쓰지 않았다)", chunks, [0, old.length]);
  }

  // ── A3 (경계) ──
  {
    const sid = SID(3), old = convo("a3", 5);
    await put("", sid, ME, old);
    const r = await post(X, sid, ME, 0, Buffer.from(old));
    chk("A3 첫 조각 길이 = 옛 기록 길이(경계) → 옮기고 길이 그대로", r.adoptedFrom === "" && r.ok && r.bytes === old.length && (await bytesAt(X, sid)) === old.length && (await bytesAt("", sid)) === null, r);
    const sid2 = SID(17), old2 = convo("a3b", 5);
    await put("", sid2, ME, old2);
    const r2 = await post(X, sid2, ME, 0, old2.subarray(0, old2.length - 1));          // 한 바이트 모자란다
    chk("A3 한 바이트 모자라면(경계 바로 아래) 아직 옮기지 않는다", r2.adoptedFrom === undefined && r2.verifying === "" && (await bytesAt("", sid2)) === old2.length && (await bytesAt(X, sid2)) === null, r2);
  }

  // ── A4 ──
  {
    const sid = SID(4), old = convo("a4", 6), other = Buffer.from(old); other[old.length - 5] ^= 1;
    await put("", sid, ME, old);
    const r = await post(X, sid, ME, 0, other.subarray(0, old.length - 2));
    chk("A4 ★ 첫 조각에서 한 바이트가 다르면 옮기지 않는다 — 같은 파일이 아니다(그 조각은 종전대로 따로 쌓인다)", r.adoptedFrom === undefined && r.verifying === undefined && r.ok && r.verdict === "append" && (await bytesAt("", sid)) === old.length && (await bytesAt(X, sid)) === old.length - 2, { r, old: await bytesAt("", sid), x: await bytesAt(X, sid) });
    chk("A4 옛 기록은 손대지 않았다", (await read("", sid)).equals(old));
  }

  // ── A4b — 앞은 같고 뒤가 다른 사본(격리 리뷰의 판) ──
  {
    const sid = SID(18), old = convo("a4b", 10), mine = Buffer.from(old); mine[old.length - 40] ^= 1;   // 옛 기록의 끝 가까이에서 갈라진다
    const forked = Buffer.concat([mine, convo("a4b-다른 꼬리", 3)]);
    await put("", sid, ME, old);
    const r1 = await post(X, sid, ME, 0, forked.subarray(0, 600));
    chk("A4b (배선) 앞 조각은 옛 기록과 같아 확인 중이다", r1.verifying === "" && r1.bytes === 600, r1);
    const r2 = await post(X, sid, ME, 600, forked.subarray(600));
    chk("A4b ★ 뒤 조각이 옛 기록과 다르면 옮기지 않는다 — 다른 꼬리를 옛 기록 뒤에 붙이지 않는다(bytes 0 으로 답해 처음부터 다시 보내게 한다)", r2.ok === false && r2.bytes === 0 && r2.adoptedFrom === undefined && (await bytesAt(X, sid)) === null, r2);
    chk("A4b ★ 옛 기록은 한 바이트도 바뀌지 않았다", (await bytesAt("", sid)) === old.length && (await read("", sid)).equals(old));
    const again = await upload(X, sid, ME, forked, 700);
    chk("A4b 다시 처음부터 보내면 그 사본은 종전대로 따로 쌓인다(같은 확인을 되풀이하지 않는다) — 내용이 그 사본과 같다", again.every((r) => r.verifying === undefined && r.adoptedFrom === undefined) && (await read(X, sid)).equals(forked) && (await read("", sid)).equals(old), again.map((r) => [r.verdict, r.bytes]));
  }

  // ── A4c — 옛 기록보다 짧은 사본 ──
  {
    const sid = SID(19), old = convo("a4c", 9), stale = old.subarray(0, Buffer.byteLength(convo("a4c", 4)));
    await put("", sid, ME, old);
    const rs = await upload(X, sid, ME, stale, 500);
    chk("A4c 옛 기록보다 짧은 사본은 끝에 닿지 못한다 — 옮기지도 쌓지도 않는다(확인 자리 = 그 사본의 끝)", rs.every((r) => r.verifying === "" && r.adoptedFrom === undefined) && (await bytesAt(X, sid)) === null && (await bytesAt("", sid)) === old.length && S.adoptVerifiedTo("ws-a", X, sid) === stale.length, { rs: rs.map((r) => r.bytes), x: await bytesAt(X, sid) });
  }

  // ── A5 ──
  {
    const sid = SID(5), old = convo("a5", 6);
    await put("", sid, OTHER, old);
    eq("A5 findSessionLogTwin 은 남의 기록을 쌍으로 치지 않는다", await S.findSessionLogTwin(X, sid, ME), null);
    const r = await post(X, sid, ME, 0, Buffer.from(old));
    chk("A5 ★ 옛 기록의 주인이 다른 사람이면 견주지도 옮기지도 않는다(내용이 끝까지 같아도)", r.adoptedFrom === undefined && r.verifying === undefined && (await bytesAt("", sid)) === old.length && (await S.sessionOwner("", sid)) === OTHER && (await S.sessionOwner(X, sid)) === ME, { r, owner: await S.sessionOwner("", sid) });
    eq("A5 저장소의 옮기기도 주인이 다르면 거절한다(확인을 건너뛴 호출)", await S.moveSessionLogKey({ from: "", to: Y, sessionId: sid, owner: ME, expectBytes: old.length }), null);
  }

  // ── A6 ──
  {
    const sid = SID(6), old = convo("a6", 8), mine = old.subarray(0, 400);
    await put("", sid, ME, old);
    await put(X, sid, ME, mine);                                   // 새 이름의 기록이 이미 있다(종전에 생긴 두 벌)
    const r = await post(X, sid, ME, 0, old.subarray(0, 300));     // 자리 0 재전송
    chk("A6 새 이름의 기록이 이미 있으면 견주지 않는다(재전송은 종전대로 duplicate)", r.adoptedFrom === undefined && r.verifying === undefined && r.ok && r.verdict === "duplicate" && r.bytes === mine.length && (await bytesAt("", sid)) === old.length, r);
    eq("A6 저장소의 옮기기도 목적지가 있으면 거절한다", await S.moveSessionLogKey({ from: "", to: X, sessionId: sid, owner: ME, expectBytes: old.length }), null);
    eq("A6 두 벌 그대로", [await bytesAt("", sid), await bytesAt(X, sid)], [old.length, mine.length]);
  }

  // ── A6b — 주인 칸이 빈 옛 행인데 내용이 있다(«기록 없음» 을 주인 조회만으로 믿지 않는다) ──
  {
    const sid = SID(40), old = convo("a6b", 8), mine = old.subarray(0, 500);
    await put("", sid, ME, old);
    await S.appendSessionLog({ nodeId: X, sessionId: sid, atOffset: 0, data: mine, harness: "claude", owner: null });   // 주인 없이 쌓인 행
    eq("A6b (배선) 새 이름의 행은 주인이 비었고 내용이 있다", [await S.sessionOwner(X, sid), await bytesAt(X, sid)], [null, mine.length]);
    const r = await post(X, sid, ME, mine.length, old.subarray(mine.length, mine.length + 200));
    chk("A6b ★ 새 이름에 내용이 이미 있으면 견주지 않고 종전대로 덧붙인다(주인 칸이 비어 있어도)", r.ok && r.verdict === "append" && r.verifying === undefined && r.adoptedFrom === undefined && (await bytesAt(X, sid)) === mine.length + 200 && (await bytesAt("", sid)) === old.length, r);
  }

  // ── A7 ──
  {
    const sid = SID(7), old = convo("a7", 6);
    await put("", sid, ME, old);
    //  조각의 내용을 옛 기록의 맨 앞과 같게 준다 — «자리가 확인 자리와 같아야 한다» 가 빠지면 앞부분이 맞아 받아 버린다(조건을 재는 재료).
    const r = await post(X, sid, ME, 100, old.subarray(0, 200));
    chk("A7 ★ 확인 자리(0)와 다른 자리의 조각은 견주지 않는다 — 확인 자리를 답한다(ok 아님 · bytes 0 · 옛 기록 그대로)", r.ok === false && r.bytes === 0 && r.adoptedFrom === undefined && r.verifying === undefined && (await bytesAt("", sid)) === old.length && (await bytesAt(X, sid)) === null, { r, old: await bytesAt("", sid) });
    const r1 = await post(X, sid, ME, 0, old.subarray(0, 300));
    const r2 = await post(X, sid, ME, 500, old.subarray(500, 700));                    // 확인 자리는 300 인데 500 을 보낸다
    chk("A7 확인 중에 자리를 건너뛴 조각도 받지 않는다 — 지금의 확인 자리(300)를 답한다", r1.bytes === 300 && r2.ok === false && r2.bytes === 300 && (await bytesAt(X, sid)) === null, { r1, r2 });
  }

  // ── A8 ──
  {
    const sid = SID(8), sub = SID("8-sub"), old = convo("a8", 5), subLog = convo("a8-sub", 4);
    await put("", sid, ME, old);
    await put("", sub, ME, subLog, { parent: sid });
    const r = await post(X, sub, ME, 0, Buffer.from(subLog), { parent: sid });
    chk("A8 서브에이전트 조각은 견주지 않는다(그 조각은 새 이름에 따로 쌓인다)", r.adoptedFrom === undefined && r.verifying === undefined && r.ok && (await bytesAt(X, sub)) === subLog.length && (await bytesAt("", sub)) === subLog.length && (await bytesAt("", sid)) === old.length, r);
    eq("A8 서브에이전트 기록은 본 대화의 쌍이 아니다(findSessionLogTwin 은 최상위 대화만)", await S.findSessionLogTwin(Y, sub, ME), null);
    //  부모를 달고 온 조각은 그 id 의 최상위 기록이 다른 이름으로 있어도 견주지 않는다 — «서브에이전트 조각 아님» 조건을 재는 재료.
    const r2 = await post(X, sid, ME, 0, Buffer.from(old), { parent: SID("8-sub2") });
    chk("A8 ★ 부모를 달고 온 조각(서브에이전트 조각)은 옮겨 잇기를 보지 않는다", r2.adoptedFrom === undefined && (await bytesAt("", sid)) === old.length && (await bytesAt(X, sid)) === old.length, { r2, old: await bytesAt("", sid) });
  }

  // ── A9 ──
  {
    const sid = SID(9), sid2 = SID(10);
    await S.appendSessionLog({ nodeId: "", sessionId: sid, atOffset: 0, data: Buffer.alloc(0), harness: "claude", owner: ME });   // 행만 있고 0바이트
    const r = await post(X, sid, ME, 0, convo("a9", 2));
    chk("A9 옛 기록이 비었으면(0바이트) 견주지 않는다 — 옮길 내용이 없다", r.adoptedFrom === undefined && r.verifying === undefined && r.ok && (await bytesAt("", sid)) === 0 && (await bytesAt(X, sid)) === convo("a9", 2).length, r);
    const old = convo("a9b", 4);
    await put("", sid2, ME, old);
    const r2 = await post(X, sid2, ME, 0, Buffer.alloc(0));
    chk("A9 조각이 비었으면(워터마크만 묻는 빈 조각) 견주지 않는다", r2.adoptedFrom === undefined && r2.verifying === undefined && (await bytesAt("", sid2)) === old.length, r2);
  }

  // ── A10 · A14 ──
  {
    const sid = SID(11), sub = SID("11-sub"), sub2 = SID("11-sub2"), old = convo("a10", 6), subLog = convo("a10-sub", 3), sub2Old = convo("a10-sub2", 3);
    await put("", sid, ME, old);
    await C.indexConvSession("", sid);                             // 검색 색인(session_msg · cursor)
    await q(`INSERT INTO session_card(node_id, session_id, card_id, card, src_bytes) VALUES('', $1, $2, '요약', $3)`, [sid, `|${sid}`, old.length]);   // card_id = 노드|세션(session-card-store cardId)
    await put("", sub, ME, subLog, { parent: sid });
    await put("", sub2, ME, sub2Old, { parent: sid });
    await put(X, sub2, ME, sub2Old.subarray(0, 100), { parent: sid });   // A14 — 같은 id 의 서브에이전트가 새 이름에 이미 있다
    const before = await rowsAt("", sid);
    chk("A10 (배선) 옮기기 전 — 옛 이름 아래에 색인 · 커서 · 카드가 실제로 있다", before.session_msg > 0 && before.session_msg_cursor === 1 && before.session_card === 1, before);
    const r = await post(X, sid, ME, 0, Buffer.from(old));
    chk("A10 옮겼다 — 본 대화 + 서브에이전트 하나(moved = 2)", r.adoptedFrom === "" && r.moved === 2, r);
    eq("A10 ★ 검색 색인 · 커서 · 요약 카드가 새 이름 아래로 갔다(행 수 그대로)", await rowsAt(X, sid), before);
    chk("A10 ★ 옛 이름 아래엔 본 대화의 행이 어느 표에도 없다", none(await rowsAt("", sid)), await rowsAt("", sid));
    eq("A10 ★ 요약 카드의 한 칸짜리 열쇠(card_id)도 새 이름으로 바뀐다(옛 열쇠에 기록이 다시 생겨도 겹치지 않게)", (await q(`SELECT card_id FROM session_card WHERE node_id=$1 AND session_id=$2`, [X, sid])).rows.map((x) => x.card_id), [`${X}|${sid}`]);
    eq("A10 ★ 딸린 서브에이전트 기록도 새 이름 아래로(부모 연결 그대로)", [await bytesAt(X, sub), await bytesAt("", sub), await S.sessionParent(X, sub)], [subLog.length, null, sid]);
    eq("A14 같은 id 가 새 이름에 이미 있던 서브에이전트는 그대로 둔다(옛 것은 옛 이름에 · 새 것은 안 덮임)", [await bytesAt("", sub2), await bytesAt(X, sub2)], [sub2Old.length, 100]);
    const subs = (await S.listSubagentsForSession(X, sid)).map((x) => x.session_id).sort();
    eq("A10 새 이름으로 서브에이전트 목록을 물으면 둘 다 보인다", subs, [sub, sub2].sort());
  }

  // ── A11 ──
  {
    const sid = SID(12), full = convo("a11", 12), big = full.subarray(0, Buffer.byteLength(convo("a11", 9))), small = full.subarray(0, Buffer.byteLength(convo("a11", 2)));
    await put("", sid, ME, big);
    await put(Y, sid, ME, small);
    const rs = await upload(X, sid, ME, full, 1000);
    chk("A11 다른 이름의 벌이 둘이면 가장 큰 벌과 견주고 그 벌을 옮긴다", rs.some((r) => r.adoptedFrom === "") && (await read(X, sid)).equals(full), rs.map((r) => [r.verdict, r.bytes, r.adoptedFrom]));
    eq("A11 작은 벌은 그대로 남는다(지우지 않는다)", [await bytesAt(Y, sid), await bytesAt("", sid)], [small.length, null]);
  }

  // ── A12 (압축 청크) ──
  {
    const sid = SID(13), old = Buffer.from((U("압축되는 긴 대화 ") + AI("나".repeat(20_000))).repeat(3), "utf8");
    await put("", sid, ME, old, { store: "slim" });               // slim = zstd 로 압축해 저장(512바이트 넘는 청크)
    const stored = await q(`SELECT codec, octet_length(data) AS n, raw_len FROM session_log_chunk WHERE node_id='' AND session_id=$1`, [sid]);
    chk("A12 (배선) 재료 청크가 실제로 압축돼 저장됐다(저장 길이 < 원문 길이)", stored.rows[0].codec === "zstd" && Number(stored.rows[0].n) < Number(stored.rows[0].raw_len), stored.rows[0]);
    const rs = await upload(X, sid, ME, old, 70_000);              // 조각 경계가 청크 안쪽에 떨어진다
    chk("A12 ★ 압축을 푼 원문으로 견준다 — 끝까지 같아 옮겼고 새 이름으로 읽으면 원문과 같다", rs.some((r) => r.adoptedFrom === "") && (await read(X, sid)).equals(old) && (await bytesAt("", sid)) === null, rs.map((r) => [r.verdict, r.bytes, r.adoptedFrom]));
  }

  // ── A13 ──
  {
    const sid = SID(14), old = convo("a13", 4);
    await put("", sid, ME, old);
    await S.purgeSessionLog("", sid, ME);                          // 완전 삭제 — 기록은 없고 묘비만 남는다
    const r = await post(X, sid, ME, 0, old.subarray(0, 200));
    chk("A13 옛 이름에 완전 삭제 묘비만 있으면 쌍이 없다 — 종전대로 새 이름에 쌓인다", r.adoptedFrom === undefined && r.verifying === undefined && r.ok && (await bytesAt(X, sid)) === 200, r);
    eq("A13 묘비는 그 좌표에 그대로다(새 이름으로 옮기지 않는다)", [await S.isSessionPurged("", sid), await S.isSessionPurged(X, sid)], [true, false]);
  }
  {
    const sid = SID(15), old = convo("a13b", 5);
    await put("", sid, ME, old);
    await q(`INSERT INTO session_purged(node_id, session_id, purged_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [Y, sid, ME]);
    eq("A13 ★ 새 이름이 완전 삭제된 좌표면 옮기지 않는다 — 지운 것이 그 자리에 되살아나지 않게", [await S.moveSessionLogKey({ from: "", to: Y, sessionId: sid, owner: ME, expectBytes: old.length }), await bytesAt("", sid), await bytesAt(Y, sid)], [null, old.length, null]);
    const r = await post(X, sid, ME, 0, Buffer.from(old));
    eq("A13 옮길 때 묘비 표는 건드리지 않는다(다른 좌표의 묘비가 따라오지 않는다)", [r.adoptedFrom, await S.isSessionPurged(X, sid), await S.isSessionPurged(Y, sid)], ["", false, true]);
  }

  // ── S1 — 확인 중에 프로세스가 바뀐다 ──
  {
    const sid = SID(20), full = convo("s1", 12), old = full.subarray(0, Buffer.byteLength(convo("s1", 9)));
    await put("", sid, ME, old);
    const r1 = await post(X, sid, ME, 0, full.subarray(0, 800));
    S.resetAdoptStateForTest();                                    // 다른 프로세스가 받는다 — 메모리의 확인 자리가 없다
    const r2 = await post(X, sid, ME, r1.bytes, full.subarray(r1.bytes, r1.bytes + 800));
    chk("S1 ★ 확인 자리를 잃은 뒤 중간 자리 조각이 오면 받지 않고 처음(0)을 답한다 — 확인하지 않은 앞부분을 믿지 않는다", r1.bytes === 800 && r2.ok === false && r2.bytes === 0 && (await bytesAt(X, sid)) === null && (await bytesAt("", sid)) === old.length, { r1, r2 });
    const rs = await upload(X, sid, ME, full, 900);
    chk("S1 훅이 그 답을 따라 처음부터 다시 보내면 끝까지 확인해 옮긴다 — 내용 = 전체", rs.some((r) => r.adoptedFrom === "") && (await read(X, sid)).equals(full) && (await bytesAt("", sid)) === null, rs.map((r) => [r.verdict, r.bytes]));
  }

  // ── R1 · R2 — 겹침 ──
  {
    const sid = SID(16), old = convo("race", 6);
    await put("", sid, ME, old);
    const rs = await Promise.all([0, 1, 2, 3].map(() => S.moveSessionLogKey({ from: "", to: X, sessionId: sid, owner: ME, expectBytes: old.length }).catch((e) => ({ err: String(e && e.message || e) }))));
    eq("R1 같은 옮기기를 넷이 동시에 불러도 정확히 하나만 옮기고 나머지는 null(예외 없음)", [rs.filter((r) => r && r.moved).length, rs.filter((r) => r === null).length], [1, 3]);
    chk("R1 옮긴 뒤 상태가 온전하다(새 이름에 한 벌 · 원문과 같음 · 옛 이름에 없음)", (await read(X, sid)).equals(old) && (await bytesAt("", sid)) === null, { x: await bytesAt(X, sid), old: await bytesAt("", sid) });
  }
  {
    //  옛 이름으로 훅이 아직 올리는 중에(덧붙이기) 새 이름의 조각이 끝까지 확인돼 옮기기가 겹친다 — 잠금 순서가 반대면 여기서 교착한다(40P01).
    const errs = []; const outcomes = [];
    for (let i = 0; i < 12; i++) {
      const sid = SID(21 + i), old = convo("r2-" + i, 6), more = convo("r2-more-" + i, 2);
      await put("", sid, ME, old);
      const [a, m] = await Promise.all([
        S.appendSessionLog({ nodeId: "", sessionId: sid, atOffset: old.length, data: more, harness: "claude", owner: ME }).catch((e) => { errs.push(String(e && (e.code || e.message) || e)); return null; }),
        S.moveSessionLogKey({ from: "", to: X, sessionId: sid, owner: ME, expectBytes: old.length }).catch((e) => { errs.push(String(e && (e.code || e.message) || e)); return null; }),
      ]);
      const oldB = await bytesAt("", sid), newB = await bytesAt(X, sid);
      //  둘 중 하나로 끝난다: 덧붙이기가 먼저(옛 기록이 자라 옮기기는 물러남) · 옮기기가 먼저(옛 이름의 덧붙이기는 빈 기록에 gap — 옮긴 기록은 온전).
      const appendFirst = !m && a && a.ok && oldB === old.length + more.length && newB === null;
      const moveFirst = !!m && newB === old.length && (await read(X, sid)).equals(old) && (oldB === 0 || oldB === null) && (!a || a.ok === false);
      outcomes.push(appendFirst ? "append" : moveFirst ? "move" : `?(${JSON.stringify({ a, m, oldB, newB })})`);
    }
    eq("R2 ★ 옛 이름의 덧붙이기와 옮기기가 겹쳐도 교착 · 예외가 없다", errs, []);
    chk("R2 매번 한쪽으로 깨끗이 끝난다(옛 기록이 자랐으면 안 옮김 · 옮겼으면 그 기록은 온전)", outcomes.every((o) => o === "append" || o === "move"), outcomes);
  }
} catch (e) {
  bad("예외", e && e.stack || String(e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`\nsession-log-adopt.pg-test: ${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
