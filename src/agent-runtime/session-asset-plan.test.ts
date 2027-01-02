import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chosenForLaunch, chooseSessionAssets, checkSessionBinding, hookTextRoom, inheritedSessionAssets, supportsSessionAsset, type SessionAsset } from "./session-asset-plan.js";

const doc: SessionAsset = { kind: "skill", id: "guide", version: "1", source: "workspace", harness: "all" };
const hook: SessionAsset = { kind: "hook", id: "check", version: "2", source: "workspace", harness: "all", event: "PreToolUse" };
const extra: SessionAsset = { ...hook, id: "recall", event: "UserPromptSubmit", source: "agent:guide" };
const policy = { harness: "claude", catalog: [doc, hook, extra] };

test("지정하지 않으면 기존 목록을 유지하고 빈 선택은 모두 뺀다", () => {
  assert.deepEqual(chooseSessionAssets({ ...policy, selection: {} }).active, policy.catalog);
  assert.deepEqual(chooseSessionAssets({ ...policy, selection: { hooks: [], skills: [] } }).active, []);
});

test("한 홈의 두 대화에서 출처와 버전이 다른 선택을 서로 물려받지 않는다", () => {
  const first = chooseSessionAssets({ ...policy, selection: { hooks: ["agent:guide/recall"], skills: [] } });
  const second = chooseSessionAssets({ ...policy, selection: { hooks: ["check"] } });
  assert.deepEqual(first.active, [extra]);
  assert.deepEqual(second.active, [doc, hook]);
  assert.equal(first.excluded.find(x => x.id === "check")?.reason, "not_selected");
  assert.throws(() => chooseSessionAssets({ ...policy, selection: { hooks: ["unknown"] } }));
  assert.throws(() => chooseSessionAssets({ ...policy, catalog: [...policy.catalog, { ...extra, source: "workspace" }], selection: { hooks: ["recall"] } }));
});

test("필수 검사와 짝이 있는 절차는 검사만 끄고 절차를 실행하지 못한다", () => {
  assert.throws(() => chooseSessionAssets({ ...policy, selection: { hooks: [], guards: ["check"] } }));
  assert.throws(() => chooseSessionAssets({ ...policy, catalog: [{ ...hook, required: true }], selection: { hooks: [] } }));
  assert.throws(() => chooseSessionAssets({ ...policy, harness: "unsupported", selection: { guards: ["check"] } }));
  const selected = chooseSessionAssets({ ...policy, catalog: [{ ...doc, pairedHook: "check" }, hook], selection: { hooks: [] } });
  assert.equal(selected.active.length, 0);
  assert.equal(selected.excluded.find(x => x.id === "guide")?.reason, "paired_hook");
  const pair = { ...doc, pairedHook: "check" };
  const needed = chooseSessionAssets({ ...policy, catalog: [pair, hook, extra], selection: { skills:["guide"] } });
  assert.equal(needed.active.find(a => a.id === "check")?.required, true);
  assert.equal(needed.active.find(a => a.id === "recall")?.required, undefined);
  const disabled = chooseSessionAssets({ ...policy, catalog: [pair, hook], selection: { skills:[] } });
  assert.equal(disabled.active.find(a => a.id === "check")?.required, undefined);
  assert.equal(hook.required, undefined, "다른 실행의 필수 설정을 바꾸지 않는다");
  // 이름이 같아도 앱이나 에이전트의 훅은 구성원 컴퓨터의 공용 검사를 대신하지 못한다.
  for (const source of ["app:reports", "agent:guide"] as const) {
    const other = { ...hook, source, approved:true };
    const picked = chooseSessionAssets({ ...policy, catalog: [pair, hook, other],
      selection: { apps:["reports"], hooks:[source + "/check"] } });
    assert.deepEqual(picked.active, [other]);
    assert.deepEqual(picked.excluded.find(x => x.id === "guide")?.reason, "paired_hook");
    assert.throws(() => chooseSessionAssets({ ...policy, catalog: [{...pair,required:true}, other],
      selection: { apps:["reports"], hooks:[source + "/check"] } }));
  }
});

test("세션별 분리가 없는 네 실행 도구에서는 비우기와 직접 선택을 모두 시작 전에 거절한다",()=>{
  for (const harness of ["opencode","grok","cursor","antigravity"]) {
    for(const selection of [{hooks:[]},{skills:[]},{apps:[]},{tools:[]},{hooks:["check"]}]) {
      assert.throws(()=>chosenForLaunch({...policy,harness,selection}),/이 실행 도구/);
    }
    // 대화별 선택이 없는 기존 입구는 보존하고, 훅은 컴퓨터에 설치한 키트가 실행한다.
    assert.deepEqual(chosenForLaunch({...policy,harness,selection:{}}).active,harness==="antigravity" ? [hook] : [hook,extra]);
    const must={...hook,required:true};
    assert.deepEqual(chosenForLaunch({...policy,harness,selection:{},catalog:[must]}).active,[must]);
    assert.throws(()=>chosenForLaunch({...policy,harness,selection:{},catalog:[{...must,event:"없는 이벤트"}]}),/필수/);
  }
  for(const harness of ["claude","codex"]) {
    assert.equal(chosenForLaunch({...policy,harness,selection:{skills:[],hooks:[]}}).active.length,0);
    assert.equal(chosenForLaunch({...policy,harness,selection:{skills:["guide"],hooks:["check"]}}).active.length,2);
  }
});

