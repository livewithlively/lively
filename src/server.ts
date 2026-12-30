import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerDbTools } from "./tools/db.js";
import { registerMcpCapabilities } from "./capabilities/index.js";
import { namesTool } from "./mcp/tool-names.js";
import { resolveUser, type LivelyUser } from "./context.js";
import { runWithAppReadScope } from "./apps/app-context.js";
import { logToolCall, toolResultFailure, TOOL_APP_META_KEY } from "./org/policies/tool-log.js";

// memory_* 폐기(2026-06-24) — knowledge_*(v6)로 통일(ctx_* 가 간 길). org_memory 웹 표면('WIKI 인덱스')은 delivery REST(/api/ui/org/memory) 유지.
// code_*: 보류 (개발자는 레포 내 네이티브 툴; 필요시 공식 GitHub MCP 래핑)

type ToolHandler = (args: Record<string, unknown>, extra: unknown) => Promise<unknown>;

// 호출 계측(프로젝트 #318) — 핸들러를 감싸 한 건의 tools/call 을 mcp_call_log 에 적재한다.
//  · 측정: 핸들러 실행 전후로 소요시간(ms)·성공/실패·에러 메시지를 잡는다.
//    성공/실패는 **두 축**이다(#1653) — 예외를 던졌는가(아래 catch) + 결과가 isError:true 인가(toolResultFailure).
//    프록시 계열은 상류 실패를 예외가 아니라 isError:true **정상 반환**으로 돌려주므로, throw 여부만 보면
//    커넥터가 전부 죽어 있어도 오류 수가 0 으로 적재된다(실측: 구글 3종 403 이 전부 ok=true).
//  · 신원: harness=이 요청의 접속 신원(buildServer 인자, agentFromHeaders 파생), actor=토큰 principal(resolveUser).
//  · 앱: 앱 토큰이면 그 앱, 아니면 도구 정의가 단 앱 표지(#5050 앱이 선언한 도구 — _meta["lively/app"]). 관측 전용(org_app_activity).
//  · 비침습: 적재는 fire-and-forget(logToolCall 내부에서 await 안 함) — 응답 지연 0, 적재 실패는 무시(fail-open).
//   계측이 핸들러 결과/예외를 바꾸지 않는다(성공값 그대로 반환, 예외 그대로 재던짐).
/**
 * #5827 1단계 — 에이전트 작업 토큰(도구 상한 · 앱 없음)의 작업 번호. 감사의 actor 가 에이전트 구성원이라 «누가 시켰나» 를 작업 → 실행 → 요청자로 잇는다
 *  (격리 리뷰 R2 S8). 토큰 지문 앞자리로 찾고 작게 기억한다(한 작업의 호출은 같은 토큰). 못 찾으면 null — 관측 전용이라 호출을 막지 않는다.
 */
//  그 작업의 앱도 함께 준다 — 작업 토큰에는 앱이 없어 호출 기록의 앱 칸이 비면 «앱 활동» 에서 그 에이전트의 호출 · 실패가 0 으로 보인다(격리 리뷰 R3 N6).
const agentJobByToken = new Map<string, { id: number; app: string | null } | null>();
async function agentJobOf(user: LivelyUser | null): Promise<{ id: number; app: string | null } | null> {
  const prefix = user?.tokenHashPrefix;
  if (!user || user.appId || user.toolCeiling == null || !prefix || !/^[0-9a-f]{12,64}$/.test(prefix)) return null;
  if (agentJobByToken.has(prefix)) return agentJobByToken.get(prefix) ?? null;
  const { itemsPool } = await import("./db/client.js");
  const row = (await itemsPool.query(`SELECT id, app_id FROM org_agent_job WHERE mcp_token_hash LIKE $1 || '%' ORDER BY id DESC LIMIT 1`, [prefix]).catch(() => ({ rows: [] }))).rows[0] as { id?: string | number; app_id?: string | null } | undefined;
  const job = row?.id != null ? { id: Number(row.id), app: typeof row.app_id === "string" && row.app_id ? row.app_id : null } : null;
  if (agentJobByToken.size > 500) agentJobByToken.clear();
  agentJobByToken.set(prefix, job);
  return job;
}

function instrument(name: string, handler: ToolHandler, harness?: string | null, toolApp?: string | null): ToolHandler {
  return async (args, extra) => {
    const started = Date.now();
    let actor: string | null = null;
    let app: string | null = toolApp ?? null;
    let user: LivelyUser | null = null;
    let agentJob: number | null = null;
    try {
      user = resolveUser(extra);
      actor = user?.userId ?? null;
      const job = await agentJobOf(user);
      agentJob = job?.id ?? null;
      app = user?.appId ?? job?.app ?? app;   // #1780 D3-5 — 앱 세션/UI 의 tools/call 이면 그 앱 id 로 귀속(관측 전용) · 에이전트 작업은 그 작업의 앱
    } catch {
      // 인증 컨텍스트 해석 실패 → actor 미상으로 기록(/mcp 는 bearer 필수라 보통 도달 안 함)
    }
    try {
      //  #5100 앱 맥락 범위 — 앱 토큰이면 이 호출을 그 앱의 읽기 범위 안에서 돌린다(capability · db · dynamic 모든 MCP 도구가 여기를 지난다).
      //   앱 토큰이 아니면 그대로 부른다(apps/app-context.ts runWithAppReadScope).
      if (user && (await import("./mcp-sessions.js")).sessionedEnabled()) {
        const { currentTools } = await import("./mcp/current-tools.js");
        if (!(await currentTools(user))(name,toolApp)) {
          await (await import("./apps/optional-package-gate.js")).optionalAppGate.assertEnabled(name);
          throw new Error("이 대화에서 현재 쓸 수 없는 도구입니다. 도구 목록을 다시 확인해 주세요.");
        }
      }
      const out = await runWithAppReadScope(user, () => handler(args, extra));
      const failure = toolResultFailure(out); // 정상 반환이어도 isError:true 면 실패로 적재(#1653)
      logToolCall({
        tool: name, harness: harness ?? null, actor, app, args, agentJob,
        ok: failure === null, error: failure, durationMs: Date.now() - started,
      });
      return out;
    } catch (err) {
      logToolCall({
        tool: name,
        harness: harness ?? null,
        actor,
        app,
        args,
        agentJob,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - started,
      });
      throw err;
    }
  };
}

