// 구글 캘린더 커넥터(#6921) — 일정을 자료(calendar_event)로 가져온다. Calendar API v3, 켠 사람의 [Google 연결](calendar.readonly — 이미 받아 둔 권한이다).
//  · 달력 목록: calendarList.list(showDeleted) — 휴일 · 생일 같은 구독 달력과 «바쁨만 보임» 달력은 뺀다. 목록에서 지운 달력의 일정은 자료함에서도 지운다.
//  · 일정: events.list 를 달력마다. 첫 회는 timeMin(1년 전 또는 «언제부터»), 그다음부터는 syncToken 으로 바뀐 것만.
//    ⚠ syncToken 과 timeMin 을 함께 보내면 400 이다. 표식이 죽으면 410 — 그 달력만 처음부터 다시 읽는다.
//  · 지운 일정은 status=cancelled 로 온다 → 자료함에서 지운다. 반복 일정은 묶음 하나로 두고(singleEvents=false), 따로 고친 회차만 별도 일정이다.
//  · 자료 한 건 = 일정 하나. 시각 · 장소 · 참석자 · 회의 주소 · 설명을 글로 남긴다.
import type { BackfillOpts, Connector, PostSyncCtx, RawItem } from "./types.js";
import { resolveConnectorConfig } from "./config.js";
import { googleAccessToken } from "./google-auth.js";
import { outlookStripHtml } from "./outlook.js";
import { makeProgressLogger } from "./progress-log.js";
import { apiFetch, apiJson, httpError } from "./resumable/http.js";
import { removeByIds, removeMissing, sourceGoneRows, type GoneRows } from "./resumable/remote-gone.js";

const API = "https://www.googleapis.com/calendar/v3";
const SYSTEM = "gcalendar";
const LABEL = "구글 캘린더";
const DAY = 86_400_000;
const FIRST_DAYS = 365;

interface CalendarEntry { id: string; summary?: string; summaryOverride?: string; primary?: boolean; deleted?: boolean; accessRole?: string; timeZone?: string }
interface EventTime { date?: string; dateTime?: string; timeZone?: string }
export interface CalendarEvent {
  id: string; status?: string; htmlLink?: string; summary?: string; description?: string; location?: string; created?: string; updated?: string;
  eventType?: string; recurrence?: string[]; recurringEventId?: string; hangoutLink?: string; visibility?: string;
  start?: EventTime; end?: EventTime;
  organizer?: { email?: string; displayName?: string }; creator?: { email?: string; displayName?: string };
  attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string; resource?: boolean; optional?: boolean }>;
  conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> };
  [k: string]: unknown;
}

