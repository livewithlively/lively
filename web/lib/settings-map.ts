// lib/settings-map.ts: 새 셸 [전체 설정]의 정보구조와 옛 주소 풀이(#6702, 원준 2026-12-23). **잎 모듈**(import 0), 순수 판정.
//
//  무엇을 정하나
//   ① 메뉴 13개: 개인 2 · 워크스페이스 6 · 관리 5. [나] 창과 겹치는 일곱(프로필 · 계정 · 사용량 · 화면 · 알림 · AI 계정 ·
//      AI 개인화)은 [나] 창에만 둔다(원준 2026-12-23). 여기서는 찾기에서만 그 창을 가리킨다.
//   ② 메뉴마다 어떤 관리 패널(admin-shell registerPanel 의 키)을 펴는가. 패널의 내용과 저장 경로는 그대로다.
//   ③ 옛 주소(#/system/<키>)가 이제 어디인가. 북마크 · 문서 · 화면 안 링크가 계속 열려야 한다.
//
//  권한은 여기서 판정하지 않는다. 조각마다 «어느 관리 화면의 규칙을 따르나»(gate)만 적고, 판정은 admin-shell sectionHidden 이 한다.
//   규칙이 두 벌이 되면 한쪽만 고쳐진다.

export type SettingsMenuKey =
  | 'skill' | 'pc'
  | 'general' | 'inject' | 'members' | 'teams' | 'record' | 'nodes'
  | 'login' | 'tools' | 'assets' | 'audit' | 'server';
export type SettingsGroupKey = 'me' | 'space' | 'admin';
/** [나] 창의 칸(v2/me-modal.ts SecKey 가운데 찾기 · 옛 주소가 가리키는 것). */
export type SettingsMeTab = 'profile' | 'account' | 'usage' | 'look' | 'notify' | 'aiacct' | 'ai' | 'secret';

export interface SettingsPart {
  /** 관리 패널의 키(registerPanel). '@' 로 시작하면 패널이 아니라 v2/settings.ts 가 직접 그리는 칸이다. */
  key: string;
  label: string;
  /** 권한과 배포 규칙을 빌려 올 관리 화면의 키. null 이면 모두에게 보인다. */
  gate: string | null;
  /** gate 를 지난 뒤 한 번 더 보는 권한. 한 관리 화면 안에서도 탭마다 달랐던 것을 그대로 옮겼다. */
  cap?: 'edit' | 'runtime';
  /** 찾기에서만 쓰는 말(옛 이름 · 안에 든 설정 이름). 화면에는 안 보인다. */
  aka: readonly string[];
}
export interface SettingsMenu {
  key: SettingsMenuKey;
  label: string;
  group: SettingsGroupKey;
  /** 목록에 마우스를 올리면 뜨는 한 줄. */
  tip: string;
  /** 화면 제목 옆 ? 를 누르면 펼치는 설명. 빈 글이면 ? 도 없다. */
  hint: string;
  /** 조각이 여럿일 때 어떻게 펴나. tabs = 하나씩, stack = 위에서 아래로 모두. */
  layout: 'tabs' | 'stack';
  parts: readonly SettingsPart[];
}

export const SETTINGS_GROUPS: ReadonlyArray<{ key: SettingsGroupKey; label: string; tip: string }> = [
  { key: 'me', label: '개인', tip: '나에게만 적용' },
  { key: 'space', label: '워크스페이스', tip: '모두에게 적용' },
  { key: 'admin', label: '관리', tip: '관리자 전용' },
];

