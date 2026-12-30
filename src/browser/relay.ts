// 브라우저 중계 (#4993) — AI 의 브라우저 명령을 **그 사람의 데스크톱 앱 안 브라우저**로 실어 나른다.
//
// ── 무엇을 하나 ───────────────────────────────────────────────────────────────
//  AI(세션의 하네스)가 `browser_*` 툴을 부르면 게이트웨이가 받는다. 그런데 브라우저는 게이트웨이에 없다 —
//  그 사람의 **데스크톱 앱 화면(웹 UI) 안 `<webview>`** 에 있다(#1829 브라우저 서피스). 그래서 게이트웨이는
//  명령을 그 화면으로 밀고(SSE), 화면이 실행한 결과를 받아(POST) 툴의 답으로 돌려준다. 그 사이를 잇는 것이 이 모듈이다.
//   AI ──MCP──▶ 게이트웨이(이 모듈) ──SSE cmd──▶ 데스크톱 앱 화면(web/v2/browser-host.ts) ──▶ <webview>
//                                  ◀──POST reply──
//
// ── 왜 화면으로 미나 (메인 프로세스가 아니라) ─────────────────────────────────
//  실측(Electron 43.8.3, 2026-10-25): 화면 코드(렌더러)에서 `<webview>` 의 capturePage·sendInputEvent·insertText·
//  executeJavaScript 가 전부 된다(클릭 isTrusted=true · 한글 입력 · 스크롤). 그래서 **데스크톱 앱을 다시 배포하지 않고**
//  웹 UI 배포만으로 이 기능이 선다 — 이미 깔린 앱이 그대로 받는다. 지식: lively-browser-ai-control-design-4993.
//
// ── 주소 = «워크스페이스 + 사람» ──────────────────────────────────────────────
//  매니지드는 게이트웨이 한 프로세스가 모든 워크스페이스를 서비스하고, 구성원 아이디는 워크스페이스마다 따로다
//  (notify-bus.ts 머리말 ①②와 같은 사정). 그래서 열쇠는 `<테넌트 slug>|<구성원>` 이다 — 아이디만 쓰면 다른
//  워크스페이스의 같은 아이디(john@a · john@b)가 서로의 브라우저를 부린다.
//
// ── 범위 — 한 프로세스 안(인메모리) ──────────────────────────────────────────
//  알림 버스(v6/notify-bus.ts)와 같은 전제다. SSE 를 물고 있는 것도 MCP 를 받는 것도 같은 프로세스다.
//  여러 인스턴스로 늘면 그때 외부 버스가 필요해진다.
//
// ── 컴퓨터가 여럿이면 (#6211) ──────────────────────────────────────────────────
//  한 사람이 데스크톱 앱을 여러 컴퓨터(맥미니 · 맥북)에서 켜 두면 화면이 여럿 붙는다. 컴퓨터마다 브라우저가 따로고 사이트 로그인도 따로다.
//  종전엔 명령마다 «지금 사람이 앞에 둔 창» 을 골라, 사람이 다른 컴퓨터를 만질 때마다 AI 의 명령이 그리로 옮겨 갔다 — 로그인이 없는
//  브라우저에서 일을 이어 하거나, 탭이 «없습니다» 가 됐다(상민 2026-12-14 «가장 마지막 세션 붙은 노드로 라우팅되는 문제»).
//  이제는: ① 화면이 컴퓨터 표시(고정 id · 이름 · 노드)를 알린다 ② 세션마다 «쓰는 컴퓨터» 를 기억한다 — 첫 명령이 간 컴퓨터, 또는 AI 가
//  computer 로 고른 컴퓨터 ③ 그 뒤 명령은 사람이 어느 창을 앞에 두든 그 컴퓨터로만 간다(끊겼으면 잠깐 기다리고, 그래도 없으면 알린다)
//  ④ 처음 고르기는 «그 세션 탭이 있는 컴퓨터 › 사람이 가장 최근에 만진 컴퓨터 › AI 가 마지막으로 일한 컴퓨터 › 앞에 있는 창» 이다
//  (2026-12-15 에 «사람이 만진 컴퓨터» 가 «AI 가 마지막으로 일한 컴퓨터» 앞으로 왔다 — rank 머리말). AI 는 browser_status 로 컴퓨터마다
//  탭을 한 번에 보고 고른다.
//  ⑤ 고른 컴퓨터는 세션 행에도 적는다(#6921 — pin-store.ts). 서버가 다시 떠도 그 컴퓨터를 기다리고, 남은 컴퓨터가 하나뿐이어도 저절로 옮기지 않는다.
//
// ⚠ 이 모듈은 **명령의 뜻을 모른다.** op·args 는 그대로 나르고, 판정(무엇을 할 수 있나)은 화면이 한다.
//  여기가 지키는 것은 셋뿐이다 — 주소(남의 브라우저로 가지 않는다) · 시간(답이 안 오면 끝낸다) · 끊김(기다리던 것을 깨운다).

import { sessionPinStore } from "./pin-store.js";

/** 화면과 주고받는 규약 판 — 화면이 hello 의 이 값으로 자기가 아는 판인지 본다. */
export const BROWSER_PROTOCOL = 1;

/** 한 사람이 동시에 물 수 있는 화면 수 — 데스크톱 앱 창·여러 컴퓨터. 넘으면 가장 오래된 것을 끊는다. */
export const MAX_HOSTS_PER_KEY = 8;
/** 한 사람 앞으로 동시에 기다릴 수 있는 명령 수 — AI 가 폭주해 화면을 묻어 버리지 않게. */
export const MAX_PENDING_PER_KEY = 24;
/** 화면 id 형식 — 화면이 부팅 때 지은 난수. 열쇠·로그에 쓰이는 값이라 모양을 좁힌다. */
export const HOST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export interface HostInfo {
  /** 화면을 띄운 앱 판(데스크톱 앱 버전) — 진단용. */
  app?: string;
  platform?: string;
  /** 이 화면이 도는 컴퓨터(#6211) — 스트림을 열 때부터 안다(다시 실린 화면이 같은 컴퓨터로 곧바로 이어지게). */
  computer?: ComputerReport;
  /** (#6584) 이 화면은 같은 명령을 두 번 받아도 한 번만 한다 — 스트림이 끊겼다 이어지면 기다리던 명령을 이어 갈 수 있다(RESUME_GRACE_MS). */
  resume?: boolean;
}

/**
 * 컴퓨터 표시(#6211) — 화면(web/v2/browser-host.ts)이 스트림 주소 · 상태 보고에 싣는다.
 *  사람의 데스크톱 앱이 여러 대면(맥미니 · 맥북) 컴퓨터마다 브라우저가 따로고 사이트 로그인도 따로다. 그래서 AI 가 컴퓨터를
 *  이름으로 보고 고르고, 한 번 고른(또는 처음 쓴) 컴퓨터를 그 세션이 계속 쓴다. 종전엔 명령마다 «지금 사람이 앞에 둔 창» 으로 가서
 *  두 컴퓨터 사이를 오갔다(상민 2026-12-14 «가장 마지막 세션 붙은 노드로 라우팅되는 문제»).
 */
