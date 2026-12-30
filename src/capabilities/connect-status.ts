// org_connect_status — 외부 앱 연결 상태를 **한 번에**(#4970). 연결 스킬(liv-connect)의 첫 걸음.
//
//  왜 따로 있나: 앱마다 상태 도구가 따로다(org_slack_collect · org_notion_collect · org_google_collect · org_<앱>_collect …).
//   스킬이 그걸 하나씩 부르면 아홉 번 왕복하고, 앱마다 응답 모양이 달라 «다음에 뭘 하나»를 스킬 본문이 다시 판정하게 된다.
//   여기서 기존 상태 함수를 그대로 불러 공통 사실(앱 준비 · 내 연결 · 수집 중)로 옮기고, 판정은 순수 함수에 맡긴다 —
//   앱마다 길과 상태 · 권하는 길(#4970, org/connect-routes.ts decideRoutes)이 화면과 스킬의 정본이다.
//   옛 «다음 걸음» 한 칸(next — org/connect-next.ts decideConnectNext)은 그것을 읽던 쪽이 남아 있을 수 있어 함께 싣는다
//   (같은 판정이 두 벌이라 라이블리 앱 길과 next 가 어긋나지 않는지 connect-status.test 가 교차로 본다). 앱 상태의 SoT 는 각 앱 파일이다.
//
//  앱 하나의 조회가 실패해도 나머지는 돌려준다(fail-open, 그 앱만 error). 연결 안내가 앱 하나 때문에 통째로 멈추면 안 된다.
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { canManageWorkspace, isAdmin } from "./principal.js";
import { gatewayUrl } from "../gateway-url.js";
import { logger } from "../log.js";
import { connectVariant } from "../org/delivery/connect-skills.js";
import { decideConnectNext, type ConnectNext } from "../org/connect-next.js";
import { slackCollectState } from "./slack-connect.js";
import { notionCollectState } from "./notion-connect.js";
import { googleCollectState, memberGoogleConnection } from "./google-connect.js";
import {
  clickupCollectCapabilities, figmaCollectCapabilities, fileAppCollectCapabilities, githubCollectCapabilities, gitlabCollectCapabilities,
  linearCollectCapabilities, outlookCollectCapabilities, zoteroCollectCapabilities,
} from "./member-collect-apps.js";
import { FILE_APP_LIST } from "../org/credentials/file-app-oauth.js";
import { githubAppReady } from "../org/credentials/oauth-broker.js";
import { z } from "zod";
import { connectionOnlyFor, decideRoutes, isMemberTokenRoute, type AppRouteFacts, type ConnectionOnly, type ConnectRoute, type MemberOff, type MemberTokenRoute } from "../org/connect-routes.js";
import { connectRoutePrefs, setConnectRoutePref } from "../org/store/connect-route-pref.js";
import { TOGGLE_APPS, memberAiOffByApp, memberToolsOffApps, setMemberAiRoute, setMemberTools } from "../org/store/connect-pref.js";
import { AI_ROUTE_APPS, AI_ROUTE_COLLECTS, aiRouteAppOf } from "../org/connect-ai-off.js";
import { registrationView, type RegistrationView } from "../org/connect-registration.js";
import { registrationEditable } from "../org/connect-unregister.js";
import { chatgptCollectEnabled, memberAiConnectorsPolicy, listMemberAiConnectors, type AiConnectorStatus } from "../org/store/member-ai-connectors.js";
import { connectorOfApp } from "../org/collect/connector-names.js";
import { chatgptLoginOf, chatgptWorkAppOfKey } from "../org/collect/chatgpt-apps.js";
import { collectsApp } from "../org/collect/collect-plan.js";
import { listMemberSecretsPublic, memberOwner } from "../org/credentials/member-secret-store.js";
import { GITHUB_TOKEN_KIND, isGithubAppToken, pickGithubSlot } from "../org/credentials/github-token-source.js";
import { secretsEnabled } from "../org/credentials/secret-box.js";
import { getOrgProfile } from "../org/store.js";
import { directUseOf, type DirectUse } from "./connect-mcp-tools.js";
import { collectorStallNote, listCollectors, type CollectorView } from "../org/store/collectors.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";

interface Probe {
  app_ready: boolean; me_connected: boolean; collecting: boolean; note?: string | null;
  /** 수집기가 누구 연결로 도나(구성원 토큰 수집기의 member) — 모르면 null. */
  runner?: string | null;
  /**
   * (#4970 길) 앱 연결과 개인 토큰이 한 수집기를 함께 쓰는 앱(깃허브) — 내 연결이 어느 쪽인가(app · token)와,
   *  모으는 중이면 수집기가 실제로 쓰는 칸이 어느 쪽인가(collecting — 모으는 사람의 칸을 수집기와 같은 규칙 pickGithubSlot 으로 고른다).
   */
  via?: { app: boolean; token: boolean; collecting?: "app" | "token" | null };
  /** (#6921) 개인 토큰이 저장돼 있지만 연결로 세지 않는다 — 앱이 거절했거나(rejected) 아직 확인하지 못했다(unchecked). */
  token_check?: { state: "rejected" | "unchecked"; message: string } | null;
}

interface AppSpec {
  app: string;
  label: string;
  /** 앱 등록(OAuth 앱 client)이 있어야 연결할 수 있는가. 개인 토큰 앱·토큰으로도 되는 앱은 false. */
  needsApp: boolean;
  /** 조직 앱 등록과 개인 연결을 구분한다. */
  registerBy: "admin" | "manage";
  probe: (user: LivelyUser) => Promise<Probe>;
  /**
   * (#4970) 이 앱에 있는 «길» — 우선순위 판정은 org/connect-routes.ts.
   *  app = 라이블리 앱(OAuth 앱 · 공식 API) · aiApp = 구성원 Claude 커넥터의 앱 키(모으는 앱은 web/lib/claude-connectors CLAUDE_COLLECT_APP_KEYS)
   *  · token = 개인 토큰·API 키.
   *  · chatgptApp = (#5999) 구성원 ChatGPT 계정에 연결해 둔 앱으로 잇는 길의 앱 키 — **ChatGPT 길을 여는 앱 표가 이 칸이다.**
   *    슬랙(2026-12-21 상민), 구글(gmail), 아웃룩, 원드라이브, 드롭박스에 제공한다. 까닭은 org/connect-ai-off.ts 의 표에 있다. 출시 스위치가 켜진
   *    워크스페이스에서만 길이 나간다.
   *  ★ aiApp · chatgptApp 은 여기 손으로 적지 않는다 — org/connect-ai-off.ts 의 AI_ROUTE_APPS 에서 온다(aiRoutes). 구성원이 끈 길을
   *    수집 단위에 맞추는 쪽(담당 판정 · 수집 실행)이 같은 표를 읽는다: 두 벌이면 화면은 «꺼 둠» 인데 그 사람 메일함은 계속 모인다.
   */
  routes: {
    /** 연결 확인까지만 하는 AI 길. 아웃룩의 Claude 길은 직접 읽을 수 있는 워크스페이스에서만 모은다(connectionOnlyOf). */
    connectionOnly?: ConnectionOnly;
    app?: true; appWhenReady?: true; aiApp?: string; token?: true; chatgptApp?: string;
  };
  /** (#6921) AI 가 직접 쓰는 데 쓰는 외부 도구 서버 이름 — 수집의 허용과 로그인이 다른 앱만(노션 · 리니어). 응답의 direct_use 가 된다. */
  useServer?: string;
}

