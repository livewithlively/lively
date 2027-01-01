import assert from "node:assert/strict";
import test from "node:test";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { itemsPool } from "../db/client.js";
import { HTTP_TOOL_PRESETS } from "../org/delivery/http-tool-presets.js";
import { MCP_SERVER_PRESETS } from "../org/delivery/mcp-server-presets.js";
import { appOfMcpServer, appOfToolName } from "../org/connect-tool-names.js";
import { createOptionalAppGate } from "../apps/optional-package-gate.js";
import { personalToolFor, registerDynamicTools, runHttpProxyTool, sharedAppTools } from "./dynamic-tools.js";
import { callProxyTool, callProxyToolForCollect, proxiedToolNames, proxyToolName, registerProxiedMcpTools, sharedServerTools } from "./mcp-proxy.js";
import type { OrgTool } from "../org/store/tools.js";
import { registerDbTools, runReadQuery } from "../tools/db.js";
import { refreshSources } from "../db/sources.js";
import { dbSourcesCapabilities } from "../capabilities/delivery/db-sources.js";
import { splitAppTools } from "../capabilities/app-tools.js";
import { channelPolicyCapabilities } from "../capabilities/channel-policy.js";
import type { LivelyUser } from "../context.js";
import { runMetricMeasure } from "../scheduler/actions/metric-measure.js";
import { MEASURE_JOB_ID } from "../v6/record/measure.js";

// 클라이언트가 직접 붙는 서버는 게이트웨이에 등록되지 않는다.
const proxyPresets = MCP_SERVER_PRESETS.filter(p => p.mode !== "client");
const proxyNames = proxyPresets.map(p => proxyToolName(p.name, "search"));
const googleServers = ["google-gmail", "google-drive", "google-calendar"];

test("가져오기를 중지하면 모든 기본 외부 서비스 도구가 직접 호출 목록에서 빠진다", async () => {
  const gate = createOptionalAppGate(async id => id !== "connect");
  const tools = HTTP_TOOL_PRESETS.flatMap(group => group.tools);
  assert.ok(tools.some(t => t.name === "google_drive_search"));
  assert.ok(tools.some(t => t.name === "github_get_issue"));
  assert.deepEqual((await gate.visibleTools(tools)).map(t => t.name), []);
  const keep = ["ext__office__search", "ext__google-office__search", "prom_query", "slack_bridge_call"];
  const listed = await gate.visibleTools([...proxyNames, ...keep].map(name => ({ name })));
  assert.deepEqual(listed.map(t => t.name), keep);
  for (const name of proxyNames) await assert.rejects(gate.assertEnabled(name), /꺼져/);
});

test("기본 프록시와 그 도구가 같은 앱의 개인 설정을 따른다", () => {
  for (const name of googleServers) assert.ok(proxyPresets.some(p => p.name === name), name);
  for (const { name } of proxyPresets) {
    const app = googleServers.includes(name) ? "google" : name;
    assert.equal(appOfMcpServer(name), app, name);
    assert.equal(appOfToolName(proxyToolName(name, "search")), app, name);
  }
  assert.equal(appOfMcpServer(" Google-Drive "), "google");
  assert.equal(appOfMcpServer("google-office"), null);
  const writes = googleServers.map(name => ({ name: proxyToolName(name, "create"), level: "L2" }));
  assert.deepEqual(splitAppTools(writes, "google"), [], "구글 쓰기 도구 일괄 변경 범위는 늘리지 않는다");
});

