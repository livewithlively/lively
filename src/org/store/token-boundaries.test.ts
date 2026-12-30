// 토큰 발급·인증·회수 경계. 저장소 질의만 대체하고 실제 권한 계산과 감사 경로를 탄다.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PoolClient } from "pg";
import { itemsPool } from "../../db/client.js";
import { SINGLE_TENANT_ID } from "../../db/tenant-column.js";
import { SAFE_SCOPES } from "../../auth/scopes.js";
import { sha256 } from "./audit.js";
import {
  expireTokenSoon, listTokens, markUsed, memberHasActiveToken, mintToken, resolveTokenHandle,
  revokeRunTokens, revokeToken, supportsSessionCredentials, verifyDbToken,
} from "./tokens.js";

type Row = Record<string, unknown>;
type Reply = { rows: Row[]; rowCount: number | null };
type Query = (sql: string, values: unknown[]) => Reply;
const rows = (...data: Row[]): Reply => ({ rows: data, rowCount: data.length });

function stubPool(t: TestContext, reply: Query) {
  const original = Object.getOwnPropertyDescriptor(itemsPool, "query");
  const url = process.env.ITEMS_DATABASE_URL;
  const calls: { sql: string; values: unknown[] }[] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    calls.push({ sql, values });
    return reply(sql, values);
  };
  Object.defineProperty(itemsPool, "query", { configurable: true, value: query });
  process.env.ITEMS_DATABASE_URL = "stub";
  t.after(() => {
    if (original) Object.defineProperty(itemsPool, "query", original);
    else Reflect.deleteProperty(itemsPool, "query");
    if (url === undefined) delete process.env.ITEMS_DATABASE_URL;
    else process.env.ITEMS_DATABASE_URL = url;
  });
  return calls;
}

const member = { userId: "me", memberId: "me", scopes: ["context"] };
const run = { ws: SINGLE_TENANT_ID, run: "19" };
const job = { ...member, runRef: run, toolCeiling: ["knowledge_get"], expiresInSec: 60 };

test("실행 토큰은 초 단위로 저장할 수 있는 1초 이상의 만료 시간이 필요하다", async t => {
  const calls = stubPool(t, () => rows());
  for (const expiresInSec of [undefined, null, 0, -1, 0.9, NaN, Infinity, "60" as unknown as number]) {
    await assert.rejects(mintToken({ ...job, expiresInSec }), /실행 토큰/, String(expiresInSec));
  }
  assert.equal(calls.length, 0);
});

const row = {
  user_id: member.userId, member_id: member.memberId, member_kind: "human", member_state: "active",
  member_scopes: ["context", "items"], token_scopes: ["context"], projects: ["project-a"],
};
const session = { workspaceId: SINGLE_TENANT_ID, sessionId: "dialog", purpose: "hook" as const };
const server = {
  user_id: "app-server:" + SINGLE_TENANT_ID + ":reports", app_id: "reports", app_server_principal: true,
  member_id: null, member_state: null, member_kind: null, member_scopes: null, app_live: true,
};
const dbError = (code: string, message = "query failed") => Object.assign(new Error(message), { code });

// 검증 함수가 DB 오류를 null로 바꾸므로 질의·부수효과는 함수가 돌아온 뒤에 확인한다.
let serial = 0;
function verification(t: TestContext) {
  let data: Reply | Error = rows(row);
  const state = { selection: rows() as Reply | Error, failUsage: false };
  const calls = stubPool(t, sql => {
    if (/SET last_used_at/.test(sql)) {
      if (state.failUsage) throw dbError("08006");
      return rows();
    }
    const result = /FROM org_session_assets/.test(sql) ? state.selection : data;
    if (result instanceof Error) throw result;
    return result;
  });
  function select(fields: Row | null | Error) {
    data = fields instanceof Error ? fields : fields === null ? rows() : rows({ ...row, ...fields });
    return "lvk_test_" + ++serial;
  }
  const check = (fields: Row | null | Error) => verifyDbToken(select(fields));
  const used = () => calls.filter(c => /SET last_used_at/.test(c.sql));
  return { state, calls, select, check, used };
}