/**
 * (#6921) 구성원 AI 계정에 연결한 앱을 이 워크스페이스에서 직접 읽어 저장할 수 있나 — 정책 · 읽을 자리 · 자료 공개범위.
 *  수집 실행이 «나만» 자료를 저장하기 전에 보는 조건과 같다(terminal/direct-collect-run permitsPlan). 못 읽으면 아니다.
 */
async function canReadDirectNow(policy: "allowed" | "blocked" | "unknown"): Promise<boolean> {
  return policy === "allowed"
    && await import("../terminal/direct-collect-seat.js").then((m) => m.directCollectionAvailable())
    && await import("../v6/visibility-axes.js").then((m) => m.axisOn("source", { fresh: true })).catch(() => false);
}

/** 지금 이 워크스페이스에서 연결 확인까지만 하는 AI 길 — 직접 읽을 수 없으면 직접 읽기로만 모으는 길(아웃룩의 Claude)도 연결 전용이다. */
const connectionOnlyOf = (spec: Pick<AppSpec, "routes">, canReadDirect: boolean): ConnectionOnly | undefined =>
  spec.routes.connectionOnly && !canReadDirect ? true : spec.routes.connectionOnly;

/** (#5999) 그 앱의 `ai` 길 칸(aiApp · chatgptApp) — 앱 키 대응 표(AI_ROUTE_APPS) 한 곳에서. */
function aiRoutes(app: string): { aiApp?: string; chatgptApp?: string } {
  const r = AI_ROUTE_APPS[app];
  return { ...(r?.claude ? { aiApp: r.claude } : {}), ...(r?.chatgpt ? { chatgptApp: r.chatgpt } : {}) };
}

/**
 * (#4970 길) 깃허브 — 내 연결이 앱 연결인가 개인 토큰인가. 순수.
 *  같은 금고 칸(github_pat)에 두 형태가 산다: [GitHub 연결]이 저장한 **토큰 묶음**(scope_key "" · meta 에 token_type·expires_at —
 *  oauth-broker tokenMeta)과 사람이 붙여 넣은 **개인 토큰**(연결 스킬은 scope_key "" 로, 옛 수집기 폼은 호스트로 · meta 는 헤더 모양만).
 *  그래서 scope_key 로는 못 가르고 meta 로 가른다.
 */
export function githubViaOf(rows: ReadonlyArray<GithubRow>): { app: boolean; token: boolean } {
  const mine = rows.filter((r) => r.kind === GITHUB_TOKEN_KIND && r.has_secret);
  return { app: mine.some((r) => isGithubAppToken(r)), token: mine.some((r) => !isGithubAppToken(r)) };
}

type GithubRow = { kind: string; scope_key: string; has_secret: boolean; meta: Record<string, unknown> };

/** (#4970 길) 깃허브 수집기가 이 사람의 칸 중 실제로 쓰는 것이 앱 연결인가 개인 토큰인가 — 수집기와 같은 규칙(pickGithubSlot: 호스트 칸 → "" 칸 → 아무거나). 순수. */
export function githubSlotKindOf(rows: ReadonlyArray<GithubRow>): "app" | "token" | null {
  const slot = pickGithubSlot(rows, "github.com");
  return slot ? (isGithubAppToken(slot) ? "app" : "token") : null;
}

/** 켜져 있는데 켠 사람의 키가 금고에 없거나 앱이 그 키를 거절했다 — «모으는 중» 대신 이 한 줄을 보인다(collector-orphans.ts). */
export function orphanNote(runner: string | null, callerId: string): string {
  return runner && runner !== callerId
    ? `수집기는 켜져 있지만 켠 사람(${runner})의 연결이 지워졌거나 더는 통하지 않아 모으지 못하고 있습니다. 내 연결로 다시 켜면 이어서 모읍니다`
    : "수집기는 켜져 있지만 연결이 지워져 모으지 못하고 있습니다. 다시 연결하면 이어서 모읍니다";
}

/** makeMemberTokenCollect 가 만든 상태 도구(org_<앱>_collect)를 그대로 부른다 — 상태 계산을 여기서 다시 하지 않는다. */
export function memberCollectProbe(caps: Capability[], system: string): (user: LivelyUser) => Promise<Probe> {
  const get = caps.find((c) => c.name === `org_${system}_collect`);
  if (!get) throw new Error(`org_${system}_collect 가 없다`);
  return async (user) => {
    const s = await get.handler({}, user) as { enabled?: boolean; me_connected?: boolean; app_ready?: boolean; needs_scope?: boolean; member?: string | null; member_connected?: boolean | null; me_token_check?: { state: string; message: string } | null };
    const runner = typeof s.member === "string" && s.member ? s.member : null;
    //  켜진 깃발이 아니라 «켠 사람이 아직 키를 쥐고 있나» 로 모으는 중을 판정한다 — 키가 지워진 수집기를 «모으는 중» 이라 하지 않게.
    const orphaned = !!s.enabled && s.member_connected === false;
    const c = s.me_token_check;
    const check = c && (c.state === "rejected" || c.state === "unchecked") ? { state: c.state, message: c.message } as const : null;
    return {
      app_ready: s.app_ready === undefined ? true : !!s.app_ready,
      me_connected: !!s.me_connected,
      collecting: !!s.enabled && !orphaned,
      runner,
      ...(check ? { token_check: check } : {}),
      note: check && (!s.enabled || (orphaned && runner === user.userId)) ? check.message
        : orphaned ? orphanNote(runner, user.userId)
        : s.enabled && s.needs_scope ? "수집은 켜져 있지만 모을 범위가 비어 있습니다" : null,
    };
  };
}

