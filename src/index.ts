// ★★ 첫 import 고정(#1750 S1) — 셀프호스트 다중 워크스페이스 활성화 상태파일을 읽어 DB 접속을 앱 role 로
//  재배선한다. db/client.ts 가 모듈 로드 시점에 env 를 읽어 풀을 만들므로 **그 어떤 import 보다 먼저**여야
//  한다(ESM 은 import 순서대로 실행). 상태파일이 없으면 아무것도 하지 않는다(단일 워크스페이스 종전 그대로).
import "./boot/tenancy-env.js";
//  (#4970) 셀프호스트 — 세션·화면 안 로그인·설치 확인이 그 사용자 몫 프로그램 폴더(~/.local/bin 의 claude 등)를 찾게 PATH 를 잇는다.
//   tmux 서버가 이 프로세스의 PATH 를 물려받으므로 무엇이든 띄우기 전이어야 한다(boot/user-bin-path.ts 머리말).
import "./boot/user-bin-path.js";
import { createServer } from "node:http";
import express from "express";
import compression from "compression";
import { compressionFilter } from "./http/compress.js";
import { applyServerTimeouts } from "./boot/http-server-timeouts.js";
import { listenMany } from "./boot/listen.js";
import { BearerVerifier } from "./auth/bearer.js";
import { registerLlmProxyRoutes } from "./ai-runs/routes.js";
import { bearerWithResourceMetadata } from "./auth/http-auth.js";
import { oauthAuthorizationServer, clientSecretGate } from "./org/auth/oauth-router.js";
import { registerOAuthConsent } from "./org/auth/oauth-consent.js";
import { itemsPool } from "./db/client.js";
import { startGatewayMonitor } from "./ops/gateway-monitor.js";
import { takePaneStats } from "./terminal/phase.js";
import { cronConcurrencySnapshot } from "./scheduler/engine.js";
import { buildToolCandidates, registry } from "./capabilities/index.js";
import { mountAppBodies } from "./apps/builtin-routes.js";
import { joinAppTools } from "./apps/builtin-tools.js";
import { installTenantBinding } from "./db/tenant-binding-boot.js";
import { tenantContextMiddleware } from "./org/tenant-middleware.js";
import { outboxRequestSweepMiddleware } from "./sessions/outbox-request-sweep.js";
import { lookupWorkspace, workspaceForSession } from "./org/tenancy/registry.js";
import { setToolCandidates } from "./mcp/mcp-surface.js";
import { finishConsent, abandonConsent, describeMicrosoftConsentError, MICROSOFT_ADMIN_STATE } from "./org/credentials/oauth-broker.js";
import { withBrowserConsent } from "./auth/browser-consent.js";
import { HttpError } from "./http-error.js";
import { parseInstallCallback } from "./org/credentials/github-app.js";
import { buildInstallBundle } from "./org/delivery/publish.js";
import { domainmapWebhookRouter } from "./domainmap/webhook.js";
import { agentPhoto, photoRoute } from "./messenger/slack/profile.js";
import { bridgeWebhookRouter } from "./org/bridge/webhook/route.js";
import { fileUrlRouter } from "./files/signed-routes.js";   // #4673 서명 주소 받는 곳
import { appFrontServerRouter } from "./apps/app-front-routes.js";   // #4485 앱 서버 쓰기 요청(본문 날것)
import { liveSignedRouteDeps } from "./files/files-live.js";
import { registerWebUi } from "./web.js";
import { killAttachedPtys } from "./terminal/terminal-pty.js";
import { registerProjectV6Routes } from "./project/project-routes.js";
import { registerSessionLogRoutes } from "./sessions/session-log-routes.js";
import { registerNasDownloadRoute, registerNasUploadRoute } from "./net/nas/nas-download-route.js";
import { registerTransferRoutes } from "./transfer/routes.js";
import { ee } from "./enterprise/registry.js"; // #1601 감사 CSV 내보내기는 Enterprise — 미탑재면 그 라우트가 없다
import { registerPreviewRoutes } from "./preview/routes.js";
import { getProject as v6GetProject, setProjectFolder as v6SetProjectFolder } from "./v6/project-store.js";
import { isProjectMember as v6IsProjectMember } from "./v6/project-session-store.js";   // #1313 R21 — 멤버십 게이트는 세션 바인딩 모듈
import { listProjectActivities } from "./v6/project-activity-store.js";
import { createProjectFolder } from "./project/project-fs.js";
import { stateRoot } from "./ops/state-dir.js";
import { roots } from "./terminal/terminal-sessions.js";
import { readyReport, gateBySchema } from "./ops/health.js";
import { readStageSync } from "./ops/stage-sync-status.js";   // #2116 — dev 동기가 막혔는지 밖에서 보이게
import { buildInfo } from "./build-info.js";
import { effectiveStoragePolicy, diskThresholds } from "./org/policies/storage-policy.js";
import { registerMcpTransport } from "./boot/mcp-transport.js";
import { registerServerExecutor } from "./apps/app-mcp-server-executor.js";   // #5053 앱 선언 MCP 도구의 server 실행기
import { runBootHousekeeping, loadStoragePolicy } from "./boot/housekeeping.js";
import { ensureInviteOnlyColumn } from "./v6/project-invite-column.js";   // #5598 롤 창 — 새 칸이 아직 없는 DB
import { schemaBootPhase, schemaBootChangedAt, schedulerBootPhase } from "./boot/boot-state.js";   // #2578 — /readyz 의 schema 신호
import { loadEnterprise } from "./enterprise/load.js";
import { logger } from "./log.js";
import { shutdownGatewayWorkers } from "./apps/worker-service.js";
import { stopMessenger } from "./messenger/index.js";
import { shutdownAttachWorkers } from "./terminal/attach-worker-host.js"; // #2228 C안 — attach 워커 일괄 회수
import { freezeExecTopology } from "./exec-topology.js";   // #2599 T2 — 실행 토폴로지를 부팅 때 한 번 확정
import { hostCredentialPresent } from "./browser/routes.js";   // #5470 — 브라우저 답 앞단과 routes.ts 가 같은 판정을 쓴다
import { registerTransferFiles } from "./agent-runtime/transfer-files-routes.js";   // #6704

