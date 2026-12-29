// 읽는 순서(#5999) — 종전에 **글로 모델에게 시키던** 호출 차례(collect-plan listingPrompt · unitInstruction · link-plan plannedLinkInstruction ·
//  sameAppLinkInstruction)를 코드로 옮긴 것. 도구 · 인자 값 · 상한이 그 지시와 같아야 한다 — 끝난 뒤의 «다 읽었다» 판정(harvestUnits)이 부른
//  인자를 계획과 맞춰 본다. 지시를 고치면 여기도 함께 고친다(read-order.test 가 둘을 견준다).
//
//  하네스를 모른다 — ReadIo.call 만 쓴다. 다음 쪽 · 펼칠 스레드 · 링크는 저장 단계와 **같은 해석기**로 얻는다(새 풀이를 만들지 않는다).
//  한 호출이 실패하면 그 단위만 덜 읽은 것으로 끝난다(멈춤의 판정은 access.ts — 여기로는 던져져 온다).
import {
  PAGES_PER_UNIT, SLACK_LIST_TYPES, SLACK_SEARCH_LIMIT, SLACK_SEARCH_TOOL, THREADS_PER_UNIT, gmailQuery, harvestListing, harvestUnits, sameRunLinkUnit, slackSearchArgs,
  type CollectPlan, type PlannedUnit,
} from "../collect-plan.js";
import {
  gmailMailbox, gmailSearchPage, isGmailSearch, parseGmailMessages, parseNotionFetch, parseNotionList, parseSlackChannelList, parseSlackChannelMessages, parseSlackSearch,
  parseSlackThread, readCapture, type Capture,
} from "../connector-parse.js";
import { PLANNED_LINKS_PER_RUN, SAME_APP_LINKS_PER_UNIT, extractAppLinks, plannedLinkInstruction, type AppLink } from "../link-plan.js";
import {
  OUTLOOK_SKIP_FOLDERS, outlookMailbox, outlookNextArgs, outlookPlan, outlookProbeArgs, outlookSearchArgs, parseOutlookMessage, parseOutlookSearch,
  type OutlookHit, type OutlookMsg,
} from "../outlook-parse.js";
import type { CollectProvider } from "../run-provider.js";
import { AppStop, type ReadIo, type ReadResult } from "./access.js";
import { OVERSIZE_RESULT, type FailCode } from "./channel.js";

/** 목록 실행이 넘기는 쪽 상한 — listingPrompt 의 «최대 20번»(슬랙) · «최대 10번»(노션, 갈래마다). */
const SLACK_LIST_PAGES = 20, NOTION_LIST_PAGES = 10;

/** 쪽을 끝까지(상한까지) 넘긴다 — first 는 이미 부른 첫 쪽. next 가 다음 쪽 값을 주지 않거나 같은 값이 되풀이되면 멈춘다. */
async function pages(io: ReadIo, app: string, tool: string, args: Record<string, unknown>, o: {
  cursor: string | ((value: string) => Record<string, unknown>); max: number; first?: ReadResult; next: (cap: Capture) => string | null | undefined;
}): Promise<{ caps: Capture[]; failure: FailCode | null }> {
  const caps: Capture[] = [];
  const seen = new Set<string>();
  let r = o.first ?? await io.call(app, tool, args);
  for (let n = 1; ; n++) {
    if (!r.capture) return { caps, failure: r.code ?? "other" };
    caps.push(r.capture);
    const cur = o.next(r.capture);
    if (!cur || seen.has(cur) || n >= o.max) return { caps, failure: null };
    seen.add(cur);
    r = await io.call(app, tool, { ...args, ...(typeof o.cursor === "string" ? { [o.cursor]: cur } : o.cursor(cur)) });
  }
}

type NotePrimaryRead = (failure: FailCode | null) => void;

// ── 슬랙 ─────────────────────────────────────────────────────────────────────

const threadKey = (channel: string, ts: string): string => `slack\u0001${channel}:${ts}`;