// 순서 = 화면·스킬이 보여 줄 순서. 앱 스킬은 liv-connect-<app>(connect-skills.ts 카탈로그와 같은 키).
export const CONNECT_APPS: readonly AppSpec[] = [
  {
    app: "slack", label: "슬랙", needsApp: true, registerBy: "admin", routes: { app: true, ...aiRoutes("slack") },
    probe: async (user) => {
      const s = await slackCollectState(user.userId);
      //  검색 수집기는 켠 사람의 연결로 돈다 — 그 연결이 지워졌으면 모으는 중이 아니다(봇 수집기는 봇 토큰이 따로 지킨다).
      const searchOrphaned = s.search.enabled && s.search.member_connected === false;
      const collecting = (s.search.enabled && !searchOrphaned) || s.bot.enabled;
      return {
        app_ready: s.app_ready, me_connected: s.me_connected, collecting,
        note: searchOrphaned && !s.bot.enabled ? orphanNote(s.search.member, user.userId)
          : collecting && !s.bot.available ? "봇이 아직 설치되지 않아, 공개 채널만 모읍니다" : null,
      };
    },
  },
  {
    app: "notion", label: "노션", needsApp: true, registerBy: "admin", routes: { app: true, ...aiRoutes("notion") }, useServer: "notion",
    probe: async () => {
      const s = await notionCollectState();
      // 노션 연결은 사람이 아니라 **노션 워크스페이스** 단위다(동의 화면에서 고른 페이지가 곧 범위) — 연결된 워크스페이스가 있으면 연결됨.
      return { app_ready: s.ready, me_connected: s.workspaces.length > 0, collecting: s.enabled };
    },
  },
  { app: "linear", label: "리니어", needsApp: true, registerBy: "admin", routes: { app: true }, useServer: "linear", probe: memberCollectProbe(linearCollectCapabilities, "linear") },
  {
    app: "github", label: "깃허브", needsApp: false, registerBy: "admin", routes: { app: true, token: true },
    probe: async (user) => {
      const base = await memberCollectProbe(githubCollectCapabilities, "github")(user);
      // GitHub App 이 없어도 개인 토큰으로 연결된다 — 그래서 막지 않고(needsApp=false) 준비 여부만 알린다.
      const ready = await githubAppReady().catch(() => false);
      const rows = await listMemberSecretsPublic(memberOwner(user.userId)).catch(() => []);
      //  모으는 중이면 모으는 사람의 칸을 본다 — 남이 개인 토큰으로 모으는데 내 연결로 «앱으로 모으는 중» 이라 말하지 않게.
      const runnerRows = base.collecting && base.runner
        ? (base.runner === user.userId ? rows : await listMemberSecretsPublic(memberOwner(base.runner)).catch(() => null))
        : null;
      const via = { ...githubViaOf(rows), collecting: runnerRows ? githubSlotKindOf(runnerRows) : null };
      return { ...base, app_ready: ready, via, note: base.note ?? (ready ? null : "GitHub App 이 아직 없어 개인 토큰으로 연결합니다(관리자가 앱을 등록하면 저장소를 골라 연결할 수 있습니다)") };
    },
  },
  { app: "gitlab", label: "깃랩", needsApp: false, registerBy: "manage", routes: { token: true }, probe: memberCollectProbe(gitlabCollectCapabilities, "gitlab") },
  {
    app: "google", label: "구글", needsApp: true, registerBy: "admin", routes: { app: true, ...aiRoutes("google") },
    probe: async (user) => {
      const s = await googleCollectState(user.userId);
      //  켜진 수집기마다 그 token_source 의 사람이 아직 구글 연결을 쥐고 있나 — 지워졌으면 모으는 중이 아니다.
      const on = s.collectors.filter((c) => c.enabled);
      const live = await Promise.all(on.map(async (c) => {
        const m = c.token_source?.startsWith("member:") ? c.token_source.slice("member:".length) : null;
        if (!m) return true;
        return m === user.userId ? !!s.connected : !!(await memberGoogleConnection(m).catch(() => null));
      }));
      const collecting = live.some(Boolean);
      const orphanOf = on.find((_, i) => !live[i])?.token_source?.slice("member:".length) ?? null;
      return {
        app_ready: s.ready, me_connected: !!s.connected, collecting,
        note: !collecting && on.length ? orphanNote(orphanOf, user.userId) : null,
      };
    },
  },
  { app: "outlook", label: "아웃룩", needsApp: true, registerBy: "admin", routes: { app: true, ...aiRoutes("outlook"), connectionOnly: "chatgpt" }, probe: memberCollectProbe(outlookCollectCapabilities, "outlook") },
  //  (#6921) 파일 앱 — 라이블리 앱 길로 파일을 모으고, AI 계정 길(#6531 · #6546)은 연결 확인까지다.
  //   라이블리가 앱을 쥐는데 아직 준비되지 않았으면 앱 길을 싣지 않는다(appWhenReady) — 그 워크스페이스는 AI 계정 길만 있던 때와 같다.
  ...FILE_APP_LIST.map((a): AppSpec => ({
    app: a.app, label: a.label, needsApp: false, registerBy: "admin",
    routes: { app: true, appWhenReady: true, ...aiRoutes(a.app), connectionOnly: true }, probe: memberCollectProbe(fileAppCollectCapabilities[a.app], a.app),
  })),
  { app: "clickup", label: "클릭업", needsApp: false, registerBy: "manage", routes: { token: true }, probe: memberCollectProbe(clickupCollectCapabilities, "clickup") },
  { app: "figma", label: "피그마", needsApp: false, registerBy: "manage", routes: { token: true }, probe: memberCollectProbe(figmaCollectCapabilities, "figma") },
  { app: "zotero", label: "조테로", needsApp: false, registerBy: "manage", routes: { token: true }, probe: memberCollectProbe(zoteroCollectCapabilities, "zotero") },
];

export interface ConnectAppStatus {
  app: string;
  label: string;
  skill: string;
  /** 이 사람이 이 앱을 등록할 수 있는가(셀프호스트에서 앱이 아직 없을 때 의미가 있다). */
  can_register: boolean;
  app_ready: boolean | null;
  me_connected: boolean | null;
  collecting: boolean | null;
  next: ConnectNext | null;
  connect_url: string | null;
  note: string | null;
  /**
   * (#4970) 이 앱의 길 — 우선순위 순서(app → ai → token, 있는 것만). 화면·스킬은 이것만 읽는다. 조회 실패면 null.
   *  (#5999) ChatGPT 길(ai · provider chatgpt)은 켜진 워크스페이스의 해당 앱에 맨 뒤에 온다. 실제로 모으는 경로이거나, 두 제공자가 연결 전용인 앱이면 권하는 대상이 된다.
   */
  routes: ConnectRoute[] | null;
  /** 권하는 길(routes 의 자리) · 그보다 앞의 막힌 길들(관리자에게 요청 · 라이블리 준비 중 · 꺼짐). */
  recommended: number | null;
  blocked_before: number[] | null;
  /**
   * (#5999 결정 6) 이 앱의 구성원 토큰 길이 둘 이상일 때만 — 관리자가 어느 길로 연결할지 정하는 칸의 사실.
   *  kinds = 이 앱이 가진 길(우선순위 순) · pref = 워크스페이스가 정한 길(null = 정하지 않음 — 자동) · can_set = 이 사람이 바꿀 수 있나.
   *  구성원에게 보이는 길(routes)은 어느 경우든 하나다. 바꾸기는 org_connect_route_set.
   */
  route_choice?: { kinds: MemberTokenRoute[]; pref: MemberTokenRoute | null; can_set: boolean } | null;
  /**
   * (#5999 결정 4) 이 사람이 이 앱의 «AI 가 내 계정으로 직접 사용» 을 켜 두었나 — 기본 true. false 면 연결은 그대로인데 이 사람의 도구 호출만 막힌다.
   *  바꾸기는 me_connect_tools_set. 설정을 못 읽었으면 true(막지 않는 쪽 — 집행과 같은 판정).
   */
  tools_on?: boolean;
  /**
   * (#6921) AI 가 내 계정으로 직접 쓰는 데 **허용이 한 번 더** 필요한 앱(노션 · 리니어)만 — 수집의 허용과 다른 로그인을 쓴다.
   *  connected = 이 사람이 그 허용을 마쳤나 · tools = 지금 AI 에게 보이는 도구 수. 허용 화면은 me_oauth_connect { server }.
   *  칸이 없으면 따로 허용할 것이 없는 앱이고, null 이면 이 워크스페이스에서 지금 켤 수 없다(서버 없음 · 꺼짐 · 조회 실패).
   */
  direct_use?: DirectUse | null;
  /** 라이블리 앱 길이 «앱 등록»·«관리자에게 요청»(앱 미준비)일 때만 — 등록 안내(화면 앱 등록 칸 · 스킬 앱 등록 절과 같은 데이터). */
  registration?: RegistrationView | null;
  /**
   * (#4991) 등록한 뒤의 «앱 등록 보기 · 바꾸기 · 지우기» 를 이 사람에게 보이나 — 셀프호스트(회사가 앱을 쥔다) · 등록할 수 있는 사람 ·
   *  앱이 준비됨 · 이 서버가 그 앱을 쥠(릴레이 아님). 매니지드는 라이블리 클라우드가 앱을 쥐어 늘 false 다.
   */
  can_edit_registration: boolean;
  /**
   * (#5040) 켜져 있는데 자동 수집이 멈춘 수집기 — 연속 실패로 서킷 브레이커가 그 주기 잡을 껐다. 비어 있으면 멈춘 것이 없다.
   *  note 는 사람에게 할 말(무엇이 몇 번 실패 · 마지막 오류 · 다시 켜는 길). 다시 켜기 = org_collector_upsert {id, enabled:true}.
   */
  stalled_collectors: StalledCollector[];
  error?: string;
}

