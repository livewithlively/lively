// 하루 안에 읽은 파일은 고친 뒤 한 시간 동안 그대로일 때 다시 읽는다(#6131). 배치를 고르는 두 자리와 남은 수가 같은 답을 내는지 실제 행으로 본다.
//  실제 Postgres 가 필요하다. CI 의 pg 잡이 돌리고, 로컬에서는 이렇게 돌린다:
//    npm run build && ITEMS_DATABASE_URL=... node apps/builtin/distill/server/distill/settling-file.pg-test.mjs
//
//  왜: 저장할 때마다 다시 읽어, 하루에 한 문서를 16번 읽은 날이 있었다(2026-12-23 우리 워크스페이스).
//
//  사양 — ROWS 한 줄이 한 경우다. [이름, 들어온 곳, 바뀐 지 몇 분, 읽은 기록들, 업무가 내나, 업무 없는 자리에서 내나, 기다린다고 세나]
//   읽은 기록: ks 지식에 이어짐 · re 이었지만 다 다루지 못함 · me 이 업무가 봄 · other 다른 업무가 봄 · none 담당 없이 봄. 뒤의 수는 몇 분 전인가다.
import assert from "node:assert/strict";
const DIST = new URL("../../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
await (await import(`${DIST}/apps/builtin-servers.js`)).loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
const D = await import(`${DIST}/builtin-apps/distill/server/distill/distiller.js`);
const { upsertDistiller } = await import(`${DIST}/builtin-apps/distill/server/distill/distiller-store.js`);
const { runDistillHeadless } = await import(`${DIST}/builtin-apps/distill/server/jobs/distill.js`);

let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const q = async (sql, v = []) => (await itemsPool.query(sql, v)).rows;

const KIND = "settlepg", LANE = "settlepg-lane", OTHER = "settlepg-other", DOC = "settlepg-doc", H3 = 180;
const ROWS = [
  ["새 파일", "local", 0, {}, true, true, false],
  ["지식이 된 파일을 방금 고침", "local", 0, { ks: H3 }, false, false, true],
  ["59분 전에 고침", "local", 59, { ks: H3 }, false, false, true],
  ["61분 전에 고침", "local", 61, { ks: H3 }, true, true, false],
  ["읽고 버린 파일을 방금 고침", "local", 0, { me: H3 }, false, false, true],
  ["읽고 버린 파일을 61분 전에 고침", "local", 61, { me: H3 }, true, true, false],
  ["다른 업무가 읽은 파일을 방금 고침", "local", 0, { other: H3 }, false, false, true],
  ["담당 없이 읽은 파일을 방금 고침", "local", 0, { none: H3 }, false, false, true],
  ["담당 없이 읽은 파일을 61분 전에 고침", "local", 61, { none: H3 }, true, true, false],
  ["지식이 된 지 23시간 된 파일을 방금 고침", "local", 0, { ks: 23 * 60 }, false, false, true],
  ["읽은 지 25시간 된 파일을 방금 고침", "local", 0, { ks: 25 * 60, me: 25 * 60, other: 25 * 60, none: 25 * 60 }, true, true, false],
  ["읽은 지 오래됐어도 하루 안에 한 번 더 읽었으면 기다림", "local", 0, { ks: 90 * 60, me: H3 }, false, false, true],
  ["다 다루지 못한 새 파일", "local", 10, { re: 5 }, true, true, false],
  ["고친 뒤에 이미 다시 읽음", "local", 10, { ks: 5 }, false, false, false],
  ["AI 문서를 방금 고침", "local", 0, { ks: H3 }, false, false, true, { entry: "generated", ext: "md" }],
  ["AI 그림을 방금 고침", "local", 0, { ks: H3 }, false, false, false, { entry: "generated", ext: "png" }],
  ["슬랙 글을 방금 고침", "slack", 0, { ks: H3 }, true, true, false],
  ["직접 적은 글을 방금 고침", null, 0, { ks: H3 }, true, true, false],
];
const want = (i) => ROWS.filter((r) => r[i]).map((r) => r[0]).sort();

const clean = async () => { await q(`DELETE FROM source WHERE kind=$1`, [KIND]); await q(`DELETE FROM knowledge WHERE name=$1`, [DOC]); await q(`DELETE FROM org_distiller WHERE key = ANY($1)`, [[LANE, OTHER]]); };
await clean();
try {
  const lane = { enabled: false, priority: 100000, match_kinds: [KIND], exclude_bots: false, min_chars: 0, prefilter_level: 0, thread_aware: false, lookback_days: null, batch_size: 100, batch_max_msgs: 1000 };
  await upsertDistiller({ ...lane, key: LANE }, "test"); await upsertDistiller({ ...lane, key: OTHER, match_kinds: ["settlepg-none"] }, "test");
  await q(`UPDATE org_distiller SET enabled=true WHERE key=$1`, [LANE]);   // 켜는 저장은 정기 작업까지 만든다. 같은 DB 를 쓰는 다른 시험에 남기지 않는다
  const me = await D.getDistiller(LANE), other = await D.getDistiller(OTHER), all = await D.listDistillers();
  await q(`INSERT INTO knowledge(name, title, body_md) VALUES ($1,'시험','본문')`, [DOC]);

  const counts = async () => ({ 업무: await D.countDistillerBacklog(me, all), 업무없음: await D.countStrandedSources([]), 기다림: await D.countSettling(null) });
  const before = await counts(), ago = (n) => `now() - interval '${n} minutes'`;
  for (const [title, system, changed, read, , , , fields] of ROWS) {
    const id = (await q(`INSERT INTO source(kind, title, body_md, external_system, fields, occurred_at, updated_at) VALUES ($1,$2,'본문',$3,$4::jsonb, now(), ${ago(changed)}) RETURNING id`, [KIND, title, system, JSON.stringify(fields ?? { entry: "upload", ext: "md" })]))[0].id;
    for (const [how, at] of Object.entries(read)) {
      if (how === "ks" || how === "re") await q(`INSERT INTO knowledge_source(name, source_id, relation, created_at, reopened_at) VALUES ($1,$2,'derived_from', ${ago(at)}, ${how === "re" ? "now()" : "NULL"})`, [DOC, id]);
      else if (how === "none") await q(`INSERT INTO org_stranded_seen(source_id, seen_at) VALUES ($1, ${ago(at)})`, [id]);
      else await q(`INSERT INTO org_distiller_seen(distiller_id, source_id, seen_at) VALUES ($1,$2, ${ago(at)})`, [how === "me" ? me.id : other.id, id]);
    }
  }
  const titles = (rows) => rows.filter((r) => r.kind === KIND).map((r) => r.title).sort();
  assert.deepEqual(titles(await D.listDistillerInbox(me, all)), want(4)); ok("업무가 내는 자료");
  assert.deepEqual(titles(await D.listStrandedSources([], 500)), want(5)); ok("맡은 업무가 없을 때 내는 자료");
  const after = await counts();
  assert.deepEqual({ 업무: after.업무 - before.업무, 업무없음: after.업무없음 - before.업무없음, 기다림: after.기다림 - before.기다림 }, { 업무: want(4).length, 업무없음: want(5).length, 기다림: want(6).length }); ok("남은 수와 기다리는 수가 실제로 내는 것과 같다");

  await q(`DELETE FROM source WHERE kind=$1 AND title = ANY($2)`, [KIND, want(4)]);   // 낼 것이 없게
  const idle = await runDistillHeadless({ distiller: LANE }, "settlepg-job", "test"), n = await D.countSettling(null);
  assert.equal(idle.status, "ok"); assert.equal(idle.summary.settling, n); assert.ok(n > 0); assert.match(idle.summary.skipped, new RegExp(`새로 낼 배치 없음\\. 고친 지 한 시간이 안 된 파일 ${n}건은 아직 고르지 않음$`)); ok("낼 것이 없으면 아직 고르지 않는 파일이 있다고 말한다");
  //  업무가 제외한 채널의 파일은 잠잠해져도 읽지 않는다. 다시 읽는다고 약속하지 않는다
  assert.doesNotMatch(idle.summary.skipped, /다시 읽/); ok("다시 읽는다고 약속하지 않는다");
  await q(`UPDATE source SET updated_at = now() - interval '61 minutes' WHERE kind=$1 AND title='지식이 된 파일을 방금 고침'`, [KIND]);
  assert.deepEqual(titles(await D.listDistillerInbox(me, all)), ["지식이 된 파일을 방금 고침"]); ok("잠잠해지면 다시 낸다");
} finally { await clean(); }

console.log(`\n${pass} 통과`);
process.exit(0);
