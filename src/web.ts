// Lively Context 웹 UI — 얇은 REST 어댑터(/api/ui/*) + 정적 프론트(/ui). DESIGN §10.1, Stage①.
// 라우트별 도메인 로직은 전부 src/capabilities/* 로 이동 — 여기는 restMounts() 를 순회해
// 기존 경로(+alias)에 그대로 마운트만 한다(경로·검증 메시지·응답 shape byte-compat).
// 인증(P4): 사람=웹 로그인 세션 쿠키(scope=멤버 LIVE) · 에이전트=bearer 토큰. 한 미들웨어가 둘 다 수용해
//  LivelyUser 로 정규화한다(세션 우선, 없으면 bearer). scope 게이트는 정규화된 user.scopes 로 공통 적용.
// 정적 자산은 비인증(사내망 전제) — 데이터는 전부 /api/ui 토큰/세션 뒤. domainmap 은 무인증 서비스라
// 이 프록시의 인증이 신뢰 경계(절대 비인증 프록시 금지).
import express from "express";
import { runSchedulerTickOnce } from "./scheduler/engine.js";
import { seedDefaultContent } from "./org/delivery/seed-content.js";
import { requireAppTool } from "./apps/principal.js";
import { withRequestKey } from "./capabilities/request-once.js";
import { boundSession, currentTools } from "./mcp/current-tools.js";
import { lentCall, lentView } from "./v6/record/access-spec.js";
import { appRegrantError } from "./apps/app-consent-gap.js";   // #1644 — 앱 주체의 scope 가 예전 범위 동의라 막힌 것이면 «다시 동의»
import { pruneCallLog } from "./org/policies/call-log-prune.js";
import { getRuntimeConfig } from "./org/store/runtime-config.js";
import { backfillSessionStates } from "./sessions/session-state-backfill.js";
import { reapIdleSessions, reapPressureSessions } from "./sessions/session-reaper.js";
import { parseTickSkip, tickStepRunner } from "./ops/housekeeping-tick.js"; // #4193 T3 — 정비 틱의 «자동화 단계 빼기»
import path from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
// 자산 세대 계산의 정본 — 서빙(여기)과 굽기(scripts/stamp-assets.mjs)가 같은 것을 쓴다(#2643).
import { listLocalAssets, assetFingerprint, computeAssetVersion, entryPage, relayAlone, RELAY_CODE_MARK, RELAY_PAGE } from "./web-assets.js";
import { stateDir } from "./ops/state-dir.js";
import { fileURLToPath } from "node:url";
import type { BearerVerifier } from "./auth/bearer.js";
import { registerNotifyRoutes } from "./v6/notify-routes.js";
import { registerBrowserRoutes } from "./browser/routes.js";   // #4993 AI·사람 공용 브라우저 — 화면 쪽 스트림·답
import { mountAppRoutes } from "./apps/builtin-routes.js";
import type { LoadedServer } from "./apps/builtin-servers.js";
import { resolveNotifyRoutes } from "./v6/notify-scope.js";
import type { LivelyUser } from "./context.js";
import { restMounts, isReadOnlyBlocked, capAllowed, capDenialText } from "./capabilities/index.js";
import type { Capability } from "./capabilities/types.js";
import { LEGACY_DEFAULT } from "./capabilities/permission-map.js";
import { permits, type Need } from "./auth/permissions.js";
import { viewerOf } from "./capabilities/principal.js";
import { runWithAppReadScope, assertAppContextSafeTool } from "./apps/app-context.js";   // #5100 앱 맥락 범위 — 앱 토큰 REST 호출을 그 앱의 읽기 범위 안에서
import { wrap, HttpError } from "./http/rest-util.js";
import { DANGEROUS_SCOPES, type Scope } from "./auth/scopes.js";
import { sessionOrBearer } from "./auth/http-auth.js";
import { sessionFromHeaders, readOnlyFromHeaders, incognitoFromHeaders } from "./org/auth/agent-identity.js"; // #852 세션 · #1007 읽기전용/인코그니토
import { requireSessionWriter } from "./sessions/session-identity-guard.js";   // #4135 — 남의 세션에서 다른 사람 로그인으로 쓰는 것을 멈춘다
import {
  parseSessionCookie, createSession, revokeSession, sessionCookie, clearSessionCookie,
} from "./auth/sessions.js";
import { verifyLogin, verifyOwnPassword, setMemberPassword, hasCredential } from "./auth/local-accounts.js";
import { activeProviders } from "./auth/providers.js";
import { ssoLogoutRedirect } from "./auth/logout-redirect.js";
import { ee } from "./enterprise/registry.js"; // #1601 외부 IdP 로그인(SSO)은 Enterprise — 미탑재면 local 만 남는다
import { gatewayUrlForRequest } from "./gateway-url.js";
import { calledByOperator, currentTenant } from "./org/tenant-context.js";
import { registerDesktopLoginRoutes } from "./auth/desktop-login.js";   // #6238 데스크톱 앱이 이 서버의 브라우저 로그인을 넘겨받는 입구(셀프호스팅)
import { startDeviceAuth, pollDeviceAuth } from "./org/auth/device-auth.js";
import { exchangeSessionCode, exchangeLandingPath } from "./org/store.js"; // #1454 S1 — 세션 SSO 브리지(1회용 코드 → 세션)
import { registerAppFrontRoutes } from "./apps/app-front-routes.js"; // #4480 v2-1 — 앱 주소 앞단(CP 라우터)이 부르는 기계 엔드포인트(redeem · me · page · #4482 lively)
import { registerAppJobRoutes } from "./apps/app-jobs-routes.js"; // #4486 v2-7 — 앱 백그라운드 작업의 콜백(함수 안 검사 층 → 시작 확인 · 박동 · 결과)
import { bootstrapBody } from "./bootstrap-asset.js";
import { registerWebhookRoutes } from "./connectors/generic/webhook-routes.js"; // #1419 T2 — 무인증 웹훅 수신구

// req.auth.extra 에 심긴 LivelyUser 를 꺼낸다(세션·bearer 공통 — 둘 다 이 형태로 채운다).
const userOf = (req: express.Request): LivelyUser =>
  ((req as unknown as { auth?: { extra?: unknown } }).auth?.extra ?? {}) as unknown as LivelyUser;

const IMMUTABLE = "public, max-age=31536000, immutable";

/** 자산 응답의 Cache-Control 을 고른다 (#1760).
 *
 *  `?v=` 는 **캐시 키일 뿐 내용 선택자가 아니다** — 서버는 언제나 그 순간의 디스크 파일을 준다.
 *  그래서 요청이 든 v 가 지금 빌드버전과 다르면, 그 URL 로 받아 간 것이 **다른 세대와 섞인 조합일
 *  수 있다**(빌드 도중 스탬프된 HTML, 또는 배포를 넘긴 옛 탭). 그런 응답을 immutable(1년)로 굳히면
 *  모듈 그래프가 어긋난 채 캐시에 박혀, 사람이 강제 새로고침을 하기 전까지 화면이 백지로 고정된다
 *  — 실제 사고: v2/main.js(옛것)가 views.js(새것)에서 이미 옮겨간 심볼을 import 해 ESM 로드 실패.
 *
 *  그래서 **지금 세대와 일치할 때만** 굳힌다. 불일치는 no-store 로 흘려보내 다음 로드가 새 버전으로
 *  복구되게 한다(index.html 은 no-store 라 언제나 최신 버전 스탬프를 준다).
 */
