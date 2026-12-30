// #6933. 대표키는 기존 화면으로 들어가는 주소다. 설치 앱의 #/open, #/i 또는 동의 경로에는 적용하지 않는다.
const entries = new Map([
  ['works', '#/'], ['company-brain', '#/app/knowledge'], ['agent-record', '#/agents'], ['projects', '#/app/projects2'],
]);

export function productEntry(segs: readonly string[], params?: URLSearchParams): string | null {
  if (segs.length !== 2 || segs[0] !== 'app') return null;
  const entry = entries.get(segs[1]);
  if (!entry) return null;
  const query = params?.toString();
  return entry + (query ? '?' + query : '');
}

// 통합 휴지통의 각각의 원본 탭. 이름이 같은 고객 앱은 이 표를 사용하지 않는다.
export function trashEntry(screen: string): { href: string; name: string } | null {
  switch (screen) {
    case 'projects': case 'projects2': case 'agile': return { href: '#/trash?tab=proj', name: '프로젝트 휴지통' };
    case 'sources': return { href: '#/trash?tab=src', name: '자료 휴지통' };
    case 'company-brain': case 'knowledge': return { href: '#/trash?tab=know', name: '지식 휴지통' };
    case 'agent-record': case 'agents': case 'sessions': case 'terminal': case 'archive':
      return { href: '#/trash?tab=sess', name: '세션 휴지통' };
    default: return null;
  }
}
