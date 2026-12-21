// 메신저 어댑터 — 슬랙(#6668). 슬랙의 메서드 · 칸 · 오류 이름은 이 파일과 blocks.ts · text.ts 안에만 있다. 봇 토큰은 이 객체 안에서만 살고 오류 글 · 기록에 싣지 않는다.
//
// ── 쓰는 것과 대체 ───────────────────────────────────────────────────────────────────────────
//  처리 중 표시 · 중단 단추   agents.sessions.setStatus(+ agent_session_stopped 구독)   → 없으면 진행 글과 우리 [중단] 단추
//  이어 쓰는 답               chat.startStream · appendStream · stopStream               → 없으면 글 하나를 chat.update 로 고쳐 쓴다
//  물음 · 승인                단추 · 체크박스                                               → 늘 번호 답도 함께 받는다
//  기능이 없다는 답(feature_disabled · missing_scope …)을 받으면 그 설치에서 한 시간 끄고 대체로 돈다. 한 자리에서만 안 되는 것이면 그 실행만 대체로 돈다.
import { slackCall, slackError, slackOk, type SlackApiDeps, type SlackResult } from "../../org/bridge/slack/api.js";
import type { BotIdentity } from "../../org/bridge/slack/plan.js";
import { MessengerError, type MessengerAdapter, type OutMessage, type OutPlace, type PastLine, type PersonFacts } from "../adapter.js";
import type { Caps, SessionStatus } from "../view.js";
import { messageArgs, profileBlocks } from "./blocks.js";
import { firmPart, fromSlackText, mentionedIds, quiet, solidBold } from "./text.js";

/** 한 글에 담는 글자 — 슬랙 상한 12,000 에서 코드 묶음을 닫고 여는 몫을 뺐다. */
export const SLACK_PART_MAX = 11_000;
const CAP_OFF_MS = 60 * 60_000;
const FACTS_MS = 10 * 60_000;
const META_TYPE = "lively_message";
/** 우리 시계와 슬랙 시계가 어긋날 수 있는 폭 — 좁게 잡으면 방금 올린 글을 못 찾아 같은 답이 둘이 된다. */
const CLOCK_SLACK_MS = 2 * 60_000;

/** 다시 보내도 되는 막힘 — 슬랙이 받지 않았다고 분명히 말한 것. */
const RETRY: ReadonlySet<string> = new Set(["ratelimited", "rate_limited", "service_unavailable", "request_timeout", "team_added_to_org", "messaging_processing_failed"]);
/** 일부가 됐을 수도 있다고 슬랙이 말하는 고장. */
const UNKNOWN: ReadonlySet<string> = new Set(["internal_error", "fatal_error"]);
/** 그 기능이 이 설치에 없다. */
const NO_FEATURE: ReadonlySet<string> = new Set(["feature_disabled", "missing_scope", "unknown_method", "not_allowed_token_type", "method_deprecated", "deprecated_endpoint", "enterprise_is_restricted"]);
/** 토큰이 지금 듣지 않는다 — 어떤 대체로도 되지 않는다. 관리자가 토큰을 갈거나 다시 설치하면 풀리므로 잠깐 막힌 것으로 보고 간격을 두고 다시 한다. */
const DEAD: ReadonlySet<string> = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "access_denied"]);
const CLOSED: ReadonlySet<string> = new Set(["message_not_in_streaming_state", "stopped_by_user"]);

/** (순수) users.info 의 사람이 우리 조직 밖인가 — 손님 계정 · 다른 회사 사람. 큰 조직(Enterprise)은 집 팀이 달라도 우리 팀에 든 사람일 수 있어 든 팀 목록까지 본다. */
export function slackOutsider(user: unknown, us: string | null | undefined): boolean {
  const u = objOf(user), teams = objOf(u.enterprise_user).teams, home = sOf(u.team_id);
  return u.is_restricted === true || u.is_ultra_restricted === true || u.is_stranger === true || (!!us && !!home && home !== us && !(Array.isArray(teams) && teams.includes(us)));
}

