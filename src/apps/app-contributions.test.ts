import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseAppManifest } from "./manifest.js";
import { validateDependencies, resolveDeclarations } from "./app-contributions.js";
import { builtinAppsRoot } from "./builtin-root.js";

function app(id: string, extra: Record<string, unknown> = {}) {
  return { id, title: id, version: "1.2.0", harness: {}, ...extra };
}
const active = (id: string, extra = {}) => ({ id, version: "1.2.0", enabled: true, status: "active", manifest: app(id, extra) });
const dep = (app: string) => ({ app, min_version: "1.1.0" });

test("추천한 담당의 이름과 역할을 읽어도 임의 도구나 승인을 부여할 수 없다", () => {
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
  for (const provides of [{ events: [event, event] }, { events: [{ ...event, key: "other..fn" }] },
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

const duty = { key: "review", title: "기한 검토", task: "담당 과업의 기한을 확인합니다." };
const signal = { key: "task.overdue", title: "과업 기한이 지났습니다." };
const subscription = { kind: "event", name: signal.key, duty: duty.key };
const proposal = { key: "reviewer", title: "일정 담당", role: "일정을 확인합니다.", duties: [duty],
  subscriptions: [subscription], permissions: ["task_get_v6"] };
test("추천한 업무와 구독은 같은 앱의 선언을 가리키고 제안에 적은 사용 권한은 생기지 않는다", () => {
  const provides = { events: [signal], requests: [{ key: "task.review", title: "검토 요청" }], agents: [proposal] };
  const m = parseAppManifest(app("projects", { provides }));
  assert.deepEqual(m.provides, provides);
  assert.deepEqual(m.permissions.tools, []);
});
test("업무·호출 이름 중복, 없는 업무나 다른 종류의 호출, 임의의 승인과 잘못된 이름을 거절한다", () => {
  const parse = (changes: object) => parseAppManifest(app("aa", { provides: { events: [signal], agents: [{ ...proposal, ...changes }] } }));
  for (const changes of [{ duties: [duty, duty] }, { subscriptions: [subscription, subscription] },
    { subscriptions: [{ ...subscription, duty: "missing" }] }, { subscriptions: [{ ...subscription, kind: "request" }] },
    { subscriptions: [{ ...subscription, name: "foreign.action" }] }, { permissions: ["*"] },
    { duties: [{ ...duty, approved: true }] }, { permissions: ["task_get_v6","task_get_v6"] }]) assert.throws(() => parse(changes));
  for (const edit of [{key:"a_b"},{key:"a"},{title:"긴".repeat(61)},{cron:"언젠가"}]) {
    assert.throws(()=>parse({duties:[{...duty,...edit}],subscriptions:[]}));
  }
  const events=Array.from({length:25},(_,i)=>({key:"task.updated"+i,title:"수정"}));
  assert.throws(()=>parseAppManifest({id:"crowded",version:"1.0.0",title:"많은 구독",
    provides:{events,agents:[{...proposal,subscriptions:events.map(e=>({...subscription,name:e.key}))}]}}));
  for (const key of ["x.", "x..y", ".x", "x/y","task.1","x." + "a".repeat(63)]) {
    assert.throws(() => parseAppManifest(app("aa", { provides: { events: [{...signal,key}] } })));
  }
});

test("기본 앱이 추천하는 담당은 이름마다 한 앱만 추천한다", () => {
  const root = builtinAppsRoot(), offers = readdirSync(root).filter(id => existsSync(path.join(root, id, "lively-app.json"))).flatMap(id =>
    (parseAppManifest(JSON.parse(readFileSync(path.join(root, id, "lively-app.json"), "utf8"))).provides?.agents ?? []).map(a => [a.key, id]));
  assert.ok(offers.length);
  assert.equal(new Set(offers.map(([key]) => key)).size, offers.length, JSON.stringify(offers));
  assert.deepEqual(offers.filter(([key]) => key === "knowledge-keeper"), [["knowledge-keeper", "company-brain"]]);
});
