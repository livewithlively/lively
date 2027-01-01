import test from "node:test";
import assert from "node:assert/strict";
import { packageOf, registeredProduct } from "./product-packages.js";

const row = (id: string, origin = "builtin", enabled = true, status = "active") =>
  ({ id, source: { kind: origin }, status, enabled, version: "1.2.3" });
const product = (id: string) => packageOf({ kind: "screen", id })!;

test("기본 앱은 현재 화면을 맡은 실제 등록과 연결한다", () => {
  const rows = ["learn", "sources", "taxonomy", "distill", "agile", "agent-record", "archive", "browser"].map(id => row(id));
  assert.equal(product("system"), undefined);
  for (const [screen, record] of [
    ["learn", "learn"], ["home", "agent-record"], ["projects2", "agile"], ["agile", "agile"], ["knowledge", "sources"],
    ["taxonomy", "taxonomy"], ["sessions", "agent-record"], ["archive", "archive"], ["browser", "browser"],
  ]) assert.equal(registeredProduct(product(screen), screen, rows)?.id, record);
});

test("수집·증류의 앱 상태는 자료 앱의 켬·끔과 무관하게 증류 앱을 따른다", () => {
  const brain = product("context");
  for (const enabled of [true, false]) {
    const sources = row("sources", "builtin", !enabled), distill = row("distill", "builtin", enabled);
    assert.equal(registeredProduct(brain, "context", [sources, distill]), distill);
    assert.equal(registeredProduct(brain, "sources", [sources, distill]), sources);
    assert.equal(registeredProduct(brain, "knowledge", [sources, distill]), sources);
    assert.equal(registeredProduct(brain, "context", [sources, row("distill", "inline")]), null);
  }
});

test("명시한 화면의 꺼짐이나 설치 실패를 다른 화면의 활성 상태로 가리지 않는다", () => {
  const rows = [row("taxonomy", "builtin", false), row("sources"), row("distill", "builtin", true, "failed")];
  assert.equal(registeredProduct(product("taxonomy"), "taxonomy", rows)?.enabled, false);
  assert.equal(registeredProduct(product("context"), "context", rows)?.status, "failed");
  assert.equal(registeredProduct(product("knowledge"), "knowledge", rows)?.id, "sources");
  const primary = row("company-brain", "builtin", true, "failed");
  assert.equal(registeredProduct(product("knowledge"), "knowledge", [...rows, primary])?.status, "failed");
});

test("해당 화면이 설치되지 않았을 때 다른 앱의 허용 상태를 쓰지 않는다", () => {
  const brain = product("context");
  for (const screen of ["sources", "knowledge", "taxonomy"]) {
    assert.equal(registeredProduct(brain, screen, [row("distill")]), null);
  }
  assert.equal(registeredProduct(brain, "context", [row("sources")]), null);
});

test("같은 이름의 고객 앱으로 대체하지 않고 등록한 수정판을 읽는다", () => {
  const override = { ...row("agile"), source: { kind: "builtin", overrides_builtin: true } };
  assert.equal(registeredProduct(product("projects2"), "projects2", [row("projects", "inline"), override]), override);
  assert.equal(registeredProduct(product("browser"), "browser", [row("browser", "inline")]), null);
});

test("숨긴 하위 기능과 직접 만든 앱을 구분하고 제품 앱의 상태와 별개로 보존한다", async () => {
  const { isBuiltinModule, productStates } = await import("./product-packages.js");
  const rows = [row("company-brain"), row("sources", "builtin",false),row("distill"),row("browser"),row("passwords", "builtin",false)];
  const state = productStates(rows, { vault: true, agile: true, agentRecord: true, optionalOff: true });
  assert.equal(state.length, 8);
  assert.equal(state.find(p => p.id === "company-brain")?.enabled, true);
  assert.equal(state.find(p => p.id === "company-brain")?.modules.sources, false);
  assert.equal(state.find(p => p.id === "company-brain")?.modules.distill, true);
  assert.equal(state.find(p => p.id === "browser")?.enabled, true);
  assert.equal(state.find(p => p.id === "browser")?.modules.passwords, false);
  for (const id of ["agile","passwords","ai-session","archive","taxonomy","distill","sources","trash","previews"]) {
    assert.equal(isBuiltinModule(row(id)), true);
    assert.equal(isBuiltinModule(row(id, "inline")), false);
    assert.equal(isBuiltinModule({ ...row(id), source: { kind:"builtin", overrides_builtin:true } }), false);
  }
});
test("암호 관리는 웹 브라우저를 꺼도 쓰고, 관리자 설정과 등록부 중 하나라도 끄면 닫는다", async () => {
  const { productStates } = await import("./product-packages.js");
  for (const [browser,vault,passwords] of [[false,true,true],[true,false,true],[true,true,false],[true,true,true],[false,true,false]]) {
    const rows = [row("browser","builtin",browser), row("passwords","builtin",passwords)];
    const p = productStates(rows, {vault,agentRecord:true,agile:true,optionalOff:false}).find(a => a.id === "browser")!;
    assert.equal(p.enabled,browser);
    assert.equal(p.modules.passwords,vault && passwords);
  }
});

