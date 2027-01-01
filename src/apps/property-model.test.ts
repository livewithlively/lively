import test from "node:test";
import { strict as assert } from "node:assert";
import type { OrgApp } from "../org/store/apps.js";
import { featureOwner, describeApp, type PropertyInput, type Group } from "./property-model.js";

function sample(options: Partial<PropertyInput> = {}): PropertyInput {
  const app = { id: "agents", version: "1.2.0", title: "동료", enabled: true, status: "active",
    source: { kind: "member" }, manifest: { id: "agents", version: "1.2.0", title: "동료",
      agent: { instructions: "내부 안내문" }, data: { tables: [{ name: "scores" }] },
      permissions: { tools: ["score_read"], optional_scopes: ["code"], hosts: ["private.example"] },
      provides: { events: [{ key: "new", title: "등록" }], requests: [{ key: "load", title: "불러오기" }] } } } as unknown as OrgApp;
  return { app, components: [{ app_id: "agents", orig_name: "sample", kind: "skill", ref: "internal-value" }],
    grant: null, scopes: [], sessionId: null, attached: null, server: null, view: "installed", ...options };
}
const group = (groups: Group[], name: string) => groups.find(x => x.kind === name)?.items ?? [];

test("앱별 등록부는 실제 기능의 담당을 구분한다", () => {
  assert.equal(featureOwner("agent_duty_set"), "agent-record");
  assert.equal(featureOwner("knowledge_search"), "company-brain");
  assert.equal(featureOwner("session_agents"), "agent-record");
  assert.equal(featureOwner("project_list_v6"), "projects");
  assert.equal(featureOwner("app_properties"), "core:apps");
  assert.equal(featureOwner("not_registered"), null);
});
test("고객 앱과 이름이 같은 화면의 표·기능은 섞이지 않는다", () => {
  const info = describeApp(sample());
  assert.equal(info.origin, "custom");
  assert.equal(info.status, "active");
  assert.equal(info.session_id, null);
  assert.equal(group(info.groups, "data").length, 1);
  assert.equal(group(info.groups, "events")[0]?.name, "등록 (new)");
  assert.equal(group(info.groups, "jobs")[0]?.name, "불러오기 (load)");
  assert.equal(group(info.groups, "permissions").find(x => x.name === "score_read")?.allowed, false);
  assert.equal(group(info.groups, "skills")[0]?.applied, undefined);
  assert.doesNotMatch(JSON.stringify(info), /private\.example|내부 안내문|internal-value|agent_define/);
});
test("껐거나 세션에 붙지 않은 앱은 적용으로 표시하지 않는다", () => {
  const base = sample();
  for (const [enabled, attached] of [[false, true], [true, false]] as const) {
    const info = describeApp(sample({ app: { ...base.app, enabled }, attached, sessionId: "my-session" }));
    assert.equal(info.status, enabled ? "active" : "disabled");
    assert.equal(group(info.groups, "skills")[0]?.applied, false);
    assert.equal(group(info.groups, "instructions")[0]?.applied, false);
  }
});
test("필수 앱에 남은 꺼짐 값은 앱 전체의 상태가 아니고, 설치 실패는 그대로 알린다", () => {
  const { app } = sample();
  const read = (id: string, kind: string, extra: Partial<OrgApp>) =>
    describeApp(sample({ app: { ...app, id, source: { kind }, ...extra } as OrgApp })).status;
  assert.equal(read("agent-record", "builtin", { enabled: false }), "active");
  assert.equal(read("agent-record", "builtin", { status: "failed" }), "failed");
  assert.equal(read("connect", "builtin", { enabled: false }), "disabled");
  assert.equal(read("agent-record", "inline", { enabled: false }), "disabled", "같은 이름의 웍스 앱");
});
test("기본 앱의 제공자는 라이블리이고, 큰 앱으로 합친 옛 앱은 소속 앱을 보여 준다", () => {
  const { app } = sample();
  const read = (id: string, source: OrgApp["source"]) => describeApp(sample({ app: { ...app, id, source } as OrgApp })).provider;
  for (const id of ["projects", "company-brain", "agent-record", "connect", "builder"]) {
    assert.equal(read(id, { kind: "builtin" } as OrgApp["source"]), "라이블리", id);
  }
  assert.equal(read("agile", { kind: "builtin" } as OrgApp["source"]), "프로젝트");
  assert.equal(read("distill", { kind: "builtin" } as OrgApp["source"]), "컴퍼니 브레인");
  assert.equal(read("projects", { kind: "inline" } as OrgApp["source"]), "워크스페이스", "같은 이름의 웍스 앱");
});
test("연결은 설치된 스킬의 로드 증거가 아니다. 공개 판에는 미공개 설치 자산을 섞지 않는다", () => {
  const installed = describeApp(sample({ attached: true, sessionId: "mine" }));
  assert.equal(group(installed.groups,"skills")[0]?.applied, null);
  const published = describeApp(sample({ view: "published" }));
  assert.equal(group(published.groups,"skills").length, 0);
});
test("별도 서버가 없는 앱, 서버 상태가 없는 앱, 실제 실행을 구분한다", () => {
  const { app } = sample();
  const plain = describeApp(sample());
  assert.equal(plain.has_server, false);
  const declared: OrgApp = { ...app, manifest: { web: { server: true } } };
  const pending = describeApp(sample({ app: declared }));
  assert.equal(pending.has_server, true);
  assert.equal(pending.running, null);
  const server = { stopped_at: null, last_error: null, cur_version_no: 1 };
  const live = describeApp(sample({ app: declared, server }));
  assert.ok(live.has_server && live.running);
});

