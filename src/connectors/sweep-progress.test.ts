// #6921 첫(전량) 수집을 이어 읽기 — 배포 재기동에 끊긴 슬랙 첫 수집이 매번 첫 채널부터 다시 돌던 것.
//
//  사양:
//   A 진도 기록 — 적기 전에 받은 자료를 먼저 저장한다 · 저장에 실패한 것이 있으면 적지 않는다 · 모양이 어긋난 기록은 없던 것으로 본다.
//   B 슬랙 — 끊긴 뒤 다시 돌리면 끝낸 채널은 부르지 않고, 읽다 만 채널은 끊긴 글부터 과거로 읽는다 · 두 실행을 합치면 빠진 글이 없다 ·
//      시작일이 달라졌으면 다시 읽는다 · 증분에는 진도를 쓰지 않는다 · 끝낸 지 6시간이 지난 채널은 새 글만 받는다.
//   C 한 번에 15건만 받는 앱에서도 한 채널을 7,500건에서 자르지 않는다(종전: 500페이지 × 15건).
//   D 커서는 수집을 시작한 때를 넘지 않는다 — 넘으면 먼저 읽은 채널에 그 사이 달린 답글을 다음 증분이 건너뛴다.
//  실행: npm run build && node dist/connectors/sweep-progress.test.js  (DB·네트워크 불요)
import assert from "node:assert/strict";
import { historyBackfill } from "./slack.js";
import { parseSweepState, SweepProgress, type SweepState } from "./sweep-progress.js";
import { planCursorWrite } from "./sync-cursor.js";
import type { RawItem } from "./types.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

const NOW = "2026-12-29T00:00:00.000Z";
/** 저장소를 흉내낸 진도 — saved 는 마지막으로 적힌 기록(다음 실행이 읽는 것). */
function store(prev: SweepState | null = null): { p: SweepProgress; log: string[]; fail: { on: boolean }; saved: () => SweepState | null } {
  let saved: SweepState | null = prev ? structuredClone(prev) : null;
  const log: string[] = []; const fail = { on: false };
  const p = new SweepProgress(saved ? structuredClone(saved) : null, NOW, {
    flush: async () => { log.push("flush"); }, failed: () => fail.on, maxMs: () => 1_000,
    save: async (s) => { log.push("save"); saved = structuredClone(s); },
  });
  return { p, log, fail, saved: () => saved };
}

await t("A1 받은 자료를 저장한 다음에 진도를 적는다", async () => {
  const s = store(); await s.p.page("k", "10.0"); assert.deepEqual(s.log, ["flush", "save"]); assert.equal(s.saved()?.part.k, "10.0");
});
await t("A2 저장에 실패한 것이 있으면 진도를 적지 않는다 — 다음 실행이 다시 읽는다", async () => {
  const s = store(); s.fail.on = true; await s.p.done("k", 5); assert.equal(s.saved(), null);
});
await t("A3 끝낸 단위는 «읽다 만» 에서 빠지고, 첫 시작 시각과 본 최대 시각을 이어 간다", async () => {
  const s = store({ started: "2026-12-28T00:00:00.000Z", max: "2026-12-28T05:00:00.000Z", done: {}, part: { k: "9.0" } });
  await s.p.done("k", Date.parse(NOW));
  assert.deepEqual(s.saved(), { started: "2026-12-28T00:00:00.000Z", max: "2026-12-28T05:00:00.000Z", done: { k: NOW }, part: {} });
});
await t("A4 모양이 어긋난 기록은 없던 것으로 본다", () => {
  for (const c of [null, {}, { sweep: 1 }, { sweep: { started: "x" } }]) assert.equal(parseSweepState(c as never), null);
  assert.deepEqual(parseSweepState({ sweep: { started: NOW, done: { a: NOW, b: 3 }, part: null } }), { started: NOW, done: { a: NOW }, part: {} });
});

