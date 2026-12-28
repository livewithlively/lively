// 아웃룩 메일 직접 수집(#6921) — Claude 의 Microsoft 365 커넥터. 가짜 통로에 대본을 물려 **부른 목록**과, 그 원문을 저장 단계의 셈
//  (harvestUnits · harvestListing)에 넣은 결과를 함께 본다. 픽스처는 실측(2026-12-17)과 도구 설명의 모양만 옮긴 합성 글이다.
//
//  엣지 표(사양 → 시나리오)
//   ── P 계획 ──
//   P1 Claude 만 아웃룩을 안다(ChatGPT 는 아니다) · 단위 = 메일함 주소 · 처음 읽기 14일 · 하루 구간 · 저장된 구간 · 끝이 최근 10분 안이면 «지금»
//   P2 모델에게 시키는 지시가 없다 — 모델 판에는 안 실리고(경고 없이 빠진다) 직접 판에는 실린다 · 목록도 같다
//   P3 일감 — 메일함 주소를 모르면 만들지 않는다 · 도구 표에는 읽기 셋뿐 · 원문의 도구 이름이 저장 단계에서 그대로 풀린다
//   ── M 메일함 ──
//   M1 주소 확인이 첫 호출 · mail 이 비면 userPrincipalName · 대소문자 무시      M2 다른 주소 · 모르는 주소 · 실패 → 검색 0건 · 원문 0건
//   M3 목록 실행 — 메일함 하나 · «전부» 아님
//   ── W 구간 · 쪽 ──
//   W1 인자(끝이 있는 구간 · «지금» 구간) · 모든 폴더 · 정렬 칸 없음 · 다 읽음 · 위치 = 구간 끝(«지금» 이면 10분 앞)
//   W2 다음 쪽(offset · cursor) · 정확히 10쪽 다 읽음 · 11쪽 못 다 읽음 · 꽉 찬 쪽에 꼬리가 없으면 못 다 읽음 · 말한 전체 수보다 적으면 못 다 읽음
//   W3 구간 밖 메일은 열지 않는다(양 끝은 넣는다) · 열어 보니 구간 밖이면 버린다
//   ── D 받지 않는 폴더 ──
//   D1 지운 편지함 · 정크의 메일은 열지도 저장하지도 않는다(같은 id · 글자가 다른 id)      D2 id 가 아예 다르면 폴더 id 로 뺀다      D3 임시 보관 메일
//   D4 폴더 하나라도 못 찾으면 저장 0건 · 위치 그대로      D5 폴더의 메일을 열지 못해 폴더 id 를 모르면 저장 0건 · 그 폴더의 다른 메일로 알아본다
//   D6 폴더 검색이 비면 그대로 믿지 않는다 — 구간 없이 찾아 메일이 오면 믿고, 그것도 비면 없는 폴더 이름이 오류로 올 때만 믿는다
//   D7 폴더 검색이 구간의 메일을 전부 뺐으면 없는 폴더 이름으로 확인한다(이름을 무시하고 다 주는 도구면 저장하지 않되 다 읽었다고도 하지 않는다)
//   ── E 빈 결과 · 실패 ──
//   E1 조용한 구간 — 한 통짜리 검색으로 확인하면 다 읽음      E2 확인 검색도 비면 못 다 읽음      E3 메일 하나 실패 → 나머지 저장 · 못 다 읽음
//   E4 모양이 다른 결과 → 못 푼 결과 · 저장 0건      E5 검색 실패 → 폴더 검색 · 열기 0건
//   ── G 안 열리는 메일 · 멈춤 ──
//   G1 다른 메일은 열리는데 그 메일만 안 열리면 세고 같은 구간에 머문다(구간을 줄이지 않는다 · 물러섰다 다시)
//   G2 정한 횟수에 닿으면 그 메일만 건너뛰고 앞으로 간다 · 건너뛴 수가 남는다 · 다시 열리면 저장하고 세던 것을 버린다
//   G3 구간에 그 메일뿐이면 다른 메일을 하나 열어 본다 — 그것도 안 열리면 세지 않는다 · 확인용 메일은 저장하지 않는다
//   G4 시도하지 못한 메일(마감 등)이 섞이면 세지 않고 구간을 줄인다      G5 최소 구간 300초 — 그보다 짧게는 못 줄이고 멈춘 것으로 적는다
//   ── R 자료 ──
//   R1 좌표 · 칸이 마이크로소프트 API 커넥터(connectors/outlook.ts)와 같다      R2 이어 붙은 JSON 풀이
//   R3 같은 메일 — internetMessageId 만 같으면 합치지 않는다(보낸 사람 · 제목 · 시각까지 같아야 한다)
import assert from "node:assert/strict";
import { toRawItem } from "../../../connectors/outlook.js";
import {
  MIN_WINDOW_SEC, OUTLOOK_MIN_WINDOW_SEC, PAGES_PER_UNIT, collectPrompt, collectsApp, directOnlyApp, harvestListing, harvestUnits, pickUnitsForRun, readNoteOf, storedSpan,
  unitInstruction, unitWindow, validUnitRef,
  type AssignedLike, type CollectPlan, type PlannedUnit,
} from "../collect-plan.js";
import { readCapture, type Capture, type CaptureFile } from "../connector-parse.js";
import { jsonObjects, OUTLOOK_NO_FOLDER, OUTLOOK_SKIP_AFTER, outlookProbeArgs } from "../outlook-parse.js";
import { mailMark, settleMailIds } from "../outlook-same.js";
import { AppStop, DIRECT_TOOLS, makeGate, RunStop } from "./access.js";
import { callResultOf, captureToolName, failed, type CallResult, type ChannelApp } from "./channel.js";
import { directJob } from "./job.js";
import { readListing, readUnits } from "./read-order.js";

