import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { LivelyUser, SessionCredential } from "../context.js";
import { itemsPool } from "../db/client.js";
import { sha256 } from "../org/store/audit.js";
import { SESSION_HOOK_END_GRACE_SEC } from "../org/store/tokens.js";
import { conversationPlan } from "./admission.js";
import { defaultGuide } from "./guidance.js";
import { workspace, type Stored } from "./session-asset-access.js";
import type { AssetSelection } from "./session-asset-plan.js";
import {
  checkSessionHarnessSwitch, endSessionAssets, handoffSessionAssets, prepareSessionAssets,
  requireSessionAssetAccess, resumeSessionAssets, selectedSessionSkillIds, sessionAssetCatalog,
  sessionAssetsFor, sessionFolderAppIds, sessionHooks, sessionToolFilter,
} from "./session-assets.js";

const workspaceId = workspace(), sessionId = "chat-1", memberId = "lee", harness = "claude";
const runId = "session:" + sessionId;
const member: LivelyUser = { userId: memberId, email: "", scopes: [], projects: [] };
const credential = (purpose: SessionCredential["purpose"], id = sessionId) => ({ workspaceId, sessionId: id, purpose });
const hook = { ...member, sessionCredential: credential("hook") };
const mcp = { ...member, sessionCredential: credential("mcp") };
const denied = { status: 403 }, conflict = { status: 409 };
const app = {
  id: "notes", title: "기록", version: "1", status: "active", enabled: true,
  installation: "100.000001", current_version_no: 1, source: { kind: "upload" },
};
const guard = { id: "preflight", label: "시작 검사", harness: "all", event: "SessionStart",
  source_code: "test hook body", content_hash: sha256("test hook body") };
const file = (id: string, kind = "skill") => ({
  id, kind, label: "설명 " + id, harness: "all", content_hash: sha256(id),
  body: "---\nmodel: blocked-model\nhooks: blocked-hook\n---\n비공개 본문 " + id,
});

// 쿼리의 반환 행만 바꾼다. 구성원·자격·설치 판 확인, 공개 범위, 도구·파일 선택, 복원은 실제 경로다.
function database(t: TestContext) {
  const answers = new Map<string, object[] | Error>();
  const calls: { sql: string; args: unknown[] }[] = [];
  const identities = new Map<string, SessionCredential>();
  const query = async (sql: string, args: unknown[] = []) => {
    sql = sql.trim().replace(/\s+/g, " ");
    const reply = (rows: object[]) => ({ rows: structuredClone(rows), rowCount: rows.length });
    if (sql.startsWith("UPDATE auth_token SET last_used_at")) return reply([]);
    if (sql.includes("FROM auth_token t LEFT JOIN org_member")) {
      const scope = identities.get(String(args[0]));
      return reply(scope ? [{ user_id: memberId, member_id: memberId, member_state: "active", session_scope: scope }] : []);
    }
    calls.push({ sql, args });
    for (const [match, rows] of answers) if (sql.includes(match)) {
      if (rows instanceof Error) throw rows;
      return reply(rows);
    }
    if (sql.includes("FROM org_session_state WHERE id=")) return reply([{ id: args[0], owner: memberId }]);
    if (sql.includes("FROM org_member WHERE id=")) return reply([{ id: memberId, state: "active" }]);
    if (/^(BEGIN|COMMIT|ROLLBACK|SELECT session_scope FROM auth_token)/.test(sql)) return reply([]);
    if (/^(INSERT INTO org_(session_assets|session_app|content_audit)|UPDATE (org_session_assets|auth_token))/.test(sql)) return reply([{}]);
    if (/FROM (org_session_assets|org_session_agent|agent_default|org_harness_rule|org_hook|org_harness_asset|org_session_app|org_app_component|org_app_grant|org_app)\b/.test(sql))
      return reply([]);
    assert.fail("예상하지 않은 저장소 요청 " + sql);
  };
  t.mock.method(itemsPool, "query", query);
  t.mock.method(itemsPool, "connect", async () => ({ query, release() {} }));
  // verifyDbToken은 접속 설정이 없으면 조회 자체를 하지 않는다. 실제 주소 없이 두 접속 경로를 가린 뒤에만 연다.
  const before = process.env.ITEMS_DATABASE_URL;
  process.env.ITEMS_DATABASE_URL = "unit-test";
  t.after(() => {
    if (before === undefined) delete process.env.ITEMS_DATABASE_URL;
    else process.env.ITEMS_DATABASE_URL = before;
  });
  function start(selection: AssetSelection = {}, id = sessionId) {
    const result = conversationPlan({
      workspaceId, sessionId: id, member: memberId, agentKey: null, source: "web",
      harness, node: null, guide: defaultGuide(true), revision: "1",
      session: selection, ceilings: { tools: { allowed: ["list", "save"] } },
    });
    assert.ok(result.ok);
    const preissued = { id, hookToken: randomUUID(), mcpToken: randomUUID() };
    identities.set(sha256(preissued.hookToken), credential("hook", id));
    identities.set(sha256(preissued.mcpToken), credential("mcp", id));
    return { plan: result.plan, runId: "session:" + id, memberId, harness, preissued };
  }
  const all = (match: string) => calls.filter(c => c.sql.includes(match)).map(c => c.args);
  function saved() {
    const rows = all("INSERT INTO org_session_assets");
    assert.equal(rows.length, 1);
    const [sessionId, memberId, runId, revision, harness, agentKey, appId, selection, applied] = rows[0];
    const row = { workspaceId, sessionId, memberId, runId, revision, harness, agentKey, appId, selection, applied, ended: false } as Stored;
    answers.set("AS \"secondsSinceEnd\"", [row]);
    return row;
  }
  function connect() {
    answers.set("FROM org_app WHERE", [app]);
    answers.set("FROM org_app_grant", [{ app_id: app.id, member_id: memberId, tools: ["list", "save"] }]);
    answers.set("FROM org_session_app WHERE", [{ app_id: app.id, member_id: memberId, session_id: sessionId }]);
  }
  return { start, saved, connect, answers, calls, all, identities };
}

