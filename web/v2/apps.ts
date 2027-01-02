// v2/apps.ts — 새 셸의 '앱' 레지스트리 + 런치패드 + 앱 프레임(#1719).
//  앱 = 클래식 화면(탭·페이지)을 엔티티로 올린 것. 새 셸이 아직 담지 못한 화면은 전부 여기 등록돼 있고,
//  런치패드(맥OS 런치패드 문법: 전체 화면 격자 + 검색)에서 열면 **같은 index.html 을 ?embed=1 로 iframe 에 실어**
//  중앙에 띄운다 — 클래식 코드를 한 줄도 옮기지 않고 새 셸 안에서 그대로 쓴다. 나중에 화면이 새 셸로 이식되면
//  이 표의 항목이 `native` 로 바뀌거나 빠진다(표가 곧 '아직 안 옮긴 것' 목록이다).
//  ⚠ 노출은 클래식과 같은 규칙(navOn — ui_nav 로 끈 탭은 여기서도 안 보인다).
import { el, featureOn, hasScope, navOn, state, sv } from '../core.js';
import { appShownBy, shadowedByNative } from '../lib/app-gate.js';   // #5827 — 줄이 설 수 있나 · 깔린 앱이 표의 줄과 같은 문인가(순수 판정)
import { shellPrefStore, shellPrefsPush } from './shell-prefs.js';   // #2460 — 최근 줄의 정본은 서버
import { ICONS } from './icons.js';
import { sessionTermUrl } from '../lib/session-open.js';   // #1820 — 세션 주소는 한 곳에서만 만든다
import { fetchSessionApps, listSessionApps, openAppSession, type SessionApp } from './app-session.js';
import { hasAppScreen } from '../lib/app-screen.js';   // #4485 후속 — 서버가 화면을 만드는 앱도 화면 앱
import { openInstalledApp } from './app-instance.js';
import { CTX_APP_NAME, CTX_OLD_NAMES } from '../lib/ctx-names.js';   // #4233 앱 이름은 한 곳에서
import { appMatches, appRank, padBestIndex, padGroupOfInstalled, type PadGroup } from '../lib/app-match.js';
import { padHiddenToggle, padPlacement, padTileId } from '../lib/pad-hidden.js';   // #4600 — 앱 찾기에서 빼기·다시 넣기(순수 판정)
import { ctxMenu } from './panes-kit.js';
import { copyLinkRow, windowRow } from './ctx-registry.js';
import { type CtxRow } from './ctx-menu.js';
import { appPropertiesButton, appPropertiesRow, appState, inactiveApps, openAppProperties, type AppSummary } from './app-properties.js';
import { matchedSection, productEntry, productOn, routeOn, scopedTrash, viewOf, type ProductSection } from '../lib/product-routes.js';
import { studioRecBuildingFor, studioRecForApp } from '../lib/studio-rec.js';   // #4592 — 「이어서 만들기」 표식(이 브라우저에서 만들던 앱)
import { builderRoute, isAppInProgress, isBuilderSession, isBuildingSession } from '../lib/builder-flow.js';   // #4632 — 「+ 새 앱」 · ⋯ 는 앱빌더 주소로 간다: ① 이 바로 서고(원준 «이전처럼 바로»), 주소가 있어 **새로고침해도 만들던 자리로 돌아온다**(원준 «만들다가 새로고침하니까 나가져버렸는데»)
import { verJ } from '../lib/studio-flow.js';   // #4632 판 번호는 버전 이름으로(초안 · V2 …)
import { CLASSIC_PAGES, legacyProjectsHash } from '../lib/classic-pages.js';   // #4632 클래식 첫 칸 → 앱 키(활성 키 판정과 한 벌)
//  칸 메뉴 줄의 아이콘(icons.ts 이름) — 앱 표의 icon 과 섞이지 않게 여기 모아 둔다(scripts/icon-table.test.mjs G4 는 `icon: '…'` 글자를 앱 표로 센다).
const MENU_ICON = { open: 'open', resume: 'plus', copy: 'copy', edit: 'pen' } as const;
import { icon as lineIcon } from './icons.js';
export type { PadGroup };

export interface AppDef {
  key: string;        // 안정 키(= 클래식 data-tab 슬러그 또는 페이지 이름)
  title: string;      // 사람 말
  desc: string;       // 한 줄
  route: string;      // 클래식 해시(#/ 뒤) — iframe 에 실릴 경로
  tab: string | null; // navOn 게이팅에 쓸 클래식 탭 키(없으면 항상 노출)
  icon: 'home' | 'term' | 'chat' | 'proj' | 'wiki' | 'ctx' | 'sys' | 'learn' | 'liv' | 'sess' | 'web' | 'src' | 'tags' | 'builder' | 'link' | 'import' | 'archive' | 'trash' | 'agent' | 'lock' | 'agile' | 'clock' | 'preview';
  // 무엇으로 그리는가. 없으면 'classic'(같은 index.html 을 ?embed=1 로 iframe).
  //  'browser' = 브라우저 서피스(#1829) — 우리 화면이 아니라 **남의 웹**이라 iframe 이 아니라 `<webview>` 로 띄운다
  //   (사이트가 X-Frame-Options 로 프레임 삽입을 막기 때문 — web/v2/browser-surface.ts 머리말).
  //  'native' = 새 셸이 **직접 그리는** 화면(iframe 이 아니다). route 가 셸 해시의 첫 세그먼트다(`#/<route>`).
  //   문을 여기 두는 이유: 런치패드·최근 연 앱·독 고정은 전부 이 표를 읽는다. 표 밖에 있으면 그 셋 중
  //   어느 것도 못 한다 — 레일에 못 박아 두는 길밖에 남지 않는다(자료가 그랬다, #2423).
  kind?: 'classic' | 'browser' | 'native';
  home?: string;      // kind='browser' 의 첫 주소
  // #2199 — 런치패드·최근 앱·독·통합검색에 **안 나온다**. 주소(#/system/… · #/app/system)로는 그대로 열린다 —
  //  문이 다른 곳에 있는 앱이다(설정 = [나] 창 발치 [전체 설정], v2/settings.ts). 표에서 지우지 않는 이유: 라우터·탭 제목·
  //  액자 판정(appByKey)이 이 줄을 읽고, shell-surfaces CLASSIC_BACKLOG(앱화 대장)와 같은 집합이어야 한다.
  hidden?: boolean;
  /** 워크스페이스 스위치(#5827) — 그 스위치가 켜진 워크스페이스에서만 선다(lib/state featureOn — 내 정보의 그 이름 칸이 true 일 때).
   *  꺼진 워크스페이스에서는 앱 찾기 · 최근 · 고정 · 통합검색 어디에도 서지 않는다. 주소로 들어오면 그 화면이 «켜져 있지 않다» 고 말한다. */
  needs?: 'agent_record' | 'agile' | 'vault';
  /** 권한으로 가르는 앱(#6702 미리보기) — 거짓이면 그 사람에게는 서지 않는다. 관리 화면의 숨김 규칙(admin-shell MIXED_SECTIONS · PERSONAL_HIDDEN)과 같은 판정이다. */
  allow?: () => boolean;
  /** 화면에 안 보이는 검색어(#4233). 이름을 바꾼 앱이 옛 이름으로도 찾히게 한다(lib/app-match.ts). */
  aka?: readonly string[];
  /** 앱 찾기에서 서는 묶음(#4554). 없으면 'base'(기본 앱) — 아래 PAD_GROUPS. */
  group?: PadGroup;
  /** 제품의 각 화면은 원래 주소를 유지한다. 검색어로 바로 갈 때만 해당 주소를 고른다. */
  sections?: readonly ProductSection[];
  href?: string;
}

// 앱 찾기의 두 묶음(#4554, 원준 2026-10-04 "기본 앱과 직접 만든 앱 … 둘로 나눠서 보여줘").
//  base = 라이블리에 기본으로 들어 있는 앱: 이 표의 화면 앱 + 설치된 앱 가운데 빌트인(source.kind='builtin').
//  workspace = 이 워크스페이스의 앱: 세션이 만들었거나(app_save) 관리자가 설치한 앱(빌트인이 아닌 org_app).
//   이름을 「만든 앱」이라 하지 않는 이유: 남이 만든 앱을 설치한 것도 여기 선다.
//   공통점은 «누가 만들었나» 가 아니라 «이 워크스페이스의 것» 이다.
export const PAD_GROUPS: ReadonlyArray<{ key: PadGroup; title: string }> = [
  { key: 'base', title: '기본 앱' },
  { key: 'workspace', title: '워크스페이스 앱' },
];
/** 대시보드의 옛 이름(#4554). 화면에는 안 쓰고 앱 찾기 · 통합검색의 검색어(aka)로만 남는다. */
export const DASH_OLD_NAMES: readonly string[] = ['홈(클래식)', '홈 클래식', '클래식 홈', '옛 홈'];
// 화면 이름과 주소는 유지하고, 제품 이름을 검색하면 관련 화면을 함께 보여 준다.
const BRAIN_NAMES = ['컴퍼니 브레인', '컴퍼니브레인', 'Company Brain'] as const;

