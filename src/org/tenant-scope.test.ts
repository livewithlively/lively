// 모듈이 기억하는 값을 워크스페이스마다 따로 두는가(#4038 · perTenantState).
//  실제 함수를 워크스페이스 둘에서 A, B, A 차례로 부르고, 데이터베이스의 답만 워크스페이스마다 다르게 준다.
//  실행: npm run build && node --test dist/org/tenant-scope.test.js  (데이터베이스 불요)
process.env.ITEMS_DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:1/unused";
import assert from "node:assert/strict";
import test from "node:test";
import { withTenant, currentTenant } from "./tenant-context.js";

const { itemsPool } = await import("../db/client.js");
type Rows = Record<string, unknown>[];
/** 워크스페이스마다 «이 글자가 든 조회에는 이 줄»(함수면 넘긴 값에 따라 · null 이면 조회 실패) — 없으면 빈 답. */
let answers: Record<string, Array<[RegExp, Rows | null | ((params: unknown[]) => Rows)]>> = {};
(itemsPool as unknown as { query: unknown }).query = async (sql: unknown, params: unknown[] = []) => {
  const hit = (answers[currentTenant()?.slug ?? ""] ?? []).find(([re]) => re.test(String(sql))), given = hit ? hit[1] : [], rows = typeof given === "function" ? given(params) : given;
  if (!rows) throw new Error("조회 실패(시험)");
  return { rows, rowCount: rows.length };
};
const ID: Record<string, string> = { a: "00000000-0000-4000-8000-00000000000a", b: "00000000-0000-4000-8000-00000000000b" };
const as = <T>(slug: "a" | "b", fn: () => T): T => withTenant({ id: ID[slug], slug }, fn);
/** A, B, A 차례로 부른 값. */
const turns = async <T>(fn: () => Promise<T> | T): Promise<T[]> => [await as("a", fn), await as("b", fn), await as("a", fn)];

const SOURCE = { name: "customer-db", driver: "postgres", url: "postgres://reader@127.0.0.1:5999/app", auth_mode: "password", auth_ref: null, enabled: true, table_default: "allow" };
const HOSTS: [RegExp, Rows] = [/org_runtime_config/, [{ allowed_db_hosts: ["127.0.0.1"], allowed_db_secret_refs: [] }]];
const sources = await import("../db/sources.js");

test("문맥이 없으면 한 벌이다 — 단일 테넌트 배포는 전과 같다", async () => {
  const { projectAccessMode } = await import("../v6/project-access.js"); let asked = 0;
  answers = { "": [[/project_access FROM org_runtime_config/, [{ get project_access() { asked++; return "open"; } }]]] };
  assert.deepEqual([await projectAccessMode(), await projectAccessMode()], ["open", "open"]);
  assert.equal(asked, 1, "기억하지 않고 다시 물었다");
  //  셀프호스트 다중 워크스페이스의 기본 워크스페이스는 문맥 없이도, 제 id 의 문맥으로도 불린다
  const { SINGLE_TENANT_ID } = await import("../db/tenant-column.js");
  assert.equal(await withTenant({ id: SINGLE_TENANT_ID, slug: "primary" }, () => projectAccessMode()), "open", "기본 워크스페이스가 두 벌이 됐다");
});

test("외부 데이터베이스 목록", async () => {
  answers = { a: [[/org_db_source\b/, [SOURCE]]] };
  const names = async (): Promise<string> => { await sources.refreshSources(); return sources.listSourceConfigs().filter((s) => s.origin === "db").map((s) => s.name).join(); };
  assert.deepEqual(await turns(names), ["customer-db", "", "customer-db"]);
});

test("에이전트가 읽는 외부 데이터베이스 — 이 워크스페이스에서 아무도 데이터베이스 도구를 쓰지 않았어도 목록이 나온다", async () => {
  const { identitySummary } = await import("../v6/record/agent-member.js"), { exposureOf } = await import("../v6/record/exposure.js");
  answers = { b: [[/org_db_source\b/, [SOURCE]], [/org_db_source_grant/, ([who]) => who === "helper" ? [{ "?column?": 1 }] : []]] };
  as("b", () => sources._resetSourcesCacheForTest());
  assert.ok((await as("b", () => identitySummary("helper"))).db_sources.includes("customer-db"), "권한 요약에 빠졌다");
  as("b", () => sources._resetSourcesCacheForTest());
  assert.ok(JSON.stringify(await as("b", () => exposureOf("helper", ["someone"], ["someone"]))).includes("customer-db"), "노출 경고에 빠졌다");
});