// ── 가짜 슬랙 — 채널마다 글 n개(최신부터 거꾸로), 한 번에 perPage 건. dieAfter 번째 history 호출에서 끊는다. ──
class Killed extends Error {}
function fakeSlack(chans: Record<string, number>, o: { perPage?: number; dieAfter?: number; base?: number } = {}) {
  const per = o.perPage ?? 15; const base = o.base ?? 1_790_000_000;
  const hist: URLSearchParams[] = [];
  const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  const f = (async (input: string | URL | Request): Promise<Response> => {
    const u = new URL(input instanceof Request ? input.url : String(input)); const q = u.searchParams;
    switch (u.pathname.replace(/^\/api\//, "")) {
      case "auth.test": return json({ ok: true, team_id: "T1", url: "https://acme.slack.com/" });
      case "users.list": return json({ ok: true, members: [] });
      case "users.conversations": return json({ ok: true, channels: Object.keys(chans).map((id) => ({ id, name: id })) });
      case "files.list": return json({ ok: true, files: [], paging: { pages: 1 } });
      case "conversations.history": {
        if (o.dieAfter !== undefined && hist.length >= o.dieAfter) throw new Killed("끊김");
        hist.push(q);
        const all = Array.from({ length: chans[q.get("channel")!] }, (_, i) => (base + i).toFixed(6)).reverse()
          .filter((ts) => (!q.get("latest") || +ts <= +q.get("latest")!) && (!q.get("oldest") || +ts >= +q.get("oldest")!));
        const from = Number(q.get("cursor") ?? 0); const more = from + per < all.length;
        return json({ ok: true, messages: all.slice(from, from + per).map((ts) => ({ ts, user: "U1", text: `글 ${ts}` })),
          response_metadata: { next_cursor: more ? String(from + per) : "" } });
      }
    }
    throw new Error(`안 부르기로 한 호출: ${u.pathname}`);
  }) as typeof fetch;
  return { f, hist };
}
async function run(f: typeof fetch, p?: SweepProgress, cfg: Record<string, string> = {}, since?: number): Promise<{ ids: string[]; err?: unknown }> {
  const real = globalThis.fetch; const log = console.log; const warn = console.warn;
  globalThis.fetch = f; console.log = () => {}; console.warn = () => {};
  const ids: string[] = [];
  try {
    for await (const it of historyBackfill("xoxb-test", cfg, since, "bot", undefined, p)) ids.push(String((it as RawItem).provenance.external_id));
    return { ids };
  } catch (err) { return { ids, err }; } finally { globalThis.fetch = real; console.log = log; console.warn = warn; }
}

const CH = { C1: 40, C2: 40, C3: 5 };
const whole = (await run(fakeSlack(CH).f)).ids;
await t("B0 준비 — 끊기지 않은 수집은 85건", () => assert.equal(new Set(whole).size, 85));

await t("B1 끊긴 뒤 이어 읽는다 — 끝낸 채널은 안 부르고, 읽다 만 채널은 끊긴 글부터 · 합치면 빠짐없다", async () => {
  const one = store(); const a = fakeSlack(CH, { dieAfter: 5 });
  const r1 = await run(a.f, one.p); // C1 세 페이지 + C2 두 페이지까지 읽고 끊긴다(그 뒤 채널도 못 읽는다)
  assert.ok(r1.err); assert.ok(r1.ids.length < 85);
  const two = store(one.saved()); const b = fakeSlack(CH);
  const r2 = await run(b.f, two.p);
  assert.equal(r2.err, undefined);
  assert.ok(!b.hist.some((q) => q.get("channel") === "C1"), "끝낸 C1 을 다시 불렀다");
  assert.equal(b.hist[0].get("channel"), "C2"); assert.ok(b.hist[0].get("latest"), "C2 를 처음부터 읽었다");
  assert.deepEqual([...new Set([...r1.ids, ...r2.ids])].sort(), [...whole].sort());
  assert.ok(r2.ids.length <= 15, `이어 읽을 것은 C2 의 10건과 C3 의 5건뿐인데 ${r2.ids.length}건을 읽었다`);
});
await t("B2 시작일을 앞당겼으면 «이미 읽었다» 로 건너뛰지 않는다", async () => {
  const one = store(); await run(fakeSlack(CH).f, one.p, { backfill_since: "2026-09-21T14:14:00Z" });
  const b = fakeSlack(CH); const r = await run(b.f, store(one.saved()).p);
  assert.equal(r.ids.length, 85);
});
await t("B3 증분에는 진도를 쓰지 않는다", async () => {
  const s = store(); await run(fakeSlack(CH).f, s.p, {}, Date.parse("2026-09-01T00:00:00Z")); assert.equal(s.saved(), null); assert.equal(s.p.used, false);
});
await t("B4 끝낸 지 6시간이 지난 채널은 그 뒤 새 글만 받는다", async () => {
  const mid = (1_790_000_000 + 30) * 1000;
  const s = store({ started: new Date(mid).toISOString(), done: Object.fromEntries(Object.keys(CH).map((c) => [`T1/${c}@0`, new Date(mid).toISOString()])), part: {} });
  const b = fakeSlack(CH); const real = Date.now; Date.now = () => mid + 7 * 3_600_000;
  try { const r = await run(b.f, s.p); assert.equal(r.ids.length, 20); } finally { Date.now = real; }
  assert.ok(b.hist.every((q) => q.get("oldest")));
});

await t("B5 속도 제한으로 기다리는 동안에도 한 줄을 남긴다 — 감시자가 15분 침묵을 멈춤으로 보고 끊지 않게", async () => {
  const s = fakeSlack({ C1: 3 }); let n = 0; const lines: string[] = []; const real = globalThis.fetch; const log = console.log;
  globalThis.fetch = (async (i: string | URL | Request) => String(i).includes("conversations.history") && n++ === 0
    ? new Response("", { status: 429, headers: { "retry-after": "1" } }) : s.f(i as never)) as typeof fetch;
  console.log = (m: unknown) => { lines.push(String(m)); };
  try { for await (const _ of historyBackfill("xoxb-test", {}, undefined, "bot")) { /* 받기만 */ } } finally { globalThis.fetch = real; console.log = log; }
  assert.ok(lines.some((l) => /속도 제한 — 1초 기다립니다/.test(l)), lines.join("\n"));
});

await t("C1 한 번에 15건만 받아도 한 채널의 9,000건을 끝까지 읽는다", async () => {
  assert.equal((await run(fakeSlack({ C1: 9_000 }).f)).ids.length, 9_000);
});

await t("D1 커서는 수집을 시작한 때를 넘지 않는다", () => {
  const start = Date.parse(NOW); const base = { prevIso: undefined, prevMs: 0, mirrorFailures: 0, prevRetry: [], post: null };
  assert.equal(planCursorWrite({ ...base, maxMs: start + 3_600_000, startMs: start }).write?.max_updated_iso, NOW);
  assert.equal(planCursorWrite({ ...base, maxMs: start - 5_000, startMs: start }).write?.max_updated_iso, new Date(start - 5_000).toISOString());
  assert.equal(planCursorWrite({ ...base, prevIso: NOW, prevMs: start, maxMs: start + 9_000, startMs: start }).write, null);
});

console.log(`\n${pass} passed`);