test("미지정 대화는 기존 동작을 따르고, 빈 선택을 명시하면 파일과 도구를 이어받지 않는다", async t => {
  const db = database(t);
  assert.equal(await prepareSessionAssets(db.start()), undefined);
  assert.deepEqual(db.calls, []);
  assert.equal(await selectedSessionSkillIds(sessionId, memberId, null), null);
  assert.equal(await sessionHooks(member, {}), null);
  assert.equal((await sessionToolFilter(mcp))("list", app.id), true);
  const scope = await prepareSessionAssets(db.start({ hooks: [], skills: [], commands: [], apps: [], tools: [] }));
  assert.deepEqual(scope?.fileKinds, ["skill", "command"]);
  assert.equal(scope?.files, undefined);
  db.saved();
  assert.deepEqual(await sessionFolderAppIds(sessionId, memberId), []);
  assert.deepEqual(await selectedSessionSkillIds(sessionId, memberId, null), new Set());
  assert.equal((await sessionToolFilter(mcp))("list"), false);
  assert.equal((await sessionToolFilter(hook))("org_runner_hooks"), false);
  const rest = await sessionToolFilter(hook, "rest");
  assert.equal(rest("org_runner_hooks"), true);
  assert.equal(rest("session_project_context"), false);
  await assert.rejects(requireSessionAssetAccess(mcp, sessionId, app.id), denied);
});

test("실행 판과 웍스·대화·용도가 다른 자격, 중지한 구성원과 전용 앱의 권한 확대를 거부한다", async t => {
  const db = database(t), input = db.start({ skills: [] });
  const { plan, preissued } = input;
  for (const change of [{ runId: "" }, { plan: { ...plan, revision: "" } }, { plan: { ...plan, workspaceId: "other" } },
    { preissued: { ...preissued, id: "other" } }, { preissued: { ...preissued, mcpToken: preissued.hookToken } },
    { preissued: { ...preissued, hookToken: null } }])
    await assert.rejects(prepareSessionAssets({ ...input, ...change }), denied);
  for (const change of [{ workspaceId: "other" }, { sessionId: "other" }]) {
    db.identities.set(sha256(preissued.hookToken), { ...credential("hook"), ...change });
    await assert.rejects(prepareSessionAssets(input), denied);
  }
  for (const selection of [{ skills: ["s"] }, { apps: ["other"] }])
    await assert.rejects(prepareSessionAssets({ ...db.start(selection), appId: app.id }), denied);
  db.answers.set("FROM org_member WHERE", [{ id: memberId, state: "suspended" }]);
  await assert.rejects(prepareSessionAssets(db.start({ skills: [] })), denied);
  await assert.rejects(sessionAssetCatalog(member, harness, null), denied);
  assert.deepEqual(db.all("INSERT INTO org_session_assets"), []);
});