test("외부 데이터베이스 연결", async () => {
  const { getPool, invalidatePool } = await import("../db/pool.js"), { getMysqlPool } = await import("../db/mysql-engine.js");
  const mysql = { ...SOURCE, name: "customer-my", driver: "mysql", url: "mysql://reader@127.0.0.1:5998/app" };
  answers = { a: [[/org_db_source\b/, [SOURCE, mysql]], HOSTS], b: [[/org_db_source\b/, [SOURCE, mysql]], HOSTS] };
  for (const [name, get] of [["customer-db", getPool], ["customer-my", getMysqlPool]] as const) {
    const open = async (): Promise<unknown> => { await sources.refreshSources(true); return get(name); };
    const [a, b, again] = await turns(open);
    assert.ok(a && b, `배선: 연결을 만들지 못했다 — ${name}`);
    assert.notEqual(a, b, `${name}: 두 워크스페이스의 연결이 같다`);
    assert.equal(a, again, `배선: 같은 워크스페이스는 연결을 다시 쓴다 — ${name}`);
    as("b", () => invalidatePool(name));
    assert.equal(await as("a", () => get(name)), a, `${name}: B가 버렸는데 A의 연결이 사라졌다`);
    as("a", () => invalidatePool(name));
  }
});

test("외부 데이터베이스 비밀번호", async () => {
  const store = await import("../db/secret-store.js"); let reads = 0;
  store.__setSecretStoreDepsForTest({ livelyVault: async () => { reads++; return { ok: true, password: `pw-${currentTenant()?.slug}`, host: null } as never; } });
  try {
    const read = async (): Promise<string | undefined> => (await store.readDbSecret("lively:customer-db")).password;
    assert.deepEqual(await turns(read), ["pw-a", "pw-b", "pw-a"]);
    assert.equal(reads, 2, "배선: 같은 워크스페이스는 기억한 값을 쓴다");
    as("b", () => store.forgetDbSecret("lively:customer-db"));
    await as("a", read); assert.equal(reads, 2, "B가 잊었는데 A도 다시 읽었다");
    assert.deepEqual(await turns(() => store.secretVersion("lively:customer-db")), [1, 1, 1], "값이 바뀐 횟수를 함께 센다");
    //  둘이 한꺼번에 읽어도 남의 읽기에 합류하지 않는다
    for (const w of ["a", "b"] as const) as(w, () => store.forgetDbSecret("lively:customer-db"));
    assert.deepEqual(await Promise.all([as("a", read), as("b", read)]), ["pw-a", "pw-b"]);
  } finally { store.__setSecretStoreDepsForTest(null); }
});

test("표마다의 허용과 거부", async () => {
  const policy = await import("../db/policy.js");
  answers = { a: [[/org_db_table_policy/, [{ source: "customer-db", table_name: "salary", mode: "deny" }]]] };
  const mode = async (): Promise<string> => { await policy.refreshPolicy(); return policy.getSourcePolicy("customer-db").tableMode.get("salary") ?? "없음"; };
  assert.deepEqual(await turns(mode), ["deny", "없음", "deny"]);
});

test("정책을 한 번도 읽지 못했으면 정책이 없다고 보지 않고 멈춘다. 읽은 적이 있으면 그 값으로 버틴다", async (t) => {
  const policy = await import("../db/policy.js"), mask = await import("../ee/db/mask-policy.js"), { registerEnterprise, _resetEnterpriseForTest } = await import("../enterprise/registry.js");
  registerEnterprise({ dbMaskPolicy: mask }); t.after(_resetEnterpriseForTest);   // 상용 묶음을 얹은 배포처럼 — 표 정책이 가림 정책을 이어서 읽는다
  const deny: [RegExp, Rows] = [/org_db_table_policy/, [{ source: "customer-db", table_name: "salary", mode: "deny" }]], hide: [RegExp, Rows] = [/org_db_column_mask/, [{ source: "customer-db", table_name: "people", column_name: "phone", style: "partial" }]];
  const kept = (): string => as("b", () => `${policy.getSourcePolicy("customer-db").tableMode.get("salary")} ${mask.hasComplianceConfig()}`);
  for (const [what, broken] of [["표 정책", [/org_db_table_policy/, null]], ["가림 정책", [/org_db_column_mask/, null]]] as Array<[string, [RegExp, null]]>) {
    as("b", () => { policy._resetPolicyCacheForTest(); mask.resetCacheForTest(); });
    answers = { b: [broken, deny, hide] };
    for (const nth of ["첫", "다음"]) await assert.rejects(as("b", () => policy.refreshPolicy()), /읽지 못해/, `${what}: 읽지 못했는데 ${nth} 요청이 지나갔다`);
    answers = { b: [deny, hide] }; await as("b", () => policy.refreshPolicy()); assert.equal(kept(), "deny true");
    answers = { b: [broken, deny, hide] }; await as("b", () => policy.refreshPolicy(true)); assert.equal(kept(), "deny true", `${what}: 읽어 둔 값을 잃었다`);
  }
  //  처음 읽는 동안 온 둘째 요청도 가림 정책을 기다린다
  answers = { b: [deny, hide] }; as("b", () => { policy._resetPolicyCacheForTest(); mask.resetCacheForTest(); });
  const pool = itemsPool as unknown as { query: (sql: unknown, params?: unknown[]) => Promise<unknown> }, real = pool.query; let open = (): void => undefined; const gate = new Promise<void>((r) => { open = r; });
  pool.query = async (sql, params) => { if (/org_db_column_mask/.test(String(sql))) await gate; return real(sql, params); };
  try {
    const first = as("b", () => policy.refreshPolicy()); await new Promise((r) => setImmediate(r));
    const second = as("b", async () => { await policy.refreshPolicy(); return mask.hasComplianceConfig(); });
    await new Promise((r) => setImmediate(r)); open(); await first; assert.equal(await second, true, "가림 정책이 오기 전에 지나갔다");
  } finally { open(); pool.query = real; }
});