/** 설치마다 꺼 둔 기능 — 한 시간 뒤 다시 해 본다(관리자가 권한을 더했을 수 있다). */
export class CapMemory {
  private readonly m = new Map<string, { until: number; why: string }>();
  off(install: string, f: keyof Caps, why: string, now: number): void { this.m.set(`${install}|${f}`, { until: now + CAP_OFF_MS, why }); }
  usable(install: string, f: keyof Caps, now: number): boolean { return (this.m.get(`${install}|${f}`)?.until ?? 0) <= now; }
  why(install: string, now: number): Partial<Record<keyof Caps, string>> {
    const out: Partial<Record<keyof Caps, string>> = {};
    for (const f of ["session", "stop", "stream"] as const) { const x = this.m.get(`${install}|${f}`); if (x && x.until > now) out[f] = x.why; }
    return out;
  }
  clear(): void { this.m.clear(); }
}
/** 시간이 지나면 다시 묻는 기억(사람 · 채널 종류). */
export class FactMemory<T> {
  private readonly m = new Map<string, { at: number; v: T }>();
  constructor(private readonly max = 5000) {}
  get(k: string, now: number): T | undefined { const x = this.m.get(k); return x && now - x.at < FACTS_MS ? x.v : undefined; }
  set(k: string, v: T, now: number): void { if (this.m.size >= this.max) this.m.clear(); this.m.set(k, { at: now, v }); }
  clear(): void { this.m.clear(); }
}
export const slackCaps = new CapMemory();
const people = new FactMemory<PersonFacts>();
const places = new FactMemory<{ scope: "person" | "group" | "channel"; external: boolean }>();
export function clearSlackMessengerCaches(): void { slackCaps.clear(); people.clear(); places.clear(); }

const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const sOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
/** 마크다운 표시 · 빈칸을 뺀 글 — 슬랙이 바꿔 저장한 글과 우리가 보낸 글의 앞머리를 견준다. */
const bare = (s: string): string => String(s ?? "").replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 60);
/** ms → 슬랙 시각 글(찾기 범위). */
const tsOf = (ms: number): string => `${Math.max(0, Math.floor(ms / 1000))}.000000`;

export interface SlackAdapterInit {
  /** 기능 · 사람 기억을 가르는 열쇠(워크스페이스 · 설치) */
  install: string;
  token: string;
  bot: BotIdentity;
  customize?: boolean;
  api: SlackApiDeps;
  now(): number;
  /** 새로 꺼진 기능을 알린다(다리 상태) */
  onDisabled?(f: keyof Caps, why: string): void;
}

export class SlackMessenger implements MessengerAdapter {
  readonly system = "slack";
  readonly partMax = SLACK_PART_MAX;
  /** 표식(metadata)을 받지 않는 설치면 끈다 */
  private marks = true;
  private customize: boolean;
  constructor(private readonly o: SlackAdapterInit) { this.customize = !!o.customize; }

  // 워크스페이스에서 실제로 허용한 경우만 발신자를 바꾼다. 응답 불명·시간 초과에는 재전송하지 않는다.
  private async asAgent<T>(send: (customize: boolean) => Promise<T>): Promise<T> {
    const enabled = this.customize;
    try { return await send(enabled); }
    catch (e) {
      if (!enabled || !(e instanceof MessengerError) || !["missing_scope", "invalid_icon_url", "invalid_username"].includes(e.o.code ?? "")) throw e;
      this.customize = false;
      return send(false);
    }
  }

  caps(): Caps {
    const now = this.o.now(), on = (f: keyof Caps): boolean => slackCaps.usable(this.o.install, f, now);
    return { session: on("session"), stop: on("session") && on("stop"), stream: on("stream") };
  }
  disable(f: keyof Caps, why: string): void {
    slackCaps.off(this.o.install, f, why, this.o.now());
    this.o.onDisabled?.(f, why);
  }

