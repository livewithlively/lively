// AI 세션이 만든 그림은 증류로 가지 않는다(#6128). 배치를 고르는 자리와 남은 수를 세는 자리가 같은 답을 내는지 실제 행으로 본다.
//  실제 Postgres 가 필요하다. CI 의 pg 잡이 돌리고, 로컬에서는 이렇게 돌린다:
//    npm run build && ITEMS_DATABASE_URL=... node apps/builtin/distill/server/distill/ai-image.pg-test.mjs
//
//  왜 이 계층인가: 규칙은 조건 한 줄이지만 쓰는 자리가 여럿이다. 한 곳만 빠져도 화면의 남은 수와 실제로 나가는 자료가 어긋난다.
//
//  사양 — 자료마다 증류에 보내나(ROWS 의 넷째 칸)
//   그림 확장자 여덟 가지      AI 가 만들었으면 보내지 않는다
//   AI 가 만든 문서             보낸다
//   그림과 이름만 비슷한 확장자 보낸다(svgfrag)
//   확장자가 비었거나 칸이 없음 보낸다 — 모르는 것을 빼면 아무도 모르게 지식이 안 된다
//   사람이 올린 그림            보낸다 — 회의 판서일 수 있어 AI 가 한 번 본다
//   들어온 길이 안 적힌 옛 그림 보낸다
//   연결한 앱에서 온 그림       보낸다(들어온 길 칸에 무엇이 적혀 있어도)
//   직접 적은 글                보낸다
import assert from "node:assert/strict";
const DIST = new URL("../../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas();
await (await import(`${DIST}/apps/builtin-servers.js`)).loadBuiltinServers();   // 증류 앱의 모듈은 앱이 뜬 뒤에 쓸 수 있다
const D = await import(`${DIST}/builtin-apps/distill/server/distill/distiller.js`);
const { upsertDistiller } = await import(`${DIST}/builtin-apps/distill/server/distill/distiller-store.js`);
const { listUndistilledSources, countUndistilledSources } = await import(`${DIST}/v6/source-store.js`);
const { computePipelineOverview } = await import(`${DIST}/org/store/pipeline.js`);

let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const q = async (sql, v = []) => (await itemsPool.query(sql, v)).rows;

const KIND = "aiimgpg", LANE = "aiimgpg-lane", CH = "aiimgpg-ch";
const ai = (ext) => ({ entry: "generated", ext });
const ROWS = [
  ...["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "svg"].map((e) => [`AI ${e}`, "local", ai(e), false]),
  ...["md", "pdf", "html", "xlsx", "svgfrag", ""].map((e) => [`AI ${e || "확장자 빔"}`, "local", ai(e), true]),
  ["AI 확장자 칸 없음", "local", { entry: "generated" }, true],
  ["사람 png", "local", { entry: "upload", ext: "png" }, true],
  ["옛 png", "local", { ext: "png" }, true],
  ["수집 png", "google_drive", { ext: "png" }, true],
  ["수집 png · 들어온 길 표시", "slack", ai("png"), true],
  ["직접 적은 글", null, {}, true],
];
const SENT = ROWS.filter((r) => r[3]).map((r) => r[0]).sort();

const clean = async () => { await q(`DELETE FROM source WHERE kind=$1`, [KIND]); await q(`DELETE FROM org_distiller WHERE key=$1`, [LANE]); };
await clean();
try {
  await upsertDistiller({ key: LANE, enabled: false, priority: 100000, match_kinds: [KIND], exclude_bots: false, min_chars: 0, prefilter_level: 0, thread_aware: false, lookback_days: null, batch_size: 100, batch_max_msgs: 1000 }, "aiimgpg", "test");
  await q(`UPDATE org_distiller SET enabled=true WHERE key=$1`, [LANE]);   // 켜는 저장은 정기 작업까지 만든다. 같은 DB 를 쓰는 다른 시험에 남기지 않는다
  const lane = await D.getDistiller(LANE), all = await D.listDistillers();

  /** 워크스페이스 전체를 세는 수들 — 다른 시험의 자료가 있을 수 있어 넣기 앞뒤의 차이로 본다. */
  const totals = async () => {
    const cov = await D.distillerCoverage();
    return {
      "맡은 업무의 남은 수": await D.countDistillerBacklog(lane, all),
      "아무도 안 맡은 수(업무가 없을 때)": await D.countStrandedSources([]),
      "«남은 자료 없음» 을 말하기 전에 세는 수": await D.countUndistilled(null),
      "전체 배치가 집을 수": await countUndistilledSources(),
      "증류 화면의 전체": cov.total_undistilled,
      "증류 화면의 업무별": cov.distillers.find((x) => x.key === LANE).backlog,
      "현황의 증류 잔량": (await computePipelineOverview()).stages.distill.backlog,
    };
  };
  const before = await totals();
  for (const [title, system, fields] of ROWS)
    await q(`INSERT INTO source(kind, title, body_md, external_system, fields, occurred_at) VALUES ($1,$2,'본문',$3,$4::jsonb, now())`, [KIND, title, system, JSON.stringify({ ...fields, container_name: CH })]);
  const titles = (rows) => rows.filter((r) => r.kind === KIND).map((r) => r.title).sort();

  assert.deepEqual(titles(await D.listDistillerInbox(lane, all)), SENT);
  ok("맡은 업무의 배치 — 보낼 자료만, 빠짐없이");
  assert.deepEqual(titles(await D.listStrandedSources([], 500)), SENT);
  ok("맡은 업무가 없는 자료의 배치 — 보낼 자료만, 빠짐없이");
  assert.deepEqual(titles(await listUndistilledSources(500)), SENT);
  ok("전체 배치와 source_undistilled — 보낼 자료만, 빠짐없이");

  const after = await totals();
  for (const [name, n] of Object.entries(after)) {
    assert.equal(n - before[name], SENT.length, `${name}: 보낼 자료 ${SENT.length}건이 아니라 ${n - before[name]}건을 센다`);
    ok(`${name} — 배치가 집는 것과 같은 수`);
  }
  const ch = (await D.listSourceChannels(1000)).filter((c) => c.channel === CH && c.kind === KIND);
  assert.equal(ch.length, 1);
  assert.deepEqual({ total: ch[0].total, undistilled: ch[0].undistilled }, { total: ROWS.length, undistilled: SENT.length });
  ok("채널 고르기 — 전체 수는 그대로, 안 읽은 수는 보낼 자료만");

  const filtered = { ...lane, include_channels: [CH], prefilter_rules: { min_chars: 1 } };   // 본문이 두 글자라 모두 지나간다
  const { msgs, pass_msgs } = await D.measureFilterImpact(filtered);
  assert.deepEqual({ msgs, pass_msgs }, { msgs: SENT.length, pass_msgs: SENT.length });
  assert.equal((await D.tuneDistiller(filtered)).baseline.msgs, SENT.length);
  ok("미리보기와 튜닝 — «AI에게 보내는 것» 과 범위 전체가 보낼 자료만");
} finally { await clean(); }

console.log(`\n${pass} 통과`);
process.exit(0);