test("상용 묶음이 없는 배포 — 가림 정책이 남아 있으면 되풀이해 물어도 멈춘다", async () => {
  const policy = await import("../db/policy.js");
  answers = { a: [], b: [[/org_db_column_mask/, [{ source: "customer-db", table_name: "people", column_name: "phone", style: "partial" }]]] };
  const ask = async (): Promise<string> => { try { await policy.refreshPolicy(); return "지나감"; } catch { return "멈춤"; } };
  for (const w of ["a", "b"] as const) as(w, () => policy._resetPolicyCacheForTest());
  assert.deepEqual([...await turns(ask), await as("b", ask)], ["지나감", "멈춤", "지나감", "멈춤"]);
});

test("가림과 감사 대상의 칸 번호 — 소스 이름이 같아도 저마다 읽는다", async () => {
  const mask = await import("../ee/db/mask-policy.js"), col = { source: "customer-db", table_name: "people", column_name: "phone" };
  answers = { a: [], b: [[/org_db_column_mask/, [{ ...col, style: "partial" }]], [/org_db_subject_key/, [col]]] };
  for (const w of ["a", "b"] as const) { as(w, () => mask.resetCacheForTest()); await as(w, () => mask.refreshMaskPolicy(true)); }
  const catalog = { query: async () => ({ rows: [{ oid: 7, relname: "people", attnum: 2, attname: "phone" }] }) } as never;
  assert.deepEqual(await turns(async () => (await mask.resolveMaskedAttrs("customer-db", catalog)).size), [0, 1, 0]);
  assert.deepEqual(await turns(async () => (await mask.resolveSubjectAttrs("customer-db", catalog)).size), [0, 1, 0]);
});

test("가림 정책과 가림 풀기", async () => {
  const mask = await import("../ee/db/mask-policy.js");
  const col: [RegExp, Rows] = [/org_db_column_mask/, [{ source: "customer-db", table_name: "people", column_name: "phone", style: "partial" }]];
  const forget = (): void => { for (const w of ["a", "b"] as const) as(w, () => mask.resetCacheForTest()); };
  forget(); answers = { b: [col] };
  const has = async (): Promise<boolean> => { await mask.refreshMaskPolicy(false); return mask.hasComplianceConfig(); };
  assert.deepEqual(await turns(has), [false, true, false]);
  forget();
  answers = { a: [col, [/org_db_unmask_grant/, [{ id: 1, table_name: "people", column_name: "phone" }]]], b: [col] };
  const opened = async (): Promise<string> => { await mask.refreshMaskPolicy(false); return [...(await mask.resolveUnmaskKeys("admin", "customer-db")).keys].join(); };
  assert.deepEqual(await turns(opened), ["people.phone", "", "people.phone"]);
});

test("잠긴 맥락이 있을 때 self 조회 막기", async () => {
  const { requireSelfSourceAllowed } = await import("../db/self/self-guard.js");
  answers = { b: [[/project_list WHERE visibility='members'/, [{ "?column?": 1 }]]] };
  const ask = async (): Promise<string> => { try { await requireSelfSourceAllowed({ scopes: ["db"], userId: "admin" }, "self"); return "열림"; } catch { return "막음"; } };
  assert.deepEqual(await turns(ask), ["열림", "막음", "열림"]);
});

