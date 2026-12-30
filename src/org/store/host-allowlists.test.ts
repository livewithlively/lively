// 고객 설정이 우리 서버의 것(환경변수 · 내부 호스트)을 가리키지 못한다 (#6677) — DB 는 가짜, 바깥 요청은 없다.
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { dbSourcesCapabilities } from "../../capabilities/delivery/db-sources.js";
import { runtimeConfigCapabilities } from "../../capabilities/delivery/runtime-config.js";
import { toolsCapabilities } from "../../capabilities/delivery/tools.js";
import { HttpError } from "../../capabilities/rest-util.js";
import { itemsPool } from "../../db/client.js";
import { getMysqlPool } from "../../db/mysql-engine.js";
import { getSourceConfig, refreshSources, resolvePgPoolSpec } from "../../db/sources.js";
import { secretRefVerdict } from "../../db/source-guard.js";
import { runHttpProxyTool } from "../../mcp/dynamic-tools.js";
import type { OrgTool } from "./tools.js";
import { getRuntimeConfig, HOST_ALLOWLISTS, hostAllowlistRefusal, sessionMemoryRefusal, updateRuntimeConfig } from "./runtime-config.js";

const KEY = "LIVELY_TENANT_HEADER_SECRET", SECRET = "서버만-아는-값", ENV_NAME = "T6677_SERVER_SECRET";
const saved = process.env[KEY];
const mode = (managed: boolean): void => { if (managed) process.env[KEY] = "시험용"; else delete process.env[KEY]; };

const FULL = { allowed_auth_envs: [ENV_NAME], allowed_db_secret_refs: [ENV_NAME, "aws-sm:ap-northeast-2/prod/db", "gcp-sm:p/db"], allowed_db_hosts: ["DB.Internal"], allowed_internal_hosts: ["MCP.internal"] };
const db = { row: undefined as Record<string, unknown> | undefined, sources: [] as unknown[], writes: [] as unknown[][] };
// 대본에 없는 질의는 던진다 — 조용히 빈 답을 주면 시험이 아무것도 안 보면서 통과한다.
(itemsPool as unknown as { query: unknown }).query = async (sqlIn: unknown, params: unknown[] = []) => {
  const sql = String(sqlIn).replace(/\s+/g, " ");
  if (/INSERT INTO org_runtime_config/.test(sql)) { db.writes.push(params); return { rows: [] }; }
  if (/FROM org_runtime_config/.test(sql)) return { rows: db.row ? [db.row] : [] };
  if (/FROM org_db_source/.test(sql)) return { rows: db.sources };
  if (/FROM org_tool\b/.test(sql)) return { rows: [{ name: "new_tool", kind: "http_proxy" }] };   // 이미 있는 이름 — 이름 겹침 검사를 건너뛴다
  if (/INSERT INTO org_content_audit|FROM org_profile/.test(sql)) return { rows: [] };
  throw new Error(`대본에 없는 SQL: ${sql.slice(0, 140)}`);
};
beforeEach(() => { db.row = { ...FULL, url_allowlist: ["api.example"] }; db.sources = []; db.writes = []; process.env[ENV_NAME] = SECRET; });
afterEach(() => { if (saved === undefined) delete process.env[KEY]; else process.env[KEY] = saved; delete process.env[ENV_NAME]; });
const four = (c: Record<string, unknown>): unknown[] => HOST_ALLOWLISTS.map((k) => c[k]);
/** 저장문에 실린 네 목록(HOST_ALLOWLISTS 순서). */
const written = (w: unknown[]): unknown[] => [w[3], w[5], w[6], w[7]].map((x) => JSON.parse(String(x)));