test("파일을 만드는 실행기에만 본문을 전하고 메타데이터의 모델과 추가 훅은 넘기지 않는다", async t => {
  const db = database(t);
  db.answers.set("FROM org_hook h", [guard]);
  db.answers.set("FROM org_harness_asset", [
    file("notes"), file("summary", "command"),
    { ...file("checker", "subagent"), frontmatter: { tools: ["Read", "Write(invalid)"] } },
  ]);
  const scope = await prepareSessionAssets(db.start({
    skills: ["notes"], commands: ["summary"], subagents: ["checker"], hooks: ["preflight"],
  }));
  assert.ok(scope?.files);
  assert.deepEqual(scope.files.map(f => f.path), [
    "plugin/.claude-plugin/plugin.json", "plugin/skills/notes/SKILL.md",
    "plugin/commands/summary.md", "plugin/agents/checker.md",
  ]);
  assert.ok(scope.files.every(f => f.mode === 0o600));
  assert.match(scope.files[1].body, /비공개 본문 notes/);
  assert.match(scope.files[3].body, /tools: .*Read/);
  assert.doesNotMatch(JSON.stringify(scope.files), /blocked-|Write/);
  const stored = db.saved();
  assert.deepEqual(stored.applied.fileKeys, ["skill:notes", "command:summary", "subagent:checker"]);
  const view = await sessionAssetsFor(member, sessionId);
  assert.equal(view?.active.find(a => a.id === "notes")?.label, "설명 notes");
  assert.doesNotMatch(JSON.stringify([view, stored]), /비공개 본문|test hook body/);
  assert.deepEqual(await selectedSessionSkillIds(sessionId, memberId, null), new Set(["notes"]));
  stored.applied.fileKeys = [];
  assert.deepEqual(await selectedSessionSkillIds(sessionId, memberId, null), new Set());
  assert.equal((await sessionAssetsFor(member, sessionId))?.restartRequired, true);
});

test("본문 없는 파일, 읽을 수 없는 하위 도구와 선택할 수 없는 이름은 저장 전에 거부한다", async t => {
  const db = database(t);
  const prepare = () => prepareSessionAssets(db.start({ subagents: ["checker"] }));
  await assert.rejects(prepare(), { status: 400 });
  for (const change of [{ body: " " }, { frontmatter: { tools: ["Write(invalid)"] } }]) {
    db.answers.set("FROM org_harness_asset", [{ ...file("checker", "subagent"), ...change }]);
    await assert.rejects(prepare(), denied);
  }
  assert.deepEqual(db.all("INSERT INTO org_session_assets"), []);
});

test("선택된 스킬의 짝훅은 이벤트별 필수 검사다. 판이 바뀌면 훅과 스킬을 함께 막는다", async t => {
  const db = database(t);
  db.answers.set("FROM org_hook h", [guard, { ...guard, id: "optional" }]);
  db.answers.set("FROM org_harness_asset", [{ ...file("notes"), paired_hook_id: guard.id }]);
  const scope = await prepareSessionAssets(db.start({ skills: ["notes"] }));
  assert.ok(scope);
  assert.deepEqual(scope.requiredHooks, [guard.id]);
  assert.deepEqual(scope.requiredByEvent, { SessionStart: [guard.id] });
  assert.deepEqual(scope.profileEvents, ["SessionStart"]);
  const row = db.saved();
  const claim = { sessionId, runId, harness, revision: row.revision };
  assert.deepEqual((await sessionHooks(hook, claim))?.hooks.map(h => h.id), [guard.id, "optional"]);
  for (const user of [member, mcp, { ...hook, userId: "other" }]) await assert.rejects(sessionHooks(user, claim), denied);
  for (const change of [{ sessionId: "other" }, { runId: "other" }, { revision: "other" }, { harness: "codex" }])
    await assert.rejects(sessionHooks(hook, { ...claim, ...change }), denied);
  db.answers.set("FROM org_hook h", [{ ...guard, version: 2 }]);
  await assert.rejects(sessionHooks(hook, claim), denied);
  await assert.rejects(checkSessionHarnessSwitch(sessionId, memberId, harness, "codex", true), conflict);
  assert.deepEqual(await selectedSessionSkillIds(sessionId, memberId, null), new Set());
  const view = await sessionAssetsFor(member, sessionId);
  assert.equal(view?.restartRequired, true);
  assert.equal(view?.excluded.find(a => a.id === guard.id)?.reason, "changed");
  assert.equal(view?.excluded.find(a => a.id === "optional")?.reason, "disconnected");
});

