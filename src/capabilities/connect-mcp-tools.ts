// connect-mcp-tools.ts — «로그인하면 AI 도구가 바로 보인다»(#6921). 외부 도구 서버(노션 · 리니어 · 깃랩)의 빈 도구 목록을 로그인한 사람의 계정으로 받아 온다.
//  왜 필요한가: 대리 서버(proxy)는 저장된 목록(tools_snapshot)이 있어야 AI 에게 도구가 보인다(store listProxyServers). 목록은 관리자가 [가져오기]를
//   눌러야 채워졌고, 서버를 지웠다 다시 만들거나 주소를 바꾸면 비었다. 그러면 구성원이 로그인을 마쳐도 도구가 0개다(노션 2026-08-25 실측).
//  좁힌 것: ① 목록이 **비어 있을 때만** — 관리자가 받아 둔 목록을 구성원의 로그인이 바꾸지 않는다.
//          ② 라이블리가 기본으로 싣는 서버(MCP_SERVER_PRESETS)와 이름 · 주소 · 자격 종류가 모두 같을 때만 — 관리자가 직접 넣은 주소의 목록은 관리자가 [가져오기]로 받는다.
import { logger } from "../log.js";
import { getMcpServer, type McpServer } from "../org/store.js";
import { MCP_SERVER_PRESETS } from "../org/delivery/mcp-server-presets.js";
import { refreshProxySnapshot } from "../mcp/mcp-proxy.js";
import { hasServerLogin, onServerConsented } from "../org/credentials/oauth-broker.js";
import { AUTOSTART_TIMEOUT_MS, withinTime } from "./connect-autostart.js";

type ServerLike = Pick<McpServer, "name" | "url" | "mode" | "enabled" | "auth_mode" | "auth_kind" | "tools_snapshot">;

/** (순수) 사람이 계정으로 로그인해 쓰는, 켜져 있는 대리 서버인가. */
export function loginServer(s: ServerLike | null | undefined): boolean {
  return !!s && s.enabled && s.mode === "proxy" && s.auth_mode === "oauth" && !!s.auth_kind;
}
/** (순수) 라이블리가 기본으로 싣는 서버 그대로인가 — 이름 · 주소 · 자격 종류가 모두 같을 때만. */
export function presetServer(s: Pick<ServerLike, "name" | "url" | "auth_kind">): boolean {
  return MCP_SERVER_PRESETS.some((p) => p.mode !== "client" && p.dcr && p.name === s.name && p.url === s.url && !!p.auth_kind && p.auth_kind === s.auth_kind);
}
export const toolCount = (s: Pick<ServerLike, "tools_snapshot">): number => s.tools_snapshot?.length ?? 0;

export type ServerToolsOutcome = "filled" | "kept" | "not_preset" | "no_server" | "failed";
export interface ServerToolsDeps {
  server: (name: string) => Promise<ServerLike | null>;
  refresh: (name: string, memberId: string) => Promise<{ count: number }>;
}
const realDeps: ServerToolsDeps = { server: getMcpServer, refresh: refreshProxySnapshot };

/** 비어 있는 도구 목록을 그 사람의 로그인으로 채운다. 던지지 않는다 — 로그인은 이미 저장됐고, 다시 연결하거나 관리자의 [가져오기]로 받을 수 있다. */
export async function ensureServerTools(name: string, memberId: string, d: ServerToolsDeps = realDeps): Promise<ServerToolsOutcome> {
  try {
    const s = await d.server(name);
    if (!s || !loginServer(s)) return "no_server";
    if (toolCount(s) > 0) return "kept";
    if (!presetServer(s)) return "not_preset";
    const r = await d.refresh(name, memberId);
    logger.info({ server: name, member: memberId, count: r.count }, "로그인 뒤 도구 목록을 받았다");
    return r.count > 0 ? "filled" : "failed";
  } catch (e) {
    logger.warn({ err: (e as Error)?.message, server: name, member: memberId }, "로그인 뒤 도구 목록 받기 실패");
    return "failed";
  }
}
/** 사람이 기다리는 자리(콜백 화면 · 연결 단추)용 — 오래 걸리면 먼저 돌아오고, 받는 일은 뒤에서 끝까지 간다. */
export async function ensureServerToolsSoon(name: string, memberId: string): Promise<void> {
  await withinTime(ensureServerTools(name, memberId), AUTOSTART_TIMEOUT_MS);
}

/** 앱의 «AI 직접 사용» 에 이 사람의 허용이 따로 필요한가 — 수집의 허용과 다른 로그인을 쓰는 앱(노션 · 리니어)만. */
export interface DirectUse { server: string; connected: boolean; tools: number }
/**
 * 그 서버의 지금 상태. null = 연결을 권하지 않는다: 서버가 없다 · 꺼졌다 · 로그인해도 도구가 생기지 않는다(목록이 비었는데 기본 서버가 아니다).
 */
export async function directUseOf(serverName: string, memberId: string, deps: {
  server: (name: string) => Promise<(ServerLike & { auth_scope_key: string | null }) | null>;
  login: (memberId: string, s: { auth_kind: string | null; auth_scope_key?: string | null }) => Promise<boolean>;
} = { server: getMcpServer, login: hasServerLogin }): Promise<DirectUse | null> {
  const s = await deps.server(serverName);
  if (!s || !loginServer(s)) return null;
  const tools = toolCount(s);
  if (!tools && !presetServer(s)) return null;
  return { server: serverName, connected: await deps.login(memberId, s), tools };
}

onServerConsented(ensureServerToolsSoon);
