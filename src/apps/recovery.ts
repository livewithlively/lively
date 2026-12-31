// 복구 순서와 대상은 앱이 선언한다. DELETE와 같은 트랜잭션에서 원본을 잠근 뒤 사본을 만든다.
// 이전 판의 감사 기록만 있으면 그때 보관한 열만 되살린다. 화면과 감사 조회로 복구용 사본을 반환하지 않는다.
import type { PoolClient } from "pg";
import { registeredTable } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../capabilities/rest-util.js";
import { auditOrgContent, insertContentAudit, restoreSnapshot, type WriteCtx } from "../v6/content-audit.js";
import type { TrashEntity } from "../v6/trash-store.js";
import { categoryTrash, knowledgeTrash, sourceTrash } from "./providers/company-brain/trash.js";
import { projectTrash, restoreBindings, sessionBindings } from "./providers/projects/trash.js";

type Snapshot = Record<string,unknown>;
export interface RecoveryPlan {
  readonly archive: "project_recovery"|"brain_recovery";
  readonly root: TrashEntity;
  readonly key: "id"|"name";
  readonly label: string;
  readonly links: readonly (readonly [table:string,label:string,field:string,other?:string])[];
  readonly nested: readonly (readonly [table:string,label:string,field:string,via:string,direct?:string])[];
  readonly references: readonly (readonly [table:string,label:string,field:string])[];
  readonly restore: (before:Snapshot,ctx?:WriteCtx)=>Promise<unknown>;
}
export const recoveries: Readonly<Record<TrashEntity,RecoveryPlan>> = {
  project:projectTrash,knowledge:knowledgeTrash,category:categoryTrash,source:sourceTrash,
};

// SELECT 문에 들어가는 이름은 전부 앱이 정한 상수다. 입력·보관 자료가 표와 열을 고를 수 없다.
function inventory(plan: RecoveryPlan) {
  const {root, key, label} = plan;
  const ids = (field:string) => `${field}=ANY($1::${key==="name"?"text":"int"}[])`;
  const rows: Array<{table:string;label:string;where:string}> = [{table:root,label,where:ids(key)}];
  for(const [table,label,field,other] of plan.links) {
    rows.push({table,label,where:other ? `(${ids(field)} OR ${ids(other)})` : ids(field)});
  }
  for(const [table,label,field,via,direct] of plan.nested) {
    const parent=rows.find(r=>r.table===via);
    if(!parent) throw new Error("복구할 상위 표가 없습니다. "+via);
    const child=`${field} IN (SELECT id FROM ${via} WHERE ${parent.where})`;
    rows.push({table,label,where:direct ? `(${ids(direct)} OR ${child})` : child});
  }
  const pointers=plan.references.map(([table,label,field])=>({
    table,label,field,kind:table+"_"+field,where:ids(field),
  }));
  return {rows,pointers};
}

async function descendants(db:PoolClient,first:number) {
  const ids=new Set([first]);
  let parents=[first];
  while(parents.length) {
    const next=await db.query<{id:number}>(
      "SELECT id FROM project WHERE parent_id=ANY($1::int[]) ORDER BY id FOR UPDATE",[parents]);
    parents=next.rows.map(r=>r.id).filter(id=>!ids.has(id));
    for (const id of parents) ids.add(id);
  }
  return [...ids];
}

/** 루트는 호출자가 FOR UPDATE로 읽는다. 그 뒤 자식과 그 아래의 연결을 순서대로 잠근다.
 *  bigint·시각·배열은 JS를 왕복하지 않고 데이터베이스 안에서 그대로 보관한다. */
