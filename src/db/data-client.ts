// 제품 패키지가 제공받는 데이터베이스 연결. SQL 매개변수나 읽기 대상은 변경 권한이 아니다.
// 기본 앱 서버는 신뢰한 코드만 올라간다. 커스텀 앱의 SQL 허용 목록과 행 보안은 별도로 유지한다.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { loadModule, parseSync } from "libpg-query";
import type { Db } from "./client.js";
import { dataPolicy } from "./app-data.js";

type SchemaWork={owner:string;tables:ReadonlySet<string>};
const installation=new AsyncLocalStorage<SchemaWork>();
export function schemaWork<T>(owner:string,tables:readonly string[],apply:()=>Promise<T>):Promise<T>{
  for(const table of tables) if(dataPolicy(table)?.owner!==owner) throw denied(owner,table);
  return installation.run({owner,tables:new Set(tables)},apply);
}

type Action={table:string;schema:boolean;drop?:boolean};
type Node=Record<string,unknown>;
const object=(v:unknown):v is Node=>!!v && typeof v==="object" && !Array.isArray(v);
const denied=(owner:string,table:string)=>new Error(`${owner}에서 ${table} 표를 변경할 수 없습니다.`);
const writes=new Set(["InsertStmt","UpdateStmt","DeleteStmt","MergeStmt"]);
const structures=new Set(["AlterTableStmt","CreateStmt","IndexStmt","CreateTrigStmt","CreatePolicyStmt","AlterPolicyStmt","ViewStmt"]);
const statements=new Set(["SelectStmt","TransactionStmt","VariableShowStmt","VariableSetStmt","ExplainStmt","DeclareCursorStmt","FetchStmt","ClosePortalStmt","LockStmt"]);
const blocked=()=>{throw new Error("앱 연결로 허용 범위 밖의 자료를 변경할 수 없습니다.");};