  /** 부르고 결과를 가른다. feature 가 있으면 «대체가 있는 호출» 이다 — 분명한 거절은 모두 unsupported 로 돌려 대체로 돌게 한다. */
  private async call(method: string, args: Record<string, unknown>, o: { json?: boolean; feature?: keyof Caps } = {}): Promise<Record<string, unknown>> {
    let r: SlackResult;
    try { r = await slackCall(this.o.token, method, args, { json: o.json ?? true }, this.o.api); }
    catch (e) { throw new MessengerError("unknown", String((e as Error)?.message ?? e).slice(0, 200)); }
    if (slackOk(r)) return r.body ?? {};
    const code = slackError(r), text = `${method}: ${code}`;
    if (r.status === 429 || RETRY.has(code) || DEAD.has(code)) throw new MessengerError("retry", text, { code, afterMs: r.retryAfterS ? Math.min(r.retryAfterS, 300) * 1000 : undefined });
    if (r.truncated || r.status >= 500 || UNKNOWN.has(code)) throw new MessengerError("unknown", text, { code });
    if (CLOSED.has(code)) throw new MessengerError("closed", text, { code });
    if (code === "streaming_state_conflict") throw new MessengerError("streaming", text, { code });
    if (code === "message_not_found") throw new MessengerError("gone", text, { code });
    if (o.feature) throw new MessengerError("unsupported", text, { code, feature: o.feature, ...(NO_FEATURE.has(code) ? {} : { here: true }) });
    throw new MessengerError("refused", text, { code });
  }

  async session(at: OutPlace, status: SessionStatus, o: { title?: string; initiator?: string | null }): Promise<void> {
    const profile = status === "active" ? undefined : at.profile;
    const b = await this.asAgent(enabled => this.call("agents.sessions.setStatus", {
      ...(enabled ? { username: profile?.name ?? null, icon_url: profile?.image ?? null } : {}),
      channel_id: at.channel, thread_ts: at.thread, status,
      ...(o.title ? { title: o.title.slice(0, 200) } : {}), ...(o.initiator ? { initiator_user_id: o.initiator } : {}),
    }, { feature: "session" }));
    const warned = [sOf(b.warning), ...(Array.isArray(objOf(b.response_metadata).warnings) ? objOf(b.response_metadata).warnings as unknown[] : [])].join(" ");
    if (warned.includes("missing_agent_session_stopped_event_subscription")) this.disable("stop", "슬랙 앱이 agent_session_stopped 이벤트를 구독하지 않아 슬랙의 중단 단추가 보이지 않습니다");
  }