test("실패한 설치와 서버가 멈춘 경우에도 오류 원문·개인 정보 없이 속성이 열린다", () => {
  const { app } = sample();
  const server = { stopped_at: "now", last_error: "sensitive-value", cur_version_no: 4 };
  const stopped = describeApp(sample({ server }));
  assert.equal(stopped.status, "stopped");
  assert.doesNotMatch(JSON.stringify(stopped), /sensitive-value/);
  const failed = describeApp(sample({ app: { ...app, enabled: false, status: "failed" } }));
  assert.equal(failed.status, "failed");
  assert.ok(failed.error);
});

test("현재 앱의 등록한 자산과 실행에서 확인한 항목을 종류·출처·판까지 대조한다", () => {
  const components = [
    { app_id: "agents", orig_name: "sample", kind: "skill", ref: "internal-id", fingerprint: "1:internal-hash" },
    { app_id: "agents", orig_name: "action", kind: "command", ref: "other-id", fingerprint: "2:other-hash" },
    { app_id: "unrelated", orig_name: "private", kind: "skill", ref: "private-id" },
  ];
  const skill = { id: "internal-id", kind: "skill" as const, source: "workspace" as const, version: "1:internal-hash", harness: "all" };
  const command = { id: "other-id", kind: "command" as const, source: "app:agents" as const, version: "2:other-hash", harness: "all" };
  const session = { ended: false, restartRequired: false, active: [skill], excluded: [{ ...command, reason: "unsupported" as const }] };
  const base = { components, attached: true, sessionId: "mine", session };
  const info = describeApp(sample(base));
  assert.equal(group(info.groups, "skills")[0]?.applied, true);
  assert.equal(group(info.groups, "commands")[0]?.applied, false);
  assert.match(group(info.groups, "commands")[0]?.reason ?? "", /지원/);
  assert.doesNotMatch(JSON.stringify(info), /internal-id|internal-hash|other-hash|private/);
  for (const change of [{ source: "app:other" as const }, { version: "2:other" }, { kind: "command" as const }]) {
    const other = describeApp(sample({ ...base, session: { ...session, active: [{ ...skill, ...change }] } }));
    assert.notEqual(group(other.groups, "skills")[0]?.applied, true);
  }
  const ended = describeApp(sample({ ...base, session: { ...session, ended: true } }));
  assert.equal(group(ended.groups, "skills")[0]?.applied, false);
  const stopped = describeApp(sample({ ...base, app: { ...sample().app, enabled: false } }));
  assert.equal(group(stopped.groups, "skills")[0]?.applied, false);
});

test("공개 제목은 보이되 현재 승인된 훅을 실제 세션에서 적용한 경우만 적용으로 보인다", () => {
  const fp = "2:" + "a".repeat(64);
  const app = sample().app;
  app.manifest = { provides: { hooks: [{key:"check",title:"검사",version:2,content_hash:"a".repeat(64)}] } };
  const components = [{ app_id: "agents", kind: "hook", orig_name: "내부 이름", ref: "check", fingerprint: fp }];
  const hook = { id: "check", kind: "hook" as const, source: "app:agents" as const, version: fp, harness: "all", approved: true };
  const session = { ended: false, restartRequired: false, active: [hook], excluded: [] };
  const base = { app, components, attached: true, sessionId: "mine", session };
  const hooks = (override: Partial<PropertyInput>) => group(describeApp(sample({ ...base, ...override })).groups, "hooks");
  assert.equal(hooks({})[0]?.applied, true);
  for (const change of [{ source: "app:other" as const }, { source: "workspace" as const }, { approved: false },
    { version: "3:different" }, { kind: "skill" as const }]) {
    assert.equal(hooks({ session: { ...session, active: [{ ...hook, ...change }] } })[0]?.applied, false);
  }
  assert.equal(hooks({ session: { ...session, ended: true } })[0]?.applied, false);
  assert.equal(hooks({ session: null })[0]?.applied, null);
  assert.equal(hooks({ attached: false })[0]?.applied, false);
  assert.equal(hooks({ components: [{ ...components[0]!, fingerprint: undefined }] })[0]?.allowed, false);
  assert.equal(hooks({ components: [{ ...components[0]!, permitted: false }] })[0]?.applied, false);
  assert.equal(hooks({})[0]?.name, "검사");
  assert.doesNotMatch(JSON.stringify(hooks({})), /내부 이름|[a-f0-9]{64}/);
  assert.deepEqual(hooks({ app:sample().app }), []);
});
