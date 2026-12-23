// AI 가 읽을 자료(#5244) — 시각은 워크스페이스 시간대로 적고, 슬랙의 <@U…> 는 이름으로 푼다. 저장된 원문은 바꾸지 않는다.
//  종전엔 둘 다 그대로 넘겨 AI 가 짐작했다: 시간대 표시가 없는 UTC 를 현지 시각으로 읽어 새벽 글의 날짜를 하루 앞으로 적었고, 번호로 불린 사람을 다른 사람으로 적었다.
import { itemsPool, q } from "../db/client.js";
import { logger } from "../log.js";
import { mentionedIds, mentionedNames, nameMentions } from "../messenger/slack/text.js";
import { tenantTtlCache } from "../org/tenant-ttl-cache.js";
import { orgTimezone, zonedStamp } from "../org/timezone.js";

type Row = Record<string, unknown>;

const authors = tenantTtlCache<ReadonlyMap<string, string>>(10 * 60_000, () => new Map());

/** 슬랙 사람 번호 → 이름. 모은 글의 작성자 칸에서 읽는다 — 이름을 바꾼 사람은 마지막 이름이고, 조직에서 나간 사람도 남는다. */
async function readAuthors(): Promise<ReadonlyMap<string, string>> {
  try {
    const rows = await q(itemsPool, `SELECT DISTINCT ON (id) id, name FROM (
        SELECT fields->>'author_external_id' AS id, fields->>'author_name' AS name, max(occurred_at) AS at
          FROM source WHERE external_system = 'slack' AND fields->>'author_external_id' <> '' AND fields->>'author_name' <> '' GROUP BY 1, 2) t
       ORDER BY id, at DESC NULLS LAST`);
    return new Map(rows.map((r) => [String(r.id), String(r.name)]));
  } catch (e) {
    logger.warn({ err: (e as Error)?.message }, "[source-reading] 슬랙 이름 조회 실패 — 이번 자료의 멘션은 이름 모름으로 나갈 수 있다");
    throw e;   // 캐시가 마지막 값이나 빈 이름표로 이어 간다
  }
}

const isSlack = (r: Row): boolean => r.kind === "slack";
const withLocal = (r: Row, tz: string): Row => ({ ...r, occurred_at_local: zonedStamp(r.occurred_at, tz) || null });

/** 이 자료들이 부른 사람의 이름. 모르는 사람은 null 이다. */
async function namesIn(rows: readonly Row[], body = "body_md"): Promise<Record<string, string | null>> {
  const text = rows.filter(isSlack).map((r) => `${r.title ?? ""}\n${r[body] ?? ""}`).join("\n");
  return mentionedIds(text).length ? mentionedNames(text, await authors.get(readAuthors)) : {};
}

/** 슬랙 글의 제목과 본문에서 부른 사람을 이름으로 바꾼다. body 는 본문이 든 칸이다. */
export async function namedSources<T extends object>(sources: readonly T[], body = "body_md"): Promise<T[]> {
  const rows = sources as readonly Row[], names = await namesIn(rows, body);
  const named = (v: unknown): unknown => (typeof v === "string" ? nameMentions(v, names) : v);
  return rows.map((r) => (isSlack(r) ? { ...r, title: named(r.title), [body]: named(r[body]) } : r)) as T[];
}

/** 증류 지시문에 실을 자료 — 멘션을 이름으로 바꾸고 when(머리줄에 적을 시각)을 더한다. 일어난 시각이 없으면 고친 시각이다. */
export async function readableSources(rows: Row[]): Promise<Row[]> {
  const tz = await orgTimezone();
  return (await namedSources(rows)).map((r) => ({ ...r, when: zonedStamp(r.occurred_at ?? r.updated_at, tz) }));
}

/** 자료 목록에 현지 시각을 더한다. */
export async function withLocalTime(rows: Row[]): Promise<Row[]> {
  const tz = await orgTimezone();
  return rows.map((r) => withLocal(r, tz));
}

/** 자료 한 건(getSource)에 현지 시각과, 글이 부른 사람의 이름을 더한다. 원래 칸은 그대로 둔다 — 화면도 같은 답을 쓴다. */
export async function withReading(source: Row): Promise<Row> {
  const tz = await orgTimezone(), parent = source.parent as Row | null, replies = source.replies as Row[];
  const mentions = await namesIn([source, ...(parent ? [parent] : []), ...replies]);
  return {
    ...withLocal(source, tz), parent: parent && withLocal(parent, tz), replies: replies.map((r) => withLocal(r, tz)),
    ...(Object.keys(mentions).length ? { mentions } : {}),
  };
}