export interface ComputerReport {
  /** 그 컴퓨터(데스크톱 앱 한 벌)의 고정 id — 화면이 저장소에 지어 둔 난수라 화면을 다시 실어도 같다. */
  id?: string;
  /** 사람이 읽는 이름 — 컴퓨터 이름(호스트 이름) · 노드 이름. */
  name?: string;
  /** 이 컴퓨터의 라이블리 노드 id(등록돼 있으면). */
  node?: string;
  /** 이 컴퓨터의 암호 관리 기기 열쇠 번호 — 어느 로그인이 이 컴퓨터에 있는지 맞춰 본다(값 아님 · 공개 열쇠 지문). */
  vault_key?: string;
}
export const COMPUTER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const NODE_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const VAULT_KEY_RE = /^[0-9a-f]{24}$/;

interface Computer { id: string; name: string | null; node: string | null; vault_key: string | null }

/** 화면이 보낸 컴퓨터 표시를 믿을 수 있는 모양으로만 받는다 — 모양이 틀린 칸은 버린다(없는 것과 같다). */
export function cleanComputer(c: ComputerReport | null | undefined): Computer | null {
  if (!c || typeof c !== "object") return null;
  const id = typeof c.id === "string" && COMPUTER_ID_RE.test(c.id) ? c.id : null;
  if (!id) return null;
  const name = typeof c.name === "string" ? c.name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || null : null;
  const node = typeof c.node === "string" && NODE_ID_RE.test(c.node) ? c.node : null;
  const vault_key = typeof c.vault_key === "string" && VAULT_KEY_RE.test(c.vault_key) ? c.vault_key : null;
  return { id, name, node, vault_key };
}

export interface HostState {
  /**
   * 사람이 마지막으로 이 화면을 **실제로 만진** 시각(ms · 그 컴퓨터의 시계) — 사람의 입력(누르기 · 키) · 창에 초점을 준 것.
   *  새 세션의 첫 명령이 갈 컴퓨터를 고를 때 쓴다(rank). 아직 만진 적이 없으면 화면은 이 칸을 보내지 않는다.
   *  ⚠ 옛 판 화면(2026-12-15 전에 실린 페이지)은 페이지가 실린 시각 · 서버에 붙은 시각을 여기 실어 보낸다 — 그 화면은 사람이
   *   실제로 만질 때까지 잠깐 «최근에 만진» 것으로 보인다. 가를 방법이 없어 받아들인다(화면을 새로 고치면 사라진다).
   */
  active_at?: number;
  /** 지금 창이 앞에 있나(그 앱이 본 document.hasFocus() && visible) — 아무도 없는 컴퓨터도 라이블리 창이 맨 앞이면 true 다. 그래서 «사람이 만졌다» 의 근거로 쓰지 않는다. */
  focused?: boolean;
  /** 이 화면이 탭을 쥐고 있는 세션들 — 같은 세션의 명령은 그 탭이 있는 화면으로 간다. */
  sessions?: string[];
  /** 이 화면이 도는 컴퓨터(#6211). */
  computer?: ComputerReport;
}

export interface HostSummary {
  id: string;
  connected_at: number;
  /** 사람이 이 화면을 실제로 만진 시각(ms) — **0 이면 모른다**(붙은 뒤로 만졌다는 보고가 없다). */
  active_at: number;
  focused: boolean;
  sessions: string[];
  app: string | null;
  platform: string | null;
  /** 이 화면 앞으로 보낸 명령이 답 없이 시간을 넘겼고, 그 뒤 화면이 아무 말도 없다(잠든 컴퓨터 · 끊긴 줄 · 멈춘 화면). */
  silent: boolean;
  /** 컴퓨터 고정 id — 표시가 없는 옛 화면은 화면 id(#6211). */
  computer: string;
  /** 사람이 읽는 컴퓨터 이름 — 표시가 없으면 «맥 컴퓨터 1a2b» 처럼 짓는다. */
  name: string;
  node: string | null;
  vault_key: string | null;
}

/** 명령 한 건이 실제로 간 곳(#6211) — 툴이 결과에 «어느 컴퓨터에서 했나» 를 싣는다. */
export interface Delivery {
  result: unknown;
  host: HostSummary;
}

/**
 * 세션이 쓰는 컴퓨터를 프로세스 밖에 적어 두는 자리(#6921). 서버가 새 판으로 다시 뜨면 메모리의 기억(pins)이 비고, 그때 먼저 붙은 다른 컴퓨터로
 *  명령이 갔다(2026-12-28 운영 실측: 23:46:57 재기동 → 맥북에서 하던 외부 앱 연결의 다음 누르기가 윈도우 컴퓨터의 다른 계정에 적용됐다).
 */
export interface PinStore {
  load(key: string, session: string): Promise<{ id: string; name: string } | null>;
  save(key: string, session: string, computer: { id: string; name: string }): Promise<void>;
}

/** 화면에 미는 명령 한 건. */
export interface BrowserCmd {
  id: string;
  op: string;
  /** 명령을 낸 세션(x-lively-session) — 화면이 그 세션의 탭을 고른다. 세션 밖 호출이면 null. */
  session: string | null;
  args: Record<string, unknown>;
  /** 이 명령의 시간 한도(ms) — 화면은 받은 때부터 이만큼 지난 명령을 **실행하지 않는다**(AI 는 이미 시간 초과로 들었다 —
   *  늦게 실행하면 AI 가 다시 보낸 것과 겹쳐 두 번 누른다). 절대 시각이 아니라 길이라 두 기계의 시계가 달라도 된다. */
  ttl_ms: number;
}

