import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { itemsPool } from "../db/client.js";
import type { LivelyUser } from "../context.js";
import { agentAccountCapabilities } from "./agent-accounts.js";
import { memberSecretCapabilities } from "./member-secret.js";
import { oauthConnectCapabilities } from "./oauth-connect.js";
import { connectStatusCapabilities } from "./connect-status.js";
import {
  completeGoogleInstall, completeMicrosoftInstall, finishConsent, prepareSlackDataInstall, signState,
  startGithubAppConsent, startGoogleConsent, startLinearAppConsent, startMicrosoftConsent, VaultOAuthProvider,
} from "../org/credentials/oauth-broker.js";
import { GATEWAY_OWNER, memberOwner } from "../org/credentials/member-secret-store.js";
import { isConnectAccount } from "../org/credentials/connect-account.js";
import { HTTP_TOOL_PRESETS } from "../org/delivery/http-tool-presets.js";
import { recheckDueTokens } from "../org/credentials/token-recheck.js";
import { mcpServersCapabilities } from "./delivery/mcp-servers.js";

const user: LivelyUser = { userId: "owner", email: "", scopes: ["items", "memory"], projects: ["*"], tokenSource: "session" };
const all = [...agentAccountCapabilities, ...memberSecretCapabilities, ...oauthConnectCapabilities, ...connectStatusCapabilities];
const call = (name: string, input: object = {}, caller: LivelyUser = user) =>
  all.find(c => c.name === name)!.handler(input, caller, { source: "web" });
const off = /가져오기 앱이 꺼져/;

// 실제 등록·동의·회수 경로를 호출한다. DB는 격리하고, 외부 요청과 자격 쓰기는 막아 둔다.
function fixture(t: TestContext) {
  const saved = process.env.CONNECTOR_SECRET_KEY;
  process.env.CONNECTOR_SECRET_KEY = randomUUID();
  t.after(() => {
    if (saved === undefined) delete process.env.CONNECTOR_SECRET_KEY;
    else process.env.CONNECTOR_SECRET_KEY = saved;
  });
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected network"); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const db = { enabled: false, removed: [] as string[], changed: [] as boolean[], writes: 0, credentialReads: 0 };
  const tool = (name: string, kind: string) => ({ name, auth_kind: kind, kind: "http_proxy", enabled: true, level: "L0" });
  const tools = [tool("figma_get_me", "figma_token"), tool("google_drive_search", "google_drive_oauth"), tool("docs_search", "docs_key")];
  const server = (name: string) => ({ name, mode: "proxy", transport: "http", url: "https://example.invalid/tools",
    auth_mode: "oauth", auth_kind: name + "_oauth", enabled: true });
  const servers = [server("notion"), server("office")];
  t.mock.method(itemsPool, "query", async (sql: string, args: unknown[] = []) => {
    if (/FROM org_app\b/.test(sql)) return { rows: [{ enabled: db.enabled, status: "active" }] };
    if (/FROM org_runtime_config\b/.test(sql)) return { rows: [{ agent_record: true }] };
    if (/FROM agent\b/.test(sql)) return { rows: [{ id: 1, key: "worker", member_id: "agent-member", stage: "active", sponsor_member: user.userId }] };
    if (/FROM org_tool\b/.test(sql)) return { rows: tools };
    if (/FROM org_mcp_server\b/.test(sql)) return { rows: args[0] ? servers.filter(s => s.name === args[0]) : servers };
    if (/INSERT INTO member_connect_pref/.test(sql)) {
      db.changed.push(Boolean(args[2]));
      return { rows: [], rowCount: 1 };
    }
    if (/DELETE FROM member_secret/.test(sql)) {
      db.removed.push(String(args[1]));
      return { rows: [], rowCount: 0 };
    }
    if (/INSERT INTO member_secret/.test(sql)) { db.writes++; throw new Error("write blocked in test"); }
    if (/FROM member_secret.*scope_key <>/.test(sql) && args[0] !== GATEWAY_OWNER) {
      const rows = ["figma_token", "google_drive_oauth", "claude_setup_token"].map(kind =>
        ({ owner: args[0], kind, scope_key: "", secret_enc: true, meta: {} }));
      return { rows };
    }
    if (/FROM member_secret/.test(sql) && [memberOwner("owner"), memberOwner("agent-member")].includes(String(args[0]))) db.credentialReads++;
    return { rows: [], rowCount: 0 };
  });
  return db;
}