export async function preserveDeletion(db:PoolClient,entity:TrashEntity,key:string,before:object,ctx?:WriteCtx) {
  const plan=recoveries[entity];
  const {rows,pointers}=inventory(plan);
  const root=(before as Snapshot)[plan.key];
  const ids=entity==="project" ? await descendants(db,Number(root)) : [root];
  const tables=[plan.archive,...rows.concat(pointers).map(r=>r.table)];
  // 설치되지 않은 선택 모듈은 표가 없을 수 있다. 실제 존재하는 표의 읽기 오류는 삭제와 함께 실패시킨다.
  const available=new Set((await db.query<{name:string}>(
    "SELECT name FROM unnest($1::text[]) AS t(name) WHERE to_regclass('public.'||name) IS NOT NULL",[tables])).rows.map(r=>r.name));
  // 새 판이 복구 사본의 표를 만들기 전이다. 되돌릴 수 없는 삭제를 하지 않는다.
  if(!available.has(plan.archive)) throw new HttpError(503,"업데이트를 마치는 중입니다. 잠시 뒤 다시 삭제하세요.");
  for(const via of new Set(plan.nested.map(n=>n[3]))) {
    const parent=rows.find(r=>r.table===via)!;
    if(available.has(via)) await db.query(`SELECT id FROM ${via} WHERE ${parent.where} ORDER BY id FOR UPDATE`,[ids]);
  }
  const read=(kind:string,table:string,where:string,cols:string) =>
    `'${kind}',(SELECT jsonb_agg(to_jsonb(s)-'tenant_id') FROM (SELECT ${cols} FROM ${table} WHERE ${where} FOR UPDATE) s)`;
  const collect=rows.filter(r=>available.has(r.table)).map(r=>read(r.table,r.table,r.where,"*"));
  for(const r of pointers) if(available.has(r.table)) {
    // SET NULL 되는 기존 행은 외래 키만 되돌린다. 행의 다른 칸은 복구 사본에 넣지 않는다.
    collect.push(read(r.kind,r.table,r.where,`id,${r.field}`));
  }
  if(entity==="project" && available.has("execution_session") && available.has("execution_session_task"))
    collect.push(sessionBindings);
  const id=await insertContentAudit(entity,key,"delete",before,null,ctx,undefined,db);
  await registeredTable(db,plan.archive,["project_recovery","brain_recovery"]).query(`INSERT INTO ${plan.archive}(audit_id,data)
    SELECT $2,jsonb_build_object(${collect.join(",")})`,[ids,id]);
}

// 목록에 제목을 보일 수 있어도 연결된 다른 원문의 내용·이름은 보여 주지 않는다.
export async function recoveryPreview(entity:TrashEntity,key:string,before:Snapshot) {
  const plan=recoveries[entity];
  // 삭제 함수가 반환한 Date도 감사 기록과 동일하게 JSON으로 직렬화해 대조한다.
  const result=await itemsPool.query<{matches:boolean,op:string,counts:Record<string,number>|null}>(`
    SELECT a.before=$3::jsonb AS matches,a.op,
      (SELECT jsonb_object_agg(k,jsonb_array_length(v)) FROM jsonb_each(b.data) e(k,v)
         WHERE jsonb_typeof(v)='array') AS counts
    FROM org_content_audit a LEFT JOIN ${plan.archive} b ON a.id=b.audit_id AND b.tenant_id=a.tenant_id
    WHERE a.entity=$1 AND a.entity_key=$2 ORDER BY a.at DESC,a.id DESC LIMIT 1`,[entity,key,JSON.stringify(before)]);
  const current=result.rows[0];
  if(current?.op!=="delete" || !current.matches)
    throw new HttpError(409,"삭제 기록이 바뀌었습니다. 목록을 다시 열어 주세요.");
  const counts=current.counts;
  return describeImpact(entity,counts);
}

// 영향 수는 화면에서 삭제를 누르기 전에 원본을 볼 수 있는 사람에게만 제공한다.
// 링크·첨부·댓글의 본문과 식별자는 조회하지 않는다. 실제 삭제 때 다시 잠그고 보관한다.
export async function deletionImpact(entity:TrashEntity, key:string) {
  const plan=recoveries[entity];
  const {rows,pointers}=inventory(plan);
  const value=plan.key==="name" ? key : Number(key);
  const root=await itemsPool.query(`SELECT ${plan.key} FROM ${plan.root} WHERE ${plan.key}=$1`,[value]);
  if(!root.rowCount) throw new HttpError(404,"삭제할 항목을 찾을 수 없습니다.");
  const ids=entity==="project" ? (await itemsPool.query<{id:number}>(`
    WITH RECURSIVE tree(id) AS (
      SELECT id FROM project WHERE id=$1 UNION SELECT p.id FROM project p JOIN tree t ON p.parent_id=t.id
    ) SELECT id FROM tree`,[value])).rows.map(r=>r.id) : [value];
  const all=[...rows.map(r=>({...r,kind:r.table})),...pointers];
  const available=new Set((await itemsPool.query<{name:string}>(
    "SELECT name FROM unnest($1::text[]) AS t(name) WHERE to_regclass('public.'||name) IS NOT NULL",
    [all.map(r=>r.table)])).rows.map(r=>r.name));
  const fields=all.filter(r=>available.has(r.table)).map(r=>
    `'${r.kind}',(SELECT COUNT(*) FROM ${r.table} WHERE ${r.where})`);
  const {counts}=(await itemsPool.query(`SELECT jsonb_build_object(${fields.join(",")}) AS counts`,[ids])).rows[0];
  return describeImpact(entity,counts);
}

