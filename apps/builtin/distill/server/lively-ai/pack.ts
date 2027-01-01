// 배치에 실을 것을 모은다(#6128) — 자료, 같은 대화의 앞글, 그 대화에서 이미 나온 지식, 업무와 워크스페이스의 설명.
//  한 배치의 자료는 볼 수 있는 사람이 같다(oneAudienceGroup). 앞글과 지식도 그 사람들이 모두 볼 수 있는 것만 싣는다.
//   읽은 내용이 새 글에 섞여 나가므로, 맡긴 사람이 볼 수 있다는 것만으로는 싣지 않는다.
import { createHash } from "node:crypto";
import { AUD_KEY_SQL, derivedEnforced, ENTRY_GENERATED, getWritingFormat, itemsPool, knowledgeForAllWhoSee, listCategories, namedSources, orgTimezone } from "../core.js";
import { audienceGroupKey, describeScope, isAutoDisabledLane, listDistillers, oneAudienceGroup, orgWritingBlock, sectionOverride, threadChannelSql, threadIdSql, type DistillerRow } from "../distill/distiller.js";
import { looksLikeHtml, pageText } from "../distill/lean/html-text.js";
import { LIMITS, type BatchOut, type DutyOut, type KnownOut, type SourceOut, type WorkspaceOut } from "./contract.js";

export interface Row {
  id: number; kind: string; title: string | null; external_system: string | null; parent_external_id: string | null; fields: Record<string, unknown> | null;
  at: Date; visibility: string; aud_key: string | null; ch: string; tid: string; body: string;
  /** 본문이 웹 문서에서 뽑은 글이다. */
  fromHtml?: boolean;
  /** 이 슬랙 파일을 올린 글(withPosts). */
  post?: { id: number; at: Date };
}
/** 앞글로 싣는 것 — 대화의 첫 글과 바로 앞 다섯 개. 읽기만 하므로 길면 자른다. */
const BEFORE = 5, CONTEXT_CHARS = 8_000, KNOWN_MAX = 100;

const SEL = (chars: number): string => `s.id, s.kind, s.title, s.external_system, s.parent_external_id, s.fields, COALESCE(s.occurred_at, s.updated_at) AS at, s.visibility,
  ${AUD_KEY_SQL} AS aud_key, ${threadChannelSql("s")} AS ch, ${threadIdSql("s")} AS tid, left(COALESCE(s.body_md, ''), ${chars + 1}) AS body`;

/**
 * 웹 문서는 글만 뽑는다(#6131). 원문 그대로 자르면 앞을 채운 글꼴과 꾸밈 코드만 남고 글은 빠진다 — 1MB 문서 다섯 개가 그래서 모두 버려졌다.
 *  읽은 양(크레딧)도 본문 길이로 세므로, 뽑지 않으면 고객이 읽지도 못한 코드 값을 낸다.
 */
async function textOf(r: Row, chars: number): Promise<Row> {
  if (!looksLikeHtml(r.title, r.body)) return r;
  const html = r.body.length > chars ? String((await itemsPool.query(`SELECT body_md FROM source WHERE id = $1`, [r.id])).rows[0]?.body_md ?? "") : r.body;
  const text = pageText(html);
  return text === null ? r : { ...r, body: text.slice(0, chars + 1), fromHtml: true };
}

/** 준 차례대로 읽는다. 그 사이 지워진 자료는 빠진다. 본문은 상한보다 한 글자 더 읽어 잘렸는지 안다. */
export async function readSources(ids: readonly number[], chars: number = LIMITS.sourceChars): Promise<Row[]> {
  if (!ids.length) return [];
  const { rows } = await itemsPool.query(
    `SELECT ${SEL(chars)} FROM unnest($1::int[]) WITH ORDINALITY AS o(id, n) JOIN source s ON s.id = o.id WHERE s.lifecycle = 'active' ORDER BY o.n`, [ids]);
  const out: Row[] = []; for (const r of rows as Row[]) out.push(await textOf({ ...r, id: Number(r.id) }, chars));   // 큰 웹 문서를 한꺼번에 메모리에 올리지 않게 하나씩
  return out;
}

