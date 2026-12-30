// v6 knowledge 공용 프리미티브(#1313 R21) — knowledge-store / knowledge-search / knowledge-links 가 함께 쓰는 최소 조각.
//  왜 store 가 아니라 여기냐: store 는 검색(knowledge-search)·링크(knowledge-links)를 **재수출**하므로 store→그 둘 방향이
//  이미 있다. 이 조각들을 store 에 두면 그 둘이 store 를 되import 해 순환이 난다(#1313 게이트 check-imports 가 잡는다).
//  담는 것은 '어느 표면이든 지식 1건을 다룰 때 필요한' 규칙뿐 — 슬러그·감사·가시성 술어·아이콘 표현식.
//  (K_COLS/K_SEL 등 조회 컬럼 집합은 store 전용이라 그대로 knowledge-store.ts 에 남긴다.)
import { dataStores } from "../db/data-stores.js";
import { auditOrgContent, type WriteCtx } from "./content-audit.js";
import { visibleListIds, effectiveViewer, type Viewer } from "./visibility.js";
import { axisOn } from "./visibility-axes.js";
import { readScopeFor, currentReadScope, knowledgeInCategoriesSql } from "./read-scope.js";   // #5100 앱 맥락 범위
import { itemsPool } from "../db/client.js";
import type pg from "pg";

// 지식 1건의 가시성 술어(#1291) — 'k' 별칭 기준. 뷰어가 몇 번째 바인드 파라미터인지는 호출부가 정한다
//  (번호를 고정하면 파라미터가 하나 늘어나는 순간 조용히 엉뚱한 값으로 판정하게 된다).
//  판정: open 이거나, 직접 대상(멤버·팀)이거나, **참조된 리스트가 그 사람에게 보이거나**.
//  ⚠ 리스트 판정은 여기서 다시 짜지 않는다 — 폴더 상속은 조상 체인 재귀라 손으로 옮겨 적으면 1홉짜리 사본이
//   또 생긴다(그 사본이 스페이스▸폴더▸리스트에서 잠금을 흘렸다). 가시 리스트 집합을 호출부가 넘겨 세미조인한다.
//  별칭(a)은 인자다 — 지식 테이블을 k 가 아닌 이름으로 조인하는 쿼리(예: 리비전 검토 큐의 kk)도 같은 술어를
//  쓸 수 있어야 한다. 생성된 SQL 을 정규식으로 치환해 별칭을 바꾸던 자리가 있었는데, 술어 안에 k. 로 시작하는
//  다른 별칭이 생기는 순간 조용히 깨진다.
export const knowledgeVisSql = (p: number, visibleLists: Set<number> | null, a = "k") => `(${a}.visibility IS DISTINCT FROM 'members'
  OR EXISTS(SELECT 1 FROM knowledge_member km WHERE km.name=${a}.name
             AND ((km.subject_kind='member' AND km.member_id=$${p})
               OR (km.subject_kind='team' AND EXISTS(SELECT 1 FROM team_member tm
                     WHERE tm.team_id::text=km.member_id AND tm.member_id=$${p}))))
  OR EXISTS(SELECT 1 FROM knowledge_list_grant klg
            WHERE klg.name=${a}.name AND ${visibleLists === null ? "TRUE"
              : (visibleLists.size ? `klg.list_id IN (${[...visibleLists].join(",")})` : "FALSE")}))`;

/**
 * 지식 읽기 쿼리에 이어붙일 가시성 술어(#1291 v2) — **모든 읽기 표면의 단일 진입점**.
 *  · 반환값은 항상 `AND ${…}` 로 이어붙일 수 있는 불리언 식이고, 필터가 필요 없으면 리터럴 "TRUE" 다
 *    (호출부가 분기 없이 쓰게 — 분기가 생기면 어느 한 표면에서 술어를 빠뜨리는 게 눈에 안 띈다).
 *  · viewer **undefined = 미배선**(구 동작 유지, 필터 없음). null = 특권(내부 경로·시스템 잡). 이 둘을 구분하는 이유는
 *    visibility.ts Viewer 규약과 같다 — '깜빡함'과 '의도적 특권'이 코드에서 달라 보여야 한다.
 *  · 긴급열람(전체 스코프)이면 여기서 특권으로 승격한다 — 그러지 않으면 knowledge_member 직접 지정만 된
 *    문서(리스트 grant 없음)는 문을 열어도 안 열린다(knowledgeVisSql 의 리스트 절만으로는 못 덮는 사각).
 *  · 별칭은 기본 `k`, 필요하면 세 번째 인자로 바꾼다(리비전 검토 큐는 `kk`). 술어를 손으로 옮겨 적거나
 *    생성된 SQL 을 치환해 쓰지 마라 — 그 사본이 v1 에서 잠금을 흘린 그 결함이다.
 *  ⚠ 파라미터는 호출부의 params 배열에 **여기서 push** 한다 → 반드시 그 쿼리의 다른 파라미터를 다 넣은 시점이나
 *   그 앞에서 부르고, 반환된 문자열을 그 쿼리에만 써라(배열을 공유하는 다른 쿼리에 재사용하면 자리번호가 어긋난다).
 *  · 앱 맥락 범위(#5100) — 앱 토큰 요청이고 그 앱이 범위를 선언했으면 공개범위에 그 범위를 AND 로 더한다(read-scope.ts 머리말).
 *    구성원 뷰어에만 건다. 축이 꺼져도 · 긴급 열람이 열려도 범위는 그대로다(앱이 스스로 좁힌 선언이라 사람의 문이 넓히지 않는다).
 */
