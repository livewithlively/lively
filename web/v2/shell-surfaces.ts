// v2/shell-surfaces.ts — 셸의 **최상위 화면 대장**(#1780).
//
// 왜 이 파일이 있나 — 앱 계층(#1780)을 세워 두고도 화면은 계속 앱 **밖에서** 늘어났다. 새 화면 하나를
//  라우터 if-else 에 한 줄 더하면 끝이라, 앱 매니페스트·AppInstance·권한·창 규칙을 **아무도 안 거치고** 생긴다.
//  그렇게 생긴 화면은 탭·인스턴스 정체성이 없어서 프로젝트 귀속도, 권한 축소도, 재시작·복원도 못 받는다.
//
// 그래서 규칙을 파일 하나로 못박는다: **최상위 화면은 여기 등록되지 않으면 존재할 수 없다.**
//  · 라우터의 `page === '<x>'` 분기와 이 대장은 1:1 이어야 한다(가드: scripts/shell-surface-registry.test.mjs).
//  · 새 화면을 만들면 가드가 빨간불이 되고, 그때 셋 중 하나를 **명시적으로** 골라야 한다 —
//    앱(app)인가, OS 표면(os)인가, 아직 앱이 아니지만 앱화 대상(todo)인가.
//  · 맥락 없는 세션이 와도 이 선택을 건너뛸 수 없다. 그게 이 대장의 목적이다.
//
// ⚠ `todo` 는 **줄어들기만 한다**. 가드가 개수를 지켜본다 — 늘리려면 그 규칙을 먼저 고쳐야 하고,
//  그건 곧 "앱 계층을 안 쓰기로 한다"는 결정이라 사람 눈에 걸린다.

/** 최상위 화면 하나의 정체. */
export type ShellSurface =
  /** 앱이다 — AppPackage 로 뜬다(매니페스트·AppInstance·권한·창 규칙을 전부 받는다). */
  | { kind: "app"; appId: string; note?: string }
  /** OS 표면이다 — 앱이 **아니어야** 하는 이유가 있다. 이유 없이 여기 넣지 마라. */
  | { kind: "os"; why: string }
  /** 아직 앱이 아니다 — 앱화 대상. plan 은 "무엇으로 만들 것인가". */
  | { kind: "todo"; plan: string };

/**
 * 라우트 첫 segment → 그 화면의 정체. 빈 문자열('')은 홈이다.
 *
 * 설계 근거(지식 `os-app-layer-design-v2-1-consolidated-1780` §6): OS 가 소유하는 것은
 *  글로벌 좌측 사이드바 · 상단 탭 줄 · 탭 생애주기 · 사용자 인증 · 권한 중개 · AppInstance route 다.
 *  그 밖에 **client area 를 채우는 화면은 앱**이다. 아래 분류는 그 선을 그대로 따른다.
 */