test("F1 자가호스팅은 적힌 그대로 읽는다(호스트는 소문자)", async () => {
  mode(false);
  assert.deepEqual(four(await getRuntimeConfig() as never), [FULL.allowed_auth_envs, FULL.allowed_db_secret_refs, ["db.internal"], ["mcp.internal"]]);
});
test("F2 ★ 매니지드는 무엇이 적혀 있든 넷 다 빈 목록이다 · 외부 호스트 목록은 그대로다", async () => {
  mode(true);
  const c = await getRuntimeConfig();
  assert.deepEqual(four(c as never), [[], [], [], []]);
  assert.deepEqual(c.url_allowlist, ["api.example"]);
});
test("F3 행이 없거나 값이 깨져 있어도 빈 목록이다", async () => {
  for (const managed of [true, false]) {
    mode(managed);
    for (const row of [undefined, { allowed_auth_envs: "X", allowed_db_secret_refs: null, allowed_db_hosts: { a: 1 } }]) {
      db.row = row;
      assert.deepEqual(four(await getRuntimeConfig() as never), [[], [], [], []]);
    }
  }
});
test("F4 ★ 매니지드에서 무관한 설정을 저장해도 적힌 네 목록을 지우지 않는다", async () => {
  mode(true);
  await updateRuntimeConfig({ url_allowlist: ["new.example"] });
  assert.equal(db.writes.length, 1);
  assert.deepEqual(written(db.writes[0]), [FULL.allowed_auth_envs, FULL.allowed_db_secret_refs, ["db.internal"], ["mcp.internal"]]);
  assert.deepEqual(JSON.parse(String(db.writes[0][4])), ["new.example"]);
});

const save = (body: Record<string, unknown>, userId = "u"): Promise<unknown> => {
  const cap = runtimeConfigCapabilities.find((c) => c.name === "org_runtime_update");
  assert.ok(cap, "저장 도구를 못 찾았다");
  return Promise.resolve(cap.handler(body as never, { userId, scopes: ["admin"] } as never));
};
test("F5 ★ 매니지드에서 넷 중 하나라도 채워 저장하면 거절하고 아무것도 쓰지 않는다", async () => {
  mode(true);
  for (const k of HOST_ALLOWLISTS) {
    await assert.rejects(save({ [k]: [ENV_NAME] }), (e) => e instanceof HttpError && e.status === 400 && e.message.includes(k), k);
    assert.ok(hostAllowlistRefusal({ [k]: ["x"] }, true), k);
  }
  assert.equal(db.writes.length, 0);
});
test("F6 매니지드에서 비우는 저장과 외부 호스트 저장은 된다", async () => {
  mode(true);
  await save({ url_allowlist: ["a.example"], allowed_auth_envs: [] });
  assert.deepEqual(written(db.writes[0])[0], []);
  assert.equal(hostAllowlistRefusal({}, true), null);
});
test("F7 자가호스팅에서는 종전대로 채워 저장한다", async () => {
  mode(false);
  await save({ allowed_auth_envs: ["A_TOKEN"], allowed_db_hosts: ["Localhost"] });
  assert.deepEqual(written(db.writes[0]), [["A_TOKEN"], FULL.allowed_db_secret_refs, ["localhost"], ["mcp.internal"]]);
});