export function assetCacheControl(reqV: string, currentV: string): string {
  if (reqV === "") return "no-cache"; // ?v= 없는 직접·구 URL 은 재검증(하위호환)
  return reqV === currentV ? IMMUTABLE : "no-store";
}

/** 자산이 갱신됐을 때 **이미 열려 있는 화면**을 어떻게 할지 (#2126).
 *
 *  두 박스의 사정이 정반대다.
 *   · dev 박스 — serve-sync 가 60초마다 origin/stage 를 당겨 build:web 을 돌린다
 *     (deploy/io.lvly.stage-sync.plist). 자산이 하루에도 여러 번 바뀌고 개발자는 최신 판을 바로
 *     보고 싶어 한다 → 즉시 다시 싣는 게 맞다(auto).
 *   · 고객사 박스 — 릴리스는 운영자가 update.sh·deploy-release.sh 로 돌리는 드문 사건이다.
 *     그 한 번이 하필 **글 쓰다 다른 창 갔다 돌아온 사람**의 입력을 통째로 날린다 → 알리고
 *     사람이 누를 때 싣는다(notify).
 *
 *  ⚠ 기본값이 notify 인 것이 이 함수의 전부다. env 를 아무것도 안 넣은 박스가 곧 고객사 박스이므로,
 *   모르는 값·오타가 auto 로 새면 이 노브는 아무것도 못 막는다. 옵트인만 auto, 나머지는 전부 notify.
 *   (화면 쪽 대응은 web/gen-watch.ts — auto 라도 사람이 입력 중이면 그때는 배너로 미룬다.)
 */