let pass = 0;
const t = async (name: string, fn: () => unknown): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

type Args = Record<string, unknown>;
const BOX = "me@example.com";
const PLANNED = Date.parse("2026-12-20T10:00:00Z") / 1000;
const SINCE = Date.parse("2026-12-18T00:00:00Z") / 1000, UNTIL = SINCE + 86400;
const UNIT: PlannedUnit = { id: 7, app: "outlook", instance: "default", ref: BOX, kind: "mailbox", connector: "Microsoft 365", since: String(SINCE), until: String(UNTIL) };
const OPEN: PlannedUnit = { ...UNIT, since: String(PLANNED - 7200), until: null };
const WINDOW = { afterDateTime: "2026-12-17T23:59:00Z", beforeDateTime: "2026-12-19T00:01:00Z", limit: 25 };
const plan = (u: PlannedUnit = UNIT): CollectPlan => ({ mode: "collect", units: [u], planned_at: PLANNED });

const id = (n: number): string => `AAMkAGI2TG9iZXJ${String(n).padStart(4, "0")}AAA=`;
const uri = (x: string): string => `mail:///messages/${x}`;
const IN = "2026-12-18T09:00:00Z";
const hit = (x: string, at = IN): Args => ({ uri: uri(x), id: x, subject: "제목 {중괄호} \"따옴표\"", sender: "kim@example.com", receivedDateTime: at, summary: "요약", isDraft: false, offset: 0 });
/** 검색 한 쪽 — 메일마다 JSON 한 덩어리, 맨 뒤에 꼬리. 메일도 꼬리도 없으면 빈 글. */
const page = (hits: Args[], tail?: Args): string[] => [...hits, ...(tail ? [tail] : [])].map((x) => JSON.stringify(x));
const mail = (x: string, o: Args = {}): Args => ({
  id: x, subject: "출시 일정", bodyPreview: "미리보기", sender: { name: "Kim", address: "Kim@Example.com" }, toRecipients: [{ name: "Me", address: BOX }], ccRecipients: [],
  body: { contentType: "html", content: "<html><body><p>1월 5일에 냅니다&nbsp;.</p></body></html>" }, receivedDateTime: IN, sentDateTime: IN, hasAttachments: false, isDraft: false,
  conversationId: "conv-1", internetMessageId: `<${x}@mail.example.com>`, webLink: `https://outlook.office365.com/owa/?ItemID=${encodeURIComponent(x)}`, parentFolderId: "folder-inbox", ...o,
});
const ME = { id: "u1", displayName: "Me", mail: "Me@Example.com", userPrincipalName: "me_example.com#EXT#@tenant.onmicrosoft.com" };

/**
 * 대본 — me · search(폴더 이름 또는 "") · probe(구간 없는 확인 검색 — 전체) · folderProbe(같은 것 — 폴더마다) · noFolder(없는 폴더 이름) · read(id).
 *  {__err} 는 실패. 안 준 것은 기본값(내 주소 · 구간에는 빈 폴더 · 폴더마다 옛 메일 한 통 · 없는 폴더는 오류 · 그 id 의 메일).
 */
interface Script { me?: Args; search?: (folder: string, a: Args, n: number) => unknown; probe?: unknown; folderProbe?: (folder: string) => unknown; noFolder?: unknown; read?: (x: string) => unknown }
const OLD = "2025-01-01T00:00:00Z";
async function play(s: Script, p: CollectPlan = plan(), mailbox: string | null = BOX) {
  const calls: Array<[string, Args]> = [], files: CaptureFile[] = [], appCodes: Record<string, string> = {};
  const nth = new Map<string, number>();
  const answer = (tool: string, a: Args): unknown => {
    if (tool === "get_me") return s.me ?? ME;
    if (tool === "read_resource") { const x = String(a.uri).slice(uri("").length); return s.read ? s.read(x) : mail(x); }
    const folder = String(a.folderName ?? "");
    if (folder === OUTLOOK_NO_FOLDER) return s.noFolder ?? { __err: "NOT_FOUND: folder" };
    if (a.afterDateTime === outlookProbeArgs().afterDateTime) return folder ? (s.folderProbe ? s.folderProbe(folder) : page([hit(id(folder === "Junk Email" ? 9001 : 9002), OLD)])) : s.probe ?? page([hit(id(9999), OLD)]);
    nth.set(folder, (nth.get(folder) ?? 0) + 1);
    return s.search ? s.search(folder, a, nth.get(folder)!) : [];
  };
  const channel = {
    async call(_app: string, tool: string, args: Args): Promise<CallResult> {
      calls.push([tool, args]);
      const a = answer(tool, args);
      if (a && typeof a === "object" && "__err" in a) return failed(String((a as { __err: unknown }).__err), []);
      const texts = Array.isArray(a) ? a : [typeof a === "string" ? a : JSON.stringify(a)];
      return callResultOf({ content: texts.map((text) => ({ type: "text", text })) }, []);
    },
  };
  const tools = new Set(DIRECT_TOOLS.claude.outlook ?? []);
  const apps = new Map<string, ChannelApp>([["outlook", { status: "connected", tools, readTools: tools }]]);
  const gate = makeGate({ provider: "claude", channel, apps, emit: (f) => files.push(f), deadline: Infinity });
  let stop: string | null = null;
  try {
    if (p.mode === "listing") await readListing(gate, "claude", p.app!, mailbox);
    else await readUnits(gate, "claude", p, { mailbox, skip: () => false, onAppStop: (a, e) => { appCodes[a] = e.code; } });
  } catch (e) {
    if (e instanceof AppStop) appCodes.outlook = e.code; else if (e instanceof RunStop) stop = e.code; else throw e;
  }
  const caps = files.map((f) => readCapture(f)!) as Capture[];
  const h = p.mode === "collect" ? harvestUnits(caps.filter((c) => c.error == null), p.units!, { plannedAt: PLANNED, failed: caps.filter((c) => c.error != null), requirePrimary: true }).byUnit.get(7)! : null;
  return {
    calls, files, caps, stop, appCodes, h: h!, ids: h?.items.map((i) => i.provenance.external_id).sort() ?? [],
    opened: calls.filter(([x]) => x === "read_resource").map(([, a]) => String(a.uri).slice(uri("").length)),
    folders: calls.filter(([x]) => x === "outlook_email_search").map(([, a]) => String(a.folderName ?? "")),
  };
}
const main = (...pages: unknown[]) => (folder: string, _a: Args, n: number): unknown => (folder ? [] : pages[n - 1]);

