// v6 knowledge 링크(#1313 R21 — knowledge-store 에서 분리) — 지식↔지식 엣지(knowledge_link)·본문 [[위키링크]]
//  물질화·지식↔자료 인용(knowledge_source)·그래프뷰 데이터.
//  분리 이유: 엣지 수렴(스윕·재작성)은 CRUD 와 트랜잭션 경계·멱등 규율이 달라 한 파일에 있을 이유가 없었다.
//  공개 표면은 그대로 — knowledge-store.ts 가 이 모듈을 재수출하므로 기존 호출부는 무수정.
//  ⚠ 방향: knowledge-store → 이 모듈(재수출 + upsert 경로의 materializeWikiLinksBestEffort). 되import 금지(순환).
import { dataStores } from "../db/data-stores.js";
import type { PoolClient } from "pg";
import { itemsPool } from "../db/client.js";
import { q, one } from "../db/client.js";
import { type WriteCtx } from "./content-audit.js";
import { extractWikiLinkTargets } from "./wikilink.js";   // #907 본문 [[…]] → 자동 엣지(문법층은 순수 함수로 분리)
import { type Viewer } from "./visibility.js";
import { knowledgeVisWhere, slugify, pickKnowledgeName, auditKnowledge } from "./knowledge-common.js";
import {
  assertCitesAllowed, derivedEnforced, linkDerivedSources, withDerivedTx, type LinkDerivedResult,
} from "./derived-visibility.js";
import { logger } from "../log.js";

