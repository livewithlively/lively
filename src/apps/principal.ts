// 앱 principal — 앱 세션의 권한 주체(#1780, design D3). 두 가지:
//  ① mintAppToken — 앱 세션이 쓸 토큰을 발급한다. scope = member ∩ grant.scopes, app_id 를 굽고 TTL 을 준다.
//     (env·헤더 자기주장이 아니라 **토큰에 구운 경계** — R1-F1·F2 가 밝힌 대로 env 레일은 프록시/폴백에서 새므로.)
//  ② requireAppTool — 능력 호출 직전 게이트. user.appId 가 있으면 그 앱 grant 의 도구 allowlist 로 축소한다.
//     보안 경계는 **핸들러 재판정**이다(등록 필터는 UX) — sessioned MCP 모드에서 등록이 동결돼도 안전(R2-3).
//
// ⚠ 왜 핸들러에서 막나: 등록 시점 필터(tools/list 숨김)만 두면, 무상태 /mcp 는 요청마다 재계산되지만
//  sessioned 모드는 initialize 시점 서버를 재사용해 필터가 동결된다. 그래서 requireScope 옆에서 매 호출 재판정한다.
import { applyJobCeiling } from "../auth/job-ceiling.js";   // #5806 작업 상한
import { HttpError } from "../http-error.js";
import type { LivelyUser } from "../context.js";
import { mintToken } from "../org/store/tokens.js";
import { getActiveGrant } from "../org/store/apps.js";
import { getApp } from "../org/store/apps.js";
import { APP_OWN_RUN_TOOLS, toolAllowed } from "./grant.js";
import { appDispatchGrant } from "./app-dispatch-grant.js";
import { namesTool } from "../mcp/tool-names.js";
import { canSeeApp } from "./visibility.js";
import { getMember } from "../org/store/members.js";
import { perTenantState } from "../org/tenant-context.js";

// 앱 세션 토큰 기본 수명 — reaper 밖에서 죽는 세션(박스 재부팅·노드 종료)의 고아 토큰을 막는다(design R2-6).
//  세션이 살아 있으면 heartbeat 로 재발급/연장한다(PR3 스폰 배선). 12시간.
export const APP_TOKEN_TTL_SEC = 12 * 60 * 60;

/**
 * 앱 세션 토큰 발급. grant(멤버 동의)가 있어야 하고, scope 는 member 유효권한 ∩ grant.scopes 로 축소된다.
 *  실제 scope 축소는 verifyDbToken 이 intersection(token, member LIVE) 으로 한 번 더 하므로, 여기서 grant.scopes 를
 *  토큰 scope 로 심으면 최종 유효권한 = member ∩ grant ∩ member = member ∩ grant 가 된다(이중 안전).
 */
export async function mintAppToken(
  memberId: string, appId: string, actor?: string,
  //  #4490 — 작업 컨테이너는 작업 상한만큼만 살 토큰을 받고(ttlSec), 끝날 때 해시로 폐기한다(tokenHash). 생략하면 종전 그대로.
  //  #4891 — appServerPrincipal: 주체를 앱 서버 급으로(능력 API · /mcp 에서만 · 무조건 통과 도구 없음 — tokens.mintToken 머리말).
  //  도구 상한(toolCeiling) — 앱 AI 작업의 작업별 허용 목록(ai.tools · agent-jobs/service.onBoot). 생략 · null 이면 앱 동의 전체(종전).
  //  #5806 scopeCeiling — 작업을 보낸 주체의 상한(auth/job-ceiling). 있으면 앱 동의를 그 범위로 더 자른다(소스 한정 DB 는 그 소스로). 생략 · null 이면 종전 그대로.
  opts: { ttlSec?: number; appServerPrincipal?: boolean; toolCeiling?: readonly string[] | null; scopeCeiling?: readonly string[] | null } = {},
): Promise<{ token: string; expiresAt: Date | null; tokenHash: string }> {
  const app = await getApp(appId);
  //  #4667 — 남이 만들고 있는(나만 보는) 앱으로는 세션을 못 연다(없는 앱과 같다).
  //   관리자는 책임자가 떠난 앱도 연다 — 그 사람의 지금 권한으로 본다(드문 경우에만 한 번 더 읽는다 · 격리 리뷰 NB-5).
  if (!app || (!canSeeApp(app, { userId: memberId }) && !canSeeApp(app, { userId: memberId, scopes: (await getMember(memberId))?.scopes ?? [] }))) throw new HttpError(404, `앱 없음: ${appId}`);
  if (!app.enabled || app.status !== "active") throw new HttpError(409, `앱 '${appId}' 이 활성 상태가 아닙니다(${app.status})`);
  const grant = await getActiveGrant(appId, memberId);
  if (!grant) throw new HttpError(403, `앱 '${appId}' 사용 동의(grant)가 없습니다 — me_app_grant 필요`);
  const { token, expiresAt, tokenHash } = await mintToken({
    userId: memberId, memberId, scopes: opts.scopeCeiling ? applyJobCeiling(grant.scopes, opts.scopeCeiling).scopes : grant.scopes,
    label: `app:${appId}`, appId, expiresInSec: opts.ttlSec && opts.ttlSec > 0 ? Math.min(opts.ttlSec, APP_TOKEN_TTL_SEC) : APP_TOKEN_TTL_SEC,
    ...(opts.appServerPrincipal === true ? { appServerPrincipal: true } : {}),
    ...(opts.toolCeiling != null ? { toolCeiling: opts.toolCeiling } : {}),
  }, actor ?? "app-spawn", "terminal-sessions");
  return { token, expiresAt, tokenHash };
}