/** 화면이 돌려준 답. */
export interface BrowserReply {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface Host {
  id: string;
  key: string;
  push: (event: string, data: unknown) => boolean;
  end: () => void;
  connectedAt: number;
  /**
   * 사람이 이 화면을 마지막으로 **실제로 만진** 시각(ms) — 0 = 모른다. 화면이 보고한 active_at 으로만 오른다(setState).
   *  화면이 붙은 것 · 상태 보고가 온 것 · «창이 앞에 있다» 는 보고는 이 값을 바꾸지 않는다(2026-12-15 — rank 머리말).
   */
  humanAt: number;
  focused: boolean;
  sessions: Set<string>;
  info: HostInfo;
  /** 이 화면이 도는 컴퓨터(#6211) — 표시가 없는 옛 화면은 null(그 화면 하나를 한 컴퓨터로 친다). */
  computer: Computer | null;
  /**
   * 이 화면 앞으로 보낸 명령이 **답 없이** 시간을 넘긴 시각(0 = 없음). 그 뒤 화면이 무엇이든 보내면(답 · 상태) 지운다.
   *  살아 있는 화면은 시간 한도(ttl)보다 먼저 답한다 — 페이지가 멈춰도 «답하지 않았습니다» 오류로라도(browser-host run). 그러니 한도를
   *  넘긴 침묵은 화면 쪽이 죽었다는 뜻이다(잠든 컴퓨터 · 반쯤 끊긴 연결). 고를 때 맨 뒤로 보낸다(rank) — 종전엔 마지막에 «앞에 있다» 고
   *  알린 채 잠든 다른 컴퓨터의 앱이 탭 없는 세션의 명령을 전부 받아 시간 초과만 되풀이했다(#5883 실측: 0.1.424 · tabs 10초).
   */
  silentSince: number;
  /** 다시 말하기 전까지 답 없이 넘긴 명령 수 — 그 세션의 탭을 쥔 화면은 두 번째부터 뒤로 보낸다(rank). */
  silentCount: number;
}

interface Pending {
  host: string;
  key: string;
  op: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  /** 화면에 민 명령 그대로 — 같은 화면이 다시 붙으면 다시 민다(#6584). */
  frame: BrowserCmd;
  /** 이 명령의 시간 한도가 끝나는 시각(ms) — 다시 밀 때 남은 시간을 싣는다. */
  until: number;
  /** 스트림이 끊겨 다시 붙기를 기다리는 중이면 그 시계. */
  grace?: ReturnType<typeof setTimeout>;
}

/** 사람의 브라우저를 물 수 없는 주체 — 앱 토큰 · 앱 서버(그 사람의 로그인으로 남의 사이트를 부리는 통로가 된다). 라우트(routes.ts)와
 *  툴(capabilities/browser.ts)이 **같은 판정 · 같은 문구**를 쓴다(두 벌이면 한쪽만 고쳐져 갈라진다 — #4993 격리 리뷰). */
export const APP_PRINCIPAL_REFUSAL = "앱 토큰으로는 사람의 브라우저를 부릴 수 없습니다";
export function isAppPrincipal(u: { appId?: unknown; appServer?: unknown } | null | undefined): boolean {
  return !!(u && (u.appId || u.appServer));
}

/** 사람이 읽을 오류 — 무엇이 안 됐고 무엇을 하면 되는지까지 말한다(이 문구가 곧 AI 의 다음 행동이다). */
export class BrowserRelayError extends Error {
  constructor(public code: "no_host" | "timeout" | "disconnected" | "busy" | "host_error" | "no_computer" | "computer_gone", message: string) {
    super(message);
    this.name = "BrowserRelayError";
  }
}

export const NO_HOST_MESSAGE =
  "이 계정으로 연결된 라이블리 데스크톱 앱이 없습니다. 데스크톱 앱을 켜고 로그인해 두면 AI가 그 앱 안의 브라우저를 씁니다 " +
  "(창을 닫아도 트레이에 떠 있으면 됩니다). 웹 브라우저로 연 라이블리 화면에는 이 기능이 없습니다 — 사람에게 데스크톱 앱을 켜 달라고 요청하세요.";

export interface RelayOpts {
  now?: () => number;
  newId?: () => string;
  pinStore?: PinStore;
}

/** 한 사람이 기억해 둘 «세션이 쓰는 컴퓨터» 수의 상한 — 넘으면 그 사람의 가장 오래 안 쓴 세션부터 잊는다(잊은 세션은 다음 명령이 다시 고른다).
 *  사람마다 따로 센다 — 한 사람의 세션이 많아도 남의 세션 기억을 밀어내지 않는다(격리 리뷰 2026-12-14). */
export const MAX_PINS_PER_KEY = 1_000;
/** 기억해 둘 사람(열쇠) 수의 상한 — 넘으면 가장 오래 안 쓴 사람의 기억부터 잊는다. */
export const MAX_KEYS = 20_000;

/** 고른 컴퓨터의 앱이 방금 끊겼으면(다시 실리는 중) 이만큼 안에서는 다시 붙기를 기다린다 — 그 사이 명령이 다른 컴퓨터로 새지 않게(#6211). */
export const RECENT_GONE_MS = 30_000;
/** 다시 붙기를 기다리는 최대 시간. */
export const REATTACH_WAIT_MS = 10_000;
/**
 * (#6584) 명령을 기다리는 화면의 스트림이 끊겼을 때, 같은 화면이 다시 붙기를 기다리는 시간. 이 안에 붙으면 명령은 끊긴 적이 없는 것처럼 이어진다.
 *  화면은 그대로 살아 있고 줄만 끊기는 일이 흔하다 — 앞단이 응답 하나의 길이를 묶으면(QA 는 120초) 스트림이 그때마다 끊긴다. 종전엔 그 순간
 *  기다리던 명령(사람의 로그인 넘김 등)이 모두 실패했다(2026-12-28 QA 실측: 03:25:13 · 03:27:14 · 03:29:16, 넘김 두 번과 누르기 한 번).
 *  화면을 다시 실은 것이면 화면 id 가 바뀌어 아무도 이어받지 않는다 — 이 시간이 지나 종전 오류로 끝난다.
 */
export const RESUME_GRACE_MS = 12_000;

/** 명령을 어디로 보낼지 — send 와 pick 이 같은 판정을 쓴다(#6211). */
type Route =
  | { ok: true; order: Host[]; peek: boolean }
  | { ok: false; error: BrowserRelayError }
  | { ok: false; wait: string };

const PLATFORM_KO: Record<string, string> = { darwin: "맥 ", win32: "윈도우 ", linux: "리눅스 " };

export class BrowserRelay {
  private hosts = new Map<string, Host>();
  private pending = new Map<string, Pending>();
  /**
   * (사람 열쇠 + 세션) → 그 세션이 쓰는 컴퓨터 id(#6211). 첫 명령이 간 컴퓨터, 또는 AI 가 computer 로 고른 컴퓨터다.
   *  다음 명령은 사람이 어느 창을 앞에 두든 그 컴퓨터로 간다 — 바뀌는 것은 AI 가 다른 컴퓨터를 고를 때뿐이다.
   *  사람 열쇠 → (세션 → 컴퓨터 id). Map 삽입 순서 = 최근에 쓴 순서(쓸 때마다 지웠다 다시 넣는다) — 상한을 넘으면 앞에서부터 잊는다.
   */
  private pins = new Map<string, Map<string, string>>();
  /** 사람 열쇠 → AI 가 마지막으로 쓴 컴퓨터 id(#6211) — 사람이 만진 시각을 어느 컴퓨터도 모르거나 같을 때, 새 세션의 첫 명령이 «그동안 AI 가 일하던 컴퓨터» 로 가게(rank). */
  private lastUsed = new Map<string, string>();
  /** (사람 열쇠 + 컴퓨터 id) → 마지막으로 안 이름 — 그 컴퓨터가 끊긴 뒤에도 안내 문구에 이름을 쓴다. 사람마다 따로다(남의 화면이 같은 id 를 대도 섞이지 않게). */
  private known = new Map<string, string>();
  /** (사람 열쇠 + 컴퓨터 id) → 그 컴퓨터의 마지막 화면이 끊긴 시각 — 다시 실리는 중인지 가른다(RECENT_GONE_MS). */
  private goneAt = new Map<string, number>();
  /** 화면이 붙거나 컴퓨터를 알릴 때 깨울 기다림들. */
  private waiters = new Set<() => void>();
  private seq = 0;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly pinStore: PinStore | null;

