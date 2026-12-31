// #6933. 설치와 사용 가능 여부는 /me가 판정한다. 이 표는 앱의 화면과 옛 주소만 연결한다.
// 설치한 일반 앱의 이름이나 #/open, #/i, 동의 주소는 화면 키로 해석하지 않는다.
import { CTX_APP_NAME, CTX_OLD_NAMES } from './ctx-names.js';

export interface ProductAccess {
  product_apps?: { id: string; enabled: boolean; modules: Record<string, boolean> }[];
  developer_preview?: boolean;
}

export interface ProductSection {
  screen: string;
  title: string;
  href: string;
  terms?: readonly string[];
  /** 메뉴 한 칸에 모으는 이름과 그 안에서 고르는 보기. */
  group?: string;
  view?: string;
}

export interface ProductView {
  id: string;
  key: string; // 화면, 숨김과 고정에 쓰던 키를 유지한다.
  title: string;
  sections: readonly ProductSection[];
}

export const productViews: readonly ProductView[] = [
  { id: 'company-brain', key: 'knowledge', title: '컴퍼니 브레인', sections: [
    { screen: 'knowledge', title: '지식', href: '#/app/knowledge', terms: ['위키', 'WIKI'] },
    { screen: 'sources', title: '자료', href: '#/sources', terms: ['원문', '출처'] },
    { screen: 'taxonomy', title: '분류', href: '#/taxonomy', terms: ['분류체계', '카테고리', '분류 편집', '분류 체계'] },
    { screen: 'context', title: CTX_APP_NAME, href: '#/context', terms: [...CTX_OLD_NAMES, '수집기', '증류기'] },
    { screen: 'context', title: '세션 기록', href: '#/context/records', terms: ['지식 회수', '기록된 지식'] },
    { screen: 'context', title: '지식 소환', href: '#/context/recall', terms: ['세션 전달', '지식 검색', '자동 소환', '주입'] },
  ] },
  { id: 'agent-record', key: 'agents', title: '에이전트', sections: [
    { screen: 'agents', title: '에이전트', href: '#/agents', terms: ['담당', '업무', '호출 규칙', '기억'] },
    { screen: 'terminal', title: '세션 목록', href: '#/app/terminal', terms: ['대화 목록'], group: '세션', view: '목록' },
    { screen: 'sessions', title: '세션 이력', href: '#/app/sessions', terms: ['대화 찾기', '작업 일지', '대화 기록'], group: '세션', view: '이력' },
    { screen: 'archive', title: '지난 세션', href: '#/archive', terms: ['아카이브', '보관함', '치운 세션'], group: '세션', view: '지난 세션' },
    { screen: 'automation', title: '자동화', href: '#/automation', terms: ['예약', '스케줄', '예약 실행', '크론', '상시 세션', '상시 에이전트', '항상 켜 두는 AI'] },
    { screen: 'agents', title: '승인 요청', href: '#/agents/inbox' },
    { screen: 'agents', title: '공통 설정', href: '#/agents?tab=defaults', terms: ['실행 안내문', '리더', '실행 설정'] },
  ] },
  { id: 'projects', key: 'projects2', title: '프로젝트', sections: [
    { screen: 'projects2', title: '프로젝트', href: '#/app/projects2', terms: ['과업', '태스크'] },
    { screen: 'agile', title: '계획', href: '#/agile', terms: ['애자일', '스프린트', '주간 계획', 'OKR'] },
    { screen: 'agile', title: '스크럼', href: '#/agile/scrum' },
    { screen: 'agile', title: '회고', href: '#/agile/retro' },
    { screen: 'agile', title: '백로그', href: '#/agile/backlog' },
  ] },
];

const owners = new Map(productViews.flatMap(p => [p.id, ...p.sections.map(s => s.screen)].map(screen => [screen, p] as const)));
// 독립 화면 키와 실제 렌더러의 패키지 이름이 다른 두 경우도 같은 설치·권한을 따른다.
owners.set('distill', owners.get('context')!);
owners.set('ai-session', owners.get('sessions')!);
export function viewOf(screen: string): ProductView | undefined {
  return owners.get(screen);
}

/** 앱을 연 셸은 실제 제품을 넘긴다. 통합 휴지통·개발 미리보기는 별도 제품으로 등록하지 않는다. */
export function rendererOwner(id: string, route: string): string {
  if (id === 'trash') return productLocation(route)?.view.id || id;
  if (id === 'passwords') return 'browser';
  return viewOf(id)?.id || id;
}

const modules = new Map([
  ['context', 'distill'], ['terminal', 'ai-session'], ['sessions', 'ai-session'],
  ['knowledge', 'company-brain'], ['projects2', 'projects'],
]);