// grant.tools 캐시 — 앱 id 와 구성원 id 는 워크스페이스마다 겹치므로 워크스페이스마다 따로 둔다.
//  revoke 즉시성은 **토큰 축**이 담당한다(verifyDbToken 이 매 요청 revoked 토큰을 거부) — grant 캐시는 tools 목록만.
//  짧은 TTL 로 grant 편집(도구 추가/축소)이 몇 초 내 반영되게 한다.
interface CacheEntry { tools: string[] | null; at: number }
const grants = perTenantState(() => new Map<string, CacheEntry>());
const CACHE_TTL_MS = 5000;
let nowMs: () => number = () => Date.now();
export function setAppToolClock(fn: () => number): void { nowMs = fn; } // 테스트 주입(캐시 TTL 검증용)

async function grantTools(appId: string, memberId: string): Promise<string[] | null> {
  const key = `${appId}\0${memberId}`;
  const grantCache = grants(), hit = grantCache.get(key);
  if (hit && nowMs() - hit.at < CACHE_TTL_MS) return hit.tools;
  const grant = await getActiveGrant(appId, memberId);
  const tools = grant ? grant.tools : null; // null = grant 없음(앱 비활성 대우)
  grantCache.set(key, { tools, at: nowMs() });
  return tools;
}

/**
 * 앱 세션 무조건 통과 능력(EXEMPT) — grant 와 **무관하게** 허용되는 **세션 플럼빙** 능력들(#1780 PR3c).
 *
 *  왜 필요한가: 앱 세션의 grant 는 앱이 쓰는 **콘텐츠 도구**(knowledge_save·db_query·project_* …)를 좁히는 게 목적이지,
 *   세션이 돌기 위한 **인프라 배관**을 좁히는 게 아니다. 그런데 세션 안에서 도는 두 종류의 호출이 requireAppTool 을 만난다:
 *    ① LLM 자신의 인프라 호출(프록시 = 앱 토큰). 대표적으로 whoami(자기 신원) — 하네스가 부팅 때 부른다.
 *    ② 세션 훅(session-preload·sync-harness-assets·run-custom)의 인프라 fetch. 격리(box-spawn) 세션에선
 *       box-spawn 이 LIVELY_TOKEN=멤버토큰을 심어 훅이 멤버 토큰으로 나가므로(appId 없음) 게이트를 안 만나지만,
 *       비격리(단일유저 박스)에선 LIVELY_TOKEN 미주입 → LIVELY_HOME 을 존중하는 훅(run-custom·sync-harness-assets)이
 *       **앱 토큰**으로 나가 이 게이트에 걸린다. 이 목록이 없으면 그 경우 컨텍스트 주입·자산 동기화가 조용히 403 된다.
 *   즉 이 EXEMPT 는 배포형태(격리/비격리)·토큰출처(멤버/앱)와 **무관하게** 인프라 배관을 살려 두는 명시적 경계다.
 *
 *  ⚠ 안전 불변식: 여기 오르는 것은 **읽기/보고/인프라(전부 scope:null, 콘텐츠 미변경)** 뿐이다.
 *   콘텐츠 쓰기 능력(knowledge_save·source_save·db_query·project_create_v6 …)은 **절대** 넣지 않는다 — 계속 grant 로 게이트된다.
 *   목록을 좁게 유지하고, 각 항목은 '어느 훅/경로가 왜 필요로 하나'를 근거로만 추가한다(surface-snapshot 은 불변 — 능력 추가 아님).
 */
