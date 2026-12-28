// lib/sess-file-fallback.ts — 뷰어가 **세션 폴더의 파일**을 못 읽었을 때의 판정(순수 — 시험 대상, #5869).
//
//  노드 세션의 파일은 노드에서 직접 읽는다(게이트웨이의 프로젝트 사본은 Stop 훅이 올릴 때까지 늦다 — v2/panes.ts openOut).
//  그런데 그 길은 **세션이 살아 있을 때만** 열린다: 끝난 세션 · 다시 이어 번호가 바뀐 세션의 파일 API 는 404(session-gone)를 준다.
//  종전 뷰어는 그 자리에서 «파일을 읽지 못했어요» 한 줄로 끝났다(원준 2026-12-02 «눌러서 열어보려고 해도 … 왜이러냐») —
//  파일은 프로젝트 자료에 멀쩡히 올라가 있었는데도. 그래서
//   ① 프로젝트 사본의 자리(alt)를 알면 그리로 넘어가고(sessFallbackPath),
//   ② 넘어갈 자리가 없으면 왜 못 읽는지와 다음 할 일을 말한다(viewerFailText).

/** 세션 폴더에서 못 읽었을 때 넘어갈 프로젝트 자료 경로 — 읽혔으면(ok) · 자리를 모르면 · 프로젝트 없는 화면이면 null. */
export function sessFallbackPath(a: { ok: boolean; alt: string | null | undefined; projectId: number }): string | null {
  if (a.ok) return null;
  const alt = typeof a.alt === 'string' ? a.alt : '';
  if (!alt || !(a.projectId > 0)) return null;
  //  뷰어로 들어가는 경로다 — 빈 마디 · `.` · `..` · 맨 앞 `/` 는 받지 않는다(lib/path-open safeRel 과 같은 규칙).
  if (alt.startsWith('/') || alt.split('/').some((x) => x === '' || x === '.' || x === '..')) return null;
  return alt;
}

/** 뷰어가 못 읽었을 때 보여 줄 한 줄. status 0 = 응답 자체를 못 받았다(연결 끊김 · 노드 무응답). */
export function viewerFailText(a: { status: number; session: boolean }): string {
  if (!a.status) return a.session
    ? '파일을 불러오지 못했습니다. 이 세션이 실행되는 컴퓨터가 응답하지 않습니다. 그 컴퓨터가 켜져 있는지 확인하고 다시 눌러 주세요.'
    : '파일을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.';
  if (a.session && (a.status === 404 || a.status === 410)) {
    return '이 세션이 끝났거나 다시 이어져서 세션 폴더의 파일을 바로 읽을 수 없습니다. 세션을 다시 연 뒤 눌러 보거나, [자료] 칸에서 파일을 찾아 여세요.';
  }
  if (a.status === 401 || a.status === 403) return '이 파일을 볼 권한이 없습니다.';
  if (a.status === 404) return '이 파일이 그 위치에 없습니다. 지웠거나 옮겼습니다.';
  return '파일을 읽지 못했습니다 (' + a.status + ').';
}