export function assetReloadPolicy(raw: string | undefined): "auto" | "notify" {
  const v = (raw ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on" || v === "auto" ? "auto" : "notify";
}

/** 요청을 보낸 화면(x-lively-client) — 웹 화면의 api()(web/lib/net.ts)는 'web-ui' 를 싣는다. 짧은 낱말 꼴만 받고 그 밖은 없음으로 본다.
 *  자기주장이라 권한에 쓰지 않는다(capabilities/types.ts CapabilityCtx.client). */
function clientFromHeaders(headers: express.Request["headers"]): string | undefined {
  const raw = headers["x-lively-client"];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === "string" && /^[a-z0-9-]{1,32}$/.test(v) ? v : undefined;
}

// 전체 게이트웨이와 개별 프로젝트 라우터가 같은 권한·읽기 모드·실행 중 도구 검사를 거친다.
export function registerCapabilityHttp(
  app: express.Express, verifier: BearerVerifier, only?: ReadonlySet<string>,
): void {
  const authCap = sessionOrBearer(verifier, { appServer: true });

  //  능력 REST 마운트의 scope 게이트 — requireScope 와 같되, 앱 주체(앱 서버 · 앱 토큰)가 앱이 지금 선언한 scope 를 동의가 예전 범위라 못 쓰면
  //   «다시 동의» 로 말한다(#1644 — 403 · code consent_required · consent_url · missing). 앱 서버는 그 까닭과 동의할 곳을 사람에게 그대로 전한다.
  //   판정은 막힌 길에서만 읽는다(apps/app-consent-gap) — 통과하는 요청의 비용은 그대로. 읽기가 실패하면 종전 글 그대로.
  const requireCapScope = (cap: Capability): express.RequestHandler => (req, res, next) => {
    const user = userOf(req);
    if (!user || !user.userId) { res.status(401).json({ error: "unauthenticated" }); return; }
    //  #5799 — 판정은 capAllowed 가 한다(새 권한이 실린 주체는 영역 × 보기 · 고치기, 옛 scope 만 가진 주체는 종전 그대로).
    const scope = cap.scope;
    if (scope && !capAllowed(user, cap)) {
      const plain = (): void => { res.status(403).json({ error: capDenialText(user, cap, "rest") }); };
      if (!user.appId) { plain(); return; }
      void appRegrantError(user, { scope }).catch(() => null).then((e) => {
        if (res.headersSent) return;
        if (!e) { plain(); return; }
        res.status(e.status).json({ ...(e.body ?? {}), error: e.message });
      }).catch(() => undefined);
      return;
    }
    next();
  };

  /** 능력 REST 마운트 전용 — 앱 서버 토큰을 «그 구성원 ∩ 앱 동의» 주체로 바꿔 받는 유일한 자리. */
  const mwCap = (cap: Capability): express.RequestHandler[] => [authCap, requireCapScope(cap)];

  for (const { cap, mount } of restMounts()) {
    if (only && !only.has(cap.name)) continue;
    const handler = wrap(async (req, res) => {
      // 모드 게이트(#1007) — 파싱/핸들러 전에 헤더로 판정. MCP 는 tools/list 에서 이미 소거되지만, 헤더 실린 REST(스크립트·웹)도
      //  같은 정책으로 강제해 표면 간 불일치를 없앤다. ⚠ 헤더 미실린 raw curl 은 못 막는다(토큰 scope 영역).
      const readOnly = readOnlyFromHeaders(req.headers);
      const incognito = incognitoFromHeaders(req.headers);
      // 인코그니토(#1007+): me(모드 확인용, scope 없음) 빼고 **모든** lively REST 를 403(읽기 포함) = 사실상 연결없음.
      if (incognito && cap.name !== "me") {
        throw new HttpError(403, "인코그니토 세션 — 라이블리 접근이 비활성화되어 있습니다(#1007). 이 세션의 LIVELY_MODE(=incognito)를 해제하고 다시 시도하세요.");
      }
      // 읽기전용: 컨텍스트 스토어에 쓰는 REST 만 403(isReadOnlyBlocked 는 MCP 스킵과 동일 판정).
      if (readOnly && isReadOnlyBlocked(cap)) {
        throw new HttpError(403, "읽기전용 세션 — 컨텍스트 스토어 쓰기가 비활성화되어 있습니다(#1007). 이 세션의 LIVELY_MODE(=readonly)를 해제하고 다시 시도하세요.");
      }
      //  #5827 — 워크스페이스 스위치로 꺼진 기능은 입력을 읽기 전에 «없는 주소» 로 답한다(Capability.gate — 단 능력만).
      if (cap.gate) await cap.gate();
      const input = mount.parse(req); // 기존 qstr/qint/parseMappingBody 검증 그대로(HttpError → wrap)
      const caller = userOf(req);
      let user = caller;
      // B3 defense-in-depth: 미들웨어(mw)에 더해 핸들러 경계에서도 scope 재확인(단일층 의존 제거).
      if (!capAllowed(user, cap)) {
        throw new HttpError(403, capDenialText(user, cap, "rest"));
      }
      // B5: 회수 불가한 정적 토큰(AUTH_TOKENS_JSON)으로는 fleet 제어·정책 변경(admin/runtime) 금지(세션·DB 토큰은 허용).
      if (cap.scope && DANGEROUS_SCOPES.has(cap.scope) && user.tokenSource === "static") {
        throw new HttpError(403, "서버에 고정된 토큰으로는 관리 설정을 바꿀 수 없습니다. [전체 설정]의 [로그인과 계정]에서 발급한 접속 토큰(lvk_)을 사용해 주세요.");
      }
      // #1780: 앱 세션 토큰이면 그 앱 grant 의 도구 allowlist 로 축소(MCP 핸들러와 같은 판정 — 표면 간 일관). 일반 세션은 통과.
      //  #6666: 실행 토큰이면 실행 · 허용을 지금 다시 본다. 본인이 빌려준 자료를 여는 호출만 주체가 그 사람으로 바뀐다(그때는 그 사람의 권한으로 다시 잰다).
      const session = boundSession(caller,sessionFromHeaders(req.headers));
      // 훅과 도구 모두 같은 대화의 실행 범위를 따른다. 시작·보고용 훅 경로만 별도로 판정한다.
      if (caller.sessionCredential && !(await currentTools(caller, "rest", cap.name))(cap.name)) {
        await (await import("./apps/optional-package-gate.js")).optionalAppGate.assertEnabled(cap.name);
        throw new HttpError(403,"이 대화에서 허용한 도구를 확인해 주세요.",{body:{code:"tool_forbidden"}});
      }
      user = await requireAppTool(user, cap.name, { args: input, writes: isReadOnlyBlocked(cap) });
      if (user !== caller && !capAllowed(user, cap)) throw new HttpError(403, capDenialText(user, cap, "rest"));
      //  #5100: 맥락 범위를 선언한 앱 토큰이면 범위를 못 지키는 도구(휴지통 · 실행 취소 · 사용 내역 등)는 핸들러 전에 403 — 거절 기록은 여기서(source web).
      await assertAppContextSafeTool(user, cap.name, "web");
      // #4135 — 기록의 주인은 세션을 연 사람이다. MCP 어댑터와 **같은 판정**을 REST 에도 건다(리뷰 지적): 스크립트는 토큰과
      //  x-lively-session 을 실어 작업 기록을 REST 로 남기는데(activity_log 가 그 용도로 두 표면에 열려 있다), 공용 컴퓨터의
      //  로그인으로 남의 세션을 말하면 MCP 와 똑같이 틀린 이름이 남는다. 헤더가 없는 요청(웹 화면 등)은 판정하지 않는다.
      if (session && isReadOnlyBlocked(cap)) await requireSessionWriter(user.userId, session);
      // /api/ui 응답은 전부 비공개(토큰 발급 평문 포함) — 프록시/브라우저 캐시 금지.
      res.setHeader("Cache-Control", "no-store");
      //  #5100 앱 맥락 범위 — 앱 토큰(앱 서버 · 앱 작업이 부르는 REST)이면 그 앱의 읽기 범위 안에서 돌린다. 앱 토큰이 아니면 그대로.
      const out = await runWithAppReadScope(user, () => withRequestKey(cap, user, input, req.headers['idempotency-key'], () => cap.handler(input, user, {
        //  #6818 — 에이전트의 실행은 셸에서 REST 로 불러도 AI 가 한 일이다. «사람(웹)» 으로 적으면 제 글의 검토를 스스로 마치거나 사람이 정한 값을 덮는다.
        source: user.run ? "mcp" : "web", ...(user.confirmed ? { confirmed: true } : {}),
        actor: user.confirmed ? user.userId : caller.userId || caller.email,   // #6666 본인이 확인한 일은 그 사람이 한 일이다(MCP 어댑터와 같다)
        // 세션(#852) — REST(스크립트)도 x-lively-session 을 실으면 MCP 와 같은 규칙으로 기록된다(형식 검증 + 소비처 canAttach).
        //  ⚠ agent 는 일부러 안 채운다 — 여기서 User-Agent 를 읽으면 curl/스크립트의 UA("curl/8.4.0")가
        //   author_agent 를 이겨 버린다(normalizeHarness 는 모르는 값을 원문 보존). REST 는 body.author_agent 폴백 유지.
        session,
        nested: String(req.headers["x-lively-nested"] ?? "").trim() === "1" || undefined,
        requestKey: req.headers["idempotency-key"],
        tokenHashPrefix: user.tokenHashPrefix,
        ip: req.ip,
        readOnly, // #1007 — me 가 반환(모드 관측). 강제는 위 게이트가 이미 수행.
        incognito, // #1007+ — me 가 mode 반환
        viewer: viewerOf(user), // #1291 — 열람 신원. MCP 어댑터와 같은 규칙(v2: admin 도 특권이 아니다 — 우회는 긴급열람으로만).
        client: clientFromHeaders(req.headers), // 웹 화면 표식 — 서술 형식의 사람 판정(데스크톱 앱 · 토큰 로그인 웹은 쿠키가 아니라 토큰으로 온다)
        ...(calledByOperator(req.headers, currentTenant()?.id) ? { operator: true } : {}),
      })));
      //  #6666 본인이 빌려준 자료를 연 호출이면 그 자료만 남긴다(MCP 어댑터와 같다).
      res.json(lentCall(caller, user) ? lentView(cap.name, out) : out);
    });
    for (const path of mount.paths) {
      if (mount.method === "GET") app.get(path, ...mwCap(cap), handler);
      else if (mount.method === "PUT") app.put(path, ...mwCap(cap), handler);
      else app.post(path, ...mwCap(cap), handler);
    }
  }
}

export function registerWebUi(app: express.Express, verifier: BearerVerifier, appServers: readonly LoadedServer[] = []): void {
  // 세션 쿠키(웹 로그인, scope=멤버 LIVE) OR bearer(에이전트) — 공통 미들웨어(http-auth). 터미널·프로젝트 라우트도 동일 사용.
  //  앱 서버 토큰(#4483)은 기본으로 403 이다(fail-closed — 여기 라우트를 더해도 닫힌 채로 생긴다). 사람 신원과 함께 받는 자리는
  //  아래 능력 REST 마운트(mwCap) 하나뿐이고, 거기선 requireAppTool 이 그 앱 동의로 도구를 좁힌다. 비밀번호 바꾸기·로그인 수단 같은
  //  mw(null) 라우트는 앱 동의 게이트를 안 타므로 앱 서버 코드가 방문자 이름으로 부르면 안 된다(격리 리뷰 지적).
  const authResolve = sessionOrBearer(verifier);

  // scope 게이트(세션·bearer 공통). null=인증만. fail-closed(미인증 401 / 권한부족 403).
  //  #5799 — need 는 그 scope 의 새 꼴(영역 × 보기 · 고치기). 새 권한이 실린 주체는 need 로, 옛 scope 만 가진 주체는 종전 그대로 scope 로 잰다
  //   (auth/permissions.ts permits). need 를 안 주면 그 scope 의 본줄기 권한 고치기 — 새 라우트가 모르고 느슨해지지 않게 닫는 쪽이다.
  const requireScope = (scope: Scope | null, need?: Need): express.RequestHandler => (req, res, next) => {
    const user = userOf(req);
    if (!user || !user.userId) { res.status(401).json({ error: "unauthenticated" }); return; }
    if (scope && !permits(user, scope, need ?? { perm: LEGACY_DEFAULT[scope], level: "write" })) {
      res.status(403).json({ error: `forbidden: '${scope}' 권한이 필요합니다` }); return;
    }
    next();
  };

  const mw = (scope: Scope | null, need?: Need): express.RequestHandler[] => [authResolve, requireScope(scope, need)];

  // ── 테넌트 하우스키핑 틱(#1437 중앙 모드) ──────────────────────────────────
  // 요청별 테넌시에서는 부팅 하우스키핑·스케줄러가 전부 꺼진다(요청 밖엔 테넌트 컨텍스트가 없다 —
  //  boot/housekeeping.requestScopedTenancy). 그 일들을 **요청으로** 되살리는 자리가 여기다:
  //  CP 가 테넌트마다 주기적으로 이 엔드포인트를 두드리고, 요청 컨텍스트(테넌트 헤더) 안에서
  //  스케줄러 틱·시딩·정리가 그 테넌트 스코프로 돈다. itemsPool 파사드가 격리를 보장한다.
  //
  //  ⚠ 빨리 돌아온다 — 크론 잡 실행은 스케줄러 내부에서 fire-and-forget(중첩은 잡별 락이 막는다).
  //  ⚠ 자가호스팅(고정/단일 테넌트)에서는 부팅 경로가 이미 이 일들을 하므로 이 엔드포인트를 부를
  //   일이 없다 — 있어도 각 단계가 멱등이라 무해하다.
  //  #4193 T3 — 본문 { skip: ["automation"] } 이면 자동화 단계(크론 실행기·리브 2턴)를 빼고 정비만 돈다. CP 가 사람이
  //   N일 안 들어온 워크스페이스(자동화 휴면)에 이렇게 부른다. 분류·선택 규칙은 ops/housekeeping-tick.ts 머리말.
  //   응답의 skip 이 적용한 선택이다 — 그 필드가 없는 응답(옛 코어)은 전부 돈 것이다.
  app.post("/api/ops/personal/tick", ...mw("admin"), wrap(async (_req, res) => {
    const { personalTick } = await import("./terminal/personal-liv.js");
    void personalTick().catch(() => undefined);
    res.json({ ok: true });
  }));

  app.post("/api/ops/housekeeping/tick", ...mw("admin"), wrap(async (req, res) => {
    const skip = parseTickSkip(req.body);
    const out: Record<string, unknown> = {};
    const step = tickStepRunner(skip, out);
    await step("scheduler", async () => { await runSchedulerTickOnce(); return "ticked"; });
    await step("seed-default-content", () => seedDefaultContent());
    await step("call-log-prune", async () => {
      const cfg = await getRuntimeConfig();
      return { deleted: await pruneCallLog(cfg.call_log_policy?.retention_days ?? 0) };
    });
    await step("session-backfill", async () => { await backfillSessionStates(); return "ok"; });
    // #1631 — 리브 2턴(증류 지시). 자체호스팅은 background-sweeps 가 1분마다 돌리지만 그 스텝은
    //  요청별 테넌시에서 통째로 꺼진다(gate:'scheduler') — 되살리는 자리가 여기다. 이게 없으면
    //  매니지드 고객은 처음 설정 뒤 1턴(현황 보고)만 받고 **2턴이 영영 안 와서 레인이 안 세워진다.**
    //  ⚠ #4851 실측 — 매니지드의 구성원 표는 워크스페이스마다 갈려 있어(행 수준 격리) 이 틱은 **이 워크스페이스의 후보만** 본다.
    //   그래서 스윕은 등록부가 모르는 후보를 이 틱의 워크스페이스로 다룬다(second-turn.secondTurnTenant). 내부 가드가 동시 실행을 막는다.
    await step("liv-second-turn", async () => {
      const { sweepLivSecondTurn } = await import("./org/liv/second-turn-sweep.js");
      return await sweepLivSecondTurn();
    });
    // ★ 결과를 **그대로 돌려준다**(종전 "ok") — 이 틱을 부르는 쪽(매니지드 CP)이 "정책이 켜져 있나 ·
    //  몇 개를 왜 안 걷었나"를 볼 수 있어야 한다. 리퍼는 정책이 0 이면 로그 한 줄 없이 no-op 으로
    //  돌아가므로, "ok" 만 보내면 **한 번도 안 돈 것과 돌았지만 걷을 게 없던 것이 구분되지 않는다**
    //  (#2148 실측: 매니지드에서 이 리퍼가 도는지조차 아무도 몰랐다).
    // #4226 — 워크스페이스가 만든 앱의 데이터를 하루 한 번 떠 둔다(7일 보관). 멱등 — 20시간 안에 뜬 앱은 건너뛴다.
    //  자가호스팅은 부팅 정비 타이머(boot/housekeeping)가 같은 함수를 부른다.
    await step("app-data-snapshot", async () => {
      const { runDailyAppSnapshots } = await import("./apps/app-snapshot.js");
      return await runDailyAppSnapshots();
    });
    // #4778 — 앱을 지울 때 보관으로 옮긴 앱 폴더 중 보관 기간(앱 데이터와 같은 7일)이 지난 것을 지운다. 기록 표만 먼저 보고 지울 것이
    //  있을 때만 파일을 만진다 — 보관이 없는 워크스페이스는 파일 작업 헬퍼를 깨우지 않는다. 자가호스팅은 부팅 정비 타이머가 같은 함수를 부른다.
    await step("app-folder-archive", async () => {
      const { pruneAppFolderArchives } = await import("./apps/app-folder-archive.js");
      return await pruneAppFolderArchives();
    });
    // #4481 — 앱 판 묶음: 옛 판을 파일 목록 + 저장소로 옮기고 · 30일 지난 옛 코어 호환 사본을 비우고 · 안 쓰는 파일을 정리한다(6시간에 한 번).
    //  자가호스팅은 부팅 정비 타이머(boot/housekeeping)가 같은 함수를 부른다.
    await step("app-bundles", async () => {
      const { runAppBundleHousekeeping } = await import("./apps/app-bundle-migrate.js");
      return await runAppBundleHousekeeping();
    });
    // #4484 — 앱 서버: 자동 멈춤 감시(5분 호출 · 실행 시간 → 동시 실행 0) · 죽은 빌드 걷기 · 옛 빌드 zip 정리. 앱 서버가 꺼진 배포면 «disabled».
    await step("app-servers", async () => {
      const { runAppServerHousekeeping } = await import("./apps/app-server-watch.js");
      return await runAppServerHousekeeping();
    });
    await step("session-reaper", () => reapIdleSessions());
    // #4695 T5 — 하네스 종료 규칙(완료+안 봄 N분 · 질의+안 봄 M분). 주로는 요청에 얹은 정비(30초)와 마감 깨움이 돌리고, 이 틱(5분)은
    //  아무도 안 쓰는 테넌트의 받침이다. 셀프호스트(세션 컨테이너 없음)에선 그 함수가 곧바로 «꺼짐» 을 돌려준다.
    //  #4697 T7 — 이 틱의 판은 워크스페이스당 한 줄을 남긴다(7일 측정 — «왜 안 껐나» 분포. logStopRuleTick 머리말).
    await step("session-stop-rule", async () => {
      const rule = await import("./sessions/session-stop-rule.js");
      const r = await rule.sweepSessionStopRule();
      rule.logStopRuleTick(r);
      return r;
    });
    // #5043 — 원격 PC(멤버 노드) 하네스 종료 규칙. 주로는 요청에 얹은 정비(1분)와 마감 깨움이 돌리고, 이 틱(5분)은 받침이다.
    //  노드가 없는 워크스페이스는 곧바로 «no-nodes» 를 돌려준다(DB 무접촉). 판은 워크스페이스당 한 줄(컴퓨터별 건너뛴 이유 · 판정 분포)을 남긴다.
    await step("node-stop-rule", async () => {
      const rule = await import("./sessions/node-stop-rule.js");
      const r = await rule.sweepNodeStopRule();
      rule.logNodeStopRuleTick(r);
      return r;
    });
    // #2509 압박 회수 — **박스 전역**이라 이 틱과 스코프가 다르다. CP 는 이 엔드포인트를 **running 테넌트마다**
    //  부르므로(lvly-cloud control/src/tenanttick.ts), 그대로 두면 전역 판정이 테넌트 수만큼 돈다.
    //  그 함수가 시간으로 스스로 잠그니(PRESSURE_SWEEP_MIN_INTERVAL_MS) 몇 번을 불려도 간격당 한 번만 실제로 돈다 —
    //  결과의 `throttled` 가 "이번 호출은 남이 이미 돌렸다"를 말한다(안 돈 것과 구분돼야 한다).
    await step("session-pressure-reaper", () => reapPressureSessions());
    // #4783 — 사유 없이 사라진 판을 확답으로 확인해 «고장(lost)» 으로 적는다(세션 노드·컨테이너 고장). 매니지드만 돈다 —
    //  셀프호스트(세션 컨테이너 없음)에선 그 함수가 곧바로 «꺼짐» 을 돌려준다. 근거는 세션마다의 tmux 확답뿐이다(session-end-lost 머리말).
    await step("session-end-lost", async () => (await import("./sessions/session-end-lost.js")).sweepLostSessions());
    res.json({ ok: true, steps: out, skip: [...skip] });
  }));

  // ── 로컬 로그인/로그아웃/비번변경(P4). 로그인은 미인증 접근(cap 마운트보다 먼저). ──
  // 매니지드(요청별 테넌시) 배포 노브 — 미인증 방문을 컨트롤플레인으로 돌려보낸다(#1437).
  //  테넌트의 자체 로그인 화면은 셀프호스팅용이다: 매니지드에선 계정이 CP(app.lvly.io)에 있어
  //  그 화면이 막다른 길이 된다. 값이 없으면(셀프호스팅) null — 프론트 게이트가 종전대로 뜬다.
  //  인증 불요(공개 설정값 하나뿐) · DB 무접촉(테넌트 컨텍스트 무관).
  //  desktop_login(#6238) — 데스크톱 앱이 이 서버의 브라우저 로그인을 넘겨받을 수 있나(셀프호스팅만 · auth/desktop-login.ts).
  //   앱은 브라우저를 열기 **전에** 이 값을 본다 — 옛 서버면 탭에 404 만 남고 앱은 10분을 기다리게 된다.
  app.get("/api/ui/auth-config", (_req, res) => {
    res.json({ login_redirect_url: process.env.LIVELY_LOGIN_REDIRECT_URL || null, desktop_login: !process.env.LIVELY_LOGIN_REDIRECT_URL });
  });

  app.post("/api/ui/login", wrap(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await verifyLogin(String(body.email ?? ""), String(body.password ?? ""));
    if (!result.ok) {
      res.status(401).json({ error: "이메일 또는 비밀번호가 올바르지 않습니다" }); return;
    }
    const { sessionId, expiresAt } = await createSession(result.memberId,
      { ip: req.ip, userAgent: (req.headers["user-agent"] as string) ?? null });
    res.setHeader("Set-Cookie", sessionCookie(sessionId, expiresAt));
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, memberId: result.memberId, mustChange: result.mustChange });
  }));

  // ── 활성 제공자 목록 — 로그인 화면이 어떤 버튼을 그릴지 묻는다. 라벨 외엔 아무 설정도 나가지 않는다. ──
  //  ★ #1601 — 외부 IdP 로그인(SSO/OIDC) 구현은 Enterprise(src/ee/auth/)로 갔다. EE 미탑재면 여기 local 하나만
  //   담겨 돌아오고 로그인 화면에 SSO 버튼이 안 뜬다 — 거부가 아니라 **그게 정상 동작**이다(auth/providers.ts 참조).
  app.get("/api/ui/auth/providers", wrap(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ providers: await activeProviders() });
  }));

  // 외부 IdP 로그인(SSO) 라우트 — 인가 개시·콜백·계정 갈림길. 전부 **무인증**(세션을 얻기 전에 타는 문)이라
  //  코어의 scope 미들웨어를 태우지 않고 EE 가 직접 app 에 붙인다. 미탑재면 그 경로들이 아예 없다(404).
  ee().sso?.registerSsoRoutes(app);

  // ── 세션 SSO 브리지 교환(#1454 S1) — 컨트롤플레인이 발급한 1회용 코드(org_session_mint)를 웹 세션으로. ──
  //  **비인증**(로그인과 같은 성격 — 세션을 얻기 전에 탈 수 있는 유일한 문). code 자체가 비밀이다:
  //  TTL 60초·1회용·저장은 sha256 뿐(검증·소비·감사는 exchangeSessionCode 가 원자적으로 수행).
  //  브라우저 리다이렉트 흐름이라 JSON 이 아니라 302 로 답한다 — 성공은 /ui/(또는 `?to=#/…` 해시 착지 — #1771,
  //  CLI/데스크톱 디바이스 승인 `#/activate?code=…` 회귀), 실패는 게이트(로그인 화면)로.
  //  셀프호스트 무해: 발급 창구(admin 전용)를 안 쓰면 코드가 존재하지 않아 이 라우트는 항상 실패 리다이렉트다.
  app.get("/api/ui/session/exchange", wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const r = await exchangeSessionCode(String(req.query?.code ?? ""), { ip: req.ip });
    if (!r) { res.redirect(302, "/ui/#/login?error=exchange"); return; }
    const { sessionId, expiresAt } = await createSession(r.memberId,
      { ip: req.ip, userAgent: (req.headers["user-agent"] as string) ?? null });
    res.setHeader("Set-Cookie", sessionCookie(sessionId, expiresAt));
    res.redirect(302, exchangeLandingPath(req.query?.to));
  }));

  // ── 데스크톱 앱의 사람 로그인 넘겨받기(#6238) — 셀프호스팅 전용(매니지드는 계정 서버의 [Lively 앱 열기]). **비인증**(세션을 얻기 전의 문).
  //  언제나 브라우저의 [계속] 한 번을 거친다 — 이 컴퓨터의 다른 프로그램(AI 포함)이 연 탭도 앱이 연 탭과 똑같이 보이기 때문이다(auth/desktop-login.ts 머리말).
  registerDesktopLoginRoutes(app);

  // ── 앱 주소 앞단의 기계 엔드포인트(#4480 v2-1) — /api/app-front/{redeem,me,page}. **사람 로그인을 타지 않는다**:
  //  앱 주소(<앱>-<워크스페이스>.lvly.app)의 앞단(CP 라우터)만 부르고, 그 문은 `x-lvly-app-front` 서명이다(테넌트 헤더만으론 부족 —
  //  그 헤더는 인터넷의 모든 요청에 붙는다). 매니지드가 아니거나 LIVELY_APP_DOMAIN 이 없으면 404(자가호스팅 무회귀). 본문은 apps/app-front-routes.ts.
  registerAppFrontRoutes(app);
  // ── 앱 백그라운드 작업의 콜백(#4486 v2-7) — /api/app-jobs/:id/{claim,tick,result}. 함수 안 검사 층이 부른다(사람 로그인이 아니라
  //  그 함수의 앱 서버 토큰 + 작업 비밀). #5053 AI 도구 동기 부르기의 시작 확인 /api/app-calls/:id/claim 도 같은 자격. 본문은 apps/app-jobs-routes.ts.
  registerAppJobRoutes(app, verifier);

  // IdP 로 로그인한 세션이면 redirect(IdP 로그아웃 문)를 함께 준다 — 브라우저가 그리로 가야 IdP 세션까지 끝난다.
  //  그 외 로그인은 종전 응답 {ok:true} 그대로다(auth/logout-redirect.ts).
  app.post("/api/ui/logout", wrap(async (req, res) => {
    const sid = parseSessionCookie(req.headers.cookie);
    const ended = sid ? await revokeSession(sid) : null;
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.setHeader("Cache-Control", "no-store");
    const redirect = await ssoLogoutRedirect(ended, () => gatewayUrlForRequest(req), ee().sso);
    res.json(redirect ? { ok: true, redirect } : { ok: true });
  }));

  // 본인 비번 변경 — 세션/토큰 인증 필요. 현재 비번 확인 후 교체(8자+).
  app.post("/api/ui/password", ...mw(null), wrap(async (req, res) => {
    const user = userOf(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const nextPw = String(body.next ?? "");
    if (nextPw.length < 8) { res.status(400).json({ error: "새 비밀번호는 8자 이상이어야 합니다" }); return; }
    const ok = await verifyOwnPassword(user.userId, String(body.current ?? ""));
    if (!ok) { res.status(401).json({ error: "현재 비밀번호가 올바르지 않습니다" }); return; }
    await setMemberPassword(user.userId, nextPw, { mustChange: false, actor: user.userId });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  }));

  // ── 내 로그인 수단(#1520 A) — '지금 무엇으로 들어올 수 있는가' + 회사 계정 연결 해제. ──
  //  연결 '시작'은 여기가 아니라 /api/ui/auth/oidc/start?link=1 이다(IdP 왕복이 필요하므로 302 흐름).
  app.get("/api/ui/me/logins", ...mw(null), wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = userOf(req);
    const providers = await activeProviders();
    // ★ #1601 — linked/email 은 EE(SSO) 소관, hasPassword 는 코어(local-accounts) 소관이다.
    //  EE 미탑재면 '안 붙었다'가 사실이므로 그대로 답한다(거부하지 않는다) — 화면은 비밀번호 수단을 계속 보여준다.
    const link = (await ee().sso?.ssoLinkStatus(user.userId)) ?? { linked: false, email: null };
    res.json({
      ...link,
      hasPassword: await hasCredential(user.userId),
      oidcAvailable: providers.some((p) => p.kind === "oidc" && p.enabled),
      oidcLabel: providers.find((p) => p.kind === "oidc")?.label ?? null,
    });
  }));

  // 해제 — 로컬 비밀번호가 없으면 거절한다(해제하는 순간 로그인 수단이 0이 되어 자기 계정에서 잠긴다).
  app.post("/api/ui/me/oidc/unlink", ...mw(null), wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const sso = ee().sso;
    // EE 미탑재면 애초에 붙일 수 있는 IdP 가 없다 — 해제할 것도 없으므로 404(정책 거부가 아니라 부재).
    if (!sso) { res.status(404).json({ error: "회사 계정 로그인이 이 배포에 설정되어 있지 않습니다" }); return; }
    const r = await sso.ssoUnlink(userOf(req).userId);
    if (!r.ok) {
      res.status(r.reason === "would_lock_out" ? 409 : 404).json({
        error: r.reason === "would_lock_out"
          ? "비밀번호를 먼저 설정하세요 — 지금 해제하면 로그인할 수단이 없어집니다"
          : "구성원을 찾을 수 없습니다",
      });
      return;
    }
    res.json({ ok: true });
  }));

  // ── #551 노션 자산(이미지/파일) 서빙 — 커넥터가 다운로드한 만료-URL 파일의 영구 사본. ──
  //  본문 데이터라 인증 필수(public 정적 서빙은 비인증이므로 그쪽에 두지 않는다). <img> 는 same-origin
  //  세션 쿠키가 실려 통과. 파일명은 커넥터 해시(경로문자 없음)지만 화이트리스트+정규화로 이중 방어.
  //  보안(#551 리뷰): 확장자는 노션 파일명에서 오는 공격자 제어 값 — 콘텐츠 스니핑 저장형 XSS 를 막기 위해
  //  ① X-Content-Type-Options: nosniff 상시 ② inline 은 미디어 화이트리스트만(svg/html 포함 그 외 전부
  //  octet-stream + attachment 강제 다운로드) ③ 타입은 확장자 맵으로 명시(sendFile 추론 비의존).
  //  경로는 관리탭(org_connector.asset_dir) 우선 — 커넥터 저장 경로와 서빙 경로의 분열 방지.
  const ASSET_INLINE_TYPES: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
    avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
    mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
    mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
    pdf: "application/pdf",
  };
  //  #5012 — 리니어 첨부(data/linear-assets)도 같은 규칙으로 내보낸다. 폴더를 정하는 법만 다르다.
  const serveAsset = (assetDirOf: () => Promise<string>) => wrap(async (req, res) => {
    const file = String(req.params.file ?? "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(file) || file.includes("..")) {
      res.status(400).json({ error: "잘못된 첨부 파일 이름" }); return;
    }
    const assetDir = await assetDirOf();
    const full = path.resolve(assetDir, file);
    if (full !== path.join(assetDir, file)) { res.status(400).json({ error: "잘못된 경로" }); return; }
    const fsMod = await import("node:fs");
    if (!fsMod.existsSync(full)) {
      // #5012 — 크기 상한으로 일부러 안 받은 첨부면 이유와 원본 위치를 글로 답한다(본문은 이미 이 주소를 가리킨다).
      const { readSkipMarker, skipNotice } = await import("./connectors/asset-limits.js");
      const skipped = readSkipMarker(assetDir, file);
      if (skipped) {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).type("text/plain; charset=utf-8").send(skipNotice(skipped));
        return;
      }
      res.status(404).json({ error: "첨부 파일 없음" }); return;
    }
    const ext = (file.match(/\.([A-Za-z0-9]{1,8})$/)?.[1] ?? "").toLowerCase();
    const inlineType = ASSET_INLINE_TYPES[ext];
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=86400"); // 파일명이 내용 좌표(해시)라 하루 캐시 무해
    res.setHeader("Content-Type", inlineType ?? "application/octet-stream");
    res.setHeader("Content-Disposition", inlineType ? "inline" : `attachment; filename="${file}"`);
    fsMod.createReadStream(full).on("error", () => { if (!res.headersSent) res.status(404).json({ error: "첨부 파일 없음" }); }).pipe(res);
  });
  app.get("/api/ui/notion-assets/:file", ...mw(null), serveAsset(async () => {
    // 커넥터와 같은 해소 순서: org_connector(관리탭) → env → 기본. config 계층 캐시라 요청당 DB 부하 0.
    let dir = process.env.NOTION_ASSET_DIR || "";
    try {
      const { resolveConnectorConfig } = await import("./connectors/config.js");
      dir = (await resolveConnectorConfig("notion")).asset_dir || dir;
    } catch { /* config 계층 실패 → env/기본 폴백 */ }
    return dir || stateDir("notion-assets");
  }));
  app.get("/api/ui/linear-assets/:file", ...mw(null), serveAsset(async () => stateDir("linear-assets")));

  registerCapabilityHttp(app, verifier);

  // ── lively CLI 부트스트랩 (#864) — **비인증**. 코드일 뿐 비밀이 없다(/ui 정적 자산과 같은 성격). ──
  //  웹이 건네는 유일한 복붙 한 줄이 여기로 온다:   curl -fsSL <게이트웨이>/cli | sh
  //  종전 설치 한 줄은 **장기 토큰을 명령줄에 박아** ~/.zsh_history 에 영구히 남겼다. 이제 그 줄엔 토큰이 없고,
  //  토큰은 CLI 의 `lively login` 이 /dev/tty 가림 입력으로 받는다(화면·히스토리·클립보드 어디에도 안 남음).
  //  ⚠ 인증을 걸면 안 된다 — 부트스트랩은 **토큰을 얻기 전에** 실행되는 유일한 지점이다(닭-달걀).
  const kitCliDir = fileURLToPath(new URL("../kit/cli", import.meta.url));
  // 게이트웨이 자기 주소(스크립트에 굽는 값) — 확정 규칙(org 프로필 > PUBLIC_URL > 요청 헤더)과 형태 검증은
  //  gateway-url.ts 가 단일 소스로 소유한다(whoami·미리보기 주소도 같은 값을 쓴다). 여기선 부트스트랩의
  //  '없으면 실패' 정책만 얹는다 — 셸 스크립트에 빈 주소를 구워 보내면 안 되니 500 으로 세운다.
  const selfUrl = async (req: express.Request): Promise<string> => {
    const url = await gatewayUrlForRequest(req);
    if (!url) throw new HttpError(500, "라이블리 서버 주소를 확인할 수 없습니다. [전체 설정]의 [일반]에서 게이트웨이 주소를 입력해 주세요.");
    return url;
  };
  // 본문 변환(**선행 BOM 제거** + 게이트웨이 주소 굽기)은 bootstrap-asset.ts 가 소유한다 — 사연·불변식은 거기 주석.
  //  요지: 이 둘은 파일이 아니라 **문자열**로 인터프리터에 들어가서(`| iex` · `| sh`) BOM 이 파서까지 간다(#1087).
  const serveBootstrap = (file: string): express.RequestHandler => wrap(async (req, res) => {
    const src = readFileSync(path.join(kitCliDir, file), "utf8");
    res.setHeader("Cache-Control", "no-store"); // 게이트웨이 주소가 바뀔 수 있다 — 부트스트랩은 항상 최신
    res.type("text/plain; charset=utf-8").send(bootstrapBody(src, await selfUrl(req)));
  });
  app.get("/cli", serveBootstrap("bootstrap.sh"));
  app.get("/cli.ps1", serveBootstrap("bootstrap.ps1"));
  // CLI 본체 — 부트스트랩이 받아 ~/.lively/lib/lively.mjs 로 앉힌다. 설치 후엔 이 **같은 파일**이 /install 번들에도
  //  들어 있고(kit_version 지문에 포함) 자동 업데이트(#858)가 함께 갱신한다 = 한 파일, 두 개의 문.
  app.get("/cli/lively.mjs", wrap(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.type("text/plain; charset=utf-8").send(readFileSync(path.join(kitCliDir, "lively.mjs"), "utf8"));
  }));

  // ── 디바이스 코드 로그인 (#880) — start/poll 은 **무인증**(pre-token, /cli 와 같은 성격). ──
  //  세션 라우트(lookup/approve/deny)는 capabilities 에서 sessionOrBearer 뒤에 마운트된다.
  //  토큰 응답이므로 no-store. verification_uri 는 selfUrl(호스트-only 검증) 재사용.
  app.post("/cli/device/start", wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const out = await startDeviceAuth(String(body.code_challenge ?? ""), body.label, await selfUrl(req));
    res.json(out);
  }));
  app.post("/cli/device/poll", wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const r = await pollDeviceAuth(String(body.device_code ?? ""), String(body.code_verifier ?? ""));
    if (r.ok) { res.json({ token: r.token, scopes: r.scopes }); return; }
    // RFC 8628 계열 상태코드로 매핑 — CLI 가 이걸로 분기(pending/slow_down 계속, denied/expired/invalid 종료).
    const status = r.error === "authorization_pending" ? 202
      : r.error === "slow_down" ? 429
      : r.error === "access_denied" ? 403
      : r.error === "invalid_verifier" ? 401
      : 410; // expired_token
    res.status(status).json({ error: r.error, ...(r.interval ? { interval: r.interval } : {}) });
  }));

  // ── 웹훅 수신(#1419 T2) — 외부가 밀어넣는 인입구. **무인증**이라 자체 3중 가드를 갖는다(그 파일 헤더 참조).
  //  cap 마운트 밖에 두는 이유: capabilities 는 전부 sessionOrBearer 뒤에 붙는데, 깃허브·사내 시스템은
  //  우리 토큰을 갖고 있지 않다. 인증 대신 수집기 id + HMAC 서명 + 본문 상한으로 막는다.
  registerWebhookRoutes(app);

  // ── 알림 실시간 스트림(#1842) — 앱이 물고 있으면 세션이 끝나는 그 순간 배너가 뜬다(SSE). ──
  //  capability(JSON 응답 전제) 로는 못 만드는 표면이라 라우트로 직접 연다. 인증은 다른 표면과 같은 미들웨어.
  //  #4054 — 받는 자리는 «워크스페이스 + 사람»(notify-scope.ts). 다른 워크스페이스는 `?all=1`(데스크톱 앱)일 때만.
  registerNotifyRoutes(app, mw("memory", { perm: "content", level: "read" }), (req) => userOf(req)?.userId || "",
    (req, me, all) => resolveNotifyRoutes(userOf(req), me, all));

  // ── AI 와 사람이 같이 쓰는 브라우저(#4993) — 데스크톱 앱 화면이 명령을 받는 스트림(SSE) + 답·상태 자리. ──
  //  AI 쪽 표면은 capability(browser_*), 이건 화면 쪽 배관이다(src/browser/routes.ts 머리말).
  registerBrowserRoutes(app, mw("memory", { perm: "session", level: "write" }), (req) => userOf(req));   // #4993 — 툴과 같은 문(memory · 알림 스트림과 같다)
  mountAppRoutes(app, appServers, { auth: (scope) => mw(scope), user: userOf });   // 기본 앱의 서버 코드(#6759)

  // ── 정적 프론트 — dist/web.js 기준 레포루트/public. 해시 라우팅이라 서버 폴백 불필요. ──
  const publicDir = fileURLToPath(new URL("../public", import.meta.url));
  // #1017 — 콘텐츠 해시 불변 캐싱: mtime·재검증 의존을 폐기한다.
  //  이전(#762/#766/#890)은 index.html→main.js·styles.css 두 자산에만 mtime 버전(?v=)을 박고, 나머지는 no-cache
  //  재검증에 맡겼다. 문제: main.js 가 정적 import 하는 20개 모듈(core.js·projects.js·admin.js …)은 **버전 없는
  //  고정 URL** 이라 전적으로 "브라우저가 no-cache 재검증을 성실히 수행하는가"에 의존했고, 이게 일반 새로고침에선
  //  신뢰할 수 없어(모듈 memory-cache·bfcache) '강제 새로고침해야 반영'이 반복됐다. weak ETag(size+mtime)도
  //  배포가 mtime 을 보존하는 경로(리눅스 고객 박스)에선 내용이 바뀌어도 304 로 옛 코드를 고정시킬 수 있었다.
  //  해법: ① 모든 로컬 자산의 **콘텐츠 해시**로 빌드버전 1개를 만든다(내용 기반 → mtime·배포방식·프록시 무관).
  //   ② HTML 의 로컬 자산 참조 + JS 모듈의 import 그래프 전체에 ?v=<버전> 을 서빙 시점에 주입한다.
  //   ③ ?v= 가 붙은 요청은 immutable 로 서빙 → 내용이 바뀐 자산은 새 URL 이라 무조건 새로 받고(F5 로 충분,
  //   강제 새로고침 불요), 안 바뀐 자산은 재검증 왕복 0(오히려 더 빠름). index.html 은 no-store 라 항상 최신 버전을 참조.
  // 자산 목록 규칙과 해시 계산은 **web-assets.ts 가 정본**이다(#2643). 굽기(scripts/stamp-assets.mjs)가
  //  같은 것을 불러 이미지에 이 값을 남기고, 매니지드 롤이 「사람이 받는 자산에 이번 판이 닿았나」를
  //  그걸로 잰다 — 계산이 두 벌이면 규칙이 갈리는 날 롤이 거짓 드리프트를 낸다(그 자리 머리말 참조).
  // 여기 남은 것은 **서빙 최적화**뿐이다: 재계산 트리거만 지문(size+mtime, 1s TTL)으로 판단한다 —
  //  dev 박스는 build:web 후 재시작 없이 즉시 반영되고(지문 변화 감지), 고객 박스는 배포=재시작이라 재계산이 보장된다.
  //  ⚠ 지문이 틀려도(mtime 보존 배포) 값 자체는 콘텐츠 해시라 재시작 한 번이면 정확해진다 — mtime 은 최적화일 뿐 정답성 근거 아님.
  const VER_TTL_MS = 1000;
  let verVal = "", verFp = "", verAt = 0;
  const assetVersion = (): string => {
    const now = Date.now();
    if (verVal && now - verAt < VER_TTL_MS) return verVal;
    verAt = now;
    const files = listLocalAssets(publicDir);
    const fp = assetFingerprint(publicDir, files);
    if (verVal && fp === verFp) return verVal;
    verFp = fp; verVal = computeAssetVersion(publicDir, files);
    return verVal;
  };
  // 상대 자산 참조에 버전 주입.
  //  JS: 정적 import/re-export(`… from './x.js'`)·동적 import(`import('./x.js')`) 의 상대 스펙파이어. CDN(https://)·bare 는 제외(`./` 필수).
  //  HTML: <script src>·<link href> 의 상대 로컬 자산. 삽입은 문자열 리터럴 내부라 문법을 깨지 않는다(최악의 오탐도 무해한 쿼리 추가).
  //  ⚠ `../` 도 받는다(#1841). 종전엔 `./` 로 시작하는 것만 잡아서, web/v2/* 가 부모 폴더를 부르는
  //   `from '../core.js'` 류가 통째로 스탬프를 못 받았다 — 그 모듈들은 버전이 안 붙어 캐시 정책 밖으로 샜고,
  //   같은 파일이 `?v=` 있는 판과 없는 판 **두 벌로 로드**돼 모듈 인스턴스가 갈렸다(실측: gen-watch 가
  //   두 번 로드돼 v2 쪽 인스턴스는 자기 세대를 못 읽었다).
  const JS_IMPORT_RE = /((?:\bfrom|\bimport)\s*|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+?\.(?:js|mjs|css))(['"])/g;
  const HTML_ASSET_RE = /(\s(?:src|href)\s*=\s*)(['"])(\.{1,2}\/[^'"]+?\.(?:js|mjs|css))(['"])/g;
  const stampJs = (src: string, v: string): string => src.replace(JS_IMPORT_RE, (_m, pre, q1, spec, q2) => `${pre}${q1}${spec}?v=${v}${q2}`);
  const stampHtml = (src: string, v: string): string => src.replace(HTML_ASSET_RE, (_m, pre, q1, spec, q2) => `${pre}${q1}${spec}?v=${v}${q2}`);
  // 모듈 rewrite 결과 캐시(버전·mtime 키) — 큰 번들(projects.js 700KB+)의 매요청 정규식 치환 회피. immutable 이라 재요청도 드묾.
  const modCache = new Map<string, { v: string; mtime: number; body: string }>();
  const moduleBody = (full: string, v: string): string => {
    const mtime = Math.floor(statSync(full).mtimeMs);
    const c = modCache.get(full);
    if (c && c.v === v && c.mtime === mtime) return c.body;
    const body = stampJs(readFileSync(full, "utf8"), v);
    modCache.set(full, { v, mtime, body });
    return body;
  };
  // 경로 이탈(../) 차단 — 정규화 후 publicDir 하위만 허용.
  const safeAsset = (rel: string): string | null => {
    const full = path.resolve(publicDir, rel);
    return (full === publicDir || full.startsWith(publicDir + path.sep)) ? full : null;
  };
  const sendHtml = (full: string, res: express.Response): void => {
    res.setHeader("Cache-Control", "no-store"); // HTML 진입점은 항상 최신 — 버전 스탬프가 언제나 최신이도록
    res.type("html").send(stampHtml(readFileSync(full, "utf8"), assetVersion()));
  };
  //  결과 한 장(relayAlone) — 그리는 코드까지 문서 하나에 넣어 보낸다(더 받을 것은 그림 하나다). 빌드가 덜 된 자리면 false — 전체 화면이 같은 것을 그린다.
  const sendRelay = (res: express.Response): boolean => {
    try {
      const page = readFileSync(path.join(publicDir, RELAY_PAGE), "utf8"), code = readFileSync(path.join(publicDir, "app/lib/relay-return.js"), "utf8");
      if (!page.includes(RELAY_CODE_MARK) || /<\/script|^\s*import\b/im.test(code)) return false;
      res.setHeader("Cache-Control", "no-store");
      res.type("html").send(page.replace(RELAY_CODE_MARK, () => code)); return true;
    } catch { return false; }
  };
  const serveStatic: express.RequestHandler = (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") { next(); return; }
    let rel = decodeURIComponent(req.path).replace(/^\/+/, "");
    if (rel === "" && relayAlone(req.query, req.headers.cookie) && sendRelay(res)) return;
    if (rel === "") rel = entryPage(req.query.share, (p) => existsSync(path.join(publicDir, p))); // /ui · /ui/ → index.html(공유 창은 제 묶음)
    const full = safeAsset(rel);
    if (!full) { res.status(400).end(); return; }
    let st: ReturnType<typeof statSync>;
    try { st = statSync(full); } catch { next(); return; } // 없으면 다음(해시라우팅이라 SPA 폴백 불요)
    if (!st.isFile()) { next(); return; }
    // 캐시 정책은 assetCacheControl 참조(#1760) — 지금 세대와 일치하는 ?v= 만 immutable 로 굳힌다.
    const cacheHdr = assetCacheControl(typeof req.query.v === "string" ? req.query.v : "", assetVersion());
    if (/\.(?:js|mjs)$/.test(full)) {
      res.setHeader("Cache-Control", cacheHdr);
      res.type("application/javascript; charset=utf-8").send(moduleBody(full, assetVersion())); return;
    }
    if (/\.html?$/.test(full)) { sendHtml(full, res); return; }
    res.setHeader("Cache-Control", cacheHdr);
    res.sendFile(full, { cacheControl: false }); return; // cacheControl:false — express 가 우리 헤더를 덮어쓰지 않도록
  };
  // 세대 알림(#1841) — 지금 서빙 중인 자산 세대를 한 줄로 알려준다. 화면이 자기 세대와 비교해
  //  낡았으면 스스로 다시 싣는다(web/gen-watch.ts). 인증 불요(정적 자산과 같은 급), 캐시 금지.
  //  ⚠ 이게 필요한 이유: 데스크톱 앱 창은 닫아도 죽지 않고(hide) 다시 열 때 loadURL 을 건너뛴다.
  //   그래서 게이트웨이가 갱신돼도 앱은 처음 뜬 판을 영영 들고 있었다(실측 2026-08-21: 앱 세대
  //   7964959ed50d vs 서버 882a0a3d262e — 원준이 "반영 안 된 것 같다"를 세 번 말한 진짜 원인).
  //  ⚠ reload 는 **정책**이지 지시가 아니다(#2126) — 화면은 이 값과 자기 상태(사람이 입력 중인가)를
  //   함께 보고 정한다. 필드가 늘어도 구 화면·구 데스크톱 앱은 v 만 읽으므로 무해하다.
  app.get("/ui/__gen", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ v: assetVersion(), reload: assetReloadPolicy(process.env.LIVELY_ASSET_AUTO_RELOAD) });
  });
  app.use("/ui", serveStatic);
  app.get("/", (_req, res) => res.redirect("/ui/"));
}