export async function knowledgeVisWhere(viewer: Viewer | undefined, params: unknown[], alias = "k"): Promise<string> {
  const scope = await readScopeFor(viewer);
  const scoped = scope ? knowledgeInCategoriesSql(scope.knowledgeCategoryIds, params, alias) : null;
  const base = await knowledgeVisBase(viewer, params, alias);
  if (scoped === null) return base;
  return base === "TRUE" ? scoped : `(${base} AND ${scoped})`;
}

/** 외부 키로 가리키는 지식의 요약·인용을 함께 보여줄 때 사용한다.
 *  원본이 남아 있으면 현재 권한만 따른다. 없으면 마지막 감사가 남긴 공개 휴지통 항목만 인정한다.
 *  삭제와 함께 소속 분류도 사라지므로 분류 범위를 선언한 앱에는 이 방법으로 보여주지 않는다.
 *  alias는 LEFT JOIN한 지식 표, ref는 원본을 가리키는 쪽의 열이다. */
export async function knowledgeReferenceVisWhere(viewer: Viewer, params: unknown[], alias:string, ref:string): Promise<string> {
  if (!/^[a-z][a-z0-9_]*$/.test(alias) || !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(ref)) {
    throw new Error("지식 참조 열을 확인해 주세요.");
  }
  const visible=await knowledgeVisWhere(viewer,params,alias);
  if (await readScopeFor(viewer)) return `(${alias}.name IS NOT NULL AND ${visible})`;
  return `(CASE WHEN ${alias}.name IS NOT NULL THEN ${visible}
    ELSE (SELECT a.op='delete' AND a.before->>'visibility'='open'
            FROM org_content_audit a
           WHERE a.entity='knowledge' AND a.entity_key=${ref}
           ORDER BY a.at DESC,a.id DESC LIMIT 1) END)`;
}

/**
 * 앱 맥락 범위만(#5100 — 공개범위 없이) — 지식 참조를 곁들이는 자리 가운데 **공개범위가 아직 배선되지 않은** 곳(활동 기록의 지식 참조 ·
 *  프로젝트의 필요 · 산출 지식)이 범위 밖 지식의 이름 · 제목을 앱에 싣지 않게(격리 리뷰 N2). 범위가 없으면 "TRUE" — 사람 요청은 종전 그대로다.
 *  viewer 를 받지 않는 저장소 함수도 쓰게 undefined 에도 건다(특권 null 만 뺀다 — 그 함수들은 요청한 사람을 위해서만 돈다).
 *  ⚠ 공개범위를 대신하지 않는다 — 그 자리들에 knowledgeVisWhere 를 거는 것(잠긴 지식 제목이 새는 기존 빈틈)은 별도 과제다. 새 자리는 knowledgeVisWhere 를 써라.
 */
export async function appScopeKnowledgeWhere(viewer: Viewer | undefined, params: unknown[], alias = "k"): Promise<string> {
  const scope = viewer === null ? null : await currentReadScope();
  return scope ? knowledgeInCategoriesSql(scope.knowledgeCategoryIds, params, alias) : "TRUE";
}

/** 공개범위만(앱 맥락 범위 없이) — knowledgeVisWhere 의 몸통. 밖에서 부르지 마라(범위가 빠진다). */
async function knowledgeVisBase(viewer: Viewer | undefined, params: unknown[], alias: string): Promise<string> {
  if (viewer === undefined) return "TRUE";
  if (!(await axisOn("knowledge"))) return "TRUE";   // 축 꺼짐(#1291) — 지식은 종전처럼 전원 공개

  const eff = await effectiveViewer(viewer);
  if (eff === null) return "TRUE";
  const vis = await visibleListIds(eff);
  params.push(eff);
  return knowledgeVisSql(params.length, vis, alias);
}

// export: knowledge_save 게이트(#783)가 upsert 전에 '신규냐 수정이냐'를 알아야 해서 같은 규칙으로 name 을 미리 해석한다.
//  (슬러그 규칙이 두 벌이 되면 게이트가 엉뚱한 행을 보므로 단일 진실원천 유지.)
export function slugify(s: string): string {
  return ((s || "untitled").toLowerCase().trim()
    .replace(/[^a-z0-9가-힣]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64)) || "untitled";
}