test("유효한 토큰만 사용 기록을 남기고, 조회 실패·회수·구성원 정지는 즉시 거절한다", async t => {
  const db = verification(t);
  delete process.env.ITEMS_DATABASE_URL;
  assert.equal(await db.check({}), null);
  assert.equal(db.calls.length, 0);
  process.env.ITEMS_DATABASE_URL = "stub";
  const token = db.select({ email: "me@example.invalid", token_scopes: ["context", "admin", 7], projects: [7, "project-a"] });
  assert.deepEqual(await verifyDbToken(token), {
    userId: "me", email: "me@example.invalid", scopes: ["context"], projects: ["project-a"],
    clientId: null, resource: null, appId: null, expiresAt: null,
  });
  const [lookup] = db.calls;
  assert.match(lookup.sql, /t\.token_hash=\$1 AND t\.revoked_at IS NULL/);
  assert.match(lookup.sql, /t\.expires_at IS NULL OR t\.expires_at > now\(\)/);
  assert.deepEqual(lookup.values, [sha256(token)]);
  assert.deepEqual(db.used().map(q => q.values), [lookup.values]);
  for (const input of [null, dbError("08006"), { member_state: "disabled" }, { member_state: null }]) {
    assert.equal(await db.check(input), null);
  }
  assert.equal(db.used().length, 1);
});

test("구성원 없는 앱 서버는 켜진 앱에만 묶이며 손상된 도구 상한은 모든 도구를 막는다", async t => {
  const db = verification(t);
  const live = await db.check({ ...server, tool_ceiling: job.toolCeiling, projects: null, token_scopes: ["context", "bogus"] });
  assert.deepEqual(live, {
    userId: server.user_id, email: "", appId: "reports", appServer: true, clientId: null, resource: null,
    expiresAt: null, scopes: ["context"], projects: ["*"], toolCeiling: job.toolCeiling,
  });
  for (const tool_ceiling of [{}, ["knowledge_get", false]]) {
    assert.deepEqual((await db.check({ ...server, tool_ceiling }))?.toolCeiling, []);
  }
  for (const bad of [
    { ...server, app_live: false }, { ...server, app_live: null }, { app_server_principal: true },
    { tool_ceiling: job.toolCeiling }, { tool_ceiling: [] },
  ]) assert.equal(await db.check(bad), null);
  assert.equal(db.used().length, 3);
});

test("앱과 OAuth 토큰은 구성원의 비위험 권한 추종 표시가 있어도 동의 범위와 DB 소스 제한을 지킨다", async t => {
  const db = verification(t);
  const base = {
    member_role: "owner", follow_safe_scopes: true, token_scopes: ["db:orders"],
    expires_epoch: "1999999999.8",
  };
  for (const binding of [{ app_id: "reports" }, { client_id: "consumer", resource: "https://example.invalid/mcp" }]) {
    const identity = await db.check({ ...base, ...binding });
    assert.ok(identity);
    assert.deepEqual(identity.scopes, ["db:orders"]);
    assert.deepEqual(identity.dbSourceCeiling, ["orders"]);
    assert.deepEqual(identity.grants, { db: "read" });
    assert.equal(identity.followsMemberSafe, undefined);
    assert.equal(identity.expiresAt, 1999999999);
    assert.equal(identity.appId, binding.app_id ?? null);
    assert.equal(identity.clientId, binding.client_id ?? null);
    assert.equal(identity.resource, binding.resource ?? null);
  }
  const login = await db.check(base);
  assert.ok(login?.followsMemberSafe);
  assert.equal(login.dbSourceCeiling, undefined);
  assert.equal(login.grants?.content, "write");
  assert.equal(login.grants?.harness, "read");
  assert.equal(login.grants?.admin, undefined);
  assert.equal(login.grants?.secrets, undefined);
});