// 표 한 줄 = 앱 하나. 순서 = 런치패드 순서. 클래식 탭 순서(AI세션·프로젝트·WIKI·맥락관리·설정·가이드)를 따른다.
export const APPS: AppDef[] = [
  { key: 'terminal', title: '세션 목록', desc: '지금까지 만든 세션 전체 · 묶기 · 정렬 · 찾기', route: 'terminal', tab: 'terminal', icon: 'chat' },   // 말풍선 — 사이드바 세션 행과 같은 붓(원준 2026-08-26 "터미널 아이콘 말고 말풍선으로 통일")
  { key: 'projects2', title: '프로젝트', desc: '보드 · 리스트 · 타임라인 · 태스크', route: 'projects2', tab: 'projects2', icon: 'proj' },
  { key: 'knowledge', title: '지식', desc: '지식 트리 · 문서 · 검토 큐', route: 'knowledge', tab: 'knowledge', icon: 'wiki', aka: [...BRAIN_NAMES, '위키', 'WIKI', '분류체계', '분류 체계', '분류 편집', '카테고리'] },   // #6689 분류 편집은 위키의 화면이라 그 말로도 위키가 찾힌다
  //  자료(#2423) — 새 셸이 직접 그리는 첫 native 앱. 위키 옆에 둔다(지식의 원본이 자료다).
  //   ⚠ 레일에 못 박지 않는다(원준 2026-08-31): "맥락관리·사용가이드 저 위계로 앱에서만 보이고, 눌러서 최근에
  //   나오다가, 원하면 독에 고정". 그래서 문은 런치패드 하나이고, 열면 ② 최근 연 앱에 서고, 거기서 고정한다.
  { key: 'sources', title: '자료', desc: '출처별 원본(대화 · 파일 · 이슈 · 적어 둔 것)', route: 'sources', tab: null, icon: 'src', kind: 'native', aka: BRAIN_NAMES },
  //  분류체계(#4233). 맥락 관리의 카테고리 탭을 앱으로 뺐다(원준 2026-09-26). 분류는 위키만의 것이 아니라 지식과 프로젝트가
  //   함께 붙는 축이라, 위키 · 프로젝트 · 맥락 관리 어느 한 화면 안에 두지 않는다. 자료처럼 셸이 직접 그리는 native 앱이다.
  //  에이전트(#5827). 사업 목표를 맡은 에이전트의 목적 · 결정 · 성장을 보고 판정하는 자리. 셸 안에 바로 그리는 기본 앱(apps/builtin/agent-record/ui).
  //   에이전트 기록이 켜진 워크스페이스에서만 선다(needs — 기본 꺼짐). 빌트인 패키지의 id 는 agent-record 다(같은 id 의 워크스페이스 앱과 겹치지 않게 — 앱 찾기는 정본 주소로 같은 문임을 안다).
  { key: 'agents', title: '에이전트', desc: '목표를 맡은 에이전트, 정한 것과 결과, 승인 요청', route: 'agents', tab: null, icon: 'agent', kind: 'native', needs: 'agent_record', aka: ['에이전트 기록', '승인 요청', '목표', 'KPI'] },
  //  애자일(#5975, 상민 2026-12-07 «목표와 계획은 코어에, 실행은 프로젝트 · 태스크에»). 주기의 계획 항목 · 스크럼 · 회고. 화면은 apps/builtin/agile/ui.
  //   제 스위치가 따로 있다(needs — 기본 켜짐). 목표가 에이전트 기록에 있어 에이전트를 끈 워크스페이스에서는 함께 꺼진다.
  { key: 'agile', title: '계획', desc: '이번 주기에 끝내기로 한 일 · 날마다의 스크럼 · 주기 끝의 회고', route: 'agile', tab: null, icon: 'agile', kind: 'native', needs: 'agile', aka: ['애자일', '스크럼', '회고', '스프린트', 'OKR', '주간 계획'] },
  //  분류 편집 — 앱 목록에서 **뺐다**(#6689, 원준 2026-12-22 «분류체계 앱으로 따로 있을 필요가 있을까? 그냥 위키 앱으로 편입시켜버리면 어때»).
  //   위키 사이드바의 [편집] 이 이미 이리로 온다. 이제 위키의 한 화면이고(레일은 위키가 켜진다 — lib/side-owner DOOR), 프로젝트 쪽 문은
  //   리스트 설정의 「분류 고치기」 다(projects/list-forms). 코드는 앱 폴더(apps/builtin/taxonomy)에, 주소는 #/taxonomy 에 그대로 있다.
  //   ⚠ 줄을 지우지 않는다 — 지우면 같은 문의 빌트인 패키지가 가려지지 않아(shadowedByNative) 앱 찾기에 도로 선다.
  { key: 'taxonomy', title: '분류', desc: '분류와 묶음, 분류별 지식과 프로젝트, 정의 고치기', route: 'taxonomy', tab: null, icon: 'tags', kind: 'native', hidden: true },
  //  #4233(원준 2026-09-27). 이름을 「맥락 관리」에서 바꿨다. 옛 이름은 검색어(aka)로만 남아 앱 찾기 · 통합검색이 옛 이름으로도 찾는다.
  { key: 'context', title: CTX_APP_NAME, desc: '여러 원천에서 맥락이 수집되고 증류되는 것을 실시간으로 보고 설정해요', route: 'context', tab: 'context', icon: 'ctx', aka: CTX_OLD_NAMES.concat(BRAIN_NAMES) },
  //  세션 이력(#4553, 원준 2026-10-04). 한 장짜리 목록이던 것을 가로탭 셋으로 갈랐다(web/sessions-app.ts).
  { key: 'sessions', title: '세션 이력', desc: '지난 대화에서 말 찾기 · 한 일 일지 · 모든 세션', route: 'sessions', tab: 'terminal', icon: 'sess', aka: ['대화 찾기', '작업 일지', '대화 기록'] },
  // 설정 — 앱 목록에서 **뺐다**(#2199, 원준 2026-08-27 "앱에 설정을 없애고 … 모달 사이드바에 고급설정 하나 만들어서").
  //  설정은 할 일이 있는 화면이 아니라 환경을 손보는 자리라, 문은 [나] 창 발치의 [전체 설정] 하나다(#6702. 같은 문이 둘이면 어느 쪽이
  //  진짜인지 화면이 말하지 못한다). 줄은 남긴다 — 위 hidden 주석. 주소(#/system…)는 탭이 아니라 창으로 열린다(v2/main.ts onHash).
  { key: 'system', title: '설정', desc: '조직 · 구성원 · AI 능력 · 데이터 연결 · 운영', route: 'system', tab: 'system', icon: 'sys', hidden: true },
  //  사용 가이드(#4179). 셸이 직접 그리는 native 앱이다(apps/builtin/learn). 클래식 화면(#/start · #/onboarding)은 아래 CLASSIC_PAGES 가 종전대로 액자에 싣는다.
  { key: 'learn', title: '사용 가이드', desc: '따라 하며 배우는 시작하기 · 원리 · 앱 소개 · 설명서', route: 'learn', tab: null, icon: 'learn', kind: 'native', hidden: true, aka: ['도움말', '설명서', '매뉴얼'] },
  //  앱빌더(#4632, 원준 2026-10-14). 화면은 앱 폴더의 것(apps/builtin/builder/ui/). 내가 만든 앱 · 만들던 앱 · 새 앱 — 앱 만들기 여섯 단계가 이 안에 선다.
  { key: 'builder', title: '앱빌더', desc: '내가 만든 앱 고치기 · 만들던 앱 이어서 · 새 앱 만들기', route: 'builder', tab: null, icon: 'builder', kind: 'native', aka: ['앱 빌더', '앱 만들기', '새 앱', '앱 제작'] },
  //  외부 앱 연결 · 지난 세션 · 휴지통(#5568, 상민님 2026-11-16 «사이드바 하단 지난세션, 휴지통, 외부 앱 연결은 모두 앱 안에 넣고 사이드바에선 지워»).
  //   종전엔 어느 구역에서나 사이드바 발치 도크 세 칸이 문이었다(side.ts 의 옛 secFoot). 이제 셋 다 셸 안에 바로 서는 native 앱이고(화면은 connect.ts ·
  //   apps/builtin/{archive,trash}), 문은 앱 찾기 · 통합검색 · 최근 연 앱이다. 주소(#/connect · #/archive · #/trash)는 그대로 정본이다.
  //  #6065(2026-12-10 원준) — 외부 앱 연결을 «가져오기» 로 격상했다(이름 · 레일 고정). 옛 이름은 찾기 말(aka)로 남긴다.
  { key: 'connect', title: '가져오기', desc: '쓰던 AI 계정 · 내 파일 · 슬랙 · 노션 같은 쓰던 앱을 라이블리로 가져오기', route: 'connect', tab: null, icon: 'import', kind: 'native', aka: ['외부 앱 연결', '앱 연결', '연동', '커넥터', '파일 올리기'] },
  { key: 'archive', title: '지난 세션', desc: '멈춘 세션과 목록에서 치운 세션 · 그대로 이어서 열기', route: 'archive', tab: null, icon: 'archive', kind: 'native', aka: ['아카이브', '보관함', '치운 세션'] },
  { key: 'trash', title: '휴지통', desc: '버린 세션 · 프로젝트 · 자료 · 지식을 되돌리거나 완전히 지우기', route: 'trash', tab: null, icon: 'trash', kind: 'native', aka: ['삭제한 것', '지운 것'] },
  //  암호 관리(#5918, 원준 2026-12-04 «만들어 앱 이름은 암호 관리») — Aside Vault 처럼 AI 가 이름으로만 로그인 값을 넣게. 화면은 앱 폴더에 있다(apps/builtin/passwords/ui).
  //   기본 앱으로 표시한다. 관리자가 스위치를 끈 워크스페이스에서는 숨긴다(needs · vault/enabled.ts).
  { key: 'passwords', title: '암호 관리', desc: '사이트 로그인(아이디, 비밀번호, 2단계 인증)을 저장해 두면 AI가 값을 보지 않고 입력', route: 'passwords', tab: null, icon: 'lock', kind: 'native', needs: 'vault', aka: ['비밀번호', '패스워드', '사이트 로그인', '금고', '로그인 정보', 'vault'] },
  //  자동화 · 미리보기(#6702, 원준 2026-12-23) — [고급 설정] 안에 있던 두 화면. 한 번 정해 두는 값이 아니라 만들고 돌리고 결과를 보는 자리라 앱으로 꺼냈다.
  { key: 'automation', title: '자동화', desc: '정해진 시각이나 간격에 맞춰 자동으로 실행되는 작업', route: 'automation', tab: null, icon: 'clock', kind: 'native', aka: ['예약', '스케줄', '예약 실행', '크론', '항상 켜 두는 AI', '상시 에이전트', '상시 세션'] },
  { key: 'previews', title: '미리보기', desc: '아직 반영하지 않은 화면을 시험용으로 띄워 보기', route: 'previews', tab: null, icon: 'preview', kind: 'native', aka: ['미리보기 환경', '프리뷰', '스테이지'], allow: () => (hasScope('code') || hasScope('admin')) && (state.me as { ui_profile?: string } | null)?.ui_profile !== 'personal' && productOn(state.me, 'previews') },
  //  대시보드(#4554, 원준 2026-10-04). 이름을 「홈(클래식)」에서 바꿨다. 그때 「워크스페이스 앱」 묶음에 두었다가 기본 앱으로 되돌렸다(#6805, 상민 2026-12-24) —
  //   모든 워크스페이스에 처음부터 있는 제품의 화면이라, 묶음이 출처와 어긋나 있었다.
  //   표의 맨 끝에 둔다: 최근 연 앱이 모자랄 때 채우는 순서가 표 순서라(recentApps · 레일), 맨 앞에 두면 처음 온 사람의
  //   최근 줄 첫 칸이 이 앱이 된다. 옛 이름은 검색어(aka)로만 남는다. 키 · 주소(#/app/dashboard)는 그대로다.
  { key: 'dashboard', title: '대시보드', desc: '내 프로젝트 · 알림 · 세션 · 팀 로그 위젯을 한 판에', route: 'dashboard', tab: 'dashboard', icon: 'home', aka: DASH_OLD_NAMES },
];