/** 자료로 받을 달력인가 — 사람이 일정을 적는 달력만(순수). */
export function calendarKeep(c: CalendarEntry): boolean {
  if (/#(holiday|contacts|weeknum)@group\.v\.calendar\.google\.com$/.test(c.id) || /\.holiday@/.test(c.id)) return false;
  return c.accessRole !== "freeBusyReader";
}
/** 자료로 받을 일정인가 — 생일 · 근무 위치 표시는 뺀다(순수). */
export const eventKeep = (e: CalendarEvent): boolean => e.eventType !== "birthday" && e.eventType !== "workingLocation" && !!(e.start?.dateTime || e.start?.date);

const RSVP: Record<string, string> = { accepted: "참석", declined: "불참", tentative: "미정", needsAction: "응답 없음" };
const isoOf = (t: EventTime | undefined): string | undefined => {
  const ms = Date.parse(t?.dateTime ?? (t?.date ? `${t.date}T00:00:00Z` : ""));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};
/** 일시 한 줄 — 적힌 시간대 그대로 보인다. 종일 일정의 끝 날짜는 «그다음 날» 로 오므로 하루를 뺀다. */
export function whenLine(e: Pick<CalendarEvent, "start" | "end">): string {
  if (e.start?.date) {
    const last = e.end?.date ? new Date(Date.parse(`${e.end.date}T00:00:00Z`) - DAY).toISOString().slice(0, 10) : e.start.date;
    return last > e.start.date ? `${e.start.date} ~ ${last} (종일)` : `${e.start.date} (종일)`;
  }
  const s = e.start?.dateTime ?? "", t = e.end?.dateTime ?? "";
  const day = s.slice(0, 10), endDay = t.slice(0, 10);
  const zone = e.start?.timeZone ?? s.slice(19).replace(/^\.\d+/, "");
  return `${day} ${s.slice(11, 16)}${t ? ` ~ ${endDay === day ? "" : `${endDay} `}${t.slice(11, 16)}` : ""}${zone ? ` (${zone})` : ""}`;
}
export function eventBody(e: CalendarEvent): string {
  const who = (e.attendees ?? []).filter((a) => !a.resource).map((a) => {
    const name = a.displayName && a.email ? `${a.displayName} <${a.email}>` : a.displayName ?? a.email ?? "";
    return name && `${name}${RSVP[a.responseStatus ?? ""] ? ` (${RSVP[a.responseStatus!]})` : ""}`;
  }).filter(Boolean);
  const meet = e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;
  const host = e.organizer?.displayName ?? e.organizer?.email;
  const lines = [
    `일시: ${whenLine(e)}`,
    e.recurrence?.length ? `반복: ${e.recurrence.join(" ")}` : "",
    e.location ? `장소: ${e.location}` : "",
    host ? `주최: ${host}` : "",
    who.length ? `참석자: ${who.join(", ")}` : "",
    meet ? `화상 회의: ${meet}` : "",
  ].filter(Boolean).join("\n");
  const desc = e.description ? outlookStripHtml(e.description) : "";
  return desc ? `${lines}\n\n${desc}` : lines;
}

export function toRawItem(e: CalendarEvent, cal: CalendarEntry, account: string): RawItem {
  const starts = isoOf(e.start);
  const by = e.organizer?.email ? e.organizer : e.creator;
  //  발생 시각은 앞날로 두지 않는다 — 목록이 시각순이라 다음 달 일정이 늘 맨 위에 뜬다. 시작 시각은 fields 와 글에 있다.
  const seen = e.updated ?? e.created;
  return {
    type: "note",
    provenance: { category: "collab_tool", system: SYSTEM, instance: account, external_id: `${cal.id}:${e.id}`, external_url: e.htmlLink },
    actor: by?.email ? { external_id: by.email, display_name: by.displayName, email: by.email } : undefined,
    title: e.summary?.trim() || "(제목 없는 일정)",
    body: eventBody(e),
    occurred_at: starts && seen ? (starts < new Date(seen).toISOString() ? starts : seen) : starts ?? seen,
    updated_at: seen,
    container_ref: cal.id,
    container_name: cal.summaryOverride ?? cal.summary ?? cal.id,
    fields: { starts_at: starts, ends_at: isoOf(e.end), location: e.location, recurring: !!e.recurrence?.length, recurring_event_id: e.recurringEventId, visibility: e.visibility },
    raw: e,
  };
}

interface CalState { account: string; since: string; calendars: Record<string, string> }
export interface CalendarDeps { token?: () => Promise<string>; config?: () => Promise<Record<string, string | undefined>>; rows?: (ctx: PostSyncCtx, account: string) => GoneRows; backoffMs?: number; now?: () => number }

export function makeCalendarConnector(deps: CalendarDeps = {}): Connector {
  const o = { label: LABEL, token: deps.token ?? (() => googleAccessToken(SYSTEM)), backoffMs: deps.backoffMs };
  interface Run extends CalState { seen: Set<string>; gone: Set<string>; goneCalendars: Set<string>; full: Map<string, string> }
  let run: Run | null = null;

  async function* pages<T extends { nextPageToken?: string }>(path: string, params: Record<string, string>): AsyncIterable<T | { expired: true }> {
    for (let pageToken = "", n = 0; ; n++) {
      if (n > 10_000) throw new Error(`${LABEL} 목록이 끝나지 않습니다`);
      const q = new URLSearchParams({ ...params, ...(pageToken ? { pageToken } : {}) });
      const res = await apiFetch(`${API}${path}?${q}`, o);
      if (res.status === 410) { await res.text().catch(() => ""); yield { expired: true }; return; }
      if (!res.ok) throw await httpError(res, LABEL);
      const j = (await res.json()) as T;
      yield j;
      if (!j.nextPageToken) return;
      pageToken = j.nextPageToken;
    }
  }

  async function* backfill(opts?: BackfillOpts): AsyncIterable<RawItem> {
    run = null;
    const cfg = await (deps.config ?? (() => resolveConnectorConfig(SYSTEM)))();
    const since = cfg.backfill_since?.trim() ?? "";
    const sinceMs = Date.parse(since);
    const timeMin = new Date(Number.isFinite(sinceMs) ? sinceMs : (deps.now ?? Date.now)() - FIRST_DAYS * DAY).toISOString();
    const account = (await apiJson<{ id: string }>(`${API}/calendars/primary`, o)).id;
    const st = opts?.resume as Partial<CalState> | undefined;
    const tokens = st?.account === account && st.since === since && st.calendars ? st.calendars : {};
    const r: Run = { account, since, calendars: {}, seen: new Set(), gone: new Set(), goneCalendars: new Set(), full: new Map() };
    const progress = makeProgressLogger();

    const calendars: CalendarEntry[] = [];
    for await (const p of pages<{ items?: CalendarEntry[]; nextPageToken?: string }>("/users/me/calendarList", { showDeleted: "true", maxResults: "250" })) {
      if ("expired" in p) throw new Error(`${LABEL} 달력 목록을 받지 못했습니다`);
      calendars.push(...(p.items ?? []));
    }
    const live = calendars.filter((c) => !c.deleted && calendarKeep(c));
    //  목록에서 뺐거나 볼 수 없게 된 달력 — 지난번에 읽었는데 이번 목록에 없는 것도 같다.
    for (const id of [...calendars.filter((c) => c.deleted).map((c) => c.id), ...Object.keys(tokens)]) if (!live.some((c) => c.id === id)) r.goneCalendars.add(id);

    for (const cal of live) {
      let sync: string | undefined = tokens[cal.id];
      for (;;) {
        if (!sync) r.full.set(cal.id, timeMin);
        let expired = false, next = "";
        const params: Record<string, string> = { maxResults: "2500", singleEvents: "false", ...(sync ? { syncToken: sync } : { timeMin }) };
        for await (const p of pages<{ items?: CalendarEvent[]; nextPageToken?: string; nextSyncToken?: string }>(`/calendars/${encodeURIComponent(cal.id)}/events`, params)) {
          if ("expired" in p) { expired = true; break; }
          progress(`${SYSTEM}: ${cal.summary ?? "달력"} 일정 ${p.items?.length ?? 0}건`, true);
          for (const e of p.items ?? []) {
            const key = `${cal.id}:${e.id}`;
            if (e.status === "cancelled") { r.gone.add(key); r.seen.delete(key); continue; }
            if (!eventKeep(e)) continue;
            r.seen.add(key); r.gone.delete(key);
            yield toRawItem(e, cal, account);
          }
          next = p.nextSyncToken ?? next;
        }
        if (expired && sync) { console.warn(`${SYSTEM}: 이어 읽기 표식이 만료된 달력을 처음부터 다시 읽습니다`); sync = undefined; continue; }
        if (expired) throw new Error(`${LABEL} 일정을 처음부터 읽지 못했습니다`);
        if (next) r.calendars[cal.id] = next;
        break;
      }
    }
    run = r;
  }

  return {
    name: SYSTEM,
    backfill,
    async prepareSync(cursor, x) {
      const st = (cursor as { state?: unknown } | null)?.state;
      return !x?.full && st && typeof st === "object" ? { resume: st as Record<string, unknown> } : {};
    },
    async postSync(ctx) {
      if (!run) return {};
      const r = run;
      const rows = (deps.rows ?? ((c, a) => sourceGoneRows(c.pool, SYSTEM, a)))(ctx, r.account);
      let removed = await removeByIds(rows, r.gone, r.seen);
      for (const cal of r.goneCalendars) removed += await removeMissing(rows, new Set(), "fields->>'container_ref' = $3", [cal]);
      //  처음부터 읽은 달력 — 읽은 기간 안의 것만 견준다. 그 전에 시작한 일정과 반복 묶음은 «목록에 없음» 이 «지워짐» 이 아니다.
      for (const [cal, from] of r.full) {
        removed += await removeMissing(rows, r.seen, "fields->>'container_ref' = $3 AND fields->>'starts_at' >= $4 AND fields->>'recurring' IS DISTINCT FROM 'true'", [cal, from]);
      }
      if (removed) console.log(`${SYSTEM}: 캘린더에서 지워진 일정 ${removed}건을 자료함에서 지웠습니다`);
      return { state: { account: r.account, since: r.since, calendars: r.calendars } };
    },
  };
}
export const gcalendarConnector = makeCalendarConnector();