test("새 자료의 공개 범위 규칙", async () => {
  const vis = await import("../v6/source-vis-policy.js");
  answers = { b: [[/org_source_vis_policy/, [{ id: 1, match_system: "slack", match_channel: null, visibility: "members", priority: 0, members: [] }]]] };
  const rules = async (): Promise<number> => (await vis.sourceVisRules()).length;
  assert.deepEqual(await turns(rules), [0, 1, 0]);
});

test("긴급 열람", async () => {
  const { effectiveViewer } = await import("../v6/visibility.js");
  answers = { a: [[/FROM vis_break_glass/, [{ scope_kind: null, scope_id: null }]]] };
  assert.deepEqual(await turns(() => effectiveViewer("admin")), [null, "admin", null]);
});

test("숨은 프로젝트", async () => {
  const { hiddenProjects, PUBLIC_VIEWER } = await import("../v6/visibility.js"), { restrictedProjectFolders } = await import("../v6/shared-folder-store.js");
  answers = { b: [[/SELECT hp\.id, hp\.folder FROM project hp/, [{ id: 7, folder: "project/x" }]], [/SELECT folder FROM project/, [{ folder: "project/x" }]]] };
  for (const viewer of ["admin", PUBLIC_VIEWER]) assert.deepEqual(await turns(async () => (await hiddenProjects(viewer)).ids.size), [0, 1, 0], `뷰어 «${viewer}»`);
  assert.deepEqual(await turns(async () => (await restrictedProjectFolders()).size), [0, 1, 0]);
});

test("초대제 칸이 생기면 모든 워크스페이스가 숨은 프로젝트를 다시 센다", async () => {
  const { hiddenProjects } = await import("../v6/visibility.js"), { ensureInviteOnlyColumn } = await import("../v6/project-invite-column.js");
  const real = Date.now; let shift = 60_000; Date.now = () => real() + shift;
  try {
    const none: [RegExp, Rows] = [/pg_attribute/, []], count = async (): Promise<number> => (await hiddenProjects("admin")).ids.size;
    answers = { a: [none], b: [none] }; assert.deepEqual(await turns(count), [0, 0, 0]);
    shift += 4_000;   // 칸을 다시 재는 3초는 지나고, 기억하는 15초는 남아 있다
    const there: Array<[RegExp, Rows]> = [[/pg_attribute/, [{ "?column?": 1 }]], [/SELECT hp\.id, hp\.folder FROM project hp/, [{ id: 9, folder: "" }]]];
    answers = { a: there, b: there }; await as("a", () => ensureInviteOnlyColumn());
    assert.equal(await as("b", count), 1, "다른 워크스페이스에는 옛 집합이 남아 있다");
  } finally { Date.now = real; }
});

test("제한된 지식이 있는지", async () => {
  const { filterVisibleByName } = await import("../capabilities/knowledge/shared.js");
  const locked: Rows = [{ visibility: "members" }];
  answers = { a: [[/visibility FROM knowledge WHERE name/, locked]], b: [[/FROM knowledge WHERE visibility='members'/, locked], [/visibility FROM knowledge WHERE name/, locked]] };
  const seen = async (): Promise<number> => (await filterVisibleByName([{ name: "secret" }], "someone")).length;
  assert.deepEqual(await turns(seen), [1, 0, 1]);
});

