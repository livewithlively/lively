// 파일 앱 공통 수집기(#6921) — 가짜 앱 서버(fetch 스텁)로 원드라이브 · 드롭박스 · 구글 캘린더를 끝까지 돌린다. DB · 네트워크 없음.
import assert from "node:assert/strict";
import { makeOneDriveConnector, pathAfterRoot } from "../onedrive.js";
import { makeDropboxConnector } from "../dropbox.js";
import { makeCalendarConnector, whenLine } from "../gcalendar.js";
import { planCursorWrite } from "../sync-cursor.js";
import { bodyKindOf, mimeOf } from "./file-body.js";
import { removeByIds, type GoneRows } from "./remote-gone.js";
import type { Connector, PostSyncCtx, RawItem } from "../types.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const realFetch = globalThis.fetch;
type Handler = (url: URL, init: RequestInit, n: number) => Response | Promise<Response>;
const calls: string[] = [];
const serve = (h: Handler): void => { calls.length = 0; globalThis.fetch = (async (u: string | URL, i: RequestInit = {}) => { calls.push(String(u)); return h(new URL(String(u)), i, calls.length); }) as typeof fetch; };
const json = (x: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json", ...headers } });

/** 자료함 흉내 — 커넥터가 쓰는 SQL 조각의 뜻만 옮긴다(실제 SQL 은 file-connector.pg-test.mjs 가 본다). */
class Box implements GoneRows {
  rows = new Map<string, { id: number; it: RawItem }>(); removed: string[] = []; seq = 0;
  put(it: RawItem): void { const k = it.provenance.external_id!; this.rows.set(k, { id: this.rows.get(k)?.id ?? ++this.seq, it }); }
  async find(where: string, p: unknown[]) {
    const all = [...this.rows].map(([external_id, r]) => ({ id: r.id, external_id, it: r.it, f: r.it.fields as Record<string, unknown> }));
    const hit = all.filter((r) => {
      if (where === "true") return true;
      if (where.startsWith("external_id = ANY")) return (p[0] as string[]).includes(r.external_id);
      if (where.startsWith("fields->>'path_key' = ANY")) return (p[0] as string[]).includes(String(r.f.path_key));
      if (where.startsWith("fields->>'path_key' = $3 OR")) return r.f.path_key === p[0] || String(r.f.path_key).startsWith(`${p[0]}/`);
      if (where === "fields->>'container_ref' = $3") return r.it.container_ref === p[0];
      if (where.includes("starts_at")) return r.it.container_ref === p[0] && String(r.f.starts_at) >= String(p[1]) && !r.f.recurring;
      throw new Error(`모르는 조건 ${where}`);
    });
    return hit.map(({ id, external_id }) => ({ id, external_id }));
  }
  async remove(id: number) { for (const [k, r] of this.rows) if (r.id === id) { this.rows.delete(k); this.removed.push(k); } }
}
/** run-sync 가 하는 순서 그대로 — prepareSync → backfill → 적재 → postSync → 커서 쓰기. */
class Runner {
  cursor: Record<string, unknown> | null = null;
  constructor(readonly c: Connector, readonly box: Box) {}
  async run(o: { full?: boolean; mirrorFailures?: number } = {}): Promise<RawItem[]> {
    const got: RawItem[] = [];
    const prep = await this.c.prepareSync!(this.cursor, { full: !!o.full });
    for await (const it of this.c.backfill(prep)) { got.push(it); this.box.put(it); }
    const post = (await this.c.postSync!({ mirrorFailures: o.mirrorFailures ?? 0 } as PostSyncCtx)) ?? null;
    const plan = planCursorWrite({ prevIso: undefined, prevMs: 0, maxMs: 0, mirrorFailures: o.mirrorFailures ?? 0, prevRetry: [], post, prevState: this.cursor?.state });
    if (plan.write) this.cursor = plan.write;
    return got;
  }
  get state() { return this.cursor?.state as Record<string, unknown> | undefined; }
}
const token = async (): Promise<string> => "T";
let folders = "";
const setup = (make: typeof makeOneDriveConnector | typeof makeDropboxConnector, tok = token): Runner => {
  folders = "";
  const box = new Box();
  return new Runner(make(tok, { rows: () => box, config: async () => ({ folders }), backoffMs: 1, bodyTimeoutMs: 500 }), box);
};
console.warn = () => {}; console.log = ((l) => (m: string) => { if (/^ok |passed/.test(m)) l(m); })(console.log);

await t("지운 목록에 있어도 이번 실행에서 «있다» 고 본 것은 지우지 않는다", async () => {
  const removed: number[] = [];
  const rows: GoneRows = { find: async (_w, p) => (p[0] as string[]).map((external_id, id) => ({ id, external_id })), remove: async (id) => { removed.push(id); } };
  assert.equal(await removeByIds(rows, ["있음", "없음"], new Set(["있음"])), 1);
  assert.equal(removed.length, 1);
});

// ── 커서 규약 ──
await t("표식은 적재 실패가 없을 때만 나아가고, 실패하면 저장돼 있던 표식을 지킨다", () => {
  const base = { prevIso: "2026-01-01T00:00:00.000Z", prevMs: 1, maxMs: 1, prevRetry: [] as string[], prevState: { a: 1 } };
  assert.deepEqual(planCursorWrite({ ...base, mirrorFailures: 0, post: { state: { a: 2 } } }).write, { max_updated_iso: base.prevIso, state: { a: 2 } });
  assert.equal(planCursorWrite({ ...base, mirrorFailures: 1, post: { state: { a: 2 } } }).write, null);
  assert.equal(planCursorWrite({ ...base, mirrorFailures: 0, post: { state: { a: 1 } } }).write, null);
  assert.deepEqual(planCursorWrite({ ...base, mirrorFailures: 1, post: { state: { a: 2 }, retryIds: ["x"] } }).write, { max_updated_iso: base.prevIso, retry_ids: ["x"], state: { a: 1 } });
});
await t("종류를 모르면 확장자로 정한다", () => {
  assert.equal(mimeOf("a.PDF", "application/octet-stream"), "application/pdf");
  assert.equal(bodyKindOf("보고서.hwp", mimeOf("보고서.hwp")), "hwp");
  assert.equal(bodyKindOf("x.zip", mimeOf("x.zip")), "none");
  assert.equal(pathAfterRoot("/drive/root:/%EA%B8%B0%ED%9A%8D/a"), "/기획/a");
});

// ── 원드라이브 ──
const G = "https://graph.microsoft.com/v1.0/me/drive";
const folder = (id: string, name: string, parent = "ROOT") => ({ id, name, folder: {}, parentReference: { id: parent } });
const file = (id: string, name: string, parent = "ROOT", x: object = {}) => ({ id, name, file: { mimeType: "text/plain" }, size: 5, parentReference: { id: parent }, webUrl: `https://1drv/${id}`, lastModifiedDateTime: "2026-12-01T00:00:00Z", ...x });
const root = { id: "ROOT", name: "root", root: {}, folder: {} };
interface OD { drive: string; delta: Record<string, () => Response>; items?: Record<string, unknown>; content?: (id: string) => Response }
const od = (s: OD): void => serve((u) => {
  if (u.pathname.endsWith("/me/drive")) return json({ id: s.drive });
  if (u.pathname.endsWith("/root/delta")) return (s.delta[u.searchParams.get("token") ?? "first"] ?? (() => json({}, 500)))();
  const m = /\/items\/([^/]+)(\/content)?$/.exec(u.pathname)!;
  if (m[2]) return s.content?.(m[1]) ?? new Response(`글 ${m[1]}`);
  return s.items?.[m[1]] ? json(s.items[m[1]]) : json({}, 404);
});
const page = (value: unknown[], link: string, more = false) => () => json({ value, [more ? "@odata.nextLink" : "@odata.deltaLink"]: `${G}/root/delta?token=${link}` });

await t("원드라이브: 여러 쪽 · 폴더 경로 · 글 · 서명 주소 제거 · 원격 항목 제외", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: {
    first: page([root, folder("F", "기획"), folder("F2", "2026", "F"), file("a", "a.txt", "F2", { "@microsoft.graph.downloadUrl": "https://secret" })], "p2", true),
    p2: page([file("b", "b.pdf", "ROOT", { file: { mimeType: "application/pdf" } }), { ...file("s", "s.txt"), remoteItem: {} }], "d1"),
  } });
  const got = await r.run();
  assert.deepEqual(got.map((x) => x.provenance.external_id), ["a", "b"]);
  assert.equal(got[0].body, "글 a");
  assert.equal((got[0].fields as { path: string }).path, "/기획/2026/a.txt");
  assert.equal(got[0].container_name, "2026"); assert.equal(got[0].container_ref, "F2"); assert.equal(got[0].provenance.instance, "D1");
  assert.ok(!JSON.stringify(got[0].raw).includes("secret"));
  assert.match(got[1].body!, /^\[BINARY\] filename=b\.pdf mime=application\/pdf size=5 url=/);
  assert.ok(!calls.some((c) => c.includes("/b/content")), "PDF 는 내려받지 않는다");
  assert.equal(r.state!.cursor, `${G}/root/delta?token=d1`);
});
await t("원드라이브: 다음 실행은 바뀐 것만 받고, 지운 파일을 자료함에서 지운다", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: { first: page([root, folder("F", "기획"), file("a", "a.txt", "F"), file("b", "b.txt")], "d1") } });
  await r.run();
  od({ drive: "D1", delta: { d1: page([file("a", "a2.txt", "F"), { id: "b", deleted: {}, file: {} }], "d2") }, items: { F: { ...folder("F", "기획"), parentReference: { id: "ROOT", path: "/drive/root:" } } } });
  const got = await r.run();
  assert.deepEqual(got.map((x) => (x.fields as { path: string }).path), ["/기획/a2.txt"], "모르는 부모 폴더는 물어서 경로를 만든다");
  assert.deepEqual(r.box.removed, ["b"]);
  assert.deepEqual([...r.box.rows.keys()], ["a"]);
});
await t("원드라이브: 지운 폴더에 남은 파일은 하나씩 확인해 정말 없을 때만 지운다", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: { first: page([root, folder("F", "기획"), file("a", "a.txt", "F"), file("m", "m.txt", "F")], "d1") } });
  await r.run();
  od({ drive: "D1", delta: { d1: page([{ id: "F", folder: {}, deleted: {} }], "d2") }, items: { m: file("m", "m.txt") } });
  await r.run();
  assert.deepEqual(r.box.removed, ["a"]);
});
await t("원드라이브: 표식 만료(410) → 처음부터 다시 읽고, 목록에 없는 것을 지운다", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: { first: page([root, file("a", "a.txt"), file("b", "b.txt")], "d1") } });
  await r.run();
  od({ drive: "D1", delta: { d1: () => json({}, 410), first: page([root, file("a", "a.txt")], "d9") } });
  await r.run();
  assert.deepEqual(r.box.removed, ["b"]);
  assert.match(String(r.state!.cursor), /d9$/);
});
await t("원드라이브: 목록이 도중에 끊기면 아무것도 지우지 않고 표식도 그대로다", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: { first: page([root, file("a", "a.txt"), file("b", "b.txt")], "d1") } });
  await r.run();
  const before = JSON.stringify(r.cursor);
  od({ drive: "D1", delta: { first: page([root, file("a", "a.txt")], "p2", true), p2: () => json({}, 403) } });
  await assert.rejects(r.run({ full: true }));
  assert.deepEqual(r.box.removed, []); assert.equal(JSON.stringify(r.cursor), before);
  assert.deepEqual(await r.c.postSync!({} as PostSyncCtx), {}, "끊긴 실행의 뒤처리는 아무 일도 하지 않는다");
});
await t("원드라이브: 적재가 실패한 실행은 표식을 옮기지 않아 같은 구간을 다시 읽는다", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: { first: page([root, file("a", "a.txt")], "d1") } });
  await r.run();
  od({ drive: "D1", delta: { d1: page([file("c", "c.txt")], "d2") } });
  await r.run({ mirrorFailures: 1 });
  assert.match(String(r.state!.cursor), /d1$/);
});
await t("원드라이브: 다른 계정으로 바꾸면 처음부터 읽고, 옛 계정 자료를 지우는 길로 가지 않는다", async () => {
  const seen: string[] = []; const box = new Box();
  const c = makeOneDriveConnector(token, { rows: (_c, a) => { seen.push(a); return box; }, config: async () => ({}), backoffMs: 1 });
  const r = new Runner(c, box);
  od({ drive: "D1", delta: { first: page([root], "d1") } }); await r.run();
  od({ drive: "D2", delta: { first: page([root, file("z", "z.txt")], "e1") } });
  assert.equal((await r.run()).length, 1);
  assert.deepEqual(seen, ["D1", "D2"]);
});
await t("원드라이브: 글을 못 받은 파일은 빈 글로 덮지 않고 다음 실행에 다시 받는다 · 5번이면 메타만", async () => {
  const r = setup(makeOneDriveConnector);
  let ok = false;
  const content = (): Response => ok ? new Response("글") : new Response("", { status: 503 });
  od({ drive: "D1", delta: { first: page([root, file("a", "a.txt")], "d1"), d1: page([], "d1") }, items: { a: file("a", "a.txt") }, content });
  assert.equal((await r.run()).length, 0); assert.deepEqual(r.state!.retry, { a: 1 });
  ok = true;
  assert.equal((await r.run())[0].body, "글"); assert.equal(r.state!.retry, undefined);
  const r2 = setup(makeOneDriveConnector); ok = false;
  for (let i = 0; i < 4; i++) assert.equal((await r2.run()).length, 0);
  const last = await r2.run();
  assert.equal(last.length, 1); assert.equal(last[0].body, undefined); assert.equal(r2.state!.retry, undefined);
});
await t("원드라이브: 다시 받기로 한 파일이 그사이 지워졌으면 목록에서 빼고 자료도 지운다", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: { first: page([root, file("a", "a.txt")], "d1"), d1: page([], "d1") }, items: {}, content: () => new Response("", { status: 503 }) });
  await r.run(); assert.deepEqual(r.state!.retry, { a: 1 });
  await r.run(); assert.equal(r.state!.retry, undefined, "없는 파일을 실행마다 다시 묻는다");
});
await t("원드라이브: 폴더 범위 — 고른 폴더와 그 아래만, 범위를 바꾸면 처음부터 다시", async () => {
  const r = setup(makeOneDriveConnector);
  const first = page([root, folder("F", "기획"), folder("G", "기획안"), file("a", "a.txt", "F"), file("b", "b.txt", "G"), file("c", "c.txt")], "d1");
  od({ drive: "D1", delta: { first, d1: page([], "d1") } });
  folders = "/기획";
  assert.deepEqual((await r.run()).map((x) => x.provenance.external_id), ["a"]);
  folders = "";
  assert.deepEqual((await r.run()).map((x) => x.provenance.external_id), ["a", "b", "c"]);
});
await t("원드라이브: 요청 한도(429 Retry-After)를 기다리고, 401 은 토큰을 다시 받아 한 번 더 한다", async () => {
  let n = 0; const toks: string[] = [];
  const r = setup(makeOneDriveConnector, async () => `T${++n}`);
  const base = { drive: "D1", delta: { first: page([root], "d1") } } as OD;
  od(base); const inner = globalThis.fetch; let k = 0;
  globalThis.fetch = (async (u: string, i: RequestInit) => { toks.push(new Headers(i.headers).get("authorization")!); return ++k === 1 ? json({}, 401) : k === 2 ? json({}, 429, { "retry-after": "0.01" }) : inner(u, i); }) as typeof fetch;
  await r.run();
  assert.deepEqual(toks.slice(0, 3), ["Bearer T1", "Bearer T2", "Bearer T3"]);
});
await t("원드라이브: 표식이 Graph 주소가 아니면 따라가지 않는다(토큰이 다른 곳으로 가지 않는다)", async () => {
  const r = setup(makeOneDriveConnector);
  od({ drive: "D1", delta: { first: page([root], "d1") } }); await r.run();
  (r.cursor!.state as { cursor: string }).cursor = "https://evil.example/x";
  await r.run();
  assert.ok(!calls.some((c) => c.includes("evil")));
});