// 클래식 라우트 첫 세그먼트 → 앱 키 — 표는 lib/classic-pages(활성 키 판정 lib/side-owner 와 한 벌). 종전 이름 그대로 내보낸다.
export { CLASSIC_PAGES };

/** 이 줄이 지금 설 수 있나 — hidden · 탭(navOn) · 워크스페이스 스위치(featureOn). 앱 찾기 · 최근 · 고정 · 통합검색이 같은 자를 쓴다(lib/app-gate). */
export function appShown(a: AppDef): boolean {
  return appShownBy(a, navOn, featureOn) && productOn(state.me, a.key);
}

/** hidden은 독립된 바로가기를 숨긴 값이다. 분류 편집처럼 앱 안에서만 여는 화면은 여전히 쓸 수 있다. */
export function sectionShown(section: ProductSection): boolean {
  const screen = appByKey(section.screen);
  return !!screen && appShownBy({ ...screen, hidden: false }, navOn, featureOn) && routeOn(state.me, section.href);
}

/** 옛 화면 키를 지우면 계정에 고정한 주소도 사라진다. 찾기와 최근 목록에서만 제품별로 하나씩 보인다. */
export function visibleApps(): AppDef[] {
  const shown = APPS.filter(appShown);
  const out: AppDef[] = [];
  for (const app of APPS) {
    const product = viewOf(app.key);
    if (!product) {
      // 암호 관리는 웹 브라우저 안에서 연다. 웹 브라우저를 끈 워크스페이스에서는 따로 보인다.
      if (shown.includes(app) && app.key !== 'trash' && (app.key !== 'passwords' || !productOn(state.me, 'browser'))) out.push(app);
      continue;
    }
    if (app.key !== product.key) continue;
    const sections = product.sections.filter(sectionShown);
    if (!sections.length) continue;
    const trash = scopedTrash(app.key);
    if (trash) sections.push({ ...trash, terms: appByKey('trash')?.aka });
    const aliases = sections.flatMap(s => [s.title, ...s.terms || []]);
    const href = sections[0].screen !== app.key || app.key === 'agents' ? sections[0].href : '#/app/' + product.id;
    out.push({ ...app, title: product.title, desc: sections.map(s => s.title).join(' · '),
      aka: [...(app.key === 'knowledge' ? BRAIN_NAMES : app.aka || []), ...aliases], sections, href });
  }
  return out;
}

/** 웹 브라우저 안의 암호 관리. 꺼 둔 워크스페이스에는 없다. */
function installedSections(app: SessionApp): ProductSection[] {
  const vault = appByKey('passwords');
  return app.source.kind === 'builtin' && app.id === 'browser' && vault && appShown(vault)
    ? [{ screen: vault.key, title: vault.title, href: '#/' + vault.route, terms: vault.aka }] : [];
}

/** 검색어에 맞은 앱 안의 화면 이름. 앱 이름만으로는 어디가 열리는지 알 수 없을 때 함께 보인다. */
export function foundScreen(a: AppDef, query: string): string | undefined {
  const at = a.sections && matchedSection(a.sections, query);
  return at && at.title !== a.title ? at.title : undefined;
}

/** 통합검색에 나오는 앱. 설치 앱은 안에 든 화면이 맞을 때만 나온다. */
export function searchedApps(query: string): AppDef[] {
  return [...visibleApps().filter((a) => appMatches(a, query)), ...installedAppDefs().filter((a) => foundScreen(a, query))];
}

function separateApp(app: SessionApp): boolean {
  if (app.source.kind !== 'builtin') return true;
  if (app.id === 'ai-session') return false;
  return productOn(state.me, app.id) && !shadowedByNative(app, APPS);
}

/**
 * 설치된 앱 하나를 연다 — 앱 찾기의 칸을 누를 때의 규칙 한 벌(자료 보기 #4672 의 «앱 열기» 도 이것을 쓴다).
 *  정본 주소가 있는 앱(확인할 것·자료)은 **그 주소로** 간다 — 그 화면이 인스턴스를 뒤에서 멱등 확보한다.
 *  여기서 openInstalledApp 을 부르면 #/i/<id> 로 가는데, 그 앱들은 UI 페이지가 없어 그 자리에서 죽는다(#2423).
 *  UI 앱이면 UI 를(샌드박스 iframe), 아니면 이 앱의 도구만 쓰는 대화를 연다. 서버가 화면을 만드는 앱(web.server)도 UI 앱이다(#4485 후속 — hasAppScreen).
 */
export function openAppEntry(a: SessionApp, go?: (hash: string) => void, onError?: (why: string) => void): Promise<boolean> {
  if (a.system?.route) { if (go) go(a.system.route); else location.hash = a.system.route; return Promise.resolve(true); }
  if (hasAppScreen(a) || a.system) return openInstalledApp(a, null, { go, onError });
  void openAppSession(a.id, { title: a.title }); return Promise.resolve(true);
}

/** 앱 id 로 연다 — 지금 이 사람에게 서 있는 앱(앱 찾기와 같은 목록)이면 openAppEntry, 없으면 false(호출부가 말한다).
 *  앱빌더의 「앱 화면으로 보기」 · 「지금 써 보기」 도 이 길이다(원준 2026-10-28 «앱 들어가서 그 회의록 앱 눌렀을 때랑 똑같은 게 실행되게»).
 *  go — 주소를 바꾸는 법(없으면 location.hash). 앱빌더 ③ 은 그 주소를 받아 코멘트 층이 그리로 간다 — 열지 못했으면 go 가 안 불린다. */
export async function openAppById(appId: string, go?: (hash: string) => void, onError?: (why: string) => void): Promise<boolean> {
  const a = (await listSessionApps({ modules: true })).find((x) => x.id === appId);
  if (!a) return false;
  //  열다 실패하면(서버 오류) 그쪽이 말한다 — onError 를 주면 그리로(부른 쪽이 제 말로) · 동의 거절은 조용히. 여기선 «목록에 있었다» 만 돌려준다.
  //   화면이 없는 앱은 앱 화면으로 볼 수 없다 — onError 를 준 쪽(앱빌더 ③)에는 세션을 열지 않고 그렇다고 말한다.
  if (onError && !(hasAppScreen(a) || a.system)) { onError('이 앱에는 앱 화면이 없어요'); return true; }
  await openAppEntry(a, go, onError);
  return true;
}