// ★ 실행 토폴로지 확정(#2599 T2) — 「이 세션이 어디서 도나」를 여기서 **한 번** 정하고, 그 뒤 어느 코드도
//  env 를 직접 읽지 않는다. ⚠ 자리는 여기여야 한다: 위 `boot/tenancy-env.js` 가 부팅 중에
//  LIVELY_TENANCY_MODE 를 **쓰는데**, ESM 은 import 를 전부 실행한 뒤 본문을 돌리므로 이 줄은 그 뒤다.
//  (모듈 로드 중 토폴로지를 묻는 자리들 — 예: terminal-isolation 의 BOX_SPAWN — 도 tenancy-env 뒤라
//   같은 값을 본다. 이 확정은 그 값을 프로세스 수명 동안 못 박는 일이다.)
freezeExecTopology();

const PORT = Number(process.env.PORT ?? 8080);
// 바인드 주소(#250) — 기본은 종전과 동일한 전 인터페이스(회귀 없음). SG 같은 방화벽 계층이 없는 호스트
//  (사무실 macOS launchd 등)는 BIND_HOST=127.0.0.1 로 좁히고 노출은 tailscale serve 등 앞단에 맡긴다.
const BIND_HOST = process.env.BIND_HOST || "0.0.0.0";

// ── 프로세스 안전망(최대한 안 죽게) — launchd KeepAlive 와 함께 2중 방어. ──
//  unhandledRejection: 미처리 promise 거부로 프로세스가 통째로 죽지 않게 — 로그만 남기고 계속(요청 1건 실패 ≠ 전체 다운).
//  uncaughtException: 상태가 오염됐을 수 있으니 로그 후 종료 → launchd 가 즉시 새 프로세스로 재기동(깨끗한 상태).
process.on("unhandledRejection", (reason) => logger.error({ reason }, "unhandledRejection — 무시하고 계속"));
process.on("uncaughtException", (err) => {
  logger.error({ err }, "uncaughtException — 종료 후 재기동");
  try { killAttachedPtys(); } catch { /* noop */ }
  void Promise.allSettled([shutdownGatewayWorkers(), shutdownAttachWorkers()]).finally(() => process.exit(1));
  setTimeout(() => process.exit(1), 1_500).unref();
});
// 정상 종료(재배포 SIGTERM·Ctrl+C SIGINT) 시 attach node-pty 를 전부 kill 하고 나간다(#687). 안 하면 자식이 init 로
//  재부모화돼 PTY 를 영구 점유(고아). 재시작이 잦은 게이트웨이라 이게 없으면 매 배포가 PTY 를 흘린다.
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => {
    logger.info({ sig }, "shutdown — attach PTY·앱 worker 정리 후 종료");
    try { killAttachedPtys(); } catch { /* noop */ }
    void Promise.allSettled([shutdownGatewayWorkers(), shutdownAttachWorkers(),
      stopMessenger(),   // 메신저 대화(#6668) — 답을 보이던 걸음을 마치고 자리를 놓는다. 쥔 채 꺼지면 다음 게이트웨이가 그 답을 1분 넘게 잇지 못한다.
      import("./agent-runtime/live.js").then((m) => m.stopAgentRuntime()),   // 대화 실행(#6667) — 하던 띄우기 · 보내기를 마치고 차지를 놓는다
    ]).finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 1_500).unref();
  });
}

// Enterprise(src/ee) 적재 — **툴 표면을 굳히기 전에** 끝나야 한다(EE capability 가 registry 에 합류할 기회).
//  ee 가 없으면(무료 배포판) 조용히 false 로 지나가고 코어 기능만 뜬다.
await loadEnterprise();
// 기본 앱의 서버 코드(#6759) — 도구가 표면에 합류해야 하므로 같은 자리다. 지은 파일이 없거나 이름이 겹치면 여기서 멈춘다.
const appServers = await joinAppTools();

// 부팅 시 MCP 툴 후보 주입 — registry(정적) + db 직접등록. 웹 도구탭(org_tools)·검증(org_tool_upsert)·http_proxy 섀도잉 차단이 참조.
setToolCandidates(buildToolCandidates());

// 테넌트 바인딩(#1437) — **DB 를 처음 쓰기 전에** 꽂아야 한다. 미설정이면 no-op 이고(자가호스팅 기본),
//  값이 이상하면 여기서 던져 기동을 막는다(조용히 안 켜지면 그게 곧 유출이다).
console.log(`[boot] ${installTenantBinding()}`);