/** 이 자료들을 볼 수 있는 사람의 묶음. 자료마다 다르면 null. */
export function audienceOf(rows: readonly Row[]): string | null {
  const keys = new Set(rows.map((r) => audienceGroupKey({ ...r })));
  return keys.size === 1 ? [...keys][0] : null;
}
/** 첫 자료와 볼 수 있는 사람이 같은 것만. */
export const sameAudience = (rows: readonly Row[]): Row[] => oneAudienceGroup(rows as unknown as Record<string, unknown>[]) as unknown as Row[];

const keyOf = (r: { ch: string; tid: string }): string => `${r.ch}\u0000${r.tid}`;
/** 대화 열쇠에는 주소나 메일함 번호가 들어 있어 그대로 내보내지 않는다. */
const threadName = (key: string): string => "t-" + createHash("sha256").update(key).digest("hex").slice(0, 12);

/**
 * 상한 안에서 앞에서부터 담는다. 대화는 통째로 담고, 첫 대화가 상한보다 길면 앞부분만 담는다(나머지는 다음 배치가 이어 읽는다).
 *  다 담지 못하는 대화를 만나면 거기서 멈춘다. 뒤의 짧은 대화부터 담으면 긴 대화가 계속 밀린다.
 */
export function fit<T extends { ch: string; tid: string; at: Date; body: string }>(rows: readonly T[], max: { sources: number; chars: number } = LIMITS): T[] {
  const threads = new Map<string, T[]>();
  for (const r of rows) threads.set(keyOf(r), [...(threads.get(keyOf(r)) ?? []), r]);
  const out: T[] = []; let chars = 0;
  for (const thread of threads.values()) {
    thread.sort((a, b) => a.at.getTime() - b.at.getTime());
    const first = !out.length;
    if (!first && (out.length + thread.length > max.sources || chars + thread.reduce((n, r) => n + r.body.length, 0) > max.chars)) break;
    for (const r of thread) {
      if (out.length && (out.length >= max.sources || chars + r.body.length > max.chars)) return out;
      out.push(r); chars += r.body.length;
    }
  }
  return out;
}

const s = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const META = ["kind", "number", "state", "state_type", "project", "milestone", "labels", "priority", "assignee", "path"];
/** 판단에 쓰는 짧은 값만 골라 싣는다. fields 를 통째로 보내지 않는다. */
function metaOf(r: Row): Record<string, string> {
  const f = r.fields ?? {}, out: Record<string, string> = {};
  for (const k of META) { const v = Array.isArray(f[k]) ? (f[k] as unknown[]).map(s).filter(Boolean).join(", ") : s(f[k]); if (v) out[k] = v.slice(0, 200); }
  if (s(r.parent_external_id)) out.parent = s(r.parent_external_id).slice(0, 200);
  return out;
}
/** 원본 파일의 이름, 종류, 크기. 사진은 보낼 때의 모양으로 적는다 — HEIC 와 큰 사진은 JPEG 로 줄여 보낸다(core readSourceFile). */
function fileOut(name: string, mime: string, bytes: number): SourceOut["file"] {
  const kind = mime.toLowerCase(), heic = /^image\/hei[cf]$/.test(kind), big = /^image\/(png|jpe?g)$/.test(kind) && bytes > LIMITS.image;
  return heic || big ? { name, mime: "image/jpeg", bytes: Math.min(bytes, LIMITS.image) } : { name, mime: kind, bytes };
}
const STUB = /^\[BINARY\] filename=(.*?) mime=(\S+)(?: size=(\d+))? url=\S+[^\n]*/;

/**
 * 그 시간대의 시각을 시간대 차이와 함께 적는다(ISO). 우리 서버는 앞부분을 그대로 모델에게 보여 준다.
 *  세계 표준시로 보내면, 한국에서 아침 9시 전에 온 글의 날짜가 하루 앞으로 적힌다.
 */
