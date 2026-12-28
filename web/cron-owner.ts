// cron-owner.ts — 크론 잡의 '주인 화면' 한 곳(#1618 후속).
//
//  왜 필요한가: 크론 액션 20종 중 절반 이상이 **다른 화면에 주인이 있다**. 증류 잡은 [수집 · 증류]의 증류 업무 설정이,
//   수집 싱크는 수집기가, 미리보기 회수는 [미리보기]가 소유한다. 그런데 [자동화]의 예약 목록은 그 사실을
//   말하지 않아서, 목록에서 증류 잡을 본 사람은 "여기서 고쳐도 되나, 전용 화면이 따로
//   있나"를 알 수 없었다. 반대로 주인 화면만 아는 사람은 목록에 그 잡이 왜 또 있는지 모른다.
//
//  왜 '이관'이 아니라 '표기'인가: 예약 목록은 임의 액션으로 잡을 만드는 **저수준 도구**라 없앨 수 없고
//   (도메인맵 6종·범용 3종은 주인 화면이 아예 없다), 파이프라인 잡만 빼면 '전체 예약을 한눈에'가 깨진다.
//   그래서 양쪽에 두되 **어느 쪽이 정본인지 화면이 말하게** 한다.
//
//  ⚠ 이 표가 유일한 출처다. 화면마다 따로 적으면 자동화 목록과 단계 카드가 서로 다른 말을 하게 되고,
//   그건 아무 말도 안 하는 지금보다 나쁘다(사람이 둘 중 뭘 믿을지 판단해야 한다).
//  ⚠ 새 액션을 CRON_ACTION_ALLOWLIST 에 추가할 때 주인 화면이 있으면 여기도 한 줄 늘린다. 없으면 그냥 둔다 —
//   **주인이 없는 것을 억지로 만들지 마라.** 그 잡은 예약 목록이 곧 주인이다.

import { CTX_TAB } from './lib/ctx-names.js';   // #4233 앱 · 탭 이름은 한 곳에서

export interface CronOwner {
  /** 사람이 읽는 자리 이름. 화면 라벨 그대로(내부 키·액션명 금지). «○○ 열기» 단추가 된다. */
  label: string;
  /** 그 화면으로 가는 해시 경로. 없으면 이 화면 안(다른 탭)이라 링크가 무의미한 경우. */
  href?: string;
  /** 그 화면에서 하면 무엇이 더 나은지. 왜 굳이 옮겨 가는지 한두 문장으로. */
  why: string;
}

