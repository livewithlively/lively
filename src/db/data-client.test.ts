import assert from "node:assert/strict";
import test from "node:test";
import { dataClient, requireWriteScope, schemaWork } from "./data-client.js";
import { type DataOwner } from "./app-data.js";

const brain="company-brain" as const;
const assertAllowed=async (owner:DataOwner,query:string)=>requireWriteScope(owner,query);
const denied=(query:string)=>assert.rejects(assertAllowed(brain,query),/변경할 수 없/);
test("업무 자료는 소유한 앱만 바꾼다. 다른 앱의 원본 행은 참조만 한다",async()=>{
  await assertAllowed(brain,"INSERT INTO knowledge(name) SELECT name FROM project");
  await assertAllowed(brain,"WITH refs AS (SELECT id FROM project) DELETE FROM knowledge_source USING refs WHERE refs.id=source_id");
  await assertAllowed(brain,"SELECT 'DROP TABLE project' FROM project FOR UPDATE");
  await assertAllowed("projects","UPDATE public.project SET name=$1");
  await denied("WITH changed AS (DELETE FROM project RETURNING id) SELECT id FROM changed");
  await denied("WITH data AS (SELECT 1) INSERT INTO project(id) SELECT * FROM data");
  await denied("SELECT 1; UPDATE public.\"project\" SET name='바꿨다'");
  await denied("UPDATE public.not_registered SET n=1");
  await denied("UPDATE other.knowledge SET title='바뀜'");
  await denied("TRUNCATE knowledge,project");
  await denied("SELECT 1 INTO project");
  await denied("CREATE INDEX ix ON project(id)");
  await denied("DROP TABLE project");
  await denied("ALTER TABLE knowledge ADD COLUMN issue int");
  await denied("DO $$ BEGIN DELETE FROM project; END $$");
  await denied("EXECUTE operation");
  await denied("COPY project FROM STDIN");
});

test("승인한 설치 절차는 명시한 표에만 구조 변경을 할 수 있다",async()=>{
  await schemaWork(brain,["knowledge"],async()=>{
    await assertAllowed(brain,"ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS label text");
    await assertAllowed(brain,"CREATE INDEX idx_label ON knowledge(label)");
    await assertAllowed(brain,"COMMENT ON TABLE public.knowledge IS '지식'");
    await denied("COMMENT ON COLUMN project.status IS '설명'");
    await denied("ALTER TABLE source ADD COLUMN secret text");
    await denied("ALTER TABLE project ADD COLUMN secret text");
    await denied("ALTER TABLE knowledge RENAME TO project");
    await denied("CREATE OR REPLACE FUNCTION x() RETURNS void LANGUAGE SQL AS $$DELETE FROM project;$$");
  });
  await denied("CREATE INDEX ix ON knowledge(name)");
  await assert.rejects(async()=>schemaWork(brain,["project"],async()=>{}),/변경할 수 없/);
});

test("빌린 연결과 설정 객체, 함께 쓰는 트랜잭션에서도 담당이 바뀌지 않는다",async()=>{
  const sent:string[]=[];
  const raw={async query(arg:string|{text:string}){sent.push(typeof arg==="string"?arg:arg.text);return {rowCount:1};},
    release(){sent.push("release");}};
  const pool={...raw,connect:async()=>raw};
  const sql="UPDATE project SET status='done'";
  const db=dataClient(brain,pool);
  await assert.rejects(async()=>db.query({text:sql}),/변경할 수 없/);
  const client=await db.connect();
  await assert.rejects(async()=>client.query(sql),/변경할 수 없/);
  await client.query("UPDATE knowledge SET title='알림'");
  await dataClient("projects",client).query(sql);
  await assert.rejects(async()=>client.query(sql),/변경할 수 없/);
  client.release();
  assert.deepEqual(sent,["UPDATE knowledge SET title='알림'",sql,"release"]);
});

test("기존 초기화와 익명 블록에서도 등록하지 않은 표를 먼저 거절한다",async()=>{
  const {schemaClient}=await import("./schema-programs.js");
  const sent:string[]=[];
  const client=schemaClient("v6/project",{query:async(sql:string)=>{sent.push(sql);return {rows:[]};}} as unknown as import("pg").Pool);
  await client.query("CREATE TABLE IF NOT EXISTS project(id int)");
  await client.query("DO $$ BEGIN ALTER TABLE project ADD COLUMN label text; END $$");
  await assert.rejects(client.query("CREATE TABLE IF NOT EXISTS knowledge(id int)"),/변경할 수 없/);
  await assert.rejects(client.query("DO $$ BEGIN UPDATE knowledge SET title='x'; END $$"),/변경할 수 없/);
  await assert.rejects(client.query("DROP TABLE knowledge"),/변경할 수 없/);
  assert.equal(sent.length,2);
});

test("등록한 복원 대상의 이름으로 다른 앱과 같은 앱의 다른 표도 바꿀 수 없다",async()=>{
  const { registeredTable, dataStores }=await import("./data-stores.js");
  const sent:string[]=[];
  const tx={async query(sql:string){sent.push(sql);}};
  const table=registeredTable(tx,"knowledge",["knowledge","project"]);
  assert.throws(()=>registeredTable(tx,"part",["knowledge"]),/변경 대상/);
  assert.throws(()=>registeredTable(tx,"project",["knowledge"]),/변경 대상/);
  await table.query("UPDATE knowledge SET title='검증'");
  await assert.rejects(table.query("DELETE FROM source"),/변경할 수 없/);
  await assert.rejects(table.query("DELETE FROM project"),/변경할 수 없/);
  await assert.rejects(dataStores.projects(table).query("DELETE FROM knowledge"),/변경할 수 없/);
  await dataStores.projects(table).query("UPDATE project SET name='확인'");
  assert.equal(sent.length,2);
});

test("결과를 기다리지 않는 기록도 확인한 순서대로 같은 연결에서 실행한다",async()=>{
  const seen:string[]=[];
  const raw={query:async(text:string)=>{seen.push(text);}};
  const db=dataClient("company-brain",raw);
  const update="UPDATE knowledge SET title=$1 WHERE name=$2";
  const pending=db.query(update);
  assert.deepEqual(seen,[update]);
  await raw.query("COMMIT");
  await pending;
  assert.deepEqual(seen,[update,"COMMIT"]);
  await assert.rejects(db.query("DELETE FROM agent"),/변경할 수 없/);
  assert.equal(seen.length,2);
});