// ════════ #290 지식↔지식 링크(knowledge_link) — 빠진 1급 프리미티브. 단방향 1행 저장 + 역방향 쿼리로 백링크(MediaWiki/Obsidian 모델). ════════
//  relation=related(대칭)|refines|contradicts|depends_on. FK 가 양 끝 지식 존재를 보장(없으면 INSERT 거부 → capability 에서 클린 에러).
//  origin(#907): 'user'=사람·에이전트가 명시 · 'wikilink'=본문 [[…]] 파생 · 'connector:<sys>'=커넥터 물질화.
//   UI·해제 가드가 '이 엣지를 여기서 떼도 되나'를 판단해야 해서 조회에 싣는다(파생 엣지는 본문이 SoT다).
export interface KnowledgeLinkRow { name: string; relation: string; title: string | null; origin: string }
//  origin 'manager:<key>' = 관리기 판정이 만든 링크(지식 간 모순). 사람이 해제하면 지우지 않고 dismissed_at 을 찍는다(아래 unlinkKnowledge).
export const MANAGER_LINK_ORIGIN_PREFIX = "manager:";
export async function linkKnowledge(fromName: string, toName: string, relation = "related", ctx?: WriteCtx): Promise<void> {
  if (fromName === toName) throw new Error("자기 자신과 링크할 수 없습니다");
  await dataStores.brain(itemsPool).query(
    `INSERT INTO knowledge_link(from_name, to_name, relation, origin, created_at, updated_at)
     VALUES($1,$2,$3,'user',now(),now())
     ON CONFLICT (tenant_id, from_name, to_name, relation) DO UPDATE SET updated_at=now(), origin='user', dismissed_at=NULL`,
    //  커넥터 물질화 행과 충돌 시 origin 을 user 로 승격 — 다음 싱크의 재작성 DELETE 에서 보호(#551).
    //  해제(dismissed)된 관리기 링크를 사람이 다시 걸면 되살린다 — 사람의 새 판단이 옛 «확인함» 보다 최신이다.
    [fromName, toName, relation]);
  await auditKnowledge(fromName, "link_knowledge", null, { to_name: toName, relation }, ctx);
}
export async function unlinkKnowledge(fromName: string, toName: string, relation: string, ctx?: WriteCtx): Promise<void> {
  // #907 본문 파생 엣지는 여기서 못 뗀다 — 본문이 SoT라 지워봐야 다음 저장·스윕이 되살린다(“지웠는데 살아나”).
  //  진짜 해제 방법(본문에서 [[…]] 제거)을 알려주는 게 조용히 되살아나는 것보다 정직하다. 사람·에이전트 공통 가드.
  //  ⚠ 문구의 '허용' 은 load-bearing — rest-util wrap() 이 이 토큰으로 400 을 매핑한다(없으면 500 +
  //   메시지가 'internal_error' 로 치환돼 이 안내가 통째로 사라진다). assertTreeParent·moveKnowledge 와 같은 idiom.
  const auto = await one(itemsPool,
    `SELECT 1 AS x FROM knowledge_link WHERE from_name=$1 AND to_name=$2 AND relation=$3 AND origin='wikilink'`,
    [fromName, toName, relation]);
  if (auto) {
    throw new Error(
      `'${fromName}' 본문의 [[${toName}]] 에서 자동 생성된 연결이라 여기서 해제가 허용되지 않습니다 — 본문에서 [[${toName}]] 를 지우면 연결도 사라집니다(관계를 바꾸려면 knowledge_link 로 명시하세요).`);
  }
  //  관리기 링크는 지우지 않고 해제 시각만 찍는다 — 지우면 관리기가 같은 쌍을 다음 주기에 또 링크한다.
  //   contradicts 는 방향을 서버가 정하고 경고에도 방향이 없으므로, 관리기 링크는 두 방향 다 찾는다(반대로 해제해 0건으로 끝나지 않게).
  //   감사는 같은 트랜잭션이라 «해제됐는데 기록이 없다» 가 생기지 않는다. 되돌리기(link_knowledge 재호출)는 그 방향의 user 링크로 되살린다.
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    const dismissed = await dataStores.brain(client).query(
      `UPDATE knowledge_link SET dismissed_at=COALESCE(dismissed_at, now())
        WHERE relation=$3 AND origin LIKE '${MANAGER_LINK_ORIGIN_PREFIX}%'
          AND ((from_name=$1 AND to_name=$2) OR ($3='contradicts' AND from_name=$2 AND to_name=$1))
        RETURNING from_name, to_name`, [fromName, toName, relation]);
    await dataStores.brain(client).query(
      `DELETE FROM knowledge_link WHERE from_name=$1 AND to_name=$2 AND relation=$3 AND origin NOT LIKE '${MANAGER_LINK_ORIGIN_PREFIX}%'`,
      [fromName, toName, relation]);
    await auditKnowledge(fromName, "unlink_knowledge", { to_name: toName, relation }, null, ctx, client);
    for (const r of dismissed.rows as Array<{ from_name: string; to_name: string }>) {
      if (r.from_name !== fromName) await auditKnowledge(r.from_name, "unlink_knowledge", { to_name: r.to_name, relation }, null, ctx, client);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** 관리기 모순 판정 → contradicts 링크(origin 'manager:<key>'). 호출자의 트랜잭션(client) 안에서 돈다 — 발견 저장과 한 묶음이어야
 *  «반려와 동시에 들어온 재보고» 가 반려된 쌍의 링크를 되살리지 않는다(발견 행 잠금이 둘을 줄 세운다).
 *  a·b 는 호출자가 least/greatest 로 맞춘 쌍이다. 이미 있으면(해제된 행 포함) 건드리지 않는다 — linkKnowledge 처럼 origin 을
 *  승격하거나 dismissed_at 을 비우면 사람이 «확인함» 으로 내린 링크가 다음 보고에 되살아난다. 반대 방향 링크(사람이 b→a 로 건
 *  모순)가 있으면 만들지 않는다 — 같은 모순이 두 줄로 보인다. 양쪽 지식이 없으면(LLM 이 이름을 잘못 적음) 조용히 건너뛴다. */
export async function linkManagerContradiction(
  client: PoolClient, a: string, b: string, managerKey: string, ctx?: WriteCtx,
): Promise<boolean> {
  if (!a || !b || a === b) return false;
  const origin = MANAGER_LINK_ORIGIN_PREFIX + managerKey;
  const r = await dataStores.brain(client).query(
    `INSERT INTO knowledge_link(from_name, to_name, relation, origin, created_at, updated_at)
     SELECT $1, $2, 'contradicts', $3, now(), now()
      WHERE EXISTS (SELECT 1 FROM knowledge WHERE name=$1) AND EXISTS (SELECT 1 FROM knowledge WHERE name=$2)
        AND NOT EXISTS (SELECT 1 FROM knowledge_link WHERE from_name=$2 AND to_name=$1 AND relation='contradicts')
     ON CONFLICT (tenant_id, from_name, to_name, relation) DO NOTHING`, [a, b, origin]);
  if (!r.rowCount) return false;
  await auditKnowledge(a, "link_knowledge", null, { to_name: b, relation: "contradicts", origin }, ctx, client);
  return true;
}

/** 관리기 모순 발견이 반려되면 그 쌍의 관리기 링크도 해제한다(호출자 트랜잭션 안). 사람이 건 링크(origin user)는 그대로 둔다 —
 *  반려는 관리기 판정에 대한 답이지 사람의 판단을 덮는 것이 아니다. 방향은 둘 다 본다(정규화 전에 만들어진 발견·링크).
 *  어느 관리기가 건 링크인지는 가리지 않는다 — 한 쌍의 contradicts 는 한 행(유니크)이고, 사람이 «모순 아님» 이라 답한 쌍이다. */
export async function dismissManagerContradiction(client: PoolClient, x: string, y: string, ctx?: WriteCtx): Promise<number> {
  const r = await dataStores.brain(client).query(
    `UPDATE knowledge_link SET dismissed_at=now()
      WHERE relation='contradicts' AND origin LIKE '${MANAGER_LINK_ORIGIN_PREFIX}%' AND dismissed_at IS NULL
        AND ((from_name=$1 AND to_name=$2) OR (from_name=$2 AND to_name=$1))
      RETURNING from_name, to_name`, [x, y]);
  for (const row of r.rows as Array<{ from_name: string; to_name: string }>) {
    await auditKnowledge(row.from_name, "unlink_knowledge", { to_name: row.to_name, relation: "contradicts" }, null, ctx, client);
  }
  return r.rowCount ?? 0;
}
// 양방향 — outgoing(이 지식이 가리키는) + incoming(이 지식을 가리키는 = 백링크). 비활성 지식은 제외.
// viewer(#1291) — 이웃 지식의 **제목**이 그대로 실려 나가는 자리다. 특히 incoming(백링크)은 남이 건 엣지라,
//  대상 제한 문서가 공개 문서를 가리키면 그 제목이 공개 문서 화면에 뜬다. 안 보이는 이웃은 행 자체를 뺀다.
//  술어는 단일 진입점(knowledgeVisWhere)으로 — 종전엔 knowledgeVisSql 을 직접 불러 축 꺼짐 · 긴급 열람 · 앱 맥락 범위(#5100)를 못 봤다
//   (범위를 선언한 앱이 범위 안 문서를 열면 범위 밖 이웃의 제목이 링크로 실려 나갔다). 두 쿼리는 자리번호가 같아($1=name) 술어 하나를 함께 쓴다.
//  superseded(P1d): 대체된 이웃은 위 두 목록에서 빠지므로 따로 싣는다 — 빠진 채로 두면 「이 문서가 가리키던 근거가 대체됐다」 는
//   사실이 응답에서 사라진다. 후속 이름(superseded_by)은 그 후속이 보는 사람에게 안 보이면 null(maskHiddenPointers 와 같은 규칙 —
//   이 모듈은 knowledge-store 를 import 할 수 없어 SQL 로 같은 판정을 한다).
export interface SupersededNeighborRow { name: string; title: string | null; relation: string; direction: "outgoing" | "incoming"; superseded_by: string | null }
export async function listKnowledgeLinks(name: string, viewer?: Viewer): Promise<{ outgoing: KnowledgeLinkRow[]; incoming: KnowledgeLinkRow[]; superseded: SupersededNeighborRow[] }> {
  const params: unknown[] = [name];
  const vis = await knowledgeVisWhere(viewer, params);
  const outgoing = await q(itemsPool,
    `SELECT l.to_name AS name, l.relation, l.origin, k.title FROM knowledge_link l JOIN knowledge k ON k.name=l.to_name
     WHERE l.from_name=$1 AND l.dismissed_at IS NULL AND k.lifecycle='active' AND ${vis} ORDER BY l.relation, k.updated_at DESC`, params);
  const incoming = await q(itemsPool,
    `SELECT l.from_name AS name, l.relation, l.origin, k.title FROM knowledge_link l JOIN knowledge k ON k.name=l.from_name
     WHERE l.to_name=$1 AND l.dismissed_at IS NULL AND k.lifecycle='active' AND ${vis} ORDER BY l.relation, k.updated_at DESC`, params);
  const sParams: unknown[] = [name];
  const sVis = await knowledgeVisWhere(viewer, sParams, "k");
  const succVis = await knowledgeVisWhere(viewer, sParams, "succ");
  const superseded = await q(itemsPool,
    `SELECT k.name, k.title, n.relation, n.direction,
            CASE WHEN succ.name IS NOT NULL AND NOT (${succVis}) THEN NULL ELSE k.superseded_by END AS superseded_by
       FROM (SELECT to_name AS name, relation, 'outgoing' AS direction FROM knowledge_link WHERE from_name=$1 AND dismissed_at IS NULL
             UNION ALL
             SELECT from_name, relation, 'incoming' FROM knowledge_link WHERE to_name=$1 AND dismissed_at IS NULL) n
       JOIN knowledge k ON k.name = n.name
       LEFT JOIN knowledge succ ON succ.name = k.superseded_by
      WHERE k.lifecycle='superseded' AND ${sVis}
      ORDER BY n.direction DESC, n.relation, k.updated_at DESC`, sParams) as SupersededNeighborRow[];
  return { outgoing, incoming, superseded };
}

/** contradicts 경고(P1c) — 이 지식과 모순으로 이어진 active 이웃. 해제(dismissed)된 링크는 뺀다.
 *  recheck: 링크를 건(또는 사람이 다시 건) 뒤 두 문서의 본문이 모두 바뀌었다 — 모순이 이미 풀렸을 수 있어 «다시 확인» 으로 낮춘다.
 *  이웃 이름·제목이 실리는 자리라 knowledgeVisWhere 를 탄다. */
export interface ContradictsWarningRow {
  name: string; title: string | null; linked_at: string; recheck: boolean;
  /** 이 이웃과 이어진 contradicts 링크 — 해제는 각 링크의 from·to 그대로 knowledge_link(unlink) 로 한다(사람 링크는 건 방향만 지워진다). */
  links: Array<{ from: string; to: string; origin: string }>;
}
export async function contradictsWarning(name: string, viewer?: Viewer): Promise<ContradictsWarningRow[]> {
  const params: unknown[] = [name];
  const vis = await knowledgeVisWhere(viewer, params, "o");
  //  같은 쌍이 두 방향으로 이어져 있으면 이웃 하나로 접고 링크는 links 에 방향째 모은다 — 한쪽만 해제하고 다른 쪽이 남아 경고가
  //   계속 뜨는 이유를 호출자가 알 수 있게. recheck 는 모든 링크가 재확인 대상일 때만 true(하나라도 최근에 걸렸으면 false).
  return await q(itemsPool,
    `SELECT o.name, o.title, max(l.updated_at) AS linked_at,
            bool_and(COALESCE(me.body_updated_at, me.updated_at) > l.updated_at
                     AND COALESCE(o.body_updated_at, o.updated_at) > l.updated_at) AS recheck,
            json_agg(json_build_object('from', l.from_name, 'to', l.to_name, 'origin', l.origin) ORDER BY l.from_name) AS links
       FROM knowledge_link l
       JOIN knowledge me ON me.name = $1
       JOIN knowledge o ON o.name = CASE WHEN l.from_name = $1 THEN l.to_name ELSE l.from_name END
      WHERE (l.from_name = $1 OR l.to_name = $1) AND l.relation = 'contradicts' AND l.dismissed_at IS NULL
        AND o.lifecycle = 'active' AND ${vis}
      GROUP BY o.name, o.title
      ORDER BY recheck, linked_at DESC`, params) as ContradictsWarningRow[];
}
// ════════ #907 본문 [[위키링크]] → 자동 엣지(origin='wikilink'). **본문이 SoT**. ════════
//  왜: [[…]] 를 본문에 적어도 엣지가 안 생겼다 — knowledge_link 를 따로 부르지 않으면 백링크·그래프뷰·recall
//   그래프에서 관계가 통째로 유실된다(#869 마무리 중 실측으로 드러남). 착수 시점 실측: 활성 지식 본문의
//   위키링크 939건 중 엣지가 있던 건 136건뿐 — 약 770건이 텍스트로만 존재했다.
//  규율은 커넥터 물질화(#551 materializeNotionLinks)와 동형 — **자기 origin 엣지만** 지우고 본문에서 다시 만든다:
//   · origin='wikilink' = 본문 파생(파생 상태) → 본문에서 [[x]] 를 빼면 다음 저장에 엣지도 사라진다(완전 동기화).
//   · origin='user'(knowledge_link) = 사람·에이전트가 명시한 엣지 → 불가침. 같은 쌍을 수동 링크하면 linkKnowledge 가
//     origin 을 'user' 로 승격시켜 이 재작성 DELETE 에서 빠진다 — 관계 타입 지정도 그 경로다.
//  relation 은 전부 'related' — Obsidian 문법에 타입 관계가 없다(wikilink.ts 헤더 · https://obsidian.md/help/links).
export interface WikiLinkResult { linked: string[]; unmatched: string[] }

/** raw 대상 → 실제 knowledge.name 해소. **exact 우선 → slugify 폴백**(이 순서가 load-bearing):
 *   · slugify 는 strip→slice(64) 순서라 64자에서 잘린 이름은 '-' 로 끝날 수 있다(실재 2건). 재슬러그화하면
 *     그 꼬리 '-' 가 떨어져 **정확히 쓴 링크가 오히려 미매칭**된다.
 *   · 대소문자만 다른 동명 지식이 실재한다(2026-06-11-PM툴… / …-pm툴…, 같은 제목·둘 다 active). 먼저 정규화하면
 *     작성자가 지목한 문서가 아닌 쪽에 붙는다 — exact 가 있으면 그게 작성자의 의도다.
 *  자기 자신은 버린다(knowledge_link_noself_chk 가 거부한다). existing 은 lifecycle 무관 전체 name —
 *  FK 는 존재만 요구하고, pending 대상을 '없음'으로 경고하면 거짓 경고가 된다(승인되면 그대로 유효한 링크다). */
export function resolveWikiLinkTargets(fromName: string, targets: string[], existing: ReadonlySet<string>): WikiLinkResult {
  const linked: string[] = [], unmatched: string[] = [];
  for (const raw of targets) {
    // 저장과 같은 해석 순서 — 긴 이름으로 새로 만든 문서는 꼬리 '-' 를 뗀 이름으로 저장되므로 링크도 그 이름에 닿아야 한다.
    const cand = pickKnowledgeName(raw, (n) => existing.has(n));
    const hit = existing.has(cand) ? cand : null;
    if (!hit) { if (!unmatched.includes(raw)) unmatched.push(raw); continue; }
    if (hit === fromName) continue;                       // 자기 참조 — 엣지 불가(CHECK). 조용히 버린다(오류 아님).
    if (!linked.includes(hit)) linked.push(hit);          // raw 와 slug 가 같은 문서로 접히면 1건으로(knowledge_link_uq)
  }
  return { linked, unmatched };
}

/** origin='wikilink' 엣지 재작성 — from_name 것만 지우고 본문 해소분을 다시 넣는다(멱등·수렴형).
 *  ON CONFLICT DO NOTHING = 같은 쌍의 'user' 엣지가 있으면 그대로 존중(사람 링크 불가침 — #551 idiom). */
async function rewriteWikiLinkEdges(fromName: string, toNames: string[]): Promise<void> {
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    await dataStores.brain(client).query(`DELETE FROM knowledge_link WHERE from_name=$1 AND origin='wikilink'`, [fromName]);
    if (toNames.length) {
      await dataStores.brain(client).query(
        `INSERT INTO knowledge_link(from_name, to_name, relation, origin, created_at, updated_at)
         SELECT $1, t, 'related', 'wikilink', now(), now() FROM unnest($2::text[]) AS t
         ON CONFLICT (tenant_id, from_name, to_name, relation) DO NOTHING`,
        [fromName, toNames]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** 한 지식의 본문 → origin='wikilink' 엣지 수렴. 미매칭 name 은 경고로 돌려준다(저장은 막지 않는다 — #907 목표2). */
export async function materializeWikiLinks(name: string, bodyMd: string): Promise<WikiLinkResult> {
  const targets = extractWikiLinkTargets(bodyMd ?? "");
  // 후보를 한 번에 조회(문서당 쿼리 1회) — pickKnowledgeName 이 보는 세 이름(exact·slug·꼬리 '-' 뗀 slug) 전부.
  //  하나라도 빠지면 그 이름의 문서는 집합에 없어 단위 테스트는 통과해도 운영에선 미매칭이 된다.
  //  링크가 없어도 재작성은 돈다 — 본문에서 지운 엣지를 떼야 하니까.
  const cands = [...new Set(targets.flatMap((t) => { const s = slugify(t); return [t, s, s.replace(/-+$/, "")]; }))];
  const rows = cands.length ? await q(itemsPool, `SELECT name FROM knowledge WHERE name = ANY($1)`, [cands]) : [];
  const res = resolveWikiLinkTargets(name, targets, new Set(rows.map((r) => String((r as { name: string }).name))));
  await rewriteWikiLinkEdges(name, res.linked);
  return res;
}

/** upsert 경로용 — 실패해도 저장을 되돌리지 않는다(행은 이미 커밋됐다. 스윕이 수렴시킨다).
 *  embedKnowledgeBestEffort 와 같은 급의 파생 상태 갱신이다. */
export async function materializeWikiLinksBestEffort(name: string, bodyMd: string): Promise<WikiLinkResult | undefined> {
  try {
    return await materializeWikiLinks(name, bodyMd);
  } catch (e) {
    console.warn(`[wikilink] '${name}' 자동 엣지 실패(best-effort, 스윕으로 보강): ${(e as Error)?.message}`);
    return undefined;
  }
}

/** #907 백필·유지보수 스윕 — 전 지식 본문의 [[…]] 를 전수 재계산해 origin='wikilink' 엣지를 수렴시킨다.
 *  materializeNotionLinks 와 같은 수렴형(매번 전체 재작성 → 재실행·부분실행 안전):
 *   · 붕 뜬 링크의 대상이 나중에 생기면 다음 스윕이 자동으로 엣지를 만든다(그래서 유지보수 잡이 필요하다).
 *   · 단건 경로와 달리 name 집합을 한 번만 읽어 메모리에서 해소한다(문서당 쿼리 0). */
export async function sweepWikiLinks(): Promise<{ docs: number; scanned: number; edges: number; dangling: { name: string; targets: string[] }[] }> {
  const all = await q(itemsPool, `SELECT name, body_md FROM knowledge`);
  const existing = new Set(all.map((r) => String((r as { name: string }).name)));
  const froms: string[] = [], tos: string[] = [];
  const dangling: { name: string; targets: string[] }[] = [];
  let docs = 0;
  for (const row of all) {
    const name = String((row as { name: string }).name);
    const targets = extractWikiLinkTargets(String((row as { body_md?: string }).body_md ?? ""));
    if (!targets.length) continue;
    docs++;
    const { linked, unmatched } = resolveWikiLinkTargets(name, targets, existing);
    for (const to of linked) { froms.push(name); tos.push(to); }
    if (unmatched.length) dangling.push({ name, targets: unmatched });
  }
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    await dataStores.brain(client).query(`DELETE FROM knowledge_link WHERE origin='wikilink'`);
    if (froms.length) {
      await dataStores.brain(client).query(
        `INSERT INTO knowledge_link(from_name, to_name, relation, origin, created_at, updated_at)
         SELECT f, t, 'related', 'wikilink', now(), now() FROM unnest($1::text[], $2::text[]) AS x(f, t)
         ON CONFLICT (tenant_id, from_name, to_name, relation) DO NOTHING`,
        [froms, tos]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { docs, scanned: all.length, edges: froms.length, dangling };
}

/**
 * 이 자료에서 **이미 파생된** 지식 목록(#1631) — 중복 증류 판정의 재료. 실패는 빈 배열(모름은 경고 없음).
 *  viewer 는 그 사람이 볼 수 있는 지식만 고른다(공개범위 · 앱 맥락 범위 — #5100 격리 재재재검토): 알림 글에 형제의 **이름**이 실려 나가므로,
 *  안 보이는 형제를 이름으로 알리면 그 문서가 있다는 것이 샌다. undefined(증류 내부 판정) · null(특권)은 종전대로 전부다.
 *  ⚠ 필수 인자다 — 이름을 답에 싣는 함수라 호출부가 뷰어(또는 «증류 내부» 의 undefined)를 명시하게 한다.
 */
export async function derivedPeersOf(sourceId: number, viewer: Viewer | undefined): Promise<Array<{ name: string; relation: string }>> {
  try {
    const params: unknown[] = [sourceId];
    const vis = viewer === undefined ? "TRUE" : await knowledgeVisWhere(viewer, params, "k");
    const r = await itemsPool.query(
      `SELECT ks.name, ks.relation FROM knowledge_source ks
        JOIN knowledge k ON k.name = ks.name AND k.lifecycle = 'active'
       WHERE ks.source_id = $1 AND ${vis}`, params);
    return r.rows.map((x) => ({ name: String(x.name), relation: String(x.relation) }));
  } catch { return []; }
}

// 지식→자료 인용(knowledge_source). relation=derived_from(증류)|cites(참조).
export interface LinkSourceResult {
  /** #1631 — 이 자료에서 이미 다른 지식이 나왔으면 그 알림 */
  dupNote: string | null;
  /** derived_from 일 때 — 맞춘 공개범위(#4824) */
  derived?: LinkDerivedResult;
}
export async function linkKnowledgeSource(
  name: string, sourceId: number, relation: string, ctx: WriteCtx | undefined,
  //  viewer 는 필수다(derivedPeersOf 머리말 — 알림에 형제 이름이 실린다).
  opts: { allowNarrow?: boolean; batchSince?: Date | null; viewer: Viewer | undefined },
): Promise<LinkSourceResult> {
  //  ⚠ 알림은 **반환값**으로 준다 — 모듈 전역에 담으면 동시 호출(배치 병렬)에서 남의 알림을 집어 온다.
  let dupNote: string | null = null;
  //  #1631 — 이 자료에서 파생된 지식이 이미 있으면 **막지 않고 알린다**(증류 세션이 그 자리에서 합칠 수 있게).
  //   실측: 같은 파일이 3초 간격으로 지식 2건이 됐다(슬러그만 다름). 중복 방지가 전적으로 모델 자율이라
  //   건너뛰면 그대로 통과한다. 한 자료에서 여러 지식이 나오는 정당한 경우가 있어 **거절은 하지 않는다.**
  if (relation === "derived_from") dupNote = await derivedDupNote(sourceId, name, opts.viewer);
  //  #4824 — 축 상태는 트랜잭션(잠금) 전에 읽는다(잠금을 쥔 채 풀을 기다리지 않게).
  const enforced = await derivedEnforced();
  // 'cites'(단순 참조)는 공개범위를 건드리지 않는다: 인용했다는 이유로 참조한 쪽까지 잠그면 공개 지식이 링크 하나로
  //  잠기는 사고가 난다. 파생(derived_from)만 내용이 흘러든다. 다만 잠긴 자료를 더 넓은 지식에서 cites 로 잇는 것은
  //  거절한다(#4824) — derived_from 거절을 relation 만 바꿔 빠져나가는 길이 되기 때문이다.
  if (relation !== "derived_from") {
    await withDerivedTx(async (c) => {
      //  되돌리기(allowNarrow)가 옛 cites 를 되살리는 것은 막지 않는다(원래 있던 연결이다).
      if (!opts.allowNarrow) await assertCitesAllowed(c, name, sourceId, enforced);
      await dataStores.brain(c).query(
        `INSERT INTO knowledge_source(name, source_id, relation, created_at)
         VALUES($1,$2,$3,now()) ON CONFLICT (name, source_id, relation) DO NOTHING`,
        [name, sourceId, relation]);
      await auditKnowledge(name, "link_source", null, { source_id: sourceId, relation }, ctx, c);
    });
    return { dupNote };
  }
  //  #4824 — 증류물은 원본의 공개범위를 물려받는다(#1291 v4). 종전엔 연결 행을 먼저 커밋하고 상속을 따로 돌려
  //   실패를 삼켰다 — 연결은 있는데 공개로 남는 지식이 생겼다. 이제 연결·판정·맞추기가 한 트랜잭션이다.
  //   단독 연결은 내용이 이미 들어간 뒤라 좁힌다(닫히는 쪽 — derived-visibility.ts 머리말). 증류 배치는 예외 판정.
  const derived = await withDerivedTx((c) => linkDerivedSources(c, name, [sourceId], ctx,
    { mode: "link", allowNarrow: opts.allowNarrow, batchSince: opts.batchSince ?? null, enforced }));
  return { dupNote, derived };
}

/** #1631 중복 증류 알림 — 이 자료에서 이미 다른 지식이 나왔으면 그 문장(아니면 null). knowledge_save(derived_from)도 쓴다. viewer 는 derivedPeersOf 머리말. */
export async function derivedDupNote(sourceId: number, name: string, viewer: Viewer | undefined): Promise<string | null> {
  const { checkDerivedDup } = await import("./derived-dup.js");
  const notice = checkDerivedDup(await derivedPeersOf(sourceId, viewer), name);
  if (!notice.duplicate) return null;
  logger.warn({ name, sourceId, siblings: notice.siblings }, "[distill] 한 자료에서 지식이 여러 개 파생됐다 — 중복일 수 있다(#1631)");
  return notice.note;
}
export async function unlinkKnowledgeSource(name: string, sourceId: number, relation: string, ctx?: WriteCtx): Promise<void> {
  await dataStores.brain(itemsPool).query(`DELETE FROM knowledge_source WHERE name=$1 AND source_id=$2 AND relation=$3`, [name, sourceId, relation]);
  await auditKnowledge(name, "unlink_source", { source_id: sourceId, relation }, null, ctx);
}

// #290 그래프뷰 데이터 — 활성 지식 노드(+단일 카테고리·type) + 모든 지식↔지식 엣지. UI 전용(REST). cap 으로 과대그래프 방지.
//  단일 카테고리 정책이라 노드당 카테고리 1개(LIMIT 1 은 이행기 다중 잔존 대비 안전장치).
//  viewer(#1291): 노드만 걸러도 충분하다 — 엣지는 아래에서 **노드 집합과 교차**시켜 남기므로(inGraph),
//   비가시 문서로 향하는 엣지는 자동으로 사라진다(그 이름이 그래프에 실리지 않는다).
export async function knowledgeGraphData(limit = 500, viewer?: Viewer): Promise<{ nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] }> {
  const params: unknown[] = [Math.min(limit, 2000)];
  const vis = await knowledgeVisWhere(viewer, params);
  const nodes = await q(itemsPool,
    `SELECT k.name, k.title, k.type, k.injection, k.provenance,
            cat.key AS category, cat.name AS category_name
     FROM knowledge k
     LEFT JOIN LATERAL (
       SELECT c.key, c.name FROM knowledge_category kc JOIN category c ON c.id=kc.category_id
       WHERE kc.name=k.name AND kc.state<>'rejected' ORDER BY kc.created_at LIMIT 1
     ) cat ON true
     WHERE k.lifecycle='active' AND ${vis} ORDER BY k.updated_at DESC LIMIT $1`, params);
  const edges = await q(itemsPool, `SELECT from_name, to_name, relation FROM knowledge_link WHERE dismissed_at IS NULL`);
  // #551 페이지 트리 위계 엣지(parent_name) — relation='child'(자식→부모). 아틀라스가 트리+링크를 함께 표현.
  const hierarchy = await q(itemsPool,
    `SELECT k.name AS from_name, k.parent_name AS to_name, 'child' AS relation
     FROM knowledge k JOIN knowledge p ON p.name = k.parent_name
     WHERE k.lifecycle='active' AND p.lifecycle='active'`);
  // 엣지를 노드 캡과 조인 — 캡 밖 노드로의 유령 엣지 제거 + 대량 미러에서 응답 비대 방지(#551 리뷰).
  const inGraph = new Set(nodes.map((n) => String((n as { name?: unknown }).name)));
  const scoped = [...edges, ...hierarchy].filter(
    (e) => inGraph.has(String((e as { from_name?: unknown }).from_name)) && inGraph.has(String((e as { to_name?: unknown }).to_name)));
  return { nodes, edges: scoped };
}