// ── 최근 쓴 앱(#1954) — 홈 한 줄이 읽는 기억. ──
//  #2460 — **계정에 둔다**(종전엔 이 기기의 습관이라 브라우저에만 뒀다): 사무실 데스크톱에서 연 앱이
//   노트북 홈의 최근 줄에도 서야 «내가 요즘 쓰는 것»이 된다. 브라우저는 첫 페인트용 캐시로 남는다.
//  ⚠ 이름을 `*_KEY` 로 두지 않는다 — gitleaks 의 generic-api-key 룰이 브라우저 저장소 이름을 시크릿으로 오인해
//   CI 시크릿 스캔이 떨어진다(#1954 실측). 값은 localStorage 칸 이름일 뿐이다.
// #1875 — 워크스페이스별. **여기가 이 키의 유일한 자리**다(레일도 이 값을 import 해서 읽는다 — 사본을 두면
//  한쪽에만 접미사가 붙어 레일만 남의 워크스페이스 기록을 본다).
export const RECENT_STORE_KEY = shellPrefStore('lively_v2_recent_apps', 'list');
const RECENT_STORE = RECENT_STORE_KEY;
const RECENT_MAX = 12;
//  #4600 — 앱 찾기에서 **뺀 앱**(원준 2026-10-07 «원하면 삭제하거나, 삭제했던 거 나중에 추가하는 방식»). 지우는 게 아니라 내 격자에서
//   치우는 것이라 **계정에 둔다**(shell-prefs — 최근 앱과 같은 길): 노트북에서 뺀 앱이 데스크톱에서도 빠져 있어야 «내가 정리한 목록»이다.
//   값은 lib/pad-hidden.ts padTileId(화면 앱 key · 설치 앱 `i:<id>`). 격자 아래 접힌 「뺀 앱」 묶음에서 다시 넣는다.
export const PAD_HIDDEN_STORE = shellPrefStore('lively_v2_pad_hidden', 'list');
export function readPadHidden(): string[] {
  try { const v = JSON.parse(localStorage.getItem(PAD_HIDDEN_STORE) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; }
  catch { return []; }
}
/** 뺀 목록에 넣거나 빼고(토글) 계정에 올린다. */
export function togglePadHidden(tileId: string): string[] {
  const next = padHiddenToggle(readPadHidden(), tileId);
  try { if (next.length) localStorage.setItem(PAD_HIDDEN_STORE, JSON.stringify(next)); else localStorage.removeItem(PAD_HIDDEN_STORE); } catch { /* 못 남겨도 이번 화면은 된다 */ }
  shellPrefsPush();
  return next;
}
// ── 설치한 앱(구성원 앱)도 최근 줄 · 레일 최근 칸에 선다(#4769, 원준 2026-10-17). 키는 `i:<앱 id>`(lib/rail-lit) · 문은 #/open/<앱 id>(main.ts —
//  인스턴스를 확보해 #/i/<인스턴스> 로 간다. 인스턴스 id 는 사람마다 달라 기록 · 주소가 될 수 없다). 그림은 앱이 선언한 아이콘(#4769) · 없으면 기본 그림.
//  #4878 — 받아 두는 것은 **목록 행(installedRows)뿐**이고 설 수 있는지는 **그릴 때마다** installedRecentOk 로 잰다: 화면이 있고 · 정본 주소가 없고 ·
//   **아직 만드는 중이 아니다**(앱 찾기와 같은 자 lib/builder-flow isAppInProgress — lib/rail-lit installedRecentEligible). 「만드는 중」 은 셸이 아는 세션 목록(padCtx)에
//   기대는데 그 목록은 레일보다 늦게 오므로, 받을 때 한 번 재어 두면 틀린 답이 남는다. 넣기 · 공개 뒤에도 그 자리에서 바로 맞는다.
//   원준 2026-10-19 «회의록 앱 아직 만들기 끝나지 않았는데 최근에 연 앱이나 사이드바에 바로 뜨는게 이해가 안가네 · 앱 아이콘까지도 떠» — 앱빌더 ③ 「앱 화면으로 보기」 가
//   #/i/ 를 열면 종전엔 인스턴스의 앱 이름 · 그림만 보고 바로 올렸다(noteInstalledApp). 그 길을 없애고 목록(공개 범위 · 만들기 세션)으로 잰 뒤에만 올린다.
//  목록을 못 받으면(fetchSessionApps 가 던진다) 받아 둔 행을 지킨다 — 못 받았다고 비우면 팀 채널처럼 멀쩡한 앱까지 레일에서 사라진다.
let installedRows: SessionApp[] = [];
let installedPrimed: Promise<void> | null = null;
function installedDefOf(a: { id: string; title: string; hasUi: boolean; icon: AppIconSpec | null }): AppDef {
  return { key: INSTALLED_RECENT_PREFIX + a.id, title: a.title, desc: '', route: 'open/' + encodeURIComponent(a.id), tab: null,
    icon: (registerAppIcon(a.id, a.icon) || builtinAppIcon(a.id, a.hasUi)) as AppDef['icon'], kind: 'native', group: 'workspace' };
}
/** 이 설치 앱이 지금 최근 줄 · 레일 최근 칸에 설 수 있나 — 앱 찾기가 앱으로 세우는 것만(만드는 중인 앱은 앱빌더 「만들던 앱」 에만 선다, #4878). */
function installedRecentOk(a: SessionApp): boolean {
  if (!separateApp(a)) return false;
  return installedRecentEligible({ id: a.id, hasUi: hasAppScreen(a), systemRoute: a.system?.route || null, visibility: a.visibility, studio: a.studio }, buildingNow(a));
}
/** 최근 줄에 설 수 있는 설치 앱(앱 표 뒤에 선다) — 받아 둔 행에서 **부를 때마다** 거른다. hasUi 는 installedRecentOk 가 이미 걸렀으니 참. */
export function installedAppDefs(): AppDef[] {
  return installedRows.filter(installedRecentOk).map((a) => ({ ...installedDefOf({ id: a.id, title: a.title, hasUi: true, icon: a.icon }), sections: installedSections(a) }));
}
/** 목록을 받아 둔다 — 못 받으면 던지고 받아 둔 행은 그대로. */
async function loadInstalled(): Promise<SessionApp[]> {
  installedRows = await fetchSessionApps();
  return installedRows;
}
export function primeInstalledApps(): Promise<void> {
  if (!installedPrimed) installedPrimed = loadInstalled().then(() => undefined).catch(() => { installedPrimed = null; });   // 못 받았으면 다음에 다시
  return installedPrimed;
}
/** 설치 앱을 열었다(#/i/<인스턴스>) — 설 수 있는 앱이면 최근 기록에 적는다. 돌려주는 값 = 레일을 다시 그릴 일이 있나.
 *  목록을 다시 받아 잰다(공개 · 넣기가 그 사이 바뀌었을 수 있다). 못 받으면 받아 둔 행으로 재고, 거기에도 없는 앱은 적지 않는다(다음에 열 때 적힌다 — 모르는 앱을 «앱이 됐다» 로 올리지 않는다).
 *  정본 주소를 가진 빌트인(자료 · 확인할 것)은 앱 표의 줄이 맡고, 만드는 중인 앱은 적지 않는다(#4878). */
export async function noteInstalledAppOpened(appId: string): Promise<boolean> {
  const rows = await loadInstalled().catch(() => installedRows);
  const a = rows.find((x) => x.id === appId);
  if (!a || !installedRecentOk(a)) return false;
  noteAppUse(installedRecentKey(appId));
  return true;
}
function readRecent(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_STORE) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; }
  catch { return []; }
}
/** 최근 기록에서 뺀다(#5550 레일 최근 칸 우클릭 「독에서 삭제」) — 다시 열면 다시 적힌다. */
export function forgetAppUse(key: string): void {
  const cur = readRecent();
  if (!cur.includes(key)) return;
  try { localStorage.setItem(RECENT_STORE, JSON.stringify(cur.filter((k) => k !== key))); } catch { return; }
  shellPrefsPush();
}
/** 앱을 열었다 — 맨 앞으로. 같은 앱을 되풀이 열어도 줄이 늘지 않는다. */
export function noteAppUse(key: string): void {
  if (!key) return;
  key = viewOf(key)?.key || key;
  if (!isInstalledRecentKey(key)) {   // #4769 설치 앱의 키(`i:…`)는 표에 없어도 적는다 — 설 수 있는지는 그릴 때 목록(installedAppDefs)이 가른다
    const a = appByKey(key);
    if (!a || a.hidden) return;   // 문이 없는 앱은 '최근'에도 안 선다 — 서면 최근 줄이 문 없는 앱을 만든다
  }
  const next = [key, ...readRecent().filter((k) => k !== key)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_STORE, JSON.stringify(next)); } catch { /* 못 남겨도 이번 화면은 된다 */ }
  shellPrefsPush();   // #2460 — 최근 줄은 계정의 것이다(다른 기기에서도 같은 줄이 뜬다)
}
/**
 * 최근 쓴 앱 n개. 기록이 모자라면 **표 순서로 채운다** — 처음 온 사람에게 빈 줄을 보이지 않기 위해서다
 * (빈 줄은 '아직 아무것도 없다'가 아니라 '고장'으로 읽힌다).
 */
export function recentApps(n: number): AppDef[] {
  const vis = [...visibleApps(), ...installedAppDefs()];   // #4769 설치한 앱도(표 뒤에) — 홈의 「최근에 연 앱」 한 줄
  const byKey = new Map(vis.map((a) => [a.key, a]));
  const out: AppDef[] = [];
  for (const k of readRecent()) { const a = byKey.get(viewOf(k)?.key || k); if (a && !out.includes(a)) out.push(a); if (out.length >= n) return out; }
  for (const a of vis) { if (!out.includes(a)) out.push(a); if (out.length >= n) break; }
  return out;
}
export function appByKey(key: string): AppDef | null { return APPS.find((a) => a.key === key) || null; }
/** 이 앱을 여는 주소 — native 는 셸이 직접 그리는 제 주소(`#/sources`), 나머지는 액자(`#/app/<key>`). */
export function appHref(a: AppDef, query = ''): string {
  return (a.sections && matchedSection(a.sections, query)?.href) || a.href ||
    (a.kind === 'native' ? '#/' + a.route : '#/app/' + a.key);
}
/** 주소 첫 세그먼트로 native 앱을 되찾는다 — '지금 이 앱이 떠 있나'(레일 실행 중 점)를 판정하는 자리에서 쓴다. */
export function nativeAppByRoute(seg: string): AppDef | null { return APPS.find((a) => a.kind === 'native' && a.route === seg) || null; }

