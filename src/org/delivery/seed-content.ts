// 프로비저닝 디폴트 콘텐츠 시더 — 신규 게이트웨이가 '코드가 이름으로 전제하는 지식·훅·스킬' 없이 뜨지
//  않게, 기동시(org+v6 스키마 마이그레이션 뒤) idempotent 하게 시딩한다. (#713)
//
//  배경: org 콘텐츠(지식·커스텀훅·하네스자산)는 설치 번들에 안 굽고 게이트웨이 DB 에서 라이브 fetch 로
//   전달된다(2026-06-24 컷오버). 그래서 신규 고객 게이트웨이엔 이 콘텐츠가 0 이라, 코드가 이름으로 전제하는
//   자산(모든 프로젝트 AGENTS.md 가 가리키는 project-closeout 스킬(#878), 도메인맵 is-부트스트랩 런북 2개)을
//   가리켜도 댕글링이 됐다. 커스텀훅·스킬도 라이블리 게이트웨이엔 전부 있으나 고객사엔 0 이었다.
//
//  시맨틱(org_tool 시드와 동일 규약 — schema.ts): **신규 설치 기본값만**. 이미 있는 행은 절대 안 건드린다
//   (운영자 토글·편집 보존). 그래서:
//    - 훅·스킬: 존재가드(`if (await get…) continue`) 후 앱 upsert 재사용 → content_hash·감사 정확. upsert 의
//      ON CONFLICT DO UPDATE 가 재기동마다 덮어쓰기·version bump 하지 않도록 **없을 때만** 부른다.
//    - 지식: raw INSERT … ON CONFLICT (name) DO NOTHING. upsertKnowledge 는 신규에 category+type 을
//      강제하는데, 고객사엔 이 런북들의 카테고리(라이블리 도메인)가 없다 → 카테고리 없는(general) 지식으로
//      시딩한다(이름·검색·WIKI 인덱스로 발견되므로 무방).
//  off 는 delete 가 아니라 disable(enabled=false) — 운영자가 지우면 다음 기동에 되살아난다(org_tool 과 동형).
//  멱등: 두 번째 실행부터는 전부 present → 0 삽입. 새 디폴트가 추가되면 그 행만 다음 update(재기동)에 유입된다.
//  비치명: 시딩 실패는 게이트웨이 기동을 막지 않는다(호출부가 .catch — baseline 시드와 동일 best-effort).
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { getOrgHook, upsertOrgHook, moveOrgHookSort, retireSeedHooks, assetContentHash,
  type WriteCtx, type HookHarness } from "../store.js";
import { DEFAULT_HOOKS, DEFAULT_SKILLS, DEFAULT_KNOWLEDGE } from "./default-content.js";
import { lockedSkillsNow, lockedSkillIds } from "./connect-skills.js";
import { logger } from "../../log.js";

export interface SeedResult { hooks: number; skills: number; knowledge: number; hooksRetired?: number; knowledgeRetired?: number; lockedSkills?: number }

// 은퇴한 시드 지식 — 더는 시드가 아닌(예: 스킬로 이동한) 이름. seedDefaultContent 가 손 안 댄 시드행
//  (updated_by='system')만 회수해 orphan/이중출처를 막는다(#878). 이동 시 여기 이름을 넣는다.
const RETIRED_SEED_KNOWLEDGE: string[] = ["project-closeout-routine"]; // → project-closeout 스킬로 이동(#878)