test("에이전트 작업과 사람 명의 실행은 팀이 준 관리 권한도 제외하고 실행·허용 번호를 보존한다", async t => {
  const db = verification(t);
  const privileged = {
    member_role: "guest", member_team_access: [{ team_id: 1, role: "owner" }],
    follow_member_scopes: true, tool_ceiling: job.toolCeiling,
  };
  const direct = await db.check({ ...privileged, tool_ceiling: null });
  assert.equal(direct?.grants?.admin, "write");
  assert.equal(direct?.grants?.secrets, "write");
  assert.equal(direct?.grants?.harness, "write");
  assert.ok(direct?.scopes.includes("runtime"));
  assert.ok(direct.scopes.includes("admin"));
  for (const token of [{ member_kind: "agent" }, { run_ref: run }, { run_ref: { ...run, grant: "24" } }]) {
    const id = await db.check({ ...privileged, ...token });
    assert.ok(id);
    assert.equal(id.grants?.admin, undefined);
    assert.equal(id.grants?.secrets, undefined);
    assert.equal(id.grants?.harness, "read");
    assert.equal(id.grants?.content, "write");
    assert.equal(id.scopes.includes("admin"), false);
    assert.equal(id.scopes.includes("runtime"), false);
    assert.ok(id.scopes.includes("context"));
    assert.deepEqual(id.toolCeiling, job.toolCeiling);
    assert.deepEqual(id.run, token.run_ref);
    if (token.run_ref) assert.equal(id.followsMemberSafe, undefined);
  }
});

test("실행에 신원·도구 상한이 없거나 앱 자격이 섞이면 거절하고 손상된 실행을 일반 토큰으로 바꾸지 않는다", async t => {
  const db = verification(t);
  const bound = { run_ref: run, tool_ceiling: job.toolCeiling };
  for (const invalid of [
    { tool_ceiling: null }, { member_id: null }, { app_id: "reports" },
    ...[false, "19", [], {}, { ...run, ws: "" }, { ...run, run: 19 }, { ...run, run: "" },
      { ...run, grant: "" }, { ...run, grant: null }, { ...run, execution: null },
    ].map(run_ref => ({ run_ref })),
  ]) assert.equal(await db.check({ ...bound, ...invalid }), null);
  assert.equal(db.used().length, 0);
  const execution = { session: "job-19-deadbeef", attempt: "job-19-deadbeef" };
  const run_ref = { ...run, execution };
  assert.deepEqual((await db.check({ ...bound, run_ref }))?.run, run_ref);
  assert.equal(await db.check({ ...bound, run_ref: { ...run_ref, grant: "24" } }), null);
  const changed = { ...execution, attempt: "job-19-12345678" };
  assert.equal(await db.check({ ...bound, run_ref: { ...run, execution: changed } }), null);
});

test("세션 자격은 본인에게만 연결하고 앱·실행 자격과 함께 쓰지 않는다", async t => {
  const db = verification(t);
  for (const purpose of ["hook", "mcp"]) {
    const session_scope = { ...session, purpose };
    assert.deepEqual((await db.check({ session_scope }))?.sessionCredential, session_scope);
  }
  for (const fields of [
    { user_id: "other" }, { app_id: "reports" }, { run_ref: run, tool_ceiling: [] },
    ...[{ workspaceId: 42 }, { workspaceId: "" }, { sessionId: null }, { sessionId: "" }, { purpose: "login" }]
      .map(change => ({ session_scope: { ...session, ...change } })),
  ]) assert.equal(await db.check({ session_scope: session, ...fields }), null);
  assert.equal(db.used().length, 2);
});

test("구판 세션 토큰은 선택 내역이 있거나 조회가 실패하면 거절하고, 선택 표가 생기기 전에는 유지한다", async t => {
  const db = verification(t);
  for (const label of ["session-hooks:dialog", "session-mcp:dialog"]) {
    db.state.selection = rows({});
    assert.equal(await db.check({ label }), null);
    assert.deepEqual(db.calls.at(-1)?.values, [SINGLE_TENANT_ID, "dialog"]);
    db.state.selection = dbError("08006");
    assert.equal(await db.check({ label }), null);
    db.state.selection = dbError("42P01");
    assert.equal((await db.check({ label }))?.userId, member.userId);
    db.state.selection = rows();
    assert.equal((await db.check({ label }))?.userId, member.userId);
  }
});