// ═══ P ═══
const assigned = (o: Partial<AssignedLike> = {}): AssignedLike => ({ id: 7, app: "outlook", instance: "default", ref: BOX, kind: "mailbox", read_at: null, cursor: null, last_item_at: null, from_collector: false, ...o });
await t("P1 계획 — Claude 만 · 메일함 주소 · 처음 14일 · 하루 구간 · 저장된 구간 · 최근 10분은 «지금» 으로 본다", () => {
  assert.deepEqual([collectsApp("claude", "outlook"), collectsApp("chatgpt", "outlook"), collectsApp("chatgpt", "outlookmail"), collectsApp("claude", "onedrive"), collectsApp("claude", "dropbox")], [true, false, false, false, false]);
  assert.deepEqual([validUnitRef("outlook", BOX), validUnitRef("outlook", "not-a-mailbox"), validUnitRef("outlook", `a" b@x`)], [true, false, false]);
  const now = PLANNED * 1000, day = 86400;
  const [u] = pickUnitsForRun([assigned()], { now });
  assert.deepEqual([u.connector, u.since, u.until, u.span, u.search], ["Microsoft 365", String(PLANNED - 14 * day), String(PLANNED - 13 * day), null, undefined]);
  const at = (after: number, span?: number) => unitWindow({ app: "outlook", cursor: { after, ...(span ? { span } : {}) }, last_item_at: null, from_collector: false }, now);
  assert.deepEqual(at(PLANNED - 7200, 3600), { since: String(PLANNED - 7200), until: String(PLANNED - 3600), span: 3600 });
  assert.equal(at(PLANNED - day - 601).until, String(PLANNED - 601));
  assert.equal(at(PLANNED - day - 600).until, null, "끝이 10분 안이면 아직 색인되지 않은 메일이 있을 수 있다");
});
await t("P2 모델에게 시키는 지시가 없다 — 모델 판에는 안 실리고 직접 판에는 실린다", () => {
  assert.equal(unitInstruction(UNIT), null);
  const slack: PlannedUnit = { id: 1, app: "slack", instance: "T", ref: "C0AAAAAAA1", kind: "channel", connector: "Slack", since: "1787000000.000000" };
  assert.deepEqual(collectPrompt([UNIT, slack]).units.map((u) => u.id), [1]);
  assert.deepEqual(collectPrompt([UNIT, slack], [], { direct: true }).units.map((u) => u.id), [7, 1]);
  assert.ok(!collectPrompt([UNIT, slack], [], { direct: true }).prompt.includes(BOX));
  assert.deepEqual([directOnlyApp("claude", "outlook"), directOnlyApp("claude", "gmail"), directOnlyApp("claude", "slack"), directOnlyApp("claude", "notion"), directOnlyApp("claude", "constructor")], [true, false, false, false, false]);
});
await t("P3 일감 · 도구 표 · 원문의 도구 이름", () => {
  assert.throws(() => directJob({ plan: plan(), mailbox: null }), /메일함 주소/);
  assert.throws(() => directJob({ plan: { mode: "listing", app: "outlook" }, mailbox: "" }), /메일함 주소/);
  assert.equal(directJob({ plan: plan(), mailbox: BOX }).mailbox, BOX);
  assert.deepEqual([...DIRECT_TOOLS.claude.outlook], ["get_me", "outlook_email_search", "read_resource"]);
  const name = captureToolName("claude", "outlook", "outlook_email_search");
  assert.equal(name, "mcp__claude_ai_Microsoft_365__outlook_email_search");
  const c = readCapture({ tool_name: name, tool_input: {}, tool_response: "" })!;
  assert.deepEqual([c.connector, c.tool], ["Microsoft 365", "outlook_email_search"]);
});