// ── 드롭박스 ──
const df = (id: string, path: string, x: object = {}) => ({ ".tag": "file", id, name: path.split("/").pop(), path_display: path, path_lower: path.toLowerCase(), size: 3, server_modified: "2026-12-01T00:00:00Z", is_downloadable: true, ...x });
interface DB { list: Record<string, () => Response>; meta?: Record<string, unknown> }
const db = (s: DB): void => serve((u, i) => {
  if (u.pathname.endsWith("get_current_account")) return json({ account_id: "dbid:1" });
  if (u.host === "content.dropboxapi.com") {
    const a = JSON.parse(new Headers(i.headers).get("dropbox-api-arg")!) as { path: string; export_format?: string };
    return new Response(`${u.pathname.split("/").pop()}:${a.path}:${a.export_format ?? ""}`);
  }
  const b = JSON.parse(String(i.body)) as { cursor?: string; path?: string };
  if (u.pathname.endsWith("get_metadata")) return s.meta?.[b.path!] ? json(s.meta[b.path!]) : json({ error_summary: "path/not_found/.." }, 409);
  return (s.list[b.cursor ?? "first"])();
});
const dp = (entries: unknown[], cursor: string, has_more = false) => () => json({ entries, cursor, has_more });

await t("드롭박스: 여러 쪽 · 확장자로 종류 · Paper 는 마크다운으로 내보내기", async () => {
  const r = setup(makeDropboxConnector);
  db({ list: { first: dp([{ ".tag": "folder", id: "id:f", name: "기획", path_display: "/기획", path_lower: "/기획" }, df("id:a", "/기획/회의 록.md")], "c1", true),
    c1: dp([df("id:p", "/메모.paper", { is_downloadable: false, export_info: { export_as: "html", export_options: ["html", "markdown"] } }), df("id:z", "/x.zip")], "c2") } });
  const got = await r.run();
  assert.deepEqual(got.map((x) => x.body), ["download:id:a:", "export:id:p:markdown", undefined]);
  assert.equal(got[0].container_ref, "/기획"); assert.equal(got[1].container_ref, "/"); assert.equal(got[1].container_name, "드롭박스");
  assert.equal(got[0].provenance.external_url, `https://www.dropbox.com/home/${encodeURIComponent("기획")}?preview=${encodeURIComponent("회의 록.md")}`);
});
await t("드롭박스: 이름 바꾸기는 남기고, 폴더를 지우면 그 아래 전부 지운다(비슷한 이름의 폴더는 그대로)", async () => {
  const r = setup(makeDropboxConnector);
  db({ list: { first: dp([df("id:a", "/A/a.txt"), df("id:b", "/A/sub/b.txt"), df("id:c", "/AB/c.txt"), df("id:n", "/old.txt")], "c1") } });
  await r.run();
  db({ list: { c1: dp([{ ".tag": "deleted", name: "A", path_display: "/a", path_lower: "/a" }, { ".tag": "deleted", name: "old.txt", path_display: "/old.txt" }, df("id:n", "/new.txt")], "c2") } });
  await r.run();
  assert.deepEqual(r.box.removed.sort(), ["id:a", "id:b"]);
  assert.deepEqual([...r.box.rows.keys()].sort(), ["id:c", "id:n"]);
});
await t("드롭박스: 같은 경로에 새 파일이 오면 옛 파일은 없어진 것이다", async () => {
  const r = setup(makeDropboxConnector);
  db({ list: { first: dp([df("id:1", "/x.txt")], "c1") } }); await r.run();
  db({ list: { c1: dp([df("id:2", "/x.txt")], "c2") } }); await r.run();
  assert.deepEqual([...r.box.rows.keys()], ["id:2"]);
});
await t("드롭박스: 한 목록 안에서 지웠다 다시 만들면 있는 것이다 · 만들었다 지우면 없는 것이다", async () => {
  const r = setup(makeDropboxConnector);
  db({ list: { first: dp([df("id:1", "/x.txt"), df("id:2", "/y.txt")], "c1") } }); await r.run();
  const del = (p: string) => ({ ".tag": "deleted", name: p.slice(1), path_display: p });
  db({ list: { c1: dp([del("/x.txt"), df("id:1", "/x.txt"), df("id:2", "/y.txt"), del("/y.txt")], "c2") } }); await r.run();
  assert.deepEqual([...r.box.rows.keys()], ["id:1"]);
});
await t("드롭박스: 표식 초기화(409 reset) → 처음부터 · 다른 409 는 실패다", async () => {
  const r = setup(makeDropboxConnector);
  db({ list: { first: dp([df("id:1", "/x.txt")], "c1") } }); await r.run();
  db({ list: { c1: () => json({ error_summary: "reset/..", error: { ".tag": "reset" } }, 409), first: dp([df("id:2", "/z.txt")], "c5") } }); await r.run();
  assert.deepEqual([...r.box.rows.keys()], ["id:2"]);
  db({ list: { c5: () => json({ error_summary: "path/..", error: { ".tag": "path" } }, 409) } });
  await assert.rejects(r.run());
});
await t("원본 내려받기 — 없는 파일은 null, 있으면 이름과 종류", async () => {
  const r = setup(makeDropboxConnector);
  db({ list: {}, meta: { "id:a": df("id:a", "/a.pdf") } });
  assert.equal(await r.c.fetchArtifact!("id:none"), null);
  const a = await r.c.fetchArtifact!("id:a");
  assert.equal(a!.mime, "application/pdf"); assert.equal(a!.filename, "a.pdf");
});