const tool = { name: "t", kind: "http_proxy", enabled: true, method: "GET", url: "https://api.example/x", auth_env: ENV_NAME, auth_kind: null, level: "L0" } as unknown as OrgTool;
test("F8 ★ 이미 만들어 둔 도구도 매니지드에서는 서버 환경변수를 못 쓴다 — 값이 오류에 새지 않는다", async () => {
  mode(true);
  await assert.rejects(runHttpProxyTool(tool, {}, null), (e) => /허용 목록/.test((e as Error).message) && !(e as Error).message.includes(SECRET));
});
const source = (driver: string, auth_ref: string): Record<string, unknown> => ({
  name: "s", enabled: true, driver, url: `${driver === "mysql" ? "mysql" : "postgres"}://u@db.example/app`, auth_mode: "password", auth_ref, rls: null, max_rows: null, timeout_ms: null, table_default: "deny",
});
test("F9 ★ 이미 만들어 둔 DB 연결도 매니지드에서는 환경변수 · 클라우드 시크릿을 비밀번호로 못 쓴다(두 종류 모두)", async (t) => {
  mode(true);
  const dsn = process.env.ITEMS_DATABASE_URL;
  process.env.ITEMS_DATABASE_URL = "postgres://x@127.0.0.1:1/x";   // 비어 있으면 소스 목록을 아예 안 읽는다. 질의는 위 가짜가 받는다
  t.after(() => { if (dsn === undefined) delete process.env.ITEMS_DATABASE_URL; else process.env.ITEMS_DATABASE_URL = dsn; });
  for (const ref of FULL.allowed_db_secret_refs) {
    db.sources = [source("postgres", ref)]; await refreshSources(true);
    await assert.rejects(resolvePgPoolSpec(getSourceConfig("s")!), /허용목록/, `pg ${ref}`);
    db.sources = [source("mysql", ref)]; await refreshSources(true);
    await assert.rejects(getMysqlPool("s"), /허용목록/, `mysql ${ref}`);
  }
});
test("F9b 새로 등록할 때도 거절하고, 매니지드에서는 될 수 없는 길(목록에 추가)을 권하지 않는다", async () => {
  const find = (list: Array<{ name: string; handler: unknown }>, name: string) => list.find((c) => c.name === name)!.handler as (i: unknown, u: unknown) => Promise<unknown>;
  const user = { userId: "u", scopes: ["admin", "runtime"] };
  const reg = {
    tool: () => find(toolsCapabilities, "org_tool_upsert")({ name: "new_tool", kind: "http_proxy", description: "d", scope: "items", method: "GET", url: "https://api.example/x", auth_env: "NOT_LISTED" }, user),
    db: () => find(dbSourcesCapabilities, "org_db_source_upsert")({ name: "s2", driver: "postgres", url: "postgres://u@203.0.113.10/app", auth_ref: "NOT_LISTED" }, user),
  };
  for (const [k, go] of Object.entries(reg)) {
    mode(true);
    await assert.rejects(async () => go(), (e) => e instanceof HttpError && e.status === 400 && /서버의 환경변수/.test(e.message) && !/먼저 추가/.test(e.message), k);
    mode(false);
    await assert.rejects(async () => go(), (e) => e instanceof HttpError && e.status === 400 && /먼저 추가해 주세요/.test(e.message), k);
  }
});
test("F10 라이블리 금고를 쓰는 DB 연결은 이 판정에 걸리지 않는다", () => {
  assert.deepEqual(secretRefVerdict("s", "lively:s", []), { ok: true, vault: true });
});

// 세션의 기본 메모리는 매니지드에서 운영이 정한다(#6705) — 컴퓨팅 크레딧 1배의 기준이라, 워크스페이스가 스스로 올리면 큰 사양을 1배로 쓴다.
const MEM = { session_memory_policy: { per_session_max_mb: 8192, per_session_high_mb: 6144 } };
test("M1 ★ 매니지드에서 워크스페이스의 관리자는 세션 기본 메모리를 바꾸지 못하고, 함께 보낸 것도 쓰지 않는다", async () => {
  mode(true);
  for (const body of [MEM, { session_memory_policy: { per_session_request_mb: 64 } }, { session_memory_policy: {} }, { ...MEM, url_allowlist: ["a.example"] }]) {
    await assert.rejects(save(body), (e) => e instanceof HttpError && e.status === 403 && /CPU와 메모리/.test(e.message), JSON.stringify(body));
  }
  assert.equal(db.writes.length, 0);
});
test("M2 계정 서버가 내려보내는 값(운영 계정)과, 이 칸이 없는 저장은 그대로 받는다", async () => {
  mode(true);
  await save({ ...MEM, session_reclaim_policy: { idle_ttl_minutes: 60 } }, "admin");
  await save({ session_reclaim_policy: { idle_ttl_minutes: 60 } });
  assert.equal(db.writes.length, 2);
  assert.ok(db.writes[0]!.some((x) => typeof x === "string" && x.includes('"per_session_max_mb":8192')), "운영이 정한 값이 저장된다");
});
test("M3 자가호스팅에서는 관리자가 종전대로 정한다", async () => {
  mode(false);
  await save(MEM); assert.equal(db.writes.length, 1);
  assert.deepEqual([sessionMemoryRefusal(MEM, "u", false), sessionMemoryRefusal({}, "u", true), sessionMemoryRefusal(MEM, "admin", true)], [null, null, null]);
});