// 구판 /me 응답에서는 기존 메뉴 권한과 개별 스위치를 따른다. 개발 미리보기는 서버가 명시한 경우만 허용한다.
export function productOn(me: ProductAccess | null, screen: string): boolean {
  if (screen === 'previews') return me?.developer_preview === true;
  const id = rendererOwner(screen, '');
  if (!Array.isArray(me?.product_apps)) return true;
  const item = me.product_apps.find(p => p.id === id);
  if (!item) return !viewOf(screen) && !['dashboard', 'connect', 'learn', 'browser', 'builder', 'passwords'].includes(screen);
  // 암호 관리의 켬·끔은 웹 브라우저와 별개다.
  return (item.enabled === true || screen === 'passwords') && item.modules?.[modules.get(screen) || screen] !== false;
}

/** 전달 설정, 세션 기록, 지식 소환은 수집 · 증류를 꺼도 쓴다. */
export function routeOn(me: ProductAccess | null, route: string): boolean {
  return productOn(me, /^#\/context\/(?:deliver|records|recall)(?:[/?]|$)/.test(route) ? 'company-brain' : routeScreen(route));
}

export function matchedSection(sections: readonly ProductSection[], query: string): ProductSection | undefined {
  const q = query.toLowerCase().trim();
  if (!q) return undefined;
  const terms = (s: ProductSection) => [s.title, ...s.terms || []].map(t => t.toLowerCase());
  return sections.find(s => terms(s).includes(q)) || sections.find(s => terms(s).some(t => t.includes(q)));
}

/** 홈·열린 세션과 설치 앱 인스턴스에는 제품 메뉴를 덧붙이지 않는다. */
export function routeScreen(route: string): string {
  const [path] = route.split('?');
  const [page, sub] = path.replace(/^#\//, '').split('/');
  if (page === 'app') return sub === 'web' ? 'browser' : sub || '';
  if (page === 'dashboard') return ''; // 대시보드 앱은 #/app/dashboard, 옛 #/dashboard는 홈이다.
  if (page === 'k' || page === 'k-edit') return 'knowledge';
  if (page === 'f') return 'sources';
  if (page === 'projects') return 'projects2';
  return page;
}

export function scopedTrash(key: string): ProductSection | undefined {
  const view = viewOf(key);
  const trash = view && trashEntry(view.key);
  if (!view || !trash) return undefined;
  return { screen: 'trash', title: '휴지통', href: trash.href + '&app=' + view.id };
}

export function productLocation(route: string): { view: ProductView; section: ProductSection } | null {
  if (!route.startsWith('#/')) return null;
  const screen = routeScreen(route);
  const [path, raw] = route.split('?');
  const params = new URLSearchParams(raw);
  const view = viewOf(screen === 'trash' ? params.get('app') || '' : screen);
  if (!view) return null;
  if (screen === 'trash') {
    const section = scopedTrash(view.key);
    return section && view.id === params.get('app') ? { view, section } : null;
  }
  const clean = path.replace(/^#\/app\//, '#/');
  const canonical = clean === '#/agents' && params.get('tab') === 'defaults' ? '#/agents?tab=defaults' : clean;
  const section = view.sections.find(s => s.href === canonical) ||
    view.sections.find(s => s.screen === screen) || view.sections[0];
  return { view, section };
}

// 목록에서는 통합 앱이나 고른 메뉴 이름을 쓴다. 세션·문서·업무를 연 탭은 개별 제목을 유지한다.
export function productTabTitle(route: string): string | undefined {
  const location = productLocation(route);
  if (!location) return;
  const { view, section } = location;
  const [path] = route.split('?');
  if (section.screen === 'trash') return view.title + ' ' + section.title;
  if (view.id === 'company-brain' && (path === '#/app/' + view.id || path === '#/app/' + view.key)) return view.title;
  if (path === '#/agents') return section.href === '#/agents?tab=defaults' ? section.title : undefined;
  if (section.href === path && ['context', 'terminal', 'sessions', 'agents'].includes(section.screen)) {
    return section.title;
  }
}

const entries = new Map([
  ['works', '#/'], ['company-brain', '#/app/knowledge'], ['agent-record', '#/agents'], ['projects', '#/app/projects2'],
  ['browser', '#/open/browser'],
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
    case 'taxonomy': return { href: '#/trash?tab=category', name: '분류 휴지통' };
    case 'company-brain': case 'knowledge': return { href: '#/trash?tab=know', name: '지식 휴지통' };
    case 'agent-record': case 'agents': case 'sessions': case 'terminal': case 'archive':
      return { href: '#/trash?tab=sess', name: '세션 휴지통' };
    default: return null;
  }
}
