// 서버에 내장된 저장소용이다. 호출자가 빌린 연결·트랜잭션·웍스는 유지하고 저장소의 쓰기 범위만 지정한다.
// 일반 앱은 이 모듈을 직접 쓰지 않는다. 앱을 등록할 때 지정한 단일 연결만 받는다.
import { dataClient, checkedDataClient, requireWriteScope } from "./data-client.js";
import { dataPolicy, type DataOwner } from "./app-data.js";

type Connection = { query: Function };
function store(owner:DataOwner) {
  const connections = new WeakMap<Connection,Connection>();
  return <T extends Connection>(db:T):T => {
    const existing=connections.get(db);
    if (existing) return existing as T;
    const client=dataClient(owner,db);
    connections.set(db,client);
    return client;
  };
}

export const dataStores = Object.freeze({
  agents: store("agent-record"),
  brain: store("company-brain"),
  projects: store("projects"),
  connect: store("connect"),
  dashboard: store("dashboard"),
  apps: store("core:apps"),
  auth: store("core:auth"),
  runtime: store("core:runtime"),
  identity: store("core:identity"),
  storage: store("core:storage"),
  shell: store("core:shell"),
  notifications: store("core:notifications"),
});

/** 여러 앱을 한 트랜잭션에서 복원·이전할 때, 각 앱에 등록된 원래 표 한 개에 한해 변경한다.
 * 대상은 저장소가 가진 목록 안에서만 고른다. 외부 문자열로 저장소를 고르지 않는다. */
export function registeredTable<T extends Connection>(db:T, table:string, allowed:readonly string[]):T {
  const entry=dataPolicy(table);
  if(!allowed.includes(table) || !entry || entry.storage!=="public") throw new Error("등록된 변경 대상이 아닙니다.");
  return checkedDataClient(db,sql=>requireWriteScope(entry.owner,sql,table));
}
