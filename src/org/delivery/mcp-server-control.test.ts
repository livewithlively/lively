// 외부 도구 서버(MCP)의 접속 · 인증 · 통제 설정 — 바뀌는 칸 · 프리셋 그대로 (#5806, 순수).
//  저장 · 거절 · 주체별 판정은 capabilities/delivery/mcp-control.pg-test.mjs 가 잰다. 여기는 «무엇이 바뀌는가» 의 규칙만.
//
//  엣지 표:
//   K1 빈 새 서버의 기본값 — http · client · 주소 없음 · 켜짐 · 가림 · 기록 꺼짐
//   K2 저장 풀이는 종전과 같다 — 주지 않은 칸은 이전 값 · 전송을 바꾸면 맞지 않는 칸(주소 · 명령)을 비운다 · 자격 종류가 있으면 인증 환경변수를 비운다 · oauth 인데 자격 종류가 없으면 던진다
//   K3 켜기/끄기 · 설명 · 순서만 바뀜 → 바뀐 통제 칸 없음
//   K4 주소 · 명령 · 전송 · 레인 각각 → 그 칸이 잡힌다
//   K5 proxy 의 범위 · 등급 · 가림 · 기록 · 자격 종류 · 자격 키 · 인증 방식 각각 → 그 칸이 잡힌다
//   K6 인증 방식 비어 있음 ↔ bearer → 바뀐 것 아님(둘 다 정적 토큰)
//   K7 client 레인에서 범위 · 등급 · 가림(쓰이지 않는 칸)만 바뀜 → 바뀐 것 아님 · 인증 환경변수는 잡힌다
//   K8 새 서버 — 이름 · 설명만 → 없음 / 주소를 줌 → 주소가 잡힌다
//   K9 프리셋 전부 — 화면(v2 외부 앱 연결)이 보내는 모양 · 관리탭 프리셋 고르기 모양 → 그 프리셋과 같다
//   K10 프리셋에서 한 칸만 다름(주소 · 가림 · 기록 · 등급 · 자격 종류 · 레인 · 자격 키) → 어느 프리셋과도 같지 않다
//   K11 이름이 달라도 설정이 프리셋과 같으면 같다(설정으로 판정)
import test from "node:test";
import assert from "node:assert/strict";
import { resolveMcpServerRow, type McpServerInput, type McpServerRow } from "../store/mcp-servers.js";
import { MCP_CONTROL_LABEL, matchingMcpPreset, mcpControlChanges, mcpControlConfig } from "./mcp-server-control.js";
import { MCP_SERVER_PRESETS } from "./mcp-server-presets.js";

const row = (m: McpServerInput, before: McpServerRow | null = null): McpServerRow => resolveMcpServerRow(before, m);
const proxyRow = (o: Partial<McpServerInput> = {}): McpServerRow => row({
  name: "px", transport: "http", url: "https://mcp.example.invalid/mcp", mode: "proxy", scope: "items", level: "L2",
  pii_scrub: true, log_args: false, auth_kind: "acme_token", auth_scope_key: null, auth_mode: "bearer", ...o,
});
const clientRow = (o: Partial<McpServerInput> = {}): McpServerRow => row({
  name: "cl", transport: "http", url: "https://client.example.invalid/mcp", mode: "client", auth_env: "ACME_TOKEN", ...o,
});

/** v2 외부 앱 연결(apps/builtin/connect/ui/admin.ts openForOrg)이 프리셋을 열 때 보내는 저장. */
const v2Shape = (p: (typeof MCP_SERVER_PRESETS)[number]): McpServerInput => {
  const lanC = p.mode === "client";
  return {
    name: p.name, transport: "http", url: p.url, command: null, auth_env: null, note: `${p.label} — 열었습니다`, enabled: true,
    mode: lanC ? "client" : "proxy", scope: p.scope, level: p.level, auth_mode: lanC ? null : "oauth", auth_kind: lanC ? null : p.auth_kind,
    auth_scope_key: null, pii_scrub: !!p.pii_scrub, log_args: false,
  };
};
/** 관리탭 폼(admin-mcp-servers.ts)이 프리셋을 고른 뒤 그대로 저장할 때 보내는 저장. */
const adminFormShape = (p: (typeof MCP_SERVER_PRESETS)[number]): McpServerInput => {
  const proxy = p.mode !== "client";
  return {
    name: p.name, transport: "http", url: p.url, command: null, auth_env: proxy ? null : null, note: null, enabled: true,
    mode: proxy ? "proxy" : "client", scope: proxy ? p.scope : null, level: proxy ? p.level : null,
    auth_mode: proxy ? "oauth" : null, auth_kind: proxy ? (p.auth_kind ?? null) : null, auth_scope_key: null,
    pii_scrub: proxy ? !!p.pii_scrub : false, log_args: false,
  };
};