// 저장 경로의 이름 해석 — 링크 해석(resolveWikiLinkTargets)과 같은 **exact 우선 → slugify 폴백**.
//  slugify 를 바로 태우면 실재 이름 두 부류가 엉뚱한 행으로 간다: 64자 절단으로 '-' 로 끝나는 이름은 꼬리가 떨어져
//  '신규'로 오판되고(신규는 category 필수라 400), 대소문자만 다른 쌍둥이는 소문자 쪽을 덮어쓴다.
//  폴백 결과가 실재하지 않으면 꼬리 '-' 까지 뗀다 — slugify 는 strip→slice 순서라 절단 결과가 '-' 로 끝날 수 있고,
//  그 이름을 다시 해석하면 한 글자 짧은 이름이 나온다. 그러면 핸들러(공개범위 검사)와 게이트·store 가 서로 다른
//  행을 보게 되어 검사를 우회한다. slugify 자체는 고치지 않는다: 링크 폴백이 긴 제목 → '-' 로 끝나는 실재 이름을
//  찾는 데 기대고 있다(knowledge-links.ts resolveWikiLinkTargets).
//  멱등: pick(pick(x)) === pick(x) — knowledge-store.test.ts '저장 이름: 다시 해석해도 같다' 가 검증한다.
export function pickKnowledgeName(raw: string, exists: (name: string) => boolean): string {
  if (exists(raw)) return raw;
  const slug = slugify(raw);
  if (exists(slug)) return slug;
  return slug.replace(/-+$/, "");
}

export async function resolveKnowledgeName(raw: string): Promise<string> {
  const slug = slugify(raw);
  //  이미 정규형이면 조회하지 않는다 — pickKnowledgeName 이 어느 DB 상태에서도 raw 를 돌려준다(knowledge-store.test.ts
  //   '정규형이면 … 그대로다'). 기존 지식을 그 이름 그대로 고치는 저장이 대부분이라, 저장마다 붙던 조회 한 번이 빠진다.
  if (slug === raw) return raw;
  //  NUL 이 든 원문은 후보에서 뺀다 — PG text 는 NUL 을 못 담아 `= ANY($1)` 가 «invalid byte sequence … 0x00» 으로 실패한다.
  //   그런 이름의 행은 있을 수 없으니 slug(NUL 을 걸러 낸 이름)만 보면 결과가 같다.
  const cands = raw.includes("\u0000") ? [slug] : [raw, slug];
  const r = await itemsPool.query<{ name: string }>(`SELECT name FROM knowledge WHERE name = ANY($1::text[])`, [cands]);
  const found = new Set(r.rows.map((x) => x.name));
  return pickKnowledgeName(raw, (n) => found.has(n));
}

// icon(#657) = props_ui->>'icon' — 페이지 아이콘(노션형). 목록·검색·트리 행이 문서 글리프 대신 표시.
export const K_ICON_EXPR = `k.props_ui->>'icon' AS icon`;

export const auditKnowledge = (name: string, op: string, before: unknown, after: unknown, ctx?: WriteCtx, db?: Pick<pg.PoolClient, "query">): Promise<void> =>
  auditOrgContent("knowledge", name, op, before, after, ctx, undefined, db);

/**
 * 카테고리를 **잃은** 지식의 '봤다' 기록을 지운다(#4194) — 증류기의 카테고리 붙이기 레인이 그 지식을 다시 보게.
 *  org_classifier_seen 은 «이 레인이 이미 판정했다» 는 뜻인데, 그 판정의 결과(카테고리)가 사라졌으면 기록은 거짓이 된다.
 *  남겨 두면 그 레인은 영영 다시 안 보고, 사각지대로 세어져 «영영 못 받는다» 고 경보만 난다(#4194 적대검증).
 *  카테고리를 잃는 길: 제안 반려(unlink) · 카테고리 삭제(FK CASCADE) · 연결 기록 없이 보관했던 문서의 복원.
 *  ⚠ 아직 카테고리가 남은 지식은 건드리지 않는다(NOT EXISTS) · 실패는 저장을 깨지 않는다(재방문이 늦을 뿐) — 로그만 남긴다.
 */
export async function forgetClassifierSeen(names: string[]): Promise<void> {
  if (!names.length) return;
  try {
    await dataStores.brain(itemsPool).query(
      `DELETE FROM org_classifier_seen s
        WHERE s.knowledge_name = ANY($1::text[])
          AND NOT EXISTS (SELECT 1 FROM knowledge_category kc WHERE kc.name = s.knowledge_name)`, [names]);
  } catch (e) {
    //  구 스키마(테이블 없음 — 42P01)는 조용히. 그 밖의 실패도 저장은 깨지 않지만(재방문이 늦을 뿐) 로그에는 남긴다 —
    //   증상이 «그 레인이 이 지식을 영영 다시 안 본다» 뿐이라, 로그가 없으면 몇 주 뒤에야 드러난다(#4194 리뷰).
    if ((e as { code?: string })?.code !== "42P01")
      console.warn(`[classifier-seen] '봤다' 기록 정리 실패(${names.length}건 — 다음 반려·삭제 때 다시 지운다): ${(e as Error)?.message}`);
  }
}