export const APP_TOOL_EXEMPT: ReadonlySet<string> = new Set([
  "whoami",                     // LLM 자기 신원 — 하네스가 부팅 때 호출(앱 토큰). 읽기(GET /api/ui/me/whoami).
  "org_preview",                // session-preload 컨텍스트 주입 — 멤버 정적 컨텍스트 렌더. 읽기·scope:null(GET /api/ui/org/preview).
  "org_runtime_config",         // session-preload 훅 토글/너지 동적 fetch. 읽기·scope:null(GET /api/ui/org/runtime-config).
  "org_runner_assets",          // sync-harness-assets 자산 materializer fetch. 읽기·scope:null(GET /api/ui/org/runner/assets).
  "org_runner_asset_files",     // sync-harness-assets 가 팀 스킬과 함께 놓는 파일(#7117). 읽기·scope:null(GET /api/ui/org/runner/asset-files).
  "org_runner_hooks",           // run-custom 커스텀 훅 소스 fetch. 읽기·scope:null(GET /api/ui/org/runner/hooks).
  "org_runner_hook_report",     // run-custom 훅 실패 텔레메트리(본인 신원으로만 기록). 보고·scope:null(POST /api/ui/org/runner/hook-report).
  "me_harness_report",          // sync-harness-assets 로컬 하네스 인벤토리 메타 보고(본문·메모리 미포함). 보고·scope:null(POST /api/ui/me/harness-report).
  "me_harness_local_pref_plan", // sync-harness-assets 이 머신 로컬 끄기 계획 pull. 읽기·scope:null(GET /api/ui/me/harness-local-pref/plan).
  // 제외 근거(의도적 미포함):
  //  · terminal/sessions/*(work-flag active/exited) — 능력이 아니라 bare Express 라우트(src/terminal/routes.ts) → requireAppTool 미경유.
  //  · recall_route·project_similar — 코어 훅이 아니라 **선택형 예제 org 훅**(domain-recall·project-bind-nudge)만 호출. 코어 의존 아님 → 좁게 유지.
]);

/**
 * 앱 도구 판정(순수) — appId·grant.tools·도구이름만으로 결정.
 *  - appId 없음(일반 세션) → 항상 허용
 *  - EXEMPT 인프라 능력 → grant 무관 허용(세션 배관 — 위 APP_TOOL_EXEMPT 주석)
 *  - appId 있는데 grant.tools 가 null(grant 사라짐) → 전부 차단(fail-closed)
 *  - 자기 실행의 사양(grant.ts APP_OWN_RUN_TOOLS) → 동의가 살아 있으면 허용
 *  - 그 외 → toolAllowed(글롭 매칭)
 */
export function decideAppTool(appId: string | undefined, tools: string[] | null, toolName: string, exempt = true): boolean {
  if (!appId) return true;
  if (exempt && APP_TOOL_EXEMPT.has(toolName)) return true; // 읽기/보고/인프라 배관 — grant 무관(콘텐츠 쓰기는 여기 없음)
  if (tools === null) return false;
  return APP_OWN_RUN_TOOLS.has(toolName) || toolAllowed(tools, toolName);
}

/** 이 유저가 이 도구를 호출할 수 있나 — 도구 상한(toolCeiling)이 있으면 그 안의 이름만, 그다음 앱 세션(user.appId 있음)은 그 앱 동의로 좁힌다.
 *  상한도 앱도 없는 일반 세션은 항상 true. */