async function slackUnit(io: ReadIo, u: PlannedUnit, opened: Set<string>, noteRead: NotePrimaryRead): Promise<void> {
  const window = { channel_id: u.ref, ...(u.since != null ? { oldest: u.since } : {}), ...(u.until ? { latest: u.until } : {}) };
  const channelPages: Array<ReturnType<typeof parseSlackChannelMessages>> = [];
  const readPage = (c: Capture): string | null => {
    const page = parseSlackChannelMessages(c);
    noteRead(page.wellFormed && page.channel?.id === u.ref ? null : "other");
    channelPages.push(page);
    return page.cursor;
  };
  if (u.proof) {
    const r = await io.call("slack", "slack_read_channel", { ...window, limit: 20 });
    if (r.capture) readPage(r.capture);
    else noteRead(r.code ?? "other");
    return;
  }
  const ch = await pages(io, "slack", "slack_read_channel", { ...window, limit: 100 }, {
    cursor: "cursor", max: PAGES_PER_UNIT, next: readPage,
  });
  //  채널을 못 읽었으면 이 구간은 어차피 다음 판이 다시 읽는다 — 검색 · 스레드에 호출을 더 쓰지 않는다.
  if (ch.failure) { noteRead(ch.failure); return; }
  const threads = new Set(channelPages.flatMap((p) => p.messages.filter((m) => (m.reply_count ?? 0) > 0).map((m) => m.ts)));
  if (u.search) {
    const s = slackSearchArgs(u);
    //  검색이 실패해도 채널의 스레드는 읽는다(저장 단계가 «검색을 못 씀» 을 따로 판정한다).
    const found = await pages(io, "slack", SLACK_SEARCH_TOOL[u.search], {
      filters: s.filters, after: s.after, ...(s.before ? { before: s.before } : {}), sort: "timestamp", sort_dir: "asc", content_types: "messages",
      response_format: "detailed", include_context: false, include_bots: true, limit: SLACK_SEARCH_LIMIT,
    }, { cursor: "cursor", max: PAGES_PER_UNIT, next: (c) => parseSlackSearch(c).cursor });
    for (const c of found.caps) for (const h of parseSlackSearch(c).hits) if (h.channel === u.ref && h.thread_ts && h.thread_ts !== h.ts) threads.add(h.thread_ts);
  }
  for (const ts of [...threads].slice(0, THREADS_PER_UNIT)) {
    opened.add(threadKey(u.ref, ts));
    await pages(io, "slack", "slack_read_thread", { channel_id: u.ref, message_ts: ts, limit: 200 }, {
      cursor: "cursor", max: PAGES_PER_UNIT, next: (c) => parseSlackThread(c).cursor,
    });
  }
}

// ── 지메일 ───────────────────────────────────────────────────────────────────

/** 확인한 메일함 주소가 기대와 같을 때만 지나간다. */
const checkBox = (box: string | null, want: string | null): void => {
  if (!box) throw new AppStop("mailbox-unknown");
  if (!want || box !== want) throw new AppStop("mailbox");
};

/**
 * Claude 지메일 — 메일함 주소는 검색 결과의 메일마다 온다(gmailMailbox). 검색의 원문을 **붙들고**(hold) 주소부터 본다. 돌려주는 것:
 *  ok = 그 사람의 메일함이다 · empty = 메일이 0통이라 주소가 없다.
 */
function claudeBox(cap: Capture, want: string | null): "ok" | "empty" {
  if (!isGmailSearch(cap)) throw new AppStop("mailbox-unknown");
  if (!gmailSearchPage(cap).threads.length) return "empty";
  checkBox(gmailMailbox(parseGmailMessages(cap)), want);
  return "ok";
}

async function claudeGmailUnit(io: ReadIo, u: PlannedUnit, mailbox: string | null, noteRead: NotePrimaryRead): Promise<void> {
  const args = { query: gmailQuery(u), pageSize: 50 };
  const first = await io.call("gmail", "search_threads", args, { hold: true });
  if (!first.capture) { noteRead(first.code ?? "other"); return; }
  if (first.capture.text === OVERSIZE_RESULT) {
    io.stopAtOutputLimit({ tool_name: first.file.tool_name, tool_input: { query: args.query } });
  }
  const box = claudeBox(first.capture, mailbox);
  if (box === "empty") {
    //  조용한 구간은 주소를 안 준다. 한 통짜리 검색에서 주소를 확인한 뒤에만 빈 구간을 기록한다.
    const one = await io.call("gmail", "search_threads", { pageSize: 1 }, { hold: true });
    if (!one.capture || claudeBox(one.capture, mailbox) !== "ok") throw new AppStop("mailbox-unknown");
  }
  io.keep(first);
  noteRead(null);
  const found = await pages(io, "gmail", "search_threads", args, { cursor: "pageToken", max: PAGES_PER_UNIT, first, next: (c) => gmailSearchPage(c).next });
  for (const id of new Set(found.caps.flatMap((c) => gmailSearchPage(c).threads.map((t) => t.id)))) {
    await io.call("gmail", "get_thread", { threadId: id, messageFormat: "PLAIN_TEXT" });
  }
}