test("전용 앱의 훅·파일은 승인한 판에만 보이고 비공개 전환 뒤에는 이름과 제외 사유도 숨긴다", async t => {
  const db = database(t);
  db.connect();
  const owned = { ...guard, app_id: app.id, app_enabled: true, enabled: false, version: 1 };
  const ref = { key: guard.id, title: "확인", version: 1, content_hash: guard.content_hash };
  const approval = { ...owned, visibility: "all", provides: { hooks: [ref] } };
  db.answers.set("AS provides", [approval]);
  db.answers.set("FROM org_hook h", [owned]);
  db.answers.set("FROM org_harness_asset", [file("notes-skill")]);
  db.answers.set("FROM org_app_component", [{ app_id: app.id, ref: "notes-skill", orig_name: "record" }]);
  const catalog = await sessionAssetCatalog(member, harness, null);
  assert.deepEqual(catalog.apps.map(a => a.id), [app.id]);
  assert.deepEqual(catalog.assets.map(a => [a.id, a.source]), [[guard.id, "app:notes"], ["notes-skill", "app:notes"]]);
  assert.doesNotMatch(JSON.stringify(catalog), /비공개 본문|test hook body/);
  for (const change of [{ appId: app.id }, { toolCeiling: [] }, { appServer: true }])
    await assert.rejects(sessionAssetCatalog({ ...member, ...change }, harness, null), denied);
  const scope = await prepareSessionAssets(db.start({ apps: [app.id], hooks: [guard.id], skills: ["notes-skill"] }));
  assert.ok(scope, "승인된 앱을 붙이면 실행별 설정이 있어야 합니다.");
  assert.ok(scope.files?.some(f => f.path === "plugin/skills/record/SKILL.md"));
  assert.deepEqual(scope.activeHookIds, []);
  assert.deepEqual(scope.profileEvents, []);
  const row = db.saved();
  assert.equal((await sessionHooks(hook, row))?.hooks[0]?.id, guard.id);
  assert.deepEqual(await selectedSessionSkillIds(sessionId, memberId, null), new Set());
  db.answers.set("AS provides", [{ ...approval, version: 2 }]);
  assert.deepEqual((await sessionHooks(hook, row))?.hooks, []);
  db.answers.set("FROM org_app WHERE", [{ ...app, visibility: "me", owner_member: "other" }]);
  const view = await sessionAssetsFor(member, sessionId);
  assert.ok(view);
  assert.deepEqual([view.apps, view.active, view.excluded], [[], [], []]);
  assert.doesNotMatch(JSON.stringify(view), /notes|preflight/);
  assert.equal((await sessionToolFilter(mcp))("list", app.id), false);
});

