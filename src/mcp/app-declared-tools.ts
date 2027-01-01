// 앱이 선언한 MCP 도구를 게이트웨이 /mcp 에 올리고 부른다(#5050 앱 v2-40) — 보는 사람의 판으로, 요청마다.
//  배선: boot/mcp-transport.ts buildRegisteredServer 가 동적(http_proxy) · 프록시 MCP 도구 다음에 부른다(그래서 이름이 겹치면 그쪽이 이긴다).
//  선언 · 설치 검사 · 표시는 apps/app-mcp-decl.ts, 실행기는 apps/app-mcp-executors.ts, DB 읽기는 apps/app-mcp-store.ts.
//  명세: 지식 app-declared-mcp-tools-spec-v1 §4 등록 · §5 실행 · §6 권한 · §13 결정(상민 2026-10-28).
//
//  ── 누구에게 무엇이 보이나(목록) ────────────────────────────────────────────────────────────
//   · 세션 머리글 없는 연결(claude.ai · 데스크톱 · Claude Code 의 OAuth 연결)에서도 똑같이 — 라이블리 세션 · 앱 서버가 필요 없다.
//   · 앱: 켜짐 · 기본 앱 아님 · 빈 예약 아님 · 목록에 서는 앱(listsAppFor — 남이 만드는 나만 보는 앱은 관리자에게도 안 선다). 판정은 appToolsHolder 하나.
//   · 판: 그 사람이 보는 판(visibility.appViewFor) — 초안을 고친 사람은 초안의 도구, 나머지는 공개 판의 도구. org_app.manifest 를 바로 안 읽는다.
//   · 동의한 앱의 도구는 앱이 쓴 설명 · 입력 그대로, 동의 전에는 게이트웨이가 쓴 한 줄 설명 · 빈 입력(apps/app-mcp-decl.ts consentPresentation).
//   · 읽기 전용 연결(x-lively-mode=readonly)은 L0 만. 인코그니토는 부르는 쪽이 아예 안 부른다. 앱 토큰 · 앱 서버 주체 · scope memory 없는 토큰엔 안 올린다(★5).
//   · 실행기가 없는 kind(새 코어에서 깔고 되돌린 앱)는 올리지 않는다. 실행기가 하나도 없는 코어는 DB 도 안 본다.
//  ── 부르기(목록은 표시일 뿐 — 판정은 부를 때 처음부터 다시) ───────────────────────────────────
//   ① 토큰(앱 토큰 아님 · scope memory) ② 앱이 지금도 켜져 있고 이 사람의 목록에 서는가 ③ 그 사람의 판에 이 도구가 있고 약속 지문이 목록 때와 같은가
//   (sessioned 모드에서만 걸린다 — apps/app-mcp-decl.ts «약속 지문») ④ 읽기 전용 연결이면 L0 만 ⑤ 동의 — 없으면 동의 주소와 함께 거절(★3)
//   ⑥ 구성원 ⑤b 동의가 그 판의 지금 선언 전체를 덮나 — 못 덮으면(앱이 동의 뒤에 권한을 넓혔다) 덮지 못한 것 · 동의 주소와 함께 거절(#1644)
//   ⑦ 그 판의 입력 스키마로 인자 검사 ⑧ 실행기. 오류는 전부 도구 오류(isError)로 돌려주고 호출 기록(mcp_call_log)엔 그 앱으로 남는다.
import { z } from "zod";

