// 기존 표들의 FK 순서를 지키면서 각 앱이 허용한 초기화 절차만 그 표에 접근한다.
// 이 등록부는 배포용 공용 표를 담당한다. 커스텀 앱의 설치 SQL을 이 경로에 넣지 않는다.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool } from "pg";
import { tablePrograms } from "../apps/providers/definitions.js";
import { dataPolicy, type DataProgress } from "./app-data.js";
import { checkedDataClient, migrationTargets } from "./data-client.js";

const progress=new AsyncLocalStorage<{ran:Set<string>; violation?:unknown}>();
type Registration={owner:string;tables:string[]};
const programs=new Map<string,Registration[]>();
for(const [owner,parts] of Object.entries(tablePrograms)){
  for(const [name,tables] of Object.entries(parts) as Array<[string,string[]]>) {
    if(name==="manifest" || name==="access") continue;
    if(!tables.length || new Set(tables).size!==tables.length ||
      tables.some(table=>dataPolicy(table)?.owner!==owner || dataPolicy(table)?.storage!=="public"))
      throw new Error("초기화할 표를 다시 확인하세요. "+owner+"/"+name);
    const entries=programs.get(name)??[];
    entries.push({owner,tables});
    programs.set(name,entries);
  }
}

// 기존 마이그레이션에만 남은 폐기 표다. 원본을 새로 만들거나 다른 절차에서 쓰지 못한다.
const retired:Readonly<Record<string,readonly string[]>>={
  "org/registry": [
    "knowledge_unit",
    "knowledge_unit_domain",
    "knowledge_unit_mapping_audit",
    "org_content",
    "org_memory",
    "org_project"
  ],
  "v6/category-team": [
    "team_category"
  ],
  "domainmap/core/schema": [
    "activity_ku_ref",
    "activity_task",
    "domain",
    "domain_alias"
  ]
};

export function serverSchemaTables(id:string,owner:string):readonly string[] {
  return programs.get("server/"+id)?.find(r=>r.owner===owner)?.tables??[];
}

export function schemaClient(name:string,pool:Pool):Pool {
  const entries=programs.get(name);
  if(!entries || name.startsWith("server/")) throw new Error("초기화할 표를 등록하세요. "+name);
  const state=progress.getStore();
  state?.ran.add(name);
  const allowed=new Set(entries.flatMap(e=>e.tables));
  return checkedDataClient(pool,sql=>{
    try {
      for(const change of migrationTargets(sql)) {
        if(allowed.has(change.table) || change.drop && retired[name]?.includes(change.table)) continue;
        throw new Error(`${name}에서 ${change.table} 표를 변경할 수 없습니다.`);
      }
    } catch(error) {
      // 중복된 옛 자료 때문에 일부 인덱스 설치를 미루더라도 권한 위반은 보류하지 않는다.
      if(state) state.violation??=error;
      throw error;
    }
  });
}

export async function sharedSchemaWork(start:()=>Promise<void>,complete?:DataProgress) {
  const ran=new Set<string>();
  const state:{ran:Set<string>;violation?:unknown}={ran};
  await progress.run(state,start);
  if(state.violation) throw state.violation;
  for(const [name,parts] of programs){
    if(name.startsWith("server/")) continue;
    if(!ran.has(name)) throw new Error("초기화하지 않은 표가 있습니다. "+name);
    for(const {owner,tables} of parts) complete?.({name,owner,tables,phase:"schema"});
  }
}