  constructor(opts: RelayOpts = {}) {
    this.pinStore = opts.pinStore ?? null;
    this.now = opts.now ?? (() => Date.now());
    this.newId = opts.newId ?? (() => `c${Date.now().toString(36)}${(++this.seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`);
  }

  /**
   * 화면 하나를 붙인다. 같은 id 가 이미 있으면(재접속) **옛 연결을 끊고** 새 것으로 갈아 끼운다 —
   *  재접속 직전의 반쯤 죽은 연결로 명령을 밀면 아무도 안 받는다.
   *  ⚠ 같은 id 가 **다른 열쇠**로 오면 옛 것을 건드리지 않고 거절한다(남의 화면 id 를 주워 가로채는 길을 막는다).
   * @returns 떼는 함수(연결이 닫힐 때 라우트가 부른다)
   */
  attach(h: { id: string; key: string; push: Host["push"]; end: Host["end"]; info?: HostInfo }): () => void {
    const prev = this.hosts.get(h.id);
    if (prev && prev.key !== h.key) throw new Error("이 화면 id 는 다른 사람이 쓰고 있습니다");
    if (prev) this.detach(prev.id, "replaced");
    const mine = this.keyHosts(h.key);
    if (mine.length >= MAX_HOSTS_PER_KEY) {
      const oldest = mine.sort((a, b) => a.connectedAt - b.connectedAt)[0];
      this.detach(oldest.id, "evicted");
    }
    const at = this.now();
    const { computer: report, ...info } = h.info ?? {};
    const host: Host = {
      id: h.id, key: h.key, push: h.push, end: h.end,
      connectedAt: at, humanAt: 0, focused: false, sessions: new Set(), info, silentSince: 0, silentCount: 0,
      computer: cleanComputer(report),
    };
    this.hosts.set(h.id, host);
    this.remember(host);
    this.wake();
    this.resume(host);
    return () => { if (this.hosts.get(h.id) === host) this.detach(h.id, "closed"); };
  }

  /** 화면을 뗀다 — 그 화면 앞으로 기다리던 명령을 전부 깨운다(조용히 시간 초과까지 매달리지 않게). */
  detach(id: string, reason: "closed" | "replaced" | "evicted"): void {
    const h = this.hosts.get(id);
    if (!h) return;
    this.hosts.delete(id);
    if (h.computer && !this.keyHosts(h.key).some((x) => computerOf(x) === computerOf(h))) {
      const gk = pairKey(h.key, computerOf(h));
      this.goneAt.delete(gk);
      this.goneAt.set(gk, this.now());
      trim(this.goneAt, MAX_KEYS);
    }
    if (reason !== "closed") { try { h.end(); } catch { /* 이미 닫혔다 */ } }
    for (const [cid, p] of this.pending) {
      if (p.host !== id) continue;
      const lose = (): void => {
        if (this.pending.get(cid) !== p) return;
        clearTimeout(p.timer);
        clearTimeout(p.grace);
        this.pending.delete(cid);
        p.reject(new BrowserRelayError("disconnected",
          "브라우저 연결이 끊겼습니다 — 데스크톱 앱 화면이 다시 실렸거나 꺼졌습니다. 잠시 뒤 다시 시도하세요(열려 있던 페이지는 다시 열어야 할 수 있습니다)."));
      };
      //  (#6584) 이어받을 줄 아는 화면이면 잠깐 기다린다 — 그 사이 온 답(POST)은 그대로 받는다. 상한에 밀려난 화면은 기다리지 않는다(돌아오지 않는다).
      if (h.info.resume && reason !== "evicted") { clearTimeout(p.grace); p.grace = setTimeout(lose, RESUME_GRACE_MS); }
      else lose();
    }
  }

  /** (#6584) 같은 화면이 다시 붙었다 — 기다리던 명령을 이어 간다. 끊긴 줄에 실려 못 받은 명령이 있을 수 있어 다시 민다(이미 받은 것은 화면이 거른다). */
  private resume(h: Host): void {
    for (const p of this.pending.values()) {
      if (p.host !== h.id || p.key !== h.key || !p.grace) continue;
      clearTimeout(p.grace);
      p.grace = undefined;
      const left = p.until - Date.now();
      if (left > 0) { try { h.push("cmd", { ...p.frame, ttl_ms: left }); } catch { /* 또 끊겼다 — 곧 detach 가 온다 */ } }
    }
  }

  /** (#6584) 연결된 화면이 없는데 방금까지 있었으면 다시 붙기를 잠깐 기다린다 — 붙어 있거나 붙은 적이 없으면 곧바로 돌아온다. */
  async settle(key: string): Promise<void> {
    if (this.keyHosts(key).length) return;
    const c = this.recentlyGone(key);
    if (c) await this.waitForComputer(key, c, REATTACH_WAIT_MS);
  }

  /** 이 사람의 컴퓨터 가운데 RECENT_GONE_MS 안에 끊긴 것 — 가장 최근 하나(goneAt 은 끊긴 순서대로 쌓인다). */
  private recentlyGone(key: string): string | null {
    const lead = pairKey(key, "");
    let found: string | null = null;
    for (const [k, at] of this.goneAt) if (k.startsWith(lead) && this.now() - at < RECENT_GONE_MS) found = k.slice(lead.length);
    return found;
  }

  /** 화면이 보낸 상태(사람이 실제로 만진 시각 · 창이 앞에 있나 · 쥔 세션 · 컴퓨터). 내 열쇠의 화면이 아니면 false. */
  setState(key: string, id: string, st: HostState): boolean {
    const h = this.hosts.get(id);
    if (!h || h.key !== key) return false;
    h.silentSince = 0; h.silentCount = 0;   // 말을 했다 — 살아 있다
    //  사람이 만진 시각은 화면이 알린 값으로만 오른다(뒤로 가지 않는다 · 지금을 넘지 않는다 — 그 컴퓨터의 시계가 앞서 있어도).
    //   수가 아니거나 0 이하면 «모른다» 로 두고 버린다. «창이 앞에 있다» 는 보고로는 올리지 않는다 — 아무도 없는 컴퓨터도 라이블리 창이
    //   맨 앞이면 상태를 보고할 때마다(AI 가 탭을 움직여도) focused:true 를 보낸다. 종전엔 그때마다 «방금 만짐» 이 됐다.
    if (typeof st.active_at === "number" && Number.isFinite(st.active_at) && st.active_at > 0) h.humanAt = Math.min(this.now(), Math.max(h.humanAt, st.active_at));
    if (typeof st.focused === "boolean") h.focused = st.focused;
    if (Array.isArray(st.sessions)) h.sessions = new Set(st.sessions.filter((s) => typeof s === "string" && s.length <= 128).slice(0, 200));
    if (st.computer !== undefined) {
      //  컴퓨터 id 는 처음 안 값을 지킨다 — 한 화면이 도중에 다른 컴퓨터라고 말을 바꿔 남의 세션이 고른 컴퓨터로 끼어들지 못하게.
      const c = cleanComputer(st.computer);
      if (c && (!h.computer || h.computer.id === c.id)) {
        //  컴퓨터 표시를 처음 알렸다 — 그때까지 이 화면 id 로 묶어 둔 기억(AI 가 이 화면을 골랐던 세션)을 컴퓨터 id 로 옮긴다.
        //   안 옮기면 그 세션의 컴퓨터가 «없는 컴퓨터» 가 되어 다음 명령이 computer_gone 으로 끝난다(격리 리뷰 2026-12-14 2번).
        if (!h.computer) this.rename(h.key, h.id, c.id);
        h.computer = c; this.remember(h); this.wake();
      }
    }
    return true;
  }