export async function appToolAllowed(user: LivelyUser, toolName: string): Promise<boolean> {
  //  도구 상한(앱 AI 작업 토큰 — 매니페스트 ai.tools)은 무엇보다 먼저 본다: 정확한 이름이 목록에 있어야 한다. 세션 배관 면제(EXEMPT)도 상한을 넘지 못한다 —
  //   작업 AI 는 키트 훅이 꺼져(runner.claudeJobArgv) 배관을 쓰지 않는다. 상한 안이어도 아래 앱 동의를 또 통과해야 한다. 빈 상한([])은 아무것도 허락하지 않는다.
  if (user.toolCeiling != null && !namesTool(user.toolCeiling, toolName)) return false;
  // 배차한 호출·작업은 그 행에 고정된 승인과 지금의 설치·신원을 매번 대조한다.
  // 배정이 없는 사람의 호출은 기존 동의만 쓴다. 회수한 배정을 개인 동의 캐시로 대신할 수 없다.
  if (user.appServer && (user.appCallId != null || user.appJobId != null)) {
    if (!user.appId || !user.userId) return false;
    const grant = await appDispatchGrant(user.appId, user.userId, { call: user.appCallId, job: user.appJobId });
    return decideAppTool(user.appId, grant?.tools ?? null, toolName, false);
  }
  if (!user.appId) return true; // DB 조회 없이 빠르게 통과(일반 세션 핫패스)
  const tools = await grantTools(user.appId, user.userId);
  //  #4483 앱 서버 주체(제3자 서버 코드가 방문자 이름으로 부른다)는 세션 배관 면제를 안 탄다 — 훅 소스·자산 본문·회사 컨텍스트를
  //   동의와 무관하게 읽게 되므로(재검토 4-1). 배관은 라이블리 하네스의 앱 세션 토큰 몫이다.
  return decideAppTool(user.appId, tools, toolName, !user.appServer);
}

/**
 * requireScope 옆에서 부르는 게이트. 앱 세션이 허용 밖 도구를 부르면 403.
 *  돌려주는 값은 **이 호출을 누구로 할 것인가**다 — 핸들러에는 이 값을 넘긴다. 대개 받은 주체 그대로이고, 실행 토큰(#6666)에서 본인이 자료를 빌려준 호출만 그 사람이다.
 */
export async function requireAppTool(user: LivelyUser, toolName: string, facts: { args?: unknown; writes?: boolean } = {}): Promise<LivelyUser> {
  //  상한 밖은 앱 동의 밖과 고칠 곳이 달라 말을 나눈다 — 앱 제작자가 매니페스트 ai.tools 를 고치면 된다.
  if (user.toolCeiling != null && !namesTool(user.toolCeiling, toolName)) {
    throw new HttpError(403, `이 작업은 '${toolName}' 도구를 쓸 수 없습니다(앱이 이 작업에 허용한 도구 밖 — 매니페스트 ai.tools · 에이전트면 「에이전트」 화면의 손발 설정)`);
  }
  if (!(await appToolAllowed(user, toolName))) {
    //  #1644 — 앱이 지금 선언한 도구인데 그 사람의 동의가 예전 범위라 막힌 것이면 «다시 동의» 로 말한다(앱 화면 다리 #4225 와 같은 글 ·
    //   code consent_required · 동의할 곳). 앱 서버는 그 까닭과 주소를 사람에게 그대로 전할 수 있다. 선언 밖 도구는 종전 «권한 밖» 그대로.
    //   막힌 길에서만 읽는다(앱 · 판 · 동의 · 구성원) — 통과하는 호출의 비용은 그대로다. 순환을 피해 부를 때 가져온다.
    const { appRegrantError } = await import("./app-consent-gap.js");
    const regrant = await appRegrantError(user, { tool: toolName });
    if (regrant) throw regrant;
    throw new HttpError(403, `이 앱은 '${toolName}' 도구를 쓸 수 없습니다(앱 권한 밖)`);
  }
  //  실행 토큰 — 구울 때의 상한(위)을 지났어도 지금 다시 본다: 실행이 열려 있나 · 허용이 살아 있나 · 그 사이 손발에서 빠졌나(v6/record/run-gate).
  if (user.run) return (await import("../v6/record/run-gate.js")).requireRunTool(user, toolName, facts);
  //  에이전트의 작업 토큰은 MCP 로 막힌 도구를 REST 로도 부르지 못한다. 사람의 토큰은 여기서 막지 않는다(화면 · 스크립트는 그 사람이 하는 일이다 — 아래 requireMcpTool).
  if (user.toolCeiling != null && !user.appId) {
    await refuseForbidden(user, toolName);
    //  정기 업무처럼 물을 사람이 없는 실행 — «고치기» 도구에 섞인 공개범위 칸은 본인의 확인을 받을 일이라 하지 않는다(v6/record/confirm-tools).
    if (await (await import("../v6/record/confirm-tools.js")).confirmFor(toolName, facts.args, user.userId)) throw new HttpError(403, "누가 보는지를 바꾸는 일은 사람에게 확인받을 수 있는 1:1 대화에서만 합니다. 그 칸을 빼고 부릅니다", { body: { code: "dm_only" } });
  }
  return user;
}

