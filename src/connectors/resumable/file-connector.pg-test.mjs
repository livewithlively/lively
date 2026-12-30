// 파일 앱 · 구글 캘린더의 «지운 것 반영»(#6921) — 실제 Postgres 에서. CI 의 run-tests --pg, 또는
//    npm run build && ITEMS_DATABASE_URL=… node src/connectors/resumable/file-connector.pg-test.mjs
//  유닛(file-connector.test.ts)은 자료함을 흉내 낸다 — 여기서는 미러가 적은 행을 커넥터의 SQL 조건이 정말 찾는지,
//  다른 계정 · 다른 앱 · 이름만 비슷한 폴더의 행을 건드리지 않는지, 지운 전문이 감사 기록에 남는지를 본다.
const DIST = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/items/store.js`);
const { mirrorExternalToV6 } = await import(`${DIST}/v6/connector-mirror.js`);
const { makeFileConnector } = await import(`${DIST}/connectors/resumable/file-connector.js`);
const { makeCalendarConnector } = await import(`${DIST}/connectors/gcalendar.js`);
import assert from "node:assert/strict";

const P = "__file_app_pg__", ME = P + "me", OTHER = P + "other", CAL = P + "me@example.invalid";
let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const save = async (it) => {
  const c = await itemsPool.connect();
  try { await c.query("BEGIN"); await mirrorExternalToV6(c, it); await c.query("COMMIT"); }
  catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
};
const ids = async (system, instance) => (await itemsPool.query(
  "SELECT external_id FROM source WHERE external_system=$1 AND external_instance=$2 ORDER BY 1", [system, instance])).rows.map((r) => r.external_id);
const cleanup = () => itemsPool.query("DELETE FROM source WHERE left(external_instance, $2) = $1", [P, P.length]);
const cursors = new Map();
async function run(c, key, full = false) {
  for await (const it of c.backfill(await c.prepareSync(cursors.get(key) ?? null, { full }))) await save(it);
  const post = await c.postSync({ pool: itemsPool, mirrorFailures: 0 });
  if (post?.state) cursors.set(key, { state: post.state });
}

// 가짜 파일 앱 — 변경 목록만 시험이 준다.
const file = (id, folderPath, name) => ({ id, name, folderPath, folderRef: "dir:" + folderPath, url: "https://x.example/" + id, size: 3, modified: "2026-12-01T00:00:00Z", raw: { id } });
let account = ME, changes = [], alive = {};
const make = (system, pathIsIdentity) => makeFileConnector({
  system, label: system, pathIsIdentity, account: async () => ({ id: account }), page: async () => ({ changes, cursor: "c" + Math.random(), more: false }),
  get: async (id) => alive[id] ?? null, download: async (f) => new Response("글 " + f.id),
}, { config: async () => ({ folders: "" }) });
const has = (...files) => files.map((f) => ({ type: "file", file: f }));

try {
  await cleanup();
  const dbx = make("dropbox", true), one = make("onedrive", false);

  changes = has(file("a", "/기획", "a.txt"), file("b", "/기획/하위", "b.txt"), file("c", "/기획2", "c.txt"), file("d", "/기획", "d_%.txt"));
  await run(dbx, "dbx");
  account = OTHER; await run(make("dropbox", true), "other");
  account = ME; await run(one, "one");
  assert.deepEqual(await ids("dropbox", ME), ["a", "b", "c", "d"]);
  ok("처음 — 네 파일이 계정마다 따로 들어온다");

  changes = [{ type: "gone", path: "/기획" }];
  await run(dbx, "dbx");
  assert.deepEqual(await ids("dropbox", ME), ["c"], "지운 폴더와 그 아래만 — 이름이 비슷한 /기획2 는 남는다");
  assert.deepEqual(await ids("dropbox", OTHER), ["a", "b", "c", "d"], "다른 계정의 자료를 건드렸다");
  assert.deepEqual(await ids("onedrive", ME), ["a", "b", "c", "d"], "다른 앱의 자료를 건드렸다");
  ok("경로로 지움 — 폴더 아래까지 · 비슷한 이름 · 다른 계정 · 다른 앱은 그대로");

  changes = has(file("c9", "/기획2", "c.txt"));
  await run(dbx, "dbx");
  assert.deepEqual(await ids("dropbox", ME), ["c9"], "같은 경로에 새 id 가 오면 옛 것은 없어진 것이다");
  ok("같은 경로 · 새 id — 옛 행이 남지 않는다");

  changes = [{ type: "gone", id: "dir:/기획", isFolder: true }]; alive = { d: file("d", "/보관", "d_%.txt") };
  await run(one, "one");
  assert.deepEqual(await ids("onedrive", ME), ["b", "c", "d"], "폴더 삭제 — 물어서 없는 a 만 지우고, 옮겨진 d 는 남긴다");
  ok("폴더 좌표로 찾기 — 하나씩 물어 없는 것만");

  changes = has(file("b", "/기획/하위", "b.txt"));
  await run(one, "one", true);
  assert.deepEqual(await ids("onedrive", ME), ["b"]);
  ok("전체 다시 읽기 — 목록에 없는 것을 지운다");
  const kept = await itemsPool.query("SELECT 1 FROM org_content_audit WHERE entity='source' AND entity_key = 'c' OR before::text LIKE '%글 c%' LIMIT 1");
  assert.equal(kept.rowCount, 1, "지운 전문이 감사 기록에 없다");
  ok("지운 자료의 전문이 감사 기록에 남는다");

  // 구글 캘린더 — fetch 를 가로챈다.
  const real = globalThis.fetch;
  let events = [], calendars = [{ id: "main", summary: "내 일정", primary: true, selected: true, accessRole: "owner" }, { id: "team", summary: "팀", selected: true, accessRole: "reader" }], expire = false;
  globalThis.fetch = async (u) => {
    const url = new URL(String(u)), j = (x, s = 200) => new Response(JSON.stringify(x), { status: s, headers: { "content-type": "application/json" } });
    if (url.pathname.endsWith("/calendars/primary")) return j({ id: CAL });
    if (url.pathname.endsWith("/calendarList")) return j({ items: calendars });
    if (expire && url.searchParams.get("syncToken")) return j({}, 410);
    return j({ items: events.filter((e) => url.pathname.includes(`/${e.cal}/`)), nextSyncToken: "s" });
  };
  try {
    const cal = makeCalendarConnector({ token: async () => "T", config: async () => ({}), now: () => Date.parse("2026-12-29T00:00:00Z") });
    const ev = (c, id, at, extra = {}) => ({ cal: c, id, status: "confirmed", summary: id, start: { dateTime: at }, end: { dateTime: at }, updated: "2026-12-01T00:00:00Z", ...extra });
    events = [ev("main", "e1", "2026-12-30T01:00:00Z"), ev("main", "e2", "2026-12-31T01:00:00Z"), ev("main", "r1", "2026-12-20T01:00:00Z", { recurrence: ["RRULE:FREQ=WEEKLY"] }), ev("team", "t1", "2026-12-30T01:00:00Z")];
    await run(cal, "cal");
    assert.deepEqual(await ids("gcalendar", CAL), ["main:e1", "main:e2", "main:r1", "team:t1"]);
    events = [{ cal: "main", id: "e1", status: "cancelled" }];
    await run(cal, "cal");
    assert.deepEqual(await ids("gcalendar", CAL), ["main:e2", "main:r1", "team:t1"]);
    expire = true; events = [ev("team", "t1", "2026-12-30T01:00:00Z")];
    await run(cal, "cal");
    assert.deepEqual(await ids("gcalendar", CAL), ["main:r1", "team:t1"], "다시 읽은 기간에 없는 것만 — 반복 일정은 남긴다");
    expire = false; events = []; calendars = calendars.slice(0, 1);
    await run(cal, "cal");
    assert.deepEqual(await ids("gcalendar", CAL), ["main:r1"], "목록에서 뺀 달력의 일정이 남았다");
    ok("캘린더 — 취소 · 표식 만료 뒤 다시 읽기 · 뺀 달력");
  } finally { globalThis.fetch = real; }
  console.log(`\n${pass} passed`);
} finally { await cleanup(); await itemsPool.end(); }
