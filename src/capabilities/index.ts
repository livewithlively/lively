// capability 레지스트리 조립 + 어댑터 2개(Stage①).
// - registerMcpCapabilities(server): registry 의 expose.mcp:true capability 를 전부 자동 등록
//   (resolveUser→requireScope→handler→json, throw 는 SDK 가 isError:true 로 변환). MCP 표면 단일 SoT.
// - restMounts(): web.ts 가 순회 마운트하는 [capability, mount] 목록.
// - registry: 파리티 스크립트의 직접 핸들러 호출 fallback 용 export.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { resolveUser } from "../context.js";
import { capMutates, capNeed, capAllowed, capDenialText } from "./cap-permission.js";
import { viewerOf } from "./principal.js";
import { assertRequestEnumParity } from "../http/rest-util.js";
import { requireMcpTool, appMcpHidden } from "../apps/principal.js";
import { confirmAsked, lentCall, lentView } from "../v6/record/access-spec.js";
import { assertAppContextSafeTool } from "../apps/app-context.js";   // #5100 앱 맥락 범위 — 범위를 못 지키는 도구
import { agentFromExtra, sessionFromExtra, readOnlyFromExtra, nestedFromExtra } from "../org/auth/agent-identity.js";
import { boundSession } from "../mcp/current-tools.js";
import { requireSessionWriter } from "../sessions/session-identity-guard.js";   // #4135 — 남의 세션에서 다른 사람 로그인으로 쓰는 것을 멈춘다
import { setToolScopeResolver } from "../apps/grant.js";
import { pairedCapability } from "./operation-pair.js";
import { requestKeyFromMcp, withRequestKey } from "./request-once.js";
import type { Capability, RestMount } from "./types.js";
import { DB_TOOLS } from "../tools/db.js";
import { addToolGate, builtinAutoApproveDefault, type ToolCandidate } from "../mcp/mcp-surface.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
import { addFormerNames, currentToolName } from "../mcp/tool-names.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerProducts } from "../apps/providers/registration.js";

const all: Capability[] = registerProducts({ registry: () => registry, toInputSchema });
// MCP 표면 = expose.mcp:true 인 capability 전부(registerMcpCapabilities 자동등록) + db 직접등록 3툴(db_query·db_schema·db_sources, tools/db.ts).
//  (하드코딩 카운트 금지 — 컷오버마다 썩는다. 실제 집합은 buildToolCandidates/isToolExposed 가 expose.mcp 로 결정.)
//  Phase 2(2026-06-24): names 배열 이중게이트 폐기 → expose.mcp 단일 SoT. domain_*·propose_domain 은 v6 category_* 로 이관(mcp:false, REST 보존),
//  knowledge_graph 만 mcp:false(REST 전용, 그래프뷰) — knowledge_set_wiki 는 mcp:true+REST 로 전환됨(구 REST 전용, #533 확인). project_delete_v6·task_delete_v6·task_field_delete_v6 는 expose.mcp:true + org_tool 기본 OFF. item(search_items·get_item)·mapping 은 폐기됨.
//  ku/knowledge 가 단일 캐노니컬 표면 — 지식 grep/단건 knowledge_grep·knowledge_get, 활동 activity_list·activity_log. REST 전용: GET /api/ui/learn(kind_registry+data_source ground-truth).

optionalAppGate.register(addToolGate);
export const registry: Map<string, Capability> = new Map(all.map((c) => [c.name, optionalAppGate.protect(pairedCapability(c))]));
for (const c of all) if (c.formerly) addFormerNames(c.name, c.formerly);
//  앱 동의 빈칸 판정(apps/grant.ts grantGap)이 «그 사람이 쓸 수 없는 도구» 를 세지 않게 — 도구 이름 → 요구 scope 를 알려 준다(앱 v2 #124).
//   등록부를 부를 때마다 읽으므로 나중에 합류하는 EE 표면도 따라간다.
setToolScopeResolver((name) => registry.get(currentToolName(name))?.scope ?? null);

// Enterprise(src/ee) 표면 합류 — 부팅 시 loadEnterprise() 가 EE 를 적재하면 ee/register.ts 가 이걸 호출한다.
//  ⚠ 반드시 buildToolCandidates()/restMounts() 가 처음 불리기 **전에** 끝나야 한다(index.ts 최상단에서 await).
//  EE 미탑재(무료 배포판)면 아무도 호출하지 않고, 그 표면은 존재하지 않는다.
export function addEnterpriseCapabilities(caps: Capability[]): void {
  for (const c of caps) {
    if (registry.has(c.name)) continue; // 중복 등록 방지(재적재·테스트)
    all.push(c);
    registry.set(c.name, optionalAppGate.protect(pairedCapability(c)));
  }
}

