// MCP 툴 표면 후보 — 부팅 시 registry(capabilities/index) + db 직접등록(tools/db)에서 추출해 주입한다.
// identity/delivery 가 registry 를 직접 import 하면 순환(capabilities/index → delivery·identity)이라,
// registry 를 import 하지 않는 경량 보관소로 분리해 주입(setToolCandidates)받는다.
//
// expose 결정 모델(단일 SoT 위의 운영자 override):
//  - defaultExposed = 코드 기본값(capability.expose.mcp; db 직접등록은 항상 true).
//  - 최종 노출 = org_tool(kind='builtin') 행이 있으면 그 enabled, 없으면 defaultExposed.
//  - 즉 운영자가 웹에서 미노출(false)을 켜거나(true) 노출을 끌 수 있다(양방향).
import type { Need } from "../auth/permissions.js";

export interface ToolCandidate {
  name: string;
  formerly?: readonly string[];   // 바뀌기 전의 이름(tool-names.ts)
  title: string;
  description: string;     // MCP description — 하네스(에이전트)가 tools/list 에서 보는 설명(언제 이 도구를 쓸지 판단하는 근거).
  defaultExposed: boolean; // 코드 기본값(expose.mcp). 운영자 override(org_tool)가 최종 결정.
  kind: "capability" | "db";
  inputSchema?: unknown;   // MCP inputSchema(JSON Schema) — 하네스가 보는 입력 필드/타입. zod→JSON Schema 변환(SDK 와 동일 표면).
  alwaysLoadDefault?: boolean; // 코드 기본 주입모드(cap.meta 의 anthropic/alwaysLoad). 운영자 override(org_tool.always_load)가 최종 결정. 웹 토글의 '기본' 표시용(#187).
  autoApproveDefault?: boolean; // 행이 없을 때의 자동승인 기본값(builtinAutoApproveDefault). 웹 토글의 초기값 — 저장하면 이 값이 행에 실린다.
  mutates?: boolean;       // 라이블리에 무엇을 적거나 바꾸는가(읽기 전용 세션이 쓰는 판정 그대로). 비어 있으면 모르는 것이라 적는 것으로 본다 — #6666 본인 이름으로 쓰는 도구를 가른다.
  need?: Need | null;      // 그 능력이 요구하는 권한(영역 × 보기 · 고치기). null = 로그인만 — #6666 «일반 구성원에게 기본으로 되는 도구» 를 센다.
  scope?: string | null;   // 그 능력이 요구하는 scope(capability 만 · db 는 없음) — #5827 에이전트 손발 후보가 관리자 · 실행 환경 도구를 빼는 데 쓴다(스토어 계층이 능력 등록부를 부르지 않게).
}

// 행이 없을 때도 자동승인하지 않는 builtin — NAS 파일을 지우거나 덮는 도구(FTP 에는 휴지통이 없다).
//  이 판정의 출처는 여기 하나다. 자동승인 목록(org/delivery/auto-approve.ts)·행 저장 기본값(org/store/tools.ts upsertTool)·
//  관리 화면 초기값(후보의 autoApproveDefault)이 같이 쓴다 — 한 곳이라도 따로 true 를 기본으로 두면, 노출만 바꾼 저장이 자동승인 행을 만든다.
//  운영자가 org_tool 행의 auto_approve 를 명시로 켜면 그 값을 따른다.
export const CONFIRM_BY_DEFAULT_BUILTINS: ReadonlySet<string> = new Set(["nas_manage"]);
export function builtinAutoApproveDefault(name: string): boolean {
  return !CONFIRM_BY_DEFAULT_BUILTINS.has(name);
}

let _candidates: ToolCandidate[] = [];

// 부팅 시 1회 주입(src/index.ts). registry 는 정적이라 import 시점에 확정된다.
export function setToolCandidates(candidates: ToolCandidate[]): void {
  _candidates = candidates;
}