test("격리 노드 이름과 권한 목록은 저장된 형식을 확인한 뒤 신원에 싣는다", async t => {
  const db = verification(t);
  const guest = await db.check({ label: "guest-box:zone.1_a-b", token_scopes: [...SAFE_SCOPES] });
  assert.equal(guest?.guestNode, "zone.1_a-b");
  assert.equal(guest?.followsMemberSafe, true);
  for (const label of ["guest-box:", "guest-box:a/b", "guest-box:" + "x".repeat(65), "login:box"]) {
    const identity = await db.check({ label, token_scopes: { admin: true }, expires_epoch: "NaN" });
    assert.ok(identity);
    assert.equal(identity.guestNode, undefined);
    assert.equal(identity.followsMemberSafe, undefined);
    assert.deepEqual(identity.scopes, []);
    assert.equal(identity.expiresAt, null);
  }
});

test("앱 서버·추종·실행 자격의 필수값을 확인하고 일반 호출자의 세션 자격 발급을 막는다", async t => {
  const calls = stubPool(t, () => rows());
  await assert.rejects(mintToken({ ...member, appServerPrincipal: true }), /앱 서버/);
  await assert.rejects(mintToken({ ...member, memberId: null, followSafeScopes: true }), /구성원/);
  for (const fields of [{ toolCeiling: null }, { appId: "reports" }, { memberId: null }]) {
    await assert.rejects(mintToken({ ...job, ...fields }), /실행 토큰/);
  }
  const input = { ...member, sessionCredential: session };
  await assert.rejects(mintToken(input, "createSession", "web"), /세션 자격/);
  await assert.rejects(mintToken(input, "me", "terminal-sessions"), /세션 자격/);
  for (const fields of [
    { userId: "someone" }, { appId: "reports" }, { runRef: run }, { toolCeiling: [] }, { followSafeScopes: true },
    { sessionCredential: { ...session, sessionId: "" } },
  ]) await assert.rejects(mintToken({ ...input, ...fields }, "createSession", "terminal-sessions"), /세션 자격/);
  assert.equal(calls.length, 0);
});

test("실행 토큰 발급은 만료 초·도구 상한·허용 번호를 함께 저장하고 감사를 남긴다", async t => {
  const expires_at = "2035-01-01T00:00:00Z";
  const calls = stubPool(t, () => rows({ expires_at }));
  for (const [i, runRef] of [run, { ...run, grant: "24" }].entries()) {
    const issued = await mintToken({ ...job, runRef, expiresInSec: i ? 60.9 : 1 }, "operator", "web");
    const [insert, audit] = calls.splice(0);
    assert.equal(issued.expiresAt?.toISOString(), new Date(expires_at).toISOString());
    assert.match(insert.sql, /tool_ceiling, run_ref/);
    assert.equal(insert.values[0], sha256(issued.token));
    assert.equal(insert.values[9], i ? "60" : "1");
    assert.deepEqual(insert.values.slice(13), [JSON.stringify(job.toolCeiling), JSON.stringify(runRef)]);
    assert.match(audit.sql, /INSERT INTO org_content_audit/);
    assert.deepEqual(audit.values.slice(0, 3), ["auth_token", "me", "mint"]);
    const action = JSON.parse(String(audit.values[4]));
    assert.equal(action.run, run.run);
    assert.equal(action.grant, "grant" in runRef ? runRef.grant : undefined);
    assert.deepEqual(action.toolCeiling, job.toolCeiling);
    assert.equal(JSON.stringify(audit.values).includes(issued.token), false);
  }
});