// ═══ M ═══
await t("M1 메일함 주소를 먼저 확인한다 — mail 이 비면 userPrincipalName", async () => {
  const r = await play({ search: main(page([hit(id(1))], { totalResultCount: 1 })) });
  assert.deepEqual([r.calls[0], r.appCodes, r.h.complete], [["get_me", {}], {}, true]);
  const upn = await play({ me: { ...ME, mail: null, userPrincipalName: "ME@example.com" }, search: main(page([hit(id(1))], { totalResultCount: 1 })) });
  assert.deepEqual([upn.appCodes, upn.h.complete], [{}, true]);
});
await t("M2 다른 메일함 · 모르는 주소 · 확인 실패 → 검색도 원문도 없다", async () => {
  for (const [me, code] of [[{ ...ME, mail: "other@example.com", userPrincipalName: BOX }, "mailbox"], [{ id: "u1", displayName: "Me" }, "mailbox-unknown"], [{ __err: "boom" }, "mailbox-unknown"]] as const) {
    const r = await play({ me: me as Args });
    assert.deepEqual([r.calls.length, r.appCodes, r.files.filter((f) => !f.failed).length, r.ids], [1, { outlook: code }, 0, []], code);
  }
  const ref = await play({}, plan({ ...UNIT, ref: "other@example.com" }));
  assert.deepEqual([ref.calls.length, ref.appCodes], [0, { outlook: "mailbox" }]);
  //  저장 단계도 다시 본다 — 주소 원문이 없거나 다른 판의 메일은 넣지 않는다.
  const ok = await play({ search: main(page([hit(id(1))], { totalResultCount: 1 })) });
  const again = (caps: Capture[]) => { const x = harvestUnits(caps, [UNIT], { plannedAt: PLANNED }); return [x.byUnit.get(7)!.items.length, x.byUnit.get(7)!.complete, x.stray > 0]; };
  assert.deepEqual(again(ok.caps), [1, true, false]);
  assert.deepEqual(again(ok.caps.filter((c) => c.tool !== "get_me")), [0, false, true]);
  assert.deepEqual(again(ok.caps.map((c) => (c.tool === "get_me" ? { ...c, json: { ...ME, mail: "other@example.com" } } : c))), [0, false, true]);
});
await t("M3 목록 실행 — 메일함 하나 · «전부» 아님 · 다른 메일함이면 원문 0건", async () => {
  const r = await play({}, { mode: "listing", app: "outlook" });
  assert.deepEqual(r.calls, [["get_me", {}]]);
  assert.deepEqual(harvestListing(r.caps, "outlook"), { units: [{ ref: BOX, name: BOX, kind: "mailbox" }], complete: false, calls: 1, unparsed: 0 });
  const other = await play({ me: { ...ME, mail: "other@example.com" } }, { mode: "listing", app: "outlook" });
  assert.deepEqual([other.appCodes, other.files.length], [{ outlook: "mailbox" }, 0]);
});

// ═══ W ═══
await t("W1 구간의 인자 — 모든 폴더 · 정렬 칸 없음 · 다 읽으면 구간 끝으로", async () => {
  const r = await play({ search: main(page([hit(id(1)), hit(id(2))], { totalResultCount: 2 })) });
  assert.deepEqual(r.calls, [
    ["get_me", {}], ["outlook_email_search", WINDOW],
    ["outlook_email_search", { folderName: "Deleted Items", ...WINDOW }], ["outlook_email_search", { folderName: "Junk Email", ...WINDOW }],
    ["outlook_email_search", outlookProbeArgs("Deleted Items")], ["outlook_email_search", outlookProbeArgs("Junk Email")],
    ["read_resource", { uri: uri(id(1)) }], ["read_resource", { uri: uri(id(2)) }],
  ]);
  assert.deepEqual([r.h.complete, r.h.why, r.h.nextCursor, r.h.primaryRead, r.h.unparsed, r.ids], [true, null, { after: UNTIL }, true, 0, [id(1), id(2)]]);
  assert.deepEqual([r.h.sample, r.h.lastItemAt], [{ e: UNTIL, s: 86400, n: 2 }, "2026-12-18T09:00:00.000Z"]);
  const at = new Date((PLANNED - 60) * 1000).toISOString();
  const now = await play({ search: main(page([hit(id(3), at)], { totalResultCount: 1 })), read: (x) => mail(x, { receivedDateTime: at }) }, plan(OPEN));
  assert.deepEqual(now.calls[1], ["outlook_email_search", { afterDateTime: "2026-12-20T07:59:00Z", limit: 25 }]);
  assert.deepEqual([now.h.complete, now.h.nextCursor, now.ids], [true, { after: PLANNED - 600 }, [id(3)]], "최근 메일도 저장하되 위치는 10분 앞에 둔다");
});
await t("W2 쪽 — offset · cursor 로 잇는다 · 10쪽까지 · 끝을 모르는 쪽과 모자란 수는 «다 읽음» 이 아니다", async () => {
  const two = await play({ search: main(page([hit(id(1))], { nextOffset: 25 }), page([hit(id(2))], { totalResultCount: 2 })) });
  assert.deepEqual([two.calls[2], two.h.complete, two.ids], [["outlook_email_search", { ...WINDOW, offset: 25 }], true, [id(1), id(2)]]);
  const cur = await play({ search: main(page([hit(id(1))], { nextCursor: "abc" }), page([hit(id(2))])) });
  assert.deepEqual([cur.calls[2], cur.h.complete], [["outlook_email_search", { ...WINDOW, cursor: "abc" }], true]);
  for (const [total, complete] of [[PAGES_PER_UNIT, true], [PAGES_PER_UNIT + 1, false]] as const) {
    const r = await play({ search: (f, _a, n) => (f ? [] : page([hit(id(n))], n < total ? { nextOffset: n * 25 } : { totalResultCount: total })) });
    assert.deepEqual([r.folders.filter((x) => !x).length, r.h.complete, r.ids.length], [PAGES_PER_UNIT, complete, PAGES_PER_UNIT], `${total}쪽`);
    if (!complete) assert.deepEqual(r.h.nextCursor, { after: SINCE, span: 43200 });
  }
  const full = await play({ search: main(page(Array.from({ length: 25 }, (_, i) => hit(id(i))))) });
  assert.deepEqual([full.h.complete, full.h.why, full.ids.length], [false, "쪽을 끝까지 못 읽음", 25]);
  const short = await play({ search: main(page([hit(id(1))], { totalResultCount: 3 })) });
  assert.deepEqual([short.h.complete, short.ids], [false, [id(1)]]);
  const more = await play({ search: main(page([hit(id(1))], { moreResults: true })) });
  assert.equal(more.h.complete, false);
});
await t("W3 겹쳐 찾은 구간 밖 메일은 열지 않는다 · 양 끝은 넣는다 · 열어 보니 밖이면 버린다", async () => {
  const iso = (s: number) => new Date(s * 1000).toISOString();
  const when: Record<string, string> = { [id(1)]: iso(SINCE - 1), [id(2)]: iso(SINCE), [id(3)]: iso(UNTIL), [id(4)]: iso(UNTIL + 1) };
  const r = await play({ search: main(page(Object.entries(when).map(([x, at]) => hit(x, at)), { totalResultCount: 4 })), read: (x) => mail(x, { receivedDateTime: when[x] }) });
  assert.deepEqual([r.opened, r.ids, r.h.complete], [[id(2), id(3)], [id(2), id(3)], true]);
  const { receivedDateTime: _r, ...undated } = hit(id(5));
  const late = await play({ search: main(page([undated], { totalResultCount: 1 })), read: (x) => mail(x, { receivedDateTime: iso(UNTIL + 5) }) });
  assert.deepEqual([late.opened, late.ids, late.h.complete], [[id(5)], [], true]);
});