import { requireMcpTool } from "../apps/principal.js";
import { toolAllowed } from "../apps/grant.js";
import { requestKeyFromMcp, requestOnce, resolveRequestKey } from "../capabilities/request-once.js";
import { requireSessionWriter } from "../sessions/session-identity-guard.js";
import { forbiddenToolsFor } from "../org/store/harness-rules.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { resolveUser, type LivelyUser } from "../context.js";
import { permits } from "../auth/permissions.js";
import { appInstallations, getActiveGrant, listActiveGrants } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { currentTenant } from "../org/tenant-context.js";
import { TOOL_APP_META_KEY } from "../org/policies/tool-log.js";
import { sessionFromExtra } from "../org/auth/agent-identity.js";
import { viewAppFor } from "../apps/app-view.js";
import { appViewFor, listsAppFor, isEmptyDraftApp, addressVariantFor, type AppVisState, type Viewer } from "../apps/visibility.js";
import { isBuiltinSource } from "../apps/store-ddl.js";
import { appToolRelease, appMcpToolsOf, appMcpToolContract, consentPresentation, appConsentUrl, renderToolResultText, appLabel, wellFormedText, type AppMcpToolDecl } from "../apps/app-mcp-decl.js";
import { appMcpExecutor, appMcpExecutorKinds } from "../apps/app-mcp-executors.js";
import { listMcpToolApps, type McpToolAppRow } from "../apps/app-mcp-store.js";
import { CONSENT_REQUIRED } from "../apps/app-consent.js";
import { describeGrantGap, grantableOf, grantGap, grantGapEmpty } from "../apps/grant.js";
import { isScope } from "../auth/scopes.js";
import { jsonSchemaToZodShape } from "./json-schema.js";
import { gatewayUrl } from "../gateway-url.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";

/** 앱 도구를 부르는 데 토큰이 가져야 하는 scope — 조직 콘텐츠(지식 · 과업 · 자료)와 같은 축(docs/architecture.ko.md · 명세 §6). */
export const APP_MCP_CALL_SCOPE = "memory";
/** 같은 것의 새 요구(#5799) — «맥락» 고치기. 새 권한이 실린 주체는 이것으로, 옛 scope 만 가진 주체는 위 이름으로 잰다(permits). */
export const APP_MCP_CALL_NEED = { perm: "content", level: "write" } as const;

interface ToolText { type: "text"; text: string }
interface ToolResult { content: ToolText[]; isError?: boolean; _meta?: Record<string, unknown>; [k: string]: unknown }

//  글에 실행기 · 앱이 정한 글자가 섞일 수 있다(HttpError 글 · 앱 이름) — 짝 없는 대리 글자는 걷어 싣는다.
const toolError = (text: string, code: string, extra: Record<string, unknown> = {}): ToolResult =>
  ({ content: [{ type: "text", text: wellFormedText(text) }], isError: true, _meta: { "lively/code": code, ...extra } });

const viewerOf = (u: LivelyUser): Viewer => ({ userId: u.userId, scopes: u.scopes ?? [] });

/**
 * 이 앱이 이 사람에게 도구를 내놓을 수 있는 자리인가 — 목록과 부르기가 같은 판정을 쓴다(한쪽만 바뀌어 어긋나지 않게).
 *  기본 앱(덮어쓴 것 포함) · 빈 예약 · 목록에 안 서는 앱(남이 만드는 나만 보는 앱)은 아니다. 켜짐 · 상태는 부르는 쪽이 각자 본다(목록 쿼리가 이미 거른다).
 */
export function appToolsHolder(app: AppVisState & { source: unknown; current_version_no?: number | null }, who: Viewer): boolean {
  return !isBuiltinSource(app.source) && !isEmptyDraftApp(app) && listsAppFor(app, who);
}

/** 목록에 올릴 앱 하나 — 그 사람이 보는 판의 이름표 · 선언. */
interface ListedApp { row: McpToolAppRow; title: string; decls: AppMcpToolDecl[] }

//  같은 까닭의 경고는 워크스페이스마다 한 번만 — 목록 짜기 · 등록은 MCP 요청마다 돈다(키가 1000개를 넘으면 비우고 다시 센다). 매니지드는 한 프로세스에
//   워크스페이스가 여럿이라 키와 기록에 워크스페이스를 넣는다. 키의 앱 id · 도구 이름엔 ':' 이 없다.
const warned = new Set<string>();
function warnOnce(key: string, obj: Record<string, unknown>, msg: string): void {
  const tenant = currentTenant()?.id ?? null;
  const k = `${tenant ?? "-"}:${key}`;
  if (warned.has(k)) return;
  if (warned.size > 1000) warned.clear();
  warned.add(k);
  logger.warn({ ...obj, tenant }, msg);
}