// #2165 — 게이트웨이 전용 능력 등록. 노드 에이전트 번들에서 DB·자격 코드를 떼어내기 위해 방향을 뒤집었다:
//  노드가 도달하는 모듈(terminal/sessions·project/project-provision)이 이 구현들을 **정적으로 import 하지 않고**,
//  게이트웨이인 여기가 부팅 때 꽂는다. 노드에선 아무도 등록하지 않으므로 그쪽은 종전대로 '없음' 분기를 탄다.
//  ⚠ 여기서 빠뜨리면 git 자격이 조용히 죽는다(사설 레포 clone·세션 자격 주입). 그래서
//   scripts/gateway-capabilities-wired.test.mjs 가 선언된 능력이 전부 등록되는지 소스로 못박는다.
{
  const { registerGatewayCapabilities, stageSessionCarry } = await import("./sessions/gateway-capabilities.js");
  const { materializeMemberGit } = await import("./org/credentials/git-credential-materialize-gateway.js");
  const { resolveGitSecret, leaseGitSecretForNode } = await import("./org/credentials/git-credential-store.js");
  const { hasSessionSecrets } = await import("./org/credentials/session-secret.js");
  const { getMember } = await import("./org/store.js");
  const { buildInstallBundle } = await import("./org/delivery/publish.js");
  const { SEED_HARNESSES } = await import("./terminal/member-kit-seed.js");
  const { mintAppToken } = await import("./apps/principal.js");
  const { materializeAppAssets } = await import("./apps/session-assets-gateway.js");
  const { ensureHarnessSeat, dropProbeSeat } = await import("./terminal/ai-login-run.js");   // #3668 T3
  //  #3773 — 아웃박스는 노드 번들에 부채로 실려 registry 를 끌어오지 못한다. 호스트 재료(고르기·RPC·소유 판정)는 registry 한 곳의 것을 여기서 꽂는다.
  const { sessionHostTargetFor, nodeRpc, gatewayDefersHere } = await import("./node/registry.js");
  //  #4687 — 세션 작업 폴더의 공개범위 판정. 열람 신원은 링크·MCP 와 같은 규칙(viewerOf)으로 잰다 — 사람과 그 사람의 AI 가 같은 답.
  const { assertSessionCwdVisibleTo } = await import("./v6/shared-folder-store.js");
  const { viewerOf } = await import("./capabilities/principal.js");
  //  #4684 — 세션에 붙인 앱 폴더(확보에 실을 목록 · 새 id 복원 때 넘기기).
  const { folderAppsFor, afterSessionCreate } = await import("./apps/session-app-folders.js");
  const { carrySessionApps } = await import("./apps/session-apps.js");
  //  #5827 4단계 — 새 id 복원 때 붙인 에이전트도 넘긴다(격리 리뷰 4단계 R1 F5).
  const { carrySessionAgents } = await import("./v6/record/session-agent.js");
  //  #4427 — 구성원 AI 계정(Claude) 커넥터 정책(allowed 가 아니면 claude 세션에 claude.ai 커넥터를 싣지 않는다 — fail-closed).
  const { memberAiConnectorsPolicy } = await import("./org/store/member-ai-connectors.js");
  //  #6266 — 플랜의 주간 컴퓨팅 크레딧(매니지드 · 계정 서버 판정).
  const { assertCloudCompute } = await import("./capabilities/delivery/plan-gate.js");
  //  #6704 — 쓰는 순간에 싣는다. 부팅 초반의 이 자리에서 이동 모듈을 미리 끌어오지 않는다.
  const trackedSession = {
    at: async (id: string) => (await import("./agent-runtime/execution-watch.js")).trackedAt(id),
    movedTo: async (id: string) => (await import("./agent-runtime/execution-watch.js")).movedTo(id),
    deliver: async (id: string, node: string) => (await import("./agent-runtime/box-live.js")).deliverQueued(id, { kind: "node", id: node }),
    lost: async (id: string) => void await (await import("./agent-runtime/execution-watch.js")).promptForLost(id),
    leaving: async (ids: string[]) => (await import("./agent-runtime/execution-watch.js")).leaving(ids),
  };
  registerGatewayCapabilities({ trackedSession, materializeMemberGit, resolveGitSecret, leaseGitSecretForNode, memberHasSessionSecrets: hasSessionSecrets, memberAiConnectorsPolicy, assertCloudCompute,
    restoreCodexCache: async (osUser, sessionId, conversation) =>
      (await import("./terminal/codex-resume-cache.js")).codexResumeCache({ osUser, sessionId }, "restore", conversation),
    mintAppToken, materializeAppAssets: materializeAppAssets as never,
    sessionAssets: {
      controlRoot: stateRoot,
      resume: async (id, owner, harness, targetId) => (await import("./agent-runtime/session-assets.js")).resumeSessionAssets(id, owner, harness, targetId),
      end: async (id, runId) => (await import("./agent-runtime/session-assets.js")).endSessionAssets(id, runId),
      prepareEnd: async (id, expected) => (await import("./agent-runtime/session-termination.js")).prepareSessionTermination(id, expected),
    },
    harnessSeat: { ensure: ensureHarnessSeat, drop: dropProbeSeat },
    outboxHost: { pick: sessionHostTargetFor, rpc: nodeRpc, defersHere: gatewayDefersHere },
    assertSessionCwdVisible: (user, rootKey, subpath) => assertSessionCwdVisibleTo(viewerOf(user), rootKey, subpath),
    sessionAppFolders: {
      listFor: (id) => folderAppsFor(id),
      carry: (from, to) => stageSessionCarry(from, to, carrySessionApps, carrySessionAgents),
      afterCreate: (id, sent, made, at) => { void afterSessionCreate(id, sent, made, at); },
    },
    kitSeedDeps: { getMember, buildBundle: async () => (await buildInstallBundle(SEED_HARNESSES)).buffer } });
}

const app = express();

// ★★ 테넌트 컨텍스트를 **가장 바깥**에서 연다(#1437 v1 5단계). 라우터마다 붙이면 새로 만든 라우터가
//  빠지고, 빠뜨림이 곧 유출인 구조는 사람 규율로 못 지킨다. 웹훅(아래)보다도 앞이다 — 그 경로도
//  DB 를 쓴다. `LIVELY_TENANT_HEADER_SECRET` 이 없으면 아무것도 하지 않는다(자가호스팅 무회귀).
//  registry 모드(#1750 셀프호스트 다중 워크스페이스)에서는 x-lively-workspace 헤더를 등록부로 해석한다 —
//  해석기는 여기서 주입한다(미들웨어 모듈이 스토어를 직접 물면 계층이 꼬인다).
app.use(tenantContextMiddleware(process.env, lookupWorkspace, workspaceForSession));

// 아웃박스 정비를 **요청에 얹는다**(#2246) — 요청별 테넌시에서는 하우스키핑의 스케줄러 스텝이 안 돌아
//  회수·청소·재-kick 이 통째로 없다(#2244 실측). 컨텍스트가 열린 **직후**에 둔다: RLS 가 그 테넌트로
//  스코프하려면 컨텍스트가 있어야 하고, 인증보다 앞이어도 새는 것이 없다 — 이 미들웨어는 응답에
//  아무것도 싣지 않고 **그 테넌트 자신의** 대기분만 밀어준다(테넌트는 서명 헤더/등록부가 정한 값이다).
//  ⚠ 요청을 늦추지 않는다(동기 코드는 Map 조회 하나, DB 작업은 기다리지 않는다) · 테넌트당 5분 디바운스
//   · 하우스키핑이 도는 배포(자가호스팅·registry)에선 **무동작** — 이중 실행을 막는다.
app.use(outboxRequestSweepMiddleware());