/** 기본 앱의 서버 코드가 내는 도구(#6759 apps/builtin-servers.ts). 역시 buildToolCandidates()/restMounts() 가 처음 불리기 전에 끝나야 한다. 이름이 겹치면 던진다. */
export function addAppCapabilities(caps: readonly Capability[]): void {
  for (const c of caps) {
    const taken = [c.name, ...(c.formerly ?? [])].find((n) => registry.has(currentToolName(n)));
    if (taken) throw new Error(`도구 이름이 이미 있습니다: ${taken}`);
    all.push(c);
    registry.set(c.name, optionalAppGate.protect(pairedCapability(c)));
    if (c.formerly) addFormerNames(c.name, c.formerly);
  }
}

const json = (d: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(d, null, 2) }] });

// ── MCP 표면 노출 판정 (웹 후보 buildToolCandidates 와 실제 노출 registerMcpCapabilities 가 공유하는 단일 SoT) ──
// 후보 = expose.mcp:true 인 capability(= "이건 MCP 도구다" 선언). 그 외(순수 웹 REST: org_*/dm_*/dash_*/task 상세)는 expose.mcp:false → MCP 표면 아님.
//  expose.mcp:false 는 org_tool 에 builtin 행이 잘못 들어와도 절대 노출 안 됨(표면 오염/취약 차단).
// "기본은 꺼두되 운영자가 켤 수 있는" 도구(project_delete_v6·task_delete_v6·task_field_delete_v6 등 위험삭제)도 expose.mcp:true(후보)로 두고,
//  기본 미노출은 org_tool 시드(enabled=false, schema init)로 표현한다 — 노출 상태의 SoT 는 DB(org_tool).
//  expose.mcp 는 "MCP 도구냐"만 선언하고 노출 여부를 코드에 하드코딩하지 않는다(구 MCP_TOGGLE_CANDIDATES Set 폐기 — stale 원천 제거).
export function isToolExposed(cap: Capability, overrides?: ReadonlyMap<string, boolean>): boolean {
  if (!cap.expose.mcp) return false;
  return overrides?.has(cap.name) ? overrides.get(cap.name)! : true;
}

// 신원 판정(viewerOf·isAdmin)의 본체는 ./principal.ts(import 0 leaf) — 여기는 기존 import 스펙 호환 재수출.
//  ⚠ 새 소비자는 principal 을 **직결** import 하라: 이 조립자를 경유하면 3줄 판정을 쓰려고 registry 전체
//   (delivery 포함 수백 op)를 로드하게 되고, capability 파일이면 index ↔ 자기 자신 순환이 된다(#1313 R25).
export { viewerOf, isAdmin } from "./principal.js";

// capMutates(이 기능이 컨텍스트를 바꾸는가) · capNeed · capAllowed 의 본체는 ./cap-permission.ts(등록부를 import 하지 않는 잎) —
//  여기는 기존 import 스펙 호환 재수출. 등록부가 import 하는 capability 파일(app-tool-call 등)은 잎을 **직결** import 한다(순환 방지 #1313 R25).
export { capMutates, capNeed, capAllowed, capDenialText };

// 읽기전용에서 차단 **예외**(#1007 사용자 스코프) — 컨텍스트 스토어 콘텐츠 쓰기가 아니라 '코드실행/오프로드'라 기밀 세션에서도 유지한다.
//  broker_run(브로커 도구 실행)·delegate_run/cancel(무거운 작업 위탁)은 읽기전용이어도 '일'(빌드·테스트)을 계속하게 둔다는 사용자 결정.
//  ⚠ 지식·프로젝트·작업 등 스토어 콘텐츠 쓰기는 여기 절대 넣지 않는다 — 그걸 막는 게 읽기전용의 본령이다.
export const READONLY_KEEP: ReadonlySet<string> = new Set(["broker_run", "delegate_run", "delegate_cancel"]);