export const SETTINGS_MENUS: readonly SettingsMenu[] = [
  { key: 'skill', label: '내 스킬', group: 'me', layout: 'tabs', tip: '내 AI가 쓸 스킬을 켜고 끄고 팀과 나누기',
    hint: '나에게만 적용됩니다. 다음에 여는 AI부터 적용됩니다. 팀이 필수나 금지로 정한 항목은 여기서 바꿀 수 없습니다.',
    parts: [{ key: 'me-assets', label: '내 스킬', gate: 'me-assets', aka: ['내 스킬 · 훅', '내가 받은 스킬', '팀원이 공유한 스킬', '팀 스킬', '스킬 공유', '훅', '자동 실행', '서브에이전트', '커맨드', '끄기', '컴퓨터별 라이블리 연결'] }] },
  { key: 'pc', label: '내 컴퓨터', group: 'me', layout: 'tabs', tip: '라이블리에 연결한 내 컴퓨터',
    hint: '',
    parts: [{ key: 'me-nodes', label: '내 컴퓨터', gate: 'me-nodes', aka: ['노드', '노트북', '서버 연결', '컴퓨터 추가', '공유', '허용한 사람', '연결 해제'] }] },

  { key: 'general', label: '일반', group: 'space', layout: 'stack', tip: '워크스페이스 이름과 기본 설정',
    hint: '',
    parts: [
      { key: '@name', label: '이름과 아이콘', gate: null, aka: ['워크스페이스 설정', '아바타', '워크스페이스 이름', '색'] },
      { key: 'profile', label: '조직 정보', gate: 'profile', aka: ['조직 이름', '표시명', '게이트웨이 주소', '접속 주소', '시간대', '언어'] },
      { key: 'ui', label: '기본 화면', gate: 'ui', aka: ['클래식 화면', '새 화면', '셸'] },
      { key: '@update', label: '자동 업데이트', gate: null, aka: ['라이블리 자동 업데이트', '키트 자동 업데이트', '최신 버전', '셀프 업데이트'] },
      { key: '@transfer', label: '지식 내보내기와 가져오기', gate: null, cap: 'edit', aka: ['워크스페이스 간 옮기기', '지식 내보내기', '지식 가져오기', '이전'] },
      { key: '@links', label: '연결한 팀', gate: null, aka: ['팀 워크스페이스 연결', '팀으로 올리기', '승격', '승인 대기'] },
      { key: 'app-archives', label: '앱 보관', gate: 'app-archives', aka: ['앱이 쓰지 않는 표', '앱 폴더', '보관 비우기', '되돌리기'] },
    ] },
  { key: 'inject', label: 'AI 주입 문구', group: 'space', layout: 'stack', tip: 'AI 세션에 자동으로 넣는 글', hint: '',
    parts: [{ key: '@inject', label: 'AI 주입 문구', gate: null, aka: ['세션 주입', '메모', '사용 설명서', '기록 요청', '알려주기', '자동으로 하는 일', '세션 시작', '응답을 마칠 때', '실행 안내문', '목적별 안내문', '작업 중', 'AI 주입기 설정', '컴퍼니 브레인'] }] },
  { key: 'members', label: '구성원', group: 'space', layout: 'stack', tip: '사람 초대와 권한', hint: '',
    parts: [
      { key: '@invite', label: '초대', gate: 'members', aka: ['초대 보내기', '다시 보내기', '공동 관리자', '내보내기'] },
      { key: 'members-list', label: '구성원 목록', gate: 'members', aka: ['명부', '이름', '닉네임', '이메일', '역할', '권한', '비밀번호 초기화', '구성원 제거', '옛 권한 전환'] },
    ] },
  { key: 'teams', label: '팀', group: 'space', layout: 'tabs', tip: '팀 만들기와 팀원',
    hint: '',
    parts: [{ key: 'teams', label: '팀', gate: 'members', aka: ['새 팀', '팀원', '리드', '팀 charter', '권한 그룹', '팀이 주는 권한'] }] },
  { key: 'record', label: 'AI 대화 기록', group: 'space', layout: 'stack', tip: 'AI와 나눈 대화를 모으고 보관하기',
    hint: '',
    parts: [
      { key: 'session-share', label: '대화 모으기', gate: 'session-share', aka: ['세션 공유', '대화 기록', '보관 기간', '이어받기', '열람'] },
      { key: 'record-scope', label: '기록 범위', gate: 'agent-assets', cap: 'edit', aka: ['기록할 폴더', '라이블리를 켤 폴더', '제외 폴더'] },
    ] },
  { key: 'nodes', label: '컴퓨터', group: 'space', layout: 'tabs', tip: '팀이 함께 쓰는 컴퓨터',
    hint: '팀이 함께 쓰는 컴퓨터입니다. 구성원이 각자 연결한 개인 컴퓨터는 여기 보이지 않습니다.',
    parts: [{ key: 'nodes', label: '컴퓨터', gate: 'nodes', aka: ['컴퓨터(노드)', '공유 컴퓨터', '노드', '공유 지정'] }] },

  { key: 'login', label: '로그인과 계정', group: 'admin', layout: 'tabs', tip: '회사 로그인, 접속 토큰, AI 실행 계정', hint: '',
    parts: [
      { key: 'login-idp', label: '회사 로그인', gate: 'login-idp', aka: ['로그인 · 회사 계정', 'SSO', 'OIDC', 'Google 로그인', '자동 가입', '도메인'] },
      { key: 'tokens', label: '접속 토큰', gate: 'member-access', aka: ['구성원 권한 관리', '토큰 발급', '토큰 폐기', 'CLI', '만료'] },
      { key: 'profiles', label: 'AI 실행 계정', gate: 'member-access', aka: ['중앙 컴퓨터 계정', '프로필', '격리', 'Claude 로그인 상태', '공용 AI 계정', '서비스 계정'] },
    ] },
  { key: 'tools', label: 'AI 도구', group: 'admin', layout: 'tabs', tip: 'AI가 쓸 외부 도구와 앱 등록',
    hint: '',
    parts: [
      { key: 'tools-proxy', label: '직접 등록한 도구', gate: 'tools', cap: 'runtime', aka: ['사내 API 도구', 'API', '외부 호출 허용 주소', '안전범위', 'allowlist'] },
      { key: 'mcp', label: '외부 도구 서버', gate: 'tools', cap: 'edit', aka: ['MCP', 'MCP 서버', '도구 서버 등록', '프리셋'] },
      { key: 'credentials', label: '공용 로그인', gate: 'credentials', aka: ['서비스 로그인 (조직)', '조직 공용 계정', 'API 키', '자격', '금고'] },
      { key: 'ai-connectors', label: 'Claude 커넥터', gate: 'member-access', aka: ['커넥터', '구성원 Claude 앱', '커넥터 허용'] },
    ] },
  { key: 'assets', label: '스킬과 훅', group: 'admin', layout: 'tabs', tip: '구성원의 AI에 설치할 스킬과 자동 실행',
    hint: '',
    parts: [
      { key: 'harness-assets', label: '스킬', gate: 'agent-assets', aka: ['스킬 · 서브에이전트 · 커맨드', '서브에이전트', '커맨드', '배포', '승인', '위험도'] },
      { key: 'custom-hooks', label: '훅', gate: 'agent-assets', aka: ['커스텀 훅', '코드', '자동 실행'] },
    ] },
  { key: 'audit', label: '사용 기록', group: 'admin', layout: 'tabs', tip: '누가 무엇을 쓰고 바꿨는지',
    hint: '',
    parts: [
      { key: 'tool-usage', label: 'AI 도구 호출', gate: 'audit', aka: ['감사 로그', 'MCP 호출 통계', '호출 기록', '실패'] },
      { key: 'org-audit', label: '관리 변경', gate: 'audit', aka: ['변경 감사 로그', '이전 값', '바뀐 값'] },
      { key: 'db-audit', label: '데이터베이스 조회', gate: 'audit', aka: ['DB 조회', 'DB 접근 감사', '쿼리'] },
    ] },
  { key: 'server', label: '서버', group: 'admin', layout: 'tabs', tip: '서버 상태, 저장 공간, 경보',
    hint: '',
    parts: [
      { key: 'server-state', label: '상태', gate: 'storage', aka: ['컴퓨팅 리소스', '메모리', '스왑', 'PTY', '디스크', '로그 파일', '게이트웨이 로그'] },
      { key: 'sessions', label: '실행 중인 세션', gate: 'sessions', aka: ['세션 회수', '세션 종료', 'AI 세션'] },
      { key: 'agent-jobs', label: '에이전트 실행', gate: 'agent-jobs', aka: ['동시 실행 수', '동시 실행', '에이전트 자리', '대기열', '작업 컨테이너'] },
      { key: 'server-rules', label: '종료 규칙', gate: 'storage', aka: ['세션 정리', '자동 종료', 'MemoryHigh', 'MemoryMax', '맡긴 작업'] },
      { key: 'server-disk', label: '저장 공간', gate: 'storage', aka: ['저장소', '프로젝트 폴더', '정리', '회수', '로그', '로그 보관', '회전', '보관 상한'] },
      { key: 'server-alert', label: '경보', gate: 'storage', aka: ['경보 알림', '웹훅', '경고 기준', '위험 기준'] },
    ] },
];