test("일반 구성원과 에이전트의 발급 방식을 섞지 않고 두 신원을 모두 확인한다", async t => {
  const calls = stubPool(t, (sql, values) => {
    if (/SELECT kind FROM org_member/.test(sql)) return rows({ kind: values[0] === "bot" ? "agent" : "human" });
    if (/FROM agent WHERE/.test(sql)) return values[0] === "bot" ? rows({}) : rows();
    return rows({ expires_at: null });
  });
  await assert.rejects(mintToken({ ...member, memberId: null, toolCeiling: [] }), /도구 상한/);
  await assert.rejects(mintToken({ ...member, toolCeiling: [] }), /도구 상한/);
  await assert.rejects(mintToken({ ...member, userId: "bot" }), /에이전트 구성원/);
  await assert.rejects(mintToken({ userId: "bot", scopes: [] }), /에이전트 구성원/);
  await assert.rejects(mintToken({ ...member, memberId: "bot" }), /에이전트 구성원/);
  assert.equal(calls.some(c => /INSERT/.test(c.sql)), false);
  await mintToken({ ...member, userId: "bot", memberId: "bot", toolCeiling: [], expiresInSec: 30 });
  const issued = calls.find(c => /INSERT INTO auth_token/.test(c.sql));
  assert.equal(issued?.values[13], "[]");
  assert.equal(issued?.values[9], "30");
});

test("구판의 세션 자격 열 누락은 선택 내역이 없을 때만 제한 없이 재발급한다", async t => {
  const input = { ...member, sessionCredential: session };
  const issue = () => mintToken(input, "createSession", "terminal-sessions");
  let failure: Error | undefined;
  let selected = false;
  const calls = stubPool(t, sql => {
    if (failure && /INSERT INTO auth_token.+session_scope/s.test(sql)) throw failure;
    if (selected && /org_session_assets/.test(sql)) return rows({});
    return rows();
  });
  await issue();
  const inserted = calls.find(c => /INSERT INTO auth_token/.test(c.sql));
  assert.deepEqual(JSON.parse(String(inserted?.values[13])), session);
  calls.length = 0;
  failure = dbError("42703", "session_scope");
  selected = true;
  await assert.rejects(issue(), /세션 자격을 저장할 수 없습니다/);
  assert.equal(calls.filter(c => /INSERT/.test(c.sql)).length, 1);
  calls.length = 0;
  selected = false;
  await issue();
  assert.deepEqual(calls.filter(c => /INSERT INTO auth_token/.test(c.sql)).map(c => c.values.length), [14, 13]);
  assert.equal(calls.filter(c => /org_content_audit/.test(c.sql)).length, 1);
  for (failure of [dbError("42703", "tool_ceiling"), dbError("08006", "session_scope")]) {
    calls.length = 0;
    await assert.rejects(issue(), failure);
    assert.equal(calls.some(c => /org_session_assets|org_content_audit/.test(c.sql)), false);
  }
});

test("구성원 추종 열만 없으면 저장점을 복원한 뒤 좁은 권한으로 발급하고 실제 결과를 감사한다", async t => {
  const pool = stubPool(t, () => rows());
  const input = { ...member, followSafeScopes: true };
  const writes: { sql: string; values: unknown[] }[] = [];
  let failure: Error | undefined;
  const client = { async query(sql: string, values: unknown[] = []) {
    writes.push({ sql, values });
    if (failure && /follow_safe_scopes/.test(sql)) throw failure;
    return rows();
  } } as unknown as PoolClient;
  const issue = () => mintToken(input, "me", "cli", client);
  assert.equal((await issue()).followSafeScopes, true);
  assert.match(writes[0].sql, /^SAVEPOINT/);
  assert.match(writes[2].sql, /^RELEASE SAVEPOINT/);
  writes.length = 0;
  failure = dbError("42703", "follow_safe_scopes");
  assert.equal((await issue()).followSafeScopes, false);
  assert.match(writes[2].sql, /^ROLLBACK TO SAVEPOINT/);
  assert.doesNotMatch(writes[3].sql, /follow_safe_scopes/);
  assert.equal(JSON.parse(String(writes[4].values[4])).followSafeScopes, false);
  const missingDetail = Object.defineProperty(dbError("42703"), "message", { value: undefined });
  for (failure of [missingDetail, dbError("42703", "tool_ceiling"), dbError("08006", "follow_safe_scopes")]) {
    writes.length = 0;
    await assert.rejects(issue(), failure);
    assert.equal(writes.length, 2);
  }
  assert.ok(pool.every(q => q.sql.includes("FROM agent WHERE")));
});