export interface StalledCollector { id: number; label: string; note: string }

/** (#5999) 구성원 토큰 수집기가 사람마다 하나인 프리셋 — ClickUp 만 워크스페이스에 하나라 빠진다. */
const PER_MEMBER_PRESETS: ReadonlySet<string> = new Set(["slack", "github", "gitlab", "linear", "figma", "outlook", "zotero", "gdrive", "gmail", "gcalendar", "onedrive", "dropbox"]);

/** 앱 → 그 앱의 수집기 프리셋(멈춤 판정용). 구글만 셋이다(드라이브·지메일·캘린더 — google-connect.ts). */
const PRESETS_OF_APP: Readonly<Record<string, readonly string[]>> = { google: ["gdrive", "gmail", "gcalendar"] };

/**
 * (#5040) 그 앱의 수집기 중 켜져 있는데 자동 수집이 멈춘 것. 순수 — 시험이 직접 부른다.
 *  사람마다 하나인 수집기(perMember — instance_key `<instance>:<구성원 id>`, member-collect.ts memberInstanceKey)는
 *  부른 사람의 것만 본다 — 남의 멈춘 수집기를 내 앱 상태로 말하면 남의 이름이 보이고, [다시 켜기]가 남의 수집기를 켠다.
 */
export function stalledOf(
  app: string,
  collectors: ReadonlyArray<Pick<CollectorView, "id" | "preset_key" | "instance_key" | "label" | "enabled" | "sync_job" | "last_run"> & { config?: Record<string, string> }>,
  memberId: string,
): StalledCollector[] {
  const presets = PRESETS_OF_APP[app] ?? [app];
  const out: StalledCollector[] = [];
  for (const c of collectors) {
    if (!presets.includes(c.preset_key)) continue;
    if (c.instance_key.includes(":") && !c.instance_key.endsWith(`:${memberId}`)) continue;
    //  (#5999) 사람마다 하나가 되기 전의 옛 단일 수집기(키에 구성원이 없다)도 주인이 있다 — 남의 연결로 도는 것은 내 것이 아니다.
    const ts = String(c.config?.token_source ?? "");
    if (!c.instance_key.includes(":") && ts.startsWith("member:") && ts !== `member:${memberId}` && PER_MEMBER_PRESETS.has(c.preset_key)) continue;
    const note = collectorStallNote(c);
    if (note) out.push({ id: c.id, label: c.label, note });
  }
  return out;
}

/** (#5040) 멈춘 수집기가 있으면 모으는 길(app·token)에 표시한다 — 상태·순위는 그대로. 순수. */
export function markStalled(routes: ConnectRoute[], stalled: ReadonlyArray<StalledCollector>): ConnectRoute[] {
  if (!stalled.length) return routes;
  return routes.map((r) => r.state === "collecting" && r.kind !== "ai" ? { ...r, stalled: true as const } : r);
}

/** (#6921) 연결된 아웃룩의 Claude 길에 «왜 안 모이나» 를 싣는다 — 못 읽으면 종전대로. */
async function withOutlookTrouble(app: string, routes: ConnectRoute[], member: string): Promise<ConnectRoute[]> {
  const at = app === "outlook" ? routes.findIndex((r) => r.kind === "ai" && !r.provider && r.state === "connected" && !r.connection_only) : -1;
  if (at < 0) return routes;
  const trouble = await import("../org/collect/outlook-trouble.js").then((m) => m.outlookTrouble(member)).catch(() => null);
  return trouble ? routes.map((r, i) => (i === at ? { ...r, trouble } : r)) : routes;
}

/**
 * (#4970 길) 내 커넥터 기록 → 이름별 상태. 순수. 기록의 앱 이름은 claude.ai 가 보여 주는 이름 그대로다(Slack · Gmail · Google Drive —
 *  schema/member-ai-connector 머리말 «우리 앱 키로 바꾸지 않는다, 매핑은 읽는 쪽의 몫»). 그래서 대소문자를 접어 두고,
 *  찾을 때는 커넥터 이름 표(connectorOfApp — 수집 단위와 같은 표)로 앱 키를 이름으로 바꿔 찾는다(aiStatusOf).
 */
export function aiStatusByName(connectors: ReadonlyArray<{ app: string; status: AiConnectorStatus }>): Map<string, AiConnectorStatus> {
  return new Map(connectors.map((c) => [String(c.app).trim().toLowerCase(), c.status]));
}
export function aiStatusOf(byName: ReadonlyMap<string, AiConnectorStatus> | null, aiApp: string): AiConnectorStatus | null {
  if (!byName) return null;
  // 두 서비스의 연결 증명은 하나다. 구성원이 끈 설정은 서비스마다 따로 적용한다.
  const connector = aiApp === "onedrive" ? "Microsoft 365" : connectorOfApp(aiApp);
  return byName.get(connector.trim().toLowerCase()) ?? null;
}

/** (#4970 길) 마지막 커넥터 확인 → 서버에서 이 사람의 Claude 로그인. 순수. 로그인 사유가 아닌 실패(시간 초과 등)는 모른다(null). */
export function claudeLoginOf(scan: { ok: boolean; error: string | null } | null | undefined): boolean | null {
  if (!scan) return null;
  if (scan.ok) return true;
  return scan.error === "not-logged-in" || scan.error === "not-claude-ai-login" ? false : null;
}

/**
 * (#5999) 내 chatgpt 기록에서 그 앱의 상태. 순수. 기록의 이름은 업무 앱 표의 이름이다(collect/chatgpt-apps.ts — id 로 맞춰 표의 이름을 적는다).
 *  그래서 Claude 커넥터 이름 표(connectorOfApp)가 아니라 **그 표**로 앱 키를 이름으로 바꾼다. 표에 없는 앱은 null.
 */
export function chatgptStatusOf(byName: ReadonlyMap<string, AiConnectorStatus> | null, aiApp: string): AiConnectorStatus | null {
  const name = chatgptWorkAppOfKey(aiApp)?.name;
  if (!byName || !name) return null;
  return byName.get(name.trim().toLowerCase()) ?? null;
}