test("팀이 권한의 주체인지", async () => {
  const { teamCapabilities } = await import("../capabilities/teams.js");
  const create = teamCapabilities.find((c) => c.name === "team_create"); assert.ok(create, "배선: team_create 가 없다");
  answers = { b: [[/EXISTS \(SELECT 1 FROM agent/, [{ "?column?": 1 }]]] };
  //  막는 문(403)에 걸렸는지만 본다. 그 뒤의 저장은 가짜 데이터베이스라 어떻게 끝나든 상관없다.
  const gate = async (): Promise<string> => { try { await create.handler({ name: "x", key: "x" } as never, { userId: "someone", scopes: ["context"], projects: [] } as never); return "지나감"; } catch (e) { return (e as { status?: number }).status === 403 ? "막음" : "지나감"; } };
  assert.deepEqual(await turns(gate), ["지나감", "막음", "지나감"]);
});

test("새 프로젝트의 공개 방식", async () => {
  const { projectAccessMode } = await import("../v6/project-access.js");
  answers = { a: [[/project_access FROM org_runtime_config/, [{ project_access: "open" }]]], b: [[/project_access FROM org_runtime_config/, [{ project_access: "invite" }]]] };
  assert.deepEqual(await turns(() => projectAccessMode()), ["open", "invite", "open"]);
});

test("들어온 지식을 검토할지의 규칙", async () => {
  const rule: [RegExp, Rows] = [/org_ingest_policy/, [{ id: 1, action: "review", enabled: true, n: 1 }]];
  const { getIngestPolicyRules } = await import("../ee/ingest/ingest-policy-load.js"); answers = { b: [rule] };
  assert.deepEqual(await turns(async () => (await getIngestPolicyRules()).length), [0, 1, 0]);
  //  상용 묶음이 없는 배포 — 규칙이 남아 있는 워크스페이스만 막는다
  const core = await import("./ingest/ingest-policy-load.js");
  const save = async (): Promise<string> => { try { await core.getIngestPolicyRules(); return "지나감"; } catch { return "막음"; } };
  assert.deepEqual(await turns(save), ["지나감", "막음", "지나감"]);
});

test("외부 도구에 보낸 값을 기록에 남길지", async () => {
  const { markExternalTool, externalArgsPolicy } = await import("./policies/tool-log.js");
  as("a", () => markExternalTool("ext__mail__send", true)); as("b", () => markExternalTool("ext__mail__send", false));
  assert.deepEqual(await turns(() => externalArgsPolicy("ext__mail__send")), ["log", "omit", "log"]);
});

test("앱에 동의한 도구", async () => {
  const { appToolAllowed } = await import("../apps/principal.js");
  answers = { a: [[/FROM org_app_grant WHERE app_id/, [{ app_id: "crm", member_id: "admin", tools: ["knowledge_save"], scopes: [] }]]], b: [[/FROM org_app_grant WHERE app_id/, [{ app_id: "crm", member_id: "admin", tools: [], scopes: [] }]]] };
  assert.deepEqual(await turns(() => appToolAllowed({ userId: "admin", appId: "crm", scopes: [], projects: [] } as never, "knowledge_save")), [true, false, true]);
});

test("빌려 온 AWS 자격", async () => {
  const https = (await import("node:https")).default, { assumeMemberRole } = await import("../net/aws/aws-resolve.js"), { EventEmitter } = await import("node:events");
  const real = https.request, keep = { ...process.env }; Object.assign(process.env, { AWS_ACCESS_KEY_ID: "base", AWS_SECRET_ACCESS_KEY: "base" });
  const role = (n: number): [RegExp, Rows] => [/SELECT \* FROM member_secret/, [{ owner: "org:gateway", kind: "aws_role_arn", scope_key: "", secret_enc: null, meta: { role_arn: `arn:aws:iam::00000000000${n}:role/r`, region: "ap-northeast-2" } }]];
  (https as { request: unknown }).request = (...args: unknown[]) => {
    const done = args.find((a) => typeof a === "function") as (r: unknown) => void; let sent = "";
    const req = Object.assign(new EventEmitter(), { write: (b: unknown) => { sent += String(b); }, setTimeout: () => req, destroy: () => req, end: (b?: unknown) => {
      sent += String(b ?? ""); const n = /iam%3A%3A0*(\d)/.exec(sent)?.[1], res = Object.assign(new EventEmitter(), { statusCode: 200, setEncoding: () => res });
      done(res); res.emit("data", Buffer.from(`<Credentials><AccessKeyId>KEY${n}</AccessKeyId><SecretAccessKey>s</SecretAccessKey><SessionToken>t</SessionToken><Expiration>${new Date(Date.now() + 9e5).toISOString()}</Expiration></Credentials>`)); res.emit("end");
    } }); return req;
  };
  try {
    answers = { a: [role(1)], b: [role(2)] };
    assert.deepEqual(await turns(async () => (await assumeMemberRole("admin")).creds.accessKeyId), ["KEY1", "KEY2", "KEY1"]);
  } finally { (https as { request: unknown }).request = real; process.env = keep; }
});

test("이 게이트웨이의 자원 주소", async () => {
  const { resourceIds } = await import("../auth/resource-id.js");
  answers = Object.fromEntries(["a", "b"].map((w) => [w, [[/FROM org_profile/, [{ gateway_url: `https://${w}.example` }]]]]));
  assert.deepEqual(await turns(async () => (await resourceIds())?.base), ["https://a.example", "https://b.example", "https://a.example"]);
});

test("클릭업 팀 — 수집기마다도 따로다", async () => {
  const { getTeam } = await import("../connectors/clickup/api.js"), { withCollector } = await import("../connectors/config.js"), real = globalThis.fetch;
  let box = 0; process.env.CLICKUP_API_TOKEN = "pk_test"; answers = {};
  globalThis.fetch = (async () => new Response(JSON.stringify({ teams: [{ id: `${currentTenant()?.slug}${box}`, members: [] }] }), { headers: { "content-type": "application/json" } })) as typeof fetch;
  const team = (id: number) => async (): Promise<string> => { box = id; return withCollector({ id, presetKey: "clickup", instanceKey: `_${id}` }, async () => (await getTeam()).id); };
  try { assert.deepEqual([...await turns(team(1)), ...await turns(team(2))], ["a1", "b1", "a1", "a2", "b2", "a2"]); } finally { globalThis.fetch = real; }
});

test("외부 데이터베이스의 표 이름", async () => {
  const pg = (await import("pg")).default, { unknownTableMessage } = await import("../db/query-exec.js"), real = pg.Pool.prototype.connect;
  answers = Object.fromEntries(["a", "b"].map((w) => [w, [[/org_db_source\b/, [SOURCE]], HOSTS]]));
  pg.Pool.prototype.connect = (async () => ({ query: async () => ({ rows: [{ table_name: `${currentTenant()?.slug}_only` }] }), release: () => undefined })) as never;
  try {
    const known = async (): Promise<boolean> => { await sources.refreshSources(true); return (await unknownTableMessage("customer-db", "a_only")) === null; };
    assert.deepEqual(await turns(known), [true, false, true]);
  } finally { pg.Pool.prototype.connect = real; }
});

test("설치 묶음의 판 번호", async () => {
  const { kitVersion } = await import("./delivery/publish.js");
  answers = Object.fromEntries(["a", "b"].map((w) => [w, [[/FROM org_profile/, [{ name: w, display_name: `조직 ${w}`, gateway_url: `https://${w}.example` }]]]]));
  const [a, b, again] = await turns(() => kitVersion());
  assert.ok(a && b, "배선: 판 번호를 계산하지 못했다"); assert.notEqual(a, b); assert.equal(a, again);
});

test("메일 라벨과 드라이브 폴더의 이름 — 수집기마다도 따로다", async () => {
  const { gmailConnector } = await import("../connectors/gmail.js"), { gdriveConnector } = await import("../connectors/gdrive.js"), { withCollector } = await import("../connectors/config.js");
  const real = globalThis.fetch, own = { client_id: "c", client_secret: "s", refresh_token: "r" }; let box = 0;
  answers = Object.fromEntries(["a", "b"].map((w) => [w, [[/FROM org_collector WHERE id/, [{ config: own, secrets: own }]]]]));
  const json = (v: unknown): Response => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url), name = `${currentTenant()?.slug}${box}`;
    if (u.includes("/token")) return json({ access_token: "t", expires_in: 3600 });
    if (u.includes("/labels")) return json({ labels: [{ id: "Label_1", name }] });
    if (u.includes("/messages/m1")) return json({ id: "m1", threadId: "m1", labelIds: ["Label_1"], internalDate: "1766500000000", payload: { headers: [] } });
    if (u.includes("/messages")) return json({ messages: [{ id: "m1" }] });
    return json(u.includes("/files/folder-1") ? { name } : { files: [{ id: "f1", name: "a.bin", mimeType: "application/octet-stream", parents: ["folder-1"] }] });
  }) as typeof fetch;
  try {
    for (const connector of [gmailConnector, gdriveConnector]) {
      const place = (id: number) => async (): Promise<string | undefined> => {
        box = id;
        return withCollector({ id, presetKey: connector.name, instanceKey: `_${id}` }, async () => { for await (const item of connector.backfill!()) return item.container_name; return undefined; });
      };
      assert.deepEqual([...await turns(place(1)), ...await turns(place(2))], ["a1", "b1", "a1", "a2", "b2", "a2"], connector.name);
    }
  } finally { globalThis.fetch = real; }
});