export function localTime(at: Date, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "longOffset" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${p.timeZoneName.slice(3) || "+00:00"}`;
}

function sourceOut(r: Row, o: { context: boolean; chars: number; timeZone: string }): SourceOut {
  const f = r.fields ?? {}, stub = STUB.exec(r.body), body = stub ? "[BINARY]" : r.body.slice(0, o.chars);
  return {
    id: r.id, kind: r.kind, system: r.external_system, title: r.title, at: localTime(r.at, o.timeZone), by: s(f.author_name) || null, channel: s(f.container_name) || (r.post && r.ch) || null,
    thread: threadName(keyOf(r)), marks: [...(f.entry === ENTRY_GENERATED ? ["ai_made"] : []), ...(f.root === "personal" ? ["personal"] : []), ...(r.fromHtml ? ["html_text"] : [])], meta: metaOf(r),
    locked: r.visibility === "members", context: o.context, body, cut: !stub && r.body.length > o.chars,
    file: stub ? fileOut(stub[1], stub[2], Number(stub[3] ?? 0)) : null,
  };
}

interface Mate { id: number; ch: string; tid: string; at: Date; visibility: string; aud_key: string | null }
/** 같은 대화의 다른 자료. 혼자인 자료(파일, 문서)의 대화 열쇠는 src: 로 시작한다. */
async function matesOf(rows: readonly Row[]): Promise<Mate[]> {
  const threads = [...new Map(rows.filter((r) => !r.tid.startsWith("src:")).map((r) => [keyOf(r), r])).values()];
  if (!threads.length) return [];
  //  채널로 먼저 좁힌다 — 대화 열쇠는 색인이 없는 식이다. 메일은 받은편지함과 보낸편지함이 한 대화라 채널로 좁히지 못한다.
  const { rows: found } = await itemsPool.query(
    `SELECT s.id, t.ch, t.tid, COALESCE(s.occurred_at, s.updated_at) AS at, s.visibility, ${AUD_KEY_SQL} AS aud_key
       FROM source s JOIN unnest($1::text[], $2::text[]) AS t(ch, tid) ON ${threadChannelSql("s")} = t.ch AND ${threadIdSql("s")} = t.tid
      WHERE s.lifecycle = 'active' AND s.id <> ALL($3::int[]) AND s.external_system = ANY($4::text[])
        AND (s.external_system IN ('gmail', 'outlook') OR s.fields->>'container_name' = ANY($1::text[]) OR s.fields->>'container_name' IS NULL)`,
    [threads.map((r) => r.ch), threads.map((r) => r.tid), rows.map((r) => r.id), [...new Set(threads.map((r) => r.external_system).filter(Boolean))]]);
  return (found as Mate[]).map((m) => ({ ...m, id: Number(m.id) }));
}

/**
 * 파일마다 그 번호가 적힌 글 — 좌표의 범위(lo 이상 hi 미만)만 읽는다.
 *  LATERAL 과 OFFSET 0 을 빼면 파일이 적을 때 계획이 뒤집혀, 파일 하나에 그 워크스페이스의 슬랙 글을 모두 읽는다(시험 B2-5).
 */
export const postsSql = (): string => `SELECT w.file, s.id, COALESCE(s.parent_external_id, s.external_id) AS parent, s.occurred_at AS at, ${threadChannelSql("s")} AS ch, ${threadIdSql("s")} AS tid, s.visibility, ${AUD_KEY_SQL} AS aud_key
       FROM unnest($1::int[], $2::text[], $3::text[], $4::text[]) AS w(file, no, lo, hi) JOIN source f ON f.id = w.file
      CROSS JOIN LATERAL (SELECT p.* FROM source p WHERE p.external_system = 'slack' AND p.external_instance = f.external_instance AND p.external_id >= w.lo AND p.external_id < w.hi
        AND p.lifecycle = 'active' AND p.raw->'files' @> jsonb_build_array(jsonb_build_object('id', w.no)) OFFSET 0) s
      ORDER BY s.occurred_at, s.id`;
/**
 * 슬랙 파일을 그 파일을 올린 글의 대화에 넣는다(#6131). 둘은 자료 둘로 따로 들어온다 — 파일만 읽으면 왜 올렸는지 몰라, 화면을 고쳐 달라며 올린 그림이 그 화면에 떠 있던 문서의 지식에 붙었다.
 *  파일 번호는 글의 원본(raw.files)에만 있다. 글의 좌표가 «채널:시각» 이라, 파일을 받은 때부터 하루 안의 글만 색인으로 찾는다(1분 앞은 두 시각의 어긋남).
 *  파일을 보는 사람이 모두 볼 수 있는 글만 잇는다. 업무가 빼 둔 채널의 글도 잇지 않는다 — 파일에는 채널 이름이 없어 그 말이 파일에는 듣지 않는다.
 */
async function withPosts(d: DistillerRow | null, rows: readonly Row[]): Promise<readonly Row[]> {
  const want = rows.flatMap((r) => {
    const no = r.external_system === "slack" ? s(r.fields?.file_id) : "", at = Math.floor(r.at.getTime() / 1000), channels = r.fields?.channels;
    return no && Array.isArray(channels) ? channels.map(s).filter(Boolean).map((c) => [r.id, no, `${c}:${at - 60}`, `${c}:${at + 86_401}`] as const) : [];
  });
  if (!want.length) return rows;
  const { rows: found } = await itemsPool.query(
    postsSql(), [0, 1, 2, 3].map((i) => want.map((w) => w[i])));
  const off = new Set((d ? [d] : (await listDistillers()).filter((x) => x.enabled || isAutoDisabledLane(x))).flatMap((x) => x.exclude_channels ?? []));
  const posts = (found as Array<Mate & { file: number; parent: string }>).filter((x) => !off.has(x.ch));
  return rows.map((r) => {
    const p = posts.find((x) => Number(x.file) === r.id && (x.visibility !== "members" || audienceGroupKey({ ...x }) === audienceGroupKey({ ...r })));
    return p ? { ...r, ch: p.ch, tid: p.tid, parent_external_id: p.parent, post: { id: Number(p.id), at: p.at } } : r;
  });
}

/** 이 자료들과 같은 대화의 앞글, 그리고 거기서 이미 나온 지식. */
async function around(rows: readonly Row[], hide: ReadonlySet<string>, timeZone: string): Promise<{ context: SourceOut[]; known: KnownOut[] }> {
  const mates = await matesOf(rows), group = audienceGroupKey({ ...rows[0] });
  const starts = new Map<string, number>();
  for (const r of rows) starts.set(keyOf(r), Math.min(starts.get(keyOf(r)) ?? Infinity, (r.post?.at ?? r.at).getTime()));
  const posts = new Set(rows.map((r) => r.post?.id));   // 파일을 올린 글은 늘 고르고, 자리가 모자라면 먼저 싣는다
  let room = LIMITS.sources - rows.length, chars = LIMITS.chars - rows.reduce((n, r) => n + Math.min(r.body.length, LIMITS.sourceChars), 0);
  const picked: number[] = [];
  for (const [key, start] of starts) {
    const able = mates.filter((m) => keyOf(m) === key && (m.visibility !== "members" || audienceGroupKey({ ...m }) === group)).sort((a, b) => a.at.getTime() - b.at.getTime());
    const before = able.filter((m) => m.at.getTime() <= start), keep = new Set([...before.slice(0, 1), ...before.slice(-BEFORE)]);
    picked.push(...able.filter((m) => keep.has(m) || posts.has(m.id)).map((m) => m.id));
  }
  const context: SourceOut[] = [], first = [...picked.filter((id) => posts.has(id)), ...picked.filter((id) => !posts.has(id))];
  for (const r of await readSources(first.slice(0, Math.max(0, room)), CONTEXT_CHARS)) {
    const out = sourceOut(r, { context: true, chars: CONTEXT_CHARS, timeZone });
    if (room < 1 || (out.body.length > chars && !posts.has(r.id))) break;
    if (out.body.length > chars) continue;   // 올린 글 하나가 길다고 앞글까지 빼지 않는다
    context.push(out); room--; chars -= out.body.length;
  }
  context.sort((a, b) => picked.indexOf(a.id) - picked.indexOf(b.id));
  const threadOf = new Map([...rows, ...mates].map((r) => [r.id, keyOf(r)]));
  const { rows: from } = await itemsPool.query(
    `SELECT ks.name, k.title, ks.source_id FROM knowledge_source ks JOIN knowledge k ON k.name = ks.name
      WHERE ks.source_id = ANY($1::int[]) AND ks.relation = 'derived_from' AND k.lifecycle IN ('active', 'pending') AND k.injection <> 'always' AND k.is_folder IS NOT TRUE
      ORDER BY k.updated_at DESC, ks.name, ks.source_id`, [[...threadOf.keys()]]);
  const links = (from as Array<{ name: string; title: string | null; source_id: number }>).filter((l) => !hide.has(l.name));
  const seen = await knowledgeForAllWhoSee([...new Set(links.map((l) => l.name))], rows.map((r) => r.id));
  const known = new Map<string, KnownOut>();
  for (const l of links) { const thread = threadName(threadOf.get(Number(l.source_id))!); if (seen.has(l.name)) known.set(`${l.name} ${thread}`, { name: l.name, title: l.title, thread }); }
  return { context, known: [...known.values()].slice(0, KNOWN_MAX) };
}

/** 이 자료들에서 이미 나온 지식 — 시험에서 감춘다. 안 그러면 지난번에 만든 지식을 찾아 «이미 있다» 고만 답한다. */
export async function madeFrom(ids: readonly number[]): Promise<Set<string>> {
  const { rows } = await itemsPool.query(`SELECT DISTINCT name FROM knowledge_source WHERE source_id = ANY($1::int[]) AND relation = 'derived_from'`, [ids]);
  return new Set((rows as Array<{ name: string }>).map((r) => r.name));
}

/** d = null 이면 맡은 업무가 없는 자료를 기본 기준으로 돌린다. 사람이 고친 조각(기준, 형식)이 있으면 그 글을 보낸다. */
function dutyOut(d: DistillerRow | null): DutyOut {
  if (!d) return { key: null, label: null, scope: null, criteria: null, format: null, target_category: null, default_type: null, name_prefix: null, by_thread: true };
  return {
    key: d.key, label: d.label, scope: describeScope(d), criteria: sectionOverride(d, "criteria") ?? d.criteria_md, format: sectionOverride(d, "format") ?? d.format_md,
    target_category: d.target_category, default_type: d.default_type, name_prefix: d.name_prefix, by_thread: d.thread_aware !== false,
  };
}

async function workspaceOut(policy: string, review: boolean, timeZone: string): Promise<WorkspaceOut> {
  const [format, locks, categories] = await Promise.all([getWritingFormat(), derivedEnforced(), listCategories(undefined, { light: true })]);
  return {
    today: new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date()), policy, review, writing: orgWritingBlock(format), locks,
    categories: categories.filter((c) => c.state === "active").map((c) => ({ key: String(c.key), name: s(c.name) || null, covers: (s(c.should) || s(c.description)).slice(0, 1_200) || null })),
  };
}

/** 우리 서버에 보낼 것 한 벌. given = 이번에 다룰 자료 · hide = 시험에서 감출 지식(이 자료에서 이미 나온 것). */
export async function pack(d: DistillerRow | null, given: readonly Row[], hide: ReadonlySet<string> = new Set()): Promise<Omit<BatchOut, "run" | "purpose">> {
  const { buildDistillPolicySummary, reviewOn } = await import("../jobs/distill.js");
  const rows = await withPosts(d, given), timeZone = await orgTimezone(), { context, known } = await around(rows, hide, timeZone);
  // meta.parent 는 대화의 첫 글이다. 파일을 직접 올린 글은 이번 요청에 실린 경우에만 따로 가리킨다.
  const sent = new Set([...context, ...rows].map((s) => s.id));
  const sources = [...context, ...rows.map((r) => {
    const out = sourceOut(r, { context: false, chars: LIMITS.sourceChars, timeZone });
    if (r.post && sent.has(r.post.id)) out.meta.slack_post = String(r.post.id);
    return out;
  })];
  return { duty: dutyOut(d), workspace: await workspaceOut(await buildDistillPolicySummary(), await reviewOn(), timeZone), known, sources: await namedSources(sources, "body") };
}
