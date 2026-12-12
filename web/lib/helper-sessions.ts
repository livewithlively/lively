// helper-sessions.ts — 연결 도우미 세션 id 를 아는 자리(#5999 · 2026-12-12 상민 «대화 세션이 사이드바에 덜렁 뜬다»).
//  셸(main.ts loadData)이 세션 목록을 읽을 때마다 채운다. 도우미 세션은 사이드바 · 목록에 세우지 않고 가져오기 창이 그 창이라,
//  그 세션을 가리키는 길(브라우저 넘기기 알림 등)은 세션 화면(#/s/<id>) 대신 가져오기(#/connect)로 보낸다.
//  잎 모듈이다 — 무엇도 가져오지 않는다(브라우저 호스트처럼 셸 밖에서 도는 층도 부를 수 있게).

const ids = new Set<string>();

/** 지금 아는 도우미 세션을 갈아 끼운다(세션 목록을 새로 읽을 때마다). */
export function setHelperSessions(list: Iterable<string>): void {
  ids.clear();
  for (const id of list) if (typeof id === 'string' && id) ids.add(id);
}

/** 이 세션이 연결 도우미인가 — 모르면(아직 목록을 못 읽었다) false. */
export function isHelperSession(id: string | null | undefined): boolean {
  return !!id && ids.has(id);
}

/** 그 세션으로 가는 주소 — 도우미면 가져오기, 아니면 세션 화면. */
export function sessionRoute(id: string): string {
  return isHelperSession(id) ? '#/connect' : '#/s/' + encodeURIComponent(id);
}
