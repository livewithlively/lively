// 로컬 *_test에 연결해 별도 사본에서만 실행한다. ITEMS_DATABASE_URL=... node --import tsx scripts/app-ownership/verify-upgrade.mjs
// 부팅과 동일한 경로로 설치하고, 옛 열과 참조를 남긴 채 중간 중단·재개·반복·이전 판 읽기를 확인한다.
import assert from "node:assert/strict";
import { TestDatabases } from "./test-database.mjs";

async function run(itemsPool, database) {
  const { initAllSchemas } = await import("../../src/boot/schemas.ts");
  const { registeredTables } = await import("../../src/db/app-data.ts");
  const rows = async (sql, values) => (await itemsPool.query(sql, values)).rows;
  async function tables() {
    return (await rows("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).map(r => r.tablename).sort();
  }
  async function agentAppReference() {
    return rows(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid='org_agent_app_grant'::regclass AND contype='f'`);
  }
  assert.deepEqual(await rows("SELECT current_database() AS db"), [{ db: database }]);
  assert.deepEqual(await tables(), [], "빈 시험 데이터베이스에서만 실행할 수 있습니다.");
  const isolated = new Error("웍스별 키 생성 직후 중단");
  await assert.rejects(initAllSchemas({ quiet: true, onDataStep: s => {
    if (s.phase === "isolate") throw isolated;
  } }), e => e === isolated);
  assert.deepEqual(await agentAppReference(), []);
  const steps = [];
  await initAllSchemas({ quiet: true, onDataStep: event => steps.push(event) });
  assert.ok(steps.some(s => s.phase === "migrate" && s.owner === "agent-record" && s.tables.includes("org_agent_app_grant")));
  const fk = [{ definition: "FOREIGN KEY (tenant_id, app_id) REFERENCES org_app(tenant_id, id) ON DELETE CASCADE" }];
  assert.deepEqual(await agentAppReference(), fk);
  const expected = registeredTables().filter(t => t.storage === "public").map(t => t.table).sort();
  assert.deepEqual(await tables(), expected);
  const indexes=["knowledge_category_single_uq","org_member_email_lc_uniq","project_category_single_uq"];
  assert.deepEqual((await rows("SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname=ANY($1)",[indexes])).map(x=>x.indexname).sort(),indexes);
  const isolation = steps.findIndex(s => s.phase === "isolate");
  assert.ok(isolation > 0 && isolation < steps.length - 1);
  assert.ok(steps.slice(0, isolation).every(s => s.phase === "schema"));
  assert.ok(steps.slice(isolation + 1).every(s => s.phase === "migrate"));
  const ownership=steps.filter(s=>s.phase==="schema").flatMap(s=>s.tables.map(table=>s.owner+"/"+table));
  const required=registeredTables().filter(t=>t.storage==="public").map(t=>t.owner+"/"+t.table);
  assert.deepEqual([...new Set(ownership)].sort(),required.sort());
  for (const owner of ["projects", "company-brain", "agent-record","browser"]) {
    assert.ok(steps.some(s => s.phase === "schema" && s.owner === owner && s.tables.length));
  }
  const [{ id }] = await rows("INSERT INTO project(name, created_by) VALUES ('자료 보존 시험', 'test-owner') RETURNING id");
  await rows("INSERT INTO project_member(project_id, member_id, status_message) VALUES ($1, 'test-reader', '원본')", [id]);
  await rows("INSERT INTO task_attachment(task_id, external_id, title, url) VALUES ($1, 'test-ref', '첨부', 'fixture.txt')", [id]);
  await rows("UPDATE org_runtime_config SET agile = false, vault = false, agent_record = false WHERE id=1");
  // 기존 메모를 옛 버전의 열로 보존한다. 현행 초기화에서 누락 열을 다시 추가해야 한다.
  await rows("ALTER TABLE project_member RENAME COLUMN status_message TO old_message");
  const previous = () => rows(
    "SELECT p.id, p.tenant_id, p.name, m.member_id, m.role, m.old_message, a.id AS attachment, a.external_id, a.url, a.title, " +
    "c.agile, c.vault, c.agent_record FROM project p JOIN project_member m ON m.project_id = p.id " +
    "JOIN task_attachment a ON a.task_id = p.id JOIN org_runtime_config c ON c.tenant_id = p.tenant_id " +
    "WHERE m.tenant_id = p.tenant_id AND a.tenant_id = p.tenant_id AND p.id = $1 AND c.id=1", [id]);
  const baseline = await previous();
  assert.equal(baseline.length, 1);
  assert.equal(baseline[0].agile, false);
  const interrupted = new Error("구조 변경 직후 중단");
  await assert.rejects(initAllSchemas({ quiet: true, onDataStep: s => {
    if (s.name === "servers" && s.phase === "schema") throw interrupted;
  } }), e => e === interrupted);
  assert.deepEqual(await previous(), baseline);
  assert.deepEqual(await rows("SELECT status_message FROM project_member WHERE project_id=$1", [id]), [{ status_message: null }]);
  for (let n = 0; n < 2; n++) {
    const resumed = [];
    await initAllSchemas({ quiet: true, onDataStep: event => resumed.push(event) });
    assert.deepEqual(resumed, steps);
    assert.deepEqual(await tables(), expected);
    assert.deepEqual(await agentAppReference(), fk);
    assert.deepEqual(await previous(), baseline);
  }
  console.log("일반 표 %d개 설치, 열 갱신, 중단 후 재개·반복, 이전 판의 참조·첨부·접근·비활성 상태 확인", expected.length);
}
const scratch = new TestDatabases(process.env.ITEMS_DATABASE_URL);
await scratch.connect();
try {
  const copy = await scratch.create();
  // DB 모듈은 가져올 때 연결 주소를 읽으므로, 사본을 지정한 뒤에만 불러온다.
  process.env.ITEMS_DATABASE_URL = scratch.url(copy).href;
  const { itemsPool } = await import("../../src/db/client.ts");
  try { await run(itemsPool, copy); } finally { await itemsPool.end(); }
} finally { await scratch.close(); }