// 은퇴한 시드 훅 — 기본 훅에서 뺀 id(#6822, 대표 결정 2026-12-24). 새 워크스페이스는 받지 않고, 이미 받은 곳에서는 **아무도 손대지 않은
//  것만** 거둔다(판정은 store/hooks.ts retireSeedHooks). 손댄 것은 직접 만든 훅으로 남아 종전처럼 돈다. 한 줄이 함께 거두는 묶음이다.
//  · 스킬 안내 셋(…-router) — 낱말에 걸려 스킬을 권한다. 실측에서 뜬 것이 전부 엉뚱한 때였고 그 뒤 스킬을 부른 적이 없다. 부르는 조건은
//    스킬 설명에 있다.
//  · 테스트 작성 둘 — 라이블리의 개발 방식이다. 고객에게는 세션마다 첫 테스트 작성이 막혔다. tracker 가 guard 를 풀어 주므로 한 묶음이다.
//  · project-push-start — 첫 지시에 도는 project-push-turn 과 같은 소스 · 같은 길이다. 세션이 닫힌 사이의 변경은 첫 지시에 올라간다(지시
//    이벤트가 없는 antigravity 는 첫 도구 사용 뒤나 턴 끝). 지시 없이 닫은 세션의 몫은 다음에 지시한 세션이 올린다.
//  여기서 id 를 지우지 않는다 — 옛 판이 심은 행을 거둘 자리가 사라진다.
const RETIRED_SEED_HOOK_GROUPS: readonly (readonly string[])[] = [
  ["blind-diff-router"], ["delegate-router"], ["next-session-handover-router"],
  ["spec-blind-guard", "spec-blind-tracker"],
  ["project-push-start"],
];
export const RETIRED_SEED_HOOKS: readonly string[] = RETIRED_SEED_HOOK_GROUPS.flat();
// 시드 훅 → 그 본문을 따라가야 하는 은퇴 훅. 손댄 조직에 남은 project-push-start 는 project-push 와 같은 동기화 원장을 쓰고 팀 문서를 지우거나 덮을
//  수 있어, 옛 판이 굳은 채 새 판과 함께 돌면 안 된다. 둘의 본문이 같던 동안만 따라간다 — 다르면 조직이 따로 고친 것이라 건드리지 않는다.
const RETIRED_FOLLOWER: Record<string, string> = { "project-push": "project-push-start" };

// 기본값이 «꺼짐 → 켜짐» 으로 바뀐 시드 훅 — 손 안 댄 기존 설치도 따라오게 한다(아래 승격 블록).
//  · session-log-capture(#1752, 대표 결정 2026-08-18)
//  · project-pull-turn·project-pull-tool·project-push·project-push-tool(#3787) — 「프로젝트 세션이면 그 프로젝트 자료가 cwd 에
//    있다」는 계약이 **실행 위치와 무관하게** 성립해야 한다. 종전엔 이 셋이 기본 꺼짐이라 로컬 노드 세션은
//    공유폴더를 영영 못 받고(웹에서 붙인 첨부가 세션에 안 감 → AI 가 근처 다른 파일로 답하는 무음 오답),
//    만든 산출물도 웹 자료함에 안 올라갔다. 매니지드(colocated)는 셋 다 즉시 no-op 이라 비용이 안 붙는다.
const PROMOTE_ENABLED = new Set(["session-log-capture",
  "project-pull-turn", "project-pull-tool", "project-push", "project-push-tool", "project-push-turn"]);

// 같은 소스를 다른 이벤트에 거는 **뒤늦게 더한 판** — 처음 심을 때 켜짐 여부를 본 판(이미 심긴 행)에서 따른다.
//  · session-log-capture-end(#5611) — 대화 캡처를 SessionEnd 에도 건다. 운영자가 본 판(턴 끝 캡처)을 꺼 두었는데 새 판이 기본값(켬)으로
//    심기면, 그 조직은 «대화를 올리지 않는다» 고 정했는데 세션이 내려갈 때마다 대화 전문이 올라간다. 처음 심을 때만 따른다 —
//    그 뒤의 토글은 각 행의 몫이다(관리탭에서 따로 끄고 켠다).
const SEED_ENABLED_FOLLOWS: Record<string, string> = { "session-log-capture-end": "session-log-capture" };

// 기본 sort 가 옮겨진 시드 훅 — 행의 sort 가 **옛 기본값 그대로**일 때만 새 기본값으로 따라간다.
//  run-custom 은 sort 가 같은 훅을 동시에 돌린다. 아래 둘은 옛 기본값(0)에서 짝 훅과 같은 묶음이 되어 겹쳐 돌면 안 된다:
//  · project-pull-turn — 첫 지시에서 project-auto-bind(0)가 프로젝트를 붙인 **뒤에** 받아야 그 턴에 자료가 온다.
//  · project-push-tool — project-pull-tool(0)과 같은 폴더의 동기화 원장을 통째로 다시 써서, 겹치면 한쪽 기록이 덮인다.
//  아래 표의 값이 그 옛 기본값이다. 옛 기본값이 아닌 행은 이 블록이 손대지 않는다.
const LEGACY_SEED_SORT: Record<string, number> = { "project-pull-turn": 0, "project-push-tool": 0 };