/** 찾기가 [나] 창으로 보내는 것. 전체 설정의 목록에는 서지 않는다(같은 칸이 두 곳에 있지 않게). */
export const SETTINGS_ME: ReadonlyArray<{ tab: SettingsMeTab; label: string; aka: readonly string[]; managed?: boolean }> = [
  { tab: 'profile', label: '프로필', aka: ['이름', '닉네임', '사진', '아바타'] },
  { tab: 'account', label: '계정 · 보안', aka: ['이메일', '비밀번호', '회사 계정 연결', '암호 관리', '회원 탈퇴'] },
  { tab: 'usage', label: '사용량', aka: ['플랜', '용량', '한도', '세션 사용시간'], managed: true },
  { tab: 'look', label: '화면', aka: ['테마', '다크', '라이트', '클래식 화면'] },
  { tab: 'notify', label: '알림', aka: ['배너', '푸시', '언급', '댓글', '소리'] },
  { tab: 'aiacct', label: 'AI 계정', aka: ['Claude', 'ChatGPT', 'Codex', '로그인', '토큰 붙여넣기', '중앙 컴퓨터 로그인'] },
  { tab: 'ai', label: 'AI 개인화', aka: ['역할', '호칭', '개발 이해도', '말투', '언어', '추가 메모', '개인 규칙'] },
  { tab: 'secret', label: '비밀값', aka: ['환경변수', '시크릿', 'API 키', '토큰', 'env', '샌드박스'] },
];