// 임베드 URL — **같은 문서**를 ?embed=1 로. location.pathname 은 이미 프리뷰 프리픽스(/preview/<id>/ui/)를 포함하므로
//  appUrl 을 거치지 않는다(거치면 프리픽스가 두 번 붙는다). 같은 경로 = 같은 API 베이스 = 같은 인증.
export function embedUrl(hash: string): string {
  const h = hash.replace(/^#\/?/, '');
  //  shell=classic — **이 앱은 클래식 페이지다**를 명시한다(#2208). 종전엔 embed=1 하나가 '끼워 넣은 판'과
  //   '클래식 셸을 써라' 두 뜻을 겸했는데, 그러면 embed 를 붙이는 **다른 자리**(곁칸 웹 칸 — web-url.ts 가
  //   우리 오리진에 자동으로 붙인다)까지 클래식으로 끌려간다. 뜻이 둘이면 플래그도 둘이어야 한다.
  return location.pathname + '?embed=1&shell=classic#/' + h;
}
export function classicUrl(hash: string): string {
  const h = hash.replace(/^#\/?/, '');
  return location.pathname + '?ui=classic#/' + h;
}
// 라이브 터미널 페이지(클래식 terminal.html) — 세션 하나의 xterm 화면.
//  embed=1(#1744): 이 페이지가 **세션 화면 안 프레임**으로 실릴 때. 그 안의 상단바·파일 탐색기는 세션 화면 상단바와
//   우패널로 이미 합쳐졌으므로 프레임 쪽은 크롬 없이 터미널만 그린다(상단바 둘이 겹쳐 보이던 것을 없앤다).
//   프레임 밖(단독 탭)에서는 embed 없이 종전 그대로 — 이 주소를 아는 곳이 여럿이다(프로젝트 화면·활동 로그 등).
export function terminalUrl(id: string, label: string, node?: string | null, opts?: { embed?: boolean }): string {
  return sessionTermUrl(id, { label, node, embed: opts?.embed });   // #1820 — 주소를 만드는 곳은 한 곳뿐이다
}
// 세션 하나만 담은 **팝아웃 창**(#1744) — 세션 화면의 [새 탭]이 여는 주소.
//  종전엔 terminal.html(터미널만)을 열었는데, 이제 같은 앱을 `?solo=1` 로 열어 **가운데 대화창 + 우패널**을 그대로
//  띄운다(왼쪽 사이드바만 없다 — v2/main.ts bootV2). 즉 새 탭과 본 화면이 같은 컴포넌트를 쓴다.
export function soloSessionUrl(id: string): string {
  return location.pathname + '?solo=1#/s/' + encodeURIComponent(id);
}

// ── 아이콘(라인, 채움 없음 — DS 규약) ──
const ICON_PATHS: Record<AppDef['icon'], string> = {
  //  #2016 — 선 아이콘은 icons.ts 한 벌이다. 대시보드(icon 이름은 home)는 위젯 판 넷, 설정은 이빨 있는 톱니.
  home: ICONS.dashboard, term: ICONS.term, chat: ICONS.chat, proj: ICONS.proj, wiki: ICONS.wiki, ctx: ICONS.ctx,
  sys: ICONS.sys, learn: ICONS.learn, liv: ICONS.liv, sess: ICONS.sess, web: ICONS.web, src: ICONS.src, tags: ICONS.tags, builder: ICONS.builder,
  link: ICONS.link, archive: ICONS.archive, trash: ICONS.trash,   // #5568 외부 앱 연결 · 지난 세션 · 휴지통
  import: ICONS.import, // #6559 가져오기 — 세 선이 한 선으로 모인다(종전 수집 · 증류 그림)
  agent: ICONS.agent,   // #5827 에이전트
  lock: ICONS.lock,     // #5918 암호 관리
  agile: ICONS.agile,   // #5975 애자일
  clock: ICONS.clock, preview: ICONS.preview,   // #6702 자동화 · 미리보기
};
/** 옛 주소 → 새 셸의 정본 주소(#4233). 분류체계는 맥락 관리의 탭(`#/categories` · 그 전의 `#/domainmap`)이었다가 앱이 됐다.
 *  클래식 액자로 싣지 않고 셸이 바로 넘긴다(액자를 싣고 그 안에서 다시 넘기면 한 박자 빈 화면이 선다). */
export const ROUTE_ALIAS: Record<string, string> = { categories: '#/taxonomy', domainmap: '#/taxonomy' };
/** 옛 주소면 새 주소, 아니면 null. `#/categories/<id>`(분류 하나)는 그 분류로 가고, 다른 옛 주소의 뒤 칸은 새 앱에 뜻이 없어 버린다. */
export function aliasRoute(page: string, segs: string[], params?: URLSearchParams): string | null {
  if (page === 'app') return productEntry(segs, params);
  if (page === 'projects') return legacyProjectsHash(segs);
  if (page === 'learn') return segs[1] === 'tour' ? '#/start/tour' : segs[1] === 'install' ? '#/start' : null;   // 둘러보기 · 설치 안내는 클래식 「시작하기」에 있다
  const to = ROUTE_ALIAS[page];
  if (!to) return null;
  return to + (page === 'categories' && segs[1] ? '/' + encodeURIComponent(decodeURIComponent(segs[1])) : '');
}
export function appIcon(icon: AppDef['icon'], cls?: string): SVGElement {
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'v2-ic ' + (cls || '')); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svgNs, 'path'); path.setAttribute('d', ICON_PATHS[icon]);
  svg.append(path); return svg;
}

// ── 런치패드 아이콘 — 유리 (#1841) ── 정의는 ./glass-icon.ts(리프)로 옮겼다(#3830, 맥락 관리 표지가 같은 문패를 쓴다).
//  여기서는 받아서 다시 내보낸다 — appGlassIcon 을 이 파일에서 import 하던 자리(views.ts)가 그대로 살아 있다.
import { appGlassIcon, builtinAppIcon, registerAppIcon, type AppIconSpec } from './glass-icon.js';
import { INSTALLED_RECENT_PREFIX, installedRecentEligible, installedRecentKey, isInstalledRecentKey } from '../lib/rail-lit.js';   // #4769 설치한 앱도 최근 줄에
export { appGlassIcon };

// ── 런치패드 오버레이 ──
//  전체 화면을 덮는 격자. 검색(제목·설명 부분일치)·Esc 로 닫기.
//   · 화면 앱(APPS 표) 클릭 = #/app/<key> 로 이동(가운데 iframe).
//   · 화면이 없는 설치 앱(org_app, #1780) 클릭 = openAppSession → 이 앱의 도구만 쓰는 대화를 열고 그 화면으로. 동의(grant)가 없으면
//     그때 동의 창이 뜬다. 설치 앱은 비동기로 불러와(listSessionApps) 도착하면 격자에 덧그린다(없으면 화면앱만 보인다).
//  설치된 앱(org_app) 중 **우리가 만든 빌트인**은 제 아이콘을 갖는다(glass-icon.ts builtinAppIcon). 남의 앱은 기본 그림이고, 열면 대화가 시작되는 앱에만 배지가 붙는다.

let padEl: HTMLElement | null = null;
let refreshPad: (() => void) | null = null;
window.addEventListener('lively:app-enabled', (event: Event) => {
  const change = (event as CustomEvent).detail;
  if (!change?.id) return;
  installedPrimed = null;
  if (!change.enabled) installedRows = installedRows.filter(item => item.id !== change.id);
  refreshPad?.();
});
let closingPad: HTMLElement | null = null;
//  #4632 셸이 아는 세션 · 프로젝트 — 앱 찾기가 «앱빌더가 새로 만드는 중인 앱» 을 가르는 데 쓴다(그 앱의 만들기 세션이 앱빌더 세션인가). 셸(main.ts)이 건다.
type PadCtx = { sessions: ReadonlyArray<{ id: string; label: string; projectId: number | null; owned?: boolean; task?: unknown }>; projects: ReadonlyArray<{ id: number; name: string }> };
let padCtx: (() => PadCtx) | null = null;
export function setLaunchpadContext(fn: () => PadCtx): void { padCtx = fn; }
/** #5820 앱 찾기 맨 위 「바로가기」 줄의 칸 하나 — 폰의 옛 아래 탭 바(홈 · 세션 목록 · 프로젝트 · 위키 · 나). */
export interface HubTile { key: string; title: string; icon: Element; on?: boolean; run: () => void }
let padHub: (() => HubTile[] | null) | null = null;
/** 폰 셸(mobile.ts)이 건다 — 열 때마다 불러 칸을 새로 짓는다(켜짐 · 내 얼굴 · 알림 점이 그때 값이다). null 을 돌려주면 줄이 서지 않는다(넓은 폭). */
export function setLaunchpadHub(fn: () => HubTile[] | null): void { padHub = fn; }
/** 칸 메뉴의 「독에 고정」 — 독은 레일이 쥔다. 레일이 이 파일을 들이므로 거꾸로 들이지 않고 받아 둔다. */
let padDockRows: ((key: string) => CtxRow[]) | null = null;
export function setPadDockRows(fn: (key: string) => CtxRow[]): void { padDockRows = fn; }
/** 이 앱을 앱빌더가 새로 만드는 중인가 — 이 브라우저의 새 앱 기록, 또는 그 앱의 만들기 세션이 앱빌더의 새 앱 세션(lib/builder-flow isBuildingSession). */
function buildingNow(a: SessionApp): boolean {
  if (studioRecBuildingFor(a.id)) return true;
  const ctx = padCtx ? padCtx() : null;
  const s = ctx && a.buildSession ? ctx.sessions.find((x) => x.id === a.buildSession) : null;
  if (!ctx || !s) return false;
  const p = s.projectId ? ctx.projects.find((x) => x.id === s.projectId) : null;
  return isBuildingSession(s.label, p ? p.name : '');
}
/** 이 앱의 만들기 세션이 **내 앱빌딩 세션**인가 — 그때만 ⋯ 메뉴에 「이어서 만들기」 를 세운다. 보통 AI 세션으로 만든 앱이면 그 세션이
 *  앱빌더의 새 앱 만들기로 열려 앱이 «만드는 중» 으로 쳐지고 앱 찾기에서 빠졌다 · 관리자는 남의 세션으로 들어갔다(감사 1-6). */