const DISTILL: CronOwner = { label: CTX_TAB.distill, href: '#/context/knowledge/distillers', why: '무엇을 어떤 기준으로 정리할지는 증류 업무 설정에서 정합니다. 밀린 자료도 그 화면에서 함께 봅니다.' };
const CLASSIFY: CronOwner = { label: CTX_TAB.distill, href: '#/context/distill', why: '어떤 기준으로 카테고리를 붙일지는 증류 업무 설정에서 정합니다. 카테고리가 없는 지식의 수도 그 화면에서 함께 봅니다.' };
// 액션 → 주인 화면. 여기 없는 액션은 주인이 없다(예약 목록이 곧 주인).
const OWNERS: Record<string, CronOwner> = {
  // 수집 — 잡의 주인은 '수집기' 자체다. 수집기를 켜면 서버가 싱크 잡을 만들고 켜며, 끄면 같이 멈춘다
  //  (syncCollectorJob). 그래서 이 잡만 손으로 끄면 '수집기는 켜져 있는데 싱크는 안 도는' 어긋난 상태가 된다.
  //  ⚠ 단 그 짝은 **현행 수집기 잡(`collector-<id>`)에만** 성립한다 — 구 커넥터 축(`sync-<시스템>`)은
  //   수집기가 아니라 org_connector 가 소유하므로 같은 문장을 붙이면 거짓말이 된다(아래 cronOwner 가 가른다).
  connector_sync: { label: CTX_TAB.sources, href: '#/context/sources/collectors', why: '수집기를 켜고 끄면 이 예약도 함께 켜지고 꺼집니다. 이 예약만 끄면 수집기는 켜져 있는데 자료를 가져오지 않습니다.' },
  connector_push: { label: CTX_TAB.sources, href: '#/context/sources/collectors', why: '라이블리에서 고친 내용을 외부 앱으로 보냅니다. 어떤 앱과 연결했는지는 수집기 설정에서 봅니다.' },
  // 증류·분류·관리 — 단계 화면의 [언제 도나] 카드가 만들기·켜고끄기·주기·의뢰자를 함께 다룬다.
  distill_sources: DISTILL,
  distill_sources_headless: DISTILL,
  //  #4194 — 옛 「분류기」 는 증류기의 카테고리 붙이기 레인이다. 그 절은 증류기 탭 아래에 있다.
  classify_knowledge: CLASSIFY,
  classify_knowledge_headless: CLASSIFY,
  run_managers: { label: CTX_TAB.checks, href: '#/context/checks/managers', why: '무엇을 점검할지는 점검 설정에서 정합니다. 찾아낸 것도 그 화면에서 함께 봅니다.' },
  // 위키 아웃바운드 — 지식이 외부(노션 피드)로 나가는 경로. 발행 게이트(카테고리 매핑)가 그 화면에 있다.
  //  ⚠ 이건 '수집 · 증류 ▸ 전달'로 옮기지 않기로 했다(2026-08-12) — 전달은 '지식이 AI 에게 닿는 경로'로
  //   좁게 두고, 사람·외부 도구로 나가는 경로는 데이터 연결에 남긴다.
  wiki_push: { label: '노션 내보내기', href: '#/system/feed-targets', why: '어떤 카테고리를 노션의 어디로 보낼지는 노션 내보내기에서 정합니다. 정한 것이 없으면 이 예약은 아무것도 보내지 않습니다.' },
  preview_reconcile: { label: '미리보기', href: '#/system/preview-envs', why: '이 예약이 끄는 미리보기의 목록은 미리보기에서 봅니다.' },
  // 상시 세션 keep-alive — 주인은 이 화면의 다른 탭이다. 링크 대신 자리만 알려준다.
  ensure_managed_sessions: { label: '항상 켜 두는 AI', why: '확인할 AI의 목록은 옆의 [항상 켜 두는 AI]에 있습니다. 등록한 AI가 없으면 이 예약은 아무 일도 하지 않습니다.' },
};

/**
 * 이 잡을 소유한 화면. 없으면 null(= 예약 목록이 곧 주인 — 도메인맵·범용 잡).
 *
 * jobId 를 함께 받는 이유: **같은 액션에 두 계보가 있는 경우**가 있다. `connector_sync` 는 현행
 *  수집기 소유(`collector-<id>`)와 구 커넥터 축(`sync-<시스템>`)이 같은 액션을 쓴다. 화면은 같지만
 *  '왜 거기서 하냐'는 다르다 — 구 방식 잡은 수집기와 짝지어져 있지 않아서 "수집기를 켜고 끄면 함께
 *  맞춰진다"가 거짓이 된다. 액션만 보고 한 문장을 붙이면 그 거짓이 화면에 뜬다(실측: sync-clickup 행).
 */
export function cronOwner(action: string | null | undefined, jobId?: string | null): CronOwner | null {
  const base = (action && OWNERS[action]) || null;
  if (!base) return null;
  if (action === 'connector_sync' && jobId && !/^collector-\d+(-full)?$/.test(jobId)) {
    return { ...base, why: '수집기가 생기기 전의 방식으로 만든 예약이라 수집기를 켜고 꺼도 바뀌지 않습니다. 지금 쓰는 수집기는 수집기 설정에서 봅니다.' };
  }
  return base;
}
