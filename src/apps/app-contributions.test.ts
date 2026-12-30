import { test } from "node:test";
import { strict as assert } from "node:assert";
import { parseAppManifest } from "./manifest.js";
import { validateDependencies, resolveDeclarations } from "./app-contributions.js";

function app(id: string, extra: Record<string, unknown> = {}) {
  return { id, title: id, version: "1.2.0", harness: {}, ...extra };
}
const active = (id: string, extra = {}) => ({ id, version: "1.2.0", enabled: true, status: "active", manifest: app(id, extra) });
const dep = (app: string) => ({ app, min_version: "1.1.0" });

test("추천한 에이전트는 이름과 역할만 선언한다. 임의 도구나 권한을 지정할 수 없다", () => {
  const offer = { key:"editor", title:"편집", role:"자료를 검토합니다." };
  const parse = (agents: unknown[]) => parseAppManifest(app("news",{provides:{agents}}));
  const m = parse([offer]);
  assert.deepEqual(m.provides?.agents, [offer]);
  assert.equal(m.permissions.tools.length, 0);
  for (const extra of [{tools:["send"]},{sponsor_member:"boss"},{stage:"working"},{role:"  "}]) {
    assert.throws(() => parse([{...offer,...extra}]));
  }
  assert.throws(() => parse([offer,offer]));
});

test("기존 앱은 새 권한이나 제공 선언을 얻지 않는다", () => {
  const m = parseAppManifest(app("aa"));
  assert.equal(m.provides, undefined);
  assert.equal(m.dependencies, undefined);
  assert.deepEqual(resolveDeclarations(m).events, []);
});
test("앱 훅은 등록한 이름·버전·본문 식별값만 가리키며 실행 코드나 승인값을 싣지 않는다", () => {
  const hook = { key: "check-report", title: "검사", version: 2, content_hash: "a".repeat(64) };
  const parse = (hooks: unknown[]) => parseAppManifest(app("news", { provides: { hooks } }));
  assert.deepEqual(parse([hook]).provides?.hooks, [hook]);
  for (const extra of [{ script: "x" }, { approved: true }, { app_id: "other" }, { version: 0 },
    { content_hash: "incomplete" }, { key: "../bad" }]) assert.throws(() => parse([{ ...hook, ...extra }]));
  assert.throws(() => parse([hook, hook]));
});
test("기본과 직접 만든 앱에 같은 사건·업무 이름을 앱별로 등록한다", () => {
  for (const id of ["projects", "work-list"]) {
    const provides = { events: [{ key: "closed", title: "마침" }], requests: [{ key: "check", title: "확인" }] };
    const m = parseAppManifest(app(id, { provides }));
    assert.deepEqual(resolveDeclarations(m).events, provides.events);
    assert.deepEqual(resolveDeclarations(m).requests, provides.requests);
  }
});
test("잘못된 선언에서 다른 앱·코드·권한·중복 이름을 받지 않는다", () => {
  const event = { key: "closed", title: "마침" };
  for (const provides of [{ events: [event, event] }, { events: [{ ...event, key: "other.fn" }] },
    { requests: [event, event] }, { hooks: [{ key: "bad", script: "x" }] }, { events: [{ ...event, grant: true }] }]) {
    assert.throws(() => parseAppManifest(app("aa", { provides })));
    assert.deepEqual(resolveDeclarations({ provides }).events, []);
  }
});
test("설치한 앱의 가용한 버전과 직접·간접 의존을 확인한다", () => {
  const m = parseAppManifest(app("aa", { dependencies: [dep("bb")] }));
  assert.doesNotThrow(() => validateDependencies(m, [active("bb", { dependencies: [dep("cc")] }), active("cc")]));
  for (const list of [[], [{ ...active("bb"), enabled: false }], [{ ...active("bb"), status: "failed" }],
    [{ ...active("bb"), version: "1.1.0-rc.1" }], [{ ...active("bb"), version: "1.0.9" }], [active("bb", { dependencies: [dep("cc")] })]]) {
    assert.throws(() => validateDependencies(m, list), /필요/);
  }
  assert.doesNotThrow(() => validateDependencies(m, [{ ...active("bb"), version: "1.10.0" }]));
});
test("같은 의존성, 자기 참조와 순환은 설치 전에 막는다", () => {
  assert.throws(() => parseAppManifest(app("aa", { dependencies: [dep("bb"), dep("bb")] })));
  const a = parseAppManifest(app("aa", { dependencies: [dep("bb")] }));
  assert.throws(() => validateDependencies(a, [active("aa"), active("bb", { dependencies: [dep("aa")] })]), /순환/);
  assert.throws(() => validateDependencies(parseAppManifest(app("aa", { dependencies: [dep("aa")] })), [active("aa")]), /순환/);
  assert.throws(() => validateDependencies(a, [active("bb", { dependencies: [dep("cc")] }), active("cc", { dependencies: [dep("bb")] })]), /순환/);
});

test("잘못된 최소 버전이나 의존 목록은 설치 전 거절한다", () => {
  for (const min_version of ["01.1.0", "1.0", "0.00.0", "-1.0.0", "1.1.0..", "1.1.0-x"]) {
    assert.throws(() => parseAppManifest(app("aa", { dependencies: [{ app: "bb", min_version }] })));
  }
  for (const dependencies of [[{ app: "bb" }, { app: "bb" }], "bad", [{ app: "bad id" }]]) {
    const m = parseAppManifest(app("aa", { dependencies: [dep("bb")] }));
    assert.throws(() => validateDependencies(m, [active("bb", { dependencies })]), /의존/);
  }
});

test("버전이 잘못된 앱은 최소 판을 지정하지 않은 경우에도 가져오지 않는다", () => {
  const m = parseAppManifest(app("aa", { dependencies: [{ app: "bb" }] }));
  for (const version of ["not-a-version", "01.1.0", "0.1.1-01", "1.2.3-a..b", "1.2.0-"]) {
    assert.throws(() => validateDependencies(m, [{ ...active("bb"), version }]), /필요/);
  }
  for (const version of ["0.0.0", "1.2.0-alpha.0+build.34", "1.2.0+sha.01"]) {
    assert.doesNotThrow(() => validateDependencies(m, [{ ...active("bb"), version }]));
  }
});
