// 세션 찾기와 좌측 목록의 세션 줄 키 — 한 세션의 **여러 이름**을 한 자리에서 다룬다 (#6123).
//
//  세션은 이름이 여럿이다: 박스 id · 중앙 기록 id(대화 uuid — 실행 중인 줄에 접히면 그 줄의 logId) · 되살리기 전 옛 박스 id(altIds).
//   세션 주소(#/s/<id>)는 그중 어느 이름으로든 열린다 — 통합검색의 대화 결과와 대화 링크는 대화 uuid 로 연다.
//
//  findSessIn 은 views.ts 에 있던 «세션 찾기의 단일 규칙» 을 그대로 옮긴 것이다(views.ts 는 이걸 다시 내보낸다 — 사본이 아니다).
//   ⚠ 사본을 두지 마라: 한쪽만 altIds 를 모르면 옛 주소가 «못 찾음» 으로 떨어지거나 남의 세션으로 간다.
//
//  sessRowKey — 좌측 목록 줄 키는 종전에 **주소의 id 를 그대로** 썼다(main.ts sideRowKey). 실측(2026-12-12 상민님 신고):
//   대화 uuid 주소로 연 창이 «오늘» 묶음에 한 줄을 따로 세우고, 같은 세션의 실행 줄은 «지금 볼 것» 에 박스 id 로 서서 **같은 세션이
//   두 줄**이었다. 새로 고쳐도 그 창이 되살아나 계속 남았고, 그 줄의 ✓ 는 줄이 다시 찾아 쓰는 실행 중인 세션을 목록에서 내리고
//   태스크를 끝냈다. ⇒ 주소의 id 로 세션을 찾을 수 있으면 그 세션 줄의 정본 id 로 접는다. 못 찾으면(목록이 아직 없다 · 모르는 id)
//   주소의 id 그대로 — 종전 그대로다.

/** 세션 찾기에 필요한 이름들 — 정본 id · 접힌 기록 id · 접힌 옛 박스 id. */
export interface SessNames {
  id: string;
  logId?: string | null;
  altIds?: readonly string[] | null;
}

/** 세션 찾기의 **단일 규칙** — 박스 id · 중앙 기록 id(uuid) · 접힌 옛 박스 id 셋 다 받는다. 정본 id 가 먼저다. */
export function findSessIn<T extends SessNames>(sessions: readonly T[], id: string): T | undefined {
  return sessions.find((x) => x.id === id)
    || sessions.find((x) => x.logId === id)
    || sessions.find((x) => (x.altIds || []).includes(id));
}

/** 좌측 목록의 세션 줄 키 — 주소의 id 를 그 세션 줄의 정본 id 로 접는다(머리말). find 는 지금 목록으로 찾는 함수다. */
export function sessRowKey(id: string, find: (id: string) => { id: string } | null | undefined): string {
  const raw = String(id || '');
  const s = raw ? find(raw) : undefined;
  return 'sess:' + (s && s.id ? s.id : raw);
}
