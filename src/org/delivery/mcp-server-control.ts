// 외부 도구 서버(MCP)의 «접속 · 인증 · 통제» 설정 — 무엇이 바뀌는가, 그리고 그것이 프리셋 그대로인가 (#5806, 순수).
//
//  왜 따로 재나: 외부 도구 서버 관리는 구성원(수집 · 증류 고치기)에게 열려 있다(2026-09-12 결정). 그런데 그 저장의 몇 칸은
//   구성원 컴퓨터에서 무엇이 돌지(실행 명령 · 구성원 PC 레인), 조직 · 구성원 자격이 어디로 갈지(주소 · 자격 종류 · 인증 방식),
//   누가 그 자격으로 부를 수 있는지(호출 범위 · 등급 — L2 가 아니면 조직 공용 자격으로 폴백한다)를 정한다.
//   그 칸을 정하거나 바꾸는 것은 «하네스 설정» 고치기의 일이다(capabilities/delivery/mcp-servers.ts 가 이 판정을 쓴다).
//  프리셋(mcp-server-presets.ts — 코드가 정본인 검증된 설정) 그대로는 예외다 — 흔한 길(노션 · 리니어 열기)은 지금처럼 구성원이 한다.
import type { McpServerRow } from "../store/mcp-servers.js";
import { resolveMcpServerRow } from "../store/mcp-servers.js";
import { MCP_SERVER_PRESETS, type McpServerPreset } from "./mcp-server-presets.js";

/** 통제 칸의 화면 이름 — 거절 문구에 쓴다. */
export const MCP_CONTROL_LABEL: Readonly<Record<string, string>> = {
  transport: "연결 방식", mode: "레인", url: "주소", command: "실행 명령", auth_env: "인증 환경변수",
  scope: "호출 범위", level: "등급", pii_scrub: "개인정보 가림", log_args: "인자 기록",
  auth_kind: "자격 종류", auth_scope_key: "자격 키", auth_mode: "인증 방식",
};

type ControlConfig = Record<string, string | boolean | null>;

/**
 * 한 행에서 **실제로 쓰이는** 통제 칸만 꺼낸다.
 *  · 공통: 연결 방식 · 레인. http 면 주소, stdio 면 실행 명령.
 *  · 구성원 PC 레인(client): 인증 환경변수 — 게이트웨이는 대리하지 않으므로 범위 · 등급 · 자격 칸은 쓰이지 않는다.
 *  · 게이트웨이 레인(proxy): 호출 범위 · 등급 · 개인정보 가림 · 인자 기록 · 자격 종류 · 자격 키 · 인증 방식.
 *    인증 방식은 비어 있음과 bearer 가 같은 뜻이다(둘 다 정적 토큰 — mcp-proxy.ts 는 sigv4 · oauth 만 가른다).
 */
export function mcpControlConfig(row: McpServerRow): ControlConfig {
  const c: ControlConfig = { transport: row.transport, mode: row.mode };
  if (row.transport === "stdio") c.command = row.command ?? null;
  else c.url = row.url ?? null;
  if (row.mode === "proxy") {
    c.scope = row.scope ?? null;
    c.level = row.level ?? null;
    c.pii_scrub = !!row.pii_scrub;
    c.log_args = !!row.log_args;
    c.auth_kind = row.auth_kind ?? null;
    c.auth_scope_key = row.auth_scope_key ?? null;
    c.auth_mode = row.auth_mode ?? "bearer";
  } else {
    c.auth_env = row.auth_env ?? null;
  }
  return c;
}

/** 아무 칸도 주지 않은 새 서버 — 새 서버의 «이전 값» 이다. */
function blankRow(name: string): McpServerRow {
  return resolveMcpServerRow(null, { name });
}

/** 이전 행 → 저장될 값에서 바뀌는 통제 칸(키). 이전 행이 없으면 빈 새 서버와 견준다. 켜기 · 설명 · 순서는 통제 칸이 아니다. */
export function mcpControlChanges(before: McpServerRow | null, after: McpServerRow): string[] {
  const a = mcpControlConfig(before ?? blankRow(after.name));
  const b = mcpControlConfig(after);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.filter((k) => (a[k] ?? null) !== (b[k] ?? null)).sort();
}

/** 프리셋 하나의 통제 설정 — 화면(v2 외부 앱 연결 · 관리탭 프리셋 고르기)이 프리셋을 골랐을 때 저장하는 조합과 같다. */
export function presetControlConfig(p: McpServerPreset): ControlConfig {
  const client = p.mode === "client";
  return mcpControlConfig({
    name: p.name, transport: "http", url: p.url, command: null, auth_env: null, note: null, enabled: true, sort: 0,
    mode: client ? "client" : "proxy",
    scope: p.scope, level: p.level, pii_scrub: !!p.pii_scrub, log_args: false,
    auth_kind: client ? null : (p.auth_kind ?? null), auth_scope_key: null, auth_mode: client ? null : "oauth",
  });
}

/** 저장될 값의 통제 설정이 어느 프리셋과 칸마다 같으면 그 프리셋 이름. 서버 이름은 보지 않는다(설정이 같으면 같은 위험이다). */
export function matchingMcpPreset(after: McpServerRow, presets: readonly McpServerPreset[] = MCP_SERVER_PRESETS): string | null {
  const b = mcpControlConfig(after);
  for (const p of presets) {
    const a = presetControlConfig(p);
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    if ([...keys].every((k) => (a[k] ?? null) === (b[k] ?? null))) return p.name;
  }
  return null;
}