// overrides: 빌트인 노출 재정의 — org_tool(kind='builtin') 의 name→enabled. expose.mcp(코드 기본값)를 양방향으로 덮어쓴다.
//  · false 인 이름은 server.registerTool 래핑이 등록을 건너뛴다(db 직접등록 끄기 + 방어).
//  · capability 끄기/켜기 판정은 registerMcpCapabilities 가 일원화(expose.mcp:false 여도 override true 면 등록 → 래핑 통과).
//  alwaysLoadOverrides: 빌트인 주입모드 재정의 — org_tool(kind='builtin') 의 name→always_load(true/false). 코드기본(cap.meta)을 덮어쓴다.
//  harness: 이 요청의 하네스 신원(agentFromHeaders). _meta(anthropic/alwaysLoad)를 하네스별로 emit/생략하는 데 쓴다(#187),
//   그리고 호출 로그(#318)의 harness 귀속에 쓴다.
export function buildServer(
  overrides?: ReadonlyMap<string, boolean>,
  alwaysLoadOverrides?: ReadonlyMap<string, boolean>,
  harness?: string | null,
  readOnly?: boolean, // 읽기전용 세션(#1007) — true 면 registerMcpCapabilities 가 쓰기 capability 를 등록 스킵(tools/list 소거).
  incognito?: boolean, // 인코그니토 세션(#1007+) — true 면 capability·db 툴 전부 스킵(빈 표면 = 사실상 연결없음).
  appId?: string | null, // 앱 토큰 세션(#1780 v2.1) — EXEMPT 배관 도구를 tools/list 에서 감춘다. 일반 토큰 null.
  toolCeiling?: readonly string[] | null, // 도구 상한(앱 AI 작업 토큰 — ai.tools) — 그 밖의 도구는 등록하지 않는다(tools/list 에서 감춤). null = 상한 없음.
  instructions?: string, // 서버 안내문 — 도구가 이름만 보이는 하네스에 언제 무엇을 찾을지 알린다.
  selected?: (name:string,appId?:string)=>boolean,
): McpServer {
  const server = new McpServer({ name: "context-ontology", version: "0.1.0" }, { instructions });
  // registerTool 단일 wrap — 두 일을 한 경로에서 한다(capability·db·dynamic 모든 등록이 여길 지난다):
  //  (1) override=false 인 빌트인은 등록 자체를 건너뛴다(웹 도구탭 OFF 토글).
  //  (2) 핸들러를 instrument 로 감싸 호출을 로깅한다(#318) — 함수가 아닌 핸들러는 건드리지 않는다(방어).
  const orig = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: unknown, handler: ToolHandler) => {
    if (overrides?.get(name) === false) return undefined;
    //  (1b) 도구 상한(앱 AI 작업 토큰)이 있으면 그 밖의 도구는 등록하지 않는다 — capability · db · 동적 · 프록시 등록이 모두 여길 지난다
    //   (buildServer 가 돌아간 뒤의 등록도). 이 서버(/mcp)에서는 등록하지 않은 도구는 부를 수도 없다. 다른 토큰으로 만든 서버를 이어 쓰거나
    //   능력 REST 로 부르는 길의 경계는 핸들러의 requireAppTool(apps/principal 의 상한 판정)이다. 빈 상한([])은 아무것도 등록하지 않는다.
    if (toolCeiling != null && !namesTool(toolCeiling, name)) return undefined;
    const tag = (config as { _meta?: Record<string, unknown> } | undefined)?._meta?.[TOOL_APP_META_KEY];
    if (selected && !selected(name,typeof tag === "string" ? tag : appId ?? undefined)) return undefined;
    const cb = typeof handler === "function" ? instrument(name, handler, harness, typeof tag === "string" ? tag : null) : handler;
    return (orig as (...a: unknown[]) => unknown)(name, config, cb);
  }) as typeof server.registerTool;
  if (!incognito) registerDbTools(server, harness); // 제품 DB (읽기전용 — SELECT-only). 읽기전용 세션엔 유지, 인코그니토엔 스킵(읽기도 차단 = 클린룸).
  registerMcpCapabilities(server, overrides, alwaysLoadOverrides, harness, readOnly, incognito, appId); // 읽기전용 쓰기 스킵 / 인코그니토 전체 스킵(#1007) / 앱 토큰 배관 소거(#1780)
  return server;
}