test("앱을 끄면 연결 상태를 읽어도 재확인 시각이 지난 자격을 다시 꺼내지 않는다", async t => {
  const db = fixture(t);
  const due = { kind: "figma_token", owner: memberOwner(user.userId), scope_key: "", has_secret: true, meta: {},
    label: null, created_at: null, updated_at: null, updated_by: null, last_used_at: null };
  await recheckDueTokens([due], due.kind);
  assert.equal(db.credentialReads, 0);
  db.enabled = true;
  await recheckDueTokens([due], due.kind);
  assert.equal(db.credentialReads, 1);
});

test("외부 도구 새로고침은 앱 중지를 상류 장애로 바꾸지 않고 사내 서버와 구분한다", async t => {
  const db = fixture(t);
  const refresh = (name: string) => mcpServersCapabilities.find(c => c.name === "org_mcp_refresh")!
    .handler({ name }, { ...user, scopes: ["admin"] }, { source: "web" });
  await assert.rejects(refresh("notion"), { status: 409, message: off });
  assert.equal(db.credentialReads, 0);
  await assert.rejects(refresh("office"), { status: 502 });
  db.enabled = true;
  await assert.rejects(refresh("notion"), { status: 502 });
});

test("외부 서비스 자격만 구분하고 AI 실행용과 이름이 비슷한 사내 자격은 그대로 둔다", () => {
  for (const preset of HTTP_TOOL_PRESETS) assert.equal(isConnectAccount(preset.auth_kind), true, preset.key);
  for (const kind of ["google_oauth", "clickup_token", "notion_oauth", "gitlab_oauth", "linear_oauth", "linear_app"]) {
    assert.equal(isConnectAccount(kind), true, kind);
  }
  for (const kind of ["codex_auth_json", "claude_setup_token", "anthropic_api_key", "slack_bridge_bot", "slack_bot", "github_internal", "prometheus_bearer"]) {
    assert.equal(isConnectAccount(kind), false, kind);
  }
});

test("가져오기 중지 중에는 개인 직접 사용을 다시 켜지 못하며 끄기는 허용한다", async t => {
  const db = fixture(t);
  await call("me_connect_tools_set", { app: "google", enabled: false });
  await assert.rejects(call("me_connect_tools_set", { app: " Google ", enabled: true }), off);
  assert.deepEqual(db.changed, [true]);
  db.enabled = true;
  await call("me_connect_tools_set", { app: "google", enabled: true });
  assert.deepEqual(db.changed, [true, false]);
});

test("직접·관리자 대리 등록과 기존 열쇠 확인은 막고 AI 계정·사내 자격·회수는 유지한다", async t => {
  const db = fixture(t);
  await assert.rejects(call("me_credential_set", { kind: " Github_PAT ", secret: randomUUID() }), off);
  await assert.rejects(call("me_credential_set", { kind: "github_pat", meta: { token_type: "bearer" } }), off);
  await assert.rejects(call("org_credential_set", { member: "owner", kind: " Figma_TOKEN ", secret: randomUUID() }), off);
  await assert.rejects(call("me_credential_verify", { kind: "figma_token" }), off);
  assert.equal(db.credentialReads, 0);
  assert.equal(db.writes, 0);
  for (const kind of ["claude_setup_token", "docs_key"]) {
    await assert.rejects(call("me_credential_set", { kind, secret: randomUUID() }), /write blocked in test/);
  }
  await assert.rejects(call("org_credential_set", { kind: "slack_bridge_bot", secret: randomUUID() }), /write blocked in test/);
  const { credentials } = await call("me_credentials") as { credentials: { kind: string; off?: boolean }[] };
  assert.ok(credentials.some(c => c.kind === "figma_token" && c.off));
  assert.ok(credentials.some(c => c.kind === "claude_setup_token" && !c.off));
  await assert.rejects(call("me_credential_set", { kind: "aws_role_arn" }), { status: 403 });
  await call("me_credential_delete", { kind: "figma_token" });
  assert.deepEqual(db.removed, ["figma_token"]);
});

test("가져오기를 끈 뒤에는 개인·에이전트의 기존 열쇠를 읽어 확인하지 않는다", async t => {
  const db = fixture(t);
  const results = await Promise.allSettled([
    call("me_credential_verify", { kind: "figma_token" }),
    call("agent_account_key_verify", { agent: "worker", kind: "figma_token" }),
  ]);
  assert.equal(db.credentialReads, 0);
  assert.ok(results.every(r => r.status === "rejected" && off.test(r.reason.message)));
});