// ═══ D ═══
const withFolders = (all: Args[], skip: Record<string, unknown>) => (folder: string): unknown => (folder ? skip[folder] ?? [] : page(all, { totalResultCount: all.length }));
await t("D1 지운 편지함 · 정크의 메일은 열지도 저장하지도 않는다 — id 의 / + 가 - _ 로 와도 같다", async () => {
  const a = "AAMk/abc+def/1234=", b = "AAMk-abc_def-1234=";
  const r = await play({ search: withFolders([hit(id(1)), hit(id(2)), hit(a)], { "Deleted Items": page([hit(id(2))], { totalResultCount: 1 }), "Junk Email": page([hit(b)], { totalResultCount: 1 }) }) });
  assert.deepEqual([r.opened, r.ids, r.h.complete], [[id(1)], [id(1)], true]);
});
await t("D2 폴더 검색의 메일이 전체 검색에 없으면 그 폴더의 id 를 알아 연 메일의 폴더로 한 번 더 뺀다", async () => {
  const folderOf: Record<string, string> = { [id(1)]: "folder-inbox", [id(2)]: "folder-deleted", [id(90)]: "folder-deleted" };
  const r = await play({ search: withFolders([hit(id(1)), hit(id(2))], { "Deleted Items": page([hit(id(90))], { totalResultCount: 1 }) }), read: (x) => mail(x, { parentFolderId: folderOf[x] }) });
  assert.deepEqual([r.opened.slice().sort(), r.ids, r.h.complete], [[id(1), id(2), id(90)], [id(1)], true]);
});
await t("D3 임시 보관 메일은 버리고 다 읽음으로 본다", async () => {
  const r = await play({ search: main(page([hit(id(1)), hit(id(2))], { totalResultCount: 2 })), read: (x) => mail(x, { isDraft: x === id(2) }) });
  assert.deepEqual([r.ids, r.h.complete], [[id(1)], true]);
});
await t("D4 받지 않는 폴더를 끝까지 못 찾으면 저장 0건 · 위치는 그대로 · 메일을 열지 않는다", async () => {
  for (const junk of [{ __err: "NOT_FOUND: folder" }, page([hit(id(3))], { nextOffset: 2000 }), "Some other text"]) {
    const r = await play({ search: withFolders([hit(id(1))], { "Junk Email": junk }) });
    assert.deepEqual([r.opened, r.ids, r.h.complete, r.h.nextCursor], [[], [], false, { after: SINCE, span: 43200 }], JSON.stringify(junk).slice(0, 40));
  }
});
await t("D5 폴더의 메일을 열지 못해 폴더를 모르면 저장 0건 · 다음 메일로 다시 알아본다", async () => {
  const s = withFolders([hit(id(1))], { "Deleted Items": page([hit(id(90)), hit(id(91))], { totalResultCount: 2 }) });
  const none = await play({ search: s, read: (x) => (x === id(1) ? mail(x) : { __err: "gone" }) });
  assert.deepEqual([none.ids, none.h.complete], [[], false]);
  const second = await play({ search: s, read: (x) => (x === id(90) ? { __err: "gone" } : mail(x, { parentFolderId: x === id(91) ? "folder-deleted" : "folder-inbox" })) });
  assert.deepEqual([second.ids, second.h.complete], [[id(1)], true]);
  //  구간 안의 지운 메일이 하나도 안 열려도 그 폴더의 옛 메일로 폴더 id 를 안다 — 지운 편지함의 메일은 여전히 저장하지 않는다.
  const older = await play({ search: withFolders([hit(id(1)), hit(id(2))], { "Deleted Items": page([hit(id(90))], { totalResultCount: 1 }) }),
    read: (x) => (x === id(90) ? { __err: "gone" } : mail(x, { parentFolderId: x === id(1) ? "folder-inbox" : "folder-deleted" })) });
  assert.deepEqual([older.ids, older.h.complete], [[id(1)], true]);
});
await t("D6 폴더 검색이 비면 그대로 믿지 않는다 — 그 폴더에서 메일을 받아 본 적이 있거나, 모르는 이름은 오류로 온다는 것을 확인했을 때만 저장한다", async () => {
  const search = main(page([hit(id(1))], { totalResultCount: 1 }));
  const seen = await play({ search });
  assert.deepEqual([seen.folders, seen.ids, seen.h.complete], [["", "Deleted Items", "Junk Email", "Deleted Items", "Junk Email"], [id(1)], true], "두 폴더에서 옛 메일이 왔다 — 더 묻지 않는다");
  const junkEmpty = (f: string): unknown => (f === "Junk Email" ? page([], { totalResultCount: 0 }) : page([hit(id(9002), OLD)]));
  const refused = await play({ search, folderProbe: junkEmpty });
  assert.deepEqual([refused.folders.at(-1), refused.ids, refused.h.complete, refused.h.unparsed], [OUTLOOK_NO_FOLDER, [id(1)], true, 0], "정크가 정말 비어 있다");
  const words = await play({ search, folderProbe: junkEmpty, noFolder: "Folder not found" });
  assert.deepEqual([words.ids, words.h.complete, words.h.unparsed], [[id(1)], true, 0], "오류 글이 결과로 와도 빈 결과와는 다르다");
  for (const noFolder of [[], [""], page([], { totalResultCount: 0 }), page([hit(id(5), OLD)]), { __err: "request timed out" }, { __err: "Error 503: service unavailable" }]) {
    const r = await play({ search, folderProbe: junkEmpty, noFolder });
    assert.deepEqual([r.opened, r.ids, r.h.complete, r.h.nextCursor], [[], [], false, { after: SINCE, span: 43200 }], JSON.stringify(noFolder).slice(0, 60));
  }
  for (const probe of [{ __err: "boom" }, "Some other text"]) {
    const r = await play({ search, folderProbe: () => probe });
    assert.deepEqual([r.ids, r.h.complete], [[], false], "확인 검색이 실패하면 아직 모른다");
  }
});
await t("D7 폴더 검색이 구간의 메일을 전부 뺐으면 폴더 이름을 알아들었는지 확인한다", async () => {
  const all = page([hit(id(1)), hit(id(2))], { totalResultCount: 2 });
  const gone = await play({ search: withFolders([hit(id(1)), hit(id(2))], { "Deleted Items": all }) });
  assert.deepEqual([gone.folders.includes(OUTLOOK_NO_FOLDER), gone.ids, gone.h.complete], [true, [], true], "정말 다 지운 메일이다");
  const ignored = await play({ search: (_f) => all, folderProbe: () => all, noFolder: all });
  assert.deepEqual([ignored.ids, ignored.h.complete], [[], false], "이름을 무시하는 도구 — 다 지운 메일이라고 적고 넘어가지 않는다");
});