/** 이 사람의 목록에 설 앱과 도구(판정만 — 공개 판 행이 빠진 불변식 위반만 기록으로 알린다). 공개 판을 보는 앱의 선언은 row.published 에서. */
export function listedAppsFor(rows: readonly McpToolAppRow[], who: Viewer, readOnly: boolean): ListedApp[] {
  const out: ListedApp[] = [];
  for (const row of rows) {
    if (!appToolsHolder(row, who)) continue;
    const view = appViewFor(row, who);
    if (view === "none") continue;
    let mcp: unknown = row.mcp_tools;
    let title = row.title;
    if (view === "published") {
      // 공개 판이 손상된 경우 작업 중인 비공개 판으로 바꾸지 않는다.
      if (row.published) { mcp = row.published.mcp_tools; title = row.published.title || row.title; }
      else {
        warnOnce(`published:${row.id}:${row.published_version_no}`, { app: row.id, published: row.published_version_no },
          "공개 판이 없어 이 앱의 도구를 올리지 않았다(#5050 · #4667)");
        continue;
      }
    }
    const decls = appMcpToolsOf({ mcp_tools: mcp }).filter((d) => !!appMcpExecutor(d.run.kind) && (!readOnly || d.level === "L0"));
    if (decls.length) out.push({ row, title, decls });
  }
  return out;
}

export { appToolRelease as releaseOf };

export type OfferedTools = ListedApp & { agreed: boolean; release: string };
export async function availableAppTools(user: LivelyUser | undefined, readOnly: boolean): Promise<OfferedTools[]> {
  if (!user?.userId || user.appId || user.appServer || !permits(user, APP_MCP_CALL_SCOPE, APP_MCP_CALL_NEED)) return [];
  if (!appMcpExecutorKinds().length) return [];
  const rows = await listMcpToolApps();
  if (!rows.length) return [];
  const viewer = viewerOf(user);
  const listed = listedAppsFor(rows,viewer,readOnly);
  if (!listed.length) return [];
  const { sessionToolFilter } = await import("../agent-runtime/session-assets.js");
  const [grants, forbidden, permitted] = await Promise.all([
    user.run ? (await import("../v6/record/assigned-tools.js")).currentAppGrants(user) : listActiveGrants(user.userId),
    forbiddenToolsFor(user), sessionToolFilter(user),
  ]);
  const consented = new Set(Array.isArray(grants) ? grants.map(g=>g.app_id) : grants.keys());
  return listed.map(a => ({
    ...a, agreed:consented.has(a.row.id), release:appToolRelease(a.row,appViewFor(a.row,viewer) === "published"),
    decls: a.decls.filter(d => !forbidden.includes(d.name) && permitted(d.name,a.row.id) &&
      (user.toolCeiling == null || toolAllowed(user.toolCeiling,d.name))),
  })).filter(a => a.decls.length > 0 && (!user.run || a.agreed));
}

// _meta를 전달할 수 없는 도구 호출자도 재시도 번호를 직접 정할 수 있다.
// 이미 앱에서 쓰는 인자와 겹치면 그 인자를 보존하고 번호만 다른 이름으로 받는다.
export function appRequestField(decl: AppMcpToolDecl): string {
  const props = decl.input.properties;
  let field = "lively_request_id";
  if (props && typeof props === "object") {
    for (let i = 2; Object.hasOwn(props, field); i++) field = "lively_request_id_" + i;
  }
  return field;
}

