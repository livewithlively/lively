// 프로젝트에 연결되지 않은 세션은 실행 모드에 따라 이유를 말한다.
export type SessionLivelyMode = 'normal' | 'readonly' | 'incognito';

export function sessionLivelyMode(raw: { livelyMode?: unknown } | null | undefined): SessionLivelyMode {
  return raw?.livelyMode === 'incognito' ? 'incognito'
    : raw?.livelyMode === 'readonly' ? 'readonly' : 'normal';
}

export function unassignedSessionCopy(mode: SessionLivelyMode): { title: string; detail: string } {
  if (mode === 'readonly') return { title: '읽기 전용 세션', detail: '읽기 전용 세션이라 할당된 프로젝트가 없습니다.' };
  if (mode === 'incognito') return { title: '인코그니토 세션', detail: '인코그니토 세션이라 프로젝트를 연결하지 않았습니다.' };
  return { title: '프로젝트 없는 세션', detail: '아직 어느 프로젝트에도 연결되지 않았습니다.' };
}