/** 워크스페이스가 이 사람 · 이 에이전트에게 금지로 배정한 도구인가(#6666 org_harness_rule). */
async function refuseForbidden(user: LivelyUser, toolName: string): Promise<void> {
  const { forbiddenToolsFor } = await import("../org/store/harness-rules.js");
  if ((await forbiddenToolsFor(user)).includes(toolName)) throw new HttpError(403, `워크스페이스가 '${toolName}' 도구를 쓰지 않기로 정했습니다 — 관리자가 에이전트 자산의 배정에서 바꿉니다`, { body: { code: "tool_forbidden" } });
}

/**
 * AI 가 MCP 로 부르는 도구의 문 — 앱 · 실행의 판정(위)에 더해, 워크스페이스가 이 사람 · 이 에이전트에게 금지로 배정한 도구를 막는다(#6666 org_harness_rule).
 *  도구 목록에서도 빠지지만(boot/mcp-transport) 그것은 보이는 것이고 경계는 여기다. 사람이 REST(화면 · 스크립트)로 하는 일에는 걸지 않는다.
 */
export async function requireMcpTool(user: LivelyUser, toolName: string, facts: { args?: unknown; writes?: boolean } = {}): Promise<LivelyUser> {
  requireAppToolMcp(user, toolName);
  const as = await requireAppTool(user, toolName, facts);
  if (user.toolCeiling == null) await refuseForbidden(user, toolName);   // 상한이 실린 토큰은 위에서 이미 봤다
  return as;
}

// ── 앱 토큰의 MCP 도구 표면 — EXEMPT 는 **REST 배관 전용**(설계 v2.1 R4-M1) ──────────────────────────
//  EXEMPT 8종은 kit 스크립트(session-preload·run-custom·sync-harness-assets)가 REST 로 부르는 세션 배관이라 grant 무관
//  통과한다. 그런데 같은 토큰으로 LLM 이 **도구로** 부르면 scopes=[]·tools=[] 로 동의한 앱 세션에서도 `whoami`(외부 계정·팀)
//  ·`org_runner_hooks`(멤버 타깃 커스텀 훅 소스)를 읽는다 — 동의 모델을 조용히 뚫는 구멍. 그래서 앱 토큰엔
//  (1) tools/list 에서 이 이름들을 감추고 (2) MCP tools/call 은 403 으로 막는다. REST 경로(web.ts requireAppTool)는 종전 그대로.
//  kit 이 whoami 를 REST 로 부르는 곳은 없고 나머지 7종은 REST 만 쓴다(실측) — 배관은 하나도 안 끊긴다.
/** 순수 판정 — 앱 토큰이면 EXEMPT 이름은 MCP 표면에서 감춘다. appId 없음(일반 세션)은 항상 false(무회귀). */
export function appMcpHidden(appId: string | null | undefined, toolName: string): boolean {
  return !!appId && APP_TOOL_EXEMPT.has(toolName);
}

/** MCP 핸들러 전용 게이트(registerMcpCapabilities) — 감춘 이름을 호출하면 403. REST 어댑터는 부르지 않는다. */
export function requireAppToolMcp(user: LivelyUser, toolName: string): void {
  if (appMcpHidden(user.appId, toolName)) {
    throw new HttpError(403, `'${toolName}'은 대화를 연결할 때만 쓰므로 도구로 부를 수 없습니다`);
  }
}

// 테스트 훅 — grant 캐시 비우기.
export function _clearAppToolCache(): void { grants().clear(); }