test("K1 빈 새 서버의 기본값", () => {
  const r = row({ name: "x" });
  assert.equal(r.transport, "http");
  assert.equal(r.mode, "client");
  assert.equal(r.url, null);
  assert.equal(r.command, null);
  assert.equal(r.enabled, true);
  assert.equal(r.pii_scrub, false);
  assert.equal(r.log_args, false);
  assert.equal(r.auth_mode, null);
  assert.deepEqual(mcpControlConfig(r), { transport: "http", mode: "client", url: null, auth_env: null });
});

test("K2 저장 풀이는 종전과 같다", () => {
  const before = proxyRow();
  const kept = row({ name: "px", enabled: false }, before);
  assert.equal(kept.url, before.url, "주지 않은 칸은 이전 값");
  assert.equal(kept.auth_kind, "acme_token");
  assert.equal(kept.enabled, false);
  const toStdio = row({ name: "px", transport: "stdio", command: "node s.mjs" }, before);
  assert.equal(toStdio.url, null, "stdio 로 바꾸면 주소를 비운다");
  assert.equal(toStdio.command, "node s.mjs");
  const back = row({ name: "px", transport: "http" }, toStdio);
  assert.equal(back.command, null, "http 로 바꾸면 명령을 비운다");
  assert.equal(row({ name: "c", auth_env: "X_TOKEN", auth_kind: "k" }).auth_env, null, "자격 종류가 있으면 인증 환경변수를 비운다");
  assert.throws(() => row({ name: "o", mode: "proxy", auth_mode: "oauth" }), /auth_kind/);
});

test("K3 켜기 · 설명 · 순서만 바뀌면 통제 칸은 그대로다", () => {
  for (const before of [proxyRow(), clientRow(), row({ name: "s", transport: "stdio", command: "node a.mjs", mode: "client" })]) {
    const after = row({ name: before.name, enabled: !before.enabled, note: "새 설명", sort: 7 }, before);
    assert.deepEqual(mcpControlChanges(before, after), [], before.name);
  }
  //  화면은 모든 칸을 다시 보낸다 — 같은 값을 다시 보내는 것은 바꾸는 것이 아니다
  const b = proxyRow();
  const resent = row({ ...b, enabled: false, note: "다시 보냄" } as McpServerInput, b);
  assert.deepEqual(mcpControlChanges(b, resent), []);
});

test("K4 주소 · 명령 · 전송 · 레인", () => {
  const b = proxyRow();
  assert.deepEqual(mcpControlChanges(b, row({ name: "px", url: "https://other.example.invalid/mcp" }, b)), ["url"]);
  const s = row({ name: "s", transport: "stdio", command: "node a.mjs", mode: "client" });
  assert.deepEqual(mcpControlChanges(s, row({ name: "s", command: "node b.mjs" }, s)), ["command"]);
  assert.ok(mcpControlChanges(s, row({ name: "s", transport: "http", url: "https://x.invalid" }, s)).includes("transport"));
  const c = clientRow();
  const toProxy = mcpControlChanges(c, row({ name: "cl", mode: "proxy" }, c));
  assert.ok(toProxy.includes("mode"), toProxy.join(","));
});

test("K5 proxy 의 통제 칸 각각", () => {
  const b = proxyRow();
  const cases: Array<[Partial<McpServerInput>, string]> = [
    [{ scope: "context" }, "scope"], [{ level: "L0" }, "level"], [{ pii_scrub: false }, "pii_scrub"], [{ log_args: true }, "log_args"],
    [{ auth_kind: "github_token" }, "auth_kind"], [{ auth_scope_key: "ws-1" }, "auth_scope_key"], [{ auth_mode: "sigv4" }, "auth_mode"],
  ];
  for (const [patch, key] of cases) {
    assert.deepEqual(mcpControlChanges(b, row({ name: "px", ...patch }, b)), [key], key);
  }
  for (const k of ["transport", "mode", "url", "command", "auth_env", "scope", "level", "pii_scrub", "log_args", "auth_kind", "auth_scope_key", "auth_mode"]) {
    assert.ok(MCP_CONTROL_LABEL[k], `${k} 에 화면 이름이 있다`);
  }
});

