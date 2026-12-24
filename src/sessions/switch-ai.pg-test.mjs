// 같은 세션 안에서 AI 바꾸기(#6520)의 장부 쪽 — **실제 Postgres 필요**. CI 의 pg 잡(run-tests --pg)이 자동 수집한다. 로컬:
//    npm run build && ITEMS_DATABASE_URL=<테스트 DB> node src/sessions/switch-ai.pg-test.mjs
//  무엇을 바꾸고 거절하나, 옛 대화를 «담겼다» 고 세나가 전부 SQL 이라 되읽어 판정한다.
//   A1 ★주인이 바꾼다 → harness · flags · 대화 id · 경로가 새 값이고, 이름 · 초대 · 폴더는 그대로다
//   A2 ★옛 대화는 사슬에 남되 carried, 새 대화는 carried 아님(타임라인이 같은 질문을 두 번 잇지 않는다)
//   A3 다시 돌아온다(A→B→C) → A · B 둘 다 carried
//   A4 남의 세션 · 이미 이어진 세션 → false, 아무것도 안 바뀐다
//   A5 노드 세션 → 노드 매핑도 새 대화를 가리킨다
//   A7 ★가운데서 실패하면 아무것도 안 바뀐다(행만 새 AI 로 넘어가면 빈 대화로 열린다)
//   A8 말을 뺀 전환(whole=false)은 옛 대화도 따로 이어 붙인다 · 앞선 원본 경로는 대화를 거슬러 찾는다
//   A6 옮겨 이어 간 대화(#6254 — whole 없음)는 carried 가 아니다(종전 그대로 이어 붙인다)
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const st = await import(`${DIST}/sessions/session-state.js`);
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };

const ME = "__switch_ai_pg__", BOX = "box-__pgtest-switch-0a1b2c3d", NBOX = "box-__pgtest-switch-9f8e7d6c", NODE = "__pgtest-switch-node__";
const [A, B, C, D, E] = [1, 2, 3, 4, 5].map((n) => `${String(n).repeat(8)}-aaaa-4bbb-8ccc-dddddddddddd`);
const cleanup = async () => {
  for (const [t, c] of [["org_session_conv", "box_id"], ["org_node_session_map", "box_id"], ["org_session_state", "id"]]) await itemsPool.query(`DELETE FROM ${t} WHERE ${c} = ANY($1::text[])`, [[BOX, NBOX]]);
};
const row = (id, node = null) => ({
  id, owner: ME, label: "창고 정리", harness: "codex", dir: "/w/1", root_key: "shared", subpath: "project/1", flags: { "--model": "gpt-6-sol" }, auto_approve: true,
  invites: ["__other__"], project_id: null, project_src: null, app_id: null, read_only: false, incognito: false, write_vis: null, restrict_read: false, created: 1, last_busy: null, node_id: node,
});
const to = (convId, prev, over = {}) => ({ harness: "claude", flags: { "--model": "opus" }, convId, transcriptPath: `/c/${convId}.jsonl`, nodeId: null, whole: true, prev: { convId: prev, transcriptPath: `/x/${prev}.jsonl` }, ...over });
const carried = async (box) => Object.fromEntries((await st.sessionConvsFor(box)).map((c) => [c.conv_uuid, c.carried]));

try {
  await cleanup();
  await st.upsertSessionState(row(BOX));
  await st.setClaudeSessionId(BOX, A, ME, `/x/${A}.jsonl`);
  const before = await st.getSessionState(BOX);
  chk("A4 남의 세션은 못 바꾼다", (await st.switchSessionAi(BOX, "__other__", to(B, A))) === false && (await st.getSessionState(BOX)).harness === "codex");
  chk("A1 주인이 바꾼다", (await st.switchSessionAi(BOX, ME, to(B, A))) === true);
  const now = await st.getSessionState(BOX);
  chk("A1 AI · 설정 · 대화가 새 값", now.harness === "claude" && now.flags["--model"] === "opus" && now.claude_session_id === B && now.transcript_path === `/c/${B}.jsonl`, JSON.stringify(now));
  chk("A1 이름 · 초대 · 폴더는 그대로", ["label", "dir", "subpath", "auto_approve"].every((k) => now[k] === before[k]) && JSON.stringify(now.invites) === JSON.stringify(before.invites), JSON.stringify(now));
  let c = await carried(BOX);
  chk("A2 옛 대화만 담겼다", c[A] === true && c[B] === false, JSON.stringify(c));
  const threw = await st.switchSessionAi(BOX, ME, to(null, B, { harness: "codex" })).then(() => false, () => true);
  const kept = await st.getSessionState(BOX);
  chk("A7 가운데서 실패하면 그대로", threw && kept.harness === "claude" && kept.claude_session_id === B && kept.transcript_path === `/c/${B}.jsonl`, JSON.stringify(kept));
  await st.switchSessionAi(BOX, ME, to(C, B, { harness: "codex" }));
  chk("A8 앞선 원본을 오래된 순으로", JSON.stringify(await st.switchedFromFiles(C, ME)) === JSON.stringify([`/x/${A}.jsonl`, `/c/${B}.jsonl`]), JSON.stringify(await st.switchedFromFiles(C, ME)));
  chk("A8 남의 대화는 안 준다", (await st.switchedFromFiles(C, "__other__")).length === 0);
  c = await carried(BOX);
  chk("A3 두 번 바꾸면 앞의 둘이 담겼다", c[A] === true && c[B] === true && c[C] === false, JSON.stringify(c));
  await st.setClaudeSessionId(BOX, D, ME, null);
  await st.recordConvContinuation(BOX, D, C, ME);
  chk("A6 옮겨 이어 간 대화는 종전대로 이어 붙인다", (await carried(BOX))[C] === false);
  await st.markSessionSuperseded(BOX, NBOX);
  chk("A4 이미 이어진 세션은 못 바꾼다", (await st.switchSessionAi(BOX, ME, to(E, D))) === false);
  await st.upsertSessionState(row(NBOX, NODE));
  await st.setNodeSessionMap(NBOX, NODE, A, ME, `/x/${A}.jsonl`);
  await st.switchSessionAi(NBOX, ME, to(B, A, { nodeId: NODE }));
  chk("A5 노드 매핑도 새 대화", (await st.nodeSessionMapFor([NBOX])).get(NBOX)?.conv_uuid === B);
  await st.switchSessionAi(NBOX, ME, to(C, B, { nodeId: NODE, whole: false }));
  c = await carried(NBOX);
  chk("A8 말을 뺀 전환은 옛 대화를 남긴다", c[B] === false && c[C] === false && c[A] === true, JSON.stringify(c));
} finally { await cleanup(); await itemsPool.end(); }
console.log(`switch-ai.pg: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