test("같은 실행 번호라도 워크스페이스와 허용을 구별하고, 옛 스키마와 저장 오류를 구별한다", async t => {
  let failure: Error | undefined;
  const calls = stubPool(t, () => {
    if (failure) throw failure;
    return { rows: [], rowCount: 2 };
  });
  assert.equal(await revokeRunTokens({ ws: run.ws }), 0);
  assert.equal(calls.length, 0);
  assert.equal(await revokeRunTokens(run), 2);
  assert.equal(await revokeRunTokens({ ws: "elsewhere", grant: "24" }), 2);
  assert.equal(await revokeRunTokens({ ...run, grant: "24" }), 2);
  assert.deepEqual(calls.map(c => c.values), [[run.ws, "19", null], ["elsewhere", null, "24"], [run.ws, "19", "24"]]);
  assert.match(calls[0].sql, /revoked_at IS NULL AND run_ref->>'ws' = \$1/);
  assert.match(calls[0].sql, /run_ref->>'run' = \$2/);
  assert.match(calls[0].sql, /run_ref->>'grant' = \$3/);
  failure = dbError("42703");
  assert.equal(await revokeRunTokens(run), 0);
  failure = dbError("08006");
  await assert.rejects(revokeRunTokens(run), failure);
});

test("동일한 앞자리로 여럿이 조회되면 거절하고, 단일 토큰 회수와 만료 단축은 변경된 경우만 감사한다", async t => {
  const hash = sha256("example");
  const prefix = hash.slice(0, 12);
  const expires_at = "2035-01-01T00:00:00Z";
  let matches = 2, revoked = false;
  const calls = stubPool(t, (sql, values) => {
    if (/token_hash LIKE/.test(sql)) return rows({ n: matches, hash });
    if (/org_content_audit/.test(sql)) return rows();
    if (values[0] !== hash) return { rows: [], rowCount: null };
    if (/^SELECT/.test(sql)) return rows({});
    if (revoked) return rows();
    if (/SET revoked_at/.test(sql)) revoked = true;
    return rows({ expires_at });
  });
  assert.deepEqual(await resolveTokenHandle(null as unknown as string), { ok: false, reason: "empty" });
  assert.deepEqual(await resolveTokenHandle(prefix + "%"), { ok: false, reason: "not-hex" });
  assert.deepEqual(await resolveTokenHandle(prefix.slice(1)), { ok: false, reason: "too-short" });
  assert.deepEqual(await resolveTokenHandle(hash + "0"), { ok: false, reason: "too-long" });
  assert.deepEqual(await resolveTokenHandle(hash), { ok: true, tokenHash: hash });
  assert.equal(calls.length, 0);
  assert.deepEqual(await resolveTokenHandle(prefix), { ok: false, reason: "ambiguous", matches: 2 });
  assert.deepEqual(calls[0].values, [prefix]);
  matches = 0;
  assert.deepEqual(await resolveTokenHandle(prefix), { ok: false, reason: "not-found" });
  matches = 1;
  assert.deepEqual(await resolveTokenHandle(prefix), { ok: true, tokenHash: hash });
  assert.equal(await expireTokenSoon(hash, 65.9), true);
  assert.equal(await revokeToken(hash, "me", "web"), "revoked");
  assert.equal(await revokeToken(hash), "already-revoked");
  assert.equal(await revokeToken(sha256("unknown")), "not-found");
  assert.equal(await expireTokenSoon(hash, -1), false);
  const expires = calls.filter(c => /SET expires_at/.test(c.sql));
  assert.deepEqual(expires.map(c => c.values), [[hash, "65"], [hash, "0"]]);
  assert.match(expires[0].sql, /expires_at IS NULL OR expires_at > now\(\) \+/);
  const audits = calls.filter(c => /org_content_audit/.test(c.sql));
  assert.deepEqual(audits.map(c => c.values.slice(1, 3)), [[hash, "expire"], [hash, "revoke"]]);
  assert.deepEqual(JSON.parse(String(audits[0].values[4])), { expires_at });
  assert.deepEqual(audits[1].values.slice(5, 7), ["me", "web"]);
});

