// ClickUp 반출의 푸시 메아리 기록 PG 통합 테스트 — 실제 Postgres 필요(기본 유닛 체인 밖).
//    npm run build && ITEMS_DATABASE_URL=… node src/connectors/clickup-push-echo.pg-test.mjs
//
//  ClickUp 은 fetch 스텁(가짜 ClickUp)으로 대신한다 — 실제 API 는 부르지 않는다. 이 시험 행이 아닌 요청은 모두 실패로 센다.
//  드레인(pushOutbox)은 created_at 순으로 뽑으므로 이 시험의 아웃박스 행을 2000년으로 깔고 limit 1 로 돌린다 —
//   DB 에 남은 다른 시험의 pending 행은 뽑히지 않는다.
//
//  사양 엣지 표(행마다 단언):
//   P1 create · 메아리 조회 성공 → 조회 시점에 이미 카드 좌표와 base 본문이 남아 있다(조회가 길어져 자식이 kill 돼도 다음 틱이
//      같은 카드를 또 만들지 않는다) · 끝나면 base 에 푸시 본문과 메아리 · 아웃박스 done · create 1회
//   P2 create · 메아리 조회 실패 → 좌표·base 는 남고 메아리만 없다 · done(반출은 성공)
//   P3 create · 좌표를 남긴 뒤 메아리를 남기기 전에 base 본문이 바뀌었다(인바운드가 그 사이 돌았다) → 메아리를 남기지 않는다
//      (메아리는 base 본문과 짝일 때만 — 짝이 아닌 메아리는 다음 인바운드에서 ClickUp 의 다른 본문을 우리 값으로 읽게 한다)
//   P4 create · 본문 null → 메아리 조회 0회 · 메아리 없음 · 좌표 기록
//   P5 update · 연결된 카드의 본문이 바뀌었다 → PUT 뒤에 조회 · base 에 새 본문과 그 메아리 · done
process.env.CLICKUP_API_TOKEN = "pk_echo_pg_test";
process.env.CLICKUP_CONTAINER_LIST_ID = "L_ECHO_PG_CONTAINER";
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { initAllSchemas } = await import(`${DIST}/boot/schemas.js`);
const { pushOutbox } = await import(`${DIST}/connectors/clickup-push.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const TAG = "__clickup_echo_pg__";
const TEAM = "T_ECHO_PG";
const OURS = "## 첫 지시(원문)\n\n- 영업일 테이블 있어?\n<!-- lively:auto-created-from-first-prompt -->";
// ClickUp 이 PUT/POST 로 받은 markdown_description 을 다시 써서 저장하는 방언의 대역(`<` 앞 역슬래시).
const dialect = (md) => md.replace(/</g, "\\<");

// ── 가짜 ClickUp ──
const calls = [];        // { method, path }
const unexpected = [];   // 이 시험 행이 아닌 요청
const cards = new Map(); // task id → { md }
let seq = 0;
let onEchoGet = null;    // 메아리 조회(GET /task/:id) 순간에 부르는 갈고리
let echoGetFails = false;
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const path = u.pathname.replace(/^\/api\/v2/, "");
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, path });
  let m;
  if (method === "GET" && path === "/team") return json(200, { teams: [{ id: TEAM, members: [] }] });
  if (method === "GET" && (m = path.match(/^\/list\/([^/]+)$/))) return json(200, { id: m[1], name: "c", space: { id: "S_ECHO_PG" }, statuses: [] });
  if (method === "GET" && path === "/space/S_ECHO_PG") return json(200, { id: "S_ECHO_PG", statuses: [] });
  if (method === "POST" && /^\/list\/[^/]+\/task$/.test(path) && String(body?.name ?? "").startsWith(TAG)) {
    const id = `CU_ECHO_PG_${++seq}`;
    cards.set(id, { md: body.markdown_description == null ? "" : dialect(body.markdown_description) });
    return json(200, { id, url: `https://app.clickup.com/t/${id}` });
  }
  if ((m = path.match(/^\/task\/([^/]+)$/)) && cards.has(m[1])) {
    const card = cards.get(m[1]);
    if (method === "PUT") {
      if (body?.markdown_description != null) card.md = dialect(body.markdown_description);
      return json(200, { id: m[1] });
    }
    if (method === "GET") {
      if (onEchoGet) await onEchoGet(m[1]);
      if (echoGetFails) return json(500, { err: "boom" });
      return json(200, { id: m[1], markdown_description: card.md, description: "", text_content: "" });
    }
  }
  unexpected.push(`${method} ${path}`);
  return json(500, { err: "이 시험 행이 아닌 요청" });
};

const q = (sql, p) => itemsPool.query(sql, p);
const rowOf = async (id) => (await q(`SELECT external_system, external_instance, external_id, external_base FROM project WHERE id=$1`, [id])).rows[0];
const outboxDone = async (id) => (await q(`SELECT done_at IS NOT NULL AS done FROM external_outbox WHERE entity_id=$1 AND system='clickup' ORDER BY id DESC LIMIT 1`, [id])).rows[0]?.done === true;
const mkNative = async (name, description) => (await q(
  `INSERT INTO project(level, name, description, status, status_category, created_by) VALUES('project',$1,$2,'active','unstarted',$3) RETURNING id`,
  [`${TAG} ${name}`, description, TAG])).rows[0].id;