const states = async (rows: ReturnType<typeof row>[], flags = {}) => {
  const { productStates } = await import("./product-packages.js");
  return productStates(rows, { vault: true, agile: true, agentRecord: true, optionalOff: false, ...flags });
};
test("에이전트를 꺼 둔 웍스에서는 담당 화면만 닫고 세션·지난 세션·자동화는 계속 연다", async () => {
  const cases: [string, ReturnType<typeof row>[], boolean, boolean][] = [
    ["에이전트를 끔", [row("agent-record")], false, false],
    ["끈 채로 설치 기록이 없음", [], false, false],
    ["예전에 앱 등록부에서 끔", [row("agent-record", "builtin", false)], true, false],
    ["갱신하는 중", [row("agent-record", "builtin", true, "installing")], true, true],
    ["설치 실패", [row("agent-record", "builtin", true, "failed")], true, true],
    ["사용 중", [row("agent-record")], true, true],
  ];
  for (const [why, rows, agentRecord, agents] of cases) {
    const app = (await states(rows, { agentRecord })).find(p => p.id === "agent-record")!;
    assert.equal(app.enabled, true, why);
    assert.deepEqual(app.modules, { "ai-session": true, archive: true, automation: true, agents }, why);
  }
  // 하위 화면을 따로 끈 값은 그대로 따른다.
  const picked = (await states([row("agent-record"), row("archive", "builtin", false)], { agentRecord: false })).find(p => p.id === "agent-record")!;
  assert.deepEqual(picked.modules, { "ai-session": true, archive: false, automation: true, agents: false });
});
test("필수 앱에 남은 꺼짐과 설치 상태는 화면을 닫지 않고, 끌 수 있는 앱은 그 상태를 따른다", async () => {
  const { productStopped } = await import("./product-packages.js");
  for (const [enabled, status] of [[false, "active"], [true, "installing"], [true, "failed"], [true, "disabled"]] as const) {
    for (const id of ["company-brain", "agent-record", "projects"]) {
      assert.equal(productStopped(row(id, "builtin", enabled, status)), false, id + " " + status);
      assert.equal((await states([row(id, "builtin", enabled, status)])).find(p => p.id === id)?.enabled, true, id + " " + status);
    }
    for (const id of ["connect", "dashboard", "learn", "browser", "builder", "passwords"]) {
      assert.equal(productStopped(row(id, "builtin", enabled, status)), true, id + " " + status);
    }
    // 필수 앱 안의 기능은 사람이 끄거나 중지한 값만 따른다. 설치가 끝나지 않은 표시는 켜기로 풀 수 없으므로 화면을 닫지 않는다.
    for (const id of ["sources", "distill", "archive", "agile"]) {
      assert.equal(productStopped(row(id, "builtin", enabled, status)), !enabled || status === "disabled", id + " " + status);
    }
    const connect = (await states([row("connect", "builtin", enabled, status)])).find(p => p.id === "connect")!;
    assert.equal(connect.enabled, false);
    assert.equal(!!connect.waiting, enabled && status !== "disabled", "켜 둔 채 설치가 끝나지 않은 앱만 켜기로 열 수 없다고 알린다. " + status);
    // 같은 이름으로 만든 웍스 앱은 필수 앱이 아니다.
    assert.equal(productStopped(row("projects", "inline", enabled, status)), true);
  }
});
test("설치하지 않은 선택 앱은 켜기로 열 수 없다고 알리고, 쓰는 앱과 필수 앱에는 알리지 않는다", async () => {
  const waits = async (rows: ReturnType<typeof row>[]) => (await states(rows, { optionalOff: true })).filter(p => p.waiting).map(p => p.id);
  assert.deepEqual(await waits([]), ["builder"]);
  assert.deepEqual(await waits([row("builder", "builtin", false), row("connect"), row("company-brain", "builtin", true, "failed")]), []);
});
