import test from "node:test";
import assert from "node:assert/strict";
import { productModules } from "./product-modules.js";

const all = () => true;
const agents = (enabled: boolean, app = true, may: (name: string) => boolean = all) =>
  productModules("agent-record", { enabled: app, modules: { agents: enabled, archive: true } }, may)[0];

test("꺼 둔 담당 기능은 켤 수 있는 사람에게만 켜기를 알리고, 켜진 담당 기능을 새로 끄게 하지 않는다", () => {
  assert.deepEqual(agents(false), { id: "agents", title: "담당 에이전트와 업무", enabled: false, can: "enable" });
  assert.deepEqual(agents(true), { id: "agents", title: "담당 에이전트와 업무", enabled: true });
  const asked: string[] = [];
  assert.equal(agents(false, true, name => { asked.push(name); return false; }).can, undefined);
  assert.equal(asked[0], "org_agent_record_set", "저장하는 기능의 권한으로 판정한다");
  assert.deepEqual(productModules("learn", { enabled: true, modules: {} }, all), []);
});

test("자료·분류·증류·지난 세션·자동화는 멈추는 것을 알리고 끄며, 꺼 둔 것은 다시 켠다", () => {
  const list = (key: string, modules: Record<string, boolean>, may: (name: string) => boolean = all, agentsOn = true) =>
    productModules(key, { enabled: true, modules }, may, agentsOn);
  const brain = list("company-brain", { sources: true, taxonomy: false, distill: true });
  assert.deepEqual(brain.map(m => [m.id, m.enabled, m.can]), [["sources", true, "disable"], ["taxonomy", false, "enable"], ["distill", true, "disable"]]);
  assert.match(brain[2].stops!, /증류, 카테고리 붙이기, 지식 관리 작업이 멈춥니다/);
  assert.equal(brain[1].stops, undefined, "켤 때에는 멈추는 것을 알리지 않는다");
  const record = list("agent-record", { agents: true, "ai-session": false, archive: true, automation: true });
  assert.deepEqual(record.map(m => [m.id, m.can]), [["agents", undefined], ["ai-session", "enable"], ["archive", "disable"], ["automation", "disable"]]);
  for (const m of [...brain, ...record]) if (m.can === "disable") assert.ok(m.stops, m.id + "는 끄기 전에 멈추는 것을 알린다");
  assert.deepEqual(list("company-brain", { sources: false }, () => false).map(m => m.can), [undefined, undefined, undefined], "바꿀 수 없는 사람에게는 상태만 보인다");
});

test("계획과 스크럼은 담당 기능을 켠 뒤에만 켜고, 암호 관리는 관리자 설정의 권한으로 판정한다", () => {
  const agile = (on: boolean, agentsOn: boolean) => productModules("projects", { enabled: true, modules: { agile: on } }, all, agentsOn)[0];
  assert.deepEqual([agile(false, true).can, agile(false, true).needs], ["enable", undefined]);
  assert.deepEqual([agile(false, false).can, agile(false, false).needs], [undefined, "에이전트 앱에서 담당 에이전트와 업무를 먼저 켜세요."]);
  const asked: string[] = [];
  assert.equal(productModules("browser", { enabled: true, modules: { passwords: false } }, name => !!asked.push(name))[0].can, "enable");
  assert.deepEqual(asked, ["org_vault_set"]);
  assert.equal(productModules("browser", { enabled: false, modules: { passwords: false } }, all)[0].can, undefined, "꺼 둔 브라우저에서는 암호 관리를 켜지 않는다");
});