function myBuildSession(a: SessionApp): string {
  const ctx = padCtx ? padCtx() : null;
  const s = ctx && a.buildSession ? ctx.sessions.find((x) => x.id === a.buildSession) : null;
  if (!ctx || !s || s.owned === false || s.task) return '';
  const p = s.projectId ? ctx.projects.find((x) => x.id === s.projectId) : null;
  return isBuilderSession(s.label, p ? p.name : '') ? s.id : '';
}
// 마지막 입력이 손(포인터)이었나 키보드였나 — 앱 찾기를 여는 전환을 가른다(#5869 안 09: 키보드로 일으킨 동작은 움직이지 않는다).
//  openLaunchpad() 를 부르는 곳이 여러 군데라(레일 · 사이드바 · 홈 · 우클릭 메뉴 · 폰 맨 윗줄 …) 부르는 쪽에서 넘기지 않고 여기서 본다.
let lastInput: 'pointer' | 'key' = 'key';
document.addEventListener('pointerdown', () => { lastInput = 'pointer'; }, true);
document.addEventListener('keydown', () => { lastInput = 'key'; }, true);

function bindPadTileMenu(tile: HTMLElement, show: (x: number, y: number) => void, phone: boolean): void {
  let timer = 0, held = false, x = 0, y = 0;
  const cancelHold = (): void => { window.clearTimeout(timer); timer = 0; };
  tile.addEventListener('contextmenu', (e) => {
    const touchMenu = phone && (timer !== 0 || (e as PointerEvent).pointerType === 'touch');
    e.preventDefault(); e.stopPropagation(); cancelHold();
    if (held) return;
    held = touchMenu;
    show(e.clientX, e.clientY);
  });
  if (!phone) return;
  tile.addEventListener('pointerdown', (e) => {
    cancelHold(); held = false;
    if (e.pointerType !== 'touch' || !e.isPrimary || e.button !== 0) return;
    x = e.clientX; y = e.clientY;
    timer = window.setTimeout(() => {
      timer = 0;
      if (!tile.isConnected || !padEl?.contains(tile)) return;
      held = true; show(x, y);
    }, 480);
  });
  tile.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 8) cancelHold(); });
  for (const event of ['pointerup', 'pointercancel', 'pointerleave']) tile.addEventListener(event, cancelHold);
  tile.addEventListener('click', (e) => {
    if (!held || (!e.detail && (e as PointerEvent).pointerType !== 'touch')) return;
    held = false; e.preventDefault(); e.stopImmediatePropagation();
  }, true);
}