/** 도구 목록은 호출 권한이 아니다. 호출할 때 동의와 적용 판을 다시 확인한다. */
export async function registerAppDeclaredTools(server: McpServer, user: LivelyUser | undefined, opts: { readOnly: boolean }): Promise<number> {
  const listed = await availableAppTools(user,opts.readOnly);
  let n = 0;
  for (const a of listed) {
    const { agreed } = a;
    for (const d of a.decls) {
      try {
        const shown = agreed ? { title: d.title ?? d.name, description: d.description } : consentPresentation(a.title, d);
        // 연결 중에 동의가 바뀔 수 있다. 앱의 인자와 요청 번호를 구별하는 이름은 등록한 판에 고정하고 동의 전에는 노출하지 않는다.
        const requestField = d.level !== "L0" ? appRequestField(d) : undefined;
        const ref: CallRef = { appId: a.row.id, release:a.release, name: d.name, contract: appMcpToolContract(d), readOnly: opts.readOnly, requestField };
        const input = jsonSchemaToZodShape(agreed ? d.input : {});
        if (agreed && requestField) input[requestField] = z.string().optional().describe(
          "변경할 때는 요청 번호가 필요합니다. 다시 보낼 때는 같은 번호를 쓰세요. 영문·숫자와 . _ : - 조합으로 128자까지 됩니다.");
        //  `as never` 둘 — inputSchema 가 갈래마다 다른 모양(zod raw shape · zod object)이라 SDK 의 제네릭 추론이 한 꼴로 못 묶는다. 값은 둘 다 SDK 가 받는 꼴이다.
        server.registerTool(d.name, {
          title: shown.title,
          description: shown.description,
          //  동의 전에는 빈 입력(무엇이든 받는다) — 인자 모양이 틀려도 «동의가 필요하다» 가 먼저 보이게. 인자 검사는 부를 때 그 판의 스키마로 한다.
          inputSchema: agreed ? input : z.object({}).passthrough(),
          annotations: { readOnlyHint: d.level === "L0", destructiveHint: false },
          _meta: { [TOOL_APP_META_KEY]: a.row.id },
        } as never, ((args: Record<string, unknown>, extra: unknown) => callAppDeclaredTool(ref, args, extra)) as never);
        n++;
      } catch (err) {
        //  같은 이름이 이미 섰다 — 빌트인 · http_proxy · 프록시 도구 · 먼저 설치된 앱이 이긴다(설치 검사 밖에서 생긴 이름 · 그 뒤에 생긴 조직 도구).
        warnOnce(`clash:${a.row.id}:${d.name}`, { app: a.row.id, tool: d.name, err: (err as Error)?.message },
          "앱 선언 도구를 올리지 못했다 — 이름이 이미 쓰였거나 선언을 읽지 못함(#5050)");
      }
    }
  }
  return n;
}

export interface CallRef { appId: string; name: string; contract: string; release?: string; readOnly: boolean; requestField?: string }