test("로그인 실패 알림을 잠시 접는 시간", async () => {
  const { handleAuthFailure } = await import("../node/auth-failure-response.js"); answers = {};
  const fail = async (): Promise<boolean> => (await handleAuthFailure({ taskId: 1, requester: "admin", cronJobId: null, auth: { label: "만료" } as never }, { stopCron: false }, { alert: async () => ({ sent: true }) as never })).alerted;
  assert.deepEqual(await turns(fail), [true, true, false]);
});

test("기기 연결을 시도하는 횟수의 한도", async () => {
  const { checkDeviceRate } = await import("./auth/device-auth.js");
  for (let i = 0; i < 60; i++) as("a", () => checkDeviceRate("admin"));
  assert.deepEqual(await turns(() => checkDeviceRate("admin")), [false, true, false]);
});

test("디스크의 등급 — 임계치가 다르면 따로 잰다", async () => {
  const { diskState, invalidateDiskState } = await import("../ops/disk-guard.js"); invalidateDiskState();
  const level = async (criticalPct: number): Promise<string | undefined> => (await diskState(["/"], { warnPct: 0, criticalPct }))?.level;
  assert.deepEqual([await level(0), await level(101), await level(0)], ["critical", "warn", "critical"]);
});

test("미리보기 서버 — 환경 id가 같아도 저마다 띄우고 끈다", async () => {
  const { isAlive, portOf, startProc, stopProc } = await import("../preview/preview-proc.js");
  try {
    const { port } = await as("a", () => startProc("demo", process.cwd(), "exec sleep 30", "PORT", {}, null));
    assert.deepEqual(await turns(() => portOf("demo")), [port, null, port]);
    assert.equal(as("b", () => stopProc("demo")).stopped, false); assert.equal(as("a", () => isAlive("demo")), true, "다른 워크스페이스가 껐다");
  } finally { as("a", () => stopProc("demo")); }
});