test("로그인 도중 앱을 끄면 직접·중계 완료를 모두 막는다", async t => {
  const db = fixture(t);
  const relay = process.env.GOOGLE_OAUTH_RELAY_URL;
  process.env.GOOGLE_OAUTH_RELAY_URL = "https://relay.example.invalid/google";
  t.after(() => {
    if (relay === undefined) delete process.env.GOOGLE_OAUTH_RELAY_URL;
    else process.env.GOOGLE_OAUTH_RELAY_URL = relay;
  });
  db.enabled = true;
  const state = (s: string) => signState({ m: user.userId, s, k: "", n: randomUUID() });
  const consent = await startGoogleConsent("agent-member", undefined, user.userId);
  assert.ok(!consent.authorized && consent.state);
  const google = consent.state;
  db.enabled = false;
  await assert.rejects(finishConsent(google, "unused"), off);
  await assert.rejects(completeGoogleInstall(google, {}), off);
  await assert.rejects(completeMicrosoftInstall(state("microsoft"), {}), off);
  await assert.rejects(completeGoogleInstall("bad-state", {}), /state/);
  assert.ok(db.removed.includes("google_oauth"), "거절해도 일회용 검증 값은 정리한다");
  assert.equal(db.writes, 0);
});

test("개인용 추가 연결은 막고 기존 수집의 자동 갱신은 허용한다", async t => {
  const db = fixture(t);
  for (const start of [startGithubAppConsent, startMicrosoftConsent, startLinearAppConsent, prepareSlackDataInstall]) {
    await assert.rejects(start(user.userId), off);
  }
  const options = { memberId: user.userId, authKind: "notion_oauth", serverName: "notion", redirectUrl: "https://example.invalid/callback" };
  const state = signState({ m: user.userId, s: options.serverName, k: "", n: randomUUID() });
  const tokens = { access_token: randomUUID(), token_type: "bearer" };
  await assert.rejects(new VaultOAuthProvider({ ...options, state }).saveTokens(tokens), off);
  assert.equal(db.writes, 0);
  await assert.rejects(new VaultOAuthProvider(options).saveTokens(tokens), /write blocked in test/);
  assert.equal(db.writes, 1);
});

test("개인 로그인은 막고, 이전 연결과 별칭을 해제한다", async t => {
  const db = fixture(t);
  await assert.rejects(call("me_oauth_connect", { server: "google" }), off);
  const { connectors } = await call("me_oauth_connectors") as { connectors: { server: string; off?: boolean; connected: boolean }[] };
  assert.ok(connectors.some(c => c.server === "office" && !c.off));
  assert.ok(connectors.some(c => c.server === "google" && c.off && c.connected));
  assert.ok(!connectors.some(c => c.server === "notion"));
  await call("me_oauth_disconnect", { server: "google" });
  assert.ok(db.removed.includes("google_oauth") && db.removed.includes("google_drive_oauth"));
});

test("에이전트의 저장 계정은 끊기만 허용하고 사내 도구와 책임자 검사를 유지한다", async t => {
  const db = fixture(t);
  const agent = "worker", login = { agent, kind: "google_oauth" }, key = { agent, kind: "figma_token" };
  await assert.rejects(call("agent_account_key_verify", key, { ...user, userId: "stranger" }), { status: 403 });
  const view = async () => (await call("agent_accounts", { agent }) as { accounts: { kind: string; tools: number; off: boolean; own: unknown }[] }).accounts;
  const accounts = await view();
  assert.ok(accounts.some(a => a.kind === "docs_key" && a.tools === 1 && !a.off));
  assert.ok(accounts.some(a => a.kind === key.kind && a.tools === 0 && a.off && a.own));
  assert.ok(accounts.some(a => a.kind === login.kind && a.off && a.own));
  assert.ok(!accounts.some(a => a.kind === "claude_setup_token" || a.kind === "notion_oauth"));
  await assert.rejects(call("agent_account_key_set", { ...key, secret: randomUUID() }), off);
  await assert.rejects(call("agent_account_key_verify", key), off);
  await assert.rejects(call("agent_account_connect", login), off);
  assert.equal(db.writes, 0);
  assert.equal(db.credentialReads, 0);
  await call("agent_account_disconnect", login);
  assert.deepEqual(db.removed, ["google_drive_oauth"]);
  db.enabled = true;
  assert.ok((await view()).some(a => a.kind === key.kind && !a.off && a.tools === 1));
});