// ═══ E ═══
await t("E1 조용한 구간 — 한 통짜리 검색으로 «찾기가 된다» 를 확인하면 다 읽음 · 폴더는 안 찾는다", async () => {
  for (const empty of [[], [""], page([], { totalResultCount: 0 })]) {
    const r = await play({ search: main(empty) });
    assert.deepEqual(r.calls, [["get_me", {}], ["outlook_email_search", WINDOW], ["outlook_email_search", outlookProbeArgs()]]);
    assert.deepEqual([r.h.complete, r.h.nextCursor, r.ids], [true, { after: UNTIL }, []], JSON.stringify(empty));
  }
});
await t("E2 확인 검색도 비었거나 실패하면 빈 구간을 «다 읽음» 으로 적지 않는다", async () => {
  for (const probe of [[], { __err: "boom" }, "No results"]) {
    const r = await play({ search: main([]), probe });
    assert.deepEqual([r.h.complete, r.h.advanced], [false, false], JSON.stringify(probe));
  }
});
await t("E3 메일 하나를 못 열면 나머지는 저장하고 못 다 읽음 · 다른 메일이 와도 그 메일로 치지 않는다", async () => {
  for (const bad of [{ __err: "boom" }, mail(id(1)), { id: id(2), subject: "본문 칸이 없다", receivedDateTime: IN, isDraft: false }]) {
    const r = await play({ search: main(page([hit(id(1)), hit(id(2))], { totalResultCount: 2 })), read: (x) => (x === id(2) ? bad : mail(x)) });
    assert.deepEqual([r.ids, r.h.complete, r.h.advanced], [[id(1)], false, false]);
  }
});
await t("E4 모양이 다른 검색 결과 → 못 푼 결과 · 저장 0건", async () => {
  for (const odd of [JSON.stringify({ results: [] }), "Found 3 emails", `${JSON.stringify(hit(id(1)))} 그리고`, JSON.stringify([hit(id(1))]), page([{ uri: "mail:///messages/x?owner=other@example.com" }])]) {
    const r = await play({ search: main(odd) });
    assert.deepEqual([r.h.unparsed, r.h.complete, r.ids, r.opened], [1, false, [], []], JSON.stringify(odd).slice(0, 40));
  }
});
await t("E5 검색이 실패하면 더 부르지 않는다", async () => {
  const r = await play({ search: main({ __err: "boom" }) });
  assert.deepEqual([r.calls.length, r.h.complete, r.h.primaryRead, r.ids], [2, false, false, []]);
});

