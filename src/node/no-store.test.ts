import test from "node:test";
import assert from "node:assert/strict";
import { dataStores, registeredTable } from "./no-store.js";

test("실행 노드의 공용 모듈에서 업무 자료를 바꾸려면 서버에 요청해야 한다",()=>{
  const connection={query(){throw new Error("실제 저장소에 닿았습니다.");}};
  const noAccess=/실행 노드에서/;
  for(const store of [dataStores.agents,dataStores.projects,dataStores.auth,dataStores.brain]) {
    assert.throws(()=>store(connection),noAccess);
  }
  assert.throws(()=>registeredTable(connection,"project",["project"]),noAccess);
});