test("선택한 도구와 앱에만 현재 동의·연결·설치 판을 적용하고 폴더와 조회에도 같은 경계를 둔다", async t => {
  const db = database(t);
  db.connect();
  await prepareSessionAssets(db.start({ apps: [app.id], tools: ["list"] }));
  db.saved();
  assert.deepEqual(db.all("INSERT INTO org_session_app"), [[sessionId, app.id, memberId]]);
  const visible = await sessionAssetsFor(member, sessionId);
  assert.deepEqual(visible?.apps[0]?.tools, ["list"]);
  assert.equal(visible?.appsRestricted, true);
  assert.deepEqual(await requireSessionAssetAccess(mcp, sessionId, app.id, "list"), [app.id]);
  await assert.rejects(requireSessionAssetAccess(mcp, sessionId, app.id, "save"), denied);
  await assert.rejects(requireSessionAssetAccess(hook, sessionId, app.id), denied);
  const allowed = await sessionToolFilter(mcp);
  assert.ok(allowed("list", app.id) && !allowed("save", app.id) && !allowed("list", "other"));
  for (const [query, rows, state] of [
    ["FROM org_app_grant", [], "revoked"], ["FROM org_session_app WHERE", [], "detached"],
    ["FROM org_app WHERE", [{ ...app, enabled: false }], "disabled"],
    ["FROM org_app WHERE", [{ ...app, installation: "100.000002" }], "detached"],
  ] as const) {
    db.connect();
    db.answers.set(query, [...rows]);
    assert.equal((await sessionToolFilter(mcp))("list", app.id), false);
    assert.equal((await sessionAssetsFor(member, sessionId))?.apps[0]?.state, state);
  }
  assert.deepEqual(await sessionFolderAppIds(sessionId, memberId), []);
  await assert.rejects(requireSessionAssetAccess(mcp, sessionId, app.id), denied);
  assert.equal((await sessionAssetsFor(member, sessionId))?.restartRequired, true);
  db.connect();
  db.answers.set("FROM org_session_state WHERE id=", [{ id: sessionId, owner: "other" }]);
  assert.equal(await sessionAssetsFor(member, sessionId), null);
  assert.equal((await sessionToolFilter(mcp))("list"), false);
});

test("두 번째 설치 확인과 연결 복사 사이에 대상이 사라지면 저장을 되돌린다", async t => {
  const db = database(t);
  db.answers.set("FOR SHARE", [{ ...app, installation: "new" }]);
  db.connect();
  await assert.rejects(prepareSessionAssets(db.start({ apps: [app.id] })), denied);
  assert.deepEqual(db.all("INSERT INTO org_session_assets"), []);
  assert.deepEqual(db.all("ROLLBACK"), [[]]);
  db.answers.delete("FOR SHARE");
  await prepareSessionAssets(db.start({ apps: [app.id], tools: ["list"], skills: [] }));
  db.saved();
  db.calls.length = 0;
  const copy = (selection: AssetSelection) => handoffSessionAssets({ ...db.start(selection, "copy"), previousId: sessionId });
  await assert.rejects(copy({ apps: ["other"] }), denied);
  await assert.rejects(copy({ tools: ["save"] }), denied);
  db.answers.set("SELECT 1 FROM org_session_assets", [{}]);
  db.answers.set("INSERT INTO org_session_app", []);
  await assert.rejects(copy({}), denied);
  assert.deepEqual(db.all("ROLLBACK"), [[]]);
  assert.deepEqual(db.all("COMMIT"), []);
  db.answers.delete("INSERT INTO org_session_app");
  db.calls.length = 0;
  const carried = await copy({});
  assert.equal(carried?.sessionId, "copy");
  assert.deepEqual(db.all("INSERT INTO org_session_app"), [["copy", workspaceId, sessionId, memberId, [app.id]]]);
  const row = db.saved();
  assert.deepEqual([row.selection.apps, row.selection.tools, row.selection.skills], [[app.id], ["list"], []]);
  assert.deepEqual(db.all("UPDATE org_session_assets"), []);
});

test("복원은 같은 소유와 판을 재확인한다. 새 번호에 원래 대화의 종료 확인을 복사하지 않는다", async t => {
  const db = database(t);
  await prepareSessionAssets(db.start({ skills: [] }));
  const row = db.saved();
  row.ended = true;
  row.applied.endOwnerVerified = true;
  db.calls.length = 0;
  const restore = (id: string) => resumeSessionAssets(sessionId, memberId, harness, id, true, db.start({}, id).preissued);
  await assert.rejects(resumeSessionAssets(sessionId, "other", harness), denied);
  await assert.rejects(resumeSessionAssets(sessionId, memberId, harness, "next", false), conflict);
  await assert.rejects(restore("next"), denied);
  assert.deepEqual(db.all("INSERT INTO org_session_assets"), []);
  db.answers.set("SELECT 1 FROM org_session_assets", [{}]);
  const resumed = await restore("next");
  assert.deepEqual([resumed?.sessionId, resumed?.runId], ["next", "session:next"]);
  const saved = db.all("INSERT INTO org_session_assets")[0];
  assert.deepEqual(saved.slice(0, 5), ["next", memberId, "session:next", row.revision, harness]);
  assert.equal(Object.hasOwn(saved[8] as object, "endOwnerVerified"), false);
  db.answers.set("SELECT t.token_hash", [{ token_hash: "obsolete" }]);
  const same = await restore(sessionId);
  assert.equal(same?.runId, runId);
  assert.deepEqual(db.all("UPDATE auth_token SET revoked_at"), [["obsolete"]]);
  const sql = db.calls.map(c => c.sql);
  assert.ok(sql.findIndex(q => q.startsWith("UPDATE auth_token")) < sql.findIndex(q => q.startsWith("UPDATE org_session_assets")));
});

