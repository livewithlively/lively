// A-어댑터(#746 T1) — 게이트웨이가 상류 remote MCP 의 '클라이언트'가 되어, 그 tools 를 자기 /mcp 에 재노출하고
//  tools/call 을 통제(scope·level·per-member 자격·PII 스크럽·감사) 하에 대신 쏴준다(프록시). 기존 3방식 중 ③(클라 직접등록)을
//  게이트웨이 프록시로 흡수해 통제·즉시전파를 얻는다. dynamic-tools(②)의 통제 primitives 를 재사용.
//
//  등록: buildServer 후 index.ts 가 registerProxiedMcpTools 호출(registerDynamicTools 와 나란히). 툴 목록은 DB 의 pinned
//  스냅샷(org_mcp_server.tools_snapshot)에서 — 요청마다 상류 접속 안 함(발행/새로고침 때만 fetchUpstreamTools 로 캡처).
//  호출 시에만 상류 접속(per-call, MVP — 커넥션 풀은 후속). 인증은 per-member vault(정적토큰 MVP; OAuth 는 T2).
//
//  보안(리뷰 반영): 상류 접속은 SSRF-안전 fetch(makeSsrfFetch)로만 — 사설/메타데이터/자기자신 IP 차단·IP-pin(safeFetch 동급).
//   주입 자격은 응답/에러 어디로도 에코되지 않게 리터럴 스크럽. scope 미지정/무효는 fail-closed(등록 제외).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { listProxyServers, getMcpServer, setMcpToolsSnapshot, getRuntimeConfig, getOrgProfile, type McpServer as McpServerRow } from "../org/store.js";
import { resolveMemberSecret, GATEWAY_OWNER, getMemberSecret } from "../org/credentials/member-secret-store.js";
import { makeSsrfFetch } from "../net/mcp-ssrf-fetch.js";
import { makeSigv4Fetch } from "../net/aws/aws-sigv4-fetch.js";
import { assumeMemberRole } from "../net/aws/aws-resolve.js";
import { hasServerLogin, providerForServer } from "../org/credentials/oauth-broker.js";
import { channelSystemOf, channelPreCheck, channelPostFilter } from "../org/channels/channel-enforce.js";
import type { AwsCreds } from "../net/aws/aws-sigv4.js";
import { scrubPii } from "../org/ingest/pii-scrub.js";
import { EXT_PREFIX, markExternalTool } from "../org/policies/tool-log.js";
import { resolveUser, requireNeed } from "../context.js";
import { externalWrite, type ProxyCall } from "../agent-runtime/external-effect.js";
import { needForExternalTool } from "../capabilities/permission-map.js";
import { requireMcpTool } from "../apps/principal.js";
import { isScope, type Scope } from "../auth/scopes.js";
import { jsonSchemaToZodShape, buildProxyAuthHeaders, proxyAuthFallback, CALLABLE_SCOPES, type SharedTool } from "./dynamic-tools.js";
import { appOfMcpServer, memberToolsAllowed, toolsOffMessage } from "../org/store/connect-pref.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
import { logger } from "../log.js";

const NS = EXT_PREFIX; // 프록시 툴 네임스페이스 접두 — ext__<server>__<tool>. 빌트인·http_proxy 이름과 충돌 방지.
                       //  SoT 는 tool-log.ts — 감사로그가 같은 접두로 '외부 통신 툴' 백스톱을 건다(#1082).
const CALL_TIMEOUT_MS = 15000;

export interface ProxyTool { name: string; description?: string; inputSchema?: unknown }

// 주입 자격이 상류 응답/에러에 그대로 에코돼 로그·호출자에게 새는 것 방지(#746 리뷰) — 리터럴 스크럽. dynamic-tools 와 동일 패턴.
export function redactSecret(text: string, secret: string | null | undefined): string {
  return secret && secret.length >= 8 ? text.split(secret).join("[REDACTED]") : text;
}

// 자격 여러 개를 스크럽한다 — 긴 것부터(한 값이 다른 값을 품어도 남김없이).
function redactSecrets(text: string, secrets: readonly (string | null | undefined)[]): string {
  return secrets.filter((s): s is string => !!s).sort((a, b) => b.length - a.length).reduce((t, s) => redactSecret(t, s), text);
}

/**
 * 상류 오류 · 응답에서 지울 자격 — 주입한 값에 더해, oauth 는 **지금 금고에 있는 토큰**(access · refresh)까지.
 *  연결 중 SDK 가 401 을 받고 토큰을 갱신하면(provider.saveTokens) 재시도 요청에는 새 access token 이 실린다 — 연결 전에 읽어 둔 값만
 *  지우면 상류가 그 요청 헤더를 에코할 때 새 토큰이 남는다. 다시 읽기가 실패하면 주입한 값만 지운다.
 */