export function openLaunchpad(): void {
  closeLaunchpad();
  const phone = matchMedia('(max-width: 640px)').matches;
  const dismiss = (): void => closeLaunchpad(phone && lastInput === 'pointer');
  let apps = visibleApps();
  let canBuild = productOn(state.me, 'builder');
  let sApps: SessionApp[] = [];
  //  묶음 둘(#4554) — 「기본 앱」 · 「워크스페이스 앱」. 묶음마다 제목 한 줄 + 격자 하나. 빈 묶음은 제목째 안 선다.
  const body = el('div', { class: 'v2-pad-body' });
  //  #5820 「바로가기」 — 폰에서만(padHub 가 null 을 주면 없다). 검색 중엔 이름이 맞는 칸만 남고, 하나도 없으면 줄째 빠진다.
  const hub = padHub ? padHub() : null;
  const input = el('input', { class: 'v2-pad-search', type: 'search', placeholder: '앱 찾기', 'aria-label': '앱 찾기' }) as HTMLInputElement;
  let unavailable: AppSummary[] = [];
  // 중지된 앱은 속성만 볼 수 있다. 실행용 타일, 최근 앱, 고정 목록에는 섞지 않는다.
  const drawUnavailable = (): void => {
    body.querySelector('[data-group="inactive"]')?.remove();
    const q = input.value.trim().toLowerCase();
    const rows = unavailable.filter(a => a.id !== 'learn' && (!q || a.title.toLowerCase().includes(q) || a.id.toLowerCase().includes(q))
      && !(a.kind === 'screen' ? apps.some(s => s.key === a.id) : sApps.some(s => s.id === a.id)));
    if (!rows.length) return;
    body.querySelector('.v2-pad-empty')?.remove();
    body.append(el('details', { class: 'v2-pad-sec v2-pad-hid', 'data-group': 'inactive', open: !!q },
      el('summary', { class: 'v2-pad-sec-h v2-pad-hid-sum', text: (rows.every(a => a.status === 'disabled') ? '꺼진 앱 ' : '실행할 수 없는 앱 ') + rows.length }),
      el('div', { class: 'v2-pad-grid' }, rows.map(a =>
        el('button', { class: 'v2-pad-item', type: 'button', 'aria-label': a.title + ' 앱 속성', title: '앱 속성',
          onclick: () => openAppProperties(a, undefined, closeLaunchpad) },
        el('span', { class: 'v2-pad-ico' }, appGlassIcon(appByKey(a.id)?.icon ?? builtinAppIcon(a.id, true))), el('b', { text: a.title }),
        el('span', { class: 'v2-pad-badge', text: appState(a) }))))));
  };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const hidden = new Set(readPadHidden());
    // 이름에 맞은 것이 설명에만 맞은 것보다 앞에 온다 — Enter 가 맨 앞을 여니 순서가 곧 정답이어야 한다.
    //  ('프' 를 치면 설명에 '프로젝트'가 든 홈이 아니라 프로젝트 앱이 먼저다.) sort 는 안정 정렬이라 동점은 원래 차례.
    const rank = (t: string) => { const i = t.toLowerCase().indexOf(q); return i === 0 ? 0 : i > 0 ? 1 : 2; };
    type Tile = { node: HTMLElement; rank: number; group: PadGroup; tid: string };
    //  #4600 칸마다 「앱 찾기에서 숨기기 / 앱 찾기에 다시 표시」 — 우클릭, 또는 호버에 뜨는 ⋯. 숨긴 칸은 격자 아래 접힌 묶음으로 가고(검색 중엔 제 자리에 표시로),
    //   다시 넣으면 돌아온다. 지우는 게 아니다 — 주소로는 그대로 열린다.
    const decorate = (node: HTMLElement, tid: string, title: string, ws?: SessionApp, app?: AppDef): HTMLElement => {
      const isHidden = hidden.has(tid);
      //  만들던 앱이면 「이어서 만들기」 가 맨 위에 선다(#4592 앱 만들기) — 이 브라우저의 기록, 없으면 서버가 아는 만들기 세션(#4667 · 다른 기기에서 만든 것도).
      const draft = canBuild && tid.startsWith('i:') ? (studioRecForApp(tid.slice(2)) || (ws && myBuildSession(ws) ? { sid: myBuildSession(ws) } : null)) : null;
      //  워크스페이스 앱(남이 만든 것 포함)은 「내 사본을 만들어 고치기」 · 「원본 고치기」 — ⑧ 남이 만든 앱을 내게 맞게(#4592 원준 2026-10-11).
      const forApp = ws ? { id: ws.id, title: ws.title, by: ws.madeBy, place: (ws.studio && (ws.studio.place === 'side' || ws.studio.place === 'full' || ws.studio.place === 'both') ? ws.studio.place : undefined) as any } : null;
      const menu = (x: number, y: number) => ctxMenu(x, y, [
        { label: '열기', icon: MENU_ICON.open, run: () => node.click() },
        ...(app ? windowRow(appHref(app, q)) : []),
        appPropertiesRow(tid, undefined, closeLaunchpad),
        ...(draft ? [{ label: '이어서 만들기', icon: MENU_ICON.resume, run: () => { closeLaunchpad(); location.hash = builderRoute('resume', draft.sid); } }] : []),
        ...(canBuild && forApp ? [
          { label: '내 사본을 만들어 고치기', icon: MENU_ICON.copy, run: () => { closeLaunchpad(); location.hash = builderRoute('app', forApp.id, 'copy'); } },
          ...(ws && ws.canEdit ? [{ label: '원본 고치기', icon: MENU_ICON.edit, run: () => { closeLaunchpad(); location.hash = builderRoute('app', forApp.id, 'edit'); } }] : []),
        ] : []),
        { sep: true, label: '' },
        ...(app ? [...(padDockRows ? padDockRows(app.key) : []), copyLinkRow(appHref(app, q)), { sep: true, label: '' }] : []),
        { label: isHidden ? '앱 찾기에 다시 표시' : '앱 찾기에서 숨기기', icon: isHidden ? 'eye' : 'x', run: () => { togglePadHidden(tid); draw(); } },
      ], { title });
      bindPadTileMenu(node, menu, phone);
      const more = el('span', { class: 'v2-pad-more', role: 'button', tabindex: '0', title: '더 보기', 'aria-label': `「${title}」 더 보기`,
        onclick: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); menu(r.right, r.bottom + 4); },
        onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); menu(r.right, r.bottom + 4); } } },
        lineIcon('more', 'v2-ic'));
      node.append(more);
      if (isHidden && q) node.append(el('span', { class: 'v2-pad-badge v2-pad-badge--hidden', text: '숨긴 앱' }));
      return node;
    };
    //  화면 앱은 이름 · 설명 · 옛 이름(aka)으로 거른다(#4233). 통합검색(omni.ts)과 같은 잣대다.
    const screen: Tile[] = apps.filter((a) => appMatches(a, q))
      .sort((a, b) => appRank(a, q) - appRank(b, q)).map((a) => {
        const tid = padTileId('screen', a.key), at = foundScreen(a, q);
        return {
        rank: appRank(a, q), group: a.group || 'base', tid,
        node: decorate(el('a', { class: 'v2-pad-item', role: 'listitem', href: appHref(a, q), title: a.desc, onclick: () => closeLaunchpad() },
          el('span', { class: 'v2-pad-ico' }, appGlassIcon(a.icon)),
          el('b', { text: a.title }), at ? el('small', { class: 'v2-pad-origin', text: at }) : null), tid, a.title, undefined, a) };
      });
    //  ⚠ 화면 앱 표(APPS)에 이미 있는 빌트인은 여기서 뺀다 — 안 그러면 같은 앱이 격자에 두 번 선다(자료, #2423).
    //   표 쪽이 이긴다: 아이콘·설명·최근·독 고정이 전부 그 줄에 달려 있다.
    //  #4632 앱빌더가 새로 만들고 있는 앱은 앱으로 서지 않는다(원준 2026-10-15 «끝까지 안 만들었는데 왜 먼저 앱으로 나와») — 나만 보는 앱 · ⑤ 넣기 전 ·
    //   만들기 세션이 앱빌더의 새 앱 세션. 그 앱은 앱빌더 「만들던 앱」 에 선다(같은 자 — lib/builder-flow isAppInProgress). 넣거나 공개하면 여기 선다.
    //   보통 AI 세션이 저장한 앱 · 앱빌더에서 고치는 중인 쓰던 앱은 그대로 선다.
    //  #5827 — 같은 문인지는 id 만이 아니라 정본 주소로도 본다(패키지 id 가 표의 키와 다른 앱 — 에이전트). system 이 없는 보통 앱은 id 가 표의 키와 같아도 가리지 않는다(lib/app-gate).
    const session: Tile[] = sApps.filter(separateApp)
      .filter((a) => !isAppInProgress(a, buildingNow(a)))
      .filter((a) => !q || a.title.toLowerCase().includes(q) || a.id.toLowerCase().includes(q) || matchedSection(installedSections(a), q))
      .sort((a, b) => rank(a.title) - rank(b.title)).map((a) => {
      const at = matchedSection(installedSections(a), q);
      const hasUi = hasAppScreen(a);   // UI 앱이면 UI 를 연다(샌드박스 iframe · 서버가 화면을 만드는 앱 포함), 아니면 이 앱의 도구만 쓰는 대화.
      //  정본 주소를 갖는 빌트인(확인할 것·자료)은 **화면 앱**이다 — UI 페이지가 없다고 «대화» 라고 적으면
      //   배지가 거짓말을 한다(그 앱을 열어도 AI 세션은 안 뜬다). 셋을 가르는 축은 pages 가 아니라 '무엇으로 뜨나'다.
      const isScreen = !!a.system?.route || hasUi;
      const node = el('button', { class: 'v2-pad-item v2-pad-item--app', role: 'listitem', type: 'button',
        title: isScreen ? '앱이에요. 열면 이 앱의 화면이 창으로 열려요.' : '앱이에요. 열면 이 앱의 도구만 쓰는 대화가 열려요.',
        onclick: () => { closeLaunchpad(); if (at) location.hash = at.href; else void openAppEntry(a); } },
        el('span', { class: 'v2-pad-ico' }, (() => { const own = registerAppIcon(a.id, a.icon); return own ? appGlassIcon(own) : appGlassIcon(builtinAppIcon(a.id, hasUi)); })()),   // #4769 선언한 그림이 있으면 그것
        el('b', { text: a.title }),
        //  배지는 열면 대화가 시작되는 앱에만 단다(#4554, 원준 2026-10-04 "앱 이라고 뱃지 달려있는데 그거 없애줘"). 화면이 뜨는 앱은 앱 표의
        //   화면 앱과 여는 방식이 같아 따로 말할 것이 없다. 화면이 없는 앱은 누르면 대화가 열리므로 남긴다.
        isScreen ? null : el('span', { class: 'v2-pad-badge', text: '대화' }),
        //  #4667 나만 보는 앱(공개 전 — 나에게만 이 칸이 선다) · 내 초안이 걸린 공개 앱(나는 초안을, 남은 공개 판을 본다).
        a.visibility === 'me' ? el('span', { class: 'v2-pad-badge v2-pad-badge--mine', text: '나만', title: '공개하지 않은 앱이라 나에게만 보여요. 앱빌더 배포 설정에서 공개할 수 있어요.' })
          : a.draft && a.view === 'installed' ? el('span', { class: 'v2-pad-badge v2-pad-badge--draft', text: '내 버전', title: verJ(a.draft.versionNo, '은') + ' 나에게만 보이는 버전이에요. 다른 사람은 공개 버전을 써요.' }) : null,
        //  #4592 ⑦ 팀에 알리기의 흔적 — 일주일 안에 생긴 워크스페이스 앱은 「새로 · 누구」, 사본은 「원본: …」(만든 사람 · 원본은 서버 기록 #4667).
        a.visibility !== 'me' && a.source.kind !== 'builtin' && a.installedAt && Date.now() - a.installedAt < 7 * 86400000 ? el('span', { class: 'v2-pad-badge v2-pad-badge--new', text: '새로' + (a.madeBy ? ' · ' + a.madeBy : '') }) : null,
        a.origin && a.origin.title ? el('small', { class: 'v2-pad-origin', text: '원본: ' + a.origin.title }) : null,
        at ? el('small', { class: 'v2-pad-origin', text: at.title }) : null);
      //  묶음(#4554 · #4592): 제품에 실려 왔고 셸이 직접 그리는 앱(system)만 기본 앱. 그 밖(세션이 만든 것 · 설치한 것 · 실려 왔지만
      //   워크스페이스가 고쳐 쓰는 「장표 수정」 같은 앱)은 워크스페이스 앱 — lib/app-match padGroupOfInstalled.
      const tid = padTileId('installed', a.id);
      const group = padGroupOfInstalled(a.source.kind, !!a.system);
      return { node: decorate(node, tid, a.title, group === 'workspace' && hasUi ? a : undefined), rank: rank(a.title), group, tid };
    });
    const all = [...screen, ...session];   // 묶음 안의 차례: 화면 앱 먼저, 설치된 앱이 뒤(종전 격자와 같다)
    //  #4600 뺀 칸은 검색 중이 아니면 격자에서 빠져 아래 묶음으로(lib/pad-hidden.ts padPlacement). 검색 중엔 제 묶음에 「뺀 앱」 표시로 선다 —
    //   이름을 쳐서 찾았는데 안 보이면 «없어졌다» 로 읽히기 때문이다.
    const tiles = all.filter((t) => padPlacement(t.tid, hidden, !!q) !== 'hidden');
    const gone = all.filter((t) => padPlacement(t.tid, hidden, !!q) === 'hidden');
    //  「+ 새 앱」(#4592, 원준 2026-10-10) — 워크스페이스 앱 묶음의 마지막 칸. 누르면 앱 찾기가 닫히고 앱 만들기 화면으로 간다.
    //   워크스페이스 앱이 하나도 없어도 이 칸 때문에 묶음이 선다(«만들 수 있다» 가 보여야 한다). 검색 중에는 '새 앱 · 만들기' 로 찾을 때만.
    const newTile = el('button', { class: 'v2-pad-item v2-pad-item--app v2-pad-item--new', role: 'listitem', type: 'button', title: '새 앱을 만들어요. AI와 말로 만들어요.',
      onclick: () => { closeLaunchpad(); location.hash = builderRoute('new'); } },   // #/builder/new — ① 이 바로 선다(앱빌더 틀 안) · 새로고침해도 그 자리
      el('span', { class: 'v2-pad-ico v2-pad-ico--new', 'aria-hidden': 'true' }, lineIcon('plus', 'v2-ic')),
      el('b', { text: '새 앱' }));
    const showNew = canBuild && (!q || '새 앱 만들기 추가 new'.includes(q));
    const hubTiles = (hub || []).filter((h) => !q || h.title.toLowerCase().includes(q));
    const hubSec = hubTiles.length ? el('section', { class: 'v2-pad-sec v2-pad-hub', 'data-group': 'hub', 'aria-label': '바로가기' },
      el('h3', { class: 'v2-pad-sec-h', text: '바로가기' }),
      el('div', { class: 'v2-pad-grid', role: 'list' }, ...hubTiles.map((h) =>
        el('button', { class: 'v2-pad-item v2-pad-item--hub' + (h.on ? ' on' : ''), role: 'listitem', type: 'button', 'data-hub': h.key,
          'aria-current': h.on ? 'page' : 'false', onclick: () => h.run() },
          el('span', { class: 'v2-pad-ico' }, h.icon), el('b', { text: h.title }))))) : null;
    body.replaceChildren(...(hubSec ? [hubSec] : []), ...PAD_GROUPS.map((g) => {
      const mine = tiles.filter((t) => t.group === g.key).map((t) => t.node);
      if (g.key === 'workspace' && showNew) mine.push(newTile);
      if (!mine.length) return null;
      return el('section', { class: 'v2-pad-sec', 'data-group': g.key, 'aria-label': g.title },
        el('h3', { class: 'v2-pad-sec-h', text: g.title }),
        el('div', { class: 'v2-pad-grid', role: 'list' }, ...mine));
    }).filter((n): n is HTMLElement => !!n));
    if (gone.length) {
      //  접힌 채로 선다 — 뺐다는 사실은 보이되 자리는 안 차지하게. 펴면 칸이 그대로(누르면 열리고, ⋯ · 우클릭으로 다시 넣는다).
      body.append(el('details', { class: 'v2-pad-sec v2-pad-hid', 'data-group': 'hidden' },
        el('summary', { class: 'v2-pad-sec-h v2-pad-hid-sum', text: `숨긴 앱 ${gone.length}` }),
        el('p', { class: 'v2-pad-hid-note', text: phone ? '앱을 길게 누르고 「앱 찾기에 다시 표시」를 누르세요.' : '앱을 우클릭하고 「앱 찾기에 다시 표시」를 누르세요.' }),
        el('div', { class: 'v2-pad-grid', role: 'list' }, ...gone.map((t) => t.node))));
    }
    //  검색 중이면 Enter 로 열릴 칸 하나를 보인다. 묶음이 둘이라 «맨 앞 칸» 이 아니라 **가장 잘 맞은 칸**이다 —
    //   위 묶음의 설명에만 맞은 앱이 아래 묶음의 이름이 맞은 앱을 이기면 안 된다. 동점은 화면 순서(위 묶음 먼저).
    if (q && tiles.length) {
      const shown = PAD_GROUPS.flatMap((g) => tiles.filter((t) => t.group === g.key));
      shown[padBestIndex(shown.map((t) => t.rank))].node.classList.add('is-first');
    }
    if (!tiles.length && !gone.length) body.append(el('p', { class: 'v2-pad-empty', text: '맞는 앱이 없어요.' }));
    else if (!tiles.length) body.prepend(el('p', { class: 'v2-pad-empty', text: '앱을 모두 숨겼어요. 아래에서 다시 표시할 수 있어요.' }));
    drawUnavailable();
  };
  input.addEventListener('input', draw);
  // 스포트라이트처럼 Enter 는 가장 잘 맞은 결과를 연다 — 이름을 몇 글자 치고 바로 들어가는 길.
  input.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Enter') return;
    const first = (body.querySelector('.v2-pad-item.is-first') || body.querySelector('.v2-pad-item')) as HTMLElement | null;
    if (first) { e.preventDefault(); first.click(); }
  });
  // 검색칸 하나만 띄운다(맥 스포트라이트) — 제목·설명 줄은 없앴다.
  //  데스크톱의 닫기는 Esc 와 배경 클릭이고, 칸 오른쪽 esc 키캡이 그걸 알린다.
  //  ⚠ 폰·태블릿엔 Esc 가 없고 격자가 화면을 거의 다 덮어 «배경» 을 누를 자리도 없다 — 나갈 길이 없었다(#4230).
  //   그래서 칸 오른쪽에 [취소](아이폰 스포트라이트와 같은 자리)를 두고, 터치 화면에서만 세운다(40-v2.css).
  //   격자의 빈칸(항목 사이·마지막 줄 뒤 · 묶음 사이)을 누르는 것도 배경을 누른 것으로 친다 — 앱 칸 · 검색 줄 · 묶음 제목만 뺀다.
  const pad = el('div', { class: 'v2-pad' + (phone ? ' v2-pad--phone' : ''), role: 'dialog', 'aria-label': '앱 찾기', 'data-by': lastInput,
    onclick: (e) => { if (!(e.target as Element).closest('.v2-pad-item, .v2-pad-top, .v2-pad-sec-h, .v2-pad-hid-note, .pn-ctx')) dismiss(); } },
    el('div', { class: 'v2-pad-top' },
      el('div', { class: 'v2-pad-field' },
        sv('svg', { class: 'v2-pad-mag', viewBox: '0 0 24 24', 'aria-hidden': 'true' },
          sv('circle', { cx: '11', cy: '11', r: '6.75' }),
          sv('path', { d: 'M16.1 16.1 21 21' })),
        input,
        el('kbd', { class: 'v2-pad-esc', text: 'esc' })),
      el('button', { class: 'v2-pad-cancel', type: 'button', text: '취소', 'aria-label': '앱 찾기 닫기', onclick: dismiss })),
    body) as HTMLElement;
  //  #5820 폰(바로가기 줄이 선 때)은 검색칸에 초점을 주지 않는다 — 주면 키보드가 올라와 바로가기 · 격자를 가린다. 찾으려면 칸을 누르면 된다.
  padEl = pad;
  document.body.append(pad); draw(); if (!phone && !hub) input.focus();
  let revision = 0;
  const refresh = () => {
    const current = ++revision;
    void listSessionApps().then(a => {
      if (padEl !== pad || current !== revision) return;
      apps = visibleApps();
      canBuild = productOn(state.me, 'builder');
      sApps = a;
      draw();
    });
    // 검색어와 펼쳐 둔 목록을 보존하고 가장 최근 조회만 반영한다.
    void inactiveApps().then(a => {
      if (padEl === pad && current === revision) { unavailable = a; drawUnavailable(); }
    }).catch(() => { /* 이전 서버에서도 기존 앱 찾기는 유지한다. */ });
  };
  refreshPad = refresh;
  refresh();
  document.addEventListener('keydown', padKey);
}
function padKey(e: KeyboardEvent): void { if (e.key === 'Escape') closeLaunchpad(); }
export function closeLaunchpad(animate = false): void {
  closingPad?.remove(); closingPad = null;
  const pad = padEl;
  padEl = null;
  refreshPad = null;
  document.removeEventListener('keydown', padKey);
  if (!pad) return;
  if (animate !== true || matchMedia('(prefers-reduced-motion: reduce)').matches) { pad.remove(); return; }
  closingPad = pad;
  pad.inert = true;
  pad.classList.add('is-closing');
  window.setTimeout(() => {
    pad.remove();
    if (closingPad === pad) closingPad = null;
  }, 190);
}

