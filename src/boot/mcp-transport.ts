// MCP 전송 계층(#1313 R17) — 요청별 서버 조립(buildRegisteredServer) + /mcp POST/GET/DELETE 핸들러.
//  index.ts 의 express 조립에서 registerMcpTransport(app, auth) 로 배선된다(핸들러 본문·주석은 index.ts 원문 이사).
import type express from "express";
import { createHash } from "node:crypto";
import { boundTenantId } from "../db/client.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildServer } from "../server.js";
import { listBuiltinAlwaysLoad } from "../org/store.js";
import { agentFromHeaders, readOnlyFromHeaders, incognitoFromHeaders } from "../org/auth/agent-identity.js";
import { registerDynamicTools } from "../mcp/dynamic-tools.js";
import { registerProxiedMcpTools } from "../mcp/mcp-proxy.js";
import { registerAppDeclaredTools } from "../mcp/app-declared-tools.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { LivelyUser } from "../context.js";
import { sessionedEnabled, newSessionId, getSession, putSession, dropSession } from "../mcp-sessions.js";
import { logger } from "../log.js";
import { currentOverrides, currentTools, boundSession } from "../mcp/current-tools.js";
import { TOOL_APP_META_KEY } from "../org/policies/tool-log.js";
import { sessionFromHeaders } from "../org/auth/agent-identity.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
import { useCurrentNames } from "../mcp/tool-names.js";

import { JOB_SHELL_HEADER } from "../agent-jobs/plan.js";
import { jobNote } from "../org/delivery/computer-note.js";

import { ceilingAlwaysLoad, mergeCeilings, taskToolCeiling } from "../node/task-rules.js";   // #6114 도구 목록이 적힌 위탁의 판은 그 도구만(#6110 후속 — 상시 로드)