  /** 이 사람의 화면들 — 진단·browser_status 용(고르기 순서 — 세션 없는 명령 기준). */
  hostsFor(key: string): HostSummary[] {
    const hs = this.ranked(this.keyHosts(key), null, key);
    return hs.map((h) => this.summary(h, hs));
  }

  /**
   * 이 세션의 명령이 갈 화면(보내지는 않는다) — 고른 컴퓨터가 있으면 그 컴퓨터, 없으면 첫 명령이 갈 곳.
   *  고른 컴퓨터가 지금 연결돼 있지 않으면 null(그때 명령은 computer_gone 으로 끝난다).
   */
  pick(key: string, session: string | null, computer?: string | null): HostSummary | null {
    //  기다림(고른 컴퓨터가 방금 끊김)이면 null — 다음 명령은 그 컴퓨터가 다시 붙기를 기다린다(다른 컴퓨터로 가지 않는다).
    const r = this.route(key, session, { computer: computer ?? null });
    return r.ok && r.order[0] ? this.summary(r.order[0], this.keyHosts(key)) : null;
  }

  /**
   * (#6921) 이 세션이 쓰던 컴퓨터를 메모리가 잊었으면(서버가 다시 떴다) 적어 둔 것을 되살린다. pick · pinnedComputer 를 부르기 전에 한 번 부른다(send 는 스스로 부른다).
   *  그 컴퓨터가 아직 안 붙었으면 «방금 끊겼다» 로 적는다 — 그러면 명령이 다른 컴퓨터로 가지 않고 다시 붙기를 기다린다(route ③).
   *  적어 둔 것을 읽지 못하면 종전처럼 고른다(저장소 고장이 브라우저를 막지 않는다).
   */
  async recall(key: string, session: string | null): Promise<void> {
    if (!session || !this.pinStore || this.pins.get(key)?.has(session)) return;
    let c: { id: string; name: string } | null = null;
    try { c = await this.pinStore.load(key, session); } catch { return; }
    if (!c?.id || this.pins.get(key)?.has(session)) return;   // 읽는 사이 다른 명령이 정했으면 그것을 지킨다
    this.setPin(key, session, c.id);
    const k = pairKey(key, c.id);
    if (!this.known.has(k)) { this.known.set(k, c.name || c.id); trim(this.known, MAX_KEYS); }
    if (!this.goneAt.has(k) && !this.keyHosts(key).some((h) => computerOf(h) === c.id)) { this.goneAt.set(k, this.now()); trim(this.goneAt, MAX_KEYS); }
  }

  /** 이 세션이 고른 컴퓨터(#6211) — { id, name }. 아직 고르지 않았으면 null. 그 컴퓨터가 지금 연결돼 있지 않아도 돌려준다. */
  pinnedComputer(key: string, session: string | null): { id: string; name: string } | null {
    if (!session) return null;
    const id = this.pins.get(key)?.get(session);
    return id ? { id, name: this.known.get(pairKey(key, id)) ?? id } : null;
  }

  /**
   * 명령 한 건을 화면으로 밀고 답을 기다린다.
   * @param timeoutMs 이 안에 답이 없으면 끝낸다(화면이 멈췄거나 페이지가 응답하지 않는 것).
   */
  async call(key: string, cmd: SendCmd, timeoutMs: number): Promise<unknown> {
    return (await this.send(key, cmd, timeoutMs)).result;
  }

  /**
   * call 과 같고, 명령이 실제로 간 화면(컴퓨터)을 함께 돌려준다(#6211).
   *  cmd.computer — AI 가 고른 컴퓨터(이름 · id). 주면 그 컴퓨터로만 가고, 그 세션은 이후로도 그 컴퓨터를 쓴다.
   *  cmd.host — 그 화면 하나에만 묻는다(browser_status 가 컴퓨터마다 탭을 볼 때). 세션이 쓰는 컴퓨터를 바꾸지 않는다.
   */
  async send(key: string, cmd: SendCmd, timeoutMs: number): Promise<Delivery> {
    const want = { computer: cmd.computer ?? null, host: cmd.host ?? null };
    if (!want.computer && !want.host) await this.recall(key, cmd.session);
    let route = this.route(key, cmd.session, want);
    //  고른 컴퓨터의 앱이 방금 끊겼다(화면을 다시 싣는 중) — 잠깐 기다렸다 다시 고른다. 기다리지 않으면 그 몇 초 사이의 명령이
    //   «하나 남은 다른 컴퓨터» 로 가서 그 세션이 엉뚱한 컴퓨터로 옮겨 앉는다.
    if (!route.ok && "wait" in route) {
      await this.waitForComputer(key, route.wait, REATTACH_WAIT_MS);
      route = this.route(key, cmd.session, { ...want, noWait: true });
    }
    if (!route.ok) throw "error" in route ? route.error : new BrowserRelayError("disconnected", "브라우저 연결이 방금 끊겼습니다 — 잠시 뒤 다시 시도하세요.");
    const order = route.order;
    const peek = route.peek;
    let mine = 0;
    for (const p of this.pending.values()) if (p.key === key) mine++;
    if (mine >= MAX_PENDING_PER_KEY) {
      throw new BrowserRelayError("busy", `브라우저 명령이 ${mine}건 밀려 있습니다 — 앞의 명령이 끝난 뒤 다시 시도하세요.`);
    }
    const id = this.newId();
    const ms = Math.max(1_000, Math.min(Number(timeoutMs) || 30_000, 15 * 60_000));
    const frame: BrowserCmd = { id, op: cmd.op, session: cmd.session, args: cmd.args ?? {}, ttl_ms: ms };
    return new Promise<Delivery>((resolve, reject) => {
      let sentTo: Host | null = null;
      const timer = setTimeout(() => {
        const p = this.pending.get(id);
        if (!p) return;
        clearTimeout(p.grace);
        this.pending.delete(id);
        //  답 없이 한도를 넘긴 화면은 다음 고르기에서 맨 뒤로 — 그 화면이 다시 말할 때까지(silentSince 머리말).
        const silentHost = this.hosts.get(p.host);
        if (silentHost) { if (!silentHost.silentSince) silentHost.silentSince = this.now(); silentHost.silentCount++; }
        reject(new BrowserRelayError("timeout",
          `브라우저가 ${Math.round(ms / 1000)}초 안에 답하지 않았습니다(${cmd.op}) — 페이지가 응답하지 않거나 데스크톱 앱이 멈췄습니다. 상태를 browser_screenshot 으로 확인하세요.` +
          this.otherComputersHint(key, sentTo)));
      }, ms);
      const done = (v: unknown) => {
        const all = this.keyHosts(key);
        resolve({ result: v, host: this.summary(sentTo as Host, all.includes(sentTo as Host) ? all : [...all, sentTo as Host]) });
      };
      // unref 하지 않는다 — 기다리는 명령이 있는 동안은 그 기다림이 곧 할 일이다(끝나면 위 콜백·reply·detach 가 지운다).
      //  밀기가 실패한 화면은 끊긴 것이다 — 떼어 내고 **다음 순서의 화면**에 민다(같은 사람의 다른 화면이 살아 있으면 첫 시도가 헛되지 않게).
      //  고른 컴퓨터가 있으면 순서에 그 컴퓨터의 화면만 있다 — 다른 컴퓨터로 넘어가지 않는다(#6211).
      for (const host of order) {
        this.pending.set(id, { host: host.id, key, op: cmd.op, resolve: done, reject, timer, frame, until: Date.now() + ms });
        let ok = false;
        try { ok = host.push("cmd", frame); } catch { ok = false; }
        if (ok) {
          sentTo = host;
          if (!peek) this.noteUse(key, cmd.session, host, !!want.computer);
          return;
        }
        this.pending.delete(id);
        this.detach(host.id, "closed");
      }
      clearTimeout(timer);
      reject(new BrowserRelayError("disconnected", "브라우저 연결이 방금 끊겼습니다 — 잠시 뒤 다시 시도하세요."));
    });
  }