// 웹 화면이 받는 응답을 압축한다(#4989). 1Mbps 폰 실측(상민님 2026-10-25): 터미널 스트림은 멀쩡한데 사이드바·세션 목록이
//  한참 걸렸다 — 첫 판에 받는 목록이 압축 없이 수 MB 였고(세션 목록 618KB → gzip 73KB), 화면 코드도 압축 없이 나갔다.
//  ⚠ 웹 화면의 두 자리(/api/ui · /ui)에만 건다 — MCP · LLM 프록시 · 앱 서버 중계는 자기 규칙으로 흐르는 표면이라 건드리지 않는다.
//  ⚠ 조금씩 흘려 보내는 응답(SSE · ndjson 대화 흐름)은 압축하지 않는다 — 압축기는 창을 채울 때까지 모아 두므로 실시간이 멈춘다.
//   그래서 «통째로 한 번에 나가는» 형식만 고른다(compressionFilter). 받는 쪽이 Accept-Encoding 을 안 보내면 원문 그대로다.
app.use(["/api/ui", "/ui"], compression({ filter: compressionFilter }));

// domainmap 웹훅(:7700 시절과 동일 경로) — 반드시 전역 express.json() '이전'에 마운트:
// HMAC 은 정확한 raw bytes 대상이라 JSON 파서가 스트림을 먼저 소비하면 검증이 영원히 실패한다.
// bearer 인증 밖(구 :7700 과 동일 — HMAC 자체가 fail-closed 인증). raw 파싱은 라우터 내부 소유.
app.use("/api/webhook", domainmapWebhookRouter());

// 다리 웹훅(공통 다리 · 2026-12-02 — POST /hooks/bridge/<id>). 역시 전역 express.json() **이전**: 검증 서명은 파싱 전 바이트로 잰다.
//  인증 미들웨어 밖이다 — 다리마다의 검증 비밀(쿼리 토큰 · 머리 토큰 · HMAC)이 자격이다. 테넌트 미들웨어 뒤라 워크스페이스 주소의 요청은 그 워크스페이스로 돈다.
app.use("/hooks/bridge", bridgeWebhookRouter());
// 인증 대신 워크스페이스와 실행에 묶인 기한부 서명을 확인한다.
app.get(photoRoute, agentPhoto);

// 서명 주소 받는 곳(#4673 — GET·HEAD·PUT /api/files/s/<토큰>). 역시 전역 express.json() **이전**: PUT 본문이 그대로 파일 바이트라
//  앱이 `Content-Type: application/json` 으로 JSON 파일을 올리면 전역 파서가 먼저 본문을 먹어 빈 파일이 된다(다른 업로드 입구는
//  octet-stream 으로만 와서 이 일이 없었다). 인증 미들웨어 밖이다 — 토큰 서명이 자격이고, 판정은 쓰는 순간 다시 탄다(files/signed-routes).
app.use("/api/files/s", fileUrlRouter(liveSignedRouteDeps));

// 세션을 옮길 때의 작업 폴더(#6704 — /api/ui/transfer/files). 역시 전역 express.json() **이전**: PUT 본문이 그대로 파일 바이트다. 인증은 이동마다 새로 주는 표로 한다.
registerTransferFiles(app);

// 앱 서버의 쓰기 요청(#4485 앱 v2-6 — POST·PUT·PATCH·DELETE /api/app-front/server?path=…). 역시 전역 express.json() **이전**: 앱이 받는 본문은
//  보낸 바이트 그대로여야 한다(JSON 이면 전역 파서가 먼저 먹는다). 문은 앞단 기계 헤더(x-lvly-app-front) — 사람 로그인을 타지 않는다(apps/app-front-routes.ts).
app.use("/api/app-front/server", ...appFrontServerRouter());

// 토큰 검증기 — 바로 아래 NAS 올리기가 전역 파서 앞에서 쓰므로 여기서 만든다(그 뒤의 인증 경로들도 이 하나를 쓴다).
const verifier = new BearerVerifier();
// NAS 올리기(PUT /api/ui/me/nas/upload — lively_local_nas_push). 역시 전역 express.json() **이전**: PUT 본문이 그대로 파일 바이트라
//  `Content-Type: application/json` 이면 전역 파서가 먼저 본문을 먹어, Content-Length 가 없으면 0바이트 파일이 «성공»(200 size 0)으로 남고
//  덮기(overwrite=1)면 기존 파일이 비워진다(1MB 넘는 JSON 은 413). 문(쿠키·Bearer · context 권한 · 앱 동의 nas_manage · 세션 모드)은 라우트 안에 있다.
//  내려받기(GET)는 본문이 없어 아래 제자리(registerNasDownloadRoute)에 둔다.
registerNasUploadRoute(app, verifier);