/** 부르기 — 머리말 ①~⑧. 목록 때 본 것은 이름 · 앱 · 약속 지문뿐이고 나머지는 지금 다시 읽는다. */
export async function callAppDeclaredTool(ref: CallRef, rawArgs: unknown, extra: unknown): Promise<ToolResult> {
  const user = resolveUser(extra);
  if (user.appId || user.appServer) return toolError("앱 토큰으로는 앱이 선언한 도구를 부를 수 없습니다", "app_token");
  if (!permits(user, APP_MCP_CALL_SCOPE, APP_MCP_CALL_NEED)) return toolError(`이 연결(토큰)에는 앱 도구를 부를 권한(scope '${APP_MCP_CALL_SCOPE}')이 없습니다`, "scope");
  const who = viewerOf(user);
  const gone = (): ToolResult => toolError(`앱 '${ref.appId}' 의 도구 '${ref.name}' 을(를) 지금은 쓸 수 없습니다 — 도구 목록을 다시 받아 주세요`, "tool_unavailable");

  const [installed] = await appInstallations([ref.appId]);
  if (!installed || installed.status !== "active" || !installed.enabled || !appToolsHolder(installed, who)) return gone();
  const seen = await viewAppFor(installed, who);
  if (seen.view === "none" || seen.view !== appViewFor(installed,who)) return gone();
  const decl = appMcpToolsOf(seen.app.manifest).find((d) => d.name === ref.name);
  if (!decl) return gone();
  if (appMcpToolContract(decl) !== ref.contract || (ref.release !== undefined && ref.release !== appToolRelease(installed, seen.view === "published"))) {
    return toolError(`앱 「${appLabel(seen.app.title)}」 의 도구 '${ref.name}' 선언이 바뀌었습니다 — 도구 목록을 다시 받아 확인한 뒤 다시 부르세요`, "tool_changed");
  }
  if (ref.readOnly && decl.level !== "L0") return toolError("읽기 전용 연결에서는 쓰는 도구(L1)를 부를 수 없습니다", "read_only");
  const executor = appMcpExecutor(decl.run.kind);
  if (!executor) return toolError(`이 게이트웨이는 실행기 '${decl.run.kind}' 를 모릅니다 — 관리자에게 알려 주세요`, "executor_unavailable");

  const variant = addressVariantFor(installed, who);
  const assigned = user.run ? (await (await import("../v6/record/assigned-tools.js")).currentAppGrants(user)).get(ref.appId) : null;
  if (user.run && (!assigned || assigned.assignment.release!==appToolRelease(installed,seen.view==="published"))) return gone();
  const grant = user.run ? assigned : await getActiveGrant(ref.appId, user.userId);
  if (!grant) {
    const url = appConsentUrl(await gatewayUrl().catch(() => null), ref.appId, variant);
    return toolError(
      `앱 「${appLabel(seen.app.title)}」 사용에 아직 동의하지 않았습니다 — 앱 화면에서 동의한 뒤 다시 부르세요.` + (url ? ` 동의할 곳: ${url}` : " (라이블리에서 이 앱을 열면 동의 창이 뜹니다)"),
      CONSENT_REQUIRED, url ? { "lively/consent_url": url } : {});
  }
  const member = await getMember(user.userId);
  if (!member || member.state !== "active") return toolError("이 워크스페이스의 활성 구성원만 앱 도구를 부를 수 있습니다", "member");
  //  ⑤b #1644 — 동의가 앱의 지금 선언 전체를 덮나. 앱이 동의한 뒤에 권한을 넓혔으면(예 permissions.ai_runs · scopes 에 db) 앱 서버 · 작업 AI 는
  //   그 사람의 예전 동의로 돌아 새로 얻은 권한에서 막히거나(«권한 밖») 새 기능만 조용히 빠진다(작업 AI 의 토큰 = 그 사람 ∩ 그 사람의 동의).
  //   앱 서버가 무엇을 부를지 미리 알 수 없으니 선언 전체로 보고, 덮지 못하면 실행기를 부르지 않고 동의할 곳과 함께 거절한다(작업 · 실행을 헛돌리지 않는다).
  //   구성원에게 없는 scope 는 다시 동의해도 못 얻으므로 세지 않는다. 동의 창은 선언 전체로 동의하므로 한 번 다시 동의하면 풀린다.
  const declared = grantableOf(seen.app.manifest);
  const gap = declared ? grantGap(grant, declared, (member.scopes ?? []).filter(isScope)) : null;
  if (gap && !grantGapEmpty(gap)) {
    const url = appConsentUrl(await gatewayUrl().catch(() => null), ref.appId, variant);
    return toolError(
      `앱 「${appLabel(seen.app.title)}」 의 사용 동의가 예전 범위라(동의에 없는 것: ${describeGrantGap(gap)}) 이 도구를 부르지 않았습니다 — 다시 동의한 뒤 다시 부르세요.`
        + (url ? ` 동의할 곳: ${url}` : " (라이블리에서 이 앱을 열면 동의 창이 뜹니다)"),
      CONSENT_REQUIRED, { ...(url ? { "lively/consent_url": url } : {}), "lively/missing": gap });
  }

  const parsed = z.object(jsonSchemaToZodShape(decl.input)).safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return toolError(`인자가 도구 '${ref.name}' 의 입력과 맞지 않습니다 [${first?.path.join(".") || "(전체)"}]: ${first?.message ?? "형식 오류"}`, "bad_args");
  }
  const args: Record<string, unknown> = parsed.data;

  // 같은 도구라도 호출한 실행·세션·동의가 달라질 수 있다. 조회 때의 판정을 재사용하지 않는다.
  const writes = decl.level !== "L0";
  const claimed = sessionFromExtra(extra);
  const session = user.sessionCredential?.sessionId ?? claimed;
  try {
    if (user.sessionCredential && claimed && session !== claimed) return gone();
    const { sessionToolFilter } = await import("../agent-runtime/session-assets.js");
    if (!(await sessionToolFilter(user))(ref.name,ref.appId)) return gone();
    const as = await requireMcpTool(user, ref.name, { args, writes });
    // 앱 선언 도구는 다른 사람의 자료를 빌리는 호출이 아니다.
    if (as.userId !== user.userId || as.run?.grant) return gone();
    if (session && writes) await requireSessionWriter(as.userId,session);
  } catch (e) {
    if (e instanceof HttpError) return toolError(e.message,String(e.body?.code ?? "forbidden"));
    return toolError("지금 이 도구의 권한을 확인할 수 없습니다.", "forbidden");
  }
  const nick = String(member.nickname ?? "").trim();
  const name = (member.use_nickname && nick ? nick : String(member.display_name ?? "").trim()) || member.id;
  const tokenScopes = [...(user.scopes ?? [])];
  const signal = (extra as { signal?: AbortSignal } | undefined)?.signal;
  //  진행 알림 — 부른 쪽이 progressToken 을 실었을 때만(MCP 진행 규약). 무상태 /mcp 는 답을 SSE 로 흘리므로 기다리는 동안 알림이 먼저 나간다.
  const { _meta: reqMeta, sendNotification } = (extra ?? {}) as { _meta?: { progressToken?: unknown }; sendNotification?: (n: unknown) => Promise<void> };
  const progressToken = reqMeta?.progressToken;
  const progress = (typeof progressToken === "string" || typeof progressToken === "number") && typeof sendNotification === "function"
    ? async (p: { progress: number; total?: number; message?: string }): Promise<void> => {
      await sendNotification({ method: "notifications/progress", params: { progressToken, progress: p.progress, ...(p.total !== undefined ? { total: p.total } : {}),
        ...(p.message ? { message: wellFormedText(p.message) } : {}) } }).catch(() => undefined);   // 부른 쪽이 떠났다 — 실행기는 그대로 간다
    }
    : undefined;
  try {
    const view = seen.view;
    const invoke = () => executor.call({
      app: { id: installed.id, title: seen.app.title, view, variant, content_hash: seen.app.content_hash },
      tool: decl,
      args,
      caller: {
        userId: user.userId, name, tokenScopes,
        ...(user.run ? { originRun: user.run.run } : {}),
        ...(assigned ? { assignment:{ id:assigned.assignment.id, release:assigned.assignment.release } } : {}),
        grant: { scopes: [...grant.scopes], tools: [...grant.tools] },
        scopes: tokenScopes.filter((s) => grant.scopes.includes(s)),
        ...(user.oauthClientId ? { oauthClientId: user.oauthClientId } : {}),
        ...(user.tokenHashPrefix ? { tokenHashPrefix: user.tokenHashPrefix } : {}),
        ...(session ? { session } : {}),
      },
      ...(signal ? { signal } : {}),
      ...(progress ? { progress } : {}),
    });
    // 옛 외부 OAuth 연결은 세션 없이 앱 도구를 직접 호출한다. 업무와 대화에는 이 예외를 적용하지 않는다.
    // 앱의 입력 규격으로 검사를 마친 args에는 게이트웨이의 추가 인자가 남지 않는다.
    const external = user.oauthClientId && !user.run && !session;
    const field = ref.requestField;
    const argument = field && rawArgs && typeof rawArgs === "object" && Object.hasOwn(rawArgs, field)
      ? Reflect.get(rawArgs, field) : undefined;
    const out = writes ? await requestOnce("app/"+ref.appId+"/"+ref.name, user,
      { contract:ref.contract, args },resolveRequestKey(requestKeyFromMcp(extra),argument,!external),invoke) : await invoke();
    const r = renderToolResultText(out?.data, undefined, out?.truncatedFrom);
    const meta = { ...(out?.meta ?? {}), ...(r.truncated ? { "lively/truncated": true, "lively/bytes": r.bytes } : {}) };
    return { content: [{ type: "text", text: r.text }], ...(Object.keys(meta).length ? { _meta: meta } : {}) };
  } catch (e) {
    if (e instanceof HttpError) return toolError(e.message, typeof e.body?.code === "string" ? e.body.code : `http_${e.status}`);
    logger.error({ app: ref.appId, tool: ref.name, kind: decl.run.kind, err: (e as Error)?.message, stack: (e as Error)?.stack }, "앱 선언 도구 실행 실패(#5050)");
    return toolError("도구를 실행하지 못했습니다 — 잠시 뒤 다시 하세요", "executor_failed");
  }
}