  /** 그 컴퓨터의 화면이 다시 붙을 때까지(최대 ms) 기다린다 — 붙었으면 true. */
  private waitForComputer(key: string, computer: string, ms: number): Promise<boolean> {
    const here = () => this.keyHosts(key).some((h) => computerOf(h) === computer);
    if (here()) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const check = () => { if (here()) finish(true); };
      const timer = setTimeout(() => finish(false), ms);
      const finish = (v: boolean) => { clearTimeout(timer); this.waiters.delete(check); resolve(v); };
      this.waiters.add(check);
    });
  }

  private wake(): void {
    for (const w of [...this.waiters]) { try { w(); } catch { /* 기다림 하나의 오류가 다른 기다림을 막지 않게 */ } }
  }

  /**
   * 화면이 돌려준 답을 기다리던 명령에 건넨다. **보낸 화면과 받은 화면이 같아야 한다** — 다른 화면(같은 사람이라도)이
   *  남의 명령 id 를 주워 답하면 거절한다. 모르는 id(이미 시간 초과로 끝난 것 포함)면 false.
   */
  reply(key: string, hostId: string, r: BrowserReply): boolean {
    //  늦은 답(이미 시간 초과로 끝난 명령)이라도 그 화면이 살아 있다는 증거다 — 침묵 표시를 지운다(내 열쇠의 화면일 때만).
    const from = this.hosts.get(hostId);
    if (from && from.key === key) { from.silentSince = 0; from.silentCount = 0; }
    const p = this.pending.get(String(r?.id || ""));
    if (!p || p.key !== key || p.host !== hostId) return false;
    clearTimeout(p.timer);
    clearTimeout(p.grace);
    this.pending.delete(r.id);
    if (r.ok) p.resolve(r.result ?? null);
    else p.reject(new BrowserRelayError("host_error", String(r.error || "브라우저가 명령을 실행하지 못했습니다").slice(0, 2_000)));
    return true;
  }

  /** 붙어 있는 화면 수(시험·진단). */
  hostCount(): number { return this.hosts.size; }
  /** 기다리는 명령 수(시험·진단). */
  pendingCount(): number { return this.pending.size; }

  private keyHosts(key: string): Host[] {
    const out: Host[] = [];
    for (const h of this.hosts.values()) if (h.key === key) out.push(h);
    return out;
  }

  /**
   * 어디로 보낼지(#6211).
   *  ① host — 그 화면 하나(엿보기 · 세션이 쓰는 컴퓨터는 그대로).
   *  ② computer — AI 가 고른 컴퓨터의 화면만. 이름을 못 찾으면 no_computer(연결된 컴퓨터 이름을 함께 준다).
   *  ③ 이 세션이 고른 컴퓨터가 있으면 그 컴퓨터의 화면만 — 사람이 다른 컴퓨터 창을 앞에 둬도 따라가지 않는다.
   *     그 컴퓨터가 지금 연결돼 있지 않으면 computer_gone — 다른 컴퓨터로 몰래 넘어가지 않는다(넘어가면 로그인이 다른 브라우저에서 이어 하게 된다).
   *  ④ 아직 안 골랐으면 고르기 순서(rank — 그 세션 탭이 있는 화면 › 사람이 가장 최근에 만진 컴퓨터 › …) — 처음 간 컴퓨터가 그 세션의 컴퓨터가 된다.
   *  세션 밖 명령(session=null)은 ③을 두지 않는다(묶을 세션이 없다 — 종전 고르기 그대로).
   */
  private route(key: string, session: string | null, want: { computer?: string | null; host?: string | null; noWait?: boolean }): Route {
    const hs = this.keyHosts(key);
    if (!hs.length) {
      //  (#6584) 방금까지 붙어 있던 화면이 없을 뿐이면 «앱이 없다» 고 하지 않고 다시 붙기를 기다린다(send). 종전엔 다시 붙는 1초 사이의 명령이
      //   모두 «데스크톱 앱이 없습니다» 로 실패했다.
      const gone = want.host || want.noWait ? null : this.recentlyGone(key);
      return gone ? { ok: false, wait: gone } : { ok: false, error: new BrowserRelayError("no_host", NO_HOST_MESSAGE) };
    }
    if (want.host) {
      const h = this.hosts.get(want.host);
      if (!h || h.key !== key) return { ok: false, error: new BrowserRelayError("disconnected", "그 화면은 이미 끊겼습니다 — browser_status 로 다시 보세요.") };
      return { ok: true, order: [h], peek: true };
    }
    const ranked = this.ranked(hs, session, key);
    if (want.computer) {
      const id = this.resolveComputer(ranked, want.computer);
      if (!id) {
        return { ok: false, error: new BrowserRelayError("no_computer",
          `«${String(want.computer).slice(0, 60)}» 컴퓨터를 찾지 못했습니다 — 지금 연결된 컴퓨터: ${this.namesOf(ranked)}. browser_status 의 computers[].computer 이름을 그대로 주세요.`) };
      }
      return { ok: true, order: ranked.filter((h) => computerOf(h) === id), peek: false };
    }
    const pinned = session ? this.pins.get(key)?.get(session) : undefined;
    if (pinned) {
      const mine = ranked.filter((h) => computerOf(h) === pinned);
      if (mine.length) return { ok: true, order: mine, peek: false };
      //  방금 끊겼다 — 화면을 다시 싣는 중일 수 있다. 잠깐 기다린다(send).
      const gone = this.goneAt.get(pairKey(key, pinned)) ?? 0;
      if (!want.noWait && gone && this.now() - gone < RECENT_GONE_MS) return { ok: false, wait: pinned };
      //  남은 컴퓨터가 하나뿐이어도 옮기지 않는다(#6921). 그 브라우저에는 다른 계정이 로그인돼 있을 수 있고, 하던 일의 다음 누르기가
      //   그 계정에 적용된다(2026-12-28 실측: 외부 앱 연결 중 컴퓨터가 끊기자 다른 컴퓨터의 노션 계정으로 [계속하기] 가 눌렸다).
      //   종전엔 옮긴 뒤 결과의 moved_from 으로 알렸는데, 알림이 온 때는 이미 누른 뒤다. AI 가 computer 로 고르면 그때 옮긴다.
      return { ok: false, error: new BrowserRelayError("computer_gone",
        `이 세션이 쓰던 컴퓨터(«${this.known.get(pairKey(key, pinned)) ?? pinned}»)의 데스크톱 앱이 지금 연결돼 있지 않습니다 — 꺼졌거나 다시 실리는 중입니다(몇 초 뒤 다시 해 보세요). ` +
        `다른 컴퓨터를 쓰려면 computer 에 이름을 주세요 — 지금 연결된 컴퓨터: ${this.namesOf(ranked)}. 사이트 로그인은 컴퓨터마다 따로입니다.`) };
    }
    return { ok: true, order: ranked, peek: false };
  }

  /**
   * 명령이 간 컴퓨터를 이 세션의 컴퓨터 · 이 사람이 마지막으로 쓴 컴퓨터로 적는다.
   *  컴퓨터 표시가 없는 옛 화면(배포 전에 실린 화면)은 저절로는 묶지 않는다 — 화면 id 는 다시 실으면 바뀌어 묶음이 헛것이 된다.
   *  AI 가 computer 로 고른 것(explicit)은 그 화면이라도 묶는다.
   */
  private noteUse(key: string, session: string | null, h: Host, explicit: boolean): void {
    if (!h.computer && !explicit) return;
    const c = computerOf(h);
    this.lastUsed.delete(key);
    this.lastUsed.set(key, c);
    trim(this.lastUsed, MAX_KEYS);
    if (!session) return;
    const before = this.pins.get(key)?.get(session);
    this.setPin(key, session, c);
    //  화면 id 로 묶은 것(컴퓨터 표시가 없는 옛 화면)은 적지 않는다 — 화면을 다시 실으면 없는 id 가 된다.
    if (before !== c && h.computer && this.pinStore) void this.pinStore.save(key, session, { id: c, name: displayName(h) }).catch(() => { /* 다음에 바뀔 때 다시 적는다 */ });
  }

  /** 세션 → 컴퓨터를 적는다(최근에 쓴 순서 · 상한). */
  private setPin(key: string, session: string, c: string): void {
    let mine = this.pins.get(key);
    if (mine) this.pins.delete(key);
    else mine = new Map();
    this.pins.set(key, mine);
    trim(this.pins, MAX_KEYS);
    mine.delete(session);
    mine.set(session, c);
    trim(mine, MAX_PINS_PER_KEY);
  }

  /** 화면 id 로 적어 둔 기억을 컴퓨터 id 로 옮긴다(그 화면이 컴퓨터 표시를 처음 알렸을 때). */
  private rename(key: string, from: string, to: string): void {
    if (from === to) return;
    const mine = this.pins.get(key);
    if (mine) for (const [s, c] of mine) if (c === from) mine.set(s, to);
    if (this.lastUsed.get(key) === from) this.lastUsed.set(key, to);
  }

  private remember(h: Host): void {
    const k = pairKey(h.key, computerOf(h));
    this.known.delete(k);
    this.known.set(k, displayName(h));
    trim(this.known, MAX_KEYS);
  }

  /** 이름 · id · 노드로 컴퓨터를 찾는다 — 대소문자 무시 · 같으면 그것, 아니면 하나로만 걸리는 부분 일치. */
  private resolveComputer(hs: Host[], query: string): string | null {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return null;
    const names = namedComputers(hs);
    const exact = names.filter((c) => c.keys.some((k) => k === q));
    if (exact.length) return exact[0].id;
    const part = names.filter((c) => c.keys.some((k) => k.includes(q)));
    return part.length === 1 ? part[0].id : null;
  }

  private namesOf(hs: Host[]): string {
    return namedComputers(hs).map((c) => `«${c.name}»`).join(", ") || "(없음)";
  }

  /** 시간 초과 안내 꼬리 — 다른 컴퓨터가 연결돼 있으면 고를 수 있다고 알린다(같은 컴퓨터만 있으면 빈 글). */
  private otherComputersHint(key: string, sentTo: Host | null): string {
    if (!sentTo) return "";
    const others = namedComputers(this.keyHosts(key)).filter((c) => c.id !== computerOf(sentTo));
    if (!others.length) return "";
    return ` 이 명령은 «${displayName(sentTo)}» 컴퓨터로 갔습니다 — 그 컴퓨터가 잠들었으면 computer 로 다른 컴퓨터(${others.map((c) => `«${c.name}»`).join(", ")})를 고를 수 있습니다(사이트 로그인은 컴퓨터마다 따로입니다).`;
  }

  private summary(h: Host, all: Host[]): HostSummary {
    const named = namedComputers(all.length ? all : [h]).find((c) => c.id === computerOf(h));
    return {
      id: h.id, connected_at: h.connectedAt, active_at: h.humanAt, focused: h.focused,
      sessions: Array.from(h.sessions), app: h.info.app ?? null, platform: h.info.platform ?? null, silent: h.silentSince > 0,
      computer: computerOf(h), name: named?.name ?? displayName(h), node: h.computer?.node ?? null, vault_key: h.computer?.vault_key ?? null,
    };
  }

  /**
   * 고르기 순서의 열쇠 — 앞 칸부터 견줘 큰 쪽이 이긴다(ranked). 말이 없는 화면(답 없이 한도를 넘김) ≪ 나머지 전부, 그 안에서
   *  세션 적중 ≫ 사람이 가장 최근에 실제로 만짐 ≫ AI 가 마지막으로 쓴 컴퓨터(#6211) ≫ 앞에 있는 창 ≫ 최근에 붙음.
   *
   *  ── 2026-12-14(#6211) 의 순서와 근거 — 세션 적중 ≫ AI 가 마지막으로 쓴 컴퓨터 ≫ 앞에 있는 창 ≫ 최근에 만짐 ≫ 최근에 붙음 ──
   *  «AI 가 마지막으로 쓴 컴퓨터» 가 «앞에 있는 창» 보다 앞이다 — 사람이 다른 컴퓨터 창을 앞에 뒀다고 새 세션의 브라우저 일이
   *   그리로 가면, 로그인해 둔 컴퓨터를 두고 로그인이 없는 브라우저에서 시작한다(상민 2026-12-14 «이전 pc에 로그인돼있거나 하는건 거기서»).
   *
   *  ── 2026-12-15 결정으로 바뀐 것(#5999) ──
   *  상민 2026-12-15: «아니 ai가 마지막으로 쓴 컴퓨터라는 기준이 맞아애초에? 사람이 마지막으로 쓴 컴퓨터에 띄워줘야하는거아니냐고 상식적으로».
   *  새 세션의 브라우저는 **사람이 가장 최근에 실제로 만진 컴퓨터**에 뜬다 — «AI 가 마지막으로 쓴 컴퓨터» · «앞에 있는 창» 은 만진 시각을
   *   어느 쪽도 모르거나 같을 때만 가른다. «만졌다» 는 사람의 입력 · 창에 초점을 준 것뿐이다(Host.humanAt — 화면이 붙은 것 · 페이지가
   *   실린 것 · AI 가 탭을 움직여 난 상태 보고 · 아무도 없는 컴퓨터의 «창이 앞에 있다» 는 보고는 아니다). 종전엔 «최근에 만짐» 이 맨 아래였고
   *   그 값도 «창이 앞에 있다» 는 보고마다 지금으로 올라, 아무도 없는 컴퓨터(맥미니)가 사람이 앉은 컴퓨터(맥북)를 이겼다.
   *  12-14 의 걱정(로그인이 다른 컴퓨터에만 있다)에 남는 길: AI 가 computer 로 그 컴퓨터를 고른다 — browser_status 가 컴퓨터마다 이름과
   *   열린 탭을 알려 준다. 그리고 한 번 정해진 세션은 종전대로 사람이 다른 컴퓨터를 만져도 옮기지 않는다(route ③).
   *  ⚠ 만진 시각은 컴퓨터마다 제 시계로 잰 값이다(지금을 넘는 값만 서버가 자른다) — 두 컴퓨터의 시계가 어긋난 만큼은 순서가 틀릴 수 있다.
   *
   *  말이 없어도 하나뿐이면 그 화면이 받는다(고를 것이 없다 — 다시 말하면 표시가 풀린다).
   *  ⚠ 그 세션의 탭을 쥔 화면은 **두 번 연달아** 말이 없어야 뒤로 보낸다 — 살아 있는 화면도 답이 한도를 아슬하게 넘기면(느린 줄 · 답 POST 가
   *   늦음) 한 번은 걸린다. 그때 다음 명령(이동 등)이 다른 컴퓨터로 가면 사람이 보던 탭과 갈라진 탭이 생긴다(격리 리뷰). 세션 없는 명령은 한 번에 뒤로.
   */
  private rank(h: Host, session: string | null, key: string): number[] {
    const hit = !!session && h.sessions.has(session);
    const quiet = !!h.silentSince && (!hit || h.silentCount >= 2);
    const used = this.lastUsed.get(key) === computerOf(h);
    return [quiet ? 0 : 1, hit ? 1 : 0, h.humanAt, used ? 1 : 0, h.focused ? 1 : 0, h.connectedAt];
  }

  /** 고르기 순서대로 세운다(rank) — 전부 같으면 붙어 있던 순서 그대로(안정 정렬). */
  private ranked(hs: Host[], session: string | null, key: string): Host[] {
    return hs
      .map((h) => ({ h, r: this.rank(h, session, key) }))
      .sort((a, b) => { for (let i = 0; i < a.r.length; i++) if (a.r[i] !== b.r[i]) return b.r[i] - a.r[i]; return 0; })
      .map((x) => x.h);
  }
}

