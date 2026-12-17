// connect-helper.ts — 연결 도우미 세션을 알아보는 이름과 갈 곳(#5999 · 2026-12-12 상민 «연결 하나당 세션 하나씩 뜨기보다
//  연결 돕는 에이전트 하나»). 가져오기 문(capabilities/delivery/connect-run.ts)이 이 이름으로 세션을 열고, 세션 대기 알림
//  (awaiting-notifier.ts)이 이 이름으로 알아봐 세션 화면 대신 가져오기로 보낸다 — 사람에게는 가져오기 창이 도우미의 창이다.
//  잎 모듈이다(세션 층이 기능 층을 가져오지 않게).

import { LIV_SUBPATH } from "../org/liv/folder.js";

/** 연결 도우미 세션의 이름. */
export const CONNECT_HELPER_LABEL = "연결 도우미";
/** 연결 도우미가 사람을 기다릴 때 갈 곳 — 세션 화면이 아니라 가져오기. */
export const helperHref = (id: string): string => "#/connect?helper=" + encodeURIComponent(id);
/** 목록 행에 다는 «도우미» 표시의 값(helper 칸) — 화면은 이 값으로 거른다(web/lib/proj-none.ts isHelperSessRow). */
export const CONNECT_HELPER_MARK = "connect";

// 세션이 만들어지고 사람별 기록이 저장되기 전에도 목록과 알림이 먼저 올 수 있다.
// openLivSession의 생성 조건까지 확인한다. 같은 이름을 붙인 일반 세션은 그대로 둔다.
export function isHelperLaunch(s: { kind?: string | null; root_key?: string | null; subpath?: string | null; label?: string | null } | undefined): boolean {
  return s?.kind === "task" && s.root_key === "personal" && s.subpath === LIV_SUBPATH && s.label === CONNECT_HELPER_LABEL;
}

/** (순수) 사람별 기록의 도우미 자리(liv_profile.connect_helper)에서 세션 id 들 — 지금 것 · 지난 것. 빈 값 · 문자 아닌 값은 뺀다. */
export function helperIdsOf(ref: { id?: unknown; ids?: unknown } | null | undefined): string[] {
  const out = new Set<string>();
  if (ref && typeof ref.id === "string" && ref.id) out.add(ref.id);
  if (ref && Array.isArray(ref.ids)) for (const x of ref.ids) if (typeof x === "string" && x) out.add(x);
  return [...out];
}

/**
 * (순수) 기록 목록에서 도우미의 줄을 알아보는 열쇠 — 그 박스들이 돌린 대화 uuid **와 박스 id 자체**.
 *  대화 연결(org_session_conv)이 아직 안 쌓였거나(첫 대화 전에 멈춘 박스) 박스 id 가 그대로 기록 줄의 id 인 줄도 잡는다(격리 리뷰 2026-12-12).
 */
export function helperLogKeys(boxIds: readonly string[], convs: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const x of convs) if (typeof x === "string" && x) out.add(x);
  for (const x of boxIds) if (typeof x === "string" && x) out.add(x);
  return out;
}

/**
 * (순수) 목록 행에 «도우미» 표시를 단다 — keyOf(행)가 ids 에 든 행만. 단 행 수를 돌려준다.
 *  세션 목록(라이브 박스)은 박스 id 로, 기록 목록(박스가 정리돼 대화 기록만 남은 줄)은 그 박스들이 돌린 대화 uuid 로 단다.
 */
export function markHelperRows<T extends object>(rows: T[], ids: ReadonlySet<string>, keyOf: (r: T) => unknown): number {
  let n = 0;
  for (const r of rows) {
    const k = keyOf(r);
    if (typeof k === "string" && ids.has(k)) { (r as T & { helper?: string }).helper = CONNECT_HELPER_MARK; n++; }
  }
  return n;
}