// 이 시험의 아웃박스 행만 뽑히게 2000년으로 깐다(드레인은 created_at 순 · limit 1). 먼저 넣은 이 시험의 다른 행은 닫는다.
const enqueue = async (id) => {
  await q(`UPDATE external_outbox SET done_at=now() WHERE done_at IS NULL AND system='clickup'
            AND entity_id IN (SELECT id FROM project WHERE created_by=$1)`, [TAG]);
  await q(`INSERT INTO external_outbox(entity_id, system, op, created_at) VALUES($1,'clickup','upsert','2000-01-01T00:00:00Z')`, [id]);
};
const drain = async () => {
  const from = calls.length;
  const res = await pushOutbox({ limit: 1 });
  return { res, calls: calls.slice(from) };
};
const cleanup = async () => {
  await q(`DELETE FROM external_outbox WHERE entity_id IN (SELECT id FROM project WHERE created_by=$1)`, [TAG]);
  await q(`DELETE FROM project WHERE created_by=$1`, [TAG]);
};

try {
  await initAllSchemas({ quiet: true });
  await cleanup();

  // P1 — create · 메아리 조회 성공
  {
    const id = await mkNative("p1", OURS);
    await enqueue(id);
    let atEcho = null;
    onEchoGet = async () => { atEcho = await rowOf(id); };
    const { res, calls: c } = await drain();
    onEchoGet = null;
    const r = await rowOf(id);
    const created = r.external_id;
    chk("P1 배선: 가짜 ClickUp 에 create 1회 · 메아리 조회 1회",
      c.filter((x) => x.method === "POST").length === 1 && c.filter((x) => x.method === "GET" && x.path === `/task/${created}`).length === 1,
      JSON.stringify({ res, c }));
    chk("P1 메아리 조회 순간에 카드 좌표가 이미 남아 있다(조회 중 kill 돼도 다음 틱이 카드를 또 만들지 않는다)",
      atEcho?.external_system === "clickup" && atEcho?.external_id === created && atEcho?.external_base?.description === OURS,
      JSON.stringify({ atEcho, created }));
    chk("P1 끝나면 base 에 푸시 본문과 메아리 · 아웃박스 done",
      r.external_base?.description === OURS && r.external_base?.description_echo === dialect(OURS) && await outboxDone(id) && res.pushed === 1,
      JSON.stringify({ r, res }));
  }

  // P2 — create · 메아리 조회 실패
  {
    const id = await mkNative("p2", OURS);
    await enqueue(id);
    echoGetFails = true;
    const { res } = await drain();
    echoGetFails = false;
    const r = await rowOf(id);
    chk("P2 조회 실패 → 좌표·base 는 남고 메아리만 없다 · done",
      !!r.external_id && r.external_base?.description === OURS && r.external_base?.description_echo == null && await outboxDone(id) && res.pushed === 1,
      JSON.stringify({ r, res }));
  }

  // P3 — create · 좌표를 남긴 뒤 메아리 전에 base 본문이 바뀌었다(인바운드 모사)
  {
    const id = await mkNative("p3", OURS);
    await enqueue(id);
    const MOVED = "인바운드가 그 사이 채택한 ClickUp 본문";
    onEchoGet = async () => {
      await q(`UPDATE project SET external_base = jsonb_set(external_base, '{description}', to_jsonb($2::text)) WHERE id=$1`, [id, MOVED]);
    };
    await drain();
    onEchoGet = null;
    const r = await rowOf(id);
    chk("P3 base 본문이 바뀌었으면 메아리를 남기지 않는다(짝이 아니다) · 바뀐 base 본문 유지",
      r.external_base?.description === MOVED && r.external_base?.description_echo == null,
      JSON.stringify(r));
  }

  // P4 — create · 본문 null
  {
    const id = await mkNative("p4", null);
    await enqueue(id);
    const { res, calls: c } = await drain();
    const r = await rowOf(id);
    chk("P4 본문 null → 메아리 조회 0회 · 메아리 없음 · 좌표 기록",
      !!r.external_id && c.filter((x) => x.method === "GET" && x.path.startsWith("/task/")).length === 0
        && r.external_base?.description_echo == null && await outboxDone(id) && res.pushed === 1,
      JSON.stringify({ r, c, res }));
  }

  // P5 — update · 연결된 카드의 본문이 바뀌었다
  {
    const OLD = "옛 본문 <b>";
    const NEW = "고친 본문 <!-- 표식 -->";
    const ext = "CU_ECHO_PG_LINKED";
    cards.set(ext, { md: dialect(OLD) });
    const id = (await q(
      `INSERT INTO project(level, name, description, status, status_category, created_by, external_system, external_instance, external_id, external_base)
       VALUES('project',$1,$2,'active','unstarted',$3,'clickup',$4,$5,$6::jsonb) RETURNING id`,
      [`${TAG} p5`, NEW, TAG, TEAM, ext,
       JSON.stringify({ name: `${TAG} p5`, description: OLD, description_echo: dialect(OLD), status_category: "unstarted" })])).rows[0].id;
    await enqueue(id);
    let putBeforeEcho = null;
    onEchoGet = async () => { putBeforeEcho = calls.some((x) => x.method === "PUT" && x.path === `/task/${ext}`); };
    const { res } = await drain();
    onEchoGet = null;
    const r = await rowOf(id);
    chk("P5 PUT 뒤에 조회한 저장값이 base 의 메아리 · 새 본문 · done",
      putBeforeEcho === true && r.external_base?.description === NEW && r.external_base?.description_echo === dialect(NEW)
        && await outboxDone(id) && res.pushed === 1,
      JSON.stringify({ putBeforeEcho, r, res }));
  }

  chk("배선: 이 시험 행이 아닌 요청 0건", unexpected.length === 0, JSON.stringify(unexpected));
} catch (e) {
  bad("예외", e?.stack ?? String(e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
