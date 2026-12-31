// 세션에 붙인 앱 폴더(#4684) — 이어진 자리: 세션 만들기·복원 · 붙이기/떼기 응답 · 앱 상태·동의·공개·제거 · 앱 칸의 폴더 자리.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { describeAttached, folderNote } from "../capabilities/session-apps.js";
import { GATEWAY_CAPABILITY_NAMES, stageSessionCarry } from "../sessions/gateway-capabilities.js";
import type { SessionAppRow } from "./session-apps.js";

const src = (rel: string): string => readFileSync(new URL(`../../src/${rel}`, import.meta.url), "utf8");
const slice = (s: string, from: string, to: string): string => {
  const i = s.indexOf(from);
  assert.ok(i >= 0, `못 찾았다: ${from}`);
  const j = s.indexOf(to, i + from.length);
  return s.slice(i, j < 0 ? undefined : j);
};

test("W1 세션을 만들 때 — 새 id 복원이면 (어느 경로든) 검증 뒤에 넘기고, 붙어 있어야 할 앱 목록을 확보 요청에 싣는다(비었으면 안 싣는다)", () => {
  const s = src("terminal/sessions.ts");
  const fn = slice(s, "export async function createSession(", "\ninterface OwnerMeta");
  const transfer = fn.indexOf("appFolders.carry(input.carryAppsFrom, id)");
  const carry = fn.indexOf("if (!deferNativeCarry) await carryFolders();");
  const inside = fn.indexOf("if (inside) {");
  const list = fn.indexOf("appFolders.listFor(id)");
  const ensure = fn.indexOf("await ensureSessionContainerViaRelay(");
  assert.match(fn, /const deferNativeCarry = !osUser && !!assetScope;/);
  assert.equal(fn.match(/await carryFolders\(\);/g)?.length, 2, "네이티브 전용 자격 여부에 따라 정확히 한 자리에서 승계해야 한다");
  assert.ok(transfer > 0 && carry > transfer && inside > carry, "격리·일반 세션은 컨테이너 분기 전에 승계해야 한다");
  //  검증(작업 폴더 공개범위 · 하네스 · 초대)에서 막힌 복원이 한 번도 안 뜬 id 에 붙은 앱을 남기지 않게 — 승계는 검증 뒤다.
  for (const gate of ["await assertCwdVisible(user, rootKeyUsed, subpathUsed)", '"지원하지 않는 AI 프로그램입니다. 다른 AI를 선택해 주세요."', "await validInvites("]) {
    const g = fn.indexOf(gate);
    assert.ok(g > 0 && carry > g, `승계가 검증(${gate})보다 앞이다`);
  }
  assert.ok(list > inside && ensure > list, "목록 → 확보 순서여야 새 컨테이너에 붙는다");
  //  만들기가 실패하면 승계한 기록을 되돌린다 — 확보 실패 · 판 실패 · (판이 사라진 것을 확인한) 표식 실패.
  assert.match(slice(fn, "await ensureSessionContainerViaRelay(", "await prepareMemberHome("), /await dropOwnRow\(\);\s*await dropCarried\(\);/);
  const credentials = slice(fn, "await prepareMemberHome(user, memberAt);", "const isolatedLaunch =");
  assert.match(credentials, /await memberWriteFile\(osUser, file,[^\n]+\s*\} catch \(err\) \{\s*if \(inside\) await dropOwnRow\(\);\s*await dropCarried\(\);\s*throw err;/,
    "격리된 대화의 자격 파일 준비가 실패하면 넘겨받은 앱을 걷고 그 오류를 다시 던진다");
  const open = slice(fn, "await openSessionHome(id, view, launchAt,", "const meta = sessionMetaCmds(").replace(/\/\/[^\n]*/g, "");
  const hook = fn.indexOf("if (assetScope && !hookToken) throw");
  const mcp = fn.indexOf("if (assetScope && !mcpToken) throw");
  const check = fn.indexOf("if (assetScope && !await checkKit(launchAt, true))");
  const deferred = fn.indexOf("if (deferNativeCarry) await carryFolders();");
  assert.ok(hook > carry && mcp > hook && check > mcp && deferred > check, "네이티브의 두 자격과 최종 설정을 확인하기 전에 앱이나 담당이 넘어갔다");
  assert.match(open, /if \(deferNativeCarry\) await carryFolders\(\);\s*return tmux\(bindSessionHomeExit\(/);
  assert.match(open, /return tmux\(bindSessionHomeExit\(args, launch, id, view, created\)\);\s*\}, sessionHomeRecovery\(id\)\);\s*\}\s*catch \(e\) \{\s*if \(inside\) await dropOwnRow\(\);\s*await dropCarried\(\);\s*throw e;/,
    "설정 폴더 준비와 실제 판 열기 실패는 둘 다 승계를 되돌린 뒤 원래 오류를 던진다");
  assert.match(slice(fn, "try { await tmuxBatch(meta); }", "if (input.managed)"), /if \(gone\) await dropCarried\(\);/);
  //  되돌림은 이번 호출이 넘긴 기록만 — 같은 id 복원(넘긴 것 없음)이 실패해도 진짜 세션의 붙은 앱을 지우지 않는다.
  assert.match(fn, /if \(appFolders && input\.carryAppsFrom && input\.carryAppsFrom !== id\) \{\s*carried = await appFolders\.carry\(input\.carryAppsFrom, id\)/);
  assert.match(fn, /const dropCarried = \(\): Promise<void> => carried\?\.rollback\(\)\.catch\(\(\) => undefined\) \?\? Promise\.resolve\(\);/);
  assert.doesNotMatch(fn, /appFolders\.drop\(|dropSessionApps\(|dropSessionAgents\(/, "같은 번호의 기존 설정까지 지우지 않는다");
  //  맞추기의 주인 조회는 오류를 던지는 쪽이어야 한다(오류를 «주인 없음» 으로 접으면 도는 세션의 폴더를 모두 뗀다 — L2e).
  assert.match(src("apps/session-app-folders.ts"), /sessionOwner: sessionOwnerStrict, canEnter: sessionCanEnter,/);
  assert.match(fn, /\.\.\.\(folderApps && folderApps\.length \? \{ apps: folderApps \} : \{\}\)/);
  //  #4786 — 만든 뒤에는 목록을 못 읽었어도(undefined) 부른다: 확보 응답의 앱 폴더 결과를 남겨야 주기 맞추기가 그 세션을 본다.
  const after = fn.indexOf("if (appFolders) appFolders.afterCreate(id, folderApps, made.apps, ensureStartedAt);");
  //  확보를 청하기 **전** 시각이어야 그사이의 맞추기 기록을 덮지 않는다(#4786 검토).
  assert.ok(fn.indexOf("const ensureStartedAt = Date.now();") > 0 && fn.indexOf("const ensureStartedAt = Date.now();") < ensure, "확보 시작 시각을 확보 뒤에 잰다");
  assert.ok(after > ensure, "만든 뒤 확인은 확보가 끝난 다음이어야 한다(만드는 사이 바뀐 붙이기를 새 컨테이너에 맞춘다)");
  assert.ok(GATEWAY_CAPABILITY_NAMES.includes("sessionAppFolders"), "선언이 빠지면 배선 가드가 index.ts 등록을 요구하지 않는다");
  const idx = src("index.ts");
  //  #5827 4단계 R2 N2 — 노드 복원 · 이어 붙이기(열린 요청을 넘기는 자리)와 세션 복제도 붙인 에이전트를 넘긴다.
  const routesSrc = src("terminal/routes.ts");
  assert.match(routesSrc, /async function carryAsksToRestored\(oldId: string, newId: string\)[\s\S]{0,900}carrySessionAgents\(oldId, newId\)/, "복원 승계 자리에서 붙인 에이전트를 넘긴다");
  assert.match(routesSrc, /"세션 복제"\);[\s\S]{0,500}carrySessionAgents\(id, session\.id\)/, "세션 복제가 붙인 에이전트를 넘긴다");
  //  #5827 4단계 — 새 id 복원은 붙은 앱과 함께 세션에 붙인 에이전트도 넘기고 · 걷는다(앱이 먼저 · 에이전트 넘기기 실패는 복원을 막지 않는다).
  assert.match(idx, /sessionAppFolders: \{\s*listFor: \(id\) => folderAppsFor\(id\),\s*carry: \(from, to\) => stageSessionCarry\(from, to, carrySessionApps, carrySessionAgents\),\s*afterCreate: \(id, sent, made, at\) => \{ void afterSessionCreate\(id, sent, made, at\); \},\s*carryHeld: carryHeldAgent,\s*\}/);
  //  #6933 — 직접 고르지 않은 담당은 새 번호의 행에 적는다. 두 경로 모두 행을 쓴 바로 다음이고, 컨테이너를 쓰는 경로는 판을 띄우기 전이다.
  assert.match(fn, /if \(mirrored\) await carryConvNow\(\);[^\n]*\n\s*if \(mirrored\) await carryHeldNow\(\);/);
  assert.match(fn, /if \(upserted\) await carryConvNow\(\);[^\n]*\n\s*if \(upserted\) await carryHeldNow\(\);/);
  assert.ok(fn.indexOf("if (mirrored) await carryHeldNow();") < ensure, "컨테이너를 청하기 전에 담당을 적는다");
});

test("W1b 승계 순서와 예외 — 담당 승계가 안 돼도 앱 승계는 유지하고, 판 생성 실패 시 되돌릴 수 있다", async () => {
  const calls: string[] = [];
  const carried = await stageSessionCarry("old", "new", async (from, to, undo) => {
    calls.push(`app ${from} ${to}`);
    undo.push(async () => { calls.push("undo app"); });
    return 1;
  }, async (from, to) => { calls.push(`agent ${from} ${to}`); throw Error("agent failed"); });
  assert.equal(carried.count, 1);
  assert.deepEqual(calls, ["app old new", "agent old new"]);
  await carried.rollback();
  assert.deepEqual(calls, ["app old new", "agent old new", "undo app"]);
  await assert.rejects(stageSessionCarry("old", "new", async () => { throw Error("app failed"); },
    async () => { calls.push("unexpected"); return 1; }), /app failed/);
  assert.equal(calls.includes("unexpected"), false);
});


test("W2 복원 — 같은 id 는 넘길 것이 없고, 새 id 는 옛 id 에서 붙은 앱을 넘긴다", () => {
  const r = src("terminal/routes.ts");
  assert.match(r, /\.\.\.\(sameId \? \{\} : \{ carryAppsFrom: id \}\),/);
  assert.match(r, /\.\.\.\(sameId \? \{ reuseId: id \} : \{\}\),/);
  const remote = slice(r, "created.assetScope = await resumeSessionAssets(id, owner", "await mirrorNodeSession({ ...session, invites }");
  assert.match(remote, /if \(created\.assetScope \|\| !input\.appId\) \{\s*const \{ carrySessionApps \} = await import\("\.\.\/apps\/session-apps\.js"\);\s*const \{ carrySessionAgents, keepsSessionSelection \} = await import\("\.\.\/v6\/record\/session-agent\.js"\);\s*carried = await stageSessionCarry\(id, pre\.id, carrySessionApps, carrySessionAgents\);\s*if \(history\.hideOriginals\) \{[\s\S]*?!await keepsSessionSelection\(pre\.id, owner, assigned\.agentKey\)[\s\S]*?\}\s*\}\s*const opened = await relayNodeOp/);
  assert.match(remote, /const undo = async \(\) => \{[\s\S]*?await endSessionAssets\(pre\.id, "session:" \+ pre\.id\)[\s\S]*?if \(carried\) await carried\.rollback\(\)[\s\S]*?if \(opened\.id === pre\.id\) undoNodeRestore = undo;\s*else if \(created\.assetScope\) throw[^\n]*\s*else await undo\(\);[^\n]*\s*return opened;\s*\} catch \(error\) \{\s*await undo\(\);\s*throw error;/);
  assert.match(remote, /if \(stopped\?\.ok === true\) \{\s*await revokeIssued\?\.\(\);\s*await undoNodeRestore\?\.\(\);\s*\}[\s\S]*?await bindNodeSessionProjectOrKill\(\{[\s\S]*?onKilled: undoNodeRestore, revokeIssued,/);
  assert.doesNotMatch(remote, /dropSessionApps\(|dropSessionAgents\(/);
  assert.match(src("terminal/sessions.ts"), /if \(carried\) onCarry\?\.\(dropCarried\);\s*return \{ id, label,/);
  assert.match(r, /rollback => \{ undoBoxCarry = rollback; \}\);[\s\S]*?await killSession\(owner, session\.id, \{\}\);\s*await undoBoxCarry\?\.\(\);/);
});

test("W3 붙이기·떼기는 기록 뒤 앱 폴더를 맞추고 그 결과(folder)를 응답에 싣는다", () => {
  const s = src("capabilities/session-apps.ts");
  const att = slice(s, 'name: "session_app_attach"', 'name: "session_app_detach"');
  assert.ok(att.indexOf("attachAppRow(") < att.indexOf("syncSessionAppFolders(sid)"), "기록 전에 맞추면 새 앱이 목록에 없다");
  assert.match(att, /folder_status, hint: HINT \};/);
  const det = slice(s, 'name: "session_app_detach"', "export const sessionAppsCapabilities");
  assert.ok(det.indexOf("detachAppRow(") < det.indexOf("syncSessionAppFolders(sid)"), "기록 전에 맞추면 뗀 앱이 다시 붙는다");
  assert.match(det, /return \{ session_id: sid, detached, folder_status \};/);
});

test("W4 앱 끄기·켜기 · 동의 회수 · 공개/«나만» · 제거 뒤에 붙은 세션을 다시 맞춘다", () => {
  const apps = src("capabilities/apps.ts");
  assert.match(slice(apps, 'name: "org_app_set_enabled"', "// ── 멤버 grant"), /resyncSessionsWithApp\(id, input\.enabled \? "앱 켬" : "앱 끔"\)/);
  assert.match(slice(apps, 'name: "me_app_revoke"', "// ── 앱 설치/업데이트"), /if \(revoked\) resyncSessionsWithApp\(id, "동의 회수", owner\)/);
  const vis = slice(apps, 'name: "app_visibility_set"', "/** 예약 앱 id 의 뒤 6자");
  assert.match(vis, /resyncSessionsWithApp\(id, "공개"\)/);
  assert.match(vis, /resyncSessionsWithApp\(id, "「나만」 으로 바꿈"\)/);
  assert.match(slice(apps, 'name: "me_app_grant"', 'name: "me_app_revoke"'), /resyncSessionsWithApp\(id, "동의", actorOf\(user\)\)/);
  const rm = src("apps/remove-run.ts");
  assert.ok(rm.indexOf("const wasAttached = await pruneSessionApps(id)") > 0);
  assert.ok(rm.indexOf("resyncSessions(wasAttached") > rm.indexOf("store.deleteApp(id, ctx)"), "기록을 지운 뒤에 맞춰야 빠진다");
});

const row: SessionAppRow = { session_id: "box-a", app_id: "crm", member_id: "alice", attached_at: "2026-10-15T00:00:00Z" };

test("W5 앱 칸의 folder — 매니지드에서만 자리를 말하고(작업 폴더 기준), 셀프호스트는 null", () => {
  assert.equal(describeAttached(row, null).folder, null);
  assert.equal(describeAttached(row, null, null, { folders: true }).folder, ".lively/apps/crm");
});

test("W6 붙이기·떼기 응답의 folder_status", () => {
  assert.deepEqual(folderNote({ applied: true, supported: true, bound: ["crm"], failed: [] }, "crm", true), { state: "attached", path: ".lively/apps/crm" });
  assert.deepEqual(folderNote({ applied: true, supported: true, bound: [], failed: [{ app: "crm", why: "링크다" }] }, "crm", true),
    { state: "failed", path: ".lively/apps/crm", why: "링크다" });
  assert.equal(folderNote({ applied: true, supported: true, bound: [], failed: [] }, "crm", true).state, "failed", "붙였는데 안 붙었으면 사유와 함께 실패");
  assert.deepEqual(folderNote({ applied: true, supported: true, bound: [], failed: [] }, "crm", false), { state: "detached", path: ".lively/apps/crm" });
  assert.equal(folderNote({ applied: true, supported: false, bound: [], failed: [] }, "crm", true).state, "after-restart");
  assert.deepEqual(folderNote({ applied: true, supported: false, bound: [], failed: [] }, "crm", false), { state: "detached", path: ".lively/apps/crm" }, "떼는 앱이 다시 뜰 때 붙는다고 말하면 안 된다");
  assert.equal(folderNote({ applied: false, reason: "not-running" }, "crm", true).state, "next-start");
  assert.deepEqual(folderNote({ applied: false, reason: "not-managed" }, "crm", true), { state: "none" });
  assert.deepEqual(folderNote({ applied: false, reason: "error", detail: "허브 503" }, "crm", true), { state: "error", why: "허브 503" });
  assert.equal(folderNote({ applied: false, reason: "old-broker", detail: "x" }, "crm", true).state, "error");
});

test("W7 멤버 비활성 — 동의를 한꺼번에 거둔 뒤 그 사람이 붙여 둔 세션의 앱 폴더를 다시 맞춘다", async () => {
  const { reclaimMemberAppFootprint } = await import("./member-deactivation.js");
  const order: string[] = [];
  await reclaimMemberAppFootprint("bob", {
    revokeGrants: async () => { order.push("revoke"); return 1; },
    stopWorkers: async () => { order.push("workers"); return 0; },
    resyncAppFolders: (m: string) => { order.push(`resync:${m}`); },
    listSessions: async () => [], killCentral: async () => undefined, killNode: async () => undefined, deleteState: async () => undefined,
  });
  assert.ok(order.indexOf("resync:bob") > order.indexOf("revoke"), JSON.stringify(order));
  assert.match(src("apps/member-deactivation.ts"), /resyncAppFolders: \(memberId\) => \{/);
});