test("K6 인증 방식 비어 있음과 bearer 는 같은 뜻이다", () => {
  const nul = proxyRow({ auth_mode: null });
  const bearer = row({ name: "px", auth_mode: "bearer" }, nul);
  assert.equal(bearer.auth_mode, "bearer", "저장 값은 바뀐다");
  assert.deepEqual(mcpControlChanges(nul, bearer), [], "뜻은 같다");
  assert.deepEqual(mcpControlChanges(bearer, row({ name: "px", auth_mode: null }, bearer)), []);
  assert.deepEqual(mcpControlChanges(nul, row({ name: "px", auth_mode: "oauth" }, nul)), ["auth_mode"]);
});

test("K7 client 레인 — 쓰이지 않는 칸은 바뀐 것이 아니고, 인증 환경변수는 잡힌다", () => {
  const c = clientRow();
  assert.deepEqual(mcpControlChanges(c, row({ name: "cl", scope: "db", level: "L0", pii_scrub: true, log_args: true }, c)), []);
  assert.deepEqual(mcpControlChanges(c, row({ name: "cl", auth_env: "OTHER_TOKEN" }, c)), ["auth_env"]);
});

test("K8 새 서버", () => {
  assert.deepEqual(mcpControlChanges(null, row({ name: "fresh", note: "아직 아무것도" })), []);
  assert.deepEqual(mcpControlChanges(null, row({ name: "fresh", url: "https://x.invalid/mcp" })), ["url"]);
  assert.deepEqual(mcpControlChanges(null, row({ name: "fresh", transport: "stdio", command: "node x.mjs" })), ["command", "transport"]);
});

test("K9 프리셋 그대로 — 두 화면이 보내는 모양 모두", () => {
  assert.ok(MCP_SERVER_PRESETS.length >= 5, "프리셋 목록이 실려 있다(관측 장치)");
  assert.ok(MCP_SERVER_PRESETS.some((p) => p.mode === "client") && MCP_SERVER_PRESETS.some((p) => p.mode !== "client"), "두 레인이 다 있다");
  for (const p of MCP_SERVER_PRESETS) {
    assert.equal(matchingMcpPreset(row(v2Shape(p))), p.name, `v2 ${p.name}`);
    assert.equal(matchingMcpPreset(row(adminFormShape(p))), p.name, `관리탭 ${p.name}`);
  }
});

test("K10 프리셋에서 한 칸만 달라도 프리셋이 아니다", () => {
  const notion = MCP_SERVER_PRESETS.find((p) => p.name === "notion")!;
  const figma = MCP_SERVER_PRESETS.find((p) => p.mode === "client")!;
  const base = v2Shape(notion);
  const off: Array<Partial<McpServerInput>> = [
    { url: "https://mcp.notion.example.invalid/mcp" }, { pii_scrub: !notion.pii_scrub }, { log_args: true }, { level: "L1" },
    { auth_kind: "other_oauth" }, { mode: "client" }, { auth_scope_key: "x" }, { scope: "db" }, { auth_mode: "bearer" },
  ];
  for (const o of off) assert.equal(matchingMcpPreset(row({ ...base, ...o })), null, JSON.stringify(o));
  assert.equal(matchingMcpPreset(row({ ...v2Shape(figma), url: "https://mcp.figma.example.invalid/mcp" })), null);
  assert.equal(matchingMcpPreset(row({ ...v2Shape(figma), auth_env: "FIGMA_TOKEN" })), null, "구성원 PC 레인에 인증 환경변수를 더하면 프리셋이 아니다");
  assert.equal(matchingMcpPreset(row({ name: "s", transport: "stdio", command: "npx figma-mcp", mode: "client" })), null);
  assert.equal(matchingMcpPreset(row({ name: "blank" })), null, "빈 서버는 어느 프리셋도 아니다");
});

test("K11 이름이 달라도 설정이 같으면 프리셋이다", () => {
  const linear = MCP_SERVER_PRESETS.find((p) => p.name === "linear")!;
  assert.equal(matchingMcpPreset(row({ ...v2Shape(linear), name: "linear-team-b" })), "linear");
});