// ═══ G ═══
const pair = main(page([hit(id(1)), hit(id(2))], { totalResultCount: 2 }));
const only = main(page([hit(id(2))], { totalResultCount: 1 }));
const badTwo = (x: string): unknown => (x === id(2) ? { __err: "boom" } : mail(x));
/** 저장된 위치로 다음 판의 단위를 세운다 — 저장 단계가 cursor 를 통째로 적고 다음 계획이 그것을 읽는다. */
const nextUnit = (cursor: Record<string, unknown> | null): PlannedUnit => pickUnitsForRun([assigned({ cursor })], { now: PLANNED * 1000 })[0];
await t("G1 그 메일만 안 열리면 세고 그 구간에 머문다 — 구간을 줄이지 않고 물러선다", async () => {
  for (const bad of [{ __err: "boom" }, { __err: "request timed out" }, { id: id(2), subject: "본문 칸이 없다", receivedDateTime: IN, isDraft: false }]) {
    const r = await play({ search: pair, read: (x) => (x === id(2) ? bad : mail(x)) });
    const { unopened, ...where } = r.h.nextCursor as { unopened: Record<string, number> };
    assert.deepEqual([where, Object.values(unopened), r.h.stuck, r.h.held, r.h.skipped], [{ after: SINCE }, [1], true, true, 0]);
    assert.ok(!JSON.stringify(unopened).includes(id(2).slice(0, 12)), "메일 id 를 그대로 적지 않는다");
    assert.deepEqual(readNoteOf(UNIT, r.h, { blocked: false, nowMs: PLANNED * 1000 }), { outcome: "incomplete", shrunk: false, stuck: true, halted: "메일 1통을 못 읽음" });
    assert.deepEqual(nextUnit(r.h.nextCursor).unopened, unopened, "다음 계획이 센 것을 잇는다");
  }
});
await t("G2 정한 횟수에 닿으면 그 메일만 건너뛰고 앞으로 간다 · 그 전에 열리면 저장한다", async () => {
  let cursor: Record<string, unknown> | null = { after: SINCE };
  const seen: Array<[boolean, number, number]> = [];
  for (let n = 1; n <= OUTLOOK_SKIP_AFTER; n++) {
    const u = nextUnit(cursor);
    assert.deepEqual([u.since, u.until], [String(SINCE), String(UNTIL)], "같은 구간을 다시 본다");
    const r = await play({ search: pair, read: badTwo }, plan(u));
    seen.push([r.h.complete, r.h.skipped, r.ids.length]);
    cursor = r.h.nextCursor;
  }
  assert.deepEqual(seen, [...Array.from({ length: OUTLOOK_SKIP_AFTER - 1 }, () => [false, 0, 1]), [true, 1, 1]]);
  assert.deepEqual(cursor, { after: UNTIL }, "앞으로 갔고 세던 것은 버린다");
  const { nextCursor } = (await play({ search: pair, read: badTwo })).h;
  const healed = await play({ search: pair }, plan(nextUnit(nextCursor)));
  assert.deepEqual([healed.ids, healed.h.complete, healed.h.skipped, healed.h.nextCursor], [[id(1), id(2)], true, 0, { after: UNTIL }]);
});
await t("G3 구간에 그 메일뿐이면 다른 메일을 하나 열어 보고, 그것도 안 열리면 세지 않는다", async () => {
  const one = await play({ search: only, read: badTwo });
  assert.deepEqual([one.opened, one.ids, Object.values(one.h.nextCursor!.unopened as object), one.h.held], [[id(2), id(9999)], [], [1], true], "확인용 메일은 저장하지 않는다");
  const down = await play({ search: only, read: () => ({ __err: "boom" }) });
  assert.deepEqual([down.h.complete, down.h.nextCursor, down.h.held], [false, { after: SINCE, span: 43200 }, undefined], "열기 전체가 고장이면 메일 탓이 아니다");
  const last = nextUnit({ after: SINCE, unopened: Object.fromEntries(Object.keys(one.h.nextCursor!.unopened as object).map((k) => [k, OUTLOOK_SKIP_AFTER - 1])) });
  const still = await play({ search: only, read: () => ({ __err: "boom" }) }, plan(last));
  assert.deepEqual([still.h.complete, still.h.skipped, still.h.nextCursor!.unopened], [false, 0, last.unopened], "세던 것은 그대로 둔다");
  const skip = await play({ search: only, read: badTwo }, plan(last));
  assert.deepEqual([skip.h.complete, skip.h.skipped, skip.ids], [true, 1, []]);
});
await t("G4 시도하지 못한 메일이 섞이거나 쪽을 다 못 읽었으면 세지 않고 구간을 줄인다", async () => {
  const r = await play({ search: pair, read: badTwo });
  const untried = harvestUnits(r.caps.filter((c) => c.error == null), [UNIT], { plannedAt: PLANNED, requirePrimary: true }).byUnit.get(7)!;
  assert.deepEqual([untried.complete, untried.held, untried.nextCursor], [false, undefined, { after: SINCE, span: 43200 }]);
  const more = await play({ search: main(page([hit(id(1)), hit(id(2))], { moreResults: true })), read: badTwo });
  assert.deepEqual([more.h.held, more.h.nextCursor], [undefined, { after: SINCE, span: 43200 }]);
});
await t("G5 최소 구간은 300초 — 바쁜 시간도 잘게 나눠 나아가고, 그보다 못 줄이면 멈춘 것으로 적는다 · 지메일은 그대로 한 시간", async () => {
  assert.deepEqual([OUTLOOK_MIN_WINDOW_SEC, storedSpan("outlook", { span: 300 }), storedSpan("outlook", { span: 299 }), storedSpan("gmail", { span: 300 }), storedSpan("gmail", { span: MIN_WINDOW_SEC })], [300, 300, null, null, 3600]);
  const busy = main(page([hit(id(1))], { moreResults: true }));
  const at = async (span: number) => { const { h } = await play({ search: busy }, plan({ ...UNIT, until: String(SINCE + span), span })); return [h.nextCursor, h.stuck]; };
  assert.deepEqual(await at(3600), [{ after: SINCE, span: 1800 }, false]);
  assert.deepEqual(await at(300), [{ after: SINCE, span: 300 }, true]);
});

