// 서술 형식 위반을 사람 없이 푸는 저장 경로 배선 — 기준 날짜 조회(감사 기록).
//
// 판정은 순수 함수(v6/writing-resolve.ts)에 있고, 여기는 DB 조회만 맡는다.
import { createHash } from "node:crypto";
import { boundTenantId, itemsPool } from "../../db/client.js";
import { orgTimezone } from "../../org/timezone.js";
import { ANCHOR_LOOKUP_MAX, timeAnchors, timeReferenceLines, type TimeAnchor } from "../../v6/writing-resolve.js";

/**
 * 줄마다 본문에 처음 들어간 판의 저장 시각 — 판마다 본문 전문이 남는 감사 기록(insert·update)에서 한 번의 조회로 찾는다.
 *  줄은 글자·숫자만 남긴 꼴(lineKey)로 줄 머리부터 끝까지 맞아야 잡는다. 긴 줄의 일부만 같은 다른 줄로 이른 날이 나오지 않게
 *  하고, 굵게·기호·띄어쓰기만 고친 형식 정리 저장을 «그 줄이 처음 생긴 판» 으로 잡지 않게 한다 — 잡으면 형식만 고친 날이
 *  기준 날짜가 되고, 다음 형식 정리가 그 날짜를 사실 변경 없이 적게 된다.
 */
export async function firstSeenInAudit(name: string, lines: string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  const byKey = new Map<string, string[]>();
  for (const l of lines) {
    const k = lineKey(l);
    if (k) byKey.set(k, [...(byKey.get(k) ?? []), l]);
  }
  if (!byKey.size) return out;
  const hashed = new Map([...byKey.keys()].map((k) => [createHash("md5").update(k).digest("hex"), k]));
  const found = await firstSeenByKey(name, [...hashed.keys()]);
  for (const [h, at] of found) for (const l of byKey.get(hashed.get(h)!) ?? []) out.set(l, at);
  return out;
}

/**
 * 이 지식의 감사 판(insert·update) 중 id 가 afterId 보다 큰 판들에 든 줄 키(md5)마다 가장 이른 저장 시각. 키를 해시로 받는 것은
 *  색인이 줄 전문을 메모리에 들지 않게 하려는 것이다. upto 는 다음 조회가 이어 읽을 자리다 — 저장된 지 1분이 지난 판까지만 올린다.
 *  id 는 INSERT 때 매기고 커밋은 그 뒤라, 막 들어온 판보다 작은 id 가 늦게 커밋될 수 있기 때문이다. 1분 안의 판은 다음 조회가 다시
 *  읽고, min 이라 두 번 합쳐도 답이 같다. upto 를 줄 조회보다 먼저 읽는다 — 뒤에 읽으면 두 조회 사이에 커밋된 판이 upto 에는
 *  들고 줄 조회에는 빠져, 다음 이어 읽기도 그 판을 건너뛴다.
 *  reset 은 afterId 뒤에 지우기·파기 행(RESET_OPS)이 있다는 뜻이다. 그 행도 upto 에 들어, 1분이 지나 upto 가 그 행을 넘으면 다시 서지 않는다.
 */
const scanAuditLines = async (name: string, afterId: string | null): Promise<AuditLineScan> => {
  const params = [name, ["insert", "update"], afterId ?? "0", LINE_KEY_DROP];
  const u = await itemsPool.query<{ upto: string | null; reset: boolean | null }>(
    `SELECT max(id) FILTER (WHERE at < now() - interval '1 minute')::text AS upto, bool_or(op = ANY($4::text[])) AS reset
       FROM org_content_audit
      WHERE entity='knowledge' AND entity_key=$1 AND op = ANY($2::text[] || $4::text[]) AND id > $3::bigint`,
    [...params.slice(0, 3), RESET_OPS]);
  const r = await itemsPool.query<{ k: string; at: Date }>(
    `SELECT md5(convert_to(l.k, 'UTF8')) AS k, min(a.at) AS at
         FROM org_content_audit a,
              regexp_split_to_table(regexp_replace(coalesce(a.after->>'body_md', ''), $4, '', 'g'), E'\n') AS l(k)
        WHERE a.entity='knowledge' AND a.entity_key=$1 AND a.op = ANY($2::text[]) AND a.id > $3::bigint AND l.k <> ''
        GROUP BY l.k`, params);
  return { lines: new Map(r.rows.map((row) => [row.k, row.at])), upto: u.rows[0]?.upto ?? null, reset: u.rows[0]?.reset === true };
};