async function secretsToScrub(injected: string | null, authProvider?: OAuthClientProvider): Promise<string[]> {
  const out: string[] = injected ? [injected] : [];
  if (authProvider) {
    const tk = await Promise.resolve().then(() => authProvider.tokens()).catch(() => undefined);
    for (const s of [tk?.access_token, tk?.refresh_token]) if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

// scope fail-closed 판정(#746 P2, B19 동형) — 미지정/무효/admin·runtime scope 는 프록시 등록 제외(기본 노출 금지). 순수, 테스트용 export.
export function proxyScopeAllowed(scope: string | null | undefined): boolean {
  return !!scope && isScope(scope) && CALLABLE_SCOPES.has(scope);
}

// 프록시 툴 이름 — ext__<server>__<tool>, MCP 허용 문자만·128자 상한. 순수, 테스트용 export.
export function proxyToolName(serverName: string, toolName: string): string {
  return `${NS}${serverName}__${toolName}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);
}

// per-tool 등급 휴리스틱(#746) — read 동사=L0(조회) / write·mutate 동사=L2(집행) / 나머지=서버 기본. 관리자 per-tool 오버라이드는 후속.
//  ambiguous 는 안전측(L2)으로: WRITE 먼저 검사. AWS MCP 처럼 read+write 섞인 상류에서 describe 는 자유, put/delete 는 컨펌.
// 동사 매칭은 이름 '세그먼트' 경계 기준 — 상류가 네임스페이스 접두를 붙이는 흔한 패턴(notion-create-pages,
//  github_create_issue, slack.postMessage)이라 ^앵커면 접두 뒤 동사를 놓쳐 전부 서버기본 등급으로 오분류된다
//  (쓰기 툴이 L0 로 새 P2 컨펌 우회). 시작 또는 구분자(-_.:/ 공백) 뒤의 동사를 잡는다. WRITE 를 먼저 검사(안전측).
const WRITE_VERBS = /(?:^|[-_.:/ ])(create|put|delete|del|update|modify|set|add|remove|attach|detach|start|stop|terminate|reboot|run|apply|deploy|invoke|send|post|tag|untag|enable|disable|reset|register|deregister|associate|disassociate|authorize|revoke|grant|cancel|restore|copy|import|upload|write|patch|replace|move|rename|purge|drain|duplicate|archive|trash|insert|append)/i;
const READ_VERBS = /(?:^|[-_.:/ ])(describe|list|get|read|search|lookup|query|scan|head|batch_?get|select|fetch|show|view|count|export|download|retrieve)/i;
export function classifyToolLevel(name: string, dflt: "L0" | "L1" | "L2"): "L0" | "L1" | "L2" {
  const n = String(name || "");
  if (WRITE_VERBS.test(n)) return "L2"; // 안전측 우선
  if (READ_VERBS.test(n)) return "L0";
  return dflt;
}

// 상류 접속 — SSRF-안전 fetch + StreamableHTTP + (택1) 정적 인증 헤더(bearer) 또는 OAuthClientProvider(oauth). 호출자가 close 책임.
//  운영자 명시 내부 host(allowed_internal_hosts) 외의 사설/메타데이터/게이트웨이 자기자신은 makeSsrfFetch 가 차단.
async function connectUpstream(url: string, opts: { singleCall?: boolean; headers?: Record<string, string>; authProvider?: OAuthClientProvider; sigv4?: { creds: AwsCreds; region: string; service: string } }): Promise<Client> {
  const cfg = await getRuntimeConfig().catch(() => null);
  const selfHosts: string[] = [];
  try { const p = await getOrgProfile(); if (p.gateway_url) selfHosts.push(new URL(p.gateway_url).hostname.toLowerCase()); }
  catch { /* 프로필 없음 — selfHosts 비움 */ }
  let connected = false;
  const ssrfFetch = makeSsrfFetch({ allowedInternalHosts: cfg?.allowed_internal_hosts ?? [], selfHosts, timeoutMs: CALL_TIMEOUT_MS,
    singlePost: opts.singleCall ? () => connected : undefined });
  // sigv4(aws): SSRF-안전 fetch 를 SigV4 서명으로 감싼다(서명 → 가드 → connect). 그 외는 ssrf fetch 직접.
  const fetchFn = opts.sigv4 ? makeSigv4Fetch({ creds: opts.sigv4.creds, region: opts.sigv4.region, service: opts.sigv4.service, inner: ssrfFetch }) : ssrfFetch;
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: opts.headers ?? {} },
    fetch: fetchFn,
    ...(opts.authProvider ? { authProvider: opts.authProvider } : {}), // oauth: SDK 가 tokens()/refresh 를 provider 로 관리
  });
  const client = new Client({ name: "lively-gateway-proxy", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  connected = true;
  return client;
}

/**
 * 새로고침 진단 탐침을 어디로 보내나(#5806, 순수 — 테스트용 export). 탐침은 자격을 `Bearer` 로 싣는다.
 *  · SigV4 — 아무 탐침도 없다. 그 «자격» 은 AWS 비밀 키라 어디에도 싣지 않는다(서명에만 쓴다).
 *  · 서버 주소로 보내는 탐침(url) — 정적 토큰(인증 방식 비어 있음 · bearer)일 때만. 그 토큰은 연결 때 이미 같은 주소로 간다.
 *    oauth 는 SDK 가 토큰을 다룬다 — 진단이 따로 실어 보내지 않는다.
 *  · 구글 Gmail 진단(gmail) — 서버 이름이 google-gmail 일 때만, 구글의 고정 주소(gmail.googleapis.com)로만 간다(그 토큰의 원래 받는 곳).
 *  · 자격이 없으면 아무것도 없다.
 */
export function diagProbePlan(server: { name: string; auth_mode: McpServerRow["auth_mode"] }, secret: string | null): { url: boolean; gmail: boolean } {
  if (!secret || server.auth_mode === "sigv4") return { url: false, gmail: false };
  const gmail = server.name === "google-gmail";
  const isStatic = server.auth_mode == null || server.auth_mode === "bearer";
  return { url: isStatic && !gmail, gmail };
}

// 발행/새로고침 — 상류 tools/list 를 캡처해 스냅샷으로 저장(핀). 인증은 조직(gateway) 자격으로(목록은 계약이라 신원 무관, 있으면 사용).
export async function refreshProxySnapshot(name: string, actor?: string): Promise<{ count: number; gmailWriteProbe?: string }> {
  const server = await getMcpServer(name);
  if (!server) throw new Error(`MCP 서버 없음: ${name}`);
  if (server.mode !== "proxy") throw new Error(`'${name}' 은 proxy 모드가 아닙니다`);
  // 도구 목록 갱신도 외부 호출이다. 사용자 자격을 읽거나 서버의 쓰기 지원을 확인하기 전에 막는다.
  if (appOfMcpServer(server.name)) await optionalAppGate.assertConnect();
  if (server.transport !== "http" || !server.url) throw new Error("proxy 는 http(원격) + url 이 필요합니다");
  const headers: Record<string, string> = {};
  let gwSecret: string | null = null;
  let authProvider: OAuthClientProvider | undefined;
  let sigv4: { creds: AwsCreds; region: string; service: string } | undefined;
  if (server.auth_mode === "sigv4") {
    // aws: 목록 캡처도 서명 필요 — 새로고침 주체(actor) STS 자격으로. role 미등록/베이스 자격 없으면 명확히 실패.
    if (!actor) throw new Error("AWS(SigV4) 프록시 새로고침은 멤버 신원이 필요합니다.");
    const m = await assumeMemberRole(actor, server.auth_scope_key ?? "");
    sigv4 = { creds: m.creds, region: m.region, service: m.service };
    gwSecret = m.creds.secretAccessKey;
  } else if (server.auth_mode === "oauth" && server.auth_kind) {
    // oauth: 목록 캡처에도 유효 토큰 필요 — 새로고침 주체(actor)의 개인 OAuth 로. 미연결이면 SDK 401→헤드리스 실패 전에 친절히 차단.
    //  actor 는 이중 역할: (1) 감사상의 새로고침 수행자, (2) 그 개인 토큰을 쓸 memberId — 관리자가 직접 연결해야 OAuth 서버를 새로고침 가능(의도).
    if (!actor) throw new Error("OAuth 프록시 새로고침은 연결된 멤버 신원이 필요합니다(먼저 커넥트).");
    const provider = await providerForServer(actor, server, actor);
    const tk = await provider.tokens();
    if (!tk) throw new Error(`'${name}' OAuth 미연결(${actor}) — me_oauth_connect 로 먼저 인증 후 새로고침하세요.`);
    authProvider = provider; gwSecret = tk.access_token ?? null;
  } else if (server.auth_kind) {
    const gw = await getMemberSecret(GATEWAY_OWNER, server.auth_kind, server.auth_scope_key ?? "");
    if (gw?.secret) { gwSecret = gw.secret; Object.assign(headers, buildProxyAuthHeaders(gw.meta, gw.secret).headers); }
  }
  const probe = diagProbePlan(server, gwSecret);   // #5806 — 진단 탐침이 자격을 어디로 싣는지는 이 한 판정이 정한다
  let client: Client;
  try { client = await connectUpstream(server.url, { headers, authProvider, sigv4 }); }
  catch (err) { throw upstreamCallError(err, await secretsToScrub(gwSecret, authProvider)); }
  try {
    const { tools } = await client.listTools(undefined, { timeout: CALL_TIMEOUT_MS });
    const snap: ProxyTool[] = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
    await setMcpToolsSnapshot(name, snap, actor);
    // gmail create_draft "caller does not have permission" 규명(임시 진단): scope(compose)는 충분(구글 문서)한데 거부 →
    //  gmail MCP 가 하위 Gmail API 에러를 삼킨다. Gmail API 직접 drafts.create(dummy)로 구글 표준 error(reason) 확보.
    let gmailWriteProbe: string | undefined;
    if (probe.gmail) {
      try {
        const raw = Buffer.from("To: probe@example.com\r\nSubject: lively-write-probe\r\n\r\nprobe", "utf8").toString("base64url");
        // gwSecret 은 auth() 갱신 전 캡처본(만료 가능 → 401 오염) → listTools 로 auth() 가 갱신한 vault 토큰을 다시 읽어 프로빙.
        const freshTok = (await authProvider?.tokens())?.access_token ?? gwSecret;
        const wr = await makeSsrfFetch({ allowedInternalHosts: [], selfHosts: [], timeoutMs: CALL_TIMEOUT_MS })(
          "https://gmail.googleapis.com/gmail/v1/users/me/drafts",
          { method: "POST", headers: { authorization: `Bearer ${freshTok}`, "content-type": "application/json" }, body: JSON.stringify({ message: { raw } }) },
        );
        const wb = await wr.text();
        gmailWriteProbe = `Gmail API 직접 drafts.create → status=${wr.status} body=${wb.slice(0, 600)}`;
      } catch (e) { gmailWriteProbe = `write probe 실패: ${(e as Error).message}`; }
    }
    return { count: snap.length, gmailWriteProbe };
  } catch (err) {
    const code = (err as { code?: unknown }).code; // StreamableHTTPError.code = 상류 HTTP status(진단)
    const pfx = (typeof code === "number" || typeof code === "string") ? `[HTTP ${code}] ` : "";
    // 진단(#746 gmail 403): SDK 는 403 의 WWW-Authenticate(구글이 요구하는 scope 등)를 삼킨다. 상류가 403 이고
    //  토큰이 있으면 게이트웨이가 직접 tools/list 를 한 번 더 쳐서 그 응답 헤더/본문 앞부분을 캡처(원인 규명용).
    let diag = "";
    if (code === 403 && gwSecret && (probe.gmail || probe.url)) {
      try {
        const probeFetch = makeSsrfFetch({ allowedInternalHosts: [], selfHosts: [], timeoutMs: CALL_TIMEOUT_MS });
        if (probe.gmail) {
          // gmail MCP 껍데기는 하위 Gmail API 에러를 표준 error 로 안 노출(tools result + status 만) →
          //  Gmail API(gmail.googleapis.com) 를 게이트웨이 토큰으로 직접 호출해 구글 표준 error 원문을 확보한다.
          //  reason=SERVICE_DISABLED(프로젝트 API 미활성) vs PERMISSION_DENIED(org 정책) 판별용.
          const pr = await probeFetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
            method: "GET", headers: { authorization: `Bearer ${gwSecret}`, accept: "application/json" },
          });
          const body = await pr.text();
          diag = ` [Gmail API 직접(users.getProfile) status=${pr.status} body=${body.slice(0, 800)}]`;
        } else {
          //  정적 토큰일 때만 여기 온다(diagProbePlan) — 그 토큰은 연결 때 이미 같은 주소로 간다.
          const pr = await probeFetch(server.url, {
            method: "POST",
            headers: { authorization: `Bearer ${gwSecret}`, "content-type": "application/json", accept: "application/json, text/event-stream", cookie: "probe=1" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          });
          const body = await pr.text();
          let parsed = "non-json";
          try {
            const j = JSON.parse(body) as { error?: unknown; result?: unknown };
            parsed = j?.error ? ("error=" + JSON.stringify(j.error).slice(0, 600)) : (j?.result ? "result(tools)-no-error" : "neither");
          } catch { /* non-json */ }
          diag = ` [probe status=${pr.status} bodyLen=${body.length} ${parsed} | bodyHead=${body.slice(0, 400)}]`;
        }
      } catch (e) { diag = ` [probe 실패: ${(e as Error).message}]`; }
    }
    throw new Error(redactSecrets(pfx + (err as Error).message + diag, await secretsToScrub(gwSecret, authProvider))); // 상류 에러 본문에 gateway 자격(· 연결 중 갱신된 oauth 토큰) 에코 방지
  } finally {
    await client.close().catch(() => { /* */ });
  }
}

// 이 프록시가 '대화 시스템'인가 — 판별은 channel-enforce 로 옮겼다(#1881: B 어댑터와 공유). 재수출은 기존 호출자 보호.
export { channelSystemOf };

// tools/call 프록시 — per-member 자격 해소·주입 → 상류 호출 → (옵션) 응답 PII 스크럽 + 주입자격 리터럴 스크럽. 통제는 등록 핸들러(scope)가 선행.
//  #1226 채널 정책도 여기서 집행한다 — callProxyTool·등록 핸들러가 전부 이 함수를 지나므로 A 어댑터에선 우회로가 없는 유일한 자리.
//  집행 순서(사전 게이트 → 상류 → 사후 필터)는 channel-enforce 가 정의하고 http_proxy(dynamic-tools)와 **같은 함수**를 쓴다(#1881).
async function callUpstream(server: McpServerRow, toolName: string, args: Record<string, unknown>, callerId: string | null, level?: "L0" | "L1" | "L2", opts?: { skipPii?: boolean; collect?: boolean; call?: ProxyCall }): Promise<{ content: unknown[]; isError: boolean }> {
  if (!server.url) throw new Error("proxy url 미설정");
  const effLevel = level ?? server.level; // per-tool 등급 우선(없으면 서버 기본) — 폴백 정책 결정

  //  (#5999 결정 4) 이 사람이 이 앱의 «내 계정으로 직접 사용» 을 꺼 두었으면 내보내지 않는다. 수집용 대리 호출은 보지 않는다
  //   (수집은 이 스위치와 무관하다 — callProxyToolForCollect).
  // 웍스에서 가져오기를 끈 경우에는 구성원 개인 스위치와 별개로 수집도 중단한다.
  if (opts?.collect || appOfMcpServer(server.name)) await optionalAppGate.assertConnect();
  if (callerId && !opts?.collect) {
    const app = appOfMcpServer(server.name);
    if (!(await memberToolsAllowed(callerId, app))) return { content: [{ type: "text", text: toolsOffMessage(app!) }], isError: true };
  }

  // ── 채널별 개인 열람/발송 정책(#1226 · 기본값 #1262) ── ① 인자 게이트. 조회 실패는 fail-closed(에러).
  const pre = await channelPreCheck({ callerId, system: channelSystemOf(server), toolName, level: effLevel, args });
  if (!pre.ok) {
    // 게이트 자체를 못 연 것(설정 조회 실패)과 정책 거부를 구분한다 — 전자는 예외(종전 동작), 후자는 isError 응답.
    if (pre.reason.startsWith("채널 허용 설정을 확인하지 못해")) throw new Error(pre.reason);
    return { content: [{ type: "text", text: pre.reason }], isError: true };
  }
  const enforcement = pre.enf;

  const headers: Record<string, string> = {};
  let authProvider: OAuthClientProvider | undefined;
  let sigv4: { creds: AwsCreds; region: string; service: string } | undefined;
  let injectedSecret: string | null = null; // 응답/에러 에코 스크럽용(정적토큰·access_token·SigV4 시크릿키)
  if (server.auth_mode === "sigv4") {
    // aws: 항상 per-user(요청자 STS 단기자격으로 서명, RoleSessionName=요청자). role 은 org_credential(aws_role_arn).
    if (!callerId) throw new Error("AWS(SigV4) 커넥터는 개인 신원이 필요합니다.");
    const m = await assumeMemberRole(callerId, server.auth_scope_key ?? "");
    sigv4 = { creds: m.creds, region: m.region, service: m.service };
    injectedSecret = m.creds.secretAccessKey; // 서명키 응답/에러 에코 방지
  } else if (server.auth_mode === "oauth" && server.auth_kind) {
    // oauth: 항상 per-user(통합 폴백 없음 — 토큰은 개인 소유). 미연결이면 커넥트 안내. 자동 refresh 는 SDK 가 provider 로 수행.
    if (!callerId) throw new Error("OAuth 커넥터는 개인 연결이 필요합니다('내 자격'에서 커넥트).");
    const provider = await providerForServer(callerId, server);
    const tk = await provider.tokens();
    if (!tk) throw new Error(`'${server.auth_kind}' OAuth 미연결 — me_oauth_connect 로 먼저 인증하세요.`);
    authProvider = provider; injectedSecret = tk.access_token ?? null;
  } else if (server.auth_kind) {
    // 등급(툴별)이 폴백 정책을 정한다: L2(집행)=per-user 필수(통합 폴백 금지) / 그 외=통합 폴백 허용(비-PII read).
    const resolved = await resolveMemberSecret(callerId, server.auth_kind, { scopeKey: server.auth_scope_key ?? "", allowFallback: proxyAuthFallback(effLevel) });
    if (!resolved || !resolved.secret) {
      throw new Error(`자격 없음 — 이 커넥터는 '${server.auth_kind}' 자격이 필요합니다('내 자격'에 등록${proxyAuthFallback(effLevel) ? " 또는 관리자 통합 자격" : "(L2: 개인 자격 필수)"}).`);
    }
    injectedSecret = resolved.secret;
    Object.assign(headers, buildProxyAuthHeaders(resolved.meta, resolved.secret).headers);
  }
  let client: Client;
  const singleCall = !!opts?.call?.run?.execution && effLevel !== "L0";
  try { client = await connectUpstream(server.url, { headers, authProvider, sigv4, singleCall }); }
  catch (err) { throw upstreamCallError(err, await secretsToScrub(injectedSecret, authProvider)); }
  try {
    const send = () => client.callTool({ name: toolName, arguments: args ?? {} }, undefined, { timeout: CALL_TIMEOUT_MS });
    const res = effLevel !== "L0"
      ? await externalWrite(opts?.call, proxyToolName(server.name, toolName), args, send, r => r.isError !== true)
      : await send();
    let content = (res.content as unknown[]) ?? [];
    // 채널 정책 2차 방벽(#1226 · #1262) — ② 응답 필터. ⚠ PII 스크럽·자격 스크럽보다 **먼저**(구조 보존). 규칙은 channel-enforce.
    content = await channelPostFilter(enforcement, toolName, content);
    // 응답 text 블록: 주입 자격 리터럴 스크럽(항상 — oauth 는 연결 중 갱신된 토큰까지) + (옵션) 비정형 PII 마스킹(#746 P3). 구조는 보존.
    const secrets = await secretsToScrub(injectedSecret, authProvider);
    content = content.map((b) => {
      const blk = b as { type?: string; text?: string };
      if (!blk || blk.type !== "text" || typeof blk.text !== "string") return b;
      let text = redactSecrets(blk.text, secrets);
      if (server.pii_scrub && !opts?.skipPii) text = scrubPii(text).text;
      return { ...blk, text };
    });
    return { content, isError: res.isError === true };
  } catch (err) {
    throw upstreamCallError(err, await secretsToScrub(injectedSecret, authProvider));
  } finally {
    await client.close().catch(() => { /* */ });
  }
}

/**
 * 상류 호출(initialize·tools/call) 예외를 다시 던질 형태로 바꾼다. 상류 에러 본문에 주입 자격이 에코되지 않게 스크럽하고
 *  (SDK 는 응답 body 를 에러메시지에 그대로 싣는다) 상류 HTTP status 를 `[HTTP n]` 으로 붙인다. UnauthorizedError 는 감싸지 않고
 *  메시지만 스크럽한 새 인스턴스로 바꾼다 — 일반 Error 로 감싸면 타입이 사라져 [proxyCallFailureText] 가 재연결 안내를 못 붙인다.
 *  지울 자격은 하나 또는 여러 개(oauth 는 연결 중 갱신된 토큰까지 — secretsToScrub).
 */
export function upstreamCallError(err: unknown, injectedSecret: string | null | readonly string[]): Error {
  const secrets = typeof injectedSecret === "string" || injectedSecret === null ? [injectedSecret] : injectedSecret;
  if (err instanceof UnauthorizedError) return new UnauthorizedError(redactSecrets(err.message, secrets));
  const code = (err as { code?: unknown }).code; // StreamableHTTPError.code = 상류 HTTP status(진단)
  const pfx = (typeof code === "number" || typeof code === "string") ? `[HTTP ${code}] ` : "";
  return new Error(redactSecrets(pfx + (err instanceof Error ? err.message : String(err)), secrets));
}

/**
 * 프록시 툴 호출 실패 문구. oauth 서버의 인증 실패면 다시 연결하는 법을 붙인다(SDK 는 갱신 거절에 "Unauthorized" 만 싣는다).
 *  callUpstream 은 [upstreamCallError] 를 거친 형태로 던지고, 그 밖의 호출자는 SDK 예외(StreamableHTTPError 는 code 에 status)를
 *  그대로 줄 수 있어 타입·code·`[HTTP 401]` 접두를 모두 본다.
 */
export function proxyCallFailureText(server: Pick<McpServerRow, "name" | "auth_mode">, err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const text = `프록시 호출 실패: ${msg}`;
  const authFailed = err instanceof UnauthorizedError || (err as { code?: unknown })?.code === 401 || /^\[HTTP 401\]/.test(msg);
  if (server.auth_mode !== "oauth" || !authFailed) return text;
  return `${text}\n${server.name} 인증이 거절됐습니다. 연결이 만료됐을 수 있으니 me_oauth_connect {server: "${server.name}"} 로 다시 연결한 뒤 같은 요청을 다시 하세요. 이미 연결됨으로 나오면 me_oauth_disconnect 로 끊고 다시 연결하세요. 그래도 같으면 관리자에게 알려 주세요.`;
}

// 이름으로 프록시 호출(등록 핸들러·테스트 공용) — getMcpServer + callUpstream. scope 게이트는 등록 핸들러가 담당.
export async function callProxyTool(serverName: string, toolName: string, args: Record<string, unknown>, callerId: string | null): Promise<{ content: unknown[]; isError: boolean }> {
  const server = await getMcpServer(serverName);
  if (!server || server.mode !== "proxy") throw new Error(`proxy MCP 서버 없음: ${serverName}`);
  return callUpstream(server, toolName, args, callerId);
}

/**
 * (#5999) 수집용 대리 호출 — MCP 수집 드라이버(connectors/generic/mcp-driver.ts)가 부른다.
 *  callProxyTool 과 같은 길(그 구성원의 연결 · 토큰 갱신 · 채널 정책 · 주입 자격 지우기)이되 **개인정보 가리기는 하지 않는다** —
 *  세션 도구는 모델에게 가는 글이라 가리지만, 수집은 원문을 자료로 남기는 일이다(다른 수집기도 원문을 남기고 시크릿만 지운다).
 *  가린 글을 저장하면 같은 문서가 수집 경로에 따라 다른 본문이 된다.
 */
export async function callProxyToolForCollect(serverName: string, toolName: string, args: Record<string, unknown>, callerId: string | null): Promise<{ content: unknown[]; isError: boolean }> {
  const server = await getMcpServer(serverName);
  if (!server || server.mode !== "proxy") throw new Error(`proxy MCP 서버 없음: ${serverName}`);
  return callUpstream(server, toolName, args, callerId, undefined, { skipPii: true, collect: true });
}

/**
 * 이 신원이 지금 쓸 수 있는 외부 도구 서버의 도구(#6666 · #6818) — dynamic-tools.sharedAppTools 와 같은 뜻이고, 자격도 부를 때(callUpstream)와 같은 자로 잰다.
 *  사람마다 로그인하는 서버(oauth)는 그 에이전트의 이름으로 연결해 둔 때만이다. 사람의 단기 자격으로 서명하는 서버(sigv4)는 뺀다.
 */
export async function sharedServerTools(as: { kind: "member" | "agent"; memberId: string }, o: { only?: string; reads?: boolean } = {}): Promise<SharedTool[]> {
  if (o.only && !o.only.startsWith(NS)) return [];
  const out: SharedTool[] = [];
  for (const srv of await directProxyServers()) {
    const oauth = srv.auth_mode === "oauth" && !!srv.auth_kind;
    if (!proxyScopeAllowed(srv.scope) || srv.auth_mode === "sigv4" || (oauth && as.kind === "member")) continue;
    const tools = (srv.tools_snapshot ?? []).filter((t) => typeof t?.name === "string").map((t) => ({ name: proxyToolName(srv.name, t.name), title: `${srv.name}: ${t.name}`, level: classifyToolLevel(t.name, defaultLevelOf(srv)) }))
      .filter((t) => (!o.only || t.name === o.only) && (!o.reads || t.level === "L0"));
    if (!tools.length) continue;
    const add = (xs: typeof tools): void => { out.push(...xs.map((t) => ({ name: t.name, title: t.title, scope: srv.scope as string, need: needForExternalTool(srv.scope as Scope, t.level), reads: t.level === "L0" }))); };
    //  자격 하나를 읽지 못했다고 실행 전체가 멈추지 않게 — 그 서버의 도구만 빠진다.
    try {
      if (oauth) { if (await hasServerLogin(as.memberId, srv)) add(tools); continue; }
      const s = srv.auth_kind ? await resolveMemberSecret(as.memberId, srv.auth_kind, { scopeKey: srv.auth_scope_key ?? "", allowFallback: true }) : null;
      if (!srv.auth_kind) add(tools);
      else if (s?.secret && s.owner === GATEWAY_OWNER) add(tools.filter((t) => proxyAuthFallback(t.level)));
      else if (s?.secret && as.kind === "agent") add(tools);
    } catch (err) { logger.warn({ server: srv.name, err: (err as Error)?.message }, "외부 도구 서버의 자격을 읽지 못해 이 실행의 도구에서 뺀다"); }
  }
  return out;
}
/** 이 서버의 도구 가운데 바깥에 쓰는 것의 수 — 공용 계정으로는 부르지 못한다(proxyAuthFallback). */
export const serverWrites = (srv: McpServerRow): number =>
  (srv.tools_snapshot ?? []).filter((t) => typeof t?.name === "string" && !proxyAuthFallback(classifyToolLevel(t.name, defaultLevelOf(srv)))).length;
// 수집 전용 호출과 사내 서버는 이 스위치와 무관하다.
async function directProxyServers() {
  const servers = await listProxyServers();
  if (!servers.some(s => appOfMcpServer(s.name)) || await optionalAppGate.connectOn()) return servers;
  return servers.filter(s => !appOfMcpServer(s.name));
}

/** 배정 시 이름 충돌을 막고 기존 제외 설정을 고칠 수 있도록, 등록 이름은 가져오기를 꺼도 유지한다. */
export async function proxiedToolNames(): Promise<string[]> {
  return (await listProxyServers()).flatMap((srv) => (srv.tools_snapshot ?? []).filter((t) => typeof t?.name === "string").map((t) => proxyToolName(srv.name, t.name)));
}
const defaultLevelOf = (srv: McpServerRow): "L0" | "L1" | "L2" => (srv.level === "L0" || srv.level === "L1" || srv.level === "L2" ? srv.level : "L1");

// buildServer 후 호출 — pinned 스냅샷의 툴을 네임스페이스 붙여 /mcp 에 등록. fail-open(실패해도 게이트웨이 동작).
export async function registerProxiedMcpTools(server: McpServer): Promise<void> {
  let servers: McpServerRow[];
  try { servers = await directProxyServers(); }
  catch (err) { logger.warn({ err }, "프록시 MCP 로드 실패 — 프록시 없이 진행"); return; }
  for (const srv of servers) {
    // scope fail-closed(#746 P2, B19 동형) — 미지정/무효/admin·runtime scope 는 등록 제외(기본 'items' 로 전체 표면 노출 금지).
    if (!proxyScopeAllowed(srv.scope)) {
      logger.warn({ server: srv.name, scope: srv.scope }, "허용되지 않은 호출 scope 의 프록시 MCP — 등록 제외(scope 미지정/무효)");
      continue;
    }
    const callScope = srv.scope as Scope;   // proxyScopeAllowed 가 방금 isScope 로 확인했다
    const serverDefault = defaultLevelOf(srv);
    for (const tool of (srv.tools_snapshot ?? [])) {
      if (!tool || typeof tool.name !== "string") continue;
      const toolName = proxyToolName(srv.name, tool.name);
      const shape = jsonSchemaToZodShape(tool.inputSchema);
      const toolLevel = classifyToolLevel(tool.name, serverDefault); // per-tool 등급(휴리스틱)
      // 감사로그 인자 정책 신고(#1082) — 이 툴은 조직 밖으로 나간다. 등록 실패해도 신고는 남는데(아래 catch),
      //  그 방향이 '값 미저장' 이라 안전측이다. 등급(classifyToolLevel)처럼 상류 이름을 추측하지 않고 서버 설정을 그대로 쓴다.
      markExternalTool(toolName, srv.log_args);
      try {
        server.registerTool(
          toolName,
          {
            title: `${srv.name}: ${tool.name}`, description: tool.description || `${srv.name} 프록시 툴`, inputSchema: shape,
            // L0=읽기전용(자유), L2=파괴적(하네스 실행 전 컨펌). 하네스 auto-approve/컨펌 UX 가 이 힌트를 본다.
            annotations: { readOnlyHint: toolLevel === "L0", destructiveHint: toolLevel === "L2" },
          },
          async (args: Record<string, unknown>, extra: unknown) => {
            const u = resolveUser(extra);
            requireNeed(u, needForExternalTool(callScope, toolLevel), callScope);   // 권한 게이트(#5799 — 외부 앱 · 조회 등급은 보기로 충분)
            await requireMcpTool(u, toolName, { args, writes: toolLevel !== "L0" });   // #1780: 앱 세션이면 ext_tools allowlist 로 축소(일반 세션 통과)
            try {
              const r = await callUpstream(srv, tool.name, args ?? {}, u.userId, toolLevel, { call: { run: u.run, extra } });
              return { content: r.content as never, isError: r.isError }; // 상류 content 는 임의 구조 — SDK 블록 유니온으로 정적 검증 불가
            } catch (err) {
              const msg = (err as Error).message; // callUpstream 에서 주입 자격은 이미 스크럽됨
              logger.warn({ tool: toolName, err: msg }, "프록시 MCP 호출 실패");
              return { content: [{ type: "text" as const, text: proxyCallFailureText(srv, err) }], isError: true };
            }
          },
        );
      } catch (err) {
        // 이름 충돌 등 한 툴 등록 실패가 나머지 등록을 막지 않게(리뷰) — 이 툴만 건너뛴다.
        logger.warn({ tool: toolName, err: (err as Error).message }, "프록시 툴 등록 실패 — 이 툴만 건너뜀");
      }
    }
  }
}
