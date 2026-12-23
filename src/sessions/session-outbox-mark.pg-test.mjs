// 아웃박스 결말 SQL(#4697 T7) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖).
//  CI 의 services:postgres 잡에서, 또는 로컬에서 수동 실행:
//    npm run build && node --env-file=.env src/sessions/session-outbox-mark.pg-test.mjs
//
// 왜 이 계층인가: 배달 결말을 새기는 UPDATE(session-outbox.ts mark)는 **모든 프롬프트 배달**이 지나는 자리다. 이 SQL 이 틀리면
//  (문법 · 타입 · 칸 이름) 배달 루프가 결말마다 던져 사람의 말이 하나도 안 간다 — 목 풀로는 SQL 문자열이 무엇이든 초록이다.
//  그래서 실제 표에 행을 넣고 결말을 새긴 뒤 **부작용을 SELECT 로 되읽어** 판정한다. 측정 값(기다린 시간 · 들고 있던 시간 · 답 문장)은
//  DB 의 now() 로 재므로 그것도 여기서만 진짜로 본다.
//
//  사양·엣지 표: 작업 스크래치 spec.md E10.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { markOutboxRowForTest: mark, settleLateEcho, cancelOutbox } = await import(`${DIST}/sessions/session-outbox.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const SID = "box-__pgtest-outbox-mark";
const cleanup = () => itemsPool.query(`DELETE FROM org_session_outbox WHERE session_id = $1`, [SID]);
/** 큐에 든 지 ageSec 초 된 행 하나 — stalledSec 이 있으면 그만큼 전부터 못 닿던 행. */
async function put(seq, text, { ageSec = 5, stalledSec = null, kind = "prompt" } = {}) {
  const r = await itemsPool.query(
    `INSERT INTO org_session_outbox(session_id, seq, text, status, kind, created_at, stalled_since)
     VALUES ($1, $2, $3, 'queued', $4, now() - make_interval(secs => $5), CASE WHEN $6::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $6::float8) END)
     RETURNING id`, [SID, seq, text, kind, ageSec, stalledSec]);
  return Number(r.rows[0].id);
}
const read = async (id) => (await itemsPool.query(`SELECT status, last_error, delivered_at FROM org_session_outbox WHERE id = $1`, [id])).rows[0];