// 읽기전용 세션이 이 capability 를 차단해야 하는가 — 쓰기(capMutates)이면서 예외(READONLY_KEEP)가 아닐 때.
//  MCP(등록 스킵)·REST(403) 두 어댑터가 공유하는 단일 판정 — 표면 간 read-only 정책 불일치 방지.
export function isReadOnlyBlocked(cap: Capability): boolean {
  return capMutates(cap) && !READONLY_KEEP.has(cap.name);
}

// MCP 툴 description 에 붙일 REST 등가 힌트(#550) — 이 capability 가 REST 로도 열려 있으면 경로를 노출한다.
//  co-exposed(같은 handler)라 REST body 필드 = 이 툴의 inputSchema 와 동일 → 에이전트가 소스를 뒤지지 않고
//  대량·기계적 작업 때 REST 반복호출 스크립트를 짤 수 있다(#533 '코드/대량은 REST', #550 실박스 계정 60+개 계기).
function restEquivHint(cap: Capability): string {
  const rest = cap.expose.rest;
  const paths = Array.isArray(rest) ? rest.flatMap((r) => r.paths.map((p) => `${r.method} ${p}`)) : [];
  return paths.length
    ? `\n\nREST 등가: ${paths.join(" · ")} — body 는 이 입력 스키마와 동일 필드(같은 handler). 대량·기계적 작업(예: 계정 수십 개 일괄)은 MCP 건별 대신 이 경로로 REST 반복호출 스크립트가 낫다.`
    : "";
}

/** #6666 본인에게 확인을 청하고 멈춘 호출 — 오류가 아니라 «아직 하지 않았다, 기다린다» 는 답으로 돌려준다(v6/record/run-gate). 다른 오류는 그대로 던진다. */
const answerAsked = <A extends unknown[], R>(run: (...a: A) => Promise<R>) => async (...a: A): Promise<R | ReturnType<typeof json>> => {
  try { return await run(...a); } catch (e) { const asked = confirmAsked(e); if (asked) return json(asked); throw e; }
};