// ── 구글 캘린더 ──
const ev = (id: string, x: object = {}) => ({ id, status: "confirmed", summary: `일정 ${id}`, updated: "2026-12-01T00:00:00Z", start: { dateTime: "2026-12-10T10:00:00+09:00", timeZone: "Asia/Seoul" }, end: { dateTime: "2026-12-10T11:00:00+09:00" }, ...x });
interface GC { cals: unknown[]; events: Record<string, () => Response> }
const gc = (s: GC): void => serve((u) => {
  if (u.pathname.endsWith("/calendars/primary")) return json({ id: "me@x" });
  if (u.pathname.endsWith("/calendarList")) return json({ items: s.cals });
  const cal = decodeURIComponent(u.pathname.split("/").at(-2)!), sync = u.searchParams.get("syncToken");
  if (sync && u.searchParams.has("timeMin")) return json({}, 400);
  return s.events[`${cal}|${u.searchParams.get("pageToken") ?? sync ?? "first"}`]();
});
const ep = (items: unknown[], nextSyncToken?: string, nextPageToken?: string) => () => json({ items, nextSyncToken, nextPageToken });
const cal = (): Runner => { const box = new Box(); return new Runner(makeCalendarConnector({ token, rows: () => box, config: async () => ({}), backoffMs: 1, now: () => Date.parse("2026-12-29T00:00:00Z") }), box); };
const mine = { id: "me@x", summary: "내 달력", primary: true, accessRole: "owner" };