  private async send(at: OutPlace, m: OutMessage): Promise<{ channel: string; ref: string }> {
    const profile = at.profile ?? m.profile;
    const post = (metadata: object) => this.asAgent(enabled => this.call("chat.postMessage", {
      channel: at.channel, ...(at.thread ? { thread_ts: at.thread } : {}),
      ...messageArgs({ ...m, profile: enabled ? undefined : profile }, m.rich === true),
      ...(enabled && profile ? { username: profile.name, icon_url: profile.image } : {}),
      unfurl_links: false, unfurl_media: false, ...metadata,
    }));
    const mark = m.mark && this.marks ? { metadata: { event_type: META_TYPE, event_payload: { id: m.mark } } } : {};
    let b: Record<string, unknown>;
    try { b = await post(mark); }
    catch (e) {
      if (!(e instanceof MessengerError) || !/metadata/.test(e.o.code ?? "") || !("metadata" in mark)) throw e;
      this.marks = false;
      b = await post({});
    }
    const ref = sOf(b.ts);
    if (!ref) throw new MessengerError("unknown", "chat.postMessage: 올린 글의 자리를 받지 못했습니다");
    return { channel: sOf(b.channel) ?? at.channel, ref };
  }
  async post(at: OutPlace, m: OutMessage): Promise<string> { return (await this.send(at, m)).ref; }
  /** 사람 id 를 channel 로 보내면 그 사람과의 1:1 자리에 올라간다(chat.postMessage «Post to a direct message channel»). 자리를 여는 권한이 따로 필요 없다. */
  async direct(externalId: string, m: OutMessage): Promise<{ channel: string; ref: string }> { return this.send({ channel: externalId, thread: null }, m); }
  async directPlace(externalId: string): Promise<string | null> {
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      let b: Record<string, unknown>;
      try { b = await this.call("conversations.list", { types: "im", limit: 1000, ...(cursor ? { cursor } : {}) }, { json: false }); }
      catch (e) { if (e instanceof MessengerError && e.kind === "refused") return null; throw e; }
      const hit = (Array.isArray(b.channels) ? b.channels : []).map(objOf).find((c) => c.user === externalId);
      if (hit) return sOf(hit.id);
      cursor = sOf(objOf(b.response_metadata).next_cursor) ?? "";
      if (!cursor) return null;
    }
    return null;
  }
  async edit(at: OutPlace, ref: string, m: OutMessage): Promise<void> { await this.call("chat.update", { channel: at.channel, ts: ref, ...messageArgs({ ...m, profile: this.customize ? undefined : at.profile ?? m.profile }, m.rich === true) }); }
  async remove(at: OutPlace, ref: string): Promise<void> { await this.call("chat.delete", { channel: at.channel, ts: ref }); }

  async streamStart(at: OutPlace, text: string, recipient: string | null): Promise<string> {
    const b = await this.asAgent(enabled => this.call("chat.startStream", {
      ...(enabled && at.profile ? { username: at.profile.name, icon_url: at.profile.image } : {}),
      channel: at.channel, thread_ts: at.thread,
      ...(!enabled && at.profile ? { chunks: [{ type: "blocks", blocks: profileBlocks(at.profile) }, { type: "markdown_text", text: quiet(text) }] } : { markdown_text: quiet(text) }),
      ...(recipient ? { recipient_user_id: recipient, ...(this.o.bot.team_id ? { recipient_team_id: this.o.bot.team_id } : {}) } : {}),
    }, { feature: "stream" }));
    const ref = sOf(b.ts);
    if (!ref) throw new MessengerError("unknown", "chat.startStream: 올린 글의 자리를 받지 못했습니다");
    return ref;
  }
  // 시작할 때 쓴 형식으로 끝까지 이어야 한다. 재시작 도중 사진이나 프로필이 바뀐 경우에도
  // 슬랙이 형식 불일치로 쓰기를 거절했을 때만 다른 형식으로 한 번 더 보낸다.
  private async continueStream(at: OutPlace, ref: string, text: string, status?: SessionStatus): Promise<void> {
    const send = (blocks: boolean) => this.call(status ? "chat.stopStream" : "chat.appendStream", {
      channel: at.channel, ts: ref, ...(status ? { session_status: status } : {}),
      ...(!text ? {} : blocks ? { chunks: [{ type: "markdown_text", text: quiet(text) }] } : { markdown_text: quiet(text) }),
    });
    const blocks = !!at.profile && !this.customize;
    try { await send(blocks); }
    catch (e) {
      if (!text || !(e instanceof MessengerError) || e.o.code !== "streaming_mode_mismatch") throw e;
      await send(!blocks);
    }
  }
  async streamAppend(at: OutPlace, ref: string, text: string): Promise<void> { await this.continueStream(at, ref, text); }
  async streamStop(at: OutPlace, ref: string, text: string, status: SessionStatus): Promise<void> { await this.continueStream(at, ref, text, status); }

  async whisper(at: OutPlace, externalId: string, text: string): Promise<void> {
    //  1:1 자리는 본래 그 사람만 본다. 채널이면 그 사람에게만 보이는 글로 — 답글이 하나도 없는 글 아래에는 보이지 않으므로 그때 at.thread 는 비워 온다.
    if (at.channel.startsWith("D")) { await this.send(at, { text }); return; }
    await this.call("chat.postEphemeral", { channel: at.channel, user: externalId, ...(at.thread ? { thread_ts: at.thread } : {}), markdown_text: quiet(text) });
  }
  async ack(at: OutPlace, ref: string): Promise<void> {
    await this.call("reactions.add", { channel: at.channel, timestamp: ref, name: "eyes" }).catch(() => undefined);
  }

  async find(at: OutPlace, q: { mark: string; head: string; since: number; known: string[] }): Promise<string | null> {
    const from = q.since - CLOCK_SLACK_MS;
    const range = { channel: at.channel, oldest: tsOf(from), inclusive: true, limit: 100, include_all_metadata: true };
    let b: Record<string, unknown>;
    try { b = await this.call(at.thread ? "conversations.replies" : "conversations.history", at.thread ? { ...range, ts: at.thread } : range, { json: false }); }
    catch (e) {
      //  읽을 권한이 없으면 찾을 수 없다 — 없는 것으로 보고 다시 올린다(답이 사라지는 것보다 겹치는 편이 낫다).
      if (e instanceof MessengerError && e.kind === "refused") return null;
      throw e;
    }
    const mine = (Array.isArray(b.messages) ? b.messages : []).map(objOf)
      .filter((m) => !q.known.includes(String(m.ts)) && ((this.o.bot.bot_id && m.bot_id === this.o.bot.bot_id) || (this.o.bot.user_id && m.user === this.o.bot.user_id)));
    const marked = mine.find((m) => objOf(objOf(m.metadata).event_payload).id === q.mark);
    if (marked) return sOf(marked.ts);
    const head = bare(q.head);
    const same = head.length >= 4 ? mine.find((m) => !objOf(m.metadata).event_type && Number(m.ts) * 1000 >= from && [head, ...(at.profile ? [bare(at.profile.name + " 에이전트" + q.head)] : [])].some(h => bare(sOf(m.text) ?? "").startsWith(h.slice(0, 40)))) : undefined;
    return same ? sOf(same.ts) : null;
  }

  /** 글이 부른 사람들의 이름 — 못 읽은 사람은 뺀다(글에는 «슬랙 사용자» 로 적힌다). */
  private async namesIn(texts: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(texts.flatMap(mentionedIds))].filter((id) => id !== this.o.bot.user_id).slice(0, 15);
    const got = await Promise.all(ids.map(async (id) => [id, (await this.person(id).catch(() => null))?.name ?? null] as const));
    return new Map(got.filter((x): x is readonly [string, string] => x[1] !== null));
  }
  tidy(markdown: string, more: boolean): string { return solidBold(more ? firmPart(markdown) : markdown); }
  async linkTo(at: OutPlace, ref: string): Promise<string | null> {
    try { return sOf((await this.call("chat.getPermalink", { channel: at.channel, message_ts: ref }, { json: false })).permalink); }
    catch (e) { if (e instanceof MessengerError) return null; throw e; }   // 링크가 없어도 물음은 보낸다
  }
  async readable(text: string): Promise<string> { return fromSlackText(text, { botUserId: this.o.bot.user_id, names: await this.namesIn([text]) }); }

  async past(at: OutPlace, before: string, limit: number): Promise<PastLine[]> {
    if (!at.thread) return [];
    const got: Array<Record<string, unknown>> = [];
    let cursor = "";
    for (let page = 0; page < 5; page++) {
      let b: Record<string, unknown>;
      try { b = await this.call("conversations.replies", { channel: at.channel, ts: at.thread, latest: before, inclusive: false, limit: 200, ...(cursor ? { cursor } : {}) }, { json: false }); }
      catch (e) { if (got.length) break; throw e; }   // 앞쪽이라도 읽었으면 그것으로 한다
      got.push(...(Array.isArray(b.messages) ? b.messages : []).map(objOf));
      cursor = sOf(objOf(b.response_metadata).next_cursor) ?? "";
      if (!cursor || b.has_more === false) break;
    }
    const seen = new Set<string>();
    const rows = got.filter((m) => { const ts = sOf(m.ts); return ts !== null && Number(ts) < Number(before) && !seen.has(ts) && (seen.add(ts), true); }).sort((a, b) => Number(a.ts) - Number(b.ts));
    const kept = rows.length > limit ? [rows[0]!, ...rows.slice(-(limit - 1))] : rows;
    const names = await this.namesIn(kept.map((m) => sOf(m.text) ?? ""));
    return kept.map((m) => ({
      externalId: sOf(m.bot_id) ? null : sOf(m.user), botId: sOf(m.bot_id),
      mine: !!(this.o.bot.bot_id && m.bot_id === this.o.bot.bot_id) || !!(this.o.bot.user_id && m.user === this.o.bot.user_id),
      text: fromSlackText(sOf(m.text) ?? "", { botUserId: null, names }), at: new Date(Number(m.ts) * 1000).toISOString(),
    }));
  }

  async person(externalId: string): Promise<PersonFacts> {
    const k = `${this.o.install}|${externalId}`, hit = people.get(k, this.o.now());
    if (hit) return hit;
    const u = objOf((await this.call("users.info", { user: externalId }, { json: false })).user);
    const p = objOf(u.profile);
    const email = sOf(p.email);
    const us = this.o.bot.team_id;
    const facts: PersonFacts = {
      name: sOf(p.display_name) ?? sOf(p.real_name) ?? sOf(u.real_name) ?? sOf(u.name),
      email: email?.includes("@") ? email.trim().toLowerCase() : null, emailConfirmed: u.is_email_confirmed !== false,
      active: u.deleted !== true, bot: u.is_bot === true || u.is_app_user === true,
      outside: slackOutsider(u, us),
    };
    people.set(k, facts, this.o.now());
    return facts;
  }
  async byEmail(email: string): Promise<string | null> {
    try { const u = objOf((await this.call("users.lookupByEmail", { email }, { json: false })).user); return u.deleted === true || u.is_bot === true ? null : sOf(u.id); }
    catch (e) { if (e instanceof MessengerError && e.kind === "refused") return null; throw e; }
  }
  addressKind(address: string): "person" | "place" | null { return /^[UW][A-Z0-9]{2,30}$/.test(address) ? "person" : /^[CG][A-Z0-9]{2,30}$/.test(address) ? "place" : null; }

  /** 자리에 있는 사람을 모두 훑지 않는다 — 다섯 쪽(5천 명) 안에서 못 찾으면 없는 것으로 친다(그 분께 따로 가는 편이 못 보는 것보다 낫다). */
  async anyoneIn(channel: string, externalIds: readonly string[]): Promise<boolean> {
    const want = new Set(externalIds);
    try {
      for (let cursor = "", page = 0; page < 5; page++) {
        const r = await this.call("conversations.members", { channel, limit: 1000, ...(cursor ? { cursor } : {}) }, { json: false });
        if (Array.isArray(r.members) && r.members.some((x) => want.has(String(x)))) return true;
        cursor = String(objOf(r.response_metadata).next_cursor ?? "");
        if (!cursor) return false;
      }
    } catch (e) {
      //  잠깐 막힌 것을 «없다» 로 정하지 않는다 — 실행 코어가 그 사건을 다시 준다. 권한이 없어 볼 수 없는 것이면 없는 것으로 친다.
      if (e instanceof MessengerError && (e.kind === "retry" || e.kind === "unknown")) throw e;
    }
    return false;
  }
  async placeOf(channel: string): Promise<{ scope: "person" | "group" | "channel"; external: boolean }> {
    const k = `${this.o.install}|${channel}`, hit = places.get(k, this.o.now());
    if (hit) return hit;
    let c: Record<string, unknown>;
    try { c = objOf((await this.call("conversations.info", { channel }, { json: false })).channel); }
    catch { return { scope: channel.startsWith("D") ? "person" : "group", external: !channel.startsWith("D") }; }   // 모르면 닫힌 쪽 — 기억하지 않는다
    const out = {
      scope: c.is_im === true ? "person" as const : c.is_mpim === true || c.is_private === true || c.is_group === true ? "group" as const : "channel" as const,
      external: c.is_ext_shared === true || c.is_pending_ext_shared === true || (c.is_shared === true && c.is_org_shared !== true),
    };
    places.set(k, out, this.o.now());
    return out;
  }
}