export const SHELL_SURFACES: Record<string, ShellSurface> = {
  // ── OS 표면 — 앱이 아니어야 하는 이유가 분명한 것 ──
  "": { kind: "os", why: "홈은 앱을 여는 런처 자체다. 앱을 여는 곳이 앱이면 순환이다(무엇으로 홈을 여나)." },
  dashboard: { kind: "os", why: "홈의 옛 주소 — 같은 화면으로 접힌다(routeKey 가 'home' 으로 정규화)." },
  welcome: { kind: "os", why: "처음 설정(#1813) — 앱을 열 자격 자체를 만드는 화면이라 앱보다 앞선다. 인증·온보딩은 OS 몫." },
  i: { kind: "os", why: "AppInstance 를 싣는 OS 라우트다. 이 라우트가 앱을 열지, 이것이 앱인 것은 아니다." },
  p: { kind: "os", why: "프로젝트 주소는 그 방의 맨 위 세션으로 보내는 문일 뿐 자체 화면이 없다(원준 2026-08-20 — '주소는 늘 세션')." },
  full: { kind: "os", why: "「크게 보기」 가 새 탭에 띄우는 그 앱의 화면 가득 액자(#/full/<앱>?s=<세션>) — i 와 같이 앱을 싣는 OS 라우트일 뿐 자체 화면이 없다(원준 2026-10-12 «크게보기를 누르면 바로 거기로 · 모달 띄우지 말고»)." },
  "app-open": { kind: "os", why: "#4480 앱 주소(<앱>-<워크스페이스>.lvly.app)로 직접 들어온 사람을 로그인시킨 뒤 일회용 코드를 받아 앱 주소로 돌려보내는 인증 경유지 — 화면이 없다(«여는 중» 한 줄뿐)." },
  "app-grant": { kind: "os", why: "#4482 앱 주소를 새 탭 · 폰으로 연 사람이 그 앱 사용 동의를 받으러 왔다가 앱 주소로 돌아가는 동의 경유지 — 화면이 없다(동의 창 · 결과 한 줄뿐). 동의 창은 셸의 것이라 앱이 소유할 수 없다." },
  "messenger-link": { kind: "os", why: "#6668 메신저(슬랙)에서 리브가 준 한 번짜리 주소로 와서 그 메신저 계정을 내 라이블리 계정에 잇는 본인 확인 자리 — 신원을 잇는 일은 계정의 문이라 앱이 소유할 수 없다(앱 principal 에는 me_messenger_link 가 닫혀 있다)." },
  ask: { kind: "os", why: "#5713 세션 요청의 주소(#/ask/<요청 id>) — 로컬 터미널의 AI 가 사람에게 주는 링크가 오는 자리. 그 요청을 건 세션 화면으로 넘기고(그 세션 사이드바의 «요청» 탭이 그 카드를 짚는다), 세션을 못 찾을 때만 요청 카드를 직접 보인다. 자격 입력칸은 그 사람의 금고에 쓰는 셸의 문이라 앱이 소유할 수 없다(앱 principal 에는 session_ask_* 가 닫혀 있다 — apps/app-context)." },
  "open": { kind: "os", why: "#4769 설치한 앱의 문(#/open/<앱 id>?…) — 레일 · 홈 최근 줄 · 앱 알림의 href 가 오는 자리. 인스턴스를 확보해 #/i/<인스턴스> 로 넘기고 물음표 뒤 값을 인스턴스 state 로 싣는 라우팅 경유지 — 화면이 없다(«여는 중» 한 줄). 인스턴스 id 는 사람마다 달라 주소가 될 수 없어 앱 id 로 여는 문이 셸에 있어야 한다." },

  // ── 이미 앱인 것 ──
  s: { kind: "app", appId: "ai-session", note: "세션 딥링크. v2.2 §7 대로 #/s/<id> 를 정본으로 유지하고, AppInstance 는 subject 로 멱등 확보한다." },

  // ── 앱화 대상 — 줄어들기만 한다 ──
  app: { kind: "todo", plan: "클래식 화면 iframe(#/app/<key>). APPS 표의 항목을 하나씩 builtin AppPackage(system.renderer)로 옮기고, 표가 비면 이 라우트도 없앤다." },
  agents: { kind: "app", appId: "agent-record", note: "에이전트(#5827) — 사업 목표를 맡은 에이전트의 목적 · 결정 · 믿음 · 성장을 보고, 변경안을 판정한다. project=global·single 빌트인. 딥링크 #/agents(목록) · #/agents/<key>(한 에이전트 · ?tab= · ?d=결정 · ?b=믿음) · #/agents/inbox(판정함). 화면은 apps/builtin/agent-record/ui, 재료는 에이전트 기록의 읽기(/api/ui/record/*)." },
  agile: { kind: "app", appId: "agile", note: "애자일(#5975) — 목표 → 계획 → 실행 가운데 계획 층. 주기(스프린트)의 계획 항목 · 날마다의 스크럼 · 주기 끝의 회고를 사람과 에이전트가 같이 적는다. project=global·single 빌트인. 딥링크 #/agile(계획 · ?c=주기 · ?v=보기 방식 · ?i=항목) · #/agile/scrum(스크럼) · #/agile/retro(회고). 화면은 apps/builtin/agile/ui, 재료는 코어 기록의 계획 도구(/api/ui/record/plan · scrum · retro)." },
  taxonomy: { kind: "app", appId: "taxonomy", note: "분류 편집(#4233 · #6689 앱 목록에서 빠져 위키의 한 화면이 됐다). 전체 지도(묶음 칸 · 분류마다 지식 수와 프로젝트 수) · 손볼 것 · 분류 상세(연결 그림 + 지식 · 프로젝트 목록). project=global·single 빌트인. 딥링크 #/taxonomy 와 분류 하나 #/taxonomy/<id> 가 정본이다." },
  sources: { kind: "app", appId: "sources", note: "자료(#2423) — 라이블리가 가진 원본을 출처별로 훑고 하나를 열어 원문을 본다. project=global·single 빌트인. 딥링크 #/sources 와 자료 하나 #/sources/<id> 가 정본이다." },
  f: { kind: "app", appId: "sources", note: "자료 보기(#4672) — 파일 링크(#/f?root=&path=) 하나를 자료 앱의 한 화면으로 연다: 미리보기 · 정보(종류 · 크기 · 위치 · 주소 · 볼 수 있는 사람 · 올린 사람 · 여기서 나온 지식) · 속한 프로젝트 · 앱으로 가는 문 · 내려받기. 화면 코드는 web/filepage.ts 한 벌(클래식 셸도 같은 코드). 링크 주소는 #1436 그대로 정본이다(서버 자료 링크 · file_address 가 이 꼴을 준다)." },
  learn: { kind: "app", appId: "learn", note: "사용 가이드(#4179). 클래식 액자에서 셸이 직접 그리는 화면으로 옮겼다. 첫 화면 #/learn · 문서 #/learn/docs/<문서> · 절 ?h=<절>. project=global·single 빌트인. 코드는 apps/builtin/learn." },
  builder: { kind: "app", appId: "builder", note: "앱빌더(#4632). 내가 만든 앱 · 만들던 앱 · 새 앱 — 앱 만들기 여섯 단계(apps/builtin/builder/ui/studio.ts)가 이 안에 선다. project=global·single 빌트인. 딥링크 #/builder · #/builder/new · #/builder/s/<세션> · #/builder/app/<앱> 이 정본. 앱빌더 프로젝트(#/p/<id>)로 가는 길도 여기로 온다." },
  inbox: { kind: "os", why: "받은 알림 이력(#1891 → #4180 → #6578) — 홈 머리줄의 종(notify-bell.ts)이 여는 페이지이고 종의 [전체 보기] 다. 앱이 아니다: 종 · 안 읽은 수 · 배너와 한 벌인 셸의 알림 자리라, 끄거나 지우거나 프로젝트에 붙이거나 레일 · 런치패드에 세울 일이 없다(그래서 #6578 에 기본 앱 패키지를 빼고 시더가 회수한다). 재료는 앱이 아니라 알림 표(me_notifications) — 주소 #/inbox 는 그대로다." },
  liv: { kind: "todo", plan: "리브 — 대화하는 화면이라 가장 앱다운 축에 든다. session subject 를 갖는 builtin 후보." },
  //  #5568(상민님 2026-11-16 «사이드바 하단 지난세션, 휴지통, 외부 앱 연결은 모두 앱 안에 넣고 사이드바에선 지워») — 셋을 앱으로 옮겼다. 종전엔 앱화 대상(todo)이었고 문은 사이드바 발치 도크였다.
  //   셋을 한 앱(보관함)으로 묶지 않았다 — 사람이 찾는 이름이 셋이고(지난 세션 · 휴지통 · 외부 앱 연결) 주소도 이미 셋이다. 화면은 apps/builtin/{archive,trash} · connect.ts.
  archive: { kind: "app", appId: "archive", note: "지난 세션(#1851 → #3778) — 멈춘 세션과 목록에서 치운 세션을 프로젝트로 묶어 보고 그대로 이어서 연다. project=global·single 빌트인. 딥링크 #/archive 가 정본이다." },
  trash: { kind: "app", appId: "trash", note: "휴지통(#1851 → #3778) — 버린 세션 · 프로젝트 · 자료 · 지식을 되돌리거나 완전히 지운다. project=global·single 빌트인. 딥링크 #/trash 가 정본이다. ⚠ 클래식 표에도 'trash' 가 있어 라우터에서 이 분기가 먼저 서야 한다(WIKI 옛 휴지통과 다르다)." },
  passwords: { kind: "app", appId: "passwords", note: "암호 관리(#5918) — 사이트 로그인 칸(아이디 · 비밀번호 · 일회용 번호)을 두고 AI 는 이름으로만 넣어 달라고 한다(값은 등록한 컴퓨터 안에서만 열린다). 내 칸 · 팀 칸 · AI 가 쓴 기록 · 기기. project=global·single 빌트인. 딥링크 #/passwords 가 정본이다. [나] 창 · 세션 카드는 여기로 잇기만 한다." },
  automation: { kind: "app", appId: "automation", note: "자동화(#6702) — 정해진 시각이나 간격에 도는 작업과 상시 에이전트. [고급 설정]에 있던 화면을 앱으로 꺼냈다(패널은 관리 화면의 것 — v2/admin-app.ts). project=global·single 빌트인. 화면은 apps/builtin/automation. 딥링크 #/automation · 상시 에이전트 #/automation/sessions 가 정본이다." },
  previews: { kind: "app", appId: "previews", note: "미리보기(#6702) — 아직 반영하지 않은 화면을 시험용으로 띄운다. [고급 설정]에 있던 화면을 앱으로 꺼냈다(패널은 관리 화면의 것). project=global·single 빌트인. 화면은 apps/builtin/previews. 딥링크 #/previews 가 정본이다." },
  connect: { kind: "app", appId: "connect", note: "외부 앱 연결 — 슬랙 · 노션 · 드라이브 같은 바깥 서비스를 잇는 현황판과 앱마다의 연결 화면. project=global·single 빌트인. 딥링크 #/connect · 앱 하나 #/connect/<앱> · 코드와 데이터 #/connect/_git · #/connect/_db 가 정본이다(서버가 만드는 연결 주소도 이 꼴 — capabilities/connect-status). 자격 · 권한 중개 자체는 서버(OS) 몫이고, 앱인 것은 그 화면이다." },
};