/** send 의 명령 꼴. */
export interface SendCmd {
  op: string;
  session: string | null;
  args?: Record<string, unknown>;
  /** AI 가 고른 컴퓨터(이름 · id · 노드) — #6211. */
  computer?: string | null;
  /** 이 화면 하나에만(엿보기) — browser_status 가 컴퓨터마다 묻는다. */
  host?: string | null;
}

/** (사람 열쇠 + 컴퓨터 id) — 사람마다 따로 적는 칸의 열쇠. */
const pairKey = (key: string, id: string): string => `${key}\u0000${id}`;
function trim(m: Map<string, unknown>, max: number): void {
  while (m.size > max) { const first = m.keys().next().value; if (first === undefined) break; m.delete(first); }
}
/** 컴퓨터 id — 표시가 없는 옛 화면은 화면 id(그 화면 하나를 한 컴퓨터로 친다). */
const computerOf = (h: Host): string => h.computer?.id ?? h.id;
/** 사람이 읽는 이름 — 컴퓨터 이름 › 노드 › «맥 컴퓨터 1a2b». */
function displayName(h: Host): string {
  if (h.computer?.name) return h.computer.name;
  if (h.computer?.node) return h.computer.node;
  return `${PLATFORM_KO[String(h.info.platform || "")] ?? ""}컴퓨터 ${computerOf(h).slice(-4)}`;
}
/**
 * 이 사람의 컴퓨터들 — 컴퓨터마다 한 줄(창이 여럿이어도), 이름이 겹치면 id 꼬리를 붙여 가른다.
 *  keys = 찾기에 쓰는 낱말(소문자) — 보이는 이름 · 컴퓨터 이름 · 노드 · id.
 */
