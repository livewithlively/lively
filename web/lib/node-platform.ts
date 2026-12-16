// web/lib/node-platform.ts — 실행 노드의 OS(platform) 기억.
//
//  세션 목록의 node 배지는 id/name/online 만 실을 때가 있다(#6404 실측 · platform null).
//  /api/ui/nodes · terminal/config 의 nodes 에는 platform(win32/darwin/…)이 있으므로, 그 표를
//  여기 한곳에 모아 세션 제목 규칙(Windows 만 pane 제외)이 첫 렌더·갱신·복원 행에서 같은 값을 읽게 한다.
//  브라우저 OS·PC 이름 패턴으로 추측하지 않는다 — 실행 노드가 보고한 process.platform 만 쓴다.

const byId = new Map<string, string>();

/** 노드 목록에서 platform 을 기억한다. 빈·모름은 지우지 않는다(직전 값을 지워 회귀하지 않게). */
export function rememberNodePlatforms(nodes: ReadonlyArray<{ id?: string | null; platform?: string | null }> | null | undefined): void {
  for (const n of nodes || []) {
    const id = String(n?.id || '').trim();
    const p = String(n?.platform || '').trim();
    if (id && p) byId.set(id, p);
  }
}

/** 기억된 실행 노드 platform. 없으면 null(모름 — 추측하지 않는다). */
export function nodePlatformOf(nodeId: string | null | undefined): string | null {
  const id = String(nodeId || '').trim();
  return id ? (byId.get(id) || null) : null;
}

/** Windows 실행 노드인가 — win32 만 참. 대소문자 무시. 모름·다른 OS 는 거짓. */
export function isWinNodePlatform(platform: string | null | undefined): boolean {
  return String(platform || '').trim().toLowerCase() === 'win32';
}

/** 시험·재시작용 — 기억 표를 비운다. */
export function clearNodePlatforms(): void {
  byId.clear();
}