/**
 * 아직 앱이 아닌 클래식 화면(`#/app/<key>`) — `web/v2/apps.ts` 의 `APPS` 표와 같은 집합이어야 한다.
 *
 * 이 표는 **'아직 안 옮긴 것' 목록**이라 늘어나면 안 된다. 새 화면이 필요하면 여기 한 줄을 더하는 게 아니라
 *  앱(builtin AppPackage)으로 만든다 — 가드가 개수를 지켜본다.
 */
export const CLASSIC_BACKLOG = [
  // 'web' 은 browser builtin 앱으로 옮겨 여기서 빠졌다(2026-08-25) — 백로그가 줄어든 첫 항목.
  "dashboard", "terminal", "projects2", "knowledge", "context", "sessions", "system",   // 'learn' 은 native 앱으로 옮겨 빠졌다(#4179, 2026-09-27)
] as const;

/** 이 화면이 사이드바에서 어떤 키로 활성 표시되나 — 없으면 활성 표시를 하지 않는다. */
export function activeNavKey(page: string, id?: string): string {
  if (page === "" || page === "dashboard") return "home";
  if (page === "p" || page === "s") return page + ":" + (id ?? "");
  if (page === "f") return "sources";   // #4672 자료 보기는 자료 앱의 한 화면이다
  const s = SHELL_SURFACES[page];
  if (!s) return "";
  // OS 표면·앱화 대상 중 사이드바 도크에 자리가 있는 것만 활성 표시를 갖는다.
  return ["inbox", "sources", "taxonomy", "agents", "agile", "learn", "builder", "connect", "archive", "trash", "passwords", "automation", "previews", "liv"].includes(page) ? page : "";
}