test("사용 기록 실패는 인증을 막지 않으며 다음 요청에서 재시도하고 성공하면 잠시 합친다", async t => {
  const db = verification(t);
  const token = db.select({});
  db.state.failUsage = true;
  assert.ok(await verifyDbToken(token));
  db.state.failUsage = false;
  assert.ok(await verifyDbToken(token));
  assert.ok(await verifyDbToken(token));
  assert.equal(db.used().length, 2);
  assert.equal(db.calls.filter(c => c.sql.includes("FROM auth_token")).length, 3);
});

test("구성원 없는 앱 서버를 발급할 때 앱과 도구 상한을 같이 저장하고 사람 권한을 복사하지 않는다", async t => {
  const calls = stubPool(t, () => rows());
  await mintToken({
    userId: server.user_id, scopes: ["items"], appId: server.app_id, projects: ["project-a"],
    appServerPrincipal: true, toolCeiling: job.toolCeiling,
  });
  const insert = calls[0];
  assert.match(insert.sql, /INSERT INTO auth_token/);
  assert.deepEqual(insert.values.slice(1, 6), [server.user_id, '["items"]', '["project-a"]', null, null]);
  assert.deepEqual(insert.values.slice(10), [server.app_id, false, true, JSON.stringify(job.toolCeiling)]);
});

test("세션 자격 지원 여부와 발급 목록을 조회하고, 접속 오류나 빈 결과를 활성 토큰으로 세지 않는다", async t => {
  const listed = [{ user_id: "me", follows_member: "safe" }, { user_id: "bot", follows_member: null }];
  let reply: Reply | Error = rows(...listed);
  const calls = stubPool(t, () => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
  assert.equal(await supportsSessionCredentials(), true);
  assert.deepEqual(await listTokens(), listed);
  assert.equal(await memberHasActiveToken("me"), true);
  assert.match(calls[2].sql, /member_id=\$1 AND revoked_at IS NULL/);
  assert.deepEqual(calls[2].values, ["me"]);
  reply = { rows: [], rowCount: null };
  assert.equal(await memberHasActiveToken("me"), false);
  reply = dbError("42703");
  assert.equal(await supportsSessionCredentials(), false);
  reply = dbError("08006");
  await assert.rejects(supportsSessionCredentials(), reply);
  assert.equal(await memberHasActiveToken("me"), false);
  const before = calls.length;
  delete process.env.ITEMS_DATABASE_URL;
  assert.equal(await memberHasActiveToken("me"), false);
  assert.equal(calls.length, before);
});

test("조회·변경 건수가 비어 있으면 회수나 만료 변경에 성공했다고 보고하지 않는다", async t => {
  const calls = stubPool(t, () => ({ rows: [], rowCount: null }));
  assert.equal(await revokeRunTokens(run), 0);
  assert.equal(await expireTokenSoon(sha256("absent"), 10), false);
  assert.deepEqual(await resolveTokenHandle("123456abcdef"), { ok: false, reason: "not-found" });
  assert.equal(calls.some(c => c.sql.includes("org_content_audit")), false);
});

test("같은 사용 기록은 합치고 2만 건이 차면 오래된 항목을 다시 기록할 수 있다", async t => {
  let writes = 0;
  const calls = stubPool(t, (_sql, [hash]) => {
    if (hash === "first") writes++;
    return rows();
  });
  markUsed("web_session", "first");
  markUsed("web_session", "first");
  assert.equal(writes, 1);
  for (let i = 0; i < 20_000; i++) {
    markUsed("web_session", "session-" + i);
    if (i % 100 === 0) {
      calls.length = 0;
      await Promise.resolve();
    }
  }
  markUsed("web_session", "first");
  assert.equal(writes, 2);
});