// 앱 inline 설치(#4224)만 본문 상한을 올린다 — 파일 묶음(매니페스트·HTML·스킬)을 본문에 싣는다(풀어서 8MB, base64 여유 포함 12MB).
//  전역보다 **먼저** 마운트해야 한다: 먼저 파싱한 쪽이 이기고(body-parser 는 이미 읽은 본문을 건너뛴다) 전역 1MB 가 413 을 내지 않는다.
app.use("/api/ui/apps/install", express.json({ limit: "12mb" }));
//  #4225 app_save(구성원 저장) — 화면 + 데이터 앱뿐이라(스킬·worker 번들 없음) 4MB 로 충분하다(화면 한 장 상한 2MB).
app.use("/api/ui/apps/save", express.json({ limit: "4mb" }));
//  #4488 LLM 프록시(/api/llm/anthropic/*) — 본문을 바이트 그대로 위로 흘린다(앱 · Claude Code 가 보낸 JSON 을 다시 직렬화하지 않는다 · 1MB 를 넘는다).
app.use("/api/llm/anthropic", express.raw({ type: () => true, limit: "32mb" }));
//  #4993 브라우저 답(데스크톱 앱 화면 → 게이트웨이) — 스크린샷(base64 JPEG)이 실린다. 보이는 영역 한 장은 수백 KB 지만
//   큰 화면·고해상도에서 1MB 를 넘을 수 있어 이 경로만 올린다(전역보다 먼저 — 위 apps/install 과 같은 이유).
//   ⚠ 인증보다 앞에서 파싱하므로 자격 표시(토큰 머리글 · 화면 표시 머리글)가 없는 요청은 **읽기 전에** 돌려보낸다(익명 요청이 큰 본문을 파싱시키지 못하게 — #4993 격리 리뷰).
//   상한 4MB — 스크린샷 한 장은 긴 변 1568px JPEG 라 수백 KB 다(읽기·본문·JS 결과도 화면 쪽 상한이 그 아래다).
app.use("/api/ui/browser/host/reply",
  //   계정 로그인(#5430) 화면은 토큰 없이 쿠키 세션 + 화면 표시 머리글로 답한다 — 판정은 routes.ts 와 같은 함수(#5470).
  (req, res, next) => { if (hostCredentialPresent(req.headers)) next(); else res.status(401).json({ error: "토큰 머리글 또는 화면 표시 머리글로만 답할 수 있습니다" }); },
  express.json({ limit: "4mb" }));
//  #5458 워크스페이스 간 옮기기 — 내보내기(파일)·내보내기 미리보기는 하나씩 고른 지식 이름 목록(최대 2만 개)을 본문에 싣는다.
//   전역 1MB 보다 먼저 4MB 로 파싱한다(위 apps/install 과 같은 이유 — 먼저 파싱한 쪽이 이긴다). 경로 접두라 /export/preview 도 덮는다.
//   자격(토큰 머리글·세션 쿠키)이 없는 요청은 **읽기 전에** 돌려보낸다(익명 요청이 큰 본문을 파싱시키지 못하게 — browser/host/reply 와 같은 문).
app.use("/api/ui/transfer/export",
  (req, res, next) => { if (/^Bearer\s+\S/i.test(String(req.headers.authorization || "")) || req.headers.cookie) next(); else res.status(401).json({ error: "unauthenticated" }); },
  express.json({ limit: "4mb" }));
mountAppBodies(app, appServers);   // 기본 앱이 받는 큰 본문(#6759)
app.use(express.json({ limit: "1mb" }));

//  #4488 LLM 프록시 — 실행 토큰 · 앱 서버 토큰(고급 길)으로 Anthropic Messages API 를 흘려 보낸다(ai-runs/routes.ts).
registerLlmProxyRoutes(app, verifier);
// /mcp 의 401 은 RFC 9728 resource_metadata 를 실어 인가서버를 가리킨다(#1473 T2 — 이게 없으면 챗 클라이언트가
//  로그인 지점을 못 찾는다). 공개 주소가 미설정이면 종전 401 그대로.
const auth = bearerWithResourceMetadata(verifier);

// liveness — '프로세스가 살아있나'. **얕은 채로 둔다.**
//  deploy/lib/common.sh 의 wait_healthz() 가 설치·업데이트 중 이걸 60회 재시도로 폴링해 기동을 확인하는데,
//  그 시점엔 DB 가 아직 안 떠 있을 수 있다 → 여기에 DB 를 물리면 정상 설치가 실패한다(닭-달걀). 깊은 점검은 /readyz.
app.get("/healthz", (_req, res) => {
  res.json({ ok: true });
});

// readiness — '실제로 서비스가 되나'(#813 T2). DB 도달 + 디스크 여유. **모니터·알림은 healthz 가 아니라 이걸 봐야 한다.**
//  2026-07-13: 디스크풀 → Postgres recovery mode → 모든 로그인 500 인데도 /healthz 는 초록이라 아무도 몰랐다.
//  DB 불가 → 503(진짜 not-ready). 디스크 경고는 200 + status=degraded — 멀쩡한 서비스를 LB 에서 빼지 않는다(health.ts 참조).
//  미인증: LB·모니터가 호출한다(k8s readiness 관례). 응답의 DB 에러는 health.ts 가 자격증명을 마스킹한다.
//  저장소 정책 로더(loadStoragePolicy — 관리탭 DB 단일 출처·DB 다운에도 판정)는 boot/housekeeping.ts 참조.
//  #2578 — 여기에 **스키마 준비 신호(schema)** 를 싣는다. healthz 200 은 listen 일 뿐 스키마 체인은 그 뒤 비동기라,
//  설치 스크립트가 healthz 만 보고 부트스트랩을 돌려 `column "tenant_id" does not exist` 로 관리자 없는 박스가 됐다
//  (2026-09-03 EC2 실측). pending/restarting/failed 면 503 — 판정 규칙·매니지드 무영향 근거는 ops/health.ts gateBySchema.
//  설치·업데이트는 deploy/lib/common.sh 의 wait_ready 가 `"schema":"ready"` 를 기다린다(첫 부팅 자가 재기동 포함).
app.get("/readyz", async (_req, res) => {
  const schema = schemaBootPhase();
  try {
    const policy = await effectiveStoragePolicy(loadStoragePolicy);
    const report = await readyReport({
      pool: itemsPool,
      paths: [stateRoot(), ...roots().map((r) => r.base)],
      thresholds: diskThresholds(policy),
    });
    // 배포 신원(#1289) — "지금 도는 게 몇 버전인가"를 밖에서 한 번에. 없으면 null 로 정직하게 낸다.
    //  비밀이 아닌 것만 싣는다(버전·커밋·빌드시각). 경로·env 는 싣지 않는다 — 이 응답은 미인증이다.
    // #2116 — dev 동기가 막혔나. **없는 설치가 대다수라 null 이면 아예 안 싣는다.**
    //  ⚠ 503 으로 만들지 않는다: 동기가 막힌 것은 '못 선다'가 아니라 '내용이 낡았다'이다(디스크 경고와 같은 등급).
    const sync = await readStageSync();
    const degraded = !!sync && !sync.ok;
    const gated = gateBySchema({
      ...report,
      ...(degraded && report.ok ? { status: "degraded" as const } : {}),
      ...(sync ? { stageSync: sync } : {}),
      build: buildInfo(),
      // 풀 대기(waiting)가 0 보다 크게 머물면 크론·요청이 커넥션을 기다리고 있다 — 크론 상한(cron.cap)과 함께 본다.
      dbPool: { total: itemsPool.totalCount, idle: itemsPool.idleCount, waiting: itemsPool.waitingCount },
      cron: cronConcurrencySnapshot(),
      schemaSince: new Date(schemaBootChangedAt()).toISOString(),   // «얼마나 오래 pending 인가»를 밖에서 보게
    }, schema, schedulerBootPhase());
    res.status(gated.httpStatus).json(gated.body);
  } catch (err) {
    // 점검 자체가 터지면 '준비됨'이라 우길 근거가 없다 → fail-closed.
    logger.error({ err }, "readyz 점검 실패");
    res.status(503).json({ ok: false, status: "down", schema, scheduler: schedulerBootPhase() });
  }
});