/** (#4970) 프로브 결과 → 길 사실. 순수 — 시험이 직접 부른다. */
export function routeFactsOf(
  spec: Pick<AppSpec, "routes">, p: Probe,
  ctx: {
    heldBy: "lively" | "workspace"; canRegister: boolean; canCollect: boolean;
    aiPolicy: "allowed" | "blocked" | "unknown"; aiMine: ReadonlyMap<string, AiConnectorStatus> | null; aiLogin?: boolean | null;
    /**
     * (#5999) ChatGPT 길의 사실 — **출시 스위치가 켜진 워크스페이스에서만** 넘긴다. 없으면(null · 생략) 어느 앱에도 ChatGPT 길을 내지 않는다.
     *  mine = 내 chatgpt 기록의 이름별 상태(못 읽었으면 null) · login = 마지막 확인 기준 ChatGPT 로그인(chatgptLoginOf).
     */
    chatgpt?: { mine: ReadonlyMap<string, AiConnectorStatus> | null; login?: boolean | null; canRead?: boolean; assigned?: ReadonlySet<string> } | null;
    /**
     * (#5999 · 2026-12-14) 이 사람이 **이 앱에서** 꺼 둔 «AI 계정으로 모으기» — 제공자마다(MemberOff: true = 껐다 · "unknown" = 설정을 못 읽었다).
     *  생략이면 끈 것이 없다(종전). 부르는 쪽이 앱마다 넘긴다(핸들러 — memberAiOffByApp).
     */
    memberOff?: { claude?: MemberOff; chatgpt?: MemberOff } | null;
    /** (#6921) 직접 읽어 저장할 수 있나(canReadDirectNow). 생략이면 아니다 — 직접 읽기로만 모으는 길을 연결 전용으로 낸다. */
    canReadDirect?: boolean;
  },
): AppRouteFacts {
  const only = connectionOnlyOf(spec, ctx.canReadDirect === true);
  const f: AppRouteFacts = only ? { connectionOnly: only } : {};
  //  한 수집기를 앱 연결·개인 토큰이 함께 쓰는 앱(깃허브): 모으는 중이면 어느 길로인가 — 수집기가 실제로 쓰는 칸(via.collecting)이 정본이다.
  //   그걸 못 읽었으면 앱이 없으면 토큰, 내가 토큰만 있으면 토큰, 그 밖엔 앱으로 어림한다.
  const shared = !!(spec.routes.app && spec.routes.token);
  const viaToken = !shared ? p.collecting
    : !p.collecting ? false
    : p.via?.collecting ? p.via.collecting === "token" || !p.app_ready
    : (!!p.via?.token && !p.via?.app) || !p.app_ready;
  if (spec.routes.app && (p.app_ready || !spec.routes.appWhenReady || ctx.heldBy !== "lively")) {
    f.app = {
      ready: p.app_ready, heldBy: ctx.heldBy, canRegister: ctx.canRegister, canCollect: ctx.canCollect,
      meConnected: shared ? !!p.via?.app : p.me_connected,
      collecting: shared ? p.collecting && !viaToken : p.collecting,
    };
  }
  if (spec.routes.aiApp) {
    f.ai = {
      aiApp: spec.routes.aiApp, policy: ctx.aiPolicy, mine: aiStatusOf(ctx.aiMine, spec.routes.aiApp), login: ctx.aiLogin ?? null,
      ...(ctx.memberOff?.claude ? { memberOff: ctx.memberOff.claude } : {}),
    };
  }
  if (spec.routes.token) {
    f.token = { canCollect: ctx.canCollect, meConnected: shared ? !!p.via?.token : p.me_connected, collecting: shared ? viaToken : p.collecting, ...(p.token_check ? { check: p.token_check } : {}) };
  }
  //  (#5999) 정책은 Claude 길과 한 칸이다(구성원 AI 계정 커넥터) — 관리자가 끄면 두 길이 함께 «쓰지 않아요» 다.
  if (spec.routes.chatgptApp && ctx.chatgpt) {
    f.chatgpt = {
      aiApp: spec.routes.chatgptApp, policy: ctx.aiPolicy, mine: chatgptStatusOf(ctx.chatgpt.mine, spec.routes.chatgptApp),
      login: ctx.chatgpt.login ?? null, connectUrl: chatgptWorkAppOfKey(spec.routes.chatgptApp)?.installUrl ?? null,
      //  모을 줄 아는 앱(지메일 · 슬랙)에만 — 연결 확인까지만 하는 앱(아웃룩 · 원드라이브 · 드롭박스)에 «수집 가능» 을 싣지 않는다.
      canRead: ctx.chatgpt.canRead === true && collectsApp("chatgpt", spec.routes.chatgptApp), collecting: ctx.chatgpt.assigned?.has(spec.routes.chatgptApp) === true,
      ...(ctx.memberOff?.chatgpt ? { memberOff: ctx.memberOff.chatgpt } : {}),
    };
  }
  return f;
}