export async function seedDefaultContent(): Promise<SeedResult> {
  const ctx: WriteCtx = { actor: "system", source: "migration" };
  const res: SeedResult = { hooks: 0, skills: 0, knowledge: 0 };

  // ── 커스텀 훅(org_hook) — 신규 삽입 + **손 안 댄 시드는 갱신**(스킬·지식과 대칭, #905) ──
  //  종전엔 "없을 때만 삽입"이라 훅 로직을 고쳐도 **이미 뜬 박스는 영원히 옛 훅**이었다 — 지식이 #813 에,
  //   스킬이 #878 에 겪은 병과 동형이다. 훅에서 이건 단순 기능낙후가 아니라 **안전 문제**다: project-pull 훅에
  //   '쓰기 자격 게이트'를 넣어도(#905 P1-②) 기존 박스엔 안 닿으면, 그 박스는 계속 사용자 폴더를 무음으로 덮는다.
  //  종전 주석은 "run-custom 이 content_hash 로 enforcement 무결성을 게이팅해 별도 판단이 필요"라 미뤘는데,
  //   그 판단의 결론: **upsertOrgHook 이 source_code 로 content_hash 를 재계산**하므로(store.ts) 갱신해도
  //   무결성 게이트는 그대로 성립한다. 미룰 이유가 없었다.
  //  스킬과 같은 보존 규약:
  //   · updated_by='system' = 심은 뒤 아무도 안 건드림 → 갱신 안전. 운영자·에이전트가 한 번 편집하면 영구 보존.
  //   · source_code 가 실제로 다를 때만 UPDATE(불필요한 version bump·감사 노이즈 방지).
  //   · **enabled·target_members 는 보존** — 운영자 토글(마스터킬)·타깃 지정을 재시딩이 되살리지 않는다.
  //  ⚠ 한계(명시): 편집된 훅(updated_by≠'system')은 여기로 안 닿는다. 그런 박스의 안전 픽스는 관리탭 ▸ 커스텀
  //   훅 또는 등록 스크립트(scripts/register-project-pull-hooks.mjs)로 **따로** 반영해야 한다.
  const retired = await retireOldSeedHooks(ctx);
  if (retired) res.hooksRetired = retired;
  for (const h of DEFAULT_HOOKS) {
    try {
      const before = await getOrgHook(h.id);
      if (!before) {
        const follows = Object.hasOwn(SEED_ENABLED_FOLLOWS, h.id) ? await getOrgHook(SEED_ENABLED_FOLLOWS[h.id]!) : null;
        await upsertOrgHook({
          id: h.id, label: h.label, harness: h.harness as HookHarness, event: h.event, matcher: h.matcher,
          source_code: h.source_code, timeout_sec: h.timeout_sec, note: h.note, summary: h.summary,
          enabled: follows ? follows.enabled : h.enabled, sort: h.sort,
        }, ctx);
        res.hooks++;
        continue;
      }
      // 본문을 따라오는 은퇴 훅이 남아 있으면 **먼저** 새 본문을 준다 — 실패하면 이 훅도 이번에는 안 바꾼다(다음 시딩이 둘을 함께 다시 한다).
      //  순서가 거꾸로면 한 번의 실패로 둘이 갈라지고, 그 뒤로는 «조직이 고친 것» 으로 보여 영영 옛 판에 머문다.
      if (before.source_code !== h.source_code && Object.hasOwn(RETIRED_FOLLOWER, h.id)) {
        const follower = await getOrgHook(RETIRED_FOLLOWER[h.id]!);
        if (follower && follower.source_code === before.source_code) await upsertOrgHook({ id: follower.id, source_code: h.source_code }, ctx, { preserveOrgSettings: true });
      }
      // ── 일회성 기본값 승격 — **손 안 댄 시드만** 새 기본값을 따라간다. ──
      //  대상은 updated_by='system'(운영자·에이전트가 한 번이라도 만졌으면 updated_by 가 그 사람)뿐이다.
      //  즉 '아무도 의사를 밝힌 적 없는' 행만 따라가고, 운영자가 명시로 끈 박스는 영원히 꺼진 채다.
      //  (아래 source_code 갱신 경로는 enabled 를 보존하는 규약이라 여기로는 기본값 변경이 영영 안 닿는다 — 별도 블록이 필요했다.)
      //  ⚠ 여기 넣는 건 «신규 설치 기본값을 바꿨으니 기존 설치도 따라오게 한다» 는 뜻이다. 부트스트랩(default-content)
      //   만 고치면 **이미 뜬 박스엔 영영 안 간다** — 그 함정 때문에 이 블록이 존재한다.
      if (PROMOTE_ENABLED.has(h.id) && h.enabled && before.updated_by === "system" && !before.enabled) {
        await upsertOrgHook({
          id: h.id, label: h.label, harness: h.harness as HookHarness, event: h.event, matcher: h.matcher,
          source_code: h.source_code, timeout_sec: h.timeout_sec, note: h.note, summary: h.summary,
          enabled: true, target_members: before.target_members, sort: h.sort,
        }, ctx);
        res.hooks++;
        continue;
      }
      //  sort 한 칸만 옮긴다(moveOrgHookSort) — upsertOrgHook 은 updated_by 를 'system' 으로 덮어, 사람이 끈 훅을 위 승격
      //  블록이 다음 부팅에 다시 켠다. continue 하지 않는다: 소스도 바뀐 릴리스면 아래 일반 경로가 같은 부팅에 이어서 갱신한다.
      if (Object.hasOwn(LEGACY_SEED_SORT, h.id) && before.sort === LEGACY_SEED_SORT[h.id] && h.sort !== before.sort) {
        if (await moveOrgHookSort(h.id, before.sort, h.sort, ctx)) { res.hooks++; before.sort = h.sort; }
      }
      // 기존 행 — 소스가 실제로 달라졌을 때만 갱신.
      //  ⚠ 종전엔 `updated_by='system'`(손 안 댄 시드)까지 요구했다. #1836 에서 시드 훅이 **편집 불가**가 되면서
      //   그 조건은 근거를 잃었다 — 잠금 뒤에는 `updated_by` 가 '조직의 의사'가 아니라 '누가 마지막으로 동기화
      //   버튼을 눌렀나'일 뿐이고, 실제로 그 조건 때문에 우리 dev 는 시드 훅 13개 전부가 갱신 대상에서 빠져
      //   5건이 한 달 낡아 있었다(#1836 실측). 실행 본문은 어차피 effectiveHook 이 코드로 덮으므로, 여기 갱신은
      //   DB 행을 화면·감사와 일치시키는 정리다. updated_by도 보존해야 이 부팅의 기본값 승격이 운영자가 끈 훅을 되살리지 않는다.
      //  #1884 — harness·matcher 도 시드가 정본이다(하네스 개방·툴명 보강이 여기로 내려간다). 종전엔 source_code 만 비교해
      //   `harness: claude → all` 같은 타깃 변경이 **이미 뜬 박스엔 영영 안 닿았다**(코덱스 멤버에게 훅이 안 가는 채로).
      if (before.source_code === h.source_code && before.harness === h.harness && (before.matcher ?? null) === (h.matcher ?? null)) continue;
      await upsertOrgHook({
        id: h.id, label: h.label, harness: h.harness as HookHarness, event: h.event, matcher: h.matcher,
        source_code: h.source_code, timeout_sec: h.timeout_sec, note: h.note, summary: h.summary,
        enabled: h.enabled, sort: h.sort,
      }, ctx, { preserveOrgSettings: true });
      res.hooks++;
    } catch (err) {
      logger.warn({ err, id: h.id }, "디폴트 훅 시딩 실패(건너뜀) — 나머지는 계속");
    }
  }
  // 자동 소환 v2 의 나중 전달 훅 둘(#6183, 2026-12-14) — 매니지드는 v2 가 기본으로 켜져 있어(결정모델) 이 훅도 켠다. 손 안 댄 행만 ·
  //  v2 가 실제로 on 일 때만 · 셀프호스트는 그대로(꺼짐). 위 시드 행을 만든 뒤라야 켤 행이 있다. 규칙은 recall-v2-config promoteDeliverHooks.
  try { res.hooks += await (await import("../../v6/recall-v2-config.js")).promoteDeliverHooks(); }
  catch (err) { logger.warn({ err }, "자동 소환 나중 전달 훅 켜기 실패(건너뜀)"); }

  // ── 하네스 자산/스킬(org_harness_asset) — 신규 삽입 + **손 안 댄 시드는 갱신**(지식과 대칭, #878) ──
  //  종전엔 "없을 때만 삽입(존재가드)"이라, 릴리스로 스킬 본문(절차)을 고쳐도 **이미 뜬 고객 박스는 영원히
  //   옛 본문**을 봤다(지식이 #813 전에 겪은 병과 동형 — 코드가 이름으로 전제하는 스킬 project-closeout 은
  //   코드와 함께 진화해야 한다). 그래서 지식과 같은 "손 안 댄 것만 갱신"으로 통일한다:
  //   · updated_by='system' = 심은 뒤 아무도 안 건드림 → 갱신 안전. 운영자·에이전트가 한 번 편집하면 영구 보존.
  //   · content_hash(assetContentHash — 관리메타 label·sort·enabled 제외)가 달라질 때만 UPDATE(불필요 bump 방지).
  //   · **enabled·target_members 는 SET 에서 제외** — 운영자 토글(마스터킬)·타깃 지정을 재시딩이 되살리지
  //     않도록 보존한다(종전 "없을 때만"이 지키던 축 — 지식엔 없는 축이라 여기서만 명시 보존).
  //  훅(org_hook)도 #905 에서 같은 규약으로 합류했다(위) — 이제 지식·스킬·훅 셋이 동일 시맨틱이다.
  for (const s of DEFAULT_SKILLS) {
    try {
      const contentHash = assetContentHash({ kind: s.kind, harness: s.harness, description: s.description, body: s.body, frontmatter: s.frontmatter });
      const r = await dataStores.agents(itemsPool).query(
        `INSERT INTO org_harness_asset(id, kind, label, harness, description, body, frontmatter, paired_hook_id, enabled, sort, version, content_hash, created_by, updated_at, updated_by)
           VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,1,$11,'system',now(),'system')
         ON CONFLICT (tenant_id, id) DO UPDATE
           SET kind = EXCLUDED.kind, label = EXCLUDED.label, harness = EXCLUDED.harness,
               description = EXCLUDED.description, body = EXCLUDED.body, frontmatter = EXCLUDED.frontmatter,
               paired_hook_id = EXCLUDED.paired_hook_id, sort = EXCLUDED.sort,
               content_hash = EXCLUDED.content_hash, version = org_harness_asset.version + 1, updated_at = now()
         WHERE org_harness_asset.updated_by = 'system'
           AND org_harness_asset.content_hash IS DISTINCT FROM EXCLUDED.content_hash`,
        [s.id, s.kind, s.label, s.harness, s.description, s.body, JSON.stringify(s.frontmatter), s.paired_hook_id, s.enabled, s.sort, contentHash]);
      if (r.rowCount) res.skills++;
    } catch (err) {
      logger.warn({ err, id: s.id }, "디폴트 스킬 시딩 실패(건너뜀) — 나머지는 계속");
    }
  }

  // ── 잠긴 연결 스킬(#4970) — **무조건 코드 판으로 맞춘다**(손 댄 행도). 규칙은 seedLockedSkills 머리말. ──
  try {
    const n = await seedLockedSkills();
    if (n) res.lockedSkills = n;
  } catch (err) {
    logger.warn({ err }, "잠긴 연결 스킬 시딩 실패(건너뜀) — 배포는 코드 판으로 계속된다");
  }

  // ── 지식(knowledge) — 신규는 삽입, **손 안 댄 시드는 갱신**(category-less general) ──
  //
  //  ⚠ 시맨틱 변경(#813): 종전엔 `ON CONFLICT (name) DO NOTHING` 이라 **기존 박스는 영원히 옛 본문**이었다.
  //   실제로 문제가 됐다 — 마무리 루틴에 워크스페이스 회수 스텝을 추가했는데, 이미 뜬 고객 게이트웨이는
  //   그 스텝을 **영영 못 받아** 아무도 회수를 안 하고 디스크가 계속 찼다(그 릭을 막으려고 만든 도구인데).
  //   코드가 이름으로 전제하는 런북(#713)은 **코드와 함께 진화**해야 한다 — 코드는 새 도구를 부르는데
  //   런북은 옛 절차를 가리키면 그 자체가 댕글링이다.
  //
  //  그렇다고 무조건 덮어쓰면 원래 취지(운영자 편집 보존)가 깨진다 → **손 안 댄 것만 갱신**한다:
  //   · `updated_by='system'` = 우리가 심은 뒤 아무도 안 건드림 → 갱신 안전.
  //   · 운영자·에이전트가 한 번이라도 편집하면 updated_by 가 그 사람 id 로 바뀐다 → **그 행은 영구 보존**.
  //   · 본문이 실제로 달라질 때만 UPDATE(불필요한 version bump·감사 노이즈 방지).
  //  스킬(위)은 #878, 훅(맨 위)은 #905 에서 같은 "손 안 댄 것만 갱신"으로 합류했다(둘 다 enabled·target_members 보존).
  //   ⇒ 지식·스킬·훅 셋이 동일 시맨틱 — "신규는 삽입 · 손 안 댄 시드는 갱신 · 편집된 것은 영구 보존".
  for (const k of DEFAULT_KNOWLEDGE) {
    try {
      const r = await dataStores.brain(itemsPool).query(
        `INSERT INTO knowledge(name, title, body_md, injection, provenance, lifecycle, is_wiki, type, updated_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,'system')
         ON CONFLICT (tenant_id, name) DO UPDATE
           SET title = EXCLUDED.title,
               body_md = EXCLUDED.body_md,
               is_wiki = EXCLUDED.is_wiki,
               updated_at = now()
         WHERE knowledge.updated_by = 'system'
           AND (knowledge.body_md IS DISTINCT FROM EXCLUDED.body_md
                OR knowledge.title IS DISTINCT FROM EXCLUDED.title)`,
        [k.name, k.title, k.body_md, k.injection, k.provenance, k.lifecycle, k.is_wiki, k.type]);
      if (r.rowCount) res.knowledge++;
    } catch (err) {
      logger.warn({ err, name: k.name }, "디폴트 지식 시딩 실패(건너뜀) — 나머지는 계속");
    }
  }

  // ── 은퇴 시드 회수(#878) — 시드에서 빠진 지식(예: 스킬로 이동)의 '손 안 댄' 행을 회수한다. ──
  //  "없을 때만/갱신만" 시맨틱은 시드에서 빠진 이름을 prune 하지 않아, 이미 뜬 박스에 옛 행이 orphan 으로
  //   영구 잔존한다(is_wiki 면 WIKI 인덱스·AGENTS 포인터로 계속 노출 = 새 위치와 이중출처). 그래서 명시적
  //   은퇴 목록의 행을 **운영자가 편집하지 않은 것(updated_by='system')만** 회수한다 — 편집분은 그들 자산이라
  //   보존(수동 정리 몫). FK 가 전부 ON DELETE CASCADE(knowledge_category·project_knowledge·activity_knowledge·
  //   knowledge_link)라 정션도 함께 정리된다.
  for (const name of RETIRED_SEED_KNOWLEDGE) {
    try {
      const r = await dataStores.brain(itemsPool).query(`DELETE FROM knowledge WHERE name = $1 AND updated_by = 'system'`, [name]);
      if (r.rowCount) res.knowledgeRetired = (res.knowledgeRetired ?? 0) + r.rowCount;
    } catch (err) {
      logger.warn({ err, name }, "은퇴 시드 지식 회수 실패(건너뜀) — 나머지는 계속");
    }
  }

  if (res.hooks || res.hooksRetired || res.skills || res.knowledge || res.knowledgeRetired || res.lockedSkills) {
    logger.info(res, "디폴트 콘텐츠 시딩(신규=삽입 · 손 안 댄 시드=갱신 · 은퇴 시드=회수)");
  }
  return res;
}