// ── OAuth 2.1 인가서버(#1473 T2) — claude.ai 챗·ChatGPT 웹·Gemini Enterprise 를 여는 단일 열쇠. ──
//  그 표면들의 커넥터 UI 에는 Bearer·커스텀 헤더 입력란이 아예 없어(2026-08-04 실측) OAuth 가 유일한 경로다.
//  순서 — ① 동의 화면(/oauth/consent, 서버렌더) ② /token·/revoke 앞의 시크릿 게이트 ③ SDK 인가서버 라우터.
//  ②가 ③보다 **반드시** 먼저여야 한다: SDK 의 클라이언트 인증은 시크릿 평문 비교라 우리 해시 저장과 맞지 않아
//   우회시켜 두었고, 실제 검증은 이 게이트가 한다(oauth-clients.ts 머리주석 ★★). 빠지면 시크릿 검사가 사라진다.
//  ③은 앱 **루트**에 마운트해야 한다(SDK 요구) — 자기 경로가 아니면 즉시 통과시키므로 다른 라우트엔 무영향.
registerOAuthConsent(app);
// (계정 갈림길 /auth/link 는 #1601 로 Enterprise 로 옮겼다 — registerWebUi 안에서 ee().sso 훅이 등록한다.
//  동의 화면과 나란히 두던 자리였지만, SSO 신원이 있어야만 뜨는 화면이라 SSO 라우트와 함께 있는 편이 맞다.)
app.use(["/token", "/revoke"], express.urlencoded({ extended: false }), clientSecretGate());
app.use(oauthAuthorizationServer());

// MCP 전송 계층 — /mcp POST/GET/DELETE + 요청별 서버 조립(무상태/sessioned). 본문·불변식은 boot/mcp-transport.ts.
registerMcpTransport(app, auth);
// 앱이 선언한 MCP 도구의 실행기(#5050 틀 · #5053 server) — 설치 검사 · 목록 · 부르기가 이 등록부를 본다(한 번만).
registerServerExecutor();

// 멤버 설치 — 토큰게이트 curl 모델(git clone 대체). 인증된 멤버 토큰이면 그 조직의 발행 아티팩트를
//  tar.gz 로 동적 생성해 스트림한다(kit generator 의 buildKitBundle 을 in-process 로 불러 부트스트랩만 조립 → tar —
//  조직 콘텐츠는 번들에 굽지 않고 설치 시·세션마다 라이브로 받는다, src/org/delivery/publish.ts). 설치 한 줄:
//    curl -fsSL <GW>/cli | sh          (→ lively CLI 가 /install 번들을 받아 설치)
//  격리 모델: **조직당 1 게이트웨이+DB 인스턴스**(배포 유형화 T1~T5, 멀티테넌트 SaaS 제외). 따라서 org-content
//  테이블에 org_id 컬럼이 없고 모든 멤버 토큰이 그 단일 조직 묶음을 받는다 — 이건 설계상 의도다.
//  ⚠️ 만약 한 게이트웨이를 여러 조직이 공유하도록 바꾼다면 org_id 격리(스키마+모든 쿼리 필터)가 선행 필수.
//  #4891 — 앱 서버 급 주체(앱 서버 코드가 부린 작업 AI)는 /install 을 못 쓴다(앱 도구 게이트 밖 · 요청마다 묶음을 만든다). 그 밖은 /mcp 와 같다.
app.get("/install", bearerWithResourceMetadata(verifier, "deny"), async (_req, res) => {
  try {
    const { buffer } = await buildInstallBundle("claude");
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", 'attachment; filename="lively-context-setup.tgz"');
    res.send(buffer);
  } catch (err) {
    logger.error({ err }, "install bundle 생성 실패");
    if (!res.headersSent) res.status(500).json({ error: "install_bundle_failed" });
  }
});

// OAuth 콜백(#746 T2) — 인가서버가 code+state 로 리다이렉트하는 착지점. 브라우저-facing 이라 bearer 인증 밖:
//  연결을 시작한 워크스페이스에서 현재 브라우저의 로그인과 서명된 신청자를 대조한 뒤 교환·저장한다.
//  #2232 — 성공 페이지는 **원래 탭이 곧바로 알게** 신호를 쏜다(BroadcastChannel 'lively-connect', 같은 출처의 온보딩·외부 앱 연결
//   화면이 듣는다). 이 창은 [허용]을 누르느라 열린 새 탭이라 «이제 뭘 하지?» 가 되기 쉽다 — 돌아가라고 글로 말한다.
const escHtml = (s: string): string => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c] as string));
//  link — 사람이 **다음에 보낼 주소**(#4211 Outlook 관리자 허용 링크). 우리가 만든 https 주소만 오지만 그래도 이스케이프하고 https 만 받는다.
const oauthPage = (msg: string, ok = false, link?: { label: string; href: string } | null): string =>
  `<!doctype html><meta charset="utf-8"><title>Lively 커넥터</title><body style="font-family:system-ui;max-width:34rem;margin:4rem auto;padding:0 1rem;line-height:1.6"><h2>Lively 커넥터</h2><p>${escHtml(msg)}</p>${link && /^https:\/\//.test(link.href) ? `<p><b>${escHtml(link.label)}</b><br><a href="${escHtml(link.href)}" style="word-break:break-all">${escHtml(link.href)}</a></p>` : ''}${ok ? '<p style="color:#666">처음 설정이나 [가져오기] 화면에서 시작하셨다면 이 창을 닫고 원래 탭으로 돌아가세요. 거기 화면이 «연결됨» 으로 저절로 바뀝니다.</p><script>try{var b=new BroadcastChannel("lively-connect");b.postMessage({ok:true});b.close()}catch(e){}</script>' : ''}</body>`;