test("다른 실행 도구는 원래 세션의 종료 확인과 새 실행 기록이 있어야 이어받는다", async t => {
  const db = database(t);
  db.answers.set("FROM org_harness_asset", [file("notes")]);
  await prepareSessionAssets(db.start({ skills: ["notes"] }));
  const row = db.saved();
  const check = (to: string, supports = true) => checkSessionHarnessSwitch(sessionId, memberId, harness, to, supports);
  await assert.rejects(check("codex", false), conflict);
  await assert.rejects(check("shell"), conflict);
  await check("codex");
  const resume = () => resumeSessionAssets(sessionId, memberId, "codex");
  const back = (from = "codex", to = harness) => checkSessionHarnessSwitch(sessionId, memberId, from, to, true);
  await assert.rejects(back(), denied);
  await assert.rejects(resume(), denied);
  row.ended = true;
  await assert.rejects(resume(), denied);
  await assert.rejects(back(), denied);
  row.applied.endOwnerVerified = true;
  db.answers.set("SELECT 1 FROM org_session_state s JOIN", []);
  await assert.rejects(back(), denied);
  await assert.rejects(resume(), denied);
  db.answers.set("SELECT 1 FROM org_session_state s JOIN", [{}]);
  await assert.rejects(back("codex", "shell"), denied);
  await back();
  db.answers.set("SELECT 1 FROM org_session_assets", [{}]);
  db.answers.set("SELECT t.token_hash", []);
  const restarted = await resume();
  assert.ok(restarted?.files?.some(f => f.path.endsWith("/notes/SKILL.md")));
  const updated = db.all("UPDATE org_session_assets SET ended_at=NULL")[0];
  assert.deepEqual(updated.slice(0, 3), [workspaceId, sessionId, "codex"]);
  Object.assign(row, { harness: "codex", ended: false, selection: updated[3], applied: updated[4] });
  assert.deepEqual((await sessionHooks(hook, row))?.scope.skills, ["notes"]);
});

test("대화를 시작한 뒤 새로 필수가 된 검사가 기존 빈 선택과 충돌하면 전환 전에 알린다", async t => {
  const db = database(t);
  await prepareSessionAssets(db.start({ hooks: [] }));
  db.saved();
  db.calls.length = 0;
  db.answers.set("FROM org_hook h", [guard]);
  db.answers.set("FROM org_harness_rule", [
    { asset_kind: "hook", asset_id: guard.id, subject_kind: "member", subject_id: memberId, rule: "require" },
  ]);
  await assert.rejects(checkSessionHarnessSwitch(sessionId, memberId, harness, "codex", true), {
    status: 409, message: /필수 검사/,
  });
  assert.deepEqual(db.all("UPDATE org_session_assets"), []);
});