function describeImpact(entity:TrashEntity,counts:Record<string,number>|null) {
  const {rows,pointers}=inventory(recoveries[entity]);
  const relations:Array<{kind:string,label:string,count:number}>=[];
  for(const {table,label} of rows) {
    const count=(counts?.[table]??0)-(table===entity?1:0);
    if(count>0) relations.push({kind:table,label,count});
  }
  for(const {kind,label} of pointers) {
    const count=counts?.[kind]??0;
    if(count>0) relations.push({kind,label,count});
  }
  return {recovery:counts?"complete" as const:"row" as const,relations};
}

// 표의 현재 열 중 삭제 시점에 존재하던 열만 돌려놓는다. 생성 열·웍스는 DB가 정한다.
// fk가 사라졌거나 누가 같은 자리에 새 행을 만들었으면 일부만 살리지 않고 요청 전체를 취소한다.
export async function restoreOwned<T>(db:PoolClient, entity:TrashEntity,key:string,cols:string,
  before:Snapshot,ctx?:WriteCtx,repair?:{lifecycle:"archived",superseded_by:null}):Promise<T> {
  const plan=recoveries[entity];
  const {rows,pointers}=inventory(plan);
  const locked=(await db.query<{id:string,op:string,matches:boolean}>(`
    SELECT id::text,op,before=$3::jsonb AS matches FROM org_content_audit WHERE entity=$1 AND entity_key=$2
    ORDER BY at DESC,id DESC LIMIT 1 FOR UPDATE`,[entity,key,JSON.stringify(before)])).rows[0];
  if(locked && (locked.op!=="delete" || !locked.matches))
    throw new HttpError(409,"삭제 기록이 바뀌었습니다. 목록을 다시 열어 주세요.");
  const id=locked?.id;
  const saved=await db.query<{kind:string,cols:string}>(`
    SELECT f.key AS kind, string_agg(quote_ident(a.attname),', ' ORDER BY a.attnum) AS cols
    FROM ${plan.archive} b CROSS JOIN LATERAL jsonb_each(b.data) f(key,val)
    LEFT JOIN pg_class c ON c.relname=f.key AND c.relnamespace='public'::regnamespace
    LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated=''
        AND a.attname<>'tenant_id' AND (f.val->0) ? a.attname::text
    WHERE b.audit_id=$1 AND jsonb_typeof(f.val)='array'
    GROUP BY f.key`,[id]);
  const fields=new Map(saved.rows.map(r=>[r.kind,r.cols]));
  let after:T;
  if (!fields.size) {
    after=await restoreSnapshot<T>(entity,cols,plan.key,{...before,...repair},db);
  } else {
    const known=new Set([...rows.map(r=>r.table),...pointers.map(r=>r.kind)]);
    if(!fields.has(entity) || [...fields.keys()].some(k=>!known.has(k)))
      throw new HttpError(409,"현재 앱에서 모두 복구할 수 없는 항목이 있습니다. 앱의 버전을 확인해 주세요.");
    for (const {table} of rows) {
      if(!fields.has(table) || table==="execution_session_task") continue;
      const names=fields.get(table);
      if(!names) throw new HttpError(409,"복원할 표가 없습니다. 해당 앱을 먼저 복구해 주세요.");
      const records=table==="knowledge" && repair
        ? "jsonb_build_array(((b.data->$2::text)->0) || $3::jsonb)" : "b.data->$2::text";
      await registeredTable(db,table,rows.map(r=>r.table)).query(`INSERT INTO ${table}(${names}) OVERRIDING SYSTEM VALUE
        SELECT ${names} FROM jsonb_populate_recordset(NULL::${table},
          (SELECT ${records} FROM ${plan.archive} b WHERE b.audit_id=$1))`,
        table==="knowledge" && repair ? [id,table,repair] : [id,table]);
    }
    if(entity==="project" && id && (fields.has("execution_session_task") || pointers.some(r=>r.table==="execution_session" && fields.has(r.kind))))
      await restoreBindings(db,id);
    for(const {table,kind,field} of pointers) if(fields.has(kind) && table!=="execution_session") {
      await registeredTable(db,table,pointers.map(r=>r.table)).query(`UPDATE ${table} p SET ${field}=x.${field} FROM jsonb_populate_recordset(NULL::${table},
        (SELECT data->$2::text FROM ${plan.archive} WHERE audit_id=$1)) x
        WHERE p.id=x.id AND p.${field} IS NULL`,[id,kind]);
    }
    const row=(await db.query(`SELECT ${cols} FROM ${entity} WHERE ${plan.key}=$1`,[before[plan.key]])).rows[0];
    if(!row) throw new HttpError(409,"원본을 확인할 수 없어 복원을 취소했습니다.");
    after=row as T;
    await registeredTable(db,plan.archive,["project_recovery","brain_recovery"]).query(`DELETE FROM ${plan.archive} WHERE audit_id=$1`,[id]);
  }
  await auditOrgContent(entity,key,"restore",null,after,ctx,undefined,db);
  return after;
}
