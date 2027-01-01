// 읽는 순서 · 관문(#5999) — 가짜 통로에 대본을 물려 **부른 목록**과, 그 원문을 실제 저장 단계의 셈(harvestUnits · harvestListing)에 넣은 결과를 본다.
//  픽스처는 커넥터 결과의 모양(맥 실측 — collect-plan.test 와 같은 꼴)만 옮긴 합성 글이다.
//
//  엣지 표(사양 → 시나리오)
//   ── A 종전 지시와 같은 호출 ──
//   A1 슬랙 단위(검색 있음) — 지시 글에서 뽑은 도구 · 인자와 같다 · 채널 → 검색 → 스레드 차례 · 다 읽음 · 위치 = 구간 끝
//   A2 끝이 «지금» 인 · 검색 없는 슬랙 단위 — latest · before · 검색 없음      A3 확인 읽기 — 한 번만
//   A4 노션 단위      A5 지메일 단위 — 검색 쪽 → 스레드 전부      A6 목록 실행 셋(슬랙 · 노션 새 도구 · 옛 도구 셋 · 지메일)
//   ── B 경계 ──
//   B1 채널 쪽이 정확히 10 → 다 읽음 · 11 → 10번에서 멈추고 못 다 읽음      B2 스레드 정확히 20 → 다 읽음 · 21 → 20개만, 못 다 읽음
//   B3 목록 쪽 상한 — 슬랙 20 · 노션 10      B4 같은 다음 쪽 값이 되풀이되면 멈춘다      B5 빈 단위 · 조용한 구간
//   ── E 실패 ──
//   E1 채널 읽기 실패 → 그 단위만 · 다음 단위는 계속      E2 없는 스레드 → 다 읽음(gone)      E3 검색 실패 → 스레드는 읽고 «검색을 못 씀»
//   E4 한도 → 정해진 수만 다시 → 풀리면 결과 하나만 · 안 풀리면 멈춤      E5 로그인 · 통로 바뀜 · 하네스 죽음 → 멈춤      E6 앱 로그인 → 그 앱만
//   E4b 남이 쓴 글 속 «429» · «rate limit» 은 한도가 아니다(표는 runner.test R2)
//   E9 낸 원문이 밀리면 다음 호출을 미룬다
//   E7 마감 지남 · 멈춤 신호 → 더 부르지 않는다      E8 호출의 시간은 남은 시간을 넘지 않는다 · 마감 때문에 끊긴 호출은 그 앱의 실패로 적지 않는다
//   ── L 링크 ──
//   L1 실은 링크 5개까지 · 단위 다음에      L2 같은 앱 링크는 단위마다 3개까지(정확히 3 · 4) · 이미 연 것은 안 연다 · 다시 읽는 노션은 안 따라간다
//   L3 앞 단위의 몫을 넘긴 링크를 뒤 단위가 대신 열지 않는다
//   ── M 메일함 ──
//   M1 다른 메일함 → 원문 0건 · 스레드 호출 0건      M2 조용한 구간 — 한 통짜리로 확인 · 주소가 다르거나 두 검색이 다 비면 원문 0건      M3 주소 없는 메일 → 모름
//   M4 단위의 주소가 기대와 다름 → 호출 0건 · 다른 앱은 계속      M5 모르는 결과는 내지 않음 · 첫 검색의 크기 상한은 실패한 구간만 남긴다
//   M6 목록 실행도 같다      M7 ChatGPT — 주소 도구가 첫 호출 · 다르거나 없으면 검색 0건
//   ── C ChatGPT 지메일 ──
//   C1 주소 → 검색 쪽 → 메일마다 → 다 읽음 · 위치 · 본문      C2 쪽 정확히 10 · 11      C3 빈 검색 → 다 읽음      C4 메일 하나 실패 → 못 다 읽음      C5 목록
//   ── D ChatGPT 슬랙(#6533) ──
//   D1 Claude 와 같은 호출 · 같은 자료(온 길만 다르다) · 메일함 주소는 묻지 않는다      D2 비공개 대화 — 비공개 검색 · 확인 읽기 한 번      D3 목록 — 모든 종류 · 쪽 끝까지 → «전부»
//   D4 한 판의 지메일이 남의 메일함이어도 슬랙은 다 읽는다      D5 모양이 다른 결과 → 못 푼 결과 · 위치 그대로      D6 한도에 걸리면 쉬었다 다시
//   ── S 관문 ──
//   S1 표에 없는 도구 · 쓰기 도구(읽기 표시가 있어도) → 통로 0건      S2 읽기 표시 없음 → 0건      S3 없는 앱 · 이름 장난(constructor) → 0건
//   S4 표에 쓰기 낱말이 없다(종전 관문의 낱말 판정)      S5 읽는 순서가 부른 것은 전부 표 안
import assert from "node:assert/strict";
import {
  PAGES_PER_UNIT, THREADS_PER_UNIT, gmailQuery, harvestListing, harvestUnits, listingPrompt, unitInstruction, type CollectPlan, type PlannedLink, type PlannedUnit,
} from "../collect-plan.js";
import { readChatgptCaptures } from "../chatgpt-parse.js";
import { readCapture, type Capture, type CaptureFile } from "../connector-parse.js";
import type { CollectProvider } from "../run-provider.js";
import { COLLECT_GATE_JS } from "../../../terminal/collect-run-script.js";
import { AppStop, DIRECT_TOOLS, makeGate, RunStop } from "./access.js";
import { callResultOf, failed, type CallResult, type ChannelApp } from "./channel.js";
import { readListing, readUnits } from "./read-order.js";

let pass = 0;
const t = async (name: string, fn: () => unknown): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

type Args = Record<string, unknown>;
type Answer = unknown;
/** 대본 — 도구 이름 → 부를 때마다의 답. {__err: 글} 은 실패 · 글은 그대로 · 객체는 Claude 는 글 JSON, ChatGPT 는 structuredContent. */
type Script = Record<string, (args: Args, n: number) => Answer>;
const ALL = (p: CollectProvider): Map<string, ChannelApp> => new Map(Object.entries(DIRECT_TOOLS[p])
  .map(([app, tools]): [string, ChannelApp] => [app, { status: "connected", tools: new Set(tools), readTools: new Set(tools) }]));
const SPENT: string[] = [];

async function play(provider: CollectProvider, script: Script, body: { plan: CollectPlan; mailbox?: string | null }, o: {
  apps?: Map<string, ChannelApp>; signal?: AbortSignal; deadline?: number; quotaWaitsMs?: number[]; now?: () => number;
} = {}) {
  const calls: Array<[string, Args]> = [];
  const files: CaptureFile[] = [];
  const slept: number[] = [];
  const appCodes: Record<string, string> = {};
  const count = new Map<string, number>();
  const channel = {
    async call(app: string, tool: string, args: Args): Promise<CallResult> {
      SPENT.push(`${provider}/${app}/${tool}`);
      calls.push([tool, args]);
      const n = (count.get(tool) ?? 0) + 1;
      count.set(tool, n);
      assert.ok(script[tool], `대본에 없는 호출: ${tool} ${JSON.stringify(args)}`);
      const a = script[tool](args, n);
      if (a && typeof a === "object" && "__err" in a) return failed(String((a as { __err: unknown }).__err), []);
      if (a && typeof a === "object" && "__code" in a) return { ok: false, code: (a as { __code: never }).__code, error: "x" };
      return callResultOf(provider === "chatgpt" ? { content: [{ type: "text", text: "Action completed." }], structuredContent: a }
        : { content: [{ type: "text", text: typeof a === "string" ? a : JSON.stringify(a) }] }, []);
    },
  };
  const gate = makeGate({ provider, channel, apps: o.apps ?? ALL(provider), emit: (f) => files.push(f), deadline: o.deadline ?? Infinity, signal: o.signal, now: o.now,
    sleep: async (ms) => { slept.push(ms); }, quotaWaitsMs: o.quotaWaitsMs });
  const read = (): Capture[] => (provider === "chatgpt" ? readChatgptCaptures(files) : files.map((f) => readCapture(f)!));
  let stop: string | null = null;
  try {
    if (body.plan.mode === "listing") await readListing(gate, provider, body.plan.app!, body.mailbox ?? null, body.plan.channelsOnly);
    else await readUnits(gate, provider, body.plan, { mailbox: body.mailbox ?? null, skip: (a) => !!appCodes[a], onAppStop: (a, e) => { appCodes[a] = e.code; } });
  } catch (e) {
    if (e instanceof AppStop) appCodes[String(body.plan.app)] = e.code;
    else if (e instanceof RunStop) stop = e.code;
    else throw e;
  }
  const caps = read();
  const h = body.plan.mode === "collect" ? harvestUnits(caps.filter((c) => c.error == null), body.plan.units!, {
    plannedAt: PLANNED, links: body.plan.links ?? [], failed: caps.filter((c) => c.error != null) }) : null;
  return { calls, files, slept, stop, appCodes, stats: gate.stats, caps, h, unit: (id: number) => h!.byUnit.get(id)!, tools: calls.map((c) => c[0]) };
}