const orgConnectStatus: Capability = {
  name: "org_connect_status", title: "외부 앱 연결 상태(한 번에)",
  description:
    "외부 앱 연결 상태를 앱마다 한 번에 돌려준다 — 연결 스킬(liv-connect)의 첫 걸음. " +
    "prereq{vault_ready(자격 금고 키 — 없으면 어떤 연결도 저장 못 함)·callback_url(외부 앱에 등록할 콜백 주소, gateway_url 미설정이면 null)} · " +
    "can_collect(수집 켜기 가능) · apps[]{app·label·skill(넘길 스킬)·connect_url(라이블리 화면 절대 주소)·note · " +
    "routes[](연결할 수 있는 길, 우선순위 순: kind app=라이블리 앱 · ai=구성원 Claude 커넥터(ai_app) · token=개인 토큰 — " +
    "구성원 토큰 길(app·token)은 둘 다 되는 앱이어도 이 사람이 쓸 길 하나만 온다 / " +
    "state collecting·set_scope·connected·connect·register·reconnect·ask_admin·preparing·off / needs=claude_login 이면 Claude 로그인부터 / " +
    "ai 길에 provider=chatgpt 가 있으면 구성원 ChatGPT 계정에 연결해 둔 앱의 길이다(없으면 Claude) — 그 워크스페이스에서 켜졌을 때만 맨 뒤에 싣고, 수집을 맡고 있을 때만 권하는 길 계산에 넣는다. connection_only=true 인 길은 연결 확인까지만 하고 수집을 시작하지 않는다. " +
    "ai_collect=true 면 이 계정에 연결한 앱으로 수집 가능하고, collecting 이면 지금 그 계정이 담당한다 · needs=chatgpt_login 이면 ChatGPT 로그인부터 · ai_connect_url = ChatGPT 웹에서 그 앱을 붙이는 화면 주소(있을 때만) / " +
    "token 길이 reconnect 면 저장한 토큰을 연결로 세지 않는 것이다 — token_check=rejected(그 앱이 토큰을 거절했다 · 새로 넣어야 한다)·unchecked(아직 확인하지 못했다 · 토큰은 그대로 두고 me_credential_verify 로 다시 확인한다), token_note 는 사람에게 전할 말 / " +
    "off 면 off_reason=blocked(관리자가 끔)·unknown(설정을 못 읽음 — 관리자가 껐다고 말하지 않는다)·" +
    "member(이 사람이 가져오기에서 이 길을 꺼 두었다 — 그 사람의 AI 계정으로 이 앱을 모으지 않는다. 대신 켜지 말고 그 사실을 알린다. 사람이 켜 달라고 하면 me_connect_route_set — 켜면 응답의 warning 대로 다시 켰다고 알린다) / " +
    "collecting 인데 stalled=true 면 자동 수집이 멈췄다(연속 실패로 자동 정지 — «모으는 중» 이라 말하지 않는다) / " +
    "trouble{code·text} 이 있으면 연결은 됐지만 자료가 모이지 않는다 — text 를 그대로 알린다) · " +
    "stalled_collectors[]{id·label·note}(멈춘 수집기와 그 이유 — 원인을 고친 뒤 org_collector_upsert {id, enabled:true} 로 다시 켠다) · " +
    "recommended(권하는 길의 자리) · blocked_before(그 앞의 막힌 길) · registration(앱 등록 안내 — 라이블리 앱 길이 register·ask_admin 일 때만) · " +
    "can_edit_registration(셀프호스트에서 등록한 앱을 이 사람이 보고 바꾸고 지울 수 있나 — org_connect_registration · org_connect_unregister) · " +
    "route_choice{kinds·pref·can_set}(구성원 토큰 길이 둘 이상인 앱만 — 워크스페이스가 정한 길 · 바꾸기는 org_connect_route_set) · " +
    "tools_on(이 사람이 AI 가 내 계정으로 이 앱을 직접 쓰게 해 두었나 — 바꾸기는 me_connect_tools_set) · " +
    "direct_use(노션 · 리니어만 — AI 가 직접 쓰려면 수집과 별도로 허용이 한 번 더 필요하다: {server, connected, tools(보이는 도구 수)}. connected=false 면 me_oauth_connect {server} · null 이면 지금 켤 수 없다)}. " +
    "옛 칸(variant·next·app_ready·me_connected·collecting·can_register)도 함께 온다. 앱 하나의 조회가 실패해도 나머지는 돌려준다(그 앱만 error · routes=null).",
  scope: "memory", input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/connect-status"], parse: () => ({}) }] },
  handler: async (_input, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const variant = connectVariant();
    const canCollect = canManageWorkspace(user);
    const admin = isAdmin(user);
    const base = await gatewayUrl().catch(() => null);
    // 콜백 주소는 **org_profile.gateway_url** 만 본다 — 서버가 OAuth redirect_uri 로 실제 쓰는 값이 그것이다(oauth-broker callbackUrl).
    //  사람에게 줄 링크(base)는 PUBLIC_URL 로 폴백될 수 있어 콜백 근거로 쓰면 외부 앱에 엉뚱한 주소를 등록하게 된다.
    const profileUrl = await getOrgProfile().then((p) => p.gateway_url ?? null).catch(() => null);
    let callbackUrl: string | null = null;
    try { callbackUrl = profileUrl ? new URL("/oauth/callback", profileUrl).toString() : null; } catch { callbackUrl = null; }
    //  (#4970 길) 배포 차이는 «라이블리 앱을 누가 쥐나» 하나로만 길 판정에 들어간다.
    const heldBy = variant === "managed" ? "lively" as const : "workspace" as const;
    //  구성원 Claude 커넥터 — 정책(못 읽으면 unknown = 막음) · 내 커넥터 상태(못 읽으면 null = «연결» 로 권한다, R14).
    //  마지막 확인(scan)으로 서버의 Claude 로그인도 본다 — 로그인이 없으면 Claude 길의 첫 걸음이 «로그인» 이다.
    const [aiPolicy, aiMe] = await Promise.all([
      memberAiConnectorsPolicy().catch(() => "unknown" as const),
      listMemberAiConnectors({ memberId: user.userId }).then((ms) => ms[0] ?? null).catch(() => undefined),
    ]);
    const aiMine = aiMe === undefined ? null : aiStatusByName(aiMe?.connectors ?? []);
    const aiLogin = aiMe === undefined ? null : claudeLoginOf(aiMe?.scan);
    //  (#5999) ChatGPT 길 — 출시 스위치가 켜진 워크스페이스에서만 연다(못 읽으면 꺼짐 — chatgptCollectEnabled 가 fail-closed).
    //   꺼져 있으면 chatgpt 기록을 읽지도 않는다(«꺼진 동안은 없는 것» — member_ai_connectors 와 같은 규칙). 기록을 못 읽으면
    //   상태 · 로그인을 모르는 채로 «연결» 을 권한다(Claude 길의 R14 와 같다 — 스킬의 첫 걸음이 새로 확인한다).
    const chatgptAccount = (await chatgptCollectEnabled())
      ? await listMemberAiConnectors({ memberId: user.userId, provider: "chatgpt" }).then((ms) => ms[0] ?? null)
        .then((me) => ({ mine: aiStatusByName(me?.connectors ?? []), login: chatgptLoginOf(me?.scan) }))
        .catch(() => ({ mine: null, login: null }))
      : null;
    const canReadDirect = await canReadDirectNow(aiPolicy);
    const canReadChatgpt = !!chatgptAccount && canReadDirect;
    const assignedChatgpt = canReadChatgpt && user.userId
      ? await import("../org/collect/unit-store.js").then((m) => m.listAssignedUnits(user.userId!, { provider: "chatgpt" })).catch(() => [])
      : [];
    const chatgpt = chatgptAccount ? { ...chatgptAccount, canRead: canReadChatgpt, assigned: new Set(assignedChatgpt.map((u) => u.app)) } : null;
    //  (#5040) 자동 수집 멈춤 — 수집기 목록을 한 번 읽어 앱마다 가른다. 못 읽으면 멈춤 표시 없이 종전대로(fail-open).
    const collectors = await listCollectors().catch(() => [] as CollectorView[]);
    //  (#5999 결정 6) 워크스페이스가 정한 길 — 못 읽으면 정하지 않은 것으로(자동).
    const prefs = await connectRoutePrefs().catch(() => ({} as Record<string, MemberTokenRoute>));
    //  (#5999 결정 4) 이 사람이 꺼 둔 «내 계정으로 직접 사용» — 못 읽으면 꺼 둔 것이 없는 것으로.
    const toolsOff = await memberToolsOffApps(user.userId).catch(() => new Set<string>());
    const connectOn = await optionalAppGate.connectOn();
    //  (#5999 · 2026-12-14) 이 사람이 꺼 둔 «AI 계정으로 모으기» — **못 읽으면 꺼진 쪽**(unknown)이다. 위 tools_off 와 반대 방향인 까닭:
    //   집행(담당 판정 · 수집 실행)이 못 읽으면 그 사람 계정으로 모으지 않는다 — 화면이 «연결됨» 이라 말하면 모이지 않는데 모이는 것처럼 보인다.
    const aiOff = await memberAiOffByApp(user.userId).catch(() => null);
    const memberOffOf = (app: string): { claude?: MemberOff; chatgpt?: MemberOff } =>
      aiOff ? { claude: aiOff.get(app)?.has("claude") === true, chatgpt: aiOff.get(app)?.has("chatgpt") === true } : { claude: "unknown", chatgpt: "unknown" };
    const apps = await Promise.all(CONNECT_APPS.map(async (a): Promise<ConnectAppStatus> => {
      const canRegister = !!(a.routes.app || a.routes.token) && (a.registerBy === "admin" ? admin : canCollect);
      const common = {
        app: a.app, label: a.label, skill: `liv-connect-${a.app}`, can_register: canRegister, tools_on: (!TOGGLE_APPS.has(a.app) || connectOn) && !toolsOff.has(a.app),
        connect_url: base ? `${base.replace(/\/+$/, "")}/ui/#/connect/${a.app}` : null,
        ...(a.useServer ? { direct_use: connectOn ? await directUseOf(a.useServer, user.userId!).catch(() => null) : null } : {}),
      };
      try {
        const p = await a.probe(user);
        const next = decideConnectNext({
          variant, needsApp: a.needsApp, appReady: p.app_ready,
          canRegister, canCollect, meConnected: p.me_connected, collecting: p.collecting,
        });
        const pref = prefs[a.app] ?? null;
        const d = decideRoutes(routeFactsOf(a, p, { heldBy, canRegister, canCollect, aiPolicy, aiMine, aiLogin, chatgpt, memberOff: memberOffOf(a.app), canReadDirect }), { pref });
        const routeChoice = d.member_token_kinds.length > 1
          ? { kinds: d.member_token_kinds, pref: pref && d.member_token_kinds.includes(pref) ? pref : null, can_set: admin } : null;
        const appRoute = d.routes.find((r) => r.kind === "app");
        const registration = appRoute && !p.app_ready && (appRoute.state === "register" || appRoute.state === "ask_admin")
          ? registrationView(a.app, { callbackUrl, gatewayUrl: profileUrl }) : null;
        const canEditRegistration = registrationEditable({ app: a.app, heldBy, canRegister, appReady: p.app_ready });
        const stalled = p.collecting ? stalledOf(a.app, collectors, user.userId) : [];
        const note = [...stalled.map((s) => s.note), p.note].filter(Boolean).join(" ") || null;
        return {
          ...common, app_ready: p.app_ready, me_connected: p.me_connected, collecting: p.collecting, next, note,
          routes: await withOutlookTrouble(a.app, markStalled(d.routes, stalled), user.userId), recommended: d.recommended, blocked_before: d.blocked_before, ...(registration ? { registration } : {}),
          can_edit_registration: canEditRegistration, stalled_collectors: stalled,
          ...(routeChoice ? { route_choice: routeChoice } : {}),
        };
      } catch (e) {
        return {
          ...common, app_ready: null, me_connected: null, collecting: null, next: null, note: null,
          routes: null, recommended: null, blocked_before: null, can_edit_registration: false, stalled_collectors: [],
          error: (e as Error)?.message?.slice(0, 200) ?? "조회 실패",
        };
      }
    }));
    //  (#6584) 팀 랜딩 온보딩 — 계정 서버의 표시가 켜진 워크스페이스에서만 이 칸이 실린다. 슬랙 연결 스킬의 «슬랙에서 답하는 AI 팀원» 절은
    //   이 칸이 있을 때만 꺼낸다(칸이 없으면 그 절은 없는 것이다). 표시가 없으면 응답은 이 칸이 들어오기 전과 글자 하나 다르지 않다.
    const { teamOnboardingView } = await import("./team-onboarding.js");
    const teamOnboarding = await teamOnboardingView(user).catch(() => ({ on: false as const }));
    return {
      variant, prereq: { vault_ready: secretsEnabled(), callback_url: callbackUrl }, can_collect: canCollect, gateway_url: base, apps,
      ...(teamOnboarding.on ? { team_onboarding: teamOnboarding } : {}),
    };
  },
};