// ═══ R ═══
await t("R1 자료의 좌표와 칸이 마이크로소프트 API 커넥터와 같다(온 길 표시와 폴더 이름만 다르다)", async () => {
  const x = id(1), m = mail(x, { hasAttachments: true, categories: ["빨강"], ccRecipients: [{ name: "Lee", address: "Lee@Example.com" }] });
  const r = await play({ search: main(page([hit(x)], { totalResultCount: 1 })), read: () => m });
  const g = (v: unknown) => (v as Array<Args>).map((p) => ({ emailAddress: p }));
  const want = toRawItem({ ...m, from: { emailAddress: m.sender }, toRecipients: g(m.toRecipients), ccRecipients: g(m.ccRecipients) } as never);
  const got = r.h.items[0];
  const same = ({ type, provenance, actor, title, body, fields }: typeof got): unknown => ({ type, provenance, actor, title, body, fields });
  assert.deepEqual(same(got), same({ ...want, fields: { ...want.fields, via: "claude_connector" } }));
  assert.deepEqual([got.container_ref, Date.parse(got.occurred_at!), Date.parse(got.updated_at!)], [BOX, Date.parse(want.occurred_at!), Date.parse(want.updated_at!)]);
  assert.ok(got.body!.includes("1월 5일에 냅니다"));
});
await t("R2 이어 붙은 JSON — 글 속 괄호 · 따옴표 · 줄바꿈에 속지 않고, 잘리거나 다른 글이 섞이면 풀지 않는다", () => {
  const a = { s: "}{ \"x\" \\ \n [", n: { m: [1, { k: "}" }] } };
  assert.deepEqual(jsonObjects(`${JSON.stringify(a)}\n${JSON.stringify(a, null, 2)}${JSON.stringify({})}`), [a, a, {}]);
  assert.deepEqual(jsonObjects(" \n"), []);
  for (const bad of [`${JSON.stringify(a)}{"x":`, `안내 ${JSON.stringify(a)}`, `${JSON.stringify(a)},${JSON.stringify(a)}`, "[]", "null", "{]}"]) assert.equal(jsonObjects(bad), null, bad);
});

await t("R3 같은 메일 — internetMessageId 만 같으면 합치지 않는다", () => {
  const item = (external_id: string, o: { mid?: string; from?: string; at?: string; title?: string; body?: string } = {}) => ({
    type: "message" as const, provenance: { category: "messenger" as const, system: "outlook", instance: "default", external_id }, title: o.title ?? "견적", body: o.body ?? external_id,
    actor: { external_id: o.from ?? "kim@example.com", email: o.from ?? "kim@example.com" }, occurred_at: o.at ?? "2026-12-18T09:00:00.000Z", fields: { internetMessageId: o.mid ?? "<m@x>" },
  });
  const settle = (items: ReturnType<typeof item>[], stored: ReturnType<typeof item>[] = []) => settleMailIds(items, stored.map(mailMark), BOX).map((x) => [x.provenance.external_id, x.body]);
  assert.deepEqual(settle([item("B")], [item("A")]), [["A", "B"]], "같은 메일이면 저장된 좌표로");
  assert.deepEqual(settle([item("A"), item("B")]), [["A", "A"]], "한 판 안의 두 통도 한 통으로");
  for (const other of [{ from: "attacker@example.com" }, { at: "2026-12-18T09:00:05.000Z" }, { title: "다른 제목" }]) {
    assert.deepEqual(settle([item("B", other)], [item("A")]), [["B", "B"]], `저장된 메일을 덮지 않는다 ${JSON.stringify(other)}`);
    assert.deepEqual(settle([item("A"), item("B", other)]), [["A", "A"], ["B", "B"]], `조용히 빠지지 않는다 ${JSON.stringify(other)}`);
  }
  //  나에게 보낸 메일 — 보낸 편지함과 받은 편지함의 시각이 몇 초 다르다. 남이 보낸 메일에는 이 너그러움을 주지 않는다.
  const me = { from: BOX }, later = { from: BOX, at: "2026-12-18T09:00:05.000Z" };
  assert.deepEqual(settle([item("A", me), item("B", later)]), [["A", "A"]]);
  assert.equal(settle([item("A", me), item("B", { from: BOX, at: "2026-12-18T09:10:00.000Z" })]).length, 2);
  assert.deepEqual(settle([item("B")], [item("A"), item("B")]), [["B", "B"]], "제 좌표로 이미 저장된 메일은 옮기지 않는다");
  assert.equal(settle([item("A", { mid: "" }), item("B", { mid: "" })]).length, 2, "internetMessageId 가 없으면 합치지 않는다");
});

console.log(`\n${pass} passed`);