test("훅을 실행할 수 있다고 보는 이벤트는 키트가 그 실행 도구에 잇는 이벤트와 같다", async () => {
  // kit/은 tsconfig의 rootDir 밖이라 실행할 때 읽는다.
  const kit = path.join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "kit", "hooks", "harness-registry.mjs");
  const { HARNESS_IDS, HARNESS } = await import(pathToFileURL(kit).href) as { HARNESS_IDS: string[]; HARNESS: Record<string, { events: string[] }> };
  const all = [...new Set(HARNESS_IDS.flatMap(id => HARNESS[id].events))];
  assert.ok(HARNESS_IDS.length >= 6 && all.length >= 10);
  for (const id of HARNESS_IDS) {
    const runs = all.filter(event => supportsSessionAsset({ ...hook, event }, id));
    // 코덱스의 승인 대기는 키트의 이벤트 목록에 없고 PermissionRequest로 받는다.
    assert.deepEqual(runs, all.filter(e => HARNESS[id].events.includes(e) || (id === "codex" && e === "Notification")), id);
  }
});

test("지원하지 않는 자산은 이유를 남기고, 원본 승인과 범위를 넘지 않는다", () => {
  for (const event of ["SessionEnd", "SubagentStop", "PreCompact", "PostCompact", "Notification"]) {
    const allowed = chooseSessionAssets({ ...policy, harness: "codex", catalog: [{ ...hook, event }], selection: {} });
    assert.deepEqual(allowed.active.map(a => a.event), [event]);
  }
  const selected = chooseSessionAssets({ ...policy, harness: "codex", catalog: [{ ...doc, kind: "command" }, extra], selection: {} });
  assert.deepEqual(selected.active, [extra]);
  assert.equal(selected.excluded[0].reason, "unsupported");
  assert.throws(() => chooseSessionAssets({ ...policy, selection: { hooks: ["other"] } }));
  assert.throws(() => chooseSessionAssets({ ...policy, catalog: [{ ...hook, source: "app:untrusted" }], selection: { guards: ["check"] } }));
});

test("앱의 승인을 받은 훅도 앱과 훅을 함께 고른 대화에서만 실행한다", () => {
  const appHook: SessionAsset = { ...hook, source: "app:sample", approved: true };
  const pick = (selection: Parameters<typeof chooseSessionAssets>[0]["selection"]) =>
    chooseSessionAssets({ ...policy, catalog: [appHook], selection });
  assert.deepEqual(pick({ apps: ["sample"] }).active, []);
  assert.deepEqual(pick({ hooks: ["check"] }).active, []);
  assert.deepEqual(pick({ apps: ["other"], hooks: ["app:sample/check"] }).active, []);
  assert.deepEqual(pick({ apps: ["sample"], hooks: ["app:sample/check"] }).active, [appHook]);
  assert.throws(() => pick({ apps: ["sample"], hooks: ["check"], guards: ["check"] }));
});

test("세션의 발급 신원·웍스·사람·실행·설정 판과 하네스를 모두 대조한다", () => {
  const binding = { workspaceId: "org", sessionId: "box-one", memberId: "me", runId: "session:box-one", revision: "r1", harness: "claude" };
  assert.equal(checkSessionBinding(binding, { ...binding }), true);
  for (const key of Object.keys(binding)) assert.equal(checkSessionBinding(binding, { ...binding, [key]: "other" }), false);
  assert.equal(checkSessionBinding(binding, { ...binding, revision: "" }), false);
});

test("전환은 같은 원본과 판만 잇고 필수 항목이 사라지면 중단한다", () => {
  const command: SessionAsset = { ...doc, kind: "command", id: "do", harness: "claude" };
  const old = [doc, hook, command];
  const before = { selection: { skills: ["guide"], hooks: ["check"], commands: ["do"] }, active: old };
  const input = { previous: before, visible: old, catalog: [doc, hook, extra], harness: "codex", requested: {} };
  const result = inheritedSessionAssets(input);
  assert.deepEqual(result.applied.active, [doc, hook]);
  assert.equal(result.applied.excluded.find(a => a.id === "do")?.reason, "unsupported");
  assert.deepEqual(result.selection.hooks, ["workspace/check"]);
  assert.throws(() => inheritedSessionAssets({ ...input, requested: { hooks: ["agent:guide/recall"] } }));
  assert.deepEqual(inheritedSessionAssets({ ...input, catalog: [{ ...doc, source: "app:other" }, { ...hook, version: "new" }] }).applied.active, []);
  const mandatory = { ...input, previous: { ...before, active: [{ ...hook, required: true }] } };
  assert.equal(inheritedSessionAssets(mandatory).applied.active[0].required, true);
  assert.throws(() => inheritedSessionAssets({ ...mandatory, visible: [] }));
  assert.throws(() => inheritedSessionAssets({ ...mandatory, requested: { hooks: [] } }));
  assert.throws(() => inheritedSessionAssets({ ...mandatory, harness: "unsupported" }));
});

test("미리보기가 쓰는 글자 수는 안내를 싣는 두 훅의 글자 수와 같다", () => {
  for (const [file, name] of [["project-agents-inject", "MAX_INJECT"], ["project-auto-bind", "ROOM"]]) {
    const source = fs.readFileSync(new URL(`../../kit/hooks/examples/${file}.org-hook.mjs`, import.meta.url), "utf8");
    const found = new RegExp(`^const ${name} = \\["claude", "cursor"\\]\\.includes\\(process\\.env\\.LIVELY_HARNESS \\|\\| "claude"\\) \\? (\\d+) : (\\d+) \\* 1024;$`, "m").exec(source);
    assert.ok(found, `${file} 의 ${name}`);
    assert.deepEqual([Number(found[1]), Number(found[1]), Number(found[2]) * 1024], ["claude", "cursor", "codex"].map(hookTextRoom), file);
  }
});