function namedComputers(hs: Host[]): Array<{ id: string; name: string; keys: string[] }> {
  const seen = new Map<string, Host>();
  for (const h of hs) if (!seen.has(computerOf(h))) seen.set(computerOf(h), h);
  const list = [...seen.entries()].map(([id, h]) => ({ id, base: displayName(h), h }));
  const count = new Map<string, number>();
  for (const c of list) count.set(c.base, (count.get(c.base) ?? 0) + 1);
  return list.map((c) => {
    const name = (count.get(c.base) ?? 0) > 1 ? `${c.base} (${c.id.slice(-4)})` : c.base;
    const keys = [name, c.base, c.h.computer?.name, c.h.computer?.node, c.id].filter((x): x is string => !!x).map((x) => x.toLowerCase());
    return { id: c.id, name, keys };
  });
}

/** 프로세스 하나에 하나 — 라우트(화면 쪽)와 능력(AI 쪽)이 같은 인스턴스를 본다. */
export const browserRelay = new BrowserRelay({ pinStore: sessionPinStore });

/** 중계 열쇠 — `<테넌트 slug | ->|<구성원>`. 단일 테넌트 배포는 slug 가 없으므로 '-'. */
export function relayKey(tenantSlug: string | null | undefined, member: string): string {
  return `${String(tenantSlug || "-")}|${String(member || "")}`;
}