test("미리보기 준비의 줄 — 앞 일이 끝나고 시작해도 세운 쪽의 문맥에서 돈다", async () => {
  const { createPrepareQueue } = await import("../preview/prepare-queue.js"), ran: string[] = [];
  let finish = (): void => undefined; const first = new Promise<void>((r) => { finish = r; }), queue = createPrepareQueue(1);
  as("a", () => queue.schedule("1", async () => { await first; ran.push(currentTenant()!.slug); }));
  const second = new Promise<void>((r) => as("b", () => queue.schedule("2", async () => { ran.push(currentTenant()!.slug); r(); })));
  finish(); await second; assert.deepEqual(ran, ["a", "b"]);
});

test("미리보기 준비 — 환경 id가 같아도 저마다 줄에 선다", async () => {
  const { ensurePreviewEnv } = await import("../preview/preview-envs.js"), started: string[] = [];
  let open = (): void => undefined; const gate = new Promise<void>((r) => { open = r; }), pool = itemsPool as unknown as { query: unknown }, real = pool.query;
  //  차례가 온 준비는 먼저 제 환경의 줄을 읽는다. 앞의 것은 거기서 붙잡아 둔다
  pool.query = async (sql: unknown) => { const w = currentTenant()!.slug; if (/^SELECT[\s\S]*FROM org_preview_env/.test(String(sql).trim())) { started.push(w); if (w === "a") await gate; } return { rows: [], rowCount: 0 }; };
  const env = { id: "demo", kind: "stage", enabled: true, status: "stopped", member_branches: ["x"], base_ref: "main", repo: "r", stack_profile: null } as never;
  try {
    await as("a", () => ensurePreviewEnv(env)); await as("b", () => ensurePreviewEnv(env)); open();
    for (let i = 0; i < 100 && !started.includes("b"); i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([started.includes("a"), started.includes("b")], [true, true], "뒤에 온 준비가 앞의 것과 같은 것으로 읽혔다");
  } finally { open(); pool.query = real; }
});

test("노드 세션의 신원 되채우기", async () => {
  const { tokenBackfill } = await import("../terminal/node-session-state.js"), [a, b, again] = await turns(() => tokenBackfill());
  assert.notEqual(a, b); assert.equal(a, again);
});

test("임베딩 채우기 — 다른 워크스페이스가 도는 동안 온 것은 차례만 잡고 돌아가며, 앞의 것이 실패해도 제 차례에 돈다", async () => {
  const bf = await import("../v6/embedding-backfill.js"), pool = itemsPool as unknown as { query: unknown }, real = pool.query;
  let open = (): void => undefined; const gate = new Promise<void>((r) => { open = r; }), asked: string[] = [];
  const idle = async (w: "a" | "b"): Promise<void> => { for (let i = 0; i < 200 && !as(w, () => bf.__autoBackfillIdle()); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(as(w, () => bf.__autoBackfillIdle()), `${w}: 줄이 막혔다`); };
  //  설정의 값을 읽는 순간 던지게 해 앞의 것을 실패시킨다
  const broken = { rows: [{ embedding_config: new Proxy({}, { get: () => { throw new Error("설정을 읽다 실패(시험)"); } }) }], rowCount: 1 };
  pool.query = async () => { const w = currentTenant()!.slug; asked.push(w); if (w !== "a") return { rows: [], rowCount: 0 }; await gate; return broken; };
  try {
    const a = as("a", () => bf.runAutoBackfillSweep()).then(() => "됨", () => "실패");
    await Promise.race([as("b", () => bf.runAutoBackfillSweep()), new Promise((_, no) => setTimeout(() => no(new Error("앞의 것이 끝날 때까지 부른 쪽이 붙잡혔다")), 1_000))]);
    await as("a", () => bf.runAutoBackfillSweep());   // 같은 워크스페이스의 것은 겹쳐 서지 않는다
    assert.ok(!asked.includes("b"), "앞의 것이 끝나기 전에 시작했다"); assert.equal(as("b", () => bf.__autoBackfillIdle()), false, "배선: 줄에 서 있다");
    open(); assert.equal(await a, "실패", "배선: 앞의 것이 실패해야 한다"); await idle("b"); assert.ok(asked.includes("b"), "뒤에 온 워크스페이스가 버려졌다"); await idle("a");
    //  저장 직후의 깨우기도 워크스페이스마다 건다
    as("a", () => bf.nudgeAutoBackfill()); assert.deepEqual([as("a", () => bf.__autoBackfillIdle()), as("b", () => bf.__autoBackfillIdle())], [false, true]);
    as("a", () => bf.startBackfillJob("pending")); assert.equal(as("b", () => bf.getBackfillJob()), null, "다른 워크스페이스의 진행이 보인다");
  } finally { open(); pool.query = real; }
});

test("사람마다 세는 한도 — 구성원 id가 같아도 따로 센다", async () => {
  const { takeZipSlot, ZIP_MAX_PER_USER } = await import("../project/project-routes.js"), { uiTranslateCapabilities } = await import("../capabilities/ui-translate.js"), { linkPreviewCapabilities, LINK_PREVIEW_PER_MINUTE } = await import("../capabilities/link-preview.js");
  const held = Array.from({ length: ZIP_MAX_PER_USER }, () => as("a", () => takeZipSlot("admin")));
  assert.deepEqual(await turns(() => { const free = takeZipSlot("admin"); free?.(); return !!free; }), [false, true, false]); for (const free of held) free?.();
  answers = {}; const who = { userId: "admin", scopes: [], projects: [] } as never;
  for (const [cap, args, max] of [[uiTranslateCapabilities[0]!, { texts: ["안녕"], to: "en" }, 40], [linkPreviewCapabilities[0]!, { url: "http://127.0.0.1/" }, LINK_PREVIEW_PER_MINUTE]] as const) {
    const over = async (): Promise<boolean> => { try { await cap.handler(args as never, who); return false; } catch (e) { return (e as { status?: number }).status === 429; } };
    for (let i = 0; i < max; i++) assert.equal(await as("a", over), false, `${cap.name}: 한도 전인데 막혔다`);
    assert.deepEqual(await turns(over), [true, false, true], cap.name);
  }
});

test("AI 로그인 여부", async () => {
  const { liveAiRunDeps } = await import("../ai-runs/live.js"), asked: string[] = [];
  answers = Object.fromEntries(["a", "b"].map((w) => [w, [[/FROM org_member/, () => { asked.push(w); return []; }]]]));
  const deps = await as("a", () => liveAiRunDeps()); await turns(() => deps.subscriptionLoggedIn("admin"));
  assert.deepEqual([...new Set(asked)], ["a", "b"]); assert.ok(!asked.join("").endsWith("a"), "배선: 같은 워크스페이스는 기억한 값을 쓴다");
});

test("AI 사용량", async () => {
  const { getUsage, recordUsage } = await import("../terminal/usage-store.js");
  as("a", () => recordUsage("admin", { five_hour: { used_percentage: 80 } }));
  assert.deepEqual(await turns(() => getUsage("admin")?.five_hour?.used_percentage ?? null), [80, null, 80]);
});

test("모델 목록 — 격리 계정 이름이 같아도 저마다의 홈에서 읽는다", async () => {
  const { memberModelMenus } = await import("../terminal/member-model-menus.js"), { mkdtempSync, rmSync, writeFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), path = await import("node:path");
  const keep = process.env.CODEX_HOME, home = Object.fromEntries(["a", "b"].map((w) => { const d = mkdtempSync(path.join(tmpdir(), "menus-")); writeFileSync(path.join(d, "models_cache.json"), JSON.stringify({ models: [{ slug: `model-${w}`, display_name: `model-${w}`, visibility: "list" }] })); return [w, d]; }));
  try { assert.deepEqual((await turns(async () => { process.env.CODEX_HOME = home[currentTenant()!.slug]; return JSON.stringify(await memberModelMenus(null)); })).map((x) => /model-[ab]/.exec(x)?.[0]), ["model-a", "model-b", "model-a"]); }
  finally { if (keep === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = keep; for (const d of Object.values(home)) rmSync(d, { recursive: true, force: true }); }
});