// 모든 MCP 요청은 bearer 인증 필수 → req.auth 가 핸들러의 extra.authInfo 로 전달됨.
// Stateless: 요청마다 새 서버+트랜스포트 (수평 확장 단순).
// 서버 1개 빌드 + 동적/프록시 툴 등록(무상태·sessioned 공용). fail-open(등록 실패해도 기본 표면 유지).
async function buildRegisteredServer(req: express.Request): Promise<McpServer> {
  const user = (req as unknown as { auth?: { extra?: LivelyUser } }).auth?.extra;
  const overrides = await currentOverrides(user,true);
  // 직접 연 대화는 기존 목록이다. 세션 발급 자격은 동적 도구와 프록시까지 똑같이 제한한다.
  const selected = user?.sessionCredential ?
    await (await import("../agent-runtime/session-assets.js")).sessionToolFilter(user) : undefined;
  let alwaysLoad: Map<string, boolean> | undefined;
  try { alwaysLoad = await listBuiltinAlwaysLoad(); } catch { alwaysLoad = undefined; }
  const harness = agentFromHeaders(req.headers); // 하네스 신원(x-lively-harness>UA) — _meta 하네스별(#187)
  // 읽기전용 세션(#1007+) — 접속 헤더(x-lively-mode=readonly)에서 파생. 무상태 /mcp 라 요청마다 재계산 = per-session(동시 세션 중 이 헤더가 실린 세션만 읽기전용).
  //  ⚠ 향후 하드닝: 읽기전용 토큰 scope 를 열려면 여기 `|| tokenReadOnly(req.auth?.extra)` 를 OR 로 더하면 된다(어느 전송으로도 못 씀).
  const readOnly = readOnlyFromHeaders(req.headers);
  // 인코그니토(#1007+) — lively 전체 차단(툴 0개). readonly 보다 우선(둘 다면 incognito 가 이긴다 = 더 강한 격리).
  const incognito = incognitoFromHeaders(req.headers);
  if (incognito) logger.info({ harness }, "인코그니토 세션 — lively 툴 전부 소거(빈 표면, 읽기·쓰기 차단)(#1007+)");
  else if (readOnly) logger.info({ harness }, "읽기전용 세션 — 컨텍스트 스토어 쓰기 툴 소거(#1007)");
  // 앱 토큰(#1780 v2.1 R4-M1) — 인증이 req.auth.extra 에 실은 LivelyUser.appId. 세션 배관(EXEMPT) 도구를 tools/list 에서 감춘다.
  //  sessioned 모드는 initialize 시점 토큰으로 서버를 굽는데 앱 토큰의 appId 는 세션 동안 불변이라 안전(경계는 핸들러 재판정).

  const appId = user?.appId ?? null;
  //  도구 상한(앱 AI 작업 토큰 — ai.tools)이 있으면 그 밖의 도구를 tools/list 에서 감춘다. 경계는 핸들러의 requireAppTool(상한 판정)이다.
  //  #6114 — 도구 목록이 적힌 위탁의 판(머리글 x-lively-task · 토큰 주인이 그 실행 계정)이면 그 도구만(node/task-rules.ts). 지금은 증류 배치가 쓴다.
  //   둘 다 있으면 겹치는 것만. 판정을 못 하면 상한 없음(종전 표면 — 던지지 않는다).
  const taskCeiling = await taskToolCeiling(req.headers["x-lively-task"], user?.userId).catch(() => null);
  //  #6110 후속 — 그런 판이면 그 도구들을 상시 로드로 싣는다(불러오기 왕복 없이 바로 쓰게 — ceilingAlwaysLoad 의 근거). 하네스별 표시 규칙은 그대로다.
  if (taskCeiling) alwaysLoad = ceilingAlwaysLoad(alwaysLoad, taskCeiling);
  const note = jobNote({ shell: req.headers[JOB_SHELL_HEADER] === "1", off: overrides?.get("session_resources") === false, ceiling: user?.toolCeiling ?? null });
  const server = buildServer(overrides, alwaysLoad, harness, readOnly, incognito, appId, mergeCeilings(user?.toolCeiling ?? null, taskCeiling), note, selected);
  // 인코그니토면 외부 프록시·동적 툴도 노출하지 않는다(ext__*·http_proxy 도 lively 게이트웨이 표면 — 클린룸이면 전부 차단).
  if (!incognito) {
    try { await registerDynamicTools(server); } catch (err) { logger.warn({ err }, "동적 툴 등록 실패(무시)"); }
    try { await registerProxiedMcpTools(server); } catch (err) { logger.warn({ err }, "프록시 MCP 등록 실패(무시)"); }
    //  #5050 앱이 선언한 MCP 도구 — 이 토큰의 사람이 보는 판으로(세션 머리글 없는 OAuth 연결도 같다). 앞의 둘 **다음**이라 이름이 겹치면 그쪽이 이긴다.
    //   앱 토큰엔 올리지 않는다(★5 — 함수 안에서 거른다). sessioned 모드는 initialize 때의 판으로 굽고, 부를 때 판정을 처음부터 다시 한다.
    try { await registerAppDeclaredTools(server, user, { readOnly }); } catch (err) { logger.warn({ err }, "앱 선언 도구 등록 실패(무시)"); }
  }
  return server;
}

// 연결을 유지해도 인증·웍스·대화·실행·읽기 전용 여부가 다른 요청에 처음 받은 도구 목록을 내주지 않는다.
// 인증값을 보관하지 않는다. 바뀐 자격으로는 초기화부터 다시 한다.
function connectionBinding(req: express.Request): string {
  const user = (req as unknown as { auth?: { extra?: LivelyUser } }).auth?.extra;
  const h = req.headers;
  return createHash("sha256").update(JSON.stringify([
    boundTenantId(),user?.userId,user?.tokenSource,user?.tokenHashPrefix,user?.oauthClientId,
    user?.appId,user?.appServer,user?.run?.run,user?.sessionCredential,
    user?.toolCeiling,user?.scopes,user?.grants,sessionFromHeaders(h),h["x-lively-task"],
    readOnlyFromHeaders(h),incognitoFromHeaders(h),
    // 초기화 때 정한 도구 설명·작업 안내와 실제 호출 환경을 맞춘다. 같은 하네스의 다른 표기는 허용한다.
    agentFromHeaders(h), h[JOB_SHELL_HEADER] === "1",
  ])).digest("hex");
}