/** 찾기가 다른 화면으로 보내는 것. 설정에서 앱으로 옮긴 둘과, 이미 다른 자리에 있던 것. */
export const SETTINGS_ELSEWHERE: ReadonlyArray<{ label: string; where: string; href: string; aka: readonly string[]; gate?: string }> = [
  { label: '자동화', where: '에이전트', href: '#/automation', gate: 'automation', aka: ['예약', '스케줄', '예약 실행', '크론', '항상 켜 두는 AI', '상시 에이전트', '상시 세션'] },
  { label: '미리보기', where: '앱', href: '#/previews', gate: 'preview-envs', aka: ['미리보기 환경', '스테이지', '스택 프로필'] },
  { label: '기본 제공 도구', where: '컴퍼니 브레인', href: '#/context/deliver/builtin', gate: 'tools', aka: ['기본 도구', '도구 켜고 끄기', '빌트인'] },
  { label: '지식 소환', where: '컴퍼니 브레인', href: '#/context/recall', gate: 'agent-assets', aka: ['자동 소환', '소환 설정', '관련 지식 자동 검색'] },
  { label: '코드 저장소', where: '가져오기', href: '#/connect/_git', aka: ['레포', 'git', 'github', 'SSH 키'] },
  { label: '데이터베이스', where: '가져오기', href: '#/connect/_db', aka: ['DB 데이터소스', '테이블 범위', '마스킹'] },
  { label: '외부 앱 연결', where: '가져오기', href: '#/connect', aka: ['외부 서비스 관리', '슬랙', '노션', '구글', '클릭업'] },
  { label: '지식 내보내기', where: '가져오기 / 노션', href: '#/connect/notion', aka: ['위키 내보내기', '위키 아웃바운드', '피드'] },
  { label: '프로젝트 내보내기', where: '가져오기 / 클릭업', href: '#/connect/clickup', aka: ['프로젝트 아웃바운드'] },
];

export type SettingsTarget =
  /** 전체 설정의 한 메뉴. menu 가 null 이면 그 사람에게 보이는 첫 메뉴. add = 구성원 추가 창을 함께 연다. */
  | { kind: 'menu'; menu: SettingsMenuKey | null; part?: string; add?: boolean }
  | { kind: 'me'; tab: SettingsMeTab }
  | { kind: 'route'; href: string };

//  메뉴나 조각의 키와 이름이 다른 옛 키. 나머지는 아래 resolve 가 메뉴 · 조각 표에서 바로 찾는다.
const ALIAS: Record<string, { menu: SettingsMenuKey; part?: string; add?: boolean }> = {
  'members': { menu: 'members' },
  'member-add': { menu: 'members', add: true },
  'member-access': { menu: 'login', part: 'tokens' },
  'agent-assets': { menu: 'assets' },
  'safety': { menu: 'tools', part: 'tools-proxy' },
  'tools': { menu: 'tools' },
  'audit': { menu: 'audit' },
  'storage': { menu: 'server', part: 'server-state' },
  'logs': { menu: 'server', part: 'server-disk' },
  'self-update': { menu: 'general', part: '@update' },
};
const ME: Record<string, SettingsMeTab> = { 'me-profile': 'profile', 'me-ai': 'aiacct' };
const ROUTE: Record<string, string> = {
  'me-logins': '#/connect',
  'automation': '#/automation', 'cron': '#/automation', 'managed-sessions': '#/automation/sessions',
  'preview-envs': '#/previews', 'tools-builtin': '#/context/deliver/builtin',
};