// MCP 어댑터 — registry capability 를 isToolExposed 단일 판정으로 등록(후보 + 코드기본 + 운영자 override 한 경로).
// (과거엔 tools/*.ts 가 이름목록을 넘기는 이중 게이트라 expose.mcp:true 인데 목록 누락 시 "고스트"가 생겼다.)
export function registerMcpCapabilities(
  server: McpServer,
  overrides?: ReadonlyMap<string, boolean>,
  alwaysLoadOverrides?: ReadonlyMap<string, boolean>,
  harness?: string | null,
  readOnly?: boolean,
  incognito?: boolean,
  appId?: string | null, // 앱 토큰 세션(#1780 v2.1 R4-M1) — EXEMPT 배관 도구를 tools/list 에서 감춘다(핸들러도 403). 일반 세션 null.
): void {
  // 인코그니토 세션(#1007+): lively 툴을 **하나도** 등록하지 않는다 → tools/list 빈 표면 = 사실상 연결 없음(읽기·쓰기 모두 불가).
  //  (물리적 연결 차단은 per-session 으로 안 되므로 서버측 전체차단으로 대신.) 무상태 /mcp 라 요청마다 헤더로 재계산 = per-session.
  if (incognito) return;
  for (const cap of registry.values()) {
    if (!isToolExposed(cap, overrides)) continue;
    // 읽기전용 세션(#1007): 컨텍스트 스토어에 쓰는 툴은 아예 등록하지 않는다 → tools/list 에서 소거되어
    //  하네스가 그 툴의 존재조차 모른다(호출 시도·혼란 0). 무상태 /mcp 라 요청마다 헤더로 재계산 = per-session.
    if (readOnly && isReadOnlyBlocked(cap)) continue;
    // 앱 토큰(#1780): EXEMPT 배관 도구는 REST 전용 — LLM 도구 표면에서 소거(appMcpHidden 주석). 등록 필터는 UX,
    //  경계는 아래 핸들러의 requireMcpTool(sessioned 서버 재사용·헤더 드리프트에도 안전).
    if (appMcpHidden(appId, cap.name)) continue;
    const meta = resolveToolMeta(cap, alwaysLoadOverrides, harness);
    server.registerTool(
      cap.name,
      //  strictInput(types.ts) — 켠 도구만 모르는 입력 이름을 거절하는 스키마로 싣는다. 나머지는 종전 그대로 raw shape 다.
      { title: cap.title, description: cap.description + restEquivHint(cap), inputSchema: cap.strictInput ? z.object(cap.input).strict() : cap.input, ...(meta ? { _meta: meta } : {}) },
      answerAsked(async (args: Record<string, unknown>, extra: unknown) => {
        const caller = resolveUser(extra);
        //  #1780: 앱 세션이면 그 앱 grant 의 도구 allowlist 로 축소(일반 세션은 통과) · 앱 토큰이 EXEMPT 배관 도구를 MCP 로 부르면 403 · #6666: 실행 토큰이면 실행 · 허용을
        //   지금 다시 본다. 돌려받은 u 가 이 호출의 주체다 — 본인이 빌려준 자료를 여는 호출만 caller 와 다르다. 아래 권한 판정도 u 로 한다.
        const u = await requireMcpTool(caller, cap.name, { args, writes: isReadOnlyBlocked(cap) });
        // 권한 판정(#5799 capAllowed — 새 권한이 실린 주체는 영역 × 수준, 옛 scope 만 가진 주체는 종전 그대로). 거절 문구는 종전 꼴.
        if (!capAllowed(u, cap)) throw new Error(capDenialText(u, cap, "mcp"));
        await assertAppContextSafeTool(u, cap.name, "mcp");   // #5100: 맥락 범위를 선언한 앱이면 범위를 못 지키는 도구는 403(기록은 instrument)
        // 작업자(AI) — 게이트웨이가 접속 신원(x-lively-harness 헤더 우선, 없으면 User-Agent)으로 식별(프로젝트 #182). 자기보고 대신 권위 신원.
        const agent = agentFromExtra(extra) ?? undefined;
        // 작업이 이뤄진 터미널 세션 — 같은 원리로 접속 헤더(x-lively-session)에서(#852). 세션 밖이면 undefined.
        const session = boundSession(caller,sessionFromExtra(extra));
        // #4135 — 기록의 주인은 **세션을 연 사람**이다(원준 2026-09-28). 이 요청이 말한 세션의 주인과 토큰의 사람이 다르면
        //  쓰는 도구는 거절한다 — 공용 컴퓨터에 깔린 로그인으로 남의 세션의 기록이 남던 것(session-identity-guard 머리말).
        //  읽기전용 판정과 같은 집합(isReadOnlyBlocked)이라 «무엇이 쓰기인가» 가 두 벌이 되지 않는다.
        if (session && isReadOnlyBlocked(cap)) await requireSessionWriter(u.userId, session);
        //  #6123 — 그 세션 안에서 띄운 안쪽 실행의 호출인가(x-lively-nested). 세션 도구가 바깥 세션에 적용하지 않는다(nested-caller.ts).
        const nested = nestedFromExtra(extra) || undefined;
        const requestKey = requestKeyFromMcp(extra);
        const out = await withRequestKey(cap, u, args, requestKey, () => cap.handler(args, u, { source: "mcp", requestKey, actor: u.confirmed ? u.userId : caller.userId, ...(u.confirmed ? { confirmed: true } : {}), agent, session, ...(nested ? { nested } : {}), readOnly: readOnlyFromExtra(extra), viewer: viewerOf(u) }));
        //  #6666 본인이 빌려준 자료를 연 호출이면 그 자료만 남긴다 — 딸려 오는 이웃의 이름은 빌려준 것이 아니다.
        const shown = lentCall(caller, u) ? lentView(cap.name, out) : out;
        // #4993 — 그림(스크린샷)이 든 결과는 조각으로 낸다. 훅이 없거나 null 이면 종전대로 JSON 글 한 덩어리.
        const parts = cap.mcpContent ? cap.mcpContent(shown) : null;
        return parts && parts.length ? { content: parts } : json(shown);
      }),
    );
  }
}