/** ChatGPT 지메일 — 주소를 주는 도구가 따로 있다. 저장 단계도 이 원문으로 메일함을 다시 본다(chatgpt-parse). */
async function chatgptBox(io: ReadIo, mailbox: string | null): Promise<void> {
  const r = await io.call("gmail", "get_profile", {}, { hold: true });
  if (r.code === "blocked" || r.code === "tool-missing") throw new AppStop(r.code);
  checkBox((r.capture?.json as { email?: string } | null)?.email ?? null, mailbox);
  io.keep(r);
}

async function chatgptGmailUnit(io: ReadIo, u: PlannedUnit, noteRead: NotePrimaryRead): Promise<void> {
  //  구간 · 쪽 크기 · 상한은 Claude 쪽과 같다. 본문은 메일마다 read_email 로 — 결과 모양을 잰 도구가 이것이다(스레드 · 묶음 읽기는 재지 않았다).
  const found = await pages(io, "gmail", "search_emails", { query: gmailQuery(u), max_results: 50 }, {
    cursor: "next_page_token", max: PAGES_PER_UNIT, next: (c) => {
      noteRead(isGmailSearch(c) ? null : "other");
      return gmailSearchPage(c).next;
    },
  });
  if (found.failure) noteRead(found.failure);
  for (const id of new Set(found.caps.flatMap((c) => gmailSearchPage(c).threads.flatMap((t) => t.msgs)))) await io.call("gmail", "read_email", { message_id: id });
}

// ── 아웃룩(#6921) ────────────────────────────────────────────────────────────

/** 메일함 주소를 주는 도구가 따로 있다. 저장 단계도 이 원문으로 메일함을 다시 본다(harvestUnits). */
async function outlookBox(io: ReadIo, mailbox: string | null): Promise<void> {
  const r = await io.call("outlook", "get_me", {}, { hold: true });
  if (r.code === "blocked" || r.code === "tool-missing") throw new AppStop(r.code);
  checkBox(r.capture ? outlookMailbox(r.capture) : null, mailbox);
  io.keep(r);
}

/** 전체 검색 → (비었으면) 확인 검색 · (있으면) 받지 않는 폴더 검색 → 남은 메일을 하나씩 연다. 무엇을 더 묻고 여는지는 저장 단계와 같은 함수가 정한다. */
async function outlookUnit(io: ReadIo, u: PlannedUnit, noteRead: NotePrimaryRead): Promise<void> {
  const searches: Capture[] = [], failed: Capture[] = [];
  const search = async (folder?: string): Promise<FailCode | null> => {
    const r = await pages(io, "outlook", "outlook_email_search", outlookSearchArgs(u, folder), {
      cursor: outlookNextArgs, max: PAGES_PER_UNIT, next: (c) => parseOutlookSearch(c).outCursor,
    });
    searches.push(...r.caps);
    return r.failure;
  };
  const once = async (args: Record<string, unknown>): Promise<OutlookHit[]> => {
    const r = await io.call("outlook", "outlook_email_search", args);
    if (r.capture) { searches.push(r.capture); return parseOutlookSearch(r.capture).hits; }
    const c = readCapture(r.file);
    if (c) failed.push(c);
    return [];
  };
  const open = async (h: OutlookHit): Promise<OutlookMsg | null> => {
    const r = await io.call("outlook", "read_resource", { uri: h.uri });
    return r.capture ? parseOutlookMessage(r.capture) : null;
  };
  const failure = await search();
  const pagesRead = searches.map(parseOutlookSearch);
  noteRead(failure ?? (pagesRead.some((p) => p.wellFormed) ? null : "other"));
  if (failure || pagesRead.some((p) => !p.wellFormed)) return;
  if (!pagesRead.some((p) => p.hits.length)) { await once(outlookProbeArgs()); return; }
  let plan = outlookPlan(u, searches, failed);
  if (!plan.sorted) {
    for (const folder of OUTLOOK_SKIP_FOLDERS) if (await search(folder)) return;
    //  폴더 검색의 답을 믿어도 되는지 — 폴더마다의 확인, 그다음 없는 이름의 확인(많아야 두 번 묻는다).
    for (let n = 0; n < 2; n++) {
      plan = outlookPlan(u, searches, failed);
      for (const args of plan.ask) await once(args);
    }
    plan = outlookPlan(u, searches, failed);
  }
  let read = 0, lost = 0;
  for (const h of plan.open) if (await open(h)) read++; else lost++;
  const folderOf = async (hits: readonly OutlookHit[]): Promise<boolean> => {
    for (const h of hits) { const m = await open(h); if (m) read++; if (m?.folderId) return true; }
    return false;
  };
  //  구간 안의 지운 메일이 안 열리면 그 폴더의 다른 메일로 폴더 id 를 안다.
  for (const s of plan.samples) if (!await folderOf(s.hits)) await folderOf((await once(outlookProbeArgs(s.folder))).filter((h) => !s.hits.some((x) => x.key === h.key)));
  //  하나도 안 열렸으면 그 메일 탓인지 열기가 고장인지 모른다 — 구간 밖의 메일을 하나 열어 가른다(저장하지 않는다).
  if (lost && !read) for (const h of await once(outlookProbeArgs())) if (!plan.open.some((x) => x.key === h.key) && await open(h)) break;
}