/** 은퇴 시드 훅을 묶음마다 거두고 지운 수를 돌려준다. 남은 행이 없으면 조회 하나와 바꿀 것 없는 갱신 하나로 끝난다. 던지지 않는다. */
async function retireOldSeedHooks(ctx: WriteCtx): Promise<number> {
  let n = 0;
  try {
    const left = new Set((await itemsPool.query(`SELECT id FROM org_hook WHERE id = ANY($1::text[])`, [RETIRED_SEED_HOOKS])).rows.map((r) => String(r.id)));
    for (const group of RETIRED_SEED_HOOK_GROUPS) {
      if (!group.some((id) => left.has(id))) continue;
      try { n += (await retireSeedHooks(group, ctx)).length; }
      catch (err) { logger.warn({ err, group }, "은퇴 시드 훅 회수 실패(건너뜀) — 나머지는 계속"); }
    }
    // 사라진 훅을 짝으로 가리키는 자산 — 가리킴만 지운다. 두면 그 스킬이 «짝훅이 지키는 위험 자산» 으로 남아 다른 워크스페이스 세션에 안 깔린다.
    await dataStores.agents(itemsPool).query(
      `UPDATE org_harness_asset a SET paired_hook_id = NULL
        WHERE a.paired_hook_id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM org_hook h WHERE h.id = a.paired_hook_id)`, [RETIRED_SEED_HOOKS]);
  } catch (err) {
    logger.warn({ err }, "은퇴 시드 훅 회수 실패(건너뜀) — 다음 시딩이 다시 한다");
  }
  return n;
}

