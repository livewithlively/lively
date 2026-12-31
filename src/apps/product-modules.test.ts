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
  assert.deepEqual(asked, ["org_agent_record_set"], "저장하는 기능의 권한으로 판정한다");
  assert.deepEqual(productModules("learn", { enabled: true, modules: {} }, all), []);
});