/**
 * 이미 읽은 판의 본문을 비울 수 있는 일 — 파기는 지운 지식의 감사 본문을 모두 비우고, 휴지통 완전 삭제는 purge 를, 세션 흔적
 *  지우기는 delete 를 남긴다. 이어 읽기는 비워진 판을 다시 읽지 않으므로, 그대로 두면 같은 이름으로 다시 만든 지식이 파기된 옛 판의
 *  날을 받는다(종전 쿼리는 비워진 판을 보지 못한다).
 */
const RESET_OPS = ["delete", "purge"];

export interface AuditLineScan {
  lines: Map<string, Date>;
  /** 이번에 다 읽었다고 볼 수 있는 마지막 감사 id. 새로 굳은 판이 없으면 null. */
  upto: string | null;
  /** afterId 뒤에 지우기·파기 행이 있다 — 이어 붙이지 말고 처음부터 다시 만든다(처음부터 읽는 조회에서는 쓰지 않는다). */
  reset?: boolean;
}

export interface FirstSeenIndexDeps {
  scan: (name: string, afterId: string | null) => Promise<AuditLineScan>;
  tenant: () => string | null;
  now: () => number;
}

/** 한 프로세스가 색인을 들고 있는 지식 수·전체 줄 키 수, 색인을 처음부터 다시 만드는 주기. */
export const FIRST_SEEN_INDEX_DOCS = 100;
export const FIRST_SEEN_INDEX_KEYS = 300_000;
export const FIRST_SEEN_INDEX_REBUILD_MS = 6 * 60 * 60_000;

/**
 * 지식마다 «줄 키 → 처음 들어간 판의 시각» 색인을 들고, 부를 때마다 지난번 뒤에 쌓인 판만 읽어 늘린다. 감사 조회는 판마다 본문
 *  전문을 풀어 비용이 판 수에 비례하므로, 읽기·저장마다 전판을 다시 훑으면 판이 많은 지식을 다루는 세션이 매번 그만큼 기다리고
 *  DB 커넥션을 붙잡는다. 이어 읽기가 맞는 근거는 감사 기록이 쌓이기만 한다는 점이다 — 행을 지우거나 시각을 고치는 경로가 없어
 *  이미 읽은 판의 min(at) 은 그대로다. 예외는 파기가 본문을 비우는 경우(org_content_audit 를 UPDATE 하는 곳,
 *  trash-store.purgeDeleted 머리말)라, 이어 읽기가 지우기·파기 행을 보면(reset) 처음부터 다시 만들고, 그와 별도로
 *  FIRST_SEEN_INDEX_REBUILD_MS 마다도 처음부터 다시 만든다. UPDATE 경로를 늘려 이미 읽은 판의 시각이나 본문이 바뀌게 되면
 *  이 색인이 그만큼 틀린다.
 *  같은 지식을 동시에 부르면 진행 중인 조회 하나를 함께 기다린다. 키는 테넌트와 지식 이름으로 가른다.
 */
