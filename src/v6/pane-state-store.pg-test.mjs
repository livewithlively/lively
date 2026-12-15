// 곁칸 상태 저장(#6256) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖 · CI 는 run-tests --pg 가 자동 수집).
//  로컬: npm run build && ITEMS_DATABASE_URL=… node src/v6/pane-state-store.pg-test.mjs (스키마는 initAllSchemas 로 먼저)
//
// 왜 이 계층인가: 이 절의 판정은 전부 **DB 가 무엇을 돌려주나** 에 있다 — 항목 upsert(ON CONFLICT 가 tenant_id 를 낀 복합 키를 찾나),
//  한 트랜잭션의 set+del, «오래 안 쓴 것부터» 접기(updated_at 순서), 멤버 격리, jsonb 를 지나 돌아온 값.
//  목 풀로는 SQL 한 줄을 지워도 초록이다. 그래서 **부작용을 SELECT 로 되읽어** 판정한다.
//
//  엣지 표(요청 #6256 — 곁칸에 열린 앱 · 탭이 기기 간에 공유돼야 한다):
//   E1 행이 없는 멤버 — 조회는 빈 판 · saved:false
//   E2 넣기 — 저장소 × 키 한 행씩 · 조회는 같은 값(jsonb 를 지나도) · saved:true
//   E3 ★다시 넣기는 그 행만 바꾼다(ON CONFLICT 복합 키) — 다른 항목 · 다른 저장소는 그대로(두 기기가 서로 다른 항목을 고친다)
//   E4 한 요청의 set + del — 지울 것은 지우고 넣을 것은 넣는다 · 없는 키 지우기는 0건(오류 아님)
//   E5 ★규격 밖 값은 DB 에 안 들어간다(javascript: 주소) · dropped 로 센다
//   E6 ★상한 — 넘치면 오래 안 쓴 항목부터 접는다(이번에 고친 항목은 남는다)
//   E7 멤버 격리 — 다른 사람의 행은 안 보이고 안 지워진다
//   E8 조회 순서 — 저장소 안에서 오래 안 쓴 것부터(화면의 상한이 앞부터 접는다)
//   E9 읽을 때도 거른다 — 손으로 넣은 규격 밖 행은 조회에 안 실린다
//   E10 아무것도 안 바뀐 저장은 set·deleted 가 0 이다(capability 가 «바뀌었다» 를 밀지 않는 근거)
//   ★E11 새 id 로 이어진 세션 — 옛 id 의 웹 주소 · 뷰어 파일 · 뷰어 탭 목록이 새 id 로(꼬리 #n 그대로) · 옛 항목은 남는다
//   ★E12 이름 앞이 같은 다른 세션은 안 옮긴다 · 세션 밖 저장소(지식 문서 · 배치)는 그대로   E13 새 id 에 이미 적힌 항목은 덮지 않는다
//   ★E14 그 세션을 본 모든 사람의 것 — 사람마다 제 값   E15 같은 id · 규격 밖 id · 빈 id · 옮길 것 없음 → 아무것도 안 쓴다
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const store = await import(`${DIST}/v6/pane-state-store.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

const A = "__panestate_pg_a__", B = "__panestate_pg_b__";
const rows = async (m) => (await itemsPool.query(`SELECT store, k, v FROM member_pane_state WHERE member_id = $1 ORDER BY store, k`, [m])).rows;
const cleanup = () => itemsPool.query(`DELETE FROM member_pane_state WHERE member_id = ANY($1::text[])`, [[A, B]]);
const LAY = { main: ["sessions"], side: ["console", "files", "web", "web#2"], bottom: [], pin: [] };

try {
  await cleanup();

  {
    const r = await store.getPaneState(A);
    chk("E1 행이 없는 멤버 — 빈 판 · saved:false", same(r, { entries: {}, saved: false }), JSON.stringify(r));
  }

  {
    const r = await store.patchPaneState(A, { set: { layout: { "p:7": LAY }, web: { "box-a": "https://a.com/1", "box-a#2": "https://b.com/" }, act: { "box-a": { side: "web#2" } } } });
    const g = await store.getPaneState(A);
    chk("E2 넣기 — 넣은 항목 수 · 조회는 같은 값 · saved:true",
      r.ok === true && r.set === 4 && g.saved === true
        && same(g.entries, { layout: { "p:7": LAY }, web: { "box-a": "https://a.com/1", "box-a#2": "https://b.com/" }, act: { "box-a": { side: "web#2" } } }),
      JSON.stringify({ r, g }));
  }

  {
    await store.patchPaneState(A, { set: { web: { "box-a": "https://a.com/2" } } });
    const g = await store.getPaneState(A);
    const n = (await rows(A)).length;
    chk("★E3 다시 넣기는 그 행만 — 같은 키 한 행(복합 키 ON CONFLICT) · 다른 항목 · 다른 저장소는 그대로",
      n === 4 && g.entries.web["box-a"] === "https://a.com/2" && g.entries.web["box-a#2"] === "https://b.com/" && same(g.entries.layout, { "p:7": LAY }),
      JSON.stringify({ n, g }));
  }

  {
    const r = await store.patchPaneState(A, { set: { viewer: { "box-a": "docs/a.md" } }, del: { web: ["box-a#2", "box-zz"], act: ["box-a"] } });
    const g = await store.getPaneState(A);
    chk("E4 set + del 한 요청 — 지울 것만 지우고(없는 키는 0건) 넣을 것은 넣는다",
      r.set === 1 && r.deleted === 2 && !("box-a#2" in g.entries.web) && !g.entries.act && g.entries.viewer["box-a"] === "docs/a.md",
      JSON.stringify({ r, g }));
  }

  {
    const r = await store.patchPaneState(A, { set: { web: { evil: "javascript:alert(document.cookie)" }, nope: { x: 1 } } });
    const db = (await rows(A)).filter((x) => x.k === "evil");
    chk("★E5 규격 밖 값은 DB 에 안 들어간다 · dropped 로 센다 · 넣은 것 0",
      db.length === 0 && r.set === 0 && r.dropped?.web === 1 && r.dropped?.nope === 1, JSON.stringify({ r, db }));
  }

  {
    //  layout 상한 400 — 한 번에 405 를 넣으면(같은 now()) 키 순서로 5개가 접힌다. 그 뒤 한 항목을 다시 넣고 하나를 더 넣으면
    //   «오래 안 쓴 것» 이 접힌다 — 방금 고친 항목은 남는다.
    await cleanup();
    const many = Object.fromEntries(Array.from({ length: 405 }, (_, i) => [`p:${1000 + i}`, LAY]));
    const r1 = await store.patchPaneState(A, { set: { layout: many } });
    const n1 = (await rows(A)).length;
    await new Promise((z) => setTimeout(z, 20));
    const keepKey = (await itemsPool.query(`SELECT k FROM member_pane_state WHERE member_id = $1 ORDER BY updated_at, k LIMIT 1`, [A])).rows[0].k;
    await store.patchPaneState(A, { set: { layout: { [keepKey]: { ...LAY, side: ["console"] } } } });
    await new Promise((z) => setTimeout(z, 20));
    const r2 = await store.patchPaneState(A, { set: { layout: { "p:9999": LAY } } });
    const left = new Set((await rows(A)).map((x) => x.k));
    chk("★E6 상한 — 넘치면 오래 안 쓴 것부터 접고, 방금 고친 항목 · 새 항목은 남는다",
      r1.pruned === 5 && n1 === 400 && r2.pruned === 1 && left.size === 400 && left.has(keepKey) && left.has("p:9999"),
      JSON.stringify({ r1: r1.pruned, n1, r2: r2.pruned, size: left.size, keep: left.has(keepKey), fresh: left.has("p:9999") }));
  }

  {
    await cleanup();
    await store.patchPaneState(A, { set: { web: { s: "https://a.com/" } } });
    await store.patchPaneState(B, { set: { web: { s: "https://b.com/" } } });
    await store.patchPaneState(B, { del: { web: ["s"] } });
    const ga = await store.getPaneState(A);
    chk("E7 멤버 격리 — 다른 사람의 같은 키는 따로이고, 그 사람의 지우기가 내 행을 안 지운다",
      ga.entries.web?.s === "https://a.com/" && (await rows(B)).length === 0, JSON.stringify(ga));
  }

  {
    await cleanup();
    await store.patchPaneState(A, { set: { web: { s3: "https://3.com/" } } });
    await new Promise((z) => setTimeout(z, 15));
    await store.patchPaneState(A, { set: { web: { s1: "https://1.com/" } } });
    await new Promise((z) => setTimeout(z, 15));
    await store.patchPaneState(A, { set: { web: { s2: "https://2.com/" } } });
    const g = await store.getPaneState(A);
    chk("E8 조회 순서 — 저장소 안에서 오래 안 쓴 것부터", JSON.stringify(Object.keys(g.entries.web)) === JSON.stringify(["s3", "s1", "s2"]), JSON.stringify(g.entries.web));
  }

  {
    await itemsPool.query(`INSERT INTO member_pane_state(member_id, store, k, v) VALUES ($1, 'web', 'hand', '"javascript:alert(1)"'::jsonb), ($1, 'mystery', 'x', '1'::jsonb)`, [A]);
    const g = await store.getPaneState(A);
    chk("E9 읽을 때도 거른다 — 손으로 넣은 규격 밖 행은 조회에 안 실린다", !("hand" in (g.entries.web || {})) && !g.entries.mystery, JSON.stringify(g.entries));
  }

  {
    const r = await store.patchPaneState(A, { set: { web: { bad: "data:text/html,x" } }, del: { web: ["never-was"] } });
    chk("E10 아무것도 안 바뀐 저장 — set 0 · deleted 0(«바뀌었다» 를 밀지 않는다)", r.set === 0 && r.deleted === 0, JSON.stringify(r));
  }

  //  ── 새 id 로 이어진 세션(#6256 후속, 상민님 2026-12-15 «회수된 세션이 새 id로 이어질 때 곁칸 기억(웹 주소 등)을 함께 옮기는 수정도 해») ──
  {
    await cleanup();
    const OLD = "box-x-1", NEW = "box-x-9";
    await store.patchPaneState(A, { set: {
      web: { [OLD]: "https://a.example/", [`${OLD}#2`]: "https://b.example/", "box-x-12": "https://not-mine.example/", "box-x-1x": "https://nope.example/" },
      viewer: { [`${OLD}#3`]: "docs/a.md" }, viewers: { [OLD]: ["editor#3"] }, act: { [OLD]: { side: "web#2" } },
      kdoc: { "7:kdoc#2": { n: "some-doc" } }, layout: { "p:7": LAY },
    } });
    await store.patchPaneState(B, { set: { web: { [OLD]: "https://b-own.example/" } } });
    await store.patchPaneState(A, { set: { act: { [NEW]: { side: "console" } } } });   // 이어진 세션에서 이미 고친 것
    await itemsPool.query(`INSERT INTO member_pane_state(member_id, store, k, v) VALUES ($1, 'layout', $2, '{}'::jsonb)`, [A, OLD]);   // 세션 밖 저장소에 손으로 넣은 세션 열쇠
    const r = await store.carryPaneStateToSession(OLD, NEW);
    const ga = (await store.getPaneState(A)).entries, gb = (await store.getPaneState(B)).entries;
    chk("★E11 옛 id 의 웹 주소 · 뷰어 파일 · 뷰어 탭 목록이 새 id 로(열쇠 꼬리 #n 그대로) · 옛 항목은 남는다",
      ga.web[NEW] === "https://a.example/" && ga.web[`${NEW}#2`] === "https://b.example/" && ga.viewer[`${NEW}#3`] === "docs/a.md"
        && same(ga.viewers[NEW], ["editor#3"]) && ga.web[OLD] === "https://a.example/" && same(ga.viewers[OLD], ["editor#3"]),
      JSON.stringify(ga));
    chk("★E12 이름이 앞이 같은 다른 세션(box-x-12 · box-x-1x)은 안 옮긴다 · 세션 밖 저장소(지식 문서 · 배치)도 그대로",
      !("box-x-92" in ga.web) && !("box-x-9x" in ga.web) && same(Object.keys(ga.kdoc), ["7:kdoc#2"]) && same(Object.keys(ga.layout), ["p:7"])
        && (await itemsPool.query(`SELECT 1 FROM member_pane_state WHERE member_id = $1 AND store = 'layout' AND k = $2`, [A, NEW])).rowCount === 0,
      JSON.stringify({ web: Object.keys(ga.web), kdoc: ga.kdoc, layout: Object.keys(ga.layout) }));
    chk("E13 새 id 에 이미 적힌 항목은 덮지 않는다(이어진 세션에서 고친 켜 둔 탭)", same(ga.act[NEW], { side: "console" }), JSON.stringify(ga.act));
    chk("★E14 그 세션을 본 모든 사람의 것 — 사람마다 제 값으로 · 옮긴 사람 둘 · 줄 수",
      gb.web[NEW] === "https://b-own.example/" && same([...r.members].sort(), [A, B].sort()) && r.copied === 5,
      JSON.stringify({ r, gb }));
  }

  {
    const before = (await rows(A)).length;
    const r1 = await store.carryPaneStateToSession("box-x-1", "box-x-1");
    const r2 = await store.carryPaneStateToSession("box-x-1", "bad id<");
    const r3 = await store.carryPaneStateToSession("", "box-x-7");
    const r4 = await store.carryPaneStateToSession("box-none", "box-x-8");
    chk("E15 같은 id · 규격 밖 id · 빈 id · 옮길 것 없음 → 아무것도 안 쓴다", r1.copied === 0 && r2.copied === 0 && r3.copied === 0 && r4.copied === 0 && r4.members.length === 0
      && (await rows(A)).length === before, JSON.stringify({ r1, r2, r3, r4 }));
  }
} catch (e) {
  bad("예외", e && e.stack || String(e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}
console.log(`\n${pass} 통과 · ${fail} 실패`);
if (fail) process.exit(1);