// ── 목록 실행 ────────────────────────────────────────────────────────────────

/** ingestListing과 같은 원문 판정으로 목록 실행의 성패를 가린다. */
function requireParsedListing(app: string, caps: readonly Capture[], failure: FailCode | null): void {
  const listing = harvestListing(caps, app);
  if (!listing.calls) throw new AppStop(failure ?? "other");
  if (!listing.units.length && listing.unparsed > 0) throw new AppStop("other");
}

export async function readListing(io: ReadIo, provider: CollectProvider, app: string, mailbox: string | null): Promise<void> {
  if (app === "slack") {
    const result = await pages(io, "slack", "slack_list_user_channels", { types: SLACK_LIST_TYPES.join(","), limit: 200, exclude_archived: true }, {
      cursor: "cursor", max: SLACK_LIST_PAGES, next: (c) => parseSlackChannelList(c).cursor,
    });
    requireParsedListing(app, result.caps, result.failure);
  } else if (app === "notion") {
    const list = (tool: string, args: Record<string, unknown>) => pages(io, "notion", tool, { ...args, limit: 200 }, {
      cursor: "cursor", max: NOTION_LIST_PAGES, next: (c) => parseNotionList(c).cursor,
    });
    //  새 도구가 없는(옛) 커넥터면 옛 이름 셋으로 — 지시의 4번과 같다.
    const now = io.has("notion", "notion-list-pages");
    const caps: Capture[] = [];
    let firstFailure: FailCode | null = null;
    for (const source of ["shared", "private", "recent"]) {
      const result = await (now ? list("notion-list-pages", { source }) : list(`notion-list-${source}-pages`, {}));
      caps.push(...result.caps);
      firstFailure ??= result.failure;
    }
    requireParsedListing(app, caps, firstFailure);
  } else if (app === "outlook") {
    await outlookBox(io, mailbox);
  } else if (provider === "chatgpt") {
    await chatgptBox(io, mailbox);
  } else {
    const r = await io.call("gmail", "search_threads", { pageSize: 1 }, { hold: true });
    if (!r.capture) throw new AppStop(r.code ?? "other");
    if (claudeBox(r.capture, mailbox) !== "ok") throw new AppStop("mailbox-unknown");
    io.keep(r);
  }
}

// ── 수집 실행 ────────────────────────────────────────────────────────────────

/** 한 단위의 글 속 같은 앱 링크(나온 차례대로) — 글은 저장 단계와 같은 풀이로 얻는다. */
function unitLinks(u: PlannedUnit, caps: readonly Capture[], plannedAt: number | null): AppLink[] {
  //  슬랙 글의 제목은 본문 첫 줄을 80자에서 자른 것이라(firstLineTitle) 그 안의 주소도 잘려 있을 수 있다 — 본문만 본다.
  const items = harvestUnits(caps, [u], { plannedAt }).byUnit.get(u.id)!.items;
  return items.flatMap((it) => extractAppLinks(u.app === "slack" ? it.body : `${it.title ?? ""}\n${it.body ?? ""}`)).filter((l) => l.app === u.app);
}

/** 앱 하나가 멈췄을 때 부르는 쪽에 알린다 — 그 앱의 남은 단위 · 링크는 건너뛰고 다른 앱은 계속한다. */
type OnAppStop = (app: string, e: AppStop) => void;