const routeSetInput = {
  app: z.string().describe("앱 키(org_connect_status 의 apps[].app — 예: github)"),
  route: z.enum(["app", "token", "auto"]).describe("app = 라이블리 앱 · token = 개인 토큰 · auto = 정하지 않음(지금 쓸 수 있는 길 중 앞선 것)"),
};
type RouteSetInput = z.infer<z.ZodObject<typeof routeSetInput>>;

const orgConnectRouteSet: Capability = {
  name: "org_connect_route_set", title: "외부 앱 연결 길 정하기(관리자)",
  description:
    "외부 앱을 구성원 토큰으로 연결하는 길이 둘 이상인 앱(org_connect_status 의 route_choice 가 있는 앱 — 지금은 깃허브: 라이블리 앱 · 개인 토큰)에서 " +
    "이 워크스페이스가 어느 길로 연결할지 정한다. 구성원에게는 늘 길 하나만 보인다 — 정하지 않으면(auto) 그 사람이 지금 쓸 수 있는 길 중 앞선 것, " +
    "정하면 그 길. 이미 다른 길로 연결해 모으고 있는 사람의 연결은 그대로 둔다(그 사람에게는 쓰고 있는 길이 보인다). 관리자. " +
    "REST 등가: POST /api/ui/org/connect/route {app, route}.",
  scope: "admin", input: routeSetInput, mutates: true,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/connect/route"], parse: (req) => req.body ?? {} }] },
  handler: async (input: RouteSetInput, user: LivelyUser, ctx) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    if (!isAdmin(user)) throw new HttpError(403, "연결 길은 관리자만 정할 수 있습니다");
    const app = String(input.app ?? "").trim().toLowerCase();
    const spec = CONNECT_APPS.find((a) => a.app === app);
    if (!spec) throw new HttpError(404, `모르는 앱입니다: ${app}`);
    const kinds = (["app", "token"] as const).filter((k) => spec.routes[k]);
    if (kinds.length < 2) throw new HttpError(409, `${spec.label}은(는) 구성원 토큰으로 연결하는 길이 하나뿐이라 정할 것이 없습니다`);
    const route = input.route === "auto" ? null : input.route;
    if (route && !isMemberTokenRoute(route)) throw new HttpError(400, "route 는 app · token · auto 중 하나여야 합니다");
    const changed = await setConnectRoutePref(app, route, { actor: user.userId, source: ctx?.source ?? "web" });
    return { ok: true, app, route: route ?? "auto", changed };
  },
};

const toolsSetInput = {
  app: z.string().describe("앱 키(org_connect_status 의 apps[].app)"),
  enabled: z.boolean().describe("true = AI 가 내 계정으로 이 앱을 직접 쓴다(기본) · false = 쓰지 않는다(연결과 자료 가져오기는 그대로)"),
};
type ToolsSetInput = z.infer<z.ZodObject<typeof toolsSetInput>>;

const meConnectToolsSet: Capability = {
  name: "me_connect_tools_set", title: "이 앱을 AI 가 내 계정으로 직접 쓰게 할지(나)",
  description:
    "내 연결은 그대로 두고, AI 가 이 앱을 **내 계정으로 직접 쓰는 것**(도구 호출)만 켜고 끈다. 끄면 내 세션의 그 앱 도구 호출이 나가지 않는다 — " +
    "자료 가져오기(수집)는 계속 돌고 로그인 정보도 지워지지 않는다. 나에게만 적용된다(다른 구성원 · 워크스페이스 설정은 그대로). " +
    "지금 값은 org_connect_status 의 apps[].tools_on. REST 등가: POST /api/ui/me/connect/tools {app, enabled}.",
  scope: null, input: toolsSetInput, mutates: true,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/connect/tools"], parse: (req) => req.body ?? {} }] },
  handler: async (input: ToolsSetInput, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const app = String(input.app ?? "").trim().toLowerCase();
    if (!TOGGLE_APPS.has(app)) throw new HttpError(404, `이 앱에서는 AI가 내 계정으로 직접 쓰는 기능을 켜거나 끌 수 없습니다: ${app}`);
    if (typeof input.enabled !== "boolean") throw new HttpError(400, "enabled 는 true 또는 false 여야 합니다");
    if (input.enabled) await optionalAppGate.assertConnect();
    const changed = await setMemberTools(user.userId, app, input.enabled);
    return { ok: true, app, tools_on: input.enabled, changed };
  },
};

const meRouteSetInput = {
  app: z.string().describe("앱 키(org_connect_status 의 apps[].app — 예: google)"),
  provider: z.enum(["claude", "chatgpt"]).optional().describe("어느 AI 계정의 길인가 — claude(기본) · chatgpt. org_connect_status 의 그 ai 길에 provider 칸이 없으면 claude 다"),
  enabled: z.boolean().describe("true = 내 그 AI 계정으로 이 앱을 모은다(기본) · false = 모으지 않는다(AI 계정 안의 연결과 이미 모은 자료는 그대로)"),
};
type MeRouteSetInput = z.infer<z.ZodObject<typeof meRouteSetInput>>;

/**
 * (순수) 사람이 꺼 둔 `ai` 길을 다시 켰을 때 도구가 돌려주는 경고 — AI 가 읽고 사람에게 알리게 하는 글이다.
 *  싣는 것: 사람이 직접 껐던 길임 · 무엇이 바뀌었나 · 사람에게 할 말 · 되돌리는 길(가져오기에서 다시 끈다).
 *  ⚠ 사실만 말한다(격리 리뷰 2026-12-15) — AI 는 이 글을 사람에게 그대로 전한다.
 *   · 모으는 것의 이름: 구글의 `ai` 길은 지메일만 모은다 → «구글(Gmail)». 앱과 모으는 것이 같으면 앱 이름만.
 *   · 모으는 길(AI_ROUTE_COLLECTS)이어도 «다시 모은다» 고 단정하지 않는다 — 켠 뒤의 길은 연결 전 · 다시 로그인일 수도 있다.
 *   · ChatGPT 의 지메일 · 슬랙은 워크스페이스에서 읽을 수 있고 본인이 켠 단위(메일함 · 대화)를 그 계정이 맡아야 모은다.
 * @param connector 그 길이 모으는 것의 이름(커넥터 이름 표) — 앱 이름과 같은 것이면 null.
 */