app.get("/oauth/callback", async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  //  #4211 — Microsoft «조직 전체 허용»(adminconsent)에서 돌아온 관리자. code 가 없고 아무것도 저장하지 않는다 —
  //   허용은 Microsoft 쪽(그 회사 테넌트)에 기록됐고, 구성원은 이제 [Outlook 연결]에서 막히지 않는다.
  if (q.admin_consent !== undefined || q.state === MICROSOFT_ADMIN_STATE) {
    if (q.error) return res.status(400).send(oauthPage(`조직 전체 허용이 끝나지 않았습니다 — ${q.error}${/AADSTS\d+/.exec(String(q.error_description ?? ""))?.[0] ? ` (${/AADSTS\d+/.exec(String(q.error_description))![0]})` : ""}. 전역 관리자·클라우드 앱 관리자 계정으로 다시 열어 주세요.`));
    return res.send(oauthPage("조직 전체 허용이 끝났습니다 — 이제 이 회사 사람들이 라이블리 [가져오기 ▸ Outlook]에서 [Outlook 연결]을 누르면 바로 연결됩니다. 이 창은 닫아도 됩니다."));
  }
  if (q.error) {
    //  Microsoft 연결이면 «관리자 허용이 먼저»인지 가려 **다음 한 걸음**(관리자에게 보낼 링크)을 함께 준다.
    const st = String(q.state ?? "");
    const ms = q.state ? await withBrowserConsent(st, req.headers, async () => {
      const reason = await describeMicrosoftConsentError(st, q.error, q.error_description).catch(() => null);
      await abandonConsent(st).catch(() => { /* 거부 시 임시 PKCE 정보를 정리한다. */ });
      return reason;
    }).catch(() => null) : null;
    if (ms) return res.status(400).send(oauthPage(ms.text, false, ms.adminLink ? { label: "회사 관리자에게 보낼 «조직 전체 허용» 링크", href: ms.adminLink } : null));
    return res.status(400).send(oauthPage(`인증이 거부되었습니다: ${q.error}`));
  }
  if (!q.code || !q.state) return res.status(400).send(oauthPage("code 또는 state 가 없습니다."));
  try {
    //  GitHub App 은 설치 직후 installation_id 를 함께 보낸다(#1881 G5) — 숫자만 통과시킨다(그 값이 API 경로에 들어간다).
    const r = await withBrowserConsent(String(q.state), req.headers, () => finishConsent(String(q.state), String(q.code), undefined,
      { installationId: parseInstallCallback(q).installationId }));
    res.send(oauthPage(`연결이 완료되었습니다 — ${r.serverName}. 이 창을 닫아도 됩니다.`, true));
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).send(oauthPage(err.message));
    logger.warn({ err: (err as Error).message }, "oauth 콜백 실패");
    res.status(400).send(oauthPage(`연결에 실패했습니다: ${(err as Error).message}`));
  }
});

// Lively Context 웹 UI — /api/ui/*(REST, 동일 verifier 재사용) + /ui(정적 프론트).
registerWebUi(app, verifier, appServers);
// v6(projects2) 상세 — 동일 파일/세션/타임라인 로직, 데이터만 v6 project. folder 비면 lazy 생성(데이터 쓰기, 스키마 불변).
// (v1 registerProjectRoutes/projects.ts 폐기 2026-06-24 — projects2(v6) 통합, 고아 v1 제거)
registerProjectV6Routes(app, verifier, {
  getProject: async (id) => {
    const p = await v6GetProject(id);
    return p ? { id: p.id, name: p.name, folder: p.folder } : undefined;
  },
  isProjectMember: (id, m) => v6IsProjectMember(id, m),
  listProjectActivities: (id, a, l, o) => listProjectActivities(id, a, l, o),
  ensureFolder: async (project) => {
    const folder = await createProjectFolder(project.id);
    await v6SetProjectFolder(project.id, folder, { source: "web" });
    return folder;
  },
});
// 세션이력 회수·수집(#905 C1) — 트랜스크립트 델타 offset-CAS append + watermark. 캡처 훅(kit)이 POST 한다.
registerSessionLogRoutes(app, verifier);
// NAS 파일 내려받기 — 브라우저 세션 쿠키와 구성원 AI 세션 토큰(lively_local_nas_pull) 둘 다 받는다.
registerNasDownloadRoute(app, verifier);
// 워크스페이스 간 옮기기(#5458) — 파일이 오가는 두 경로(묶음 내려받기 · 올리기). 관리자만. JSON 표면은 capabilities/transfer.ts.
registerTransferRoutes(app, verifier);
// 감사로그 CSV 내보내기(#1309) — 관리탭 [감사 로그] 3탭의 "CSV 다운로드". capability(res.json 일괄)로는 담을 수
//  없는 무제한 행수를 keyset 커서로 스트리밍한다(상세·불변식은 ee/audit/export-routes.ts 머리주석).
//  ★ #1601 로 Enterprise 로 갔다 — 화면 집계(3탭)는 코어에 그대로 있고, 증빙 반출만 EE 다.
const auditExportHooks = ee().auditExport;
if (auditExportHooks) {
  auditExportHooks.registerAuditExportRoutes(app, verifier);
} else {
  // EE 미탑재 — 라우트가 없으면 express 기본 404(HTML)가 나가고 화면엔 "요청 실패 (404)" 만 뜬다.
  //  그러면 관리자는 필터를 바꿔가며 헤맨다. 무엇이 없어서 안 되는지 화면이 읽을 수 있게 JSON 으로 답한다
  //  (web/lib/net.ts 의 api() 가 응답 error 를 그대로 토스트에 쓴다).
  const eeRequired: express.RequestHandler = (_req, res) => {
    res.status(404).json({
      error: "감사 로그 CSV 내보내기는 Enterprise 모듈(src/ee)이 필요합니다 — 화면의 조회·집계는 그대로 쓰실 수 있습니다.",
    });
  };
  app.get("/api/ui/audit-export/plan", eeRequired);
  app.get("/api/ui/audit-export.csv", eeRequired);
}