/**
 * 수집 실행 — 단위를 차례로 → 계획에 실은 링크 → 이번 판 글 속 같은 앱 링크(모든 단위를 다 읽은 뒤 — 시간이 모자라면 링크가 먼저 빠진다).
 *  skip = 이 앱은 처음부터 못 읽는다(연결 없음 등).
 *  주 읽기를 성공한 단위가 하나라도 있으면 null, 전부 실패하면 첫 주 읽기 실패 사유를 돌려준다.
 */
export async function readUnits(io: ReadIo, provider: CollectProvider, plan: CollectPlan, o: {
  mailbox: string | null; skip: (app: string) => boolean; onAppStop: OnAppStop;
}): Promise<FailCode | null> {
  const units = plan.units ?? [];
  const opened = new Set<string>();
  const guarded = async (app: string, fn: () => Promise<unknown>): Promise<void> => {
    if (o.skip(app)) return;
    try { await fn(); } catch (e) { if (e instanceof AppStop) o.onAppStop(app, e); else throw e; }
  };
  let anyRead = false;
  let firstFailure: FailCode | null = null;
  const noteRead: NotePrimaryRead = (failure) => {
    anyRead ||= failure === null;
    firstFailure ??= failure;
  };
  //  같은 앱 링크는 단위를 읽자마자 글에서 뽑아 두고 그 단위의 원문은 놓는다 — 판 전체의 원문을 쥐고 있지 않는다(자리의 메모리가 작다).
  const found = new Map<number, AppLink[]>();
  for (const u of units) {
    const caps: Capture[] = [];
    const follow = sameRunLinkUnit(u);
    const own: ReadIo = !follow ? io : { ...io, call: async (...a) => { const r = await io.call(...a); if (r.capture) caps.push(r.capture); return r; } };
    await guarded(u.app, async () => {
      if (u.app === "slack") return slackUnit(own, u, opened, noteRead);
      if (u.app === "notion") {
        const r = await own.call("notion", "notion-fetch", { id: u.ref });
        noteRead(r.capture && parseNotionFetch(r.capture)?.id === u.ref ? null : r.code ?? "other");
        return;
      }
      //  메일함 단위의 ref 는 메일함 주소다 — 그 사람의 것이 아니면 부르지도 않는다.
      if (u.ref.toLowerCase() !== o.mailbox) throw new AppStop("mailbox");
      if (u.app === "outlook") { await outlookBox(io, o.mailbox); return outlookUnit(io, u, noteRead); }
      if (provider === "claude") return claudeGmailUnit(io, u, o.mailbox, noteRead);
      await chatgptBox(io, o.mailbox);
      return chatgptGmailUnit(io, u, noteRead);
    });
    if (follow) found.set(u.id, unitLinks(u, caps, plan.planned_at ?? null));
  }

  const collecting = units.filter((u) => !u.proof);
  //  «위 목록에 이미 있는 페이지는 열지 않는다» — 단위로 실린 페이지 · 이미 펼친 스레드는 링크로 다시 열지 않는다.
  for (const u of units) if (u.app === "notion") opened.add(`notion\u0001${u.ref}`);
  const targetKey = (l: Pick<AppLink, "app" | "ref" | "channel" | "thread">): string => (l.app === "slack" ? threadKey(l.channel ?? "", l.thread ?? "") : `${l.app}\u0001${l.ref}`);
  const open = (l: Pick<AppLink, "app" | "channel" | "thread">, id: string) => guarded(l.app, () => (l.app === "notion"
    ? io.call("notion", "notion-fetch", { id }) : io.call("slack", "slack_read_thread", { channel_id: l.channel, message_ts: l.thread, limit: 200 })));
  const planned = (plan.links ?? []).filter((l) => collecting.some((u) => u.app === l.app) && plannedLinkInstruction(l)).slice(0, PLANNED_LINKS_PER_RUN);
  for (const l of planned) {
    opened.add(targetKey(l));
    await open(l, l.ref);
  }
  //  저장 단계가 링크 읽기를 «처음 그 링크가 나온 단위» 의 몫으로 세므로, 몫을 넘겨 안 연 링크도 «본 것» 으로 적어 다음 단위가 그 몫을 다시
  //   쓰지 않게 한다.
  for (const links of found.values()) {
    let n = 0;
    for (const l of links) {
      if (opened.has(targetKey(l))) continue;
      opened.add(targetKey(l));
      if (n++ < SAME_APP_LINKS_PER_UNIT) await open(l, l.url);
    }
  }
  return anyRead ? null : firstFailure ?? "other";
}