await t("캘린더: 일시 표기 — 종일은 끝 날짜가 하루 뒤로 온다", () => {
  assert.equal(whenLine({ start: { date: "2026-12-10" }, end: { date: "2026-12-11" } }), "2026-12-10 (종일)");
  assert.equal(whenLine({ start: { date: "2026-12-10" }, end: { date: "2026-12-13" } }), "2026-12-10 ~ 2026-12-12 (종일)");
  assert.equal(whenLine(ev("a")), "2026-12-10 10:00 ~ 11:00 (Asia/Seoul)");
});
await t("캘린더: 첫 회 1년 · 휴일 달력과 생일 제외 · 글에 장소와 참석자", async () => {
  const r = cal();
  gc({ cals: [mine, { id: "ko.south_korea#holiday@group.v.calendar.google.com", accessRole: "reader" }, { id: "busy@x", accessRole: "freeBusyReader" }],
    events: { "me@x|first": ep([ev("a", { location: "3층", attendees: [{ email: "k@x", displayName: "김", responseStatus: "accepted" }], description: "<b>안건</b>" })], undefined, "p2"), "me@x|p2": ep([ev("bd", { eventType: "birthday" })], "s1") } });
  const got = await r.run();
  assert.equal(got.length, 1);
  assert.equal(got[0].body, "일시: 2026-12-10 10:00 ~ 11:00 (Asia/Seoul)\n장소: 3층\n참석자: 김 <k@x> (참석)\n\n안건");
  assert.equal(got[0].provenance.external_id, "me@x:a"); assert.equal(got[0].provenance.instance, "me@x");
  assert.ok(calls.some((c) => c.includes("timeMin=2025-12-29")));
  assert.equal(got[0].occurred_at, "2026-12-01T00:00:00Z", "앞날 일정은 적은 시각");
});
await t("캘린더: 다음 실행은 표식으로 바뀐 것만 · 취소된 일정을 지운다 · 뺀 달력의 일정도 지운다", async () => {
  const r = cal(); const team = { id: "team@x", summary: "팀", accessRole: "reader" };
  gc({ cals: [mine, team], events: { "me@x|first": ep([ev("a"), ev("b")], "s1"), "team@x|first": ep([ev("t")], "u1") } });
  await r.run();
  gc({ cals: [mine], events: { "me@x|s1": ep([{ id: "a", status: "cancelled" }, ev("b", { summary: "바뀜" })], "s2") } });
  const got = await r.run();
  assert.deepEqual(got.map((x) => x.title), ["바뀜"]);
  assert.deepEqual(r.box.removed.sort(), ["me@x:a", "team@x:t"]);
  assert.deepEqual((r.state as { calendars: unknown }).calendars, { "me@x": "s2" });
});
await t("캘린더: 표식 만료(410) → 그 달력만 다시, 읽은 기간 밖과 반복 묶음은 지우지 않는다", async () => {
  const r = cal();
  const at = (d: string) => ({ start: { dateTime: d }, end: { dateTime: d } });
  gc({ cals: [mine], events: { "me@x|first": ep([ev("old", at("2025-01-01T00:00:00Z")), ev("rep", { recurrence: ["RRULE:FREQ=WEEKLY"] }), ev("x"), ev("y")], "s1") } });
  await r.run();
  gc({ cals: [mine], events: { "me@x|s1": () => json({}, 410), "me@x|first": ep([ev("y")], "s7") } });
  await r.run();
  assert.deepEqual(r.box.removed, ["me@x:x"]);
});

globalThis.fetch = realFetch;
console.log(`\n${pass} passed`);