// 자료 공개범위 정책(#1601) — capability 가 Enterprise 로 갔다(ee/capabilities/source-vis-policy.ts).
//  미탑재면 registry 에 op 가 없어 REST 경로가 통째로 안 생기고, 관리탭 [수집 ▸ 자료 공개범위] 패널은
//  express 기본 404 를 받아 "정책을 불러오지 못했습니다" 만 띄운다 — 기능이 EE 라서 없는 건지, 서버가
//  고장난 건지, 권한 문제인지 구분할 수 없다. 위 감사 export 와 **같은 처리**를 여기에도 준다.
//  ⚠ registry 조회로 조건을 건다: EE 가 있으면 capability 마운트가 이 경로를 가져가야 하므로,
//   무조건 등록하면 스텁이 진짜 기능을 가로챈다.
if (!registry.has("source_vis_policy_list")) {
  const eeRequired: express.RequestHandler = (_req, res) => {
    res.status(404).json({
      error: "자료 공개범위 정책은 Enterprise 모듈(src/ee)이 필요합니다 — 이미 설정된 정책은 그대로 계속 적용됩니다.",
      enterprise_required: true,
    });
  };
  app.get("/api/ui/source-vis-policy", eeRequired);
  app.get("/api/ui/source-vis-policy/targets", eeRequired);
  app.post("/api/ui/source-vis-policy", eeRequired);
  app.post("/api/ui/source-vis-policy/delete", eeRequired);
  app.post("/api/ui/source-vis-policy/backfill", eeRequired);
}
// #1036 프리뷰 환경 — /preview/<id>/* 를 프리뷰 환경의 워크트리 public/ 로 정적 서빙(shared-proxy: /api 는 게이트웨이 자신).
//  express.json 이후·app.listen 이전. WS 불요(정적+REST 만)라 server 핸들 불필요.
registerPreviewRoutes(app, verifier);

// #5598 — 요청을 받기 전에 project.invite_only 칸이 이 DB 에 있는지 한 번 잰다(v6/project-invite-column.ts). 매니지드 롤은 새 코드를
//  띄운 뒤에야 공용 DB 에 새 칸을 만들고, 자체 호스팅도 스키마 체인이 listen 뒤에 돈다 — 재지 않고 받으면 그 사이 첫 프로젝트 조회가
//  «없는 칸» 으로 실패한다. 없으면 초대제 없이 돌다가 칸이 생기는 대로 스스로 켜진다. DB 가 느려도 부팅을 붙잡지 않는다(3초 상한).
await Promise.race([ensureInviteOnlyColumn(), new Promise((r) => setTimeout(r, 3_000).unref?.())]).catch(() => undefined);

// #6704 세션의 컴퓨터 옮기기 · 끊긴 컴퓨터 이어받기. 노드가 붙기 전에 이어야 첫 임대 갱신에 답한다.
await import("./agent-runtime/execution-watch.js").then((m) => m.bindExecution()).catch((err) => logger.error({ err }, "[execution] 세션 이동을 잇지 못했다 — 옮기기와 이어받기는 닫혀 있다"));
// #6827 격리 실행에서 혼자 사라진 세션을 그 자리에서 다시 연다. 노드가 붙기 전에 이어야 첫 목록부터 견준다. 잇지 못하면 중앙의 이어받기만 남는다.
await import("./agent-runtime/reopen-in-place.js").then((m) => m.bindReopening()).catch((err) => logger.error({ err }, "[execution] 사라진 세션의 자동 다시 열기를 잇지 못했다"));
// #6667 메신저 대화 · 실행 — 신원 · 메신저 · 실행 코어를 잇는다. 요청을 받기 전에 한다(agent-runtime/connect.ts 머리말). 잇지 못해도 부팅은 간다 — 대화 방식만 닫혀 있고 종전 경로는 그대로다.
await import("./agent-runtime/connect.js").then((m) => m.connectAgentRuntime()).catch((err) => logger.error({ err }, "[agent-runtime] 대화 · 실행을 잇지 못했다 — 대화 방식은 닫혀 있다"));

const server = createServer(app);
server.once("listening", () => {
  logger.info(`Lively gateway listening on ${BIND_HOST}:${PORT}/mcp`);
  // 부팅 하우스키핑(#1313 R17) — 종전 이 콜백의 ~120줄 .then 체인. 스텝 선언(이름·게이트·순서)·스키마 직렬
  //  체인(boot/schemas.ts)·LIVELY_NO_SCHEDULER 게이트 단일 판정은 전부 boot/housekeeping.ts 소유.
  server.once("close", startGatewayMonitor(itemsPool, takePaneStats));
  runBootHousekeeping({ app, server, verifier });
});
applyServerTimeouts(server);
// 포트 바인딩 실패(구 게이트웨이 미종료 등) → 마이그레이션 미실행 보장 + 즉시 종료(half-state 방지).
server.on("error", (err) => {
  logger.error({ err }, `listen failed on :${PORT} — 스키마 마이그레이션 미실행, 종료`);
  process.exit(1);
});
listenMany(server, PORT, BIND_HOST);   // 새 연결을 한 바퀴에 여럿 받는다(#6706 — boot/listen.ts 머리말)