export function createFirstSeenIndex(deps: FirstSeenIndexDeps): (name: string, keys: string[]) => Promise<Map<string, Date>> {
  type Doc = { lines: Map<string, Date>; upto: string | null; builtAt: number };
  const docs = new Map<string, Doc>();
  const inflight = new Map<string, Promise<Doc>>();
  let totalKeys = 0;

  const store = (docKey: string, doc: Doc): void => {
    const old = docs.get(docKey);
    if (old) { totalKeys -= old.lines.size; docs.delete(docKey); }
    //  혼자 상한을 넘는 지식은 담지 않는다 — 이번 답은 그대로 쓰고 다음 호출은 처음부터 다시 읽는다(종전 쿼리와 같은 비용).
    //   담으면 그 지식 크기만큼 상한이 없어진다. 다른 지식도 밀어내지 않는다.
    if (doc.lines.size > FIRST_SEEN_INDEX_KEYS) return;
    docs.set(docKey, doc);
    totalKeys += doc.lines.size;
    while (docs.size > 1 && (docs.size > FIRST_SEEN_INDEX_DOCS || totalKeys > FIRST_SEEN_INDEX_KEYS)) {
      const [k, d] = docs.entries().next().value!;
      docs.delete(k);
      totalKeys -= d.lines.size;
    }
  };

  const refresh = async (docKey: string, name: string): Promise<Doc> => {
    const now = deps.now();
    const prev = docs.get(docKey);
    const rebuild = async (): Promise<Doc> => {
      const s = await deps.scan(name, null);
      const doc = { lines: s.lines, upto: s.upto, builtAt: now };
      store(docKey, doc);
      return doc;
    };
    if (!prev || now - prev.builtAt >= FIRST_SEEN_INDEX_REBUILD_MS) return rebuild();
    const s = await deps.scan(name, prev.upto);
    if (s.reset) return rebuild();
    const before = prev.lines.size;
    for (const [k, at] of s.lines) {
      const had = prev.lines.get(k);
      if (!had || at < had) prev.lines.set(k, at);
    }
    prev.upto = s.upto ?? prev.upto;
    if (docs.get(docKey) === prev) totalKeys += prev.lines.size - before;
    store(docKey, prev);
    return prev;
  };

  return async (name, keys) => {
    const docKey = `${deps.tenant() ?? ""}\u0000${name}`;
    let p = inflight.get(docKey);
    if (!p) {
      p = refresh(docKey, name).finally(() => inflight.delete(docKey));
      inflight.set(docKey, p);
    }
    const doc = await p;
    const out = new Map<string, Date>();
    for (const k of keys) {
      const at = doc.lines.get(k);
      if (at) out.set(k, at);
    }
    return out;
  };
}

const firstSeenByKey = createFirstSeenIndex({ scan: scanAuditLines, tenant: boundTenantId, now: Date.now });

/** 줄 맞춤 키에서 지우는 글자 — 글자·숫자와 줄바꿈만 남긴다(SQL 과 JS 가 같은 식을 쓴다). */
const LINE_KEY_DROP = "[^0-9A-Za-z가-힣\n]";
const LINE_KEY_DROP_RE = new RegExp(LINE_KEY_DROP, "g");
export const lineKey = (line: string): string => line.replace(LINE_KEY_DROP_RE, "");

/** 한 저장 안에서 같은 지식의 줄별 조회 결과를 다시 쓴다(판정이 두 번 돌 때). */
export type AnchorCache = Map<string, Date | null>;

/** 지식 본문의 시점 표현 줄마다 기준 날짜. beforeBody 를 주면 저장(그 본문에 없던 줄은 오늘), 안 주면 읽기. */
export async function knowledgeAnchors(o: {
  name: string | null | undefined; body: string; beforeBody?: string | null;
  updatedAt?: Date | string | null; cache?: AnchorCache;
}): Promise<TimeAnchor[]> {
  const tz = await orgTimezone().catch(() => "UTC");
  const cache = o.cache ?? new Map<string, Date | null>();
  const before = o.beforeBody === undefined ? null : new Set(String(o.beforeBody ?? "").split("\n").map((l) => l.trim()));
  const legacy = timeReferenceLines(o.body).map((x) => x.line).filter((l) => (!before || before.has(l)) && !cache.has(l));
  if (o.name && legacy.length) {
    const found = await firstSeenInAudit(o.name, legacy.slice(0, ANCHOR_LOOKUP_MAX)).catch(() => new Map<string, Date>());
    for (const l of legacy.slice(0, ANCHOR_LOOKUP_MAX)) cache.set(l, found.get(l) ?? null);
  }
  return timeAnchors({
    body: o.body, beforeBody: o.beforeBody, now: new Date(), updatedAt: o.updatedAt, tz,
    firstSeen: o.name ? async (line) => cache.get(line) ?? null : undefined,
  });
}