/** 지시 글 → 그 글이 시키는 (도구, 인자). `<…>` 로 적힌 인자는 빼고(부르면서 정해지는 값), 글자 · 수 · 참거짓을 그대로 읽는다. */
function instructed(text: string): Array<[string, Args]> {
  const out: Array<[string, Args]> = [];
  for (const m of text.matchAll(/\b([a-z][a-zA-Z_-]+) (?:을|를) ((?:[a-zA-Z_]+=(?:"[^"]*"|<[^>]*>|[\w]+)(?:, )?)+)/g)) {
    const args: Args = {};
    for (const a of m[2].matchAll(/([a-zA-Z_]+)=("([^"]*)"|<[^>]*>|\w+)/g)) {
      if (a[2].startsWith("<")) continue;
      args[a[1]] = a[3] ?? (a[2] === "true" ? true : a[2] === "false" ? false : Number(a[2].replace(/\D.*$/, "")));
    }
    out.push([m[1], args]);
  }
  return out;
}

const PLANNED = Date.parse("2026-10-16T10:00:00.000Z") / 1000;
const SINCE = "1787000000.000000", UNTIL = "1787604800.000000", BOX = "me@example.com";
const CH = "C0AAAAAAA1", PAGE = "abcdef01-2345-6789-abcd-ef0123456789";
const SLACK: PlannedUnit = { id: 1, app: "slack", instance: "T0TEAM", ref: CH, kind: "channel", connector: "Slack", since: SINCE, until: UNTIL, search: "public" };
const PLAIN: PlannedUnit = (({ search: _s, ...u }) => u)(SLACK);
const GMAIL: PlannedUnit = { id: 2, app: "gmail", instance: "default", ref: BOX, kind: "mailbox", connector: "Gmail", since: "1790900000", until: "1790986400" };
const NOTION: PlannedUnit = { id: 3, app: "notion", instance: "", ref: PAGE, kind: "page", connector: "Notion", since: null, until: null };
const collect = (units: PlannedUnit[], links: PlannedLink[] = []): CollectPlan => ({ mode: "collect", units, planned_at: PLANNED, ...(links.length ? { links } : {}) });

const END = "There are no more messages available.\n";
const MORE = (c: string): string => `There are more messages available. To view the next page, use cursor: \`${c}\`\n`;
const channelPage = (ref: string, msgs: Array<[ts: string, body: string, replies?: number]>, next?: string) => ({
  messages: [`Channel: #general (${ref})`, "", ...msgs.flatMap(([ts, body, n]) => ["=== Message from Kim <kim@example.com> (U0AAAAAAA1) at x ===", `Message TS: ${ts}`, body,
    ...(n ? [`> Thread: ${n} replies (latest: z)`] : []), ""])].join("\n"), pagination_info: next ? MORE(next) : END,
});
const threadPage = (parent: string, replies: string[], next?: string) => ({
  messages: ["=== THREAD PARENT MESSAGE ===", "From: Kim <kim@example.com> (U0AAAAAAA1)", "Time: x", `Message TS: ${parent}`, "부모", "", "=== THREAD REPLIES (n) ===", "",
    ...replies.flatMap((ts, i) => [`--- Reply ${i + 1} of ${replies.length} ---`, "From: Lee (U0CCCCCCC3)", "Time: y", `Message TS: ${ts}`, `답글 ${ts}`, ""])].join("\n"),
  pagination_info: next ? MORE(next) : "There are no more messages in this thread.\n",
});
const searchPage = (ref: string, hits: Array<[ts: string, thread: string]>, next?: string) => ({
  results: ["# Search Results for: ", "", hits.length ? `## Messages (${hits.length} results)` : "No results found.", ...hits.flatMap(([ts, th], i) => [`### Result ${i + 1} of ${hits.length}`,
    `Channel: #general (ID: ${ref})`, `Message_ts: ${ts}`, `Permalink: [link](https://x.slack.com/archives/${ref}/p1?thread_ts=${th}&cid=${ref})`, "Text: ", "본문", "", "---", ""])].join("\n"),
  pagination_info: next ? `For the next page of results use cursor \`${next}\`\n` : "End of results - No more pages available.\n",
});
const P1 = "1787193938.792269", P2 = "1787195400.000200", OLD = "1786900000.000100", R1 = "1787100000.000300";
const tsAt = (i: number): string => `${1787100000 + i * 10}.000100`;

const gm = (id: string, o: Args = {}) => ({ id, threadId: id, subject: "제목", sender: "Kim <kim@example.com>", date: "Fri, 3 Oct 2026 01:00:00 +0000", internalDate: "1790989200000",
  snippet: "요약", labelIds: [], viewUrl: `https://mail.google.com/mail/?authuser=${encodeURIComponent(BOX)}#all/${id}`, ...o });
const mid = (i: number): string => `18f0a1b2c3d4${i.toString(16).padStart(4, "0")}`;
const notionPage = (hex: string, body = "본문") => ({ metadata: { type: "page" }, title: "회의록", url: `https://www.notion.so/${hex}`, text: `<content>\n${body}\n</content>`, page_last_edited_at: "2026-08-25T10:37:30.618Z" });

// ═══ A ═══
await t("A1 슬랙 단위 — 지시와 같은 도구 · 인자 · 차례 · 옛 스레드까지 다 읽음 · 위치 = 구간 끝", async () => {
  const r = await play("claude", {
    slack_read_channel: (a) => (a.cursor ? channelPage(CH, [[P1, "부모", 1]]) : channelPage(CH, [[P2, "새 글"]], "c1")),
    slack_search_public: (a) => (a.cursor ? searchPage(CH, [[P1, P1]]) : searchPage(CH, [[R1, OLD]], "s1")),
    slack_read_thread: (a) => (a.message_ts === P1 ? (a.cursor ? { messages: "--- Reply 2 of 2 ---\nFrom: Lee (U0CCCCCCC3)\nTime: y\nMessage TS: 1787194300.000001\n답글", pagination_info: "There are no more messages in this thread.\n" }
      : threadPage(P1, ["1787194200.111111"], "t2")) : threadPage(OLD, [R1])),
  }, { plan: collect([SLACK]) });
  const [channel, search, thread] = instructed(unitInstruction(SLACK)!);
  assert.deepEqual([channel[0], search[0], thread[0]], ["slack_read_channel", "slack_search_public", "slack_read_thread"], "배선 — 지시에서 세 호출을 뽑았다");
  assert.deepEqual(r.calls, [
    channel, [channel[0], { ...channel[1], cursor: "c1" }], search, [search[0], { ...search[1], cursor: "s1" }],
    [thread[0], { ...thread[1], message_ts: P1 }], [thread[0], { ...thread[1], message_ts: P1, cursor: "t2" }], [thread[0], { ...thread[1], message_ts: OLD }],
  ]);
  const h = r.unit(1);
  assert.deepEqual([h.complete, h.why, h.nextCursor, h.oldThreads, h.unparsed], [true, null, { ts: UNTIL }, { found: 1, read: 1 }, 0]);
  assert.deepEqual(h.items.map((i) => i.provenance.external_id).sort(), [OLD, P1, P2, R1, "1787194200.111111", "1787194300.000001"].map((x) => `${CH}:${x}`).sort());
  assert.deepEqual([r.stats.calls, r.stats.failed, r.h!.stray], [7, 0, 0]);
});
await t("A1a 제안의 옛 글과 해당 답글은 새 글이나 검색 결과가 없어도 원래 스레드에서 다시 확인한다", async () => {
  const original = { ...SLACK, noLinks: true as const, until: null,
    originals: [{thread:OLD,ts:OLD},{thread:OLD,ts:R1}] };
  const plan = collect([original]);
  for (const provider of ["chatgpt","claude"] as const) {
    const r = await play(provider, {
      slack_read_channel: () => channelPage(CH, []),
      slack_search_public: () => searchPage(CH, []),
      slack_read_thread: () => threadPage(OLD,[R1]),
    },{plan});
    const requests=r.calls.filter(([tool])=>tool==="slack_read_thread");
    assert.deepEqual(requests,[["slack_read_thread",{channel_id:CH,message_ts:OLD,limit:200}]]);
    const h=r.unit(1);
    assert.equal(h.originalsConfirmed,true);
    assert.equal(h.complete,true);
    assert.equal(h.items.find(i=>i.provenance.external_id===CH+":"+OLD)?.container_name,"general");
    const normal = await play(provider, {
      slack_read_channel: () => channelPage(CH, []), slack_search_public: () => searchPage(CH, []),
    },{plan:collect([{...SLACK,until:null,noLinks:true}])});
    assert.deepEqual(h.nextCursor,normal.unit(1).nextCursor);
    assert.equal(normal.unit(1).originalsConfirmed,undefined);
  }
});

await t("A1b 잘못된 스레드와 삭제된 답글은 근거가 될 수 없고 일반 채널 확인 시각은 유지한다",async () => {
  const u = { ...SLACK,noLinks:true as const,until:null,originals:[{thread:OLD,ts:R1}] };
  for (const reply of [threadPage(OLD,[]),threadPage(P1,[R1]),threadPage(OLD,[R1],"more"),{__err:"thread_not_found"}]) {
    const r=await play("chatgpt",{
      slack_read_channel:()=>channelPage(CH,[]),slack_search_public:()=>searchPage(CH,[]),
      slack_read_thread:()=>reply,
    },{plan:collect([u])});
    assert.equal(r.unit(1).originalsConfirmed,false);
    assert.equal(r.unit(1).complete,true);
  }
});

await t("A1c 원문 조회가 앞선 채널의 내용보다 새로우면 마지막 원문을 쓴다", async () => {
  const plan=collect([{...SLACK,until:null,noLinks:true,originals:[{thread:P1,ts:P1}]}]);
  const r=await play("chatgpt",{
    slack_read_channel:()=>channelPage(CH,[[P1,"수정 전",1]]),
    slack_search_public:()=>searchPage(CH,[]),
    slack_read_thread:()=>{
      const reply=threadPage(P1,[]);
      return {...reply,messages:reply.messages.replace("부모","수정 후")};
    },
  },{plan});
  const h=r.unit(1);
  assert.equal(h.originalsConfirmed,true);
  assert.equal(h.items.length,1);
  assert.equal(h.items[0].body,"수정 후");
  assert.equal(r.calls.filter(([tool])=>tool==="slack_read_thread").length,1);
});

await t("A1d 제안 원문이 서로 달라지거나 쪽이 잘리거나 모양을 확인할 수 없으면 일부만 덮어쓰지 않는다", async () => {
  const plan=collect([{...SLACK,until:null,noLinks:true,originals:[{thread:OLD,ts:OLD}]}]);
  const repeat=threadPage(OLD,[]);
  for(const page of [
    {...repeat,messages:repeat.messages.replace("부모","변경됨")},
    {...repeat,messages:"Unrecognized page"},
    threadPage(OLD,[],"next"),
    {...repeat,messages:repeat.messages+"\n--- Reply 1 of 1 ---\n알 수 없는 답글"},
    threadPage(P1,[]),
  ]) {
    const r=await play("chatgpt",{
      slack_read_channel:()=>channelPage(CH,[[P2,"새 글"]]),slack_search_public:()=>searchPage(CH,[]),
      slack_read_thread:a=>a.cursor?page:threadPage(OLD,[],"next"),
    },{plan});
    const h=r.unit(1);
    assert.equal(h.originalsConfirmed,false);
    assert.equal(h.complete,true);
    assert.deepEqual(h.items.map(it=>it.body),["새 글"]);
  }
});

await t("A1e 정기 수집에서 스레드 20개를 읽을 때 추가 원문 확인이 마지막 한 개를 밀어내지 않는다",async()=>{
  const ids=Array.from({length:THREADS_PER_UNIT},(_,i)=>tsAt(100+i));
  const script:Script={
    slack_read_channel:()=>channelPage(CH,ids.map(ts=>[ts,"새 글",1])),
    slack_search_public:()=>searchPage(CH,[]),
    slack_read_thread:a=>threadPage(String(a.message_ts),[]),
  };
  const plain={...SLACK,until:null,noLinks:true as const};
  const ordinary=await play("chatgpt",script,{plan:collect([plain])});
  const r=await play("chatgpt",script,{plan:collect([{...plain,originals:[{thread:OLD,ts:OLD}]}])});
  const h=r.unit(1);
  assert.equal(h.originalsConfirmed,true);
  assert.equal(h.complete,true);
  assert.deepEqual(h.nextCursor,ordinary.unit(1).nextCursor);
  assert.equal(r.calls.filter(([tool])=>tool==="slack_read_thread").length,THREADS_PER_UNIT+1);
});

await t("A1f 표시한 답글 수와 각 쪽에서 확인한 답글을 대조하고 설명만 있는 쪽은 저장하지 않는다",async()=>{
  const plan=collect([{...SLACK,until:null,noLinks:true,originals:[{thread:OLD,ts:OLD}]}]);
  const page=threadPage(OLD,[R1]);
  const prefix=page.messages.split("--- Reply ")[0].replace("(n)","(2 total)");
  const first=prefix+page.messages.slice(page.messages.indexOf("--- Reply ")).replace("1 of 1","1 of 2");
  const last="--- Reply 2 of 2 ---\nFrom: Lee (U0CCCCCCC3)\nTime: y\nMessage TS: "+P1+"\n둘째";
  const read=(messages:string,second?:string)=>play("chatgpt",{
    slack_read_channel:()=>channelPage(CH,[]),slack_search_public:()=>searchPage(CH,[]),
    slack_read_thread:a=>a.cursor?{...page,messages:second!}:
      {messages,pagination_info:second?MORE("last"):END},
  },{plan});
  for (const [a,b] of [[first],[prefix+"Unreadable reply"],[first,last.replace(P1,R1)],
    [prefix+"Unreadable reply\n"+first.slice(prefix.length),last],[first,last.replace("2 of 2","2 of 3")],
    [first,last.replace("2 of 2","1 of 2")],[first.replace("2 total","1 total"),last]]) {
    const h=(await read(a,b)).unit(1);
    assert.equal(h.originalsConfirmed,false);
    assert.deepEqual(h.items,[]);
    assert.equal(h.complete,true);
  }
  assert.equal((await read(first,"Channel: "+CH+"\n"+last)).unit(1).originalsConfirmed,true);
  assert.equal((await read(first,"Channel: C0WRONG000\n"+last)).unit(1).originalsConfirmed,false);
  assert.equal((await read("Channel: C0WRONG000\n"+first,last)).unit(1).originalsConfirmed,false);
  const ok=(await read(first,last)).unit(1);
  assert.equal(ok.originalsConfirmed,true);
  assert.equal(ok.items[0].body,"부모");
});

await t("A1g 답글 없는 두 원문도 정기 수집과 제안 단추를 눌러 다시 읽을 때 본문이 같다", async () => {
  const posts: Array<[string, string]> = [
    [P1, "> 교육 확정은 목요일 오전 11시\n> *다음을 사용하여 보냄* <@U0AAAAAAA2>"],
    [P2, "> 예약한 안내는 수요일 오후 3시"],
  ];
  const plan = (again: boolean) => collect([{ ...SLACK, until: null, noLinks: true,
    ...(again ? { originals: posts.map(([ts]) => ({ thread: ts, ts })) } : {}) }]);
  for (const provider of ["chatgpt", "claude"] as const) {
    const read = (again: boolean, edit = false) => play(provider, {
      slack_read_channel: () => channelPage(CH, again ? [] : posts),
      slack_search_public: () => searchPage(CH, []),
      slack_read_thread: a => {
        const [ts, body] = posts.find(([id]) => a.message_ts === id)!;
        const text = edit && ts === P1 ? body.replace("11시", "10시") : body;
        return { messages: ["Channel: #general (" + CH + ")", "", "=== THREAD PARENT MESSAGE ===",
          "From: Kim <kim@example.com> (U0AAAAAAA1)", "Time: x", "Message TS: " + ts, text,
          "", "No thread messsages", ""].join("\n"), pagination_info: "There are no more messages in this thread.\n" };
      },
    }, { plan: plan(again) });
    const before = (await read(false)).unit(1);
    const after = (await read(true)).unit(1);
    assert.equal(after.originalsConfirmed, true);
    const compare = (items: typeof before.items) => items.map(i =>
      [i.provenance.external_id, i.container_name, i.body, i.actor?.external_id]).sort();
    assert.equal(before.items.length, 2);
    assert.deepEqual(compare(after.items), compare(before.items));
    const changed = (await read(true, true)).unit(1);
    assert.equal(changed.originalsConfirmed, true);
    assert.equal(changed.items.find(i => i.fields?.ts === P1)?.body, posts[0][1].replace("11시", "10시"));
  }
});

await t("A2 끝이 «지금» 이고 검색이 없는 단위 — latest 없음 · 검색 없음 · 비공개는 비공개 검색(before 없음)", async () => {
  const open = { ...PLAIN, until: null };
  const a = await play("claude", { slack_read_channel: () => channelPage(CH, []) }, { plan: collect([open]) });
  assert.deepEqual(a.calls, [instructed(unitInstruction(open)!)[0]]);
  assert.ok(!("latest" in a.calls[0][1]));
  assert.deepEqual([a.unit(1).complete, a.unit(1).nextCursor], [true, { ts: `${PLANNED - 60}.000000` }]);
  const priv: PlannedUnit = { ...SLACK, kind: "private_channel", search: "private", until: null };
  const b = await play("claude", { slack_read_channel: () => channelPage(CH, []), slack_search_public_and_private: () => searchPage(CH, []) }, { plan: collect([priv]) });
  assert.deepEqual(b.calls, instructed(unitInstruction(priv)!).slice(0, 2));
  assert.equal(b.unit(1).complete, true);
});
await t("A3 확인 읽기 — 한 번만 작게(쪽 · 스레드 · 검색 · 링크 없음)", async () => {
  const proof: PlannedUnit = { ...PLAIN, proof: true };
  const r = await play("claude", { slack_read_channel: () => channelPage(CH, [[P1, "https://x.slack.com/archives/C0ZZZZZZZ9/p1787000000000100", 3]], "c1"), "notion-fetch": () => notionPage(PAGE.replace(/-/g, "")) },
    { plan: collect([proof, { ...NOTION, proof: true }]) });
  assert.deepEqual(r.calls, [...instructed(unitInstruction(proof)!), ...instructed(unitInstruction({ ...NOTION, proof: true })!)]);
});
await t("A4 노션 단위 — 한 번 · 다 읽음 · 위치 = 수정 시각", async () => {
  const r = await play("claude", { "notion-fetch": () => notionPage(PAGE.replace(/-/g, "")) }, { plan: collect([NOTION]) });
  assert.deepEqual(r.calls, instructed(unitInstruction(NOTION)!));
  assert.deepEqual([r.unit(3).complete, r.unit(3).nextCursor], [true, { edited_at: "2026-08-25T10:37:30.618Z" }]);
});
await t("A5 지메일 단위 — 검색 쪽을 다 넘긴 뒤 찾은 스레드를 하나도 빼지 않고(같은 스레드는 한 번) · 다 읽음", async () => {
  const r = await play("claude", {
    search_threads: (a) => (a.pageToken ? { threads: [{ id: mid(2), messages: [gm(mid(2))] }, { id: mid(1), messages: [gm(mid(1))] }] } : { threads: [{ id: mid(1), messages: [gm(mid(1))] }], nextPageToken: "p2" }),
    get_thread: (a) => ({ id: a.threadId, messages: [gm(String(a.threadId), { plaintextBody: "본문" })] }),
  }, { plan: collect([GMAIL]), mailbox: BOX });
  const [search, thread] = instructed(unitInstruction(GMAIL)!);
  assert.deepEqual(r.calls, [search, [search[0], { ...search[1], pageToken: "p2" }], [thread[0], { threadId: mid(1), ...thread[1] }], [thread[0], { threadId: mid(2), ...thread[1] }]]);
  assert.equal(thread[1].messageFormat, "PLAIN_TEXT", "배선 — 지시의 본문 꼴");
  assert.deepEqual([r.unit(2).complete, r.unit(2).nextCursor, r.unit(2).items.length], [true, { after: 1790986400 }, 2]);
});
const listRow = (id: string) => `### #${id}\n- **ID:** ${id}\n- **Type:** Public Channel\n`;
await t("개인용 채널 목록에는 DM을 요청하지 않고 전체 목록 판정에도 쓰지 않는다", async () => {
  for (const provider of ["claude", "chatgpt"] as const) {
    const plan: CollectPlan = { mode: "listing", app: "slack", channelsOnly: true };
    const s = await play(provider, { slack_list_user_channels: () => ({ result: listRow(CH) }) }, { plan });
    assert.equal(s.calls[0][1].types, "public_channel,private_channel");
    assert.deepEqual(s.calls[0], instructed(listingPrompt("slack", true))[0]);
    assert.equal(harvestListing(s.caps, "slack").complete, false);
  }
});
await t("개인용 채널 대화의 다른 채널 링크는 읽지 않는다", async () => {
  const plan = collect([{ ...PLAIN, noLinks: true }]);
  const r = await play("claude", {
    slack_read_channel: () => channelPage(CH, [[P1, "https://x.slack.com/archives/C0ZZZZZZZ9/p" + OLD.replace(".", ""), 0]]),
    slack_read_thread: (a) => threadPage(String(a.message_ts), []),
  }, { plan });
  assert.deepEqual(r.tools, ["slack_read_channel"]);
  assert.equal(r.unit(PLAIN.id).items.length, 1);
  assert.equal(r.h!.linked.length, 0);
});
await t("A6 목록 실행 — 슬랙(모든 종류 · 쪽 끝까지 → «전부») · 노션(갈래 셋, 갈래마다 쪽) · 옛 노션 도구 셋 · 지메일 한 번", async () => {
  const s = await play("claude", { slack_list_user_channels: (a) => ({ result: a.cursor ? listRow("C0BBBBBBB2") : `${listRow(CH)}---\nPagination: More results available. Use cursor: "n2"` }) }, { plan: { mode: "listing", app: "slack" } });
  const want = instructed(listingPrompt("slack"))[0];
  assert.deepEqual(s.calls, [want, [want[0], { ...want[1], cursor: "n2" }]]);
  assert.deepEqual([harvestListing(s.caps, "slack").complete, harvestListing(s.caps, "slack").units.length], [true, 2]);
  const n = await play("claude", { "notion-list-pages": (a) => ({ results: [{ type: "page", url: `https://www.notion.so/${PAGE.replace(/-/g, "")}`, title: "가" }], ...(a.source === "private" && !a.cursor ? { next_cursor: "z" } : {}) }) }, { plan: { mode: "listing", app: "notion" } });
  assert.deepEqual(n.calls.map(([tool, a]) => [tool, a.source, a.limit, a.cursor ?? null]), [["notion-list-pages", "shared", 200, null], ["notion-list-pages", "private", 200, null], ["notion-list-pages", "private", 200, "z"], ["notion-list-pages", "recent", 200, null]]);
  assert.deepEqual([harvestListing(n.caps, "notion").calls, harvestListing(n.caps, "notion").units.length], [4, 1]);
  const old = ALL("claude");
  const three = ["notion-list-shared-pages", "notion-list-private-pages", "notion-list-recent-pages"];
  old.set("notion", { status: "connected", tools: new Set(three), readTools: new Set(three) });
  const o = await play("claude", Object.fromEntries(three.map((x) => [x, () => ({ results: [] })])), { plan: { mode: "listing", app: "notion" } }, { apps: old });
  assert.deepEqual(o.calls, three.map((x) => [x, { limit: 200 }]));
  const g = await play("claude", { search_threads: () => ({ threads: [{ id: mid(1), messages: [gm(mid(1))] }] }) }, { plan: { mode: "listing", app: "gmail" }, mailbox: BOX });
  assert.deepEqual(g.calls, [["search_threads", { pageSize: 1 }]]);
  assert.deepEqual(harvestListing(g.caps, "gmail").units.map((u) => u.ref), [BOX]);
});

// ═══ B ═══
await t("B1 채널 쪽 — 정확히 상한(10)에서 끝나면 다 읽음 · 11쪽이면 10번에서 멈추고 못 다 읽음(읽은 글은 남는다)", async () => {
  assert.equal(PAGES_PER_UNIT, 10);
  for (const [total, complete] of [[10, true], [11, false]] as const) {
    const r = await play("claude", { slack_read_channel: (_a, n) => channelPage(CH, [[tsAt(n), `글 ${n}`]], n < total ? `c${n}` : undefined) }, { plan: collect([PLAIN]) });
    assert.deepEqual([r.calls.length, r.unit(1).complete, r.unit(1).items.length], [10, complete, 10], `${total}쪽`);
  }
});
await t("B2 스레드 — 정확히 20개면 다 읽음 · 21개면 20개만 읽고 못 다 읽음", async () => {
  assert.equal(THREADS_PER_UNIT, 20);
  for (const [total, complete] of [[20, true], [21, false]] as const) {
    const r = await play("claude", {
      slack_read_channel: () => channelPage(CH, Array.from({ length: total }, (_, i) => [tsAt(i), "부모", 1])), slack_read_thread: (a) => threadPage(String(a.message_ts), []),
    }, { plan: collect([PLAIN]) });
    assert.deepEqual([r.tools.filter((x) => x === "slack_read_thread").length, r.unit(1).complete], [20, complete], `${total}개`);
  }
});
await t("B3 목록 쪽 상한 — 슬랙 20번 · 노션은 갈래마다 10번 · 상한에 걸린 목록은 «전부» 가 아니다", async () => {
  const s = await play("claude", { slack_list_user_channels: (_a, n) => ({ result: `${listRow(`C0AAAAA${String(n).padStart(3, "0")}`)}---\nPagination: More results available. Use cursor: "n${n}"` }) }, { plan: { mode: "listing", app: "slack" } });
  assert.deepEqual([s.calls.length, harvestListing(s.caps, "slack").complete], [20, false]);
  const n = await play("claude", { "notion-list-pages": (_a, i) => ({ results: [], next_cursor: `x${i}` }) }, { plan: { mode: "listing", app: "notion" } });
  assert.equal(n.calls.length, 30);
});
await t("B4 같은 다음 쪽 값이 되풀이되면 멈춘다(상한까지 헛돌지 않는다)", async () => {
  const r = await play("claude", { slack_read_channel: () => channelPage(CH, [[P1, "글"]], "same") }, { plan: collect([PLAIN]) });
  assert.deepEqual([r.calls.length, r.unit(1).complete], [2, false]);
});
await t("B5 읽을 단위가 없으면 아무것도 부르지 않는다", async () => {
  assert.equal((await play("claude", {}, { plan: collect([]) })).calls.length, 0);
});

// ═══ E ═══
await t("E1 채널 읽기가 실패하면 그 단위만 끝난다 — 검색 · 스레드에 호출을 안 쓰고 다음 단위는 다 읽는다", async () => {
  const other = { ...SLACK, id: 4, ref: "C0BBBBBBB2" };
  const r = await play("claude", { slack_read_channel: (a) => (a.channel_id === CH ? { __err: "execution_failed: not_in_channel" } : channelPage("C0BBBBBBB2", [])), slack_search_public: () => searchPage("C0BBBBBBB2", []) },
    { plan: collect([SLACK, other]) });
  assert.deepEqual(r.calls.map(([x, a]) => [x, a.channel_id ?? a.filters]), [["slack_read_channel", CH], ["slack_read_channel", "C0BBBBBBB2"], ["slack_search_public", "in:<#C0BBBBBBB2> is:thread"]]);
  assert.deepEqual([r.unit(1).reads, r.unit(1).nextCursor, r.unit(4).complete, r.stop], [0, null, true, null]);
  assert.deepEqual(r.stats.failures, { other: 1 });
});
await t("E2 «없는 스레드» 는 읽을 것이 없는 것 — 다음 스레드를 계속 읽고 다 읽음(gone)", async () => {
  const r = await play("claude", { slack_read_channel: () => channelPage(CH, [[P1, "부모", 1], [P2, "부모", 1]]), slack_read_thread: (a) => (a.message_ts === P1 ? { __err: "execution_failed: thread_not_found" } : threadPage(P2, [])) }, { plan: collect([PLAIN]) });
  assert.deepEqual([r.calls.length, r.unit(1).complete, r.unit(1).gone], [3, true, 1]);
});
await t("E3 검색이 안 되는 계정 — 채널의 스레드는 읽고 «검색을 못 씀» 으로 남는다 · 읽기 표시가 없어 막힌 검색도 같다", async () => {
  const script: Script = { slack_read_channel: () => channelPage(CH, [[P1, "부모", 1]]), slack_search_public: () => ({ __err: "execution_failed: missing_scope" }), slack_read_thread: () => threadPage(P1, []) };
  const a = await play("claude", script, { plan: collect([SLACK]) });
  assert.deepEqual([a.unit(1).complete, a.unit(1).oldThreads.unsearched, a.tools.at(-1)], [true, true, "slack_read_thread"]);
  const apps = ALL("claude");
  apps.set("slack", { ...apps.get("slack")!, readTools: new Set(["slack_read_channel", "slack_read_thread"]) });
  const b = await play("claude", script, { plan: collect([SLACK]) }, { apps });
  assert.deepEqual([b.tools, b.unit(1).complete, b.unit(1).oldThreads.unsearched], [["slack_read_channel", "slack_read_thread"], true, true]);
  const c = await play("claude", { ...script, slack_search_public: () => ({ __err: "HTTP status: 503 detail-for-test" }) }, { plan: collect([SLACK]) });
  assert.deepEqual([c.unit(1).complete, c.unit(1).why, c.files.find((f) => f.failed)?.error], [false, "답글 검색 일시 오류", "unavailable"]);
});
await t("E4 한도 — 쉬었다 다시 · 풀리면 원문은 결과 하나뿐 · 정해진 수(2번)까지 안 풀리면 그 사유로 멈춘다", async () => {
  const two = collect([PLAIN, { ...PLAIN, id: 4, ref: "C0BBBBBBB2" }]);
  for (const [label, limited] of [["오류로", { __err: "execution_failed: ratelimited" }], ["결과 글로", "Error: ratelimited"]] as const) {
    const ok = await play("claude", { slack_read_channel: (a, n) => (n <= 2 ? limited : channelPage(String(a.channel_id), [])) }, { plan: two }, { quotaWaitsMs: [5, 20] });
    assert.deepEqual([ok.slept, ok.stop, ok.files.length, ok.stats.calls, ok.stats.retried, ok.unit(1).complete], [[5, 20], null, 2, 4, 2, true], label);
    const no = await play("claude", { slack_read_channel: () => limited }, { plan: two }, { quotaWaitsMs: [5, 20] });
    assert.deepEqual([no.stop, no.calls.length, no.files.length, no.files[0].failed], ["quota", 3, 1, true], label);
  }
  const late = await play("claude", { slack_read_channel: () => ({ __err: "429" }) }, { plan: two }, { quotaWaitsMs: [5000], deadline: Date.now() + 2000 });
  assert.deepEqual([late.stop, late.slept, late.calls.length], ["quota", [], 1], "마감을 넘길 쉬기는 하지 않는다");
  const talk = await play("claude", { slack_read_channel: () => "Channel: #ops — 어제 429 Too Many Requests 가 났다" }, { plan: two });
  assert.deepEqual([talk.stop, talk.calls.length, talk.stats.retried], [null, 2, 0], "E4b 글 속의 429 로 판이 멈추지 않는다");
});
await t("E5 판 전체가 안 되는 사유면 다음 단위를 부르지 않는다 · 실패도 원문으로 남는다", async () => {
  const two = collect([PLAIN, { ...PLAIN, id: 4, ref: "C0BBBBBBB2" }]);
  for (const code of ["login", "channel-changed", "harness-gone"]) {
    const r = await play("claude", { slack_read_channel: () => ({ __code: code }) }, { plan: two });
    assert.deepEqual([r.stop, r.calls.length, r.files.length], [code, 1, 1], code);
  }
  assert.equal((await play("claude", { slack_read_channel: () => ({ __err: "Please run /login · API Error: 401" }) }, { plan: two })).stop, "login");
});
await t("E6 앱 하나의 로그인이 끊기면 그 앱만 멈춘다 — 다른 앱은 계속 · 그 앱의 링크도 안 연다", async () => {
  const r = await play("claude", { slack_read_channel: () => ({ __err: "MCP server claude.ai Slack requires authentication — send mcp_authenticate" }), "notion-fetch": () => notionPage(PAGE.replace(/-/g, "")) },
    { plan: collect([PLAIN, { ...PLAIN, id: 4, ref: "C0BBBBBBB2" }, NOTION], [{ id: 1, app: "slack", ref: `C0ZZZZZZZ9:${P1}`, kind: "message", channel: "C0ZZZZZZZ9", ts: P1, thread: P1 }]) });
  assert.deepEqual([r.tools, r.stop, r.appCodes, r.unit(3).complete], [["slack_read_channel", "notion-fetch"], null, { slack: "app-auth" }, true]);
});
await t("E7 마감이 지났거나(정확히 마감 포함) 멈추라는 신호가 왔으면 더 부르지 않는다", async () => {
  assert.deepEqual([(await play("claude", {}, { plan: collect([PLAIN]) }, { deadline: 1000, now: () => 1000 })).stop], ["deadline"]);
  const r = await play("claude", {}, { plan: collect([PLAIN]) }, { signal: AbortSignal.abort() });
  assert.deepEqual([r.stop, r.calls.length], ["canceled", 0]);
});

await t("E8 호출 하나의 시간은 판의 남은 시간을 넘지 않는다 · 마감에 끊긴 호출은 deadline 으로 멈추고 실패로 안 적는다 · 그냥 늦은 호출은 그 단위만", async () => {
  const run = async (o: { deadline: number; after: number; ok?: boolean }) => {
    let clock = 0;
    const got: number[] = [], files: CaptureFile[] = [];
    const gate = makeGate({ provider: "claude", apps: ALL("claude"), emit: (f) => files.push(f), deadline: o.deadline, now: () => clock, callTimeoutMs: 1000,
      channel: { call: async (_a, _t, _x, ms) => { got.push(ms); clock += o.after; return o.ok ? { ok: true, response: "{}" } : { ok: false, code: "timeout", error: "timeout" }; } } });
    const r = await gate.call("slack", "slack_read_channel", {}).then((x) => x.code ?? "ok", (e) => (e as RunStop).code);
    return [got[0], r, files.length];
  };
  assert.deepEqual(await run({ deadline: 5000, after: 1000 }), [1000, "timeout", 1]);
  assert.deepEqual(await run({ deadline: 400, after: 400 }), [400, "deadline", 0]);
  assert.deepEqual(await run({ deadline: 400, after: 400, ok: true }), [400, "ok", 1], "마감에 걸쳐 온 결과는 버리지 않는다");
});

await t("E9 낸 원문이 밀리면 다음 호출을 미룬다 — 밀린 채 마감이 지나면 더 부르지 않는다", async () => {
  let clock = 0, open = (): void => undefined;
  const hit: string[] = [];
  const gate = makeGate({ provider: "claude", apps: ALL("claude"), emit: () => undefined, deadline: 100, now: () => clock, ready: () => new Promise((ok) => { open = ok; }),
    channel: { call: async (_a, x) => { hit.push(x); return { ok: true, response: "{}" }; } } });
  const a = gate.call("slack", "slack_read_channel", {});
  await new Promise((ok) => setTimeout(ok, 20));
  assert.deepEqual(hit, [], "앞 줄이 나가기 전에는 안 부른다");
  open();
  assert.equal((await a).ok, true);
  const b = gate.call("slack", "slack_read_channel", {}).catch((e) => (e as RunStop).code);
  clock = 100;
  await new Promise((ok) => setTimeout(ok, 5));
  open();
  assert.deepEqual([await b, hit.length], ["deadline", 1]);
});

// ═══ L ═══
const hex = (i: number): string => i.toString(16).padStart(32, "a");
const uuid = (h: string): string => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
const url = (i: number): string => `https://www.notion.so/team/page-${hex(i)}`;
const fetchAny = (bodies: Record<string, string>): Script => ({ "notion-fetch": (a) => { const h = String(a.id).replace(/-/g, "").match(/[0-9a-f]{32}/)![0]; return notionPage(h, bodies[h] ?? "끝"); } });
await t("L1 계획에 실은 링크 — 모든 단위를 읽은 뒤 · 5개까지 · 이 판의 앱만 · 지시와 같은 인자", async () => {
  const links: PlannedLink[] = [...Array.from({ length: 6 }, (_, i): PlannedLink => ({ id: i, app: "notion", ref: uuid(hex(i)), kind: "page" })), { id: 9, app: "slack", ref: "x", kind: "message", channel: "C0ZZZZZZZ9", thread: P1, ts: P1 }];
  const r = await play("claude", fetchAny({}), { plan: collect([NOTION], links) });
  assert.deepEqual(r.calls.map((c) => c[1].id), [PAGE, ...links.slice(0, 5).map((l) => l.ref)]);
  assert.deepEqual([r.h!.linked.length, r.h!.linked.every((l) => l.ok && l.via === "planned"), r.h!.stray], [5, true, 0]);
  const s = await play("claude", { slack_read_channel: () => channelPage(CH, []), slack_read_thread: (a) => threadPage(String(a.message_ts), [], "more") }, { plan: collect([PLAIN], [links[6]]) });
  assert.deepEqual(s.calls.slice(1), [["slack_read_thread", { channel_id: "C0ZZZZZZZ9", message_ts: P1, limit: 200 }]], "링크는 한 번만 읽는다(쪽을 안 넘긴다)");
});
await t("L2 이번 판 글 속 같은 앱 링크 — 단위마다 3개까지(3개면 다 · 4개면 3개) · 실린 페이지 · 이미 연 것은 빼고 · 다시 읽는 노션은 안 따라간다", async () => {
  for (const n of [3, 4]) {
    const r = await play("claude", fetchAny({ [PAGE.replace(/-/g, "")]: [`https://www.notion.so/${PAGE.replace(/-/g, "")}`, ...Array.from({ length: n }, (_, i) => url(i + 1)), url(1)].join("\n") }), { plan: collect([NOTION]) });
    assert.deepEqual(r.calls.slice(1).map((c) => c[1].id), [1, 2, 3].map((i) => `https://www.notion.so/${hex(i)}`), `${n}개`);
    assert.deepEqual([r.h!.linked.length, r.h!.linkStray], [3, 0]);
  }
  const again = await play("claude", fetchAny({ [PAGE.replace(/-/g, "")]: url(1) }), { plan: collect([{ ...NOTION, read_at: "2026-10-01T00:00:00Z" }]) });
  assert.equal(again.calls.length, 1);
  const link = (ts: string, th?: string): string => `https://x.slack.com/archives/C0ZZZZZZZ9/p${ts.replace(".", "")}${th ? `?thread_ts=${th}` : ""}`;
  const s = await play("claude", { slack_read_channel: () => channelPage(CH, [[P1, `${link(R1, OLD)} ${link(OLD)} https://x.slack.com/archives/${CH}/p${P1.replace(".", "")}`, 1]]), slack_read_thread: (a) => threadPage(String(a.message_ts), []) }, { plan: collect([PLAIN]) });
  assert.deepEqual(s.calls.slice(1).map((c) => [c[1].channel_id, c[1].message_ts]), [[CH, P1], ["C0ZZZZZZZ9", OLD]], "같은 스레드를 가리키는 링크 둘은 한 번 · 이미 펼친 제 채널의 스레드는 안 연다");
});
await t("L3 앞 단위가 몫(3)을 넘겨 안 연 링크를 뒤 단위가 대신 열지 않는다 — 저장 단계는 그 링크를 앞 단위의 몫으로 세어 버린다", async () => {
  const b = { ...NOTION, id: 5, ref: uuid(hex(99)) };
  const r = await play("claude", fetchAny({ [PAGE.replace(/-/g, "")]: [1, 2, 3, 4].map(url).join("\n"), [hex(99)]: [url(4), url(5)].join("\n") }), { plan: collect([NOTION, b]) });
  assert.deepEqual(r.calls.slice(2).map((c) => c[1].id), [1, 2, 3, 5].map((i) => `https://www.notion.so/${hex(i)}`));
  assert.deepEqual([r.h!.linked.length, r.h!.linkStray], [4, 0], "연 것은 하나도 버려지지 않는다");
});

// ═══ M ═══
const other = (id: string) => gm(id, { viewUrl: "https://mail.google.com/mail/?authuser=other%40example.com#all/x" });
const oversizeNotice = "Error: result (90,000 characters) exceeds maximum allowed tokens. Output has been saved to /fixture/hidden.txt.";
await t("M1 다른 사람의 메일함 — 첫 검색 하나로 멈추고 원문을 하나도 내지 않는다", async () => {
  const r = await play("claude", { search_threads: () => ({ threads: [{ id: mid(1), messages: [other(mid(1))] }] }) }, { plan: collect([GMAIL]), mailbox: BOX });
  assert.deepEqual([r.tools, r.files, r.appCodes, r.stop], [["search_threads"], [], { gmail: "mailbox" }, null]);
});
await t("M2 조용한 구간 — 한 통짜리 검색에서 본인 주소를 확인한 경우에만 빈 구간을 완료", async () => {
  const run = (probe: Answer) => play("claude", { search_threads: (a) => (a.query ? {} : probe) }, { plan: collect([GMAIL]), mailbox: BOX });
  const ok = await run({ threads: [{ id: mid(1), messages: [gm(mid(1))] }] });
  assert.deepEqual([ok.calls.map((c) => c[1].pageSize), ok.files.length, ok.unit(2).complete, ok.unit(2).nextCursor], [[50, 1], 1, true, { after: 1790986400 }]);
  assert.deepEqual(ok.files[0].tool_input, ok.calls[0][1], "한 통 확인의 원문은 보관하지 않는다");
  const no = await run({ threads: [{ id: mid(1), messages: [other(mid(1))] }] });
  assert.deepEqual([no.files, no.appCodes], [[], { gmail: "mailbox" }]);
  for (const probe of [{}, { threads: [] }]) {
    const empty = await run(probe);
    const h = empty.unit(2);
    assert.deepEqual([empty.calls.map((c) => c[1].pageSize), empty.appCodes, empty.files.length, h.reads, h.complete, h.advanced],
      [[50, 1], { gmail: "mailbox-unknown" }, 0, 0, false, false]);
  }
  for (const bad of [{ __err: "boom" }, "Error: x"]) assert.deepEqual((await run(bad)).appCodes, { gmail: "mailbox-unknown" });
  const oversizedProbe = await run(oversizeNotice);
  assert.deepEqual([oversizedProbe.calls.length, oversizedProbe.files, oversizedProbe.stop, oversizedProbe.appCodes],
    [2, [], null, { gmail: "mailbox-unknown" }]);
});
await t("M3 메일은 왔는데 주소가 없다 — 모르는 메일함이라 내지 않는다", async () => {
  const r = await play("claude", { search_threads: () => ({ threads: [{ id: mid(1), messages: [gm(mid(1), { viewUrl: null })] }] }) }, { plan: collect([GMAIL]), mailbox: BOX });
  assert.deepEqual([r.files, r.calls.length, r.appCodes], [[], 1, { gmail: "mailbox-unknown" }]);
});
await t("M4 단위의 주소가 그 사람 것이 아니거나 기대 주소가 없으면 부르지도 않는다 · 같은 판의 다른 앱은 계속", async () => {
  for (const mailbox of ["other@example.com", null]) {
    const r = await play("claude", { "notion-fetch": () => notionPage(PAGE.replace(/-/g, "")) }, { plan: collect([GMAIL, NOTION]), mailbox });
    assert.deepEqual([r.tools, r.appCodes], [["notion-fetch"], { gmail: "mailbox" }]);
  }
});
await t("M5 첫 검색의 크기 상한은 실패한 구간만 남겨 다음 판이 구간을 줄인다", async () => {
  const run = (a: Answer) => play("claude", { search_threads: () => a }, { plan: collect([GMAIL]), mailbox: BOX });
  for (const bad of [{ items: [{ body: "남의 메일" }] }, "짧은 미확인 본문", "남의 메일 본문 ".repeat(400)]) {
    const r = await run(bad);
    assert.deepEqual([r.files, r.appCodes], [[], { gmail: "mailbox-unknown" }]);
  }
  const note = await run(oversizeNotice);
  const h = note.unit(2);
  assert.deepEqual([note.stop, note.calls, h.reads, h.primaryRead, h.unparsed, h.nextCursor],
    ["output-limit", [["search_threads", { query: gmailQuery(GMAIL), pageSize: 50 }]], 0, false, 0, { after: 1790900000, span: 43200 }]);
  assert.deepEqual(note.files, [{ tool_name: "mcp__claude_ai_Gmail__search_threads",
    tool_input: { query: gmailQuery(GMAIL) }, failed: true, error: "output-limit" }]);
});
await t("M6 목록 실행도 메일함을 확인했을 때만 원문을 낸다", async () => {
  for (const [answer, code] of [[{ threads: [{ id: mid(1), messages: [other(mid(1))] }] }, "mailbox"], [{ threads: [] }, "mailbox-unknown"],
    [oversizeNotice, "mailbox-unknown"]] as const) {
    const r = await play("claude", { search_threads: () => answer }, { plan: { mode: "listing", app: "gmail" }, mailbox: BOX });
    assert.deepEqual([r.tools, r.files, r.appCodes], [["search_threads"], [], { gmail: code }]);
  }
});
const cgEmail = (id: string) => ({ id, thread_id: id, from_: "Kim <kim@example.com>", to: [], subject: "제목", snippet: "요약", labels: [] });
const cgMail = (id: string, o: Args = {}) => ({ id, thread_id: id, label_ids: ["INBOX"], snippet: "요약", internal_date: "1790989200000", payload: { part_id: "", mime_type: "multipart/alternative", filename: "",
  headers: [{ name: "From", value: "Kim <kim@example.com>" }, { name: "Subject", value: "제목" }, { name: "Date", value: "Fri, 3 Oct 2026 01:00:00 +0000" }], body: { size: 0, content: null, base64_url_content: null, attachment_id: null },
  parts: [{ mime_type: "text/plain", filename: "", body: { content: `${id} 본문`, attachment_id: null }, parts: null }] }, ...o });
await t("M7 ChatGPT — 주소 도구가 첫 호출 · 다르거나 주소가 없거나 실패하면 검색을 부르지 않고 아무것도 안 낸다", async () => {
  for (const [profile, code] of [[{ email: "other@example.com" }, "mailbox"], [{ email: null }, "mailbox-unknown"], [{}, "mailbox-unknown"]] as const) {
    const r = await play("chatgpt", { get_profile: () => profile }, { plan: { ...collect([GMAIL]), provider: "chatgpt" }, mailbox: BOX });
    assert.deepEqual([r.tools, r.files, r.appCodes], [["get_profile"], [], { gmail: code }], JSON.stringify(profile));
  }
  const e = await play("chatgpt", { get_profile: () => ({ __err: "boom" }) }, { plan: { ...collect([GMAIL]), provider: "chatgpt" }, mailbox: BOX });
  assert.deepEqual([e.tools, e.appCodes], [["get_profile"], { gmail: "mailbox-unknown" }]);
});

// ═══ C ═══
const cg = (script: Script) => play("chatgpt", { get_profile: () => ({ email: "Me@Example.com", name: "나" }), ...script }, { plan: { ...collect([GMAIL]), provider: "chatgpt" }, mailbox: BOX });
await t("C1 주소 → 같은 검색어로 쪽 끝까지 → 메일마다 본문 → 다 읽음 · 위치 = 구간 끝 · 좌표와 본문", async () => {
  const r = await cg({ search_emails: (a) => (a.next_page_token ? { emails: [cgEmail(mid(2)), cgEmail(mid(1))], next_page_token: null } : { emails: [cgEmail(mid(1))], next_page_token: "t2" }), read_email: (a) => cgMail(String(a.message_id)) });
  const query = instructed(unitInstruction(GMAIL)!)[0][1].query;
  assert.deepEqual(r.calls, [["get_profile", {}], ["search_emails", { query, max_results: 50 }], ["search_emails", { query, max_results: 50, next_page_token: "t2" }], ["read_email", { message_id: mid(1) }], ["read_email", { message_id: mid(2) }]]);
  const h = r.unit(2);
  assert.deepEqual([h.complete, h.why, h.nextCursor], [true, null, { after: 1790986400 }]);
  assert.deepEqual(h.items.map((i) => [i.provenance.external_id, i.body, i.title, i.actor?.email]).sort(), [[mid(1), `${mid(1)} 본문`, "제목", "kim@example.com"], [mid(2), `${mid(2)} 본문`, "제목", "kim@example.com"]]);
});
await t("C2 검색 쪽 — 정확히 10쪽이면 다 읽음 · 11쪽이면 10쪽까지만, 못 다 읽음", async () => {
  for (const [total, complete] of [[10, true], [11, false]] as const) {
    const r = await cg({ search_emails: (_a, n) => ({ emails: [cgEmail(mid(n))], next_page_token: n < total ? `t${n}` : null }), read_email: (a) => cgMail(String(a.message_id)) });
    assert.deepEqual([r.tools.filter((x) => x === "search_emails").length, r.unit(2).items.length, r.unit(2).complete], [10, 10, complete], `${total}쪽`);
  }
});
await t("C3 빈 검색 — 조용한 구간도 다 읽음", async () => {
  const r = await cg({ search_emails: () => ({ emails: [], next_page_token: null }) });
  assert.deepEqual([r.tools, r.unit(2).complete, r.unit(2).nextCursor], [["get_profile", "search_emails"], true, { after: 1790986400 }]);
});
await t("C4 메일 하나를 못 읽으면 나머지는 읽고 못 다 읽음 · 메일 id 가 이상한 검색은 그 쪽 전체가 못 푼 결과", async () => {
  const r = await cg({ search_emails: () => ({ emails: [cgEmail(mid(1)), cgEmail(mid(2))], next_page_token: null }), read_email: (a) => (a.message_id === mid(1) ? { __err: "ActionError: Gmail `get_message` failed: HTTP status: 404." } : cgMail(mid(2))) });
  assert.deepEqual([r.unit(2).complete, r.unit(2).why, r.unit(2).items.length], [false, "스레드 1개를 못 펼침", 1]);
  const odd = await cg({ search_emails: () => ({ emails: [cgEmail(mid(1)), { ...cgEmail(mid(2)), id: "?" }], next_page_token: null }) });
  assert.deepEqual([odd.calls.length, odd.unit(2).complete, odd.unit(2).unparsed], [2, false, 1]);
});
await t("C5 목록 — 주소 도구 하나로 메일함 하나", async () => {
  const r = await play("chatgpt", { get_profile: () => ({ email: BOX }) }, { plan: { mode: "listing", app: "gmail", provider: "chatgpt" }, mailbox: BOX });
  const l = harvestListing(r.caps, "gmail");
  assert.deepEqual([r.calls.length, l.units, l.calls, l.complete], [1, [{ ref: BOX, name: BOX, kind: "mailbox" }], 1, false]);
});

// ═══ D ═══
const cs = (script: Script, units: PlannedUnit[] = [SLACK], mailbox: string | null = null) => play("chatgpt", script, { plan: { ...collect(units), provider: "chatgpt" }, mailbox });
await t("D1 ChatGPT 슬랙 — Claude 와 같은 도구 · 인자 · 차례 · 같은 자료 · 다 읽음 · 위치 = 구간 끝 · 메일함 주소는 묻지 않는다", async () => {
  const script: Script = {
    slack_read_channel: (a) => (a.cursor ? channelPage(CH, [[P1, "부모", 1]]) : channelPage(CH, [[P2, "새 글"]], "c1")),
    slack_search_public: () => searchPage(CH, [[R1, OLD]]),
    slack_read_thread: (a) => (a.message_ts === P1 ? threadPage(P1, ["1787194200.111111"]) : threadPage(OLD, [R1])),
  };
  const a = await play("claude", script, { plan: collect([SLACK]) }), b = await cs(script);
  assert.deepEqual(a.tools, ["slack_read_channel", "slack_read_channel", "slack_search_public", "slack_read_thread", "slack_read_thread"], "배선 — 채널 · 검색 · 스레드를 모두 불렀다");
  assert.deepEqual(b.calls, a.calls);
  const items = (r: typeof a, via: string) => r.unit(1).items.map((i) => { assert.equal(i.fields?.via, via); return { ...i, fields: { ...i.fields, via: null } }; });
  assert.deepEqual(items(b, "chatgpt_connector"), items(a, "claude_connector"));
  assert.deepEqual([b.unit(1).items.length, b.unit(1).complete, b.unit(1).why, b.unit(1).nextCursor, b.unit(1).oldThreads, b.h!.stray], [5, true, null, { ts: UNTIL }, { found: 1, read: 1 }, 0]);
  assert.ok(b.files.every((f) => String(f.tool_name).startsWith("mcp__codex_apps__slack.slack_")), "원문은 Codex 의 이름으로 남는다");
});
await t("D2 비공개 대화 — 비공개 검색으로 · 확인 읽기는 한 번만", async () => {
  const priv: PlannedUnit = { ...SLACK, kind: "private_channel", search: "private" };
  const r = await cs({ slack_read_channel: () => channelPage(CH, []), slack_search_public_and_private: () => searchPage(CH, []) }, [priv]);
  assert.deepEqual([r.tools, r.unit(1).complete], [["slack_read_channel", "slack_search_public_and_private"], true]);
  const proof = await cs({ slack_read_channel: () => channelPage(CH, [[P1, "부모", 3]], "c1") }, [{ ...PLAIN, kind: "private_channel", proof: true }]);
  assert.deepEqual(proof.calls, instructed(unitInstruction({ ...PLAIN, kind: "private_channel", proof: true })!));
});
await t("D3 목록 — 모든 종류를 쪽 끝까지 → «전부» · 첫 목록을 못 풀면 «전부» 가 아니다", async () => {
  const row = (id: string, type = "Public Channel"): string => `### #${id.toLowerCase()}\n- **ID:** ${id}\n- **Type:** ${type}\n`;
  const listing = (script: Script) => play("chatgpt", script, { plan: { mode: "listing", app: "slack", provider: "chatgpt" }, mailbox: null });
  const r = await listing({ slack_list_user_channels: (a) => (a.cursor ? { result: row("D0BBBBBBB2", "Direct Message") } : { result: `${row("C0AAAAAAA1")}\nUse cursor: "n1"` }) });
  const [first] = instructed(listingPrompt("slack"));
  assert.deepEqual(r.calls, [first, [first[0], { ...first[1], cursor: "n1" }]]);
  const l = harvestListing(r.caps, "slack");
  assert.deepEqual([l.units.map((u) => [u.ref, u.kind]), l.complete, l.unparsed], [[["C0AAAAAAA1", "channel"], ["D0BBBBBBB2", "dm"]], true, 0]);
  const odd = await listing({ slack_list_user_channels: () => ({ channels: [{ id: "C0AAAAAAA1" }] }) });
  assert.deepEqual([odd.appCodes, harvestListing(odd.caps, "slack").complete], [{ slack: "other" }, false]);
});
await t("D4 한 판에 지메일과 슬랙 — 메일함이 남의 것이면 지메일만 멈추고 슬랙은 다 읽는다", async () => {
  const r = await cs({ get_profile: () => ({ email: "other@example.com" }), slack_read_channel: () => channelPage(CH, [[P1, "글"]]) }, [GMAIL, PLAIN], BOX);
  assert.deepEqual([r.tools, r.appCodes, r.unit(2).reads, r.unit(1).complete, r.unit(1).items.length], [["get_profile", "slack_read_channel"], { gmail: "mailbox" }, 0, true, 1]);
});
await t("D5 결과의 모양이 다르면(다른 구현) 못 푼 결과로 남고 읽은 위치를 옮기지 않는다", async () => {
  const r = await cs({ slack_read_channel: () => ({ messages: [{ ts: P1, text: "글" }], has_more: false }) }, [PLAIN]);
  const h = r.unit(1);
  assert.deepEqual([h.reads, h.primaryRead, h.items.length, h.complete, h.unparsed], [1, false, 0, false, 1]);
  assert.notDeepEqual(h.nextCursor, { ts: UNTIL }, "구간 끝까지 읽은 것으로 적지 않는다");
});
await t("D6 한도 — 실측한 문구(ratelimited)를 한도로 알아보고 쉬었다 다시 읽는다", async () => {
  const LIMITED = 'Error POSTing to endpoint: {"ok":false,"error":"ratelimited"}';
  const r = await cs({ slack_read_channel: (_a, n) => (n === 1 ? { __err: LIMITED } : channelPage(CH, [[P1, "글"]])) }, [PLAIN]);
  assert.deepEqual([r.slept, r.stats.retried, r.stop, r.unit(1).complete], [[5_000], 1, null, true]);
});

// ═══ S ═══
const gateOf = (apps: Map<string, ChannelApp>, provider: CollectProvider = "claude") => {
  const hit: string[] = [];
  return { hit, gate: makeGate({ provider, apps, emit: () => undefined, deadline: Infinity, channel: { call: async (a, x) => { hit.push(`${a}/${x}`); return { ok: true, response: "{}" }; } } }) };
};
await t("S1 표에 없는 도구 · 쓰기 도구는 통로가 «읽기» 라고 해도 닿지 않는다(호출 0건)", async () => {
  for (const [provider, app, tool] of [["claude", "slack", "slack_send_message"], ["claude", "slack", "slack_search_channels"], ["claude", "notion", "notion-update-page"], ["claude", "gmail", "send_message"],
    ["claude", "gmail", "get_profile"], ["chatgpt", "gmail", "send_email"], ["chatgpt", "gmail", "batch_read_email"], ["chatgpt", "gmail", "read_email_thread"], ["chatgpt", "slack", "slack_send_message"],
    ["chatgpt", "slack", "slack_list_user_conversations"], ["chatgpt", "slack", "slack_list_workspaces"], ["chatgpt", "notion", "notion-fetch"]] as const) {
    const { hit, gate } = gateOf(new Map([[app, { status: "connected", tools: new Set([tool]), readTools: new Set([tool]) }]]), provider);
    const r = await gate.call(app, tool, {});
    assert.deepEqual([hit, r.ok, r.code, gate.stats.calls], [[], false, "blocked", 0], `${provider}/${tool}`);
  }
});
await t("S2 표에 있어도 읽기 표시가 없거나 그 도구가 안 보이면 부르지 않는다", async () => {
  const tools = new Set(["slack_read_channel"]);
  for (const [app, code] of [[{ status: "connected", tools, readTools: new Set<string>() }, "blocked"], [{ status: "connected", tools: new Set<string>(), readTools: new Set<string>() }, "tool-missing"],
    [{ status: "needs-auth", tools, readTools: tools }, "blocked"]] as Array<[ChannelApp, string]>) {
    const { hit, gate } = gateOf(new Map([["slack", app]]));
    assert.deepEqual([(await gate.call("slack", "slack_read_channel", {})).code, hit], [code, []]);
  }
  const { hit, gate } = gateOf(ALL("claude"));
  await gate.call("slack", "slack_read_channel", {});
  assert.deepEqual(hit, ["slack/slack_read_channel"], "배선 — 둘 다 맞으면 닿는다");
});
await t("S3 모르는 앱 · 표의 물려받은 이름(constructor · __proto__)은 0건", async () => {
  for (const app of ["gdrive", "constructor", "__proto__", "toString"]) {
    const { hit, gate } = gateOf(new Map([[app, { status: "connected", tools: new Set(["x"]), readTools: new Set(["x"]) }]]));
    assert.deepEqual([(await gate.call(app, "x", {})).code, hit], ["blocked", []], app);
  }
});
await t("S4 표의 모든 도구가 종전 관문의 낱말 판정(읽기 낱말 있음 · 쓰기 낱말 없음)도 지난다", () => {
  const words = (name: string): Set<string> => new Set(JSON.parse(new RegExp(`const ${name} = new Set\\((\\[[^\\]]*\\])\\)`).exec(COLLECT_GATE_JS)![1]) as string[]);
  const READ = words("READ"), WRITE = words("WRITE");
  assert.ok(READ.size > 5 && WRITE.size > 30, "배선 — 종전 관문의 낱말을 읽었다");
  for (const apps of Object.values(DIRECT_TOOLS)) for (const tools of Object.values(apps)) for (const x of tools) {
    const w = x.toLowerCase().split(/[^a-z0-9]+/);
    assert.ok(!w.some((v) => WRITE.has(v)) && w.some((v) => READ.has(v)), x);
  }
});
await t("S5 이 시험에서 읽는 순서가 부른 것은 전부 표 안이고, 표의 도구는 모두 한 번은 불렸다(죽은 줄 없음)", () => {
  const table = Object.entries(DIRECT_TOOLS).flatMap(([p, apps]) => Object.entries(apps).flatMap(([a, tools]) => tools.map((x) => `${p}/${a}/${x}`)));
  assert.deepEqual([...new Set(SPENT)].sort(), [...table].sort());
});

console.log(`\nread-order: ${pass} passed`);