// ── 앱 프레임 — 중앙에 iframe 하나. 헤더 한 줄(앱 이름 · 새 탭 · 클래식으로) 외엔 크롬이 없다. ──
//  #1841 — 안의 화면이 프로젝트 탭 문법의 머리(빵부스러기·뷰 탭·툴바)를 스스로 그리는 앱(FRAMELESS)은 이 띠를 안 단다.
//   '클래식 화면 · 그대로 실림' 띠가 그 머리 위에 한 줄 더 얹히면 제목이 두 번 보이고 액자 티가 난다. 새 탭 열기는 그 화면의 ⋯ 메뉴가 든다.
//  #4553 — 세션 이력(sessions)도 제 머리를 그린다: 사이드바에서 고른 범위를 말하는 빵부스러기(sessions-app.ts). 띠가 그 위에 얹히면 이름이 두 번 선다.
const FRAMELESS = new Set(['terminal', 'projects2', 'knowledge', 'context', 'learn', 'start', 'onboarding', 'sessions']);
export function appFrame(hash: string, title: string, opts?: { live?: boolean; src?: string; onMove?: (hash: string) => void }): HTMLElement {
  const src = opts?.src || embedUrl(hash);
  const frame = el('iframe', { class: 'v2-frame', src, title, loading: 'eager', allow: 'clipboard-read; clipboard-write' }) as HTMLIFrameElement;
  // 하위 라우트(#/k/… · #/trash · #/start/…)도 같은 앱이다 — CLASSIC_PAGES 로 앱 키를 먼저 접고 판정한다.
  //  (안 접으면 문서 페이지에만 '클래식 화면 · 그대로 실림' 띠가 되살아난다 — #1841 실측)
  const seg = hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  const key = CLASSIC_PAGES[seg] || seg;
  //  휴대폰의 하단 막대 자리(50-mobile.css .v2-tabpane::after)를 액자 안 바탕색으로 잇는다(#6920) — 회색 화면 밑에 흰 띠가 섰다.
  const tone = (): void => {
    try {
      const d = frame.contentDocument!, main = d.querySelector('main');
      const c = [main, d.body].map((n) => (n ? getComputedStyle(n).backgroundColor : '')).find((v) => v && v !== 'transparent' && !/, 0\)$/.test(v));
      if (c) frame.closest<HTMLElement>('.v2-tabpane')?.style.setProperty('--frame-bg', c);
    } catch { /* 닫힌 액자 */ }
  };
  frame.addEventListener('load', () => {
    tone(); setTimeout(tone, 700);
    try {
      const moved = (): void => { const at = frame.contentWindow?.location.hash; if (at) opts?.onMove?.(at); };
      frame.contentWindow!.addEventListener('hashchange', () => { moved(); setTimeout(tone, 500); });
      moved();
      new MutationObserver(tone).observe(frame.contentDocument!.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch { /* 닫힌 액자 */ }
  });
  frame.dataset.appKey = key;   // #2043 — 같은 앱이면 셸이 액자를 다시 싣지 않고 안의 주소만 바꾼다(main.ts 클래식 분기)
  if (!opts?.live && FRAMELESS.has(key)) {
    const pop = el('a', { class: 'v2-frame-pop', href: classicUrl(hash), target: '_blank', rel: 'noopener', title: '새 창에서 열기', 'aria-label': '새 창에서 열기' }, lineIcon('outward'));
    return el('div', { class: 'v2-app v2-app-frameless' }, pop, frame);
  }
  const head = el('div', { class: 'v2-frame-h' },
    el('b', { class: 'v2-frame-t', text: title }),
    opts?.live ? el('span', { class: 'v2-frame-sub', text: '라이브 세션' }) : null,
    el('span', { class: 'v2-frame-acts' },
      el('a', { class: 'btn-text', href: opts?.src ? src : classicUrl(hash), target: '_blank', rel: 'noopener', text: '새 창에서 열기' }),
      key === 'dashboard' && !opts?.live ? appPropertiesButton(key, title) : null));
  return el('div', { class: 'v2-app' }, head, frame);
}