/**
 * 잠긴 연결 스킬(#4970) — DB 행을 **무조건 코드 판으로 맞춘다**(손 댄 행도). 바뀐 행 수를 돌려준다(같으면 0 — 멱등).
 *
 *  외부 앱 연결 스킬은 라이블리가 배포하고 조직이 고치지 못한다(connect-skills.ts). 그래서 기본 스킬의 «손 안 댄 것만 갱신»이
 *   아니라 시드 훅(#1836)처럼 코드가 정본이다 — 본문·설명·라벨은 물론 켜짐·대상 구성원까지 코드 값으로 되돌린다(잠긴 스킬엔
 *   조직의 결정이 없다). 판(매니지드/셀프호스트)은 이 게이트웨이의 배포 방식을 따른다.
 *  배포 자체는 이 행에 기대지 않는다 — materializer 응답(org_runner_assets)이 코드 판을 직접 싣는다. 이 행은 관리 화면·감사·
 *   구성원 화면이 같은 것을 보게 맞추는 정리다. 실제로 달라졌을 때만 UPDATE(불필요한 version bump 방지).
 *  seedDefaultContent 와 따로 둔 이유: 이 함수는 잠긴 스킬 행과 그 개인 설정만 만진다 — PG 통합 테스트가 다른 시드(지식·훅)로
 *   공유 테스트 DB 를 더럽히지 않고 이것만 돌릴 수 있게(전체 시딩을 돌렸더니 시드 지식 3건이 뒤 테스트의 미분류 수를 바꿨다).
 */