export function registerMcpTransport(app: express.Express, auth: express.RequestHandler): void {
  app.post("/mcp", auth, async (req, res) => {
    useCurrentNames(req.body);   // 옛 이름으로 부른 도구
    const caller = (req as unknown as { auth?: { extra?: LivelyUser } }).auth?.extra;
    if (caller?.sessionCredential) {
      try {
        if (caller.sessionCredential.purpose !== "mcp") throw new Error();
        boundSession(caller,sessionFromHeaders(req.headers));
      } catch { res.status(403).json({ error:"session_mismatch" }); return; }
    }
    // sessioned(#746 T5, 플래그 on) — 세션 유지 + tools/list_changed 라이브 push. 기본 off 면 아래 무상태 경로(무회귀).
    if (sessionedEnabled()) {
      const sid = req.headers["mcp-session-id"] as string | undefined;
      try {
        if (sid) {
          const e = getSession(sid);
          if (!e || e.binding !== connectionBinding(req)) { res.status(404).json({ error: "unknown_session" }); return; }
          await e.transport.handleRequest(req, res, req.body); // 기존 세션 라우팅
          return;
        }
        // 새 세션(initialize) — sessionId 생성·레지스트리 등록, onclose 로 정리.
        const server = await buildRegisteredServer(req);
        const binding = connectionBinding(req);
        let transport: StreamableHTTPServerTransport; // 콜백이 참조하므로 let+타입(순환 초기화 회피)
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: newSessionId,
          onsessioninitialized: (id: string) => putSession(id, { transport, server, binding }),
        });
        // 같은 연결을 쓸 때는 서버가 처음 등록한 도구 목록을 재사용한다. 현재 꺼진 도구만 뺀다.
        const send = transport.send.bind(transport);
        transport.send = async (message, options) => {
          if ("result" in message && Array.isArray(message.result.tools)) {
            const tools = await optionalAppGate.visibleTools(message.result.tools);
            const visible = caller ? await currentTools(caller) : () => false;
            const allowed = tools.filter(t=>{
              const item = t as {name:string; _meta?:Record<string,unknown>};
              const app = item._meta?.[TOOL_APP_META_KEY];
              return visible(item.name,typeof app === "string" ? app : undefined);
            });
            return send({ ...message, result: { ...message.result, tools:allowed } }, options);
          }
          return send(message, options);
        };
        // SDK가 이 콜백 뒤에 프로토콜을 정리한다. 여기서 server.close()를 부르면 같은 전송을 다시 닫는다.
        transport.onclose = () => { if (transport.sessionId) dropSession(transport.sessionId); };
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (err) {
        logger.error({ err }, "mcp(session) 요청 실패");
        if (!res.headersSent) res.status(500).json({ error: "internal_error" });
      }
      return;
    }
    // ── 무상태(기본) — 요청마다 새 서버+트랜스포트(수평 확장 단순). 툴 변경은 '다음 세션'부터. ──
    const server = await buildRegisteredServer(req);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error({ err }, "mcp request failed");
      if (!res.headersSent) res.status(500).json({ error: "internal_error" });
    }
  });

  // sessioned 전용 — 서버→클라 SSE 스트림(GET) + 세션 종료(DELETE). 무상태 모드에선 405(미사용).
  app.get("/mcp", auth, async (req, res) => {
    if (!sessionedEnabled()) { res.status(405).end(); return; }
    const sid = req.headers["mcp-session-id"] as string | undefined;
    const e = sid ? getSession(sid) : undefined;
    if (!e || e.binding !== connectionBinding(req)) { res.status(404).end(); return; }
    try { await e.transport.handleRequest(req, res); } catch (err) { logger.error({ err }, "mcp GET(SSE) 실패"); if (!res.headersSent) res.status(500).end(); }
  });
  app.delete("/mcp", auth, async (req, res) => {
    if (!sessionedEnabled()) { res.status(405).end(); return; }
    const sid = req.headers["mcp-session-id"] as string | undefined;
    const e = sid ? getSession(sid) : undefined;
    if (!e || e.binding !== connectionBinding(req)) { res.status(404).end(); return; }
    try { await e.transport.handleRequest(req, res); } catch (err) { logger.error({ err }, "mcp DELETE 실패"); if (!res.headersSent) res.status(500).end(); }
  });
}