test("종료 뒤에는 유예 중인 자격으로 기존 제품 녹취 훅 하나만 읽는다", async t => {
  const db = database(t);
  const end = "session-log-capture-end";
  db.answers.set("FROM org_hook h", [{ ...guard, id: end, event: "SessionEnd" }, guard]);
  await prepareSessionAssets(db.start({ hooks: [end, guard.id] }));
  const row = db.saved();
  await endSessionAssets(sessionId, runId);
  assert.deepEqual(db.all("UPDATE org_session_assets"), [[sessionId, workspaceId, runId]]);
  row.ended = true;
  row.secondsSinceEnd = 0;
  const last = { ...row, event: "SessionEnd" };
  await assert.rejects(sessionHooks(hook, last), denied);
  row.applied.endOwnerVerified = true;
  await assert.rejects(sessionHooks(hook, last), denied);
  db.answers.set("JOIN auth_token t ON", [{}]);
  const result = await sessionHooks(hook, last);
  assert.deepEqual(result?.hooks.map(h => h.id), [end]);
  assert.equal(result?.scope.finalCapture, true);
  const filter = await sessionToolFilter(hook, "rest");
  assert.ok(filter("org_runner_hooks") && !filter("org_runner_hook_report") && !filter("list"));
  assert.equal((await sessionToolFilter(mcp))("list"), false);
  await assert.rejects(sessionHooks(hook, { ...last, event: "SessionStart" }), denied);
  row.secondsSinceEnd = SESSION_HOOK_END_GRACE_SEC;
  await assert.rejects(sessionHooks(hook, last), denied);
});

test("구판에서 표가 없을 때만 일반 대화로 돌리고 다른 저장소 오류는 호출자에게 전달한다", async t => {
  const db = database(t);
  const error = Object.assign(new Error("저장 오류"), { code: "42P01" });
  db.answers.set("org_session_assets", error);
  assert.equal(await sessionHooks(hook, {}), null);
  await assert.rejects(sessionHooks(hook, { runId }), denied);
  await endSessionAssets(sessionId);
  error.code = "42501";
  await assert.rejects(sessionAssetsFor(member, sessionId), e => e === error);
  await assert.rejects(endSessionAssets(sessionId), e => e === error);
});

test("다른 담당의 자산과 현재 담당이 쓰지 못하는 공용 자산을 빼고 담당이 물러나면 목록도 막는다", async t => {
  const db = database(t);
  const agent = { agent_key: "liv" };
  const own = { ...file("own"), ...agent };
  const common = file("shared");
  db.answers.set("FROM org_member WHERE id=", [{ id: memberId, state: "active" }]);
  db.answers.set("FROM org_runtime_config", [{ agent_record: true }]);
  db.answers.set("FROM agent WHERE", [{ stage: "active", sponsor_member: memberId }]);
  db.answers.set("FROM team_member", []);
  db.answers.set("FROM knowledge WHERE injection=", []);
  db.answers.set("FROM org_asset_pref WHERE", []);
  db.answers.set("FROM org_hook t", [{ ...guard, ...agent }]);
  db.answers.set("FROM org_harness_asset t", [common, own, { ...file("other"), agent_key: "else" }]);
  db.answers.set("FROM org_harness_asset a", [common]);
  db.answers.set("FROM org_harness_rule", [
    { asset_kind: "skill", asset_id: common.id, subject_kind: "agent", subject_id: "liv", rule: "forbid" },
  ]);
  const view = await sessionAssetCatalog(member, harness, "liv");
  assert.deepEqual(view.assets.map(a => [a.id, a.source]), [[guard.id, "agent:liv"], [own.id, "agent:liv"]]);
  db.answers.set("FROM agent WHERE", [{ stage: "retired", sponsor_member: memberId }]);
  await assert.rejects(sessionAssetCatalog(member, harness, "liv"), denied);
});

test("필수 검사를 지원하지 않는 실행 도구와 자격을 읽지 못하는 이전 서버에는 전환을 요청하지 않는다", async t => {
  const db = database(t);
  db.answers.set("FROM org_hook h", [{ ...guard, event: "PermissionRequest" }]);
  db.answers.set("FROM org_harness_rule", [
    { asset_kind: "hook", asset_id: guard.id, subject_kind: "member", subject_id: memberId, rule: "require" },
  ]);
  const scope = await prepareSessionAssets(db.start({ hooks: [guard.id] }));
  assert.deepEqual(scope?.requiredByEvent, { PermissionRequest: [guard.id] });
  db.saved();
  await assert.rejects(checkSessionHarnessSwitch(sessionId, memberId, harness, "codex", true), conflict);
  db.answers.set("SELECT session_scope FROM auth_token", Object.assign(new Error("구판"), { code: "42703" }));
  await assert.rejects(resumeSessionAssets(sessionId, memberId, harness), conflict);
  assert.deepEqual(db.all("UPDATE org_session_assets"), []);
});
