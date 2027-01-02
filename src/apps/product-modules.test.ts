import test from "node:test";
import assert from "node:assert/strict";
import { productModules } from "./product-modules.js";

const all = () => true;
const list = (key: string, modules: Record<string, boolean>, may: (name: string) => boolean = all, agentsOn = true, enabled = true) =>
  productModules(key, { enabled, modules }, may, agentsOn);

test("꺼 둔 담당 기능은 켤 수 있는 사람에게만 켜기를 알리고, 켜진 담당 기능은 목록에 넣지 않는다", () => {
  const agents = (enabled: boolean, may = all) => list("agent-record", { agents: enabled, "ai-session": true, archive: true, automation: true }, may);
  assert.deepEqual(agents(false), [{ id: "agents", title: "담당 에이전트와 업무", enabled: false, can: "enable" }]);
  assert.deepEqual(agents(true), []);
  const asked: string[] = [];
  assert.equal(agents(false, (name?: string) => { asked.push(name!); return false; })[0].can, undefined);
  assert.equal(asked[0], "org_agent_record_set", "저장하는 기능의 권한으로 판정한다");
  assert.deepEqual(list("learn", {}), []);
});

test("예전에 꺼 둔 옛 앱은 다시 켜기만 하고, 켜져 있는 것은 목록에 넣지 않는다", () => {
  const old: [string, string[]][] = [["company-brain", ["sources", "taxonomy", "distill"]], ["agent-record", ["ai-session", "archive", "automation"]]];
  for (const [key, ids] of old) {
    const on = Object.fromEntries([...ids, "agents"].map(id => [id, true]));
    assert.deepEqual(list(key, on), [], key);
    for (const id of ids) {
      const [m, ...rest] = list(key, { ...on, [id]: false });
      assert.deepEqual([m.id, m.enabled, m.can, m.stops, rest.length], [id, false, "enable", undefined, 0], id);
      assert.ok(/[가-힣]/.test(m.title), id);
      assert.equal(list(key, { ...on, [id]: false }, () => false)[0].can, undefined, id + " 바꿀 수 없는 사람에게는 상태만 보인다");
    }
  }
});

test("계획과 암호 관리는 멈추는 것을 알리고 끄며, 계획은 담당 기능을 켠 뒤에만 켠다", () => {
  const agile = (on: boolean, agentsOn = true) => list("projects", { agile: on }, all, agentsOn)[0];
  assert.deepEqual([agile(true).can, /계획, 스크럼, 회고/.test(agile(true).stops!)], ["disable", true]);
  assert.deepEqual([agile(false).can, agile(false).needs], ["enable", undefined]);
  assert.deepEqual([agile(false, false).can, agile(false, false).needs], [undefined, "에이전트 앱에서 담당 에이전트와 업무를 먼저 켜세요."]);
  assert.deepEqual(list("projects", { agile: true }, () => false).map(m => [m.enabled, m.can]), [[true, undefined]]);
});

test("웹 브라우저를 꺼도 암호 관리의 상태를 보고 켜거나 끈다", () => {
  for (const browser of [true, false]) for (const on of [true, false]) {
    const asked: string[] = [];
    const [m] = list("browser", { passwords: on }, name => !!asked.push(name), true, browser);
    assert.deepEqual([m.id, m.enabled, m.can, !!m.stops], ["passwords", on, on ? "disable" : "enable", on], browser + " " + on);
    assert.deepEqual(asked, ["org_vault_set"]);
  }
});