test("가져오기를 끄면 기존·신규 연결과 수집이 멈추고 사내 도구는 유지된다", async t => {
  // 실제 등록·호출·계정 선택을 거친다. 주소는 외부 통신을 할 수 없으며,
  // 수집 호출은 개인 신원이 없어서 서명 전에 끝난다.
  const url = "http://example.invalid/no-request";
  const remote = { name: "google_drive_search", kind: "http_proxy", url, method: "GET", level: "L0", scope: "items", auth_kind: null as string | null };
  const service = { mode: "proxy", url, transport: "http", level: "L0", scope: "items", tools_snapshot: [{name: "search"}] };
  const services = proxyPresets.map(({ name, scope }) => ({ ...service, name, scope }));
  const actor = { userId: "reader", scopes: ["items", "code"], projects: ["*"] };
  const agent = { kind: "agent", memberId: "worker" } as const;
  let enabled: boolean | undefined, switches = 0;
  t.mock.method(itemsPool, "query", async (sql: string, args: unknown[] = []) => {
    if (/FROM org_app\b/.test(sql)) {
      assert.match(sql, /source->>'kind'\s*=\s*'builtin'/);
      assert.match(sql, /tenant_id/);
      assert.deepEqual(args[0], ["connect"]);
      switches++;
      return { rows: enabled == null ? [] : [{ id: "connect", enabled, status: "active" }] };
    }
    if (/FROM org_tool\b/.test(sql)) return { rows: [remote, { ...remote, name: "office_lookup" }] };
    if (/FROM org_mcp_server\b/.test(sql)) {
      const named = services.find(s => s.name === args[0]);
      if (named) return { rows: [{ ...named, auth_mode: "sigv4" }] };
      return { rows: [...services, { ...service, name: "office" }] };
    }
    if (/FROM member_connect_pref\b/.test(sql) && args[0] === actor.userId) return { rows: [{ app: "google" }] };
    return { rows: [] };
  });
  type Handler = (args: object, extra: object) => Promise<{ isError: boolean; content: { text: string }[] }>;
  const register = async () => {
    const handlers = new Map<string, Handler>();
    const server = { registerTool: (name: string, _cfg: unknown, handle: Handler) => handlers.set(name, handle) } as unknown as McpServer;
    await registerDynamicTools(server);
    await registerProxiedMcpTools(server);
    return handlers;
  };
  const shared = async () => [...await sharedAppTools(agent), ...await sharedServerTools(agent)].map(t => t.name);
  const internal = ["office_lookup", "ext__office__search"];
  const all = [remote.name, internal[0], ...proxyNames, internal[1]];
  const first = await register();
  assert.deepEqual([...first.keys()], all, "미설치가 기본인 구판에서는 종전대로 등록한다");
  assert.deepEqual(await shared(), all);
  enabled = false;
  assert.deepEqual([...(await register()).keys()], internal);
  assert.deepEqual(await shared(), internal);
  assert.deepEqual(await proxiedToolNames(), all.slice(2), "중지 중에도 같은 이름의 다른 앱에 배정되지 않게 등록 이름을 유지한다");
  remote.auth_kind = "google_oauth";
  assert.equal(await personalToolFor(remote.name, actor.userId), "absent");
  for (const name of [remote.name, ...proxyNames]) {
    const out = await first.get(name)!({}, { authInfo: { extra: actor } });
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /가져오기 앱이 꺼져/, name);
  }
  await assert.rejects(runHttpProxyTool(remote as OrgTool, {}, actor.userId), /꺼져/);
  for (const { name } of services) await assert.rejects(callProxyTool(name, "search", {}, null), /꺼져/, name);
  const before = switches;
  for (const { name } of services) await assert.rejects(callProxyToolForCollect(name, "search", {}, null), /꺼져/, name);
  assert.equal(switches - before, services.length, "수집도 호출 직전에 웍스의 허용을 다시 확인한다");
  remote.auth_kind = null;
  enabled = true;
  for (const { name } of services) await assert.rejects(callProxyToolForCollect(name, "search", {}, null), /개인 신원/, name);
  assert.deepEqual([...(await register()).keys()], all);
  assert.deepEqual(await shared(), all);
  for (const name of googleServers) {
    const out = await callProxyTool(name, "search", {}, actor.userId);
    assert.equal(out.isError, true);
    assert.match((out.content[0] as { text: string }).text, /google .*내 계정으로 직접 사용/, name);
  }
});

test("가져오기를 끄면 슬랙에 새로 묻지 않고 저장된 채널 정책을 보여 준다", async t => {
  const actor = { userId: "reader", tokenSource: "session" } as LivelyUser;
  const queries: string[] = [];
  t.mock.method(itemsPool, "query", async (sql: string) => {
    queries.push(sql);
    if (/FROM org_app\b/.test(sql)) return { rows: [{ enabled: false, status: "active" }] };
    if (/FROM member_channel_policy\b/.test(sql)) return { rows: [
      { channel_id: "C123", channel_name: "team", allow_read: true, allow_write: false, legacy: false },
    ] };
    return { rows: [] };
  });
  const channels = channelPolicyCapabilities.find(c => c.name === "me_slack_channels")!;
  const result = await channels.handler({}, actor, { source: "web" }) as {
    error: string; channels: { id: string; from_policy: boolean }[];
  };
  assert.match(result.error, /가져오기 앱이 꺼져/);
  assert.deepEqual(result.channels.map(c => [c.id, c.from_policy]), [["C123", true]]);
  assert.equal(queries.length, 2, "저장한 정책과 앱 상태만 읽고 자격을 조회하지 않는다");
});