// 툴 _meta 계산 — alwaysLoad(상시로드) 비트를 하네스가 이해하는 키로 변환(#187 — 산출지식 mcp-tool-deferred-injection-harness-187).
//  · 코드 기본 cap.meta(anthropic/alwaysLoad)에서 출발 → 운영자 override(org_tool.always_load: true/false)가 그 비트만 덮어쓴다(다른 _meta 키 보존).
//  · claude-code(또는 미식별 null) → anthropic/alwaysLoad 유지(Claude Code v2.1.121+ 가 deferred 해제). 미식별도 emit = 현행 무회귀
//    (Claude 가 UA 만 보내거나 헤더 누락해도 상시로드가 꺼지지 않게 — null 은 Claude 로 간주).
//  · 양성 식별된 비-Anthropic 하네스(codex 등) → 이 키 무의미(Codex 는 서버 _meta defer 미지원, 전부 upfront 주입) → 제거.
export function resolveToolMeta(
  cap: Capability,
  alwaysLoadOverrides?: ReadonlyMap<string, boolean>,
  harness?: string | null,
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> = { ...(cap.meta ?? {}) };
  const codeDefault = cap.meta?.["anthropic/alwaysLoad"] === true;
  const alwaysLoad = alwaysLoadOverrides?.has(cap.name) ? alwaysLoadOverrides.get(cap.name)! : codeDefault;
  const anthropicHarness = harness == null || harness === "claude-code";
  if (alwaysLoad && anthropicHarness) base["anthropic/alwaysLoad"] = true;
  else delete base["anthropic/alwaysLoad"];
  return Object.keys(base).length ? base : undefined;
}

// capability.input(zod raw shape) → JSON Schema(하네스가 tools/list 에서 보는 입력 표면). 변환 실패 시 빈 객체 스키마.
export function toInputSchema(input: unknown): unknown {
  try {
    return zodToJsonSchema(z.object((input ?? {}) as z.ZodRawShape), { $refStrategy: "none" });
  } catch { return { type: "object", properties: {} }; }
}

// 웹 도구탭·검증용 후보 — expose.mcp:true 인 capability + db 직접등록. 부팅 시 mcp-surface 에 주입.
//  여기 후보 집합 == registerMcpCapabilities 가 노출할 수 있는 집합(isToolExposed) — 둘 다 expose.mcp 를 본다.
//  description/inputSchema 는 하네스가 보는 MCP 표면 그대로(웹 도구탭에서 운영자가 확인). db 직등록은 db.ts 의 DB_TOOLS 가 보유.
export function buildToolCandidates(): ToolCandidate[] {
  const out: ToolCandidate[] = [];
  for (const cap of registry.values()) {
    if (!cap.expose.mcp) continue;
    out.push({
      name: cap.name, ...(cap.formerly ? { formerly: cap.formerly } : {}), title: cap.title, description: cap.description,
      defaultExposed: cap.expose.mcp, kind: "capability", inputSchema: toInputSchema(cap.input),
      alwaysLoadDefault: cap.meta?.["anthropic/alwaysLoad"] === true,
      autoApproveDefault: builtinAutoApproveDefault(cap.name),
      scope: cap.scope ?? null, need: capNeed(cap), mutates: isReadOnlyBlocked(cap),
    });
  }
  for (const d of DB_TOOLS) out.push({
    name: d.name, title: d.title, description: d.description,
    defaultExposed: true, kind: "db", inputSchema: d.inputSchema, alwaysLoadDefault: false, mutates: false, need: { perm: "db", level: "read" },   // DB 조회 3종 — 읽기 전용 트랜잭션이다 autoApproveDefault: builtinAutoApproveDefault(d.name),
  });
  return out;
}

// REST 어댑터 입력 — web.ts 가 순회하며 동일 경로(+alias)에 마운트한다.
//  parse 산출은 여기서 한 번 더 zod input 의 enum 선언에 비춰 검증한다(assertEnumParity) — MCP 는 SDK 가
//  z.object(cap.input) 로 이미 거르는 판정이라, 이 자리가 REST 쪽 짝이다. 마운트 전 공용 지점에 두는 게
//  핵심이다: 각 parse 의 손베낀 화이트리스트에 맡기면 새 enum 필드가 그 목록에서 빠지는 걸 아무도 못 막는다
//  (실측 갭 ~100 필드 — knowledge_save.type 은 DB 제약까지 새어 500 이 나갔다).
export function restMounts(): { cap: Capability; mount: RestMount }[] {
  const out: { cap: Capability; mount: RestMount }[] = [];
  for (const cap of registry.values()) {
    if (!cap.expose.rest) continue;
    for (const mount of cap.expose.rest) out.push({ cap, mount: guardEnumParity(cap, mount) });
  }
  return out;
}

/** mount.parse 를 감싸 산출을 cap.input(zod) 의 enum 선언으로 검증한다. 원 mount 는 불변(테스트·R4 관측이 원본을 본다). */
function guardEnumParity(cap: Capability, mount: RestMount): RestMount {
  return {
    ...mount,
    parse: (req) => {
      const input = mount.parse(req);
      assertRequestEnumParity(cap.input ?? {}, req, input);
      return input;
    },
  };
}