export function memberRouteReenabledWarning(label: string, provider: "claude" | "chatgpt", connector: string | null = null,
  canCollect = AI_ROUTE_COLLECTS[provider], connectionOnly = false): string {
  const ai = provider === "chatgpt" ? "ChatGPT" : "Claude";
  const what = connector ? `${label}(${connector})` : label;
  const head = `이 길은 이 사람이 가져오기에서 직접 꺼 두었던 길이다. 방금 다시 켜졌다`;
  const tell = `이 사실을 사람에게 반드시 알려라(알리지 않고 다음 일로 넘어가지 않는다)`;
  const undo = `원하지 않으시면 가져오기에서 다시 끌 수 있어요.`;
  if (provider === "chatgpt" && canCollect && !connectionOnly) {
    return `${head}. ${tell}: «꺼 두셨던 ${what}의 ${ai} 계정 연결을 다시 켰어요. ` +
      `${ai} 계정에 연결돼 있고 모으도록 켠 곳을 이 계정이 맡으면 이어서 모아요. ${undo}»`;
  }
  return canCollect && !connectionOnly
    ? `${head} — 이 사람의 ${ai} 계정에 ${what} 연결이 살아 있으면 그 계정으로 다시 모은다(연결 전 · 다시 로그인이 필요한 상태면 그것부터다 — org_connect_status 로 본다). ` +
      `${tell}: «꺼 두셨던 ${what}의 ${ai} 계정 연결을 다시 켰어요. ${ai} 에 연결돼 있으면 그 계정으로 다시 모아요. ${undo}»`
    : `${head} — 다만 ${ai} 계정으로 모으기는 아직 준비 중이라 지금은 수집이 시작되지 않는다(연결만 해 둘 수 있다). ` +
      `${tell}: «꺼 두셨던 ${what}의 ${ai} 계정 연결을 다시 켰어요. ${ai} 로 모으기는 아직 준비 중이라 지금은 수집이 시작되지 않아요. ${undo}»`;
}

const meConnectRouteSet: Capability = {
  name: "me_connect_route_set", title: "이 앱을 내 AI 계정으로 모을지(나)",
  description:
    "내 AI 계정(Claude · ChatGPT)에 연결해 둔 앱으로 자료를 모으는 길(org_connect_status 의 ai 길)을 **나에게만** 켜고 끈다. " +
    "끄면 앞으로 내 그 AI 계정으로는 이 앱을 모으지 않는다 — 수집 단위의 담당에서 나를 건너뛰고(다른 사람 · 수집기가 볼 수 있으면 그쪽이 이어 모은다), " +
    "목록 · 수집 실행(collect_claude_run 의 listing · collect)도 이 앱으로는 뜨지 않는다(자료로 넣지 않는 점검 판 probe 는 막지 않는다). 이미 모은 자료 · 모으는 곳 · 읽은 위치는 그대로 남고, 다시 켜면 이어서 모은다. " +
    "AI 계정 안의 연결 자체(Claude 의 커넥터 · ChatGPT 의 앱)는 끊지 않는다 — 그것은 그 AI 의 설정에서 한다. " +
    "다른 구성원 · 워크스페이스 설정은 그대로다(워크스페이스 전체를 끄는 것은 관리자의 member_ai_connectors_policy_set). " +
    "지금 값은 org_connect_status 의 그 ai 길 — 꺼 두었으면 state=off · off_reason=member. 그 앱에 그 AI 계정의 길이 없으면 404. " +
    "★ 사람이 꺼 둔 길을 다시 켜면(enabled:true 인데 changed:true) 응답에 warning 이 실려 온다 — AI 가 불렀으면 그 말대로 사람에게 «꺼 두셨던 길을 다시 켰다» 고 **반드시** 알린다(알리지 않고 넘어가지 않는다). " +
    "AI 도 켤 수 있다 — 사람이 켜 달라고 했을 때 켠다(스스로 켜지 않는다). " +
    "REST 등가: POST /api/ui/me/connect/route {app, provider?, enabled}.",
  scope: null, input: meRouteSetInput, mutates: true,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/connect/route"], parse: (req) => req.body ?? {} }] },
  handler: async (input: MeRouteSetInput, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const app = String(input.app ?? "").trim().toLowerCase();
    const provider = input.provider ?? "claude";
    if (provider !== "claude" && provider !== "chatgpt") throw new HttpError(400, "provider 는 claude · chatgpt 가운데 하나입니다");
    if (typeof input.enabled !== "boolean") throw new HttpError(400, "enabled 는 true 또는 false 여야 합니다");
    const spec = CONNECT_APPS.find((a) => a.app === app);
    if (!spec || !aiRouteAppOf(app, provider)) {
      throw new HttpError(404, `이 앱에는 ${provider === "chatgpt" ? "ChatGPT" : "Claude"} 계정으로 모으는 길이 없습니다: ${app}`);
    }
    //  ChatGPT 길은 출시 스위치가 켜진 워크스페이스에만 있다 — 꺼진 곳에서는 그 길이 «없는 것» 이다(org_connect_status 와 같은 답).
    if (provider === "chatgpt" && !(await chatgptCollectEnabled())) throw new HttpError(404, `이 워크스페이스에는 ${spec.label}을(를) ChatGPT 계정으로 잇는 길이 없습니다`);
    const changed = await setMemberAiRoute(user.userId, app, provider, input.enabled);
    //  (#5999 · 2026-12-14 윤상민 «AI 도 켤 수 있게. 단 AI 에게 경고 응답을 줘서 유저에게 해당 사실을 알리게 유도해»)
    //   꺼 둔 길을 다시 켠 호출에는 경고를 싣는다. 부른 쪽이 사람 화면인지 AI 인지 가르지 않는다 — 화면은 이 칸을 읽지 않고(제 말로 알린다),
    //   AI 는 어느 문(MCP · REST)으로 부르든 받는다. 이미 켜져 있던 길(changed:false)과 끄는 호출에는 싣지 않는다.
    const unitApp = aiRouteAppOf(app, provider) ?? app;
    if (!input.enabled && changed) {
      void import("../terminal/direct-collect-run.js").then((m) => m.stopDirectRunsForRoute(user, provider, unitApp))
        .catch(() => logger.warn({ app, provider }, "[connect] 꺼 둔 앱의 실행은 다음 상태 확인에서 중단합니다"));
    }
    const warn = input.enabled && changed;
    //  직접 읽기로 모으는 길인가 — ChatGPT 길 전부와, 연결 전용이 한쪽만인 앱(아웃룩)의 Claude 길.
    const viaDirect = provider === "chatgpt" ? collectsApp("chatgpt", unitApp) : spec.routes.connectionOnly === "chatgpt";
    const canReadDirect = warn && viaDirect && await canReadDirectNow(await memberAiConnectorsPolicy());
    const connectionOnly = connectionOnlyFor(connectionOnlyOf(spec, canReadDirect), provider);
    const canCollect = provider === "claude" || canReadDirect;
    const warning = warn ? memberRouteReenabledWarning(spec.label, provider, unitApp === app || connectionOnly ? null : connectorOfApp(unitApp), canCollect, connectionOnly) : null;
    return { ok: true, app, provider, enabled: input.enabled, changed, ...(warning ? { warning } : {}) };
  },
};

export const connectStatusCapabilities: Capability[] = [orgConnectStatus, orgConnectRouteSet, meConnectToolsSet, meConnectRouteSet];