test("직접 DB 호출은 실제 소스로 판정하고 내장 self와 지표 계산의 권한 검사는 유지한다", async t => {
  const saved = process.env.ITEMS_DATABASE_URL;
  process.env.ITEMS_DATABASE_URL = "postgres://example.invalid/unreachable";
  t.after(() => {
    if (saved === undefined) delete process.env.ITEMS_DATABASE_URL;
    else process.env.ITEMS_DATABASE_URL = saved;
  });
  let enabled = true, sourceName = "remote";
  // 두 문장이라 단일 문장 검사에서 멈춘다. 실제 데이터베이스에 연결하지 않는다.
  const sql = "SELECT 1; SELECT 2";
  const actor = { userId: "reader", scopes: ["db", "admin"], projects: ["*"] } as LivelyUser;
  const metric = { id: 1, metric_key: "requests", kind: "number", grain: "day", source: "remote", query_sql: sql, defined_by: actor.userId };
  t.mock.method(itemsPool, "query", async (sql: string, args: unknown[] = []) => {
    if (/FROM metric_def\b/.test(sql)) return { rows: [metric] };
    if (/FROM org_member\b/.test(sql) && args[0] === actor.userId) return { rows: [{ id: actor.userId, scopes: actor.scopes, state: "active" }] };
    if (/FROM org_app\b/.test(sql)) return { rows: [{ status: "active", enabled }] };
    if (/FROM org_db_source\b/.test(sql)) return { rows: [{
      name: sourceName, enabled: true, driver: "postgres", url: "postgres://example.invalid/remote",
    }] };
    return { rows: [] };
  });
  const extra = { authInfo: { extra: actor } };
  type Handler = (args: object, extra: object) => Promise<{ content: { text: string }[] }>;
  const handlers = new Map<string, Handler>();
  registerDbTools({ registerTool: (name: string, _cfg: unknown, handle: Handler) => handlers.set(name, handle) } as unknown as McpServer);
  const list = async () => {
    const reply = await handlers.get("db_sources")!({}, extra);
    return (JSON.parse(reply.content[0].text).sources as { name: string }[]).map(s => s.name).sort();
  };
  const query = (source?: string) => handlers.get("db_query")!({ sql, source }, extra);
  await refreshSources(true);
  assert.deepEqual(await list(), ["remote", "self"]);
  enabled = false;
  assert.deepEqual(await list(), ["self"]);
  await assert.rejects(query("remote"), /꺼져/);
  await assert.rejects(query(), /꺼져/);
  await assert.rejects(handlers.get("db_schema")!({ source: "remote", table: "org_credential" }, extra), /꺼져/);
  const adminSchema = dbSourcesCapabilities.find(c => c.name === "org_db_source_schema")!;
  await assert.rejects(adminSchema.handler({ source: "remote" }, actor, { source: "web" }), /꺼져/);
  await assert.rejects(query("self"), /single statement/);
  await assert.rejects(runReadQuery(actor, sql, "remote", null, "metric"), /single statement/);
  // 실행기가 조회 목적을 빼먹으면 SQL 검사 전에 가져오기 중지 오류로 바뀐다.
  const run = await runMetricMeasure({}, { id: MEASURE_JOB_ID, action: "metric_measure", interval_sec: 3600 });
  const { failures } = run.summary as { failures: { metric: string; reason: string }[] };
  assert.equal(run.status, "ok");
  assert.deepEqual(failures.map(f => f.metric), [metric.metric_key]);
  assert.match(failures[0].reason, /single statement/);
  sourceName = "self";
  await refreshSources(true);
  assert.deepEqual(await list(), []);
  await assert.rejects(query("self"), /꺼져/);
  enabled = true;
  await assert.rejects(query("self"), /single statement/);
});