export async function seedLockedSkills(): Promise<number> {
  let changed = 0;
  for (const s of lockedSkillsNow()) {
    const r = await dataStores.agents(itemsPool).query(
      `INSERT INTO org_harness_asset(id, kind, label, harness, description, summary, body, frontmatter, target_members, paired_hook_id, enabled, sort, version, content_hash, created_by, updated_at, updated_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,NULL,NULL,true,$9,1,$10,'system',now(),'system')
       ON CONFLICT (tenant_id, id) DO UPDATE
         SET kind = EXCLUDED.kind, label = EXCLUDED.label, harness = EXCLUDED.harness, description = EXCLUDED.description,
             summary = EXCLUDED.summary, body = EXCLUDED.body, frontmatter = EXCLUDED.frontmatter,
             target_members = NULL, paired_hook_id = NULL, enabled = true, sort = EXCLUDED.sort,
             content_hash = EXCLUDED.content_hash, version = org_harness_asset.version + 1, updated_at = now(), updated_by = 'system'
       WHERE org_harness_asset.content_hash IS DISTINCT FROM EXCLUDED.content_hash
          OR org_harness_asset.label IS DISTINCT FROM EXCLUDED.label
          OR org_harness_asset.summary IS DISTINCT FROM EXCLUDED.summary
          OR org_harness_asset.sort IS DISTINCT FROM EXCLUDED.sort
          OR org_harness_asset.enabled IS DISTINCT FROM true
          OR org_harness_asset.target_members IS NOT NULL
          OR org_harness_asset.paired_hook_id IS NOT NULL`,
      [s.id, s.kind, s.label, s.harness, s.description, s.summary, s.body, JSON.stringify(s.frontmatter), s.sort, s.content_hash]);
    changed += r.rowCount ?? 0;
  }
  // 잠기기 전에 남은 개인 설정(켜기/끄기)은 이제 아무 뜻이 없다(배포가 무시한다) — 화면이 «내가 꺼 둠»을 보여 주지 않게 정리.
  await dataStores.agents(itemsPool).query(`DELETE FROM org_asset_pref WHERE target_kind = 'harness_asset' AND ref_id = ANY($1::text[])`, [lockedSkillIds()]);
  return changed;
}