// 웹(org_tools)·검증(org_tool_upsert)이 참조하는 전체 후보 목록.
export function toolCandidates(): ToolCandidate[] {
  return _candidates;
}

// ── 워크스페이스 스위치에 묶인 도구(#5827) ──────────────────────────────────────
//  어떤 빌트인 도구는 워크스페이스가 그 기능을 켰을 때만 있다(지금은 에이전트 기록 — v6/record/enabled.ts · 기본 꺼짐). 꺼진 워크스페이스에서는
//  세션의 도구 목록(boot/mcp-transport)에도, 보여 주는 목록(관리 화면의 도구 · 자동 승인 — liveToolCandidates)에도 없다.
//  묶음은 그 도구를 가진 쪽이 모듈이 뜰 때 건다(capabilities/record.ts) — 이 보관소는 등록부도 스위치도 import 하지 않는다(위 머리말의 순환 회피와 같은 까닭).
//  여기는 «보이는 것» 이다. 꺼진 워크스페이스에서 그 도구를 부르지 못하게 하는 경계는 도구의 핸들러에 있다.
interface ToolGate { names: ReadonlySet<string>; on: () => Promise<boolean> }
const _gates: ToolGate[] = [];

/** 이 도구들은 on() 이 참인 워크스페이스에만 있다고 건다. on 은 부를 때마다 묻는다(워크스페이스마다 답이 다르다). */
export function addToolGate(names: readonly string[], on: () => Promise<boolean>): void {
  _gates.push({ names: new Set(names), on });
}

/** 지금 이 워크스페이스에서 꺼진 스위치에 묶인 도구의 이름. 스위치를 읽지 못하면 꺼진 것으로 본다 — 안 보일 뿐이다(목록을 짓는 쪽을 넘어뜨리지 않는다). */
export async function gatedOffToolNames(): Promise<Set<string>> {
  const off = new Set<string>();
  for (const g of _gates) {
    let on = false;
    try { on = (await g.on()) === true; } catch { on = false; }
    if (!on) for (const n of g.names) off.add(n);
  }
  return off;
}

/**
 * (순수) 꺼진 도구를 빌트인 도구의 켜기/끄기 덮어쓰기(server.ts buildServer 가 읽는다)에 «꺼짐» 으로 더한다.
 *  꺼진 것이 없으면 받은 덮어쓰기를 그대로 돌려준다(관리자가 도구 하나를 따로 꺼 둔 것은 그대로 꺼져 있다). 받은 Map 은 고치지 않는다.
 */
export function withToolsOff(overrides: ReadonlyMap<string, boolean> | undefined, off: ReadonlySet<string>): ReadonlyMap<string, boolean> | undefined {
  if (!off.size) return overrides;
  const out = new Map(overrides ?? []);
  for (const n of off) out.set(n, false);
  return out;
}

/** 이 워크스페이스에 지금 있는 도구의 후보 — 보여 주는 목록(관리 화면의 도구 · 자동 승인)이 읽는다. 꺼진 스위치에 묶인 도구는 빠진다. */
export async function liveToolCandidates(): Promise<ToolCandidate[]> {
  const off = await gatedOffToolNames();
  return off.size ? _candidates.filter((c) => !off.has(c.name)) : _candidates;
}

// 이 이름이 게이트웨이 빌트인 MCP 툴인가 — http_proxy 섀도잉 차단 + builtin 토글 대상 검증.
//  스위치와 무관하게 전체 후보로 본다 — 꺼진 워크스페이스에서도 그 이름은 빌트인의 것이다(같은 이름의 조직 도구를 만들지 못한다).
//  이름이 바뀐 도구의 옛 이름도 빌트인의 것이다 — 다른 도구가 그 이름을 쓰면, 부를 때 새 이름의 빌트인으로 바뀐다(tool-names.ts).
export function isBuiltinToolName(name: string): boolean {
  return _candidates.some((c) => c.name === name || c.formerly?.includes(name));
}