// 부팅 마이그레이션에서만 허용하는 익명 블록과 트리거 함수가 바꾸는 정적 대상도 확인한다.
// 이 경로의 본문은 저장소에 검토된 초기화 SQL이다. 외부 입력이나 앱 제공 SQL은 받지 않는다.
function procedureTargets(source:unknown):Action[]{
  const result:Action[]=[];
  function visit(obj:unknown) {
    if(Array.isArray(obj)) return obj.forEach(visit);
    if(!object(obj)) return;
    if(typeof obj.sval==="string"){
      const code=obj.sval.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'/g," ");
      for (const m of code.matchAll(/\b(insert\s+into|delete\s+from|update(?=\s+[\w."]+(?:\s+(?:as\s+)?\w+)?\s+set\b)|alter\s+table(?:\s+if\s+exists)?|create\s+table(?:\s+if\s+not\s+exists)?|drop\s+table(?:\s+if\s+exists)?)\s+(?:only\s+)?(?:public\.)?"?([a-z_][a-z_0-9]*)/gi)){
        result.push({table:m[2].toLowerCase(),drop:/^drop/i.test(m[1]),schema:true});
      }
    }
    for(const v of Object.values(obj)) visit(v);
  }
  visit(source);
  return result;
}

function namedTarget(value:unknown,column=false):string {
  const list=object(value) && object(value.List)?value.List.items:null;
  if(!Array.isArray(list)) return blocked();
  const parts=list.map(n=>n.String?.sval);
  if(column) parts.pop();
  if(!parts.length || parts.length>2 || parts.length===2 && parts[0]!=="public" || typeof parts.at(-1)!=="string")
    return blocked();
  return parts.at(-1);
}
function droppedTables(stmt:Node):Action[]{
  if(stmt.removeType!=="OBJECT_TABLE") return [];
  if(!Array.isArray(stmt.objects)) return blocked();
  return stmt.objects.map(item=>({table:namedTarget(item),schema:true,drop:true}));
}

const bootOnly=new Set(["CreateExtensionStmt","CommentStmt","AlterFunctionStmt","CreateSeqStmt","AlterSeqStmt"]);

function actions(tree:unknown,migration=false):Action[] {
  const changes:Action[]=[];
  const target=(value:unknown,schema:boolean)=>{
    const row=object(value) && object(value.RangeVar) ? value.RangeVar : value;
    if (!object(row) || typeof row.relname!=="string" || row.catalogname || row.schemaname && row.schemaname!=="public") return blocked();
    changes.push({table:row.relname,schema});
  };
  // WITH의 변경문과 EXPLAIN ANALYZE 내부도 같은 검사로 보낸다.
  function visit(node:unknown):void {
    if(Array.isArray(node)) {for(const element of node) visit(element);return;}
    if(!object(node)) return;
    for(const [key,value] of Object.entries(node)){
      if(object(value) && /^[A-Z].*Stmt$/.test(key)){
        if(writes.has(key)) target(value.relation,false);
        else if(structures.has(key)) target(value.relation ?? value.table ?? value.view,true);
        else if(key==="TruncateStmt" && Array.isArray(value.relations) && !value.behavior?.toString().endsWith("CASCADE"))
          value.relations.forEach(r=>target(r,true));
        else if(key==="SelectStmt" && value.intoClause) blocked();
        else if(key==="CommentStmt" && (value.objtype==="OBJECT_TABLE" || value.objtype==="OBJECT_COLUMN"))
          changes.push({table:namedTarget(value.object,value.objtype==="OBJECT_COLUMN"),schema:true});
        else if(migration && key==="DropStmt") changes.push(...droppedTables(value));
        else if(migration && (key==="DoStmt" || key==="CreateFunctionStmt")) changes.push(...procedureTargets(value));
        else if(migration && key==="RenameStmt") target(value.relation,true);
        else if(!statements.has(key) && !(migration && bootOnly.has(key)))
          throw new Error("앱 연결로 이 문장의 자료를 변경할 수 없습니다. "+key);
      }
      if(object(value) || Array.isArray(value)) visit(value);
    }
  }
  visit(tree);
  return changes;
}

// 첫 써넣기도 조회나 COMMIT보다 늦게 풀에 넘어가지 않게, 연결을 건네기 전에 분석기를 준비한다.
await loadModule();
// 원문과 매개변수는 저장하지 않는다. 권한은 호출마다 제품·설치 상태와 다시 대조한다.
const cache=new Map<string,readonly Action[]>();
function analyze(sql:string,migration=false):readonly Action[] {
  const key=(migration?"migration/":"store/")+createHash("sha256").update(sql).digest("base64");
  const cached=cache.get(key);
  if(cached) return cached;
  const list=actions(parseSync(sql),migration);
  if(sql.length<=8192) {
    if(cache.size>=512) cache.delete(cache.keys().next().value!);
    cache.set(key,list);
  }
  return list;
}

export const migrationTargets=(sql:string)=>analyze(sql,true);

export function requireWriteScope(owner:string,sql:string,onlyTable?:string):void {
  const step=installation.getStore();
  for (const change of analyze(sql)) {
    const policy=dataPolicy(change.table);
    if(!policy || policy.storage!=="public" || policy.owner!==owner || (onlyTable && change.table!==onlyTable)) throw denied(owner,change.table);
    if(change.schema && (step?.owner!==owner || !step.tables.has(change.table))) throw denied(owner,change.table);
  }
}

type Connection={query:Function};
const base=new WeakMap<Connection,Connection>();
// 쿼리를 실행하는 저장소가 같은 트랜잭션의 연결을 받더라도 자신의 표만 쓸 수 있다.
// 소유자가 다른 저장소를 경유해도 호출자의 연결을 바꾸지는 않는다.
export function dataClient<T extends Connection>(owner:string,db:T):T {
  return checkedDataClient(db,sql=>requireWriteScope(owner,sql));
}

export function checkedDataClient<T extends Connection>(db:T,verify:(sql:string)=>void):T {
  const target=(base.get(db)??db) as T;
  const checked=new Proxy(target,{
    get(obj,prop) {
      const method:unknown=Reflect.get(obj,prop,obj);
      if(prop==="query" && typeof method==="function") return async (arg:unknown,...rest:unknown[])=>{
        const sql=typeof arg==="string"?arg:object(arg)?arg.text:null;
        if(typeof sql!=="string") return blocked();
        verify(sql);
        return Reflect.apply(method,obj,[arg,...rest]);
      };
      if(prop==="connect" && typeof method==="function") return async()=>checkedDataClient(await method.call(obj),verify);
      return typeof method==="function" ? method.bind(obj) : method;
    },
  });
  base.set(checked,target);
  return checked;
}

/** 앱의 공개 DB, q·one, 직접 빌린 연결과 withTx에 동일한 소유 경계를 적용한다. */
export function providerDatabase(owner:string,client:Pick<typeof import("./client.js"),"itemsPool"|"withTx"|"q"|"one">) {
  const queryDb=(db:Db)=>dataClient(owner,db);
  const withTx:typeof client.withTx=fn=>client.withTx(tx=>fn(dataClient(owner,tx)));
  return {
    db:dataClient(owner,client.itemsPool),withTx,
    q:((db,sql,params)=>client.q(queryDb(db),sql,params)) as typeof client.q,
    one:((db,sql,params)=>client.one(queryDb(db),sql,params)) as typeof client.one,
  };
}