try {
  await cleanup();

  // ── E10a delivered — 상태·delivered_at 이 새겨지고, 측정은 DB 시계로 잰 기다린 시간·들고 있던 시간·답 문장 ──
  {
    const id = await put(1, "앞서 물은 ‹가장 좋아하는 색은?›에 대한 답: ‹파랑›\n(이 세션은 질문에 답을 기다리다 꺼졌다가 다시 열렸어요.)", { ageSec: 7, stalledSec: 4 });
    const m = await mark(id, "delivered");
    const r = await read(id);
    chk("E10a delivered — 상태·delivered_at 을 새긴다", r.status === "delivered" && r.last_error === null && !!r.delivered_at, JSON.stringify(r));
    chk("E10a 측정 — 기다린 시간(≈7초)·들고 있던 시간(≈4초)·답 문장 · 글은 안 싣는다",
      m && m.status === "delivered" && m.sessionId === SID && m.seq === 1 && m.kind === "prompt"
        && m.waitMs >= 6500 && m.waitMs < 60_000 && m.heldMs >= 3500 && m.heldMs < m.waitMs && m.answer === true
        && !JSON.stringify(m).includes("파랑"),
      JSON.stringify(m));
  }

  // ── E10b sending — 상태만 바꾸고 측정은 없다(결말이 아니다) ──
  {
    const id = await put(2, "다음 일을 해 줘");
    const m = await mark(id, "sending");
    const r = await read(id);
    chk("E10b sending — 상태만 바뀌고 측정 줄은 없다", r.status === "sending" && !r.delivered_at && m === null, JSON.stringify({ r, m }));
    // ── E10c 이어서 failed(사유) — 사유가 새겨지고 측정에 실린다 · 막힌 적 없으면 heldMs 없음 · 답 문장 아님 ──
    const m2 = await mark(id, "failed", "send: host-unknown");
    const r2 = await read(id);
    chk("E10c failed — 사유를 새기고 측정에 싣는다 · 막힌 적이 없으면 들고 있던 시간 칸이 없다 · 답 문장 아님",
      r2.status === "failed" && r2.last_error === "send: host-unknown" && !r2.delivered_at
        && m2 && m2.status === "failed" && m2.error === "send: host-unknown" && !("heldMs" in m2) && !("answer" in m2),
      JSON.stringify({ r2, m2 }));
  }

  // ── E10d sent(설정 명령) — delivered_at 은 안 새기고 측정은 남는다 ──
  {
    const id = await put(3, "/model opus", { kind: "control" });
    const m = await mark(id, "sent", "control-no-echo");
    const r = await read(id);
    chk("E10d sent — delivered_at 은 그대로(없음) · 측정은 남는다", r.status === "sent" && !r.delivered_at && m && m.kind === "control" && m.error === "control-no-echo",
      JSON.stringify({ r, m }));
  }

  // ── E10e 없는 행 — 던지지 않고 측정도 없다 ──
  {
    let threw = null, m;
    try { m = await mark(-12345, "delivered"); } catch (e) { threw = e; }
    chk("E10e 없는 행 — 던지지 않고 측정 줄도 없다", threw === null && m === null, String(threw));
  }

  // ── #4819 늦은 에코 — «쳤는데 15초 안에 못 봤다» 행을, 기록에서 그 말을 찾은 뒤 바로잡는 UPDATE(settleLateEcho) ──
  //  목 풀로는 조건(상태·사유·종류의 OR 묶음)·timestamptz 변환·COALESCE 가 무엇이든 초록이다 — 실제 표에서 되읽어 판정한다.
  //  사양·엣지 표: 지식 outbox-late-echo-false-unconfirmed-4819 §사양 P7(바로잡기 · 그새 사람이 고른 것은 안 건드림).
  {
    const at = "2026-10-16T07:59:07.361Z";
    const settled = async (seq, status, lastError, { kind = "prompt", sid = SID, when = at } = {}) => {
      const id = await put(seq, `늦은 에코 ${seq}`, { kind });
      await itemsPool.query(`UPDATE org_session_outbox SET status=$2, last_error=$3 WHERE id=$1`, [id, status, lastError]);
      return { id, ok: await settleLateEcho(sid, id, when), r: await read(id) };
    };
    const a = await settled(11, "sent", "echo-unconfirmed");
    chk("L1 sent·echo-unconfirmed → 전달됨·echo-late · delivered_at = 기록 줄의 시각",
      a.ok === true && a.r.status === "delivered" && a.r.last_error === "echo-late" && new Date(a.r.delivered_at).toISOString() === at, JSON.stringify(a));
    const b = await settled(12, "failed", "send: host-unknown");
    chk("L2 failed·send: host-unknown → 전달됨·echo-late", b.ok === true && b.r.status === "delivered" && b.r.last_error === "echo-late", JSON.stringify(b));
    for (const [seq, st, err, kind] of [[13, "queued", null, "prompt"], [14, "failed", "not-ready", "prompt"], [15, "sent", "echo-unreadable", "prompt"], [16, "sent", "echo-unconfirmed", "control"]]) {
      const c = await settled(seq, st, err, { kind });
      chk(`L3 ${st}·${err}·${kind} 는 건드리지 않는다(사람이 다시 보내기를 골랐거나 · 치지도 않았거나 · 설정 명령)`,
        c.ok === false && c.r.status === st && c.r.last_error === err && !c.r.delivered_at, JSON.stringify(c));
    }
    const d = await settled(17, "sent", "echo-unconfirmed", { when: null });
    chk("L4 기록 줄 시각을 모르면 delivered_at 은 지금",
      d.ok === true && d.r.status === "delivered" && Math.abs(Date.now() - new Date(d.r.delivered_at).getTime()) < 60_000, JSON.stringify(d));
    const e = await settled(18, "sent", "echo-unconfirmed", { sid: SID + "-다른" });
    chk("L5 다른 세션 id 로는 바뀌지 않는다", e.ok === false && e.r.status === "sent" && e.r.last_error === "echo-unconfirmed", JSON.stringify(e));
  }

  // ── #5835 사람의 취소 — queued·sending 의 사람 말만 지운다(cancelOutbox) ──
  //  목 풀로는 `$2::bigint[] IS NULL OR id = ANY(…)` 의 타입·NULL 처리와 «무엇이 지워졌나» 가 무엇이든 초록이다 — 실제 표에서 되읽어 판정한다.
  //  엣지 표:
  //   K1 ids 없음           → 그 세션의 queued·sending 사람 말 전부 · 지운 행(id·text)을 돌려준다 · typed=false(이 프로세스가 친 적 없다)
  //   K2 끝난 행·설정 명령    → delivered · sent · failed · control(sending) 은 그대로
  //   K3 다른 세션의 행      → 그대로
  //   K4 ids 지정           → 그 행만(같은 세션의 다른 대기 행은 그대로) · 남의 세션 id 를 섞어도 그 행은 그대로
  //   K5 typedOnly          → 이 프로세스가 치기 시작한 행이 없으면 아무것도 안 지운다(입력창을 기다리는 말은 터미널 Esc 로 지우지 않는다)
  //   K6 빈 ids · 틀린 값    → 아무것도 안 지운다(«전부» 로 넓어지지 않는다)
  {
    await cleanup();
    const OTHER = SID + "-다른";
    const exists = async (id) => (await itemsPool.query(`SELECT 1 FROM org_session_outbox WHERE id=$1`, [id])).rowCount === 1;
    const putAs = async (seq, status, { kind = "prompt", sid = SID, err = null } = {}) => {
      const r = await itemsPool.query(
        `INSERT INTO org_session_outbox(session_id, seq, text, status, kind, last_error) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [sid, seq, `취소 시험 ${seq}`, status, kind, err]);
      return Number(r.rows[0].id);
    };
    try {
      //  K5·K6 — 먼저(행이 다 있는 동안) 잰다.
      const q0 = await putAs(21, "queued"), s0 = await putAs(22, "sending");
      const t = await cancelOutbox(SID, { typedOnly: true });
      chk("K5 typedOnly — 친 행이 없으면 아무것도 안 지운다", t.length === 0 && await exists(q0) && await exists(s0), JSON.stringify(t));
      const t2 = await cancelOutbox(SID, { ids: [q0, s0], typedOnly: true });
      chk("K5 typedOnly + ids — 친 적 없는 행은 ids 로 지목해도 안 지운다", t2.length === 0 && await exists(q0) && await exists(s0), JSON.stringify(t2));
      const none = await cancelOutbox(SID, { ids: [] });
      const junk = await cancelOutbox(SID, { ids: [0, -3, Number.NaN] });
      chk("K6 빈 ids · 틀린 값 — «전부» 로 넓어지지 않는다", none.length === 0 && junk.length === 0 && await exists(q0) && await exists(s0), JSON.stringify({ none, junk }));

      //  K4 — ids 지정.
      const foreign = await putAs(1, "queued", { sid: OTHER });
      const one = await cancelOutbox(SID, { ids: [s0, foreign] });
      chk("K4 ids 지정 — 그 행만 지우고 돌려준다(같은 세션의 다른 대기 행 · 남의 세션 행은 그대로)",
        one.length === 1 && one[0].id === s0 && one[0].text === "취소 시험 22" && one[0].typed === false && !(await exists(s0)) && await exists(q0) && await exists(foreign), JSON.stringify(one));

      //  K1·K2·K3 — ids 없음.
      const s1 = await putAs(23, "sending");
      const keep = [await putAs(24, "delivered"), await putAs(25, "sent", { err: "echo-unconfirmed" }), await putAs(26, "failed", { err: "not-ready" }),
        await putAs(27, "sending", { kind: "control" }), await putAs(28, "queued", { kind: "control" })];
      const all = await cancelOutbox(SID);
      chk("K1 ids 없음 — queued·sending 사람 말 전부를 지우고 돌려준다",
        all.map((x) => x.id).sort((a, b) => a - b).join() === [q0, s1].sort((a, b) => a - b).join() && !(await exists(q0)) && !(await exists(s1)), JSON.stringify(all));
      const kept = await Promise.all(keep.map(exists));
      chk("K2 끝난 행(delivered·sent·failed)과 설정 명령(control)은 그대로", kept.every(Boolean), JSON.stringify(kept));
      chk("K3 다른 세션의 행은 그대로", await exists(foreign), "");
    } finally {
      await itemsPool.query(`DELETE FROM org_session_outbox WHERE session_id = $1`, [OTHER]).catch(() => {});
    }
  }

  // ── E11 옮긴 세션(#6704) — 이쪽 tmux 에서 찾지 않고 그 컴퓨터로 보낸다. 옮기는 사이면 그대로 둔다 ──
  {
    await cleanup();
    const { kickOutbox } = await import(`${DIST}/sessions/session-outbox.js`), { registerGatewayCapabilities } = await import(`${DIST}/sessions/gateway-capabilities.js`);
    const to = []; let at = null, moved = "pc-1";
    registerGatewayCapabilities({ trackedSession: { at: async () => at, movedTo: async () => moved, deliver: async (sid, node) => { to.push([sid, node]); }, lost: async () => {}, leaving: async () => [] } });
    const kicked = async () => { to.length = 0; kickOutbox(SID); await new Promise((r) => setTimeout(r, 400)); return to.slice(); };
    const id = await put(1, "옮기는 사이 온 말");
    chk("E11a 중앙이 이어받기로 맡아 둔 세션이 아니어도, 옮긴 적이 있으면 그 컴퓨터로 보낸다", JSON.stringify(await kicked()) === JSON.stringify([[SID, "pc-1"]]), JSON.stringify(to));
    at = { node: "pc-2" };
    chk("E11b 맡아 둔 세션이면 맡긴 컴퓨터로", JSON.stringify(await kicked()) === JSON.stringify([[SID, "pc-2"]]), JSON.stringify(to));
    at = "moving";
    chk("E11c 옮기는 사이에는 어디로도 보내지 않고 기다린다", (await kicked()).length === 0 && (await read(id)).status === "queued", JSON.stringify(await read(id)));
  }
} catch (e) {
  bad("예외", e?.stack || String(e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} ok · ${fail} fail`);
process.exit(fail ? 1 : 0);