/** 수집 · 증류의 AI 주입기 설정에 있다가 전체 설정으로 온 칸(#6933). 옛 주소도 그 칸을 연다. */
const KIT_ROUTE = /^#\/context\/deliver\/kit(?:[/?]|$)/;
/** 해시가 설정 주소인가. 탭으로 만들지 않고 창으로 연다(v2/main.ts). */
export const SETTINGS_ROUTE = new RegExp('^#/system(?:[/?]|$)|' + KIT_ROUTE.source);
/** #/system/<키> 의 키. 없으면 ''. */
export function settingsKeyOf(hash: string): string {
  if (KIT_ROUTE.test(String(hash || ''))) return 'self-update';
  const m = /^#\/system\/([^/?#]+)/.exec(String(hash || ''));
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

/**
 * 옛 키나 새 키가 지금 어디인가.
 *  exits = 관리 화면을 떠난 옛 섹션 → 새 주소(admin-shell SECTION_EXIT 와 V2_MOVED), remap = 합쳐진 옛 섹션 → 섹션(SECTION_REMAP).
 *  두 표의 주인은 admin-shell 이라 인자로 받는다(사본을 두지 않는다). 모르는 키는 첫 메뉴로 연다.
 */
export function resolveSettings(sub: string, exits: Readonly<Record<string, string>> = {}, remap: Readonly<Record<string, string>> = {}): SettingsTarget {
  const key = String(sub || '');
  if (!key) return { kind: 'menu', menu: null };
  if (ALIAS[key]) return { kind: 'menu', ...ALIAS[key] };
  if (ME[key]) return { kind: 'me', tab: ME[key] };
  if (ROUTE[key]) return { kind: 'route', href: ROUTE[key] };
  for (const m of SETTINGS_MENUS) {
    if (m.key === key) return { kind: 'menu', menu: m.key };
    const p = m.parts.find((x) => x.key === key);
    if (p) return { kind: 'menu', menu: m.key, part: p.key };
  }
  if (exits[key]) return { kind: 'route', href: exits[key] };
  if (remap[key] && remap[key] !== key) return resolveSettings(remap[key], exits, remap);
  return { kind: 'menu', menu: null };
}

/** 그 사람에게 보이는 메뉴. 조각이 하나도 안 보이면 메뉴도 안 선다. */
export function visibleSettings(can: (p: SettingsPart) => boolean): SettingsMenu[] {
  return SETTINGS_MENUS
    .map((m) => ({ ...m, parts: m.parts.filter(can) }))
    .filter((m) => m.parts.length > 0);
}

export interface SettingsHit { label: string; where: string; target: SettingsTarget }
/** 찾기. 띄어쓰기와 대소문자를 보지 않고, 낱말을 여럿 적으면 모두 든 것만 낸다. 이름이 맞은 것이 옛 이름으로 맞은 것보다 앞이다. */
export function searchSettings(q: string, menus: readonly SettingsMenu[], opts: { managed?: boolean; can?: (gate: string) => boolean } = {}): SettingsHit[] {
  const flat = (s: string): string => s.toLowerCase().replace(/\s+/g, '');
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).map(flat);
  if (!words.length) return [];
  const group = new Map(SETTINGS_GROUPS.map((g) => [g.key, g.label]));
  const rows: Array<SettingsHit & { name: string; all: string }> = [];
  const add = (label: string, where: string, aka: readonly string[], target: SettingsTarget): void => {
    rows.push({ label, where, target, name: flat(label), all: flat([label, where, ...aka].join(' ')) });
  };
  for (const m of menus) {
    const g = group.get(m.group) || '';
    add(m.label, g, [m.tip], { kind: 'menu', menu: m.key });
    for (const p of m.parts) {
      if (p.label === m.label) { rows[rows.length - 1].all += flat(p.aka.join(' ')); continue; }
      add(p.label, g + ' / ' + m.label, p.aka, { kind: 'menu', menu: m.key, part: p.key });
    }
  }
  for (const p of SETTINGS_ME) if (!p.managed || opts.managed) add(p.label, '나', p.aka, { kind: 'me', tab: p.tab });
  for (const e of SETTINGS_ELSEWHERE) if (!e.gate || !opts.can || opts.can(e.gate)) add(e.label, e.where, e.aka, { kind: 'route', href: e.href });
  const rank = (r: { name: string }): number => (r.name === words.join('') ? 0 : words.every((w) => r.name.includes(w)) ? 1 : 2);
  return rows.filter((r) => words.every((w) => r.all.includes(w)))
    .map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map(({ r }) => ({ label: r.label, where: r.where, target: r.target }));
}
